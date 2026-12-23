import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const moduleUrl = pathToFileURL(path.join(root, "edge-publish.mjs")).href;

async function run(mode) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "edge-test-"));
  try {
    const runner = path.join(temp, "runner.mjs");
    const output = path.join(temp, "output");
    const zip = path.join(temp, "wingharness-edge-0.1.1.zip");
    await writeFile(zip, "zip fixture");
    await writeFile(output, "");
    await writeFile(
      runner,
      `
const mode = process.env.MOCK_MODE;
const calls = [];
globalThis.fetch = async (url, options) => {
  calls.push(url.split("/submissions")[1] || "/submissions");
  if (mode === "success") return options.method === "POST"
    ? new Response(null, { status: 202, headers: { location: "op-1" } })
    : Response.json({ status: "Succeeded" });
  return new Response(JSON.stringify({ errorCode: mode === "inprogress" ? "InProgressSubmission" : "NoModulesUpdated" }), { status: 400 });
};
process.argv = ["node", "edge-publish.mjs", ${JSON.stringify(zip)}];
await import(${JSON.stringify(moduleUrl)});
console.log(JSON.stringify(calls));
`,
    );
    const result = spawnSync(process.execPath, [runner], {
      encoding: "utf8",
      env: {
        ...process.env,
        EDGE_PRODUCT_ID: "product",
        EDGE_CLIENT_ID: "client",
        EDGE_API_KEY: "key",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: output,
        MOCK_MODE: mode,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return {
      calls: JSON.parse(result.stdout.trim().split("\n").pop()),
      output: await readFile(output, "utf8"),
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test("Edge submission success records the submitted version", async () => {
  const result = await run("success");
  assert.deepEqual(result.calls, [
    "/draft/package",
    "/draft/package/operations/op-1",
    "/submissions",
    "/operations/op-1",
  ]);
  assert.match(result.output, /submitted=true/);
});

test("Edge duplicate review and unchanged package skip without recording", async () => {
  for (const mode of ["inprogress", "none"]) {
    const result = await run(mode);
    assert.deepEqual(result.calls, ["/draft/package"]);
    assert.doesNotMatch(result.output, /submitted=true/);
    assert.match(result.output, /No version recorded/);
  }
});
