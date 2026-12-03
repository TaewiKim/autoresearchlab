"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { __private: { detectTriggers } } = require("../src/orchestrator/maintainer");

test("clean agent blocker reports do not form a repeated runtime failure", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rl-maintainer-blocked-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const cycleId = "cycle-a-20260919";
  const lanes = {
    "followup-illustrator-51": "Queried figure gate fields at the wrong nesting level",
    "followup-illustrator-55": "Did not read the full role plan or the result tables",
    "followup-illustrator-63": "Could not establish the analysis commit for the source tables",
    "followup-illustrator-65": "Could not source an authenticated recorded start for the figure",
  };

  // MEASURED ON cycle-a-20260919, 2026-12-02: these four lanes
  // reported different blockers after clean exits, but the identical recovery
  // message produced repeated_failure:illustrator|failed|6067f25355e6.
  const writeResults = (overrides = {}) => {
    for (const [laneId, reason] of Object.entries(lanes)) {
      const dir = path.join(cwd, ".research-lab", "lanes", cycleId, laneId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({
        lane_id: laneId,
        status: "failed",
        completed_at: "2026-12-02T11:00:00Z",
        failure_category: null,
      }));
      fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({
        status: "failed",
        error: "agent reported status=blocked despite a successful process exit; lane reclassified as failed for recovery",
        returncode: 0,
        timed_out: false,
        stalled_stream: false,
        model_reported_blocked: true,
        retryable: true,
        stderr: "WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)\n",
        extracted_json: { status: "blocked", reason },
        ...overrides,
      }));
    }
  };
  const find = () => detectTriggers({
    cwd,
    cycleId,
    state: { lane_watermark: "2026-12-02T09:00:00Z" },
    progress: {},
    now: Date.parse("2026-12-02T12:05:13.722Z"),
  });

  writeResults();
  assert.deepEqual(find(), []);

  for (const realFailure of [
    { error: "agent runtime returned an execution-error payload despite a successful process exit" },
    { model_reported_execution_error: true },
    { returncode: 1 },
    { timed_out: true },
    { stalled_stream: true },
  ]) {
    writeResults(realFailure);
    const triggers = find();
    assert.deepEqual(triggers.map((trigger) => trigger.kind), ["repeated_failure"]);
    assert.deepEqual(triggers[0].lane_ids, Object.keys(lanes));
  }
});
