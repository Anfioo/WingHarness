// Adapted from moin (MIT), https://github.com/exxvius/moin — see PRIVACY.md.
//
// Toolbar popup: live connection status, quick pairing and the capture
// switches. Settings save as they change, like the options page; the longer
// explanations and the About card stay there.

const portEl = document.getElementById("port");
const tokenEl = document.getElementById("token");
const enabledEl = document.getElementById("enabled");
const autoEl = document.getElementById("autoCapture");
const testEl = document.getElementById("test");
const pairEl = document.getElementById("pair");
const statusCardEl = document.getElementById("status-card");
const statusEl = document.getElementById("status");
const saveErrorEl = document.getElementById("saveError");
const versionEl = document.getElementById("version");
const openOptionsEl = document.getElementById("openOptions");

document.documentElement.lang = B.i18n.getUILanguage();
applyI18n(document);
versionEl.textContent = `v${B.runtime.getManifest().version}`;

let initialized = false;
let testing = false;
let checkQueued = false;
let pairing = false;
// Bumped on every input edit, so a slow connection check can never overwrite
// the state of a value the user has already changed.
let inputVersion = 0;

// Pairing states that should show in the status card while there is no token.
const PAIR_STATUS = {
  pending: ["popupPairing", "muted"],
  denied: ["popupPairDenied", "bad"],
  unreachable: ["popupPairUnreachable", "bad"],
  expired: ["popupPairExpired", "bad"],
  error: ["popupPairError", "bad"],
  unconfigured: ["popupPairError", "bad"],
};

function setState(key, state) {
  statusEl.textContent = t(key);
  statusCardEl.dataset.state = state;
}

function showPairState(state) {
  const entry = PAIR_STATUS[state];
  if (!entry) return false;
  setState(entry[0], entry[1]);
  return true;
}

function setSaveError(visible) {
  saveErrorEl.textContent = visible ? t("statusSaveFailed") : "";
  saveErrorEl.hidden = !visible;
}

async function save(patch) {
  try {
    await saveConfig(patch);
    setSaveError(false);
  } catch {
    setSaveError(true);
  }
}

function parsePort(raw) {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function validatePort(showValidity = false) {
  const ok = parsePort(portEl.value) !== null;
  portEl.setCustomValidity(ok ? "" : t("portHint"));
  if (ok) portEl.removeAttribute("aria-invalid");
  else portEl.setAttribute("aria-invalid", "true");
  if (!ok && showValidity) portEl.reportValidity();
  return ok;
}

/** Probe WingHarness with the current port and token, unless the fields were just edited. */
async function checkConnection() {
  const token = tokenEl.value.trim();
  if (!token) {
    setState("popupNotPaired", "muted");
    return;
  }
  const port = parsePort(portEl.value);
  if (port === null) return;
  if (testing) {
    checkQueued = true;
    return;
  }
  const requestVersion = inputVersion;
  testing = true;
  testEl.disabled = true;
  testEl.setAttribute("aria-busy", "true");
  setState("statusTesting", "muted");
  try {
    const result = await verifyApp({ port, token });
    if (requestVersion !== inputVersion) return;
    if (result === "ok") setState("statusConnected", "ok");
    else if (result === "bad-token") setState("statusBadToken", "bad");
    else setState("statusUnreachable", "bad");
  } finally {
    testing = false;
    testEl.disabled = false;
    testEl.removeAttribute("aria-busy");
    if (checkQueued) {
      checkQueued = false;
      void checkConnection();
    }
  }
}

/** Ask the background worker to pair (it dedupes and owns the poll loop). */
async function requestPair(force) {
  if (pairing) return;
  pairing = true;
  pairEl.disabled = true;
  pairEl.setAttribute("aria-busy", "true");
  setState("popupPairing", "muted");
  try {
    const result = await B.runtime.sendMessage({ type: "wingharness-pair", force });
    if (result?.ok) {
      const cfg = await loadConfig();
      if (!tokenEl.value.trim() || document.activeElement !== tokenEl) {
        tokenEl.value = cfg.token;
      }
      if (parsePort(portEl.value) !== cfg.port) portEl.value = String(cfg.port);
      validatePort(false);
      inputVersion += 1;
      await checkConnection();
    } else if (force || !tokenEl.value.trim()) {
      const reason = result?.reason || "error";
      if (!showPairState(reason)) setState("popupPairError", "bad");
    }
  } catch {
    if (force || !tokenEl.value.trim()) {
      if (!showPairState("error")) setState("popupPairError", "bad");
    }
  } finally {
    pairing = false;
    pairEl.disabled = false;
    pairEl.removeAttribute("aria-busy");
  }
}

async function init() {
  testEl.disabled = true;
  pairEl.disabled = true;
  let cfg = null;
  try {
    cfg = await loadConfig();
    portEl.value = String(cfg.port);
    tokenEl.value = cfg.token;
    enabledEl.checked = cfg.enabled;
    autoEl.checked = cfg.autoCapture;
  } catch {
    setSaveError(true);
  } finally {
    validatePort(false);
    initialized = true;
    testEl.disabled = false;
    pairEl.disabled = false;
  }
  await checkConnection();
  if (cfg && !cfg.token) {
    // Show the last known pairing state, then ask the background to pair
    // (non-force; it reuses an in-flight request if one is already running).
    const stored = await loadPairState();
    if (stored?.state && stored.state !== "paired") showPairState(stored.state);
    void requestPair(false);
  }
}

portEl.addEventListener("input", () => {
  inputVersion += 1;
  setState("statusNotTested", "muted");
  validatePort(false);
  const port = parsePort(portEl.value);
  if (initialized && port !== null) void save({ port });
});

tokenEl.addEventListener("input", () => {
  inputVersion += 1;
  const token = tokenEl.value.trim();
  if (token) setState("statusNotTested", "muted");
  else setState("popupNotPaired", "muted");
  if (initialized) void save({ token });
});

enabledEl.addEventListener("change", () => {
  if (initialized) void save({ enabled: enabledEl.checked });
});

autoEl.addEventListener("change", () => {
  if (initialized) void save({ autoCapture: autoEl.checked });
});

testEl.addEventListener("click", async () => {
  if (!initialized || testing) return;
  if (!validatePort(true)) {
    portEl.focus();
    return;
  }
  const token = tokenEl.value.trim();
  if (!token) {
    setState("statusPasteToken", "bad");
    tokenEl.focus();
    return;
  }
  await checkConnection();
});

pairEl.addEventListener("click", () => {
  if (!initialized || pairing) return;
  void requestPair(true);
});

openOptionsEl.addEventListener("click", async () => {
  try {
    await B.runtime.openOptionsPage();
  } finally {
    window.close();
  }
});

// The background worker may finish pairing after the popup opened (and while it
// stays open). Fill in the saved token/port and refresh the status card.
B.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  if (!("token" in changes || "port" in changes || "pairState" in changes)) return;
  let cfg;
  try {
    cfg = await loadConfig();
  } catch {
    return;
  }
  let changed = false;
  if ("port" in changes && document.activeElement !== portEl) {
    const next = String(cfg.port);
    if (portEl.value !== next) {
      portEl.value = next;
      validatePort(false);
      changed = true;
    }
  }
  if ("token" in changes && document.activeElement !== tokenEl) {
    if (tokenEl.value.trim() !== cfg.token) {
      tokenEl.value = cfg.token;
      changed = true;
    }
  }
  if ("pairState" in changes && !cfg.token) {
    const state = changes.pairState?.newValue?.state;
    if (state) showPairState(state);
  }
  if (changed) {
    inputVersion += 1;
    await checkConnection();
  }
});

init();
