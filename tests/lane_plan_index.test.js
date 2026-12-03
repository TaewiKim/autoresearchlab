"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { MAX_PLAN_BYTES, lanePlanIndex } = require("../src/reporting/lane_plan_index");
const { externalValidationGateReview } = require("../src/reporting/reviews/gate/external_validation");

// MEASURED ON cycle-a-20260919, 2026-12-03: every refresh parsed the
// role plan of all 11,447 lanes (about 200 KB each) to find the lanes that tried
// an external validation, and a lane-end refresh was killed at its 180 s limit
// before it wrote the paper review. The plans are now parsed once.
const CYCLE = "cyc";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lane-plan-index-"));
  const lanes = path.join(root, "lanes", CYCLE);
  const lane = (name, plan, status) => {
    const dir = path.join(lanes, name);
    fs.mkdirSync(dir, { recursive: true });
    if (plan !== undefined) fs.writeFileSync(path.join(dir, "role-plan.json"), typeof plan === "string" ? plan : JSON.stringify(plan));
    if (status) fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status }));
    return dir;
  };
  return { root, lanes, lane };
}

test("each lane's plan is parsed once and read again only when the file changes", () => {
  const { root, lanes, lane } = fixture();
  lane("followup-analyst-1", {
    role: "analyst", action_type: "external_validation_followup", target_rubric: "external_validity",
    planner_metadata: { target_rubric: "other", review_action: { type: "sensitivity_followup" } },
    context: "x".repeat(4000),
  }, "completed");
  lane("followup-analyst-2", { role: "analyst", task_type: "negative_control_followup" }, "completed");
  // A whole second, so the time can be put back exactly below.
  const planPath = path.join(lanes, "followup-analyst-2", "role-plan.json");
  const written = new Date("2026-12-03T10:00:00Z");
  fs.utimesSync(planPath, written, written);
  lane("followup-scout-3", undefined, null);
  lane("followup-scout-4", "{ not json", "completed");
  lane("followup-scout-5", `{"role":"scout","pad":"${"y".repeat(MAX_PLAN_BYTES)}"}`, "completed");

  const first = lanePlanIndex({ root, cycleId: CYCLE });
  assert.deepEqual([...first.keys()].sort(), [
    "followup-analyst-1", "followup-analyst-2", "followup-scout-3", "followup-scout-4", "followup-scout-5",
  ]);
  const one = first.get("followup-analyst-1");
  assert.deepEqual(
    [one.role, one.action_type, one.target_rubric, one.planner_target_rubric, one.review_action_type],
    ["analyst", "external_validation_followup", "external_validity", "other", "sensitivity_followup"],
  );
  assert.equal(first.get("followup-analyst-2").task_type, "negative_control_followup");
  assert.equal(first.get("followup-scout-3"), null, "a lane without a plan has no entry yet");
  assert.equal(first.get("followup-scout-4").unreadable, true);
  assert.equal(first.get("followup-scout-5").oversize, true, "a plan too large to parse is not parsed");
  assert.equal(first.get("followup-scout-5").role, undefined);

  const file = path.join(root, "state", `${CYCLE}-lane-plan-index.json`);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(stored.version, 1);
  assert.deepEqual(Object.keys(stored.lanes).sort(), [
    "followup-analyst-1", "followup-analyst-2", "followup-scout-4", "followup-scout-5",
  ]);
  assert.equal(fs.statSync(file).size < 2000, true, "the index keeps the short fields, not the plans");

  // Same size and time: the plan is not opened again. The words on disk are
  // changed underneath to show it; nothing in the harness does this.
  const before = fs.statSync(planPath);
  fs.writeFileSync(planPath, JSON.stringify({ role: "analyst", task_type: "negative_control_followuX" }));
  fs.utimesSync(planPath, written, written);
  assert.deepEqual([fs.statSync(planPath).size, fs.statSync(planPath).mtimeMs], [before.size, before.mtimeMs]);
  assert.equal(lanePlanIndex({ root, cycleId: CYCLE }).get("followup-analyst-2").task_type, "negative_control_followup");

  // A rewritten plan (the dispatcher refreshes one before launch) is read again.
  const later = new Date(written.getTime() + 5000);
  fs.utimesSync(planPath, later, later);
  assert.equal(lanePlanIndex({ root, cycleId: CYCLE }).get("followup-analyst-2").task_type, "negative_control_followuX");

  // A plan written after the lane was first seen is picked up; a lane that is
  // gone leaves the index.
  fs.writeFileSync(path.join(lanes, "followup-scout-3", "role-plan.json"), JSON.stringify({ role: "scout" }));
  fs.rmSync(path.join(lanes, "followup-scout-4"), { recursive: true });
  const third = lanePlanIndex({ root, cycleId: CYCLE });
  assert.equal(third.get("followup-scout-3").role, "scout");
  assert.equal(third.has("followup-scout-4"), false);
  assert.equal("followup-scout-4" in JSON.parse(fs.readFileSync(file, "utf8")).lanes, false);

  // An index that cannot be read is rebuilt from the lanes.
  fs.writeFileSync(file, "{ truncated");
  assert.equal(lanePlanIndex({ root, cycleId: CYCLE }).get("followup-analyst-1").action_type, "external_validation_followup");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 1);

  assert.equal(lanePlanIndex({ root, cycleId: "no-such-cycle" }).size, 0);
});

test("the external-validation attempts are the completed lanes whose plan asked for one", () => {
  const { root, lane } = fixture();
  lane("followup-analyst-1", { role: "analyst", action_type: "external_validation_followup" }, "completed");
  lane("followup-analyst-2", { role: "analyst", action_type: " sensitivity_followup " }, "failed");
  lane("followup-analyst-3", { role: "analyst", action_type: "methods_followup",
    planner_metadata: { review_action: { type: "negative_control_followup" } } }, "completed");
  lane("followup-gatekeeper-4", { role: "gatekeeper", action_type: "independent_gate_review_followup",
    planner_metadata: { target_rubric: "external_validity" } }, "completed");
  lane("followup-analyst-5", { role: "analyst", action_type: "methods_followup" }, "completed");
  lane("followup-analyst-6", { task_type: "external_validation_analysis_followup" }, "completed");
  lane("followup-analyst-7", { role: "analyst", action_type: "external_validation_followup" }, null);
  lane("followup-analyst-8", "{ not json", "completed");

  const read = () => externalValidationGateReview({ root, cycleId: CYCLE, summary: {}, conclusionReadyForGate: true })
    .attempts.filter((attempt) => attempt.source === "lane")
    .sort((a, b) => a.lane_id.localeCompare(b.lane_id));
  const expected = [
    { source: "lane", lane_id: "followup-analyst-1", role: "analyst", action_type: "external_validation_followup", target_rubric: null, status: "completed" },
    { source: "lane", lane_id: "followup-analyst-3", role: "analyst", action_type: "methods_followup", target_rubric: null, status: "completed" },
    { source: "lane", lane_id: "followup-analyst-6", role: null, action_type: "external_validation_analysis_followup", target_rubric: null, status: "completed" },
    { source: "lane", lane_id: "followup-gatekeeper-4", role: "gatekeeper", action_type: "independent_gate_review_followup", target_rubric: "external_validity", status: "completed" },
  ];
  assert.deepEqual(read(), expected);
  // The second read comes from the index and says the same.
  assert.deepEqual(read(), expected);

  // A lane that finishes later is counted then: the status is read each time.
  fs.writeFileSync(path.join(root, "lanes", CYCLE, "followup-analyst-7", "final-status.json"), JSON.stringify({ status: "completed" }));
  assert.deepEqual(read().map((attempt) => attempt.lane_id), [
    "followup-analyst-1", "followup-analyst-3", "followup-analyst-6", "followup-analyst-7", "followup-gatekeeper-4",
  ]);
});
