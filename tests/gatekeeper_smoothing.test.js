"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");

const { aggregateGatekeeperReviews } = require("../src/reporting/reviews/gate/gatekeeper_reviews");

// MEASURED ON cycle-a-20260919, 2026-10-30: the same lead on the same
// analysis contract was scored technical_quality 58, 46, 34 by three reviewers in
// 25 minutes with no new evidence, and a round that passed at 81 was a reject at
// 77 seven minutes later because clarity was re-sampled 76 -> 58. A rubric is now
// the median of the newest reviews of one lead on one contract, and a pass
// needs two such reviews behind every rubric.

const RUBRICS = ["novelty", "technical_quality", "reproducibility", "clarity", "impact"];
let clock = 0;

function review(lane, focus, score, extra = {}) {
  clock += 1;
  return {
    lane_id: lane,
    focus_rubric: focus,
    verdict: score >= 80 ? "approve" : score >= 70 ? "challenge" : "reject",
    source_mtime: clock,
    briefed_lead_key: "hyp:a",
    briefed_analysis_contract_id: "analysis:c1",
    rubric: RUBRICS.map((name) => ({ name, score: name === focus ? score : 99, applicable: true, reasons: [`${name} reason`] })),
    ...extra,
  };
}

function scoreOf(aggregate, name) {
  return aggregate.rubric.find((item) => item.name === name).score;
}

test("the median of three reviews of the same evidence is the score, not the newest", () => {
  const reviews = [
    review("g1", "technical_quality", 58),
    review("g2", "technical_quality", 46),
    review("g3", "technical_quality", 34), // newest
  ];
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: ["technical_quality"] });
  assert.equal(scoreOf(aggregate, "technical_quality"), 46);
  assert.deepEqual(aggregate.reviews[0].smoothed_from.map((item) => item.score), [34, 46, 58]);
  assert.equal(aggregate.reviews[0].lane_id, "g3", "the lane that spoke last keeps the bookkeeping");
});

test("decision chronology follows the newest speaker while scores still use the median", () => {
  // MEASURED ON cycle-a-20260919, 2026-11-09: conflicting uphold
  // and superseded decisions were flattened in rubric order. Score selection
  // and later silence must not discard an explicit accepted disposition.
  const blocker = "Novelty: need a broader set of non-trivial hypotheses";
  const reviews = [review("c1", "clarity", 40), review("c2", "clarity", 60),
    review("n1", "novelty", 20, { blocker_adjudications: [{ blocker, decision: "uphold" }] }),
    review("c3", "clarity", 80, { blocker_adjudications: [{ blocker, decision: "superseded" }] })];
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: ["novelty", "clarity"] });
  assert.equal(scoreOf(aggregate, "clarity"), 60);
  assert.equal(aggregate.blocker_adjudications[0].decision, "superseded");
  reviews.push(review("c4", "clarity", 50));
  const silent = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: ["novelty", "clarity"] });
  assert.equal(silent.blocker_adjudications[0].decision, "superseded");
  reviews.push(review("c5", "clarity", 40, { blocker_adjudications: [{ blocker, decision: "uphold" }] }));
  const reopened = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: ["novelty", "clarity"] });
  assert.equal(reopened.blocker_adjudications[0].decision, "uphold");
});

test("one low outlier among agreeing reviews does not decide the rubric", () => {
  const reviews = [
    review("g1", "clarity", 76),
    review("g2", "clarity", 76),
    review("g3", "clarity", 58),
  ];
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: ["clarity"] });
  assert.equal(scoreOf(aggregate, "clarity"), 76);
  assert.equal(aggregate.reviews[0].verdict, "challenge", "the verdict is the median review's, not the newest's reject");
});

test("two reviews give the lower of the two", () => {
  const aggregate = aggregateGatekeeperReviews({
    parsedReviews: [review("g1", "impact", 80), review("g2", "impact", 62)],
    expectedRubrics: ["impact"],
  });
  assert.equal(scoreOf(aggregate, "impact"), 62);
});

test("only the newest three count, and new evidence starts the count over", () => {
  const old = [10, 10, 10].map((score, i) => review(`o${i}`, "reproducibility", score));
  const recent = [70, 72, 74].map((score, i) => review(`r${i}`, "reproducibility", score));
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: [...old, ...recent], expectedRubrics: ["reproducibility"] });
  assert.equal(scoreOf(aggregate, "reproducibility"), 72, "the oldest reviews fall out of the window");

  const other = review("n1", "reproducibility", 90, { briefed_analysis_contract_id: "analysis:c2" });
  const switched = aggregateGatekeeperReviews({ parsedReviews: [...old, ...recent, other], expectedRubrics: ["reproducibility"] });
  assert.equal(scoreOf(switched, "reproducibility"), 90, "a review of another contract stands alone");
  assert.deepEqual(switched.unconfirmedRubrics, ["reproducibility"]);
});

test("a review of another lead does not smooth this one", () => {
  const aggregate = aggregateGatekeeperReviews({
    parsedReviews: [
      review("g1", "novelty", 84),
      review("g2", "novelty", 20, { briefed_lead_key: "hyp:b" }),
    ],
    expectedRubrics: ["novelty"],
  });
  assert.equal(scoreOf(aggregate, "novelty"), 20, "the newest is the other lead's, and it is alone");
});

test("a zero is not an observation and does not pull the median down", () => {
  const aggregate = aggregateGatekeeperReviews({
    parsedReviews: [review("g1", "technical_quality", 0), review("g2", "technical_quality", 60), review("g3", "technical_quality", 64)],
    expectedRubrics: ["technical_quality"],
  });
  assert.equal(scoreOf(aggregate, "technical_quality"), 60);
});

test("reviews with no lead or contract stamp are not smoothed and have nothing to be confirmed against", () => {
  const unstamped = { briefed_lead_key: null, briefed_analysis_contract_id: null };
  const aggregate = aggregateGatekeeperReviews({
    parsedReviews: [review("g1", "clarity", 90, unstamped), review("g2", "clarity", 40, unstamped)],
    expectedRubrics: ["clarity"],
  });
  assert.equal(scoreOf(aggregate, "clarity"), 40, "the newest wins, as before");
  assert.deepEqual(aggregate.unconfirmedRubrics, []);
});

test("a rubric resting on one review is unconfirmed; two make it confirmed", () => {
  const first = RUBRICS.map((name) => review(`a-${name}`, name, 85));
  let aggregate = aggregateGatekeeperReviews({ parsedReviews: first, expectedRubrics: RUBRICS });
  assert.equal(aggregate.verdict, "approve");
  assert.deepEqual(aggregate.unconfirmedRubrics, RUBRICS);

  const second = RUBRICS.slice(0, 4).map((name) => review(`b-${name}`, name, 83));
  aggregate = aggregateGatekeeperReviews({ parsedReviews: [...first, ...second], expectedRubrics: RUBRICS });
  assert.deepEqual(aggregate.unconfirmedRubrics, ["impact"]);

  const third = review("b-impact", "impact", 86);
  aggregate = aggregateGatekeeperReviews({ parsedReviews: [...first, ...second, third], expectedRubrics: RUBRICS });
  assert.deepEqual(aggregate.unconfirmedRubrics, []);
  assert.equal(aggregate.verdict, "approve");
});

test("a second review that disagrees takes the pass away", () => {
  const first = RUBRICS.map((name) => review(`a-${name}`, name, 85));
  const second = RUBRICS.map((name) => review(`b-${name}`, name, name === "clarity" ? 58 : 85));
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: [...first, ...second], expectedRubrics: RUBRICS });
  assert.equal(scoreOf(aggregate, "clarity"), 58);
  assert.notEqual(aggregate.verdict, "approve");
});

test("a rubric held for confirmation is asked for again, with nothing new since the last round", () => {
  const { authoritativeGateFollowupActions } = require("../src/reporting/reviews/gate/actions");
  const summary = { validation_results: [{ hypothesis: "h1", status: "passed", coefficients: { psnr: 27.4 } }] };
  const actions = authoritativeGateFollowupActions({
    summary,
    aggregateReview: { pendingRubrics: [], confirmationRubrics: ["clarity"], rubric: [] },
    labDirectorResponse: null,
    previousReviewContext: null,
    chronicleResearchContext: null,
  });
  const asked = actions.filter((item) => item.type === "independent_gate_review_followup").map((item) => item.target_rubric);
  assert.deepEqual(asked, ["clarity"]);
});

// OWNER DECISION 2026-12-01: the gate passes on the average of the rubric
// scores. MEASURED 2026-11-30: one reviewer's reject word could sink a lead
// whatever its numbers were.
test("the gate passes on an average of 80 even when one reviewer says reject", () => {
  const scores = { novelty: 82, technical_quality: 88, reproducibility: 88, clarity: 78, impact: 87 };
  const reviews = RUBRICS.map((name) => ({ ...review(`avg-${name}`, name, scores[name]),
    verdict: name === "clarity" ? "reject" : "approve" }));
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: RUBRICS });
  assert.equal(aggregate.average_rubric_score, 85);
  assert.equal(aggregate.verdict, "approve");
  assert.equal(aggregate.restart_recommended, false, "a passed lead is not also sent back for a restart");
});

// OWNER DECISION 2026-12-04: impact is a floor outside the average. MEASURED
// 2026-11-30: the yaw-cut lead passed at 85 with impact 78.
test("rigor does not buy back impact: an impact below the bar fails a passing average", () => {
  const scores = { novelty: 82, technical_quality: 88, reproducibility: 88, clarity: 87, impact: 78 };
  const reviews = RUBRICS.map((name) => review(`yaw-${name}`, name, scores[name]));
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: RUBRICS });
  assert.equal(aggregate.average_rubric_score, 85);
  assert.notEqual(aggregate.verdict, "approve");
  assert.equal(aggregate.impact_below_floor, true);
  const relevant = RUBRICS.map((name) => review(`ok-${name}`, name, name === "impact" ? 80 : scores[name]));
  assert.equal(aggregateGatekeeperReviews({ parsedReviews: relevant, expectedRubrics: RUBRICS }).verdict, "approve");
});

test("an average below 80 does not pass, and a reject still reads as one", () => {
  const scores = { novelty: 82, technical_quality: 77, reproducibility: 78, clarity: 79, impact: 69 };
  const reviews = RUBRICS.map((name) => review(`low-${name}`, name, scores[name]));
  const aggregate = aggregateGatekeeperReviews({ parsedReviews: reviews, expectedRubrics: RUBRICS });
  assert.equal(aggregate.average_rubric_score, 77);
  assert.equal(aggregate.verdict, "reject");
  const challenged = RUBRICS.map((name) => review(`mid-${name}`, name, name === "clarity" ? 75 : 82));
  assert.equal(aggregateGatekeeperReviews({ parsedReviews: challenged, expectedRubrics: RUBRICS }).verdict, "approve",
    "82,82,82,82,75 averages 80.6");
  const unreviewed = RUBRICS.slice(0, 4).map((name) => review(`part-${name}`, name, 95));
  assert.equal(aggregateGatekeeperReviews({ parsedReviews: unreviewed, expectedRubrics: RUBRICS }).verdict, "",
    "every rubric must be reviewed first");
});

// OWNER DECISION 2026-12-04. MEASURED 2026-11-25..30: the successor order went
// out for five days and the lead that ended the vacancy was chosen because its
// instrument was ready.
test("a withdrawn lead's successor order starts from the real-world problem", () => {
  const { successorDecisionAction } = require("../src/reporting/withdrawn_lead");
  const action = successorDecisionAction({});
  assert.match(action.description, /Start from the problem, not from what is ready to run/);
  assert.match(action.description, /Leaving the lead open while the problem is re-derived is a valid decision/);
  assert.match(action.challenge_questions[0], /real-world problem/);
});
