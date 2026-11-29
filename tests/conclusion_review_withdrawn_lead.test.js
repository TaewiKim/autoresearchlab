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

test("a selected lead is scored as before", () => {
  const r = review(lab("selected"));
  assert.equal(typeof r.conclusion_score, "number");
  assert.notEqual(r.conclusion_band, "inapplicable-no-lead");
  assert.ok(r.recommended_followup_actions.some((a) => a.type === "hypothesis_regeneration_followup"));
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
  const selected = buildApprovalReview({ cwd: lab("selected"), cycleId: "cyc", researcherView: { summary, jsonPath: null } }).review;
  assert.equal(typeof selected.approval_readiness_score, "number");
});
