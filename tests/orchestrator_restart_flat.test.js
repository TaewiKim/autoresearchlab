"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");
const { spawnSync } = require("child_process");

// MEASURED ON cycle-a-20260919, 2026-12-02: each restart nested the
// next orchestrator under the last, leaving five launchers parked in one
// container. Every run must now be a child of the outermost process.
test("restarts are started by the outermost orchestrator, not nested under the last", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "restart-flat-"));
  const log = path.join(cwd, "runs.jsonl");
  const maintainer = path.resolve(__dirname, "..", "src", "orchestrator", "maintainer.js");
  const launcher = path.join(cwd, "launcher.js");
  fs.writeFileSync(launcher, `
const fs = require("fs");
const { restartOrchestrator } = require(${JSON.stringify(maintainer)});
const depth = Number(process.env.RESEARCHLAB_MAINTAINER_RESTART_DEPTH || "0");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, depth }) + "\\n");
if (depth < 3) restartOrchestrator({ cwd: ${JSON.stringify(cwd)}, cycleId: "c", runId: "r" + depth });
process.exit(0);
`);
  const result = spawnSync(process.execPath, [launcher], {
    cwd,
    env: { ...process.env, RESEARCHLAB_MAINTAINER_RESTART: "1", RESEARCHLAB_MAINTAINER_RESTART_DEPTH: "0" },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const runs = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(runs.map((run) => run.depth), [0, 1, 2, 3]);
  const top = runs[0].pid;
  assert.ok(runs.slice(1).every((run) => run.ppid === top), `every run is a child of the outermost: ${JSON.stringify(runs)}`);
});
