// Microsoft Edge Add-ons Update API v1.1 uses API key headers on /v1 endpoints.
import { appendFile, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { EDGE_PRODUCT_ID: product, EDGE_CLIENT_ID: client, EDGE_API_KEY: key } = process.env;
if (!client || !key || !/^[a-z0-9-]+$/i.test(product ?? "") || process.argv.length !== 3) {
  throw new Error("Expected Edge credentials, a product ID and one ZIP");
}
const base = `https://api.addons.microsoftedge.microsoft.com/v1/products/${product}/submissions`;
const headers = { Authorization: `ApiKey ${key}`, "X-ClientID": client };

function skipped(errorCode, message = "") {
  if (errorCode === "InProgressSubmission") return "a submission is already in review";
  if (errorCode === "NoModulesUpdated") return "no changes to submit";
  if (/^Can't publish extension as your extension submission is in progress[.]/i.test(message)) {
    return "a submission is already in review";
  }
  return null;
}

async function submit(path, body, type) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { ...headers, "Content-Type": type },
    redirect: "error",
    signal: AbortSignal.timeout(60000),
    body,
  });
  if (!response.ok) {
    if ([400, 409, 422].includes(response.status)) {
      const data = await response.json().catch(() => ({}));
      const reason = skipped(data.errorCode ?? data.code, data.message);
      if (reason) return reason;
    }
    throw new Error(`Edge submission failed: HTTP ${response.status}`);
  }
  const id = response.headers.get("location")?.split("/").pop();
  if (!id || !/^[a-z0-9-]+$/i.test(id)) throw new Error("Invalid Edge operation ID");
  for (let i = 0; i < 30; i++) {
    const result = await fetch(`${base}${path}/operations/${id}`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!result.ok) throw new Error(`Edge status failed: HTTP ${result.status}`);
    const { status, errorCode, message } = await result.json();
    if (status === "Succeeded") return;
    if (status === "Failed") {
      const reason = skipped(errorCode, message);
      if (reason) return reason;
    }
    if (status !== "InProgress") throw new Error(`Edge operation failed: ${errorCode ?? status}`);
    await delay(10000);
  }
  throw new Error("Edge operation timed out; check Partner Center before retrying");
}

const reason =
  (await submit("/draft/package", await readFile(process.argv[2]), "application/zip")) ||
  (await submit("", JSON.stringify({ notes: "Browser extension update" }), "application/json"));
const summary = reason
  ? `Edge skipped: ${reason}. No version recorded.`
  : "Edge update submitted for review, not yet approved.";
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
if (!reason && process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "submitted=true\n");
