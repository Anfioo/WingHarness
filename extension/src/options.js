// Adapted from moin (MIT), https://github.com/exxvius/moin — see PRIVACY.md.
//
// Options page logic. Reuses the globals from i18n.js (`t`, `applyI18n`) and
// shared.js (`B`, `loadConfig`, `saveConfig`, `verifyApp`), both loaded first.
// Settings save as they change.

const portEl = document.getElementById("port");
const tokenEl = document.getElementById("token");
const enabledEl = document.getElementById("enabled");
const autoEl = document.getElementById("autoCapture");
const testEl = document.getElementById("test");
const statusEl = document.getElementById("status");
const saveErrorEl = document.getElementById("saveError");
const versionEl = document.getElementById("version");

document.documentElement.lang = B.i18n.getUILanguage();
applyI18n(document);
versionEl.textContent = `v${B.runtime.getManifest().version}`;

let initialized = false;
let testing = false;
// Bumped on every input edit, so a slow test response can never overwrite the
// status of a value the user has already changed.
let inputVersion = 0;

function setStatus(key, kind) {
  statusEl.textContent = t(key);
  statusEl.className = `status ${kind ?? "muted"}`;
}

function clearStatus() {
  setStatus("statusNotTested", "muted");
}

function setSaveError(visible) {
  saveErrorEl.textContent = visible ? t("statusSaveFailed") : "";
  saveErrorEl.hidden = !visible;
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

async function save(patch) {
  try {
    await saveConfig(patch);
    setSaveError(false);
    return true;
  } catch {
    setSaveError(true);
    return false;
  }
}

async function init() {
  testEl.disabled = true;
  try {
    const cfg = await loadConfig();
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
  }
}

portEl.addEventListener("input", () => {
  inputVersion += 1;
  clearStatus();
  validatePort(false);
});

portEl.addEventListener("change", async () => {
  inputVersion += 1;
  clearStatus();
  if (!validatePort(false)) return; // keep the invalid draft; do not save or snap back
  if (!initialized) return;
  await save({ port: parsePort(portEl.value) });
});

tokenEl.addEventListener("input", () => {
  inputVersion += 1;
  clearStatus();
});

tokenEl.addEventListener("change", async () => {
  inputVersion += 1;
  clearStatus();
  if (!initialized) return;
  await save({ token: tokenEl.value.trim() });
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
    setStatus("statusPasteToken", "bad");
    tokenEl.focus();
    return;
  }
  const requestVersion = inputVersion;
  testing = true;
  testEl.disabled = true;
  testEl.setAttribute("aria-busy", "true");
  setStatus("statusTesting", "muted");
  try {
    const result = await verifyApp({ port: parsePort(portEl.value), token });
    if (requestVersion !== inputVersion) return; // edited while the test was in flight
    if (result === "ok") setStatus("statusConnected", "ok");
    else if (result === "bad-token") setStatus("statusBadToken", "bad");
    else setStatus("statusUnreachable", "bad");
  } finally {
    testing = false;
    testEl.disabled = false;
    testEl.removeAttribute("aria-busy");
  }
});

init();
