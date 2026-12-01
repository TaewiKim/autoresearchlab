"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { buildConclusionReview } = require("../src/reporting/conclusion_review");
const hypothesisProgress = require("../src/reporting/hypothesis_progress");
const { runtimeRoot } = require("../src/runtime/native_client");

// cycle-g-v75: the ledger denied a pivot at 07:39 and 07:40; at 07:42 the
// CONCLUSION review created followup-lab-director-33 telling the director to
// "narrow, split, replace, or demote the lead hypotheses". It was a third
// requery path and it referenced the ledger zero times.
function labWithLedger(decision) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cr-ledger-"));
  // buildConclusionReview reads state under runtimeRoot(cwd), not cwd itself.
  const root = runtimeRoot(cwd);
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  // Write through the real appender: the ledger fail-closes on any record whose
  // audit_hash does not match, so a hand-written fixture reads as absent — which
  // is the correct treatment of a tampered record, and would have made this test
  // pass for the wrong reason.
  if (decision) {
    hypothesisProgress.appendDecisionEvent(root, "cyc", decision, fs, new Date(0).toISOString());
  }
  return cwd;
}

// A summary weak enough that hypothesisRegenerationActions fires.
const WEAK = {
  claim_count: 1,
  hypothesis_quality_score: 10,
  derivable_hypothesis_candidates: [],
  schema_quality: {},
  reasoning_graph: {},
  open_validation_gaps: [],
};

function requeryAction(root) {
  const review = buildConclusionReview({
    cwd: root,
    cycleId: "cyc",
    researcherView: { summary: WEAK, conclusion_score: 10, conclusion_blockers: ["alternative hypothesis families are still too limited"] },
    fs,
  });
  const actions = review?.review?.recommended_followup_actions || review?.recommended_followup_actions || [];
  return actions.find((a) => a.type === "lab_director_requery_followup");
}

// OWNER DECISION 2026-12-01 (independent_gate_verdict.js): the conclusion
// review no longer scores the lead or asks for work. That closes this third
// requery path outright: under any ledger decision it invites no replacement,
// because it invites nothing. The gate's requery carries the ledger's
// protection (gate/actions.js authoritativeGateFollowupActions).
for (const [label, decision] of [
  ["a deny", {
    decision: "deny",
    reason: "critical_memory_suppression_blocked_lead_still_improving",
    lead: "hyp:f199ba08",
    lead_statement: "primary_family=failure_boundary_modeling: fit overlap/ESS diagnostics",
    binding_rubric: { name: "reproducibility" },
  }],
  ["no decision", null],
  ["an allow", { decision: "allow", reason: "lead_stalled_pivot_permitted", lead: "hyp:abc" }],
]) {
  test(`under ${label} the conclusion review opens no requery or regeneration route`, () => {
    const review = buildConclusionReview({
      cwd: labWithLedger(decision),
      cycleId: "cyc",
      researcherView: { summary: WEAK, conclusion_score: 10, conclusion_blockers: ["alternative hypothesis families are still too limited"] },
      fs,
    }).review;
    assert.deepEqual(review.recommended_followup_actions, []);
    assert.equal(requeryAction(review.cwd || labWithLedger(decision)), undefined);
  });
}
