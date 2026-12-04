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
      "Which real-world problem does the successor answer: who faces it, in which released system, benchmark or practice, and what shows that it occurs there?",
      "Which successor, if any, does the evidence now support selecting for that problem?",
      "If none qualifies yet, what is the next piece of work that would qualify one, and which role should run it?",
    ],
    // OWNER DECISION 2026-12-04. MEASURED ON cycle-a-20260919: this
    // order went out for five days after the lead was withdrawn, and the lead
    // that ended the vacancy went from idea to selection in three hours on a
    // condition only the cycle's own panel had. An open lead is not an emergency.
    description:
      "The lead is withdrawn, so there is no conclusion or gate score to raise. Start from the problem, not from what is ready to run: " +
      "name the real-world problem the successor answers (who faces it, in which released system, benchmark or practice, and the evidence that it occurs there), " +
      "then select a successor that tests it on the condition where it occurs, or order the work that would qualify one -- reading the released assets first. " +
      "Leaving the lead open while the problem is re-derived is a valid decision; a lead chosen because its instrument was ready is not.",
  };
}

module.exports = { leadIsWithdrawn, successorDecisionAction };
