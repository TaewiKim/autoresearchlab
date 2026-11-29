"use strict";
// A withdrawn lead has no conclusion or approval to score. Both review writers
// keep the historical values for audit and ask the Director only for the
// successor decision (cycle-a-20260919, 2026-11-28/29: the retired
// lead's "approval-ready, 79/80" kept seven to nine score-driven routes alive
// and directors spent 26 hours auditing them).
const path = require("path");
const { compactHypotheses, compactValidationGaps } = require("../shared/context_compaction");

function leadIsWithdrawn(root, cycleId, fs) {
  try {
    const lead = JSON.parse(fs.readFileSync(path.join(root, "state", `${cycleId}-lab-director-hypothesis.json`), "utf8"));
    return lead?.status === "withdrawn";
  } catch {
    return false;
  }
}

function successorDecisionAction(summary) {
  const derivableCandidates = Array.isArray(summary?.derivable_hypothesis_candidates)
    ? summary.derivable_hypothesis_candidates
    : [];
  const openValidationGaps = Array.isArray(summary?.open_validation_gaps) ? summary.open_validation_gaps : [];
  return {
    type: "lab_director_requery_followup",
    priority: "high",
    preferred_role: "lab-director",
    target_rubric: "hypothesis_strategy",
    target_score: null,
    current_score: null,
    lead_status: "withdrawn",
    blocker_reasons: [],
    candidate_count: derivableCandidates.length,
    candidate_hypotheses: compactHypotheses(derivableCandidates, 5),
    open_validation_gaps: compactValidationGaps(openValidationGaps, 5),
    challenge_questions: [
      "Which successor, if any, does the evidence now support selecting?",
      "If none qualifies yet, what is the next piece of work that would qualify one, and which role should run it?",
    ],
    description:
      "The lead is withdrawn, so there is no conclusion or gate score to raise. Decide the successor: select one when the evidence supports it, or order the work that would qualify one.",
  };
}

module.exports = { leadIsWithdrawn, successorDecisionAction };
