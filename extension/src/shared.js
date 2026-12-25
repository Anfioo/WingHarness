// Adapted from moin (MIT), https://github.com/exxvius/moin — see PRIVACY.md.
//
// Shared config + WingHarness API helpers, loaded into the background context.
//
// Written as a classic (non-module) script so one file works in both worlds:
// Chrome loads it via `importScripts` from the service worker; Firefox lists it
// ahead of background.js in the manifest's `scripts`. Both share one global
// scope, so these top-level names are visible to background.js.

// Prefix for every diagnostic this extension writes to the console.
const LOG = "[wingharness]";

// `browser` in Firefox, `chrome` in Chromium — both promise-based in MV3.
const B = globalThis.browser ?? globalThis.chrome;

// Settings live in extension storage. The token/port are the pairing with
// WingHarness.
const DEFAULTS = {
  enabled: true, // master switch for the extension
  autoCapture: false, // intercept the browser's own downloads (opt-in)
  port: 47653, // must match WingHarness's Settings → Browser integration
  token: "", // bearer token copied from WingHarness
  minBytes: 0, // skip auto-capturing files smaller than this (0 = capture all)
};

async function loadConfig() {
  const stored = await B.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

async function saveConfig(patch) {
  await B.storage.local.set(patch);
}

/** Base URL of WingHarness's loopback RPC for the configured port. */
function baseUrl(cfg) {
  return `http://127.0.0.1:${cfg.port}`;
}

// ---- Auto pairing --------------------------------------------------------

// Per-request timeout and poll interval for the pairing handshake. The app
// expires requests after 90 seconds; poll a little past that so the app's 404
// (or final decision) is observed before we give up locally.
const PAIR_REQUEST_TIMEOUT_MS = 5000;
const PAIR_POLL_INTERVAL_MS = 1000;
const PAIR_DEFAULT_TTL_MS = 90000;
const PAIR_EXPIRY_MARGIN_MS = 2000;
const PAIR_STATE_KEY = "pairState";

/** Which browser family the app should record for this extension. */
function browserFamily() {
  const ua = (globalThis.navigator && navigator.userAgent) || "";
  if (ua.includes("Firefox/")) return "firefox";
  if (ua.includes("Edg/")) return "edge";
  return "chrome";
}

/** Last persisted pairing state, or null. Stored in storage.local for Firefox. */
async function loadPairState() {
  try {
    const stored = await B.storage.local.get(PAIR_STATE_KEY);
    return stored?.[PAIR_STATE_KEY] ?? null;
  } catch (e) {
    console.warn(`${LOG} could not read pairing state`, e);
    return null;
  }
}

/** Persist `{ state, at }` for the popup to display. */
async function savePairState(state) {
  try {
    await B.storage.local.set({ [PAIR_STATE_KEY]: state });
  } catch (e) {
    console.warn(`${LOG} could not save pairing state`, e);
  }
}

/**
 * Ask WingHarness to pair with this extension and wait for the user to approve
 * the app's dialog. On approval the token (and port) are saved into storage.
 * Returns:
 *   { ok: true, already: true }                 — a token was already configured
 *   { ok: true, token, port }                   — newly paired
 *   { ok: false, reason, status? }              — denied | expired | unreachable |
 *                                                  unconfigured | error
 *
 * The browser attaches the extension Origin automatically; only
 * `Content-Type: application/json` is set so the request stays a simple CORS
 * request (the app rejects other origins).
 */
async function pairApp(cfg, { force = false, onState } = {}) {
  if (!force && cfg.token) return { ok: true, already: true };

  const report = async (state) => {
    const record = { state, at: Date.now() };
    await savePairState(record);
    if (onState) {
      try {
        onState(state, record);
      } catch (e) {
        console.warn(`${LOG} pairing state callback failed`, e);
      }
    }
  };

  await report("pending");

  let res;
  try {
    res = await fetchWithTimeout(
      `${baseUrl(cfg)}/pair`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          browser: browserFamily(),
          extensionId: B.runtime.id || "",
          version: B.runtime.getManifest().version,
        }),
      },
      PAIR_REQUEST_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(`${LOG} /pair request failed on port ${cfg.port}`, e);
    await report("unreachable");
    return { ok: false, reason: "unreachable" };
  }

  if (res.status === 503) {
    console.warn(`${LOG} /pair returned 503 (app has no configured token)`);
    await report("unconfigured");
    return { ok: false, reason: "unconfigured", status: 503 };
  }
  if (res.status !== 202) {
    console.warn(`${LOG} /pair returned ${res.status}`);
    await report("error");
    return { ok: false, reason: "error", status: res.status };
  }

  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const id = body?.id;
  if (typeof id !== "string" || !id) {
    await report("error");
    return { ok: false, reason: "error", status: res.status };
  }

  const ttl = Number.isFinite(body?.expiresInMs) ? body.expiresInMs : PAIR_DEFAULT_TTL_MS;
  const deadline = Date.now() + ttl + PAIR_EXPIRY_MARGIN_MS;
  const pollUrl = `${baseUrl(cfg)}/pair/${encodeURIComponent(id)}`;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PAIR_POLL_INTERVAL_MS));

    let pollRes;
    try {
      // POST rather than GET: browsers always attach the extension `Origin` to
      // a POST, and the app requires it to recognise the polling extension.
      pollRes = await fetchWithTimeout(
        pollUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
        PAIR_REQUEST_TIMEOUT_MS,
      );
    } catch (e) {
      console.warn(`${LOG} /pair/${id} poll failed on port ${cfg.port}`, e);
      await report("unreachable");
      return { ok: false, reason: "unreachable" };
    }

    if (pollRes.status === 404) {
      await report("expired");
      return { ok: false, reason: "expired" };
    }
    if (!pollRes.ok) {
      console.warn(`${LOG} /pair/${id} returned ${pollRes.status}`);
      await report("error");
      return { ok: false, reason: "error", status: pollRes.status };
    }

    let pollBody;
    try {
      pollBody = await pollRes.json();
    } catch {
      pollBody = null;
    }
    const status = pollBody?.status;

    if (status === "pending") continue;

    if (status === "approved") {
      const token = typeof pollBody.token === "string" ? pollBody.token : "";
      if (!token) {
        await report("error");
        return { ok: false, reason: "error", status: pollRes.status };
      }
      const port = typeof pollBody.port === "number" ? pollBody.port : cfg.port;
      await saveConfig({ token, port });
      await report("paired");
      return { ok: true, token, port };
    }

    if (status === "denied") {
      await report("denied");
      return { ok: false, reason: "denied" };
    }

    await report("error");
    return { ok: false, reason: "error", status: pollRes.status };
  }

  await report("expired");
  return { ok: false, reason: "expired" };
}

/** Is WingHarness running and reachable? A short timeout keeps a dead port snappy. */
async function pingApp(cfg) {
  try {
    const res = await fetchWithTimeout(`${baseUrl(cfg)}/ping`, {}, 1500);
    return res.ok;
  } catch (e) {
    console.warn(`${LOG} /ping failed on port ${cfg.port}`, e);
    return false;
  }
}

/**
 * Probe reachability *and* token validity in one call. Posting an empty body to
 * `/add` distinguishes the two: WingHarness answers 401 for a bad token but 400
 * ("no URL given") once the token checks out — so a 400 means "reachable and
 * paired".
 * Returns "ok" | "bad-token" | "unreachable".
 */
async function verifyApp(cfg) {
  let res;
  try {
    res = await fetchWithTimeout(
      `${baseUrl(cfg)}/add`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.token}`,
        },
        body: "{}",
      },
      1500,
    );
  } catch (e) {
    console.warn(`${LOG} /add probe failed on port ${cfg.port}`, e);
    return "unreachable";
  }
  if (res.status === 401) return "bad-token";
  // 400 = authed but no URL (expected); any 2xx would also mean authed.
  return "ok";
}

/** Hand a download to WingHarness. Throws on a non-OK reply so callers can react. */
async function sendToApp(cfg, { url, referrer, filename }) {
  const headers = {};
  const cookie = await cookieHeader(url);
  if (cookie) headers["Cookie"] = cookie;
  if (referrer) headers["Referer"] = referrer;
  headers["User-Agent"] = navigator.userAgent;

  const body = { url, headers };
  // Pass the name the browser would have used, when we know a better one than the
  // URL's last segment; WingHarness sanitizes it and files the download under it.
  if (filename) body.filename = filename;

  const res = await fetch(`${baseUrl(cfg)}/add`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.token}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`WingHarness returned ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return res.json();
}

/** Cookies WingHarness should replay for `url`, as a `Cookie` header, or null if none. */
async function cookieHeader(url) {
  try {
    const cookies = await B.cookies.getAll({ url });
    if (!cookies.length) return null;
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  } catch (e) {
    console.warn(`${LOG} could not read cookies`, e);
    return null;
  }
}

/** `fetch` with an abort-based timeout, since a dead port can hang otherwise. */
async function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Only http(s) downloads make sense to hand off — WingHarness can't fetch a
 *  browser's blob:/data:/filesystem URLs, which only exist inside that browser. */
function isHandoffable(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

/** The filename from a Content-Disposition header value, or null. Handles the
 *  RFC 5987 `filename*=UTF-8''…` form and the plain quoted/unquoted `filename=`. */
function contentDispositionName(value) {
  if (!value) return null;
  const star = /filename\*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(value);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // Malformed encoding — fall through to the plain form.
    }
  }
  const plain = /filename=\s*"?([^";]+)"?/i.exec(value);
  return plain ? plain[1].trim() : null;
}

/** Last path segment of a filesystem path (handles / and \), or null. */
function basename(path) {
  if (!path) return null;
  const seg = path.split(/[\\/]/).pop();
  return seg && seg.trim() ? seg.trim() : null;
}
