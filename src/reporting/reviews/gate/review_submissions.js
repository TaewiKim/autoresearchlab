"use strict";

// What the research gate's reviewers are asked to judge, and when asking again
// is asking about the same thing.
//
// MEASURED ON cycle-a-20260919, 2026-09-19 to 2026-12-04: 2,106 rubric
// reviewers ran before a lead passed. 1,421 of them were briefed with no
// validation of the lead they were scoring, 1,147 judged a lead, rubric and
// validation the same rubric had already judged, and 908 ruled on a director's
// objection to a blocker (5,888 rulings, nearly all "uphold") with no new
// measurement behind the objection. On 2026-11-30 and 12-02 the yaw-cut lead
// took 41 reviewer lanes: six before any run, eight on runner 869, nine with no
// validation after an edit to the contract hid runner 869 from the gate, six on
// runner 872, one of a figure, and eleven rulings on the objections of four
// director lanes -- twice a second ruling on the same rubric for the same lane.
//
// OWNER DECISION 2026-12-04 (policy/review_rounds.js): the gate is to be passed
// within about a hundred reviews. Not by counting them out: a review is asked
// for when there is something new to judge.
//
//   1. The rubrics that judge the evidence are reviewed once the lead's
//      analysis contract has a verified primary measurement. A review of
//      evidence made before the measurement is set aside when the measurement
//      arrives (progress.js, superseded validation binding), so it bought
//      nothing. Novelty judges the claim against the literature and is
//      reviewed as soon as there is a claim.
//   2. An edit to the contract that changes neither the claim's statement nor
//      what was measured does not set a review aside (progress.js,
//      isBriefedOnSupersededLead).
//   3. A director's objection to a blocker is ruled on once. The ruling stands
//      while the evidence it was made on stands.
//
// One review, for the count, is the reviewers' reading of one lead on one
// measurement (or on none: the claim alone).

const crypto = require("crypto");
const { reviewPace } = require("../../../policy/review_rounds");

// The rubrics that judge the claim, not the evidence for it.
const CLAIM_RUBRICS = new Set(["novelty"]);
const ADJUDICATION_MODE = "lab_director_blocker_adjudication";

function statementDigest(statement) {
  const text = String(statement || "").replace(/\s+/g, " ").trim();
  return text ? crypto.createHash("sha256").update(text).digest("hex").slice(0, 16) : null;
}

// Whether the lead's current analysis contract has been measured. A cycle
// without the contract policy has no such notion and is always reviewable, and
// so is a lead whose dataset a run cannot be bound to (a contract binds a run
// through the dataset it executed: lead_evidence_match.js runnerLeadMatchScore).
function measurementState({ currentIdentity, progressSignals }) {
  const underContract = Boolean(currentIdentity?.analysis_contract_id) && !currentIdentity?.withdrawn
    && (currentIdentity?.dataset_keys || []).length > 0;
  const measured = !underContract || Number(progressSignals?.latestValidationLeadMatchScore) >= 3;
  return {
    under_contract: underContract,
    measured,
    analysis_contract_id: currentIdentity?.analysis_contract_id || null,
    validation_lane_id: underContract && measured ? progressSignals?.latestValidationLaneId || null : null,
  };
}

// The pending rubrics that are not asked for yet.
function rubricsAwaitingMeasurement(rubrics, state) {
  if (!state || state.measured) return [];
  return (rubrics || []).filter((rubric) => !CLAIM_RUBRICS.has(String(rubric)));
}

function normalizeBlocker(value) {
  return String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

// The same test the gate applies a ruling with (gate_blocker_dispositions.js).
function blockersMatch(left, right) {
  const a = normalizeBlocker(left);
  const b = normalizeBlocker(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 24 && (a.includes(b) || b.includes(a));
}

// Which of the director's blocker-review requests still need a ruling.
//
// `parsedReviews` is every review the cycle has, `currentAdjudications` the
// rulings of the reviews that still stand. A request is settled when the same
// director lane already had this rubric ruled on, or when a standing review
// ruled on that blocker.
function settleBlockerReviewRequests({ requests, directorLaneId, parsedReviews, currentAdjudications }) {
  const open = [];
  const settled = [];
  const lane = String(directorLaneId || "").trim();
  const ruledRubrics = new Map();
  for (const review of parsedReviews || []) {
    if (review?.briefed_review_mode !== ADJUDICATION_MODE) continue;
    if (!lane || String(review.briefed_director_lane_id || "").trim() !== lane) continue;
    const rubric = String(review.focus_rubric || "").trim();
    if (rubric && !ruledRubrics.has(rubric)) ruledRubrics.set(rubric, review.lane_id || null);
  }
  for (const request of requests || []) {
    if (!request || typeof request !== "object" || !request.blocker) continue;
    const rubric = String(request.target_rubric || "gate_independence").trim() || "gate_independence";
    const ruling = (currentAdjudications || []).find((item) => blockersMatch(request.blocker, item?.blocker));
    if (ruling) {
      settled.push({ ...request, settled_by: "standing_ruling", decision: ruling.decision || null,
        rationale: ruling.rationale || null });
    } else if (ruledRubrics.has(rubric)) {
      settled.push({ ...request, settled_by: "request_already_ruled", ruled_by_lane_id: ruledRubrics.get(rubric) });
    } else {
      open.push(request);
    }
  }
  return { open, settled };
}

// How many submissions the reviewers have judged: one per lead and measurement.
function judgedSubmissions(parsedReviews, currentLeadKey = null) {
  const all = new Set();
  const ofLead = new Set();
  const current = String(currentLeadKey || "").trim();
  for (const review of parsedReviews || []) {
    if (!review || review.briefed_while_withdrawn) continue;
    const lead = String(review.briefed_lead_key || "").trim() || "unstamped";
    const measurement = String(review.briefed_validation_lane_id || "").trim() || "claim";
    const key = `${lead}|${measurement}`;
    all.add(key);
    if (current && lead === current) ofLead.add(key);
  }
  return { cycle: all.size, current_lead: ofLead.size };
}

function researchGatePace(parsedReviews, currentLeadKey = null) {
  const counted = judgedSubmissions(parsedReviews, currentLeadKey);
  return { ...reviewPace("research_gate", counted.cycle), current_lead_used: counted.current_lead };
}

// What the director is told about the cost of a review, in every requery
// (lead-protection directive; actions.js). Empty when there is nothing to say.
function reviewEconomyPrefix({ pace, state, held, settled }) {
  const parts = [];
  if (state && !state.measured && (held || []).length) {
    parts.push(
      `REVIEWS WAIT FOR THE MEASUREMENT: the lead's analysis contract has no verified primary measurement, so ${held.join(", ")} `
      + "are not reviewed yet. They are reviewed once, on the measurement, when a runner has verified it. "
      + "Order the measurement; a request for another review of the evidence is not sent before it. ");
  }
  if ((settled || []).length) {
    const upheld = settled.filter((item) => item.decision === "uphold").length;
    parts.push(
      `${settled.length} of your blocker-review requests already ${settled.length === 1 ? "has" : "have"} a ruling`
      + (upheld ? ` (${upheld} upheld)` : "")
      + " on the evidence that stands, and the ruling stands with it: gate_blocker_adjudications carries each one. "
      + "A blocker that was upheld is answered with a measurement that resolves it or a claim that no longer makes it, not with a second request. ");
  }
  if (pace && Number.isFinite(pace.used) && pace.used > 0) {
    parts.push(
      `REVIEW ${pace.used} OF A TARGET OF ${pace.target}: the reviewers have judged ${pace.used} `
      + `lead-and-measurement submission${pace.used === 1 ? "" : "s"} in this cycle`
      + (pace.current_lead_used ? `, ${pace.current_lead_used} of them this lead's` : "")
      + `, and the cycle aims to pass the gate within ${pace.target}. `
      + (pace.over_target ? "It is past that. " : "")
      + "The bar does not move with the count. Each new lead, each changed claim and each new measurement is a new submission, "
      + "so change the claim or the contract when the change is what the reviewers' open objections require, and make it once. ");
  }
  return parts.join("");
}

module.exports = {
  ADJUDICATION_MODE,
  CLAIM_RUBRICS,
  statementDigest,
  measurementState,
  rubricsAwaitingMeasurement,
  settleBlockerReviewRequests,
  judgedSubmissions,
  researchGatePace,
  reviewEconomyPrefix,
};
