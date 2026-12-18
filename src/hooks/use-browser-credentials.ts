import { useCallback, useEffect, useReducer, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  browser as browserCommands,
  type BrowserCredentialInput,
  type BrowserCredentialView,
} from "@/commands";
import { isVaultLocked, withVaultUnlock } from "@/hooks/use-vault-unlock";
import { useVaultStatus } from "@/hooks/use-vault-status";
import i18n from "@/i18n";

/**
 * The website accounts saved for the tab's origin.
 *
 * The backend keeps the passwords: this hook only ever sees metadata. A list
 * refusal because the vault is locked is a state the panel shows, not a
 * failure; every other list refusal stays as an error state with a retry.
 */
export type BrowserCredentials = {
  entries: BrowserCredentialView[];
  loading: boolean;
  /** The mapped copy of the last failed list read, or `null`. */
  error: string | null;
  locked: boolean;
  /** `null` until the vault status has been read. */
  initialized: boolean | null;
  refresh: () => Promise<void>;
  save: (input: BrowserCredentialInput) => Promise<BrowserCredentialView>;
  remove: (id: string) => Promise<void>;
  fill: (tabId: string, credentialId: string) => Promise<void>;
};

/** The event the vault window's own edits announce; no payload. */
const VAULT_CHANGED = "vault:changed";
/** The event the engine announces when it locks itself. */
const VAULT_LOCKED = "vault:locked";

/**
 * The exact match key of an address: scheme + host + port.
 *
 * Only http and https are credential origins; a `tauri://` or `file://` page
 * has no site to match against. `URL.origin` already lowercases the host and
 * drops the default port.
 */
export function originOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
}

/** Whether filling on this origin would send the password in clear text. */
export function isInsecureOrigin(origin: string | null): boolean {
  return origin !== null && origin.startsWith("http://");
}

/** Whether a `credentials-changed` payload concerns the origin on screen. */
export function concernsOrigin(origins: readonly string[], origin: string | null): boolean {
  return origin !== null && origins.includes(origin);
}

export type LoadFailure = {
  /** The vault refused because it is locked; the panel has a state for it. */
  locked: boolean;
  /** The i18n key of the failure for the panel, or `null` when none is shown. */
  errorKey: string | null;
};

/**
 * The i18n key a rejected browser command should be shown as.
 *
 * Commands answer with a JSON string, and `isBrowserError` narrows the type
 * without returning the parsed value, so the code is read from the parsed
 * object rather than the rejection itself.
 */
export function browserErrorKeyOf(error: unknown): string {
  let parsed: unknown = error;
  if (typeof error === "string") {
    try {
      parsed = JSON.parse(error) as unknown;
    } catch {
      parsed = null;
    }
  }
  const code = browserCommands.isBrowserError(parsed) ? parsed.code : "internal";
  return browserCommands.browserErrorKey(code);
}

/** Classify a failed list without touching React, so it can be unit tested. */
export function classifyLoadFailure(error: unknown): LoadFailure {
  if (isVaultLocked(error)) return { locked: true, errorKey: null };
  return { locked: false, errorKey: browserErrorKeyOf(error) };
}

export type CredentialsLoad = {
  origin: string | null;
  /** The newest request; a result carrying an older one is dropped. */
  request: number;
  entries: BrowserCredentialView[];
  loading: boolean;
  locked: boolean;
  /** The i18n key of the last failed read for this origin. */
  errorKey: string | null;
};

export type CredentialsAction =
  | { type: "origin"; origin: string | null; request: number }
  | { type: "refresh"; origin: string; request: number }
  | { type: "loaded"; request: number; entries: BrowserCredentialView[] }
  | { type: "locked"; request: number }
  | { type: "failed"; request: number; errorKey?: string | null }
  | { type: "vault-locked" };

export function initialCredentialsLoad(origin: string | null): CredentialsLoad {
  return {
    origin,
    request: 0,
    entries: [],
    loading: origin !== null,
    locked: false,
    errorKey: null,
  };
}

/**
 * The list's state machine.
 *
 * The request number is what makes a slow answer harmless: switching from A to
 * B or refreshing twice invalidates everything still in flight, so an old
 * origin's list can never land on a new one.
 */
export function credentialsReducer(
  state: CredentialsLoad,
  action: CredentialsAction
): CredentialsLoad {
  switch (action.type) {
    case "origin":
      return {
        origin: action.origin,
        request: action.request,
        entries: [],
        loading: action.origin !== null,
        locked: false,
        errorKey: null,
      };
    case "refresh":
      if (state.origin !== action.origin) return state;
      return { ...state, request: action.request, loading: true, errorKey: null };
    case "loaded":
      if (action.request !== state.request) return state;
      return { ...state, entries: action.entries, loading: false, locked: false, errorKey: null };
    case "locked":
      if (action.request !== state.request) return state;
      return { ...state, entries: [], loading: false, locked: true, errorKey: null };
    case "failed":
      if (action.request !== state.request) return state;
      return { ...state, loading: false, errorKey: action.errorKey ?? null };
    case "vault-locked":
      return { ...state, entries: [], loading: false, locked: true, errorKey: null };
  }
}

export function useBrowserCredentials(origin: string | null): BrowserCredentials {
  const status = useVaultStatus();
  const [state, dispatch] = useReducer(credentialsReducer, origin, initialCredentialsLoad);

  // The newest request id; `load` claims one, and events and refreshes claim
  // newer ones so their answers win over anything already in flight.
  const requestRef = useRef(0);
  const originRef = useRef(origin);
  originRef.current = origin;

  const load = useCallback(async (target: string) => {
    const request = ++requestRef.current;
    dispatch({ type: "refresh", origin: target, request });

    try {
      const entries = await browserCommands.listCredentials(target);
      dispatch({ type: "loaded", request, entries });
    } catch (failure) {
      const { locked, errorKey } = classifyLoadFailure(failure);
      if (locked) {
        dispatch({ type: "locked", request });
        return;
      }
      console.error("Failed to load saved website accounts:", failure);
      // The panel shows the reason and a retry instead of a transient toast.
      dispatch({ type: "failed", request, errorKey });
    }
  }, []);

  const refresh = useCallback(async () => {
    const target = originRef.current;
    if (target !== null) await load(target);
  }, [load]);

  useEffect(() => {
    // Claim a request id first: everything the previous origin left in flight
    // is now stale, even before the new read starts.
    dispatch({ type: "origin", origin, request: ++requestRef.current });
    if (origin === null) return;

    void load(origin);

    // Listen after claiming the id but before the read settles; a write that
    // lands during the first read still triggers a second, newer one.
    const subscriptions = Promise.all([
      listen<{ origins: string[] }>(browserCommands.BROWSER_CREDENTIALS_CHANGED, (event) => {
        if (concernsOrigin(event.payload.origins, origin)) void load(origin);
      }),
      // The vault window edits the same entries; its writes announce this.
      listen(VAULT_CHANGED, () => void load(origin)),
      listen(VAULT_LOCKED, () => dispatch({ type: "vault-locked" })),
    ]);

    return () => {
      void subscriptions.then((stops) => stops.forEach((stop) => stop()));
    };
  }, [origin, load]);

  const save = useCallback(
    async (input: BrowserCredentialInput) => {
      const saved = await withVaultUnlock(() => browserCommands.saveCredential(input));
      await refresh();
      return saved;
    },
    [refresh]
  );

  const remove = useCallback(
    async (id: string) => {
      await withVaultUnlock(() => browserCommands.removeCredential(id));
      await refresh();
    },
    [refresh]
  );

  const fill = useCallback(async (tabId: string, credentialId: string) => {
    await withVaultUnlock(() => browserCommands.fillCredential(tabId, credentialId));
  }, []);

  return {
    entries: state.entries,
    loading: state.loading,
    error: state.errorKey ? i18n.t(state.errorKey) : null,
    locked: state.locked,
    initialized: status?.initialized ?? null,
    refresh,
    save,
    remove,
    fill,
  };
}
