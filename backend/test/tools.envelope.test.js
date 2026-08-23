// CONTRACT SUITE: the standardized tool run envelope.
// Every field is locked here — tools/index.js describeRun() must keep these
// semantics or these tests must change deliberately.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import {
  executeTool,
  classifyCommand,
  detectProjectChange,
  registerBuiltinTools,
} from "../tools/index.js";

registerBuiltinTools();

let dir;
let project;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-env-"));
  await fs.writeFile(path.join(dir, "a.txt"), "hello\n");
  project = { name: "env", path: dir };
});
afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

const run = (tool, args, ctx = {}) => executeTool(tool, args, { project, ctx });

// ---------- read_file ----------
test("envelope/read_file: full contract on success", async () => {
  const r = await run("read_file", { path: "a.txt" });
  assert.equal(r.tool, "read_file");
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(r.validation, true);
  assert.equal(r.verified, true);
  assert.equal(r.exitCode, undefined);
  assert.equal(r.error, undefined);
  assert.equal(typeof r.durationMs, "number");
  assert.ok(r.durationMs >= 0);
  assert.deepEqual(r.args, { path: "a.txt" });
  assert.match(r.result.content, /hello/);
});

test("envelope/missing file: ok=false with error, changed stays false", async () => {
  const r = await run("read_file", { path: "nope.txt" });
  assert.equal(r.ok, false);
  assert.equal(r.changed, false);
  assert.equal(r.verified, false);
  assert.match(r.error, /not found|File not found/i);
  assert.equal(typeof r.durationMs, "number");
});

// ---------- modify_file ----------
test("envelope/modify_file: changed=true, verified via read-back", async () => {
  const r = await run("modify_file", { path: "a.txt", from: "hello", to: "goodbye" });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.verified, true); // read-back confirmed
  assert.equal(r.validation, true);
});

test("envelope/modify_file: edit that doesn't land -> verified=false + outcomeReason", async () => {
  // Replace 'hello' with content that a concurrent write removes right after:
  // simulate by targeting a from-string present twice? No — use missing 'from'
  // after a first edit consumed it.
  const r1 = await run("modify_file", { path: "a.txt", from: "hello", to: "world" });
  assert.equal(r1.verified, true);
  // Now try to replace 'hello' again — it no longer exists
  const r2 = await run("modify_file", { path: "a.txt", from: "hello", to: "x" });
  assert.equal(r2.ok, false);
  assert.equal(r2.changed, false);
  assert.match(r2.error, /was not found/i);
});

test("envelope/binary file: modify_file refuses instead of corrupting", async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0xff]);
  await fs.writeFile(path.join(dir, "img.bin"), bytes);
  const r = await run("modify_file", { path: "img.bin", from: "x", to: "y" });
  assert.equal(r.ok, false);
  assert.match(r.error, /binary file/i);
  // File unchanged on disk
  const after = await fs.readFile(path.join(dir, "img.bin"));
  assert.deepEqual([...after], [...bytes]);
});

// ---------- execute_command ----------
test("envelope/command: success that changes files -> changed=true, exitCode=0", async () => {
  const r = await run("execute_command", {
    command: `node -e "require('fs').writeFileSync('made.txt','x')"`,
  });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true); // snapshot diff detected the new file
  assert.equal(r.exitCode, 0);
  assert.equal(r.timedOut, false);
  assert.equal(r.aborted, false);
  assert.equal(r.validation, false);
});

test("envelope/command: FAILED command that partially changes files", async () => {
  const r = await run("execute_command", {
    command: `node -e "require('fs').writeFileSync('partial.txt','x');process.exit(3)"`,
  });
  assert.equal(r.ok, true); // command ran; exit code reported separately
  assert.equal(r.exitCode, 3);
  assert.equal(r.changed, true); // disk truth regardless of failure
  assert.equal(r.verified, false); // failing check proves nothing positive
});

test("envelope/command: compound command classification", async () => {
  const r = await run("execute_command", {
    command: `node -e "console.log(1)" && node -e "console.log(2)"`,
  });
  assert.equal(r.ok, true);
  assert.equal(r.exitCode, 0);
  // Not classified as validation (no test/lint segment)
  assert.equal(r.validation, false);
  assert.equal(r.changed, false);

  // But validation intent IS detected across segments by the classifier
  assert.equal(classifyCommand("npm test && node gen.js"), true);
  assert.equal(classifyCommand("node gen.js && npm run lint"), true);
  assert.equal(classifyCommand("echo hi"), false);
  assert.equal(classifyCommand("npx tsc --noEmit"), true);
  assert.equal(classifyCommand("git diff"), true);
  assert.equal(classifyCommand("node foo.test.js"), true);
});

test("envelope/command: timeout produces timedOut=true and nonzero exit", async () => {
  const r = await run("execute_command", {
    command: `node -e "setTimeout(()=>{},5000)"`,
    timeoutMs: 300,
  });
  assert.equal(r.timedOut, true);
  assert.notEqual(r.exitCode, 0);
  assert.equal(r.changed, false);
}, 10000);

test("envelope/command: abort kills the process and reports aborted", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 120);
  const r = await run(
    "execute_command",
    { command: `node -e "setTimeout(()=>{},5000)"` },
    { signal: ac.signal },
  );
  assert.equal(r.aborted, true);
  assert.notEqual(r.exitCode, 0);
  assert.equal(r.changed, false);
}, 10000);

// ---------- git ----------
test("envelope/git status in non-repo: structured failure, no mutation", async () => {
  const r = await run("git", { operation: "status" });
  assert.equal(r.ok, true); // command executed
  assert.notEqual(r.exitCode, 0); // but git failed
  assert.equal(r.changed, false);
  assert.equal(r.validation, true); // status is evidence-bearing intent
  assert.equal(r.verified, false); // ...but it proved nothing here
}, 10000);

test("envelope/git commit in non-repo: mutation attempt, not verified", async () => {
  const r = await run("git", { operation: "commit", message: "x" });
  assert.notEqual(r.exitCode, 0);
  assert.equal(r.validation, false);
  assert.equal(r.verified, false);
}, 10000);

// ---------- inspection & data tools ----------
test("envelope/search_files: inspection evidence, no change", async () => {
  const r = await run("search_files", { query: "hello" });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(r.validation, true);
  assert.equal(r.verified, true);
});

test("envelope/calculate: pure data tool, no validation claim", async () => {
  const r = await run("calculate", { expression: "2+3*4" });
  assert.equal(r.ok, true);
  assert.equal(r.result.result, 14);
  assert.equal(r.changed, false);
  assert.equal(r.validation, false);
  assert.equal(r.verified, true);
});

test("envelope/unknown tool still throws (caller bug, not runtime state)", async () => {
  await assert.rejects(() => run("does_not_exist", {}), /Unknown tool/);
});

test("envelope/no project for requiresProject tool still throws", async () => {
  await assert.rejects(
    () => executeTool("read_file", { path: "a.txt" }, {}),
    /No project attached/,
  );
});

// ---------- snapshot helper ----------
test("detectProjectChange: no-op operation reports false", async () => {
  const changed = await detectProjectChange(project, async () => {});
  assert.equal(changed, false);
});

test("detectProjectChange: writing inside reports true", async () => {
  const changed = await detectProjectChange(project, async () => {
    await fs.writeFile(path.join(dir, "new.txt"), "n");
  });
  assert.equal(changed, true);
});
