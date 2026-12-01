"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { buildConclusionReview } = require("../src/reporting/conclusion_review");
const { runtimeRoot } = require("../src/runtime/native_client");

// cycle-a-20260919, 2026-11-28/29: the lead was withdrawn on 11-25 but
// this review kept reading "approval-ready, 79" from the retired lead's rubric
// and recommending seven score-driven routes. Directors spent 26 hours auditing
// them and opened no other lane.
const SUMMARY = {
  conclusion_readiness_score: 79,
  conclusion_readiness_band: "approval-ready",
  conclusion_blockers: ["Technical quality: methodological validation is still not strong enough"],
  conclusion_rubric: [
    { name: "technical_quality", score: 64, reasons: ["methodological validation is still not strong enough"] },
    { name: "novelty", score: 90, reasons: [] },
  ],
  claim_count: 1,
  hypothesis_quality_score: 10,
  derivable_hypothesis_candidates: [{ statement: "candidate A" }],
  schema_quality: {},
  reasoning_graph: {},
  open_validation_gaps: [],
};

function lab(leadStatus) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cr-withdrawn-"));
  const root = runtimeRoot(cwd);
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  if (leadStatus) {
    fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: leadStatus }));
  }
  return cwd;
}

function review(cwd) {
  return buildConclusionReview({ cwd, cycleId: "cyc", researcherView: { summary: SUMMARY, jsonPath: null }, fs }).review;
}

test("a withdrawn lead leaves the conclusion unscored and asks only for the successor decision", () => {
  const r = review(lab("withdrawn"));
  assert.equal(r.conclusion_score, null);
  assert.equal(r.conclusion_band, "inapplicable-no-lead");
  assert.equal(r.raw_conclusion_score, 79, "the historical value stays for audit");
  assert.deepEqual(r.conclusion_blockers, []);
  assert.equal(r.recommended_followup_actions.length, 1);
  const [action] = r.recommended_followup_actions;
  assert.equal(action.type, "lab_director_requery_followup");
  assert.equal(action.current_score, null);
  assert.match(action.description, /lead is withdrawn/);
  assert.doesNotMatch(JSON.stringify(r.recommended_followup_actions), /hypothesis_regeneration/);
});

// OWNER DECISION 2026-12-01 (independent_gate_verdict.js): a selected lead's
// conclusion carries the independent gate's verdict, not the readiness
// heuristic. MEASURED 2026-11-30: the gate approved the yaw-cut lead at 85 with
// its confirmation done while the heuristic held the conclusion at 76
// (technical_quality 68 against the gatekeepers' 88), so writing never began.
function writeGate(cwd, gate) {
  fs.writeFileSync(path.join(runtimeRoot(cwd), "state", "cyc-gate-review.json"), JSON.stringify(gate));
}
const APPROVED_GATE = {
  gatekeeper_review_status: "parsed", gate_passed: true, mode: "approve", score: 85,
  gatekeeper_pending_rubrics: [], gatekeeper_unconfirmed_rubrics: [],
  rubric: [
    { name: "novelty", score: 82 }, { name: "technical_quality", score: 88 },
    { name: "reproducibility", score: 88 }, { name: "clarity", score: 87 }, { name: "impact", score: 78 },
  ],
};

test("a selected lead before any independent review has no conclusion score and asks for nothing", () => {
  const r = review(lab("selected"));
  assert.equal(r.conclusion_score, null);
  assert.equal(r.conclusion_band, "awaiting-independent-review");
  assert.equal(r.conclusion_gate_passed, false);
  assert.equal(r.independent_gate_eligible, true, "the gate reviews as soon as there is evidence");
  assert.deepEqual(r.recommended_followup_actions, []);
  assert.deepEqual(r.conclusion_blockers, []);
  assert.equal(r.raw_conclusion_score, 79, "the heuristic stays on record");
  assert.equal(typeof r.heuristic_readiness_score, "number");
});

test("a confirmed gate approval passes the conclusion with the gatekeepers' scores", () => {
  const cwd = lab("selected");
  writeGate(cwd, APPROVED_GATE);
  const r = review(cwd);
  assert.equal(r.conclusion_gate_passed, true);
  assert.equal(r.conclusion_score, 85);
  assert.equal(r.conclusion_band, "gate-approved");
  assert.deepEqual(r.conclusion_rubric.map((item) => [item.name, item.score]),
    [["novelty", 82], ["technical_quality", 88], ["reproducibility", 88], ["clarity", 87], ["impact", 78]]);
  const legacy = JSON.parse(fs.readFileSync(path.join(runtimeRoot(cwd), "state", "cyc-approval-review.json"), "utf8"));
  assert.equal(legacy.approval_gate_passed, true);
});

test("a gate that has not passed, or is re-reviewing, does not pass the conclusion", () => {
  const cwd = lab("selected");
  writeGate(cwd, { ...APPROVED_GATE, gate_passed: false, mode: "refine", score: 16,
    gatekeeper_pending_rubrics: ["technical_quality", "reproducibility", "clarity", "impact"],
    rubric: APPROVED_GATE.rubric.map((item) => item.name === "novelty" ? item : { ...item, score: 0 }) });
  const r = review(cwd);
  assert.equal(r.conclusion_gate_passed, false);
  assert.equal(r.conclusion_band, "under-independent-review");
  assert.deepEqual(r.conclusion_rubric.map((item) => item.name), ["novelty"], "pending rubrics are not scores");
  writeGate(cwd, { ...APPROVED_GATE, gatekeeper_review_status: "missing" });
  assert.equal(review(cwd).conclusion_gate_passed, false, "a placeholder gate rubric is not a review");
});

// The approval review is written separately and the gate reads both: on
// 2026-11-29 it still wrote "approval-ready, 80" with nine routes after the
// conclusion review had gone quiet.
test("a withdrawn lead leaves the approval review unscored too", () => {
  const { buildApprovalReview } = require("../src/reporting/approval_review");
  const summary = { ...SUMMARY, approval_readiness_score: 80, approval_readiness_band: "approval-ready",
    approval_rubric: SUMMARY.conclusion_rubric, approval_blockers: SUMMARY.conclusion_blockers };
  const withdrawn = buildApprovalReview({ cwd: lab("withdrawn"), cycleId: "cyc", researcherView: { summary, jsonPath: null } }).review;
  assert.equal(withdrawn.approval_readiness_score, null);
  assert.equal(withdrawn.approval_readiness_band, "inapplicable-no-lead");
  assert.equal(withdrawn.approval_gate_passed, false);
  assert.deepEqual(withdrawn.recommended_followup_actions.map((a) => a.type), ["lab_director_requery_followup"]);
  const selectedCwd = lab("selected");
  writeGate(selectedCwd, APPROVED_GATE);
  const selected = buildApprovalReview({ cwd: selectedCwd, cycleId: "cyc", researcherView: { summary, jsonPath: null } }).review;
  assert.equal(selected.approval_readiness_score, 85);
  assert.equal(selected.approval_gate_passed, true);
  assert.equal(selected.heuristic_approval_readiness_score, 80);
});
