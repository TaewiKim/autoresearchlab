"use strict";

// What the research gate's reviewers are asked to judge, and when asking again
// is asking about the same thing (src/reporting/reviews/gate/review_submissions.js).
//
// MEASURED ON cycle-a-20260919: 2,106 rubric reviewers ran before a
// lead passed; 1,421 were briefed with no validation, and 908 ruled on a
// director's objection with no new measurement behind it.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  measurementState,
  rubricsAwaitingMeasurement,
  settleBlockerReviewRequests,
  judgedSubmissions,
  researchGatePace,
  reviewEconomyPrefix,
  statementDigest,
} = require("../src/reporting/reviews/gate/review_submissions");
const { filterSupersededGatekeeperReviews } = require("../src/reporting/reviews/gate/build/progress");
const { currentAnalysisContract } = require("../src/policy/analysis_contract");
const { buildGateReview } = require("../src/reporting/gate_review");
const { REVIEW_ROUND_TARGETS } = require("../src/policy/review_rounds");

const RUBRICS = ["novelty", "technical_quality", "reproducibility", "clarity", "impact"];
const EVIDENCE = RUBRICS.filter((name) => name !== "novelty");

test("the evidence rubrics wait for the contract's measurement, and novelty does not", () => {
  const lead = { analysis_contract_id: "analysis:b", dataset_keys: ["bundle"] };
  const unmeasured = measurementState({ currentIdentity: lead, progressSignals: { latestValidationLeadMatchScore: null } });
  assert.equal(unmeasured.measured, false);
  assert.deepEqual(rubricsAwaitingMeasurement(RUBRICS, unmeasured), EVIDENCE);
  // A run of another lead, or one the contract did not verify, is not the measurement.
  assert.equal(measurementState({ currentIdentity: lead, progressSignals: { latestValidationLeadMatchScore: 0 } }).measured, false);
  const measured = measurementState({ currentIdentity: lead,
    progressSignals: { latestValidationLeadMatchScore: 3, latestValidationLaneId: "followup-runner-1" } });
  assert.equal(measured.measured, true);
  assert.equal(measured.validation_lane_id, "followup-runner-1");
  assert.deepEqual(rubricsAwaitingMeasurement(RUBRICS, measured), []);
  // A cycle without the contract policy, or a lead whose dataset the contract
  // cannot bind a run to, is reviewed as it always was.
  for (const identity of [{}, { analysis_contract_id: "analysis:b", dataset_keys: [] }, { analysis_contract_id: null, dataset_keys: ["bundle"] }]) {
    const state = measurementState({ currentIdentity: identity, progressSignals: {} });
    assert.equal(state.measured, true);
    assert.deepEqual(rubricsAwaitingMeasurement(RUBRICS, state), []);
  }
});

test("a contract edit that changes neither the statement nor the measurement keeps the reviews", () => {
  const statement = "The yaw cut widens the gap.";
  const identity = {
    lead_key: "hyp:1", primary_family: "curves", dataset_keys: ["bundle"],
    analysis_contract_id: "analysis:b", statement_digest: statementDigest(statement), source_mtime: 1, primary_text: statement,
  };
  const made = (laneId, focus, extra = {}) => ({
    lane_id: laneId, focus_rubric: focus, verdict: "approve", source_mtime: 1000,
    briefed_lead_key: "hyp:1", briefed_primary_family: "curves",
    briefed_analysis_contract_id: "analysis:a", briefed_validation_lane_id: "followup-runner-1",
    briefed_statement_digest: statementDigest(statement),
    rubric: [{ name: focus, score: 88, applicable: true }], ...extra,
  });
  const reviews = [made("gk-novelty", "novelty"), made("gk-tech", "technical_quality")];
  // The run the reviewers read is still the contract's measurement.
  const carried = { latestValidationLaneId: "followup-runner-1", latestValidationLeadMatchScore: 3,
    latestValidationSameMeasurement: true, latestValidationSummary: { overall_status: "passed" } };
  assert.deepEqual(filterSupersededGatekeeperReviews(reviews, carried, identity).supersededReviews, []);
  // The edit changed what is measured: the claim's review stands, the evidence's does not.
  const unmeasured = { latestValidationLaneId: null, latestValidationLeadMatchScore: null, latestValidationSameMeasurement: false };
  const split = filterSupersededGatekeeperReviews(reviews, unmeasured, identity);
  assert.deepEqual(split.activeReviews.map((item) => item.lane_id), ["gk-novelty"]);
  assert.deepEqual(split.supersededReviews.map((item) => item.lane_id), ["gk-tech"]);
  // A new run under the new contract is new evidence for the evidence rubrics.
  const remeasured = { latestValidationLaneId: "followup-runner-2", latestValidationLeadMatchScore: 3, latestValidationSameMeasurement: false };
  assert.deepEqual(filterSupersededGatekeeperReviews(reviews, remeasured, identity).supersededReviews.map((item) => item.lane_id), ["gk-tech"]);
  // A changed statement is a changed claim: nothing made on the old contract stands.
  const reworded = { ...identity, statement_digest: statementDigest("The yaw cut narrows the gap.") };
  assert.equal(filterSupersededGatekeeperReviews(reviews, carried, reworded).supersededReviews.length, 2);
  // A review of another lead, or one that does not say what statement it read, is set aside as before.
  assert.equal(filterSupersededGatekeeperReviews([made("gk-other", "novelty", { briefed_lead_key: "hyp:2" })], carried, identity).supersededReviews.length, 1);
  assert.equal(filterSupersededGatekeeperReviews([made("gk-unstamped", "novelty", { briefed_statement_digest: null })], carried, identity).supersededReviews.length, 1);
});

test("a director's objection to a blocker is ruled on once", () => {
  const blocker = "The registered controlled effects are nonidentified under the yaw cut";
  const requests = [
    { request_id: "r1", blocker, target_rubric: "technical_quality", requested_action: "reconsider" },
    { request_id: "r2", blocker: "The seed count is too small for the simultaneous interval", target_rubric: "reproducibility", requested_action: "remove" },
  ];
  const none = settleBlockerReviewRequests({ requests, directorLaneId: "followup-lab-director-9", parsedReviews: [], currentAdjudications: [] });
  assert.deepEqual(none.open.map((item) => item.request_id), ["r1", "r2"]);
  // The same director lane's request for this rubric has been ruled on: 2026-11-30,
  // gatekeepers 2246 and 2251 both ruled on director 2412's technical-quality objection.
  const ruling = { lane_id: "followup-gatekeeper-2246", focus_rubric: "technical_quality",
    briefed_review_mode: "lab_director_blocker_adjudication", briefed_director_lane_id: "followup-lab-director-9" };
  const once = settleBlockerReviewRequests({ requests, directorLaneId: "followup-lab-director-9", parsedReviews: [ruling], currentAdjudications: [] });
  assert.deepEqual(once.open.map((item) => item.request_id), ["r2"]);
  assert.equal(once.settled[0].settled_by, "request_already_ruled");
  assert.equal(once.settled[0].ruled_by_lane_id, "followup-gatekeeper-2246");
  // Another director lane's ruling does not settle this lane's request by itself...
  const other = settleBlockerReviewRequests({ requests, directorLaneId: "followup-lab-director-10", parsedReviews: [ruling], currentAdjudications: [] });
  assert.equal(other.open.length, 2);
  // ...but a ruling on that blocker that still stands does, whoever asks again.
  const standing = settleBlockerReviewRequests({ requests, directorLaneId: "followup-lab-director-10", parsedReviews: [ruling],
    currentAdjudications: [{ blocker: `${blocker}.`, decision: "uphold", rationale: "the contrast is not identified" }] });
  assert.deepEqual(standing.open.map((item) => item.request_id), ["r2"]);
  assert.equal(standing.settled[0].settled_by, "standing_ruling");
  assert.equal(standing.settled[0].decision, "uphold");
  // An ordinary review of the rubric is not a ruling on the objection.
  const ordinary = { ...ruling, briefed_review_mode: null };
  assert.equal(settleBlockerReviewRequests({ requests, directorLaneId: "followup-lab-director-9", parsedReviews: [ordinary], currentAdjudications: [] }).open.length, 2);
});

test("a review is counted as one lead on one measurement, against a target that is not a limit", () => {
  const made = (lead, lane, extra = {}) => ({ briefed_lead_key: lead, briefed_validation_lane_id: lane, ...extra });
  const reviews = [
    made("hyp:1", null), made("hyp:1", null), made("hyp:1", "followup-runner-1"), made("hyp:1", "followup-runner-1"),
    made("hyp:1", "followup-runner-2"), made("hyp:2", null), made("hyp:2", null, { briefed_while_withdrawn: true }),
    made(null, null),
  ];
  assert.deepEqual(judgedSubmissions(reviews, "hyp:1"), { cycle: 5, current_lead: 3 });
  const pace = researchGatePace(reviews, "hyp:1");
  assert.equal(pace.target, REVIEW_ROUND_TARGETS.research_gate);
  assert.equal(pace.target, 100);
  assert.equal(pace.used, 5);
  assert.equal(pace.remaining, 95);
  assert.equal(pace.over_target, false);
  assert.equal(pace.current_lead_used, 3);
  // Past the target the count goes on and says so; nothing is cut off.
  const many = Array.from({ length: 130 }, (_, index) => made(`hyp:${index}`, null));
  const over = researchGatePace(many, "hyp:0");
  assert.equal(over.used, 130);
  assert.equal(over.remaining, 0);
  assert.equal(over.over_target, true);
  const text = reviewEconomyPrefix({ pace: over, state: { measured: true }, held: [], settled: [] });
  assert.match(text, /REVIEW 130 OF A TARGET OF 100/);
  assert.match(text, /It is past that\./);
  assert.match(text, /The bar does not move with the count/);
  assert.equal(reviewEconomyPrefix({ pace: researchGatePace([], null), state: { measured: true }, held: [], settled: [] }), "");
});

// ---------------------------------------------------------------------------
// The gate itself, on a lead under an analysis contract.

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rl-gate-submissions-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const cycleId = "c";
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  const state = (kind) => path.join(root, "state", `${cycleId}-${kind}.json`);
  const spec = { comparator: "retrieval", required_contrast_ids: ["p1", "p2"],
    dataset_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64), evidence_archive_sha256: "c".repeat(64) };
  const lead = { hypothesis_id: "hyp-curves", primary_family: "curves", statement: "Every policy differs from retrieval.",
    dataset_or_accession: "/data/bundle/episodes.csv", identification_strategy: { estimands: ["each policy minus retrieval"] } };
  const setPolicy = (value) => write(state("analysis-contract-policy"), { enabled: true, specs: { curves: value } });
  const setLead = (value) => write(state("lab-director-hypothesis"), { status: "selected", selected_at_epoch_ms: 1, selected_hypothesis: value });
  setPolicy(spec);
  setLead(lead);
  const lanes = [];
  let clock = 1_800_000_000;
  const lane = (laneId, files) => {
    clock += 60;
    for (const [name, value] of Object.entries(files)) {
      const file = path.join(root, "lanes", cycleId, laneId, name);
      write(file, value);
      // Lanes finish in the order they are written here, a minute apart.
      fs.utimesSync(file, clock, clock);
    }
    if (!lanes.includes(laneId)) lanes.push(laneId);
    write(state("cycle-run-state"), { lane_statuses: lanes.map((lane_id) => ({ lane_id, status: "completed" })) });
  };
  const runner = (laneId, contract) => {
    const binding = { contract_id: contract.contract_id, status: "verified", evidence_role: "primary" };
    const result = {
      status: "completed", dataset_root: "/data/bundle", analysis_contract_validation: binding,
      validation_summary: { overall_status: "passed", checks_passed: 2, checks_total: 2, analysis_contract_validation: binding },
      blueprint_executions: [{ blueprint_id: "primary", produced_evidence: true, tables: [] }],
    };
    lane(laneId, {
      "analysis-contract-preflight.json": { contract_id: contract.contract_id, status: "ready", evidence_role: "primary" },
      "role-plan.json": { role: "lab-runner", planner_metadata: { analysis_request: { analyst_handoff: { analysis_contract: contract } } } },
      "result.json": result,
    });
    write(path.join(root, "artifacts", "stats", cycleId, laneId, "result.json"), result);
  };
  const reviewer = (laneId, rubric, { leadKey, contract, validation, statement, score = 90, mode = null, director = null, adjudications = [] }) => lane(laneId, {
    "role-plan.json": {
      role: "gatekeeper", action_type: "independent_gate_review_followup", target_rubric: rubric,
      planner_metadata: {
        target_rubric: rubric, gate_review_lead_key: leadKey, latest_validation_lane_id: validation,
        latest_validation_summary: contract ? { analysis_contract_validation: { contract_id: contract.contract_id } } : null,
        current_lead_under_review: { statement, primary_family: "curves" },
        review_mode: mode, lab_director_response_lane_id: director,
      },
    },
    "final-status.json": { status: "completed" },
    "result.json": { extracted_json: { verdict: "approve", reviewer_focus_rubric: rubric,
      rubric: [{ name: rubric, score, applicable: true }], blocker_adjudications: adjudications } },
  });
  const director = (laneId, requests) => lane(laneId, {
    "role-plan.json": { role: "lab-director", action_type: "lab_director_requery_followup" },
    "final-status.json": { status: "completed" },
    "result.json": { extracted_json: { decision: "requery", rationale: "reconsider", gate_blocker_review_requests: requests } },
  });
  const build = () => buildGateReview({
    cwd, cycleId,
    researcherView: { summary: { objective: "Robot imitation coverage", evidence_readiness: { ready: true } } },
    conclusionReview: { review: { independent_gate_eligible: true,
      conclusion_rubric: RUBRICS.map((name) => ({ name, score: 50, applicable: true })) } },
    approvalReview: { review: {} },
  }).review;
  const requested = (review, mode = null) => review.recommended_followup_actions
    .filter((action) => action.type === "independent_gate_review_followup" && (action.review_mode || null) === mode)
    .map((action) => action.target_rubric).sort();
  return { cwd, root, cycleId, spec, lead, setPolicy, setLead, runner, reviewer, director, build, requested,
    contract: () => currentAnalysisContract(root, cycleId) };
}

test("the gate asks for the evidence rubrics once, on the measurement, and keeps them across an audit edit", (t) => {
  const f = fixture(t);
  const sorted = (names) => names.slice().sort();

  // A lead with a contract no runner has verified: the claim is reviewed, the evidence waits.
  let gate = f.build();
  const leadKey = gate.current_hypothesis_identity.lead_key;
  assert.equal(gate.review_measurement.measured, false);
  assert.deepEqual(f.requested(gate), ["novelty"]);
  assert.deepEqual(gate.gatekeeper_pending_rubrics, ["novelty"]);
  assert.deepEqual(sorted(gate.gatekeeper_rubrics_awaiting_measurement), sorted(EVIDENCE));
  assert.equal(gate.gate_passed, false);
  assert.equal(gate.gatekeeper_review_status, "missing");
  assert.ok(gate.pending_rubric_blockers.includes("gate rubric awaiting the measurement of the lead's analysis contract: technical_quality"));
  assert.equal(gate.review_rounds.used, 0);

  // The contract is measured: every rubric is asked for, on that run.
  const first = f.contract();
  f.runner("followup-runner-1", first);
  gate = f.build();
  assert.equal(gate.review_measurement.measured, true);
  assert.equal(gate.review_measurement.validation_lane_id, "followup-runner-1");
  assert.deepEqual(f.requested(gate), sorted(RUBRICS));
  assert.deepEqual(gate.gatekeeper_rubrics_awaiting_measurement, []);
  assert.ok(gate.recommended_followup_actions.filter((action) => action.preferred_role === "gatekeeper")
    .every((action) => action.latest_validation_lane_id === "followup-runner-1"));

  // Two reviews of each rubric on that run: nothing is left to ask.
  let n = 0;
  const briefing = { leadKey, contract: first, validation: "followup-runner-1", statement: f.lead.statement };
  for (const rubric of RUBRICS) for (let sample = 0; sample < 2; sample += 1) f.reviewer(`followup-gatekeeper-${n += 1}`, rubric, briefing);
  gate = f.build();
  assert.equal(gate.gatekeeper_review.verdict, "approve");
  assert.deepEqual(f.requested(gate), []);
  assert.deepEqual(gate.gatekeeper_pending_rubrics, []);
  assert.deepEqual(gate.superseded_gatekeeper_reviews, []);
  assert.deepEqual(gate.review_rounds.used, 1);
  assert.equal(gate.review_rounds.current_lead_used, 1);
  assert.equal(gate.review_rounds.target, 100);

  // The contract gains an audit requirement: a new id, the same measurement.
  // 2026-11-30: this set aside every review of runner 869 and briefed nine
  // more reviewers with no validation.
  f.setPolicy({ ...f.spec, archive_reanalysis_protocol: { reanalyse: "from the sealed archive" } });
  const audited = f.contract();
  assert.notEqual(audited.contract_id, first.contract_id);
  gate = f.build();
  assert.equal(gate.review_measurement.measured, true);
  assert.equal(gate.review_measurement.validation_lane_id, "followup-runner-1");
  assert.deepEqual(gate.superseded_gatekeeper_reviews, []);
  assert.equal(gate.gatekeeper_review.verdict, "approve");
  assert.deepEqual(f.requested(gate), []);
  assert.equal(gate.review_rounds.used, 1);

  // The contract registers different contrasts: a new measurement is owed.
  // The claim's review stands; the evidence is neither kept nor asked about.
  f.setPolicy({ ...f.spec, required_contrast_ids: ["p1", "p2", "p3"] });
  gate = f.build();
  assert.equal(gate.review_measurement.measured, false);
  assert.deepEqual(sorted(gate.superseded_gatekeeper_reviews.map((item) => item.focus_rubric)),
    sorted(EVIDENCE.flatMap((name) => [name, name])));
  assert.deepEqual(f.requested(gate), []);
  assert.deepEqual(gate.gatekeeper_pending_rubrics, []);
  assert.deepEqual(sorted(gate.gatekeeper_rubrics_awaiting_measurement), sorted(EVIDENCE));
  assert.equal(gate.gate_passed, false);
  assert.equal(gate.gatekeeper_review_status, "partial");
  const protection = JSON.parse(fs.readFileSync(path.join(f.root, "state", "c-lead-protection.json"), "utf8"));
  assert.match(protection.directive, /REVIEWS WAIT FOR THE MEASUREMENT/);
  assert.match(protection.directive, /REVIEW 1 OF A TARGET OF 100/);

  // A reworded claim is a new claim: novelty is asked for again, and only novelty.
  f.setLead({ ...f.lead, statement: "Every policy beats retrieval on held-out yaw." });
  gate = f.build();
  assert.deepEqual(f.requested(gate), ["novelty"]);
  assert.deepEqual(gate.gatekeeper_pending_rubrics, ["novelty"]);
});

test("the gate sends a director's objection to a reviewer once", (t) => {
  const f = fixture(t);
  const contract = f.contract();
  f.runner("followup-runner-1", contract);
  let gate = f.build();
  const leadKey = gate.current_hypothesis_identity.lead_key;
  const briefing = { leadKey, contract, validation: "followup-runner-1", statement: f.lead.statement };
  let n = 0;
  for (const rubric of RUBRICS) for (let sample = 0; sample < 2; sample += 1) f.reviewer(`followup-gatekeeper-${n += 1}`, rubric, { ...briefing, score: 60 });
  const blocker = "The registered controlled effects are nonidentified under the yaw cut";
  f.director("followup-lab-director-1", [{ blocker, target_rubric: "technical_quality", requested_action: "reconsider" }]);
  gate = f.build();
  assert.deepEqual(f.requested(gate, "lab_director_blocker_adjudication"), ["technical_quality"]);
  assert.deepEqual(gate.settled_blocker_review_requests, []);

  // The ruling comes back. The same request is not sent again, whether or not
  // the reviewer repeated the blocker's words in its ruling.
  f.reviewer("followup-gatekeeper-90", "technical_quality", { ...briefing, score: 60,
    mode: "lab_director_blocker_adjudication", director: "followup-lab-director-1" });
  gate = f.build();
  assert.deepEqual(f.requested(gate, "lab_director_blocker_adjudication"), []);
  assert.equal(gate.settled_blocker_review_requests.length, 1);
  assert.equal(gate.settled_blocker_review_requests[0].settled_by, "request_already_ruled");
  assert.equal(gate.lab_director_blocker_review_requests.length, 1, "the director's request stays on the record");

  // A later director lane repeats an objection a standing review upheld: the ruling stands.
  f.reviewer("followup-gatekeeper-91", "technical_quality", { ...briefing, score: 60,
    mode: "lab_director_blocker_adjudication", director: "followup-lab-director-1",
    adjudications: [{ blocker, decision: "uphold", rationale: "the contrast is not identified" }] });
  f.director("followup-lab-director-2", [{ blocker, target_rubric: "technical_quality", requested_action: "remove" },
    { blocker: "The seed count is too small for the simultaneous interval", target_rubric: "reproducibility", requested_action: "reconsider" }]);
  gate = f.build();
  assert.deepEqual(f.requested(gate, "lab_director_blocker_adjudication"), ["reproducibility"]);
  assert.equal(gate.settled_blocker_review_requests.length, 1);
  assert.equal(gate.settled_blocker_review_requests[0].settled_by, "standing_ruling");
  const requery = gate.recommended_followup_actions.find((action) => action.preferred_role === "lab-director");
  assert.ok(requery, "the reviewers' scores still send the lead back to the director");
  assert.match(requery.description, /1 of your blocker-review requests already has a ruling \(1 upheld\) on the evidence that stands/);
});
