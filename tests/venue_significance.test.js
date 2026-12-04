"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  SIGNIFICANCE_SOURCE, evidenceDigest, significanceHold, significanceOf, significanceRequest,
  significanceRoute, readVenueHistory, recordAbandonedVenue, retargetAction, returnedToAbandonedVenue,
  raiseAction, recordRaisedVenue, isFloorVenue,
} = require("../src/reporting/document_reviews/venue_significance");
const {
  EXPERIMENT_CHANNEL_EXHAUSTED_DECLINES, adoptedExperimentFollowupActions, decideExperimentRequest, experimentChannelExhausted,
  readExperimentRequests, recordExperimentRequests, registerSignificanceRequest, undecidedExperimentFindings,
} = require("../src/reporting/experiment_requests");

// OWNER DECISION 2026-12-04: a result the novelty referee judges below the
// venue's bar for significance returns to the research side as a request to
// extend the experiments, not to the writers as a revision.
//
// MEASURED ON cycle-a-20260919, 2026-12-04: the experiment ledger
// held 19 requests, 18 of them declined, so the author's channel was closed
// (experimentChannelExhausted) and a request raised through it would have held
// nothing and been answered "bound the claim". The referees' own gaps were
// recorded and sent to nobody.
function lab() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "venue-significance-")), ".research-lab");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  return root;
}

const BELOW = significanceOf({ venue_significance: {
  verdict: "below",
  basis: "Accepted papers report several tasks across benchmarks.",
  shortfall: "One simulated task and two compact recipes.",
  extensions: [
    { experiment: "Run the paired audit on a released benchmark.", establishes: "how often a comparison changes",
      meets_bar_if: "the comparison changes on an independent workload", does_not_if: "it changes only on the constructed panel" },
    { experiment: "Cross the wrap with a distance-matched control." },
  ],
} });
const request = (claim = "c0ffee0123456789") => significanceRequest({
  significance: BELOW, venue: "RSS 2027", claim, laneId: "followup-gatekeeper-2477",
});

test("the evidence a paper rests on is the runs its numbers come from, not their wording", () => {
  const cited = (...pairs) => ({ numbers_manifest: pairs.map(([source_artifact, lane_id], index) => ({ value: `${index}`, source_artifact, lane_id })) });
  assert.equal(evidenceDigest({}), null);
  assert.equal(evidenceDigest(cited(["a.csv", "runner-1"], ["b.csv", "runner-2"])), evidenceDigest(cited(["c.csv", "runner-2"], ["d.json", "runner-1"])),
    "another table of the same runs is the same evidence");
  assert.notEqual(evidenceDigest(cited(["a.csv", "runner-1"])), evidenceDigest(cited(["a.csv", "runner-1"], ["e.csv", "runner-3"])),
    "a new run written in is new evidence");
  assert.notEqual(evidenceDigest(cited(["a.csv", ""])), evidenceDigest(cited(["b.csv", ""])), "without lanes the artifacts are the evidence");
  const below = significanceRequest({ significance: BELOW, venue: "RSS 2027", claim: "c0ffee0123456789", evidence: "e5e5e5e5e5e5e5e5" });
  assert.equal(below.claim_it_would_support, "The result meets RSS 2027's bar for significance (evidence e5e5e5e5e5e5).");
  assert.equal(below.evidence_sha256, "e5e5e5e5e5e5e5e5");
});

test("the referee's verdict is read as it was given, and anything else is no verdict", () => {
  assert.equal(significanceOf({}), null);
  assert.equal(significanceOf({ venue_significance: { verdict: "probably" } }), null);
  assert.equal(significanceOf({ venue_significance: { verdict: " Meets " } }).verdict, "meets");
  assert.equal(BELOW.extensions.length, 2);
  assert.equal(significanceRequest({ significance: significanceOf({ venue_significance: { verdict: "meets" } }) }), null);
  assert.equal(significanceHold({ significance: significanceOf({ venue_significance: { verdict: "meets" } }) }), null);
  assert.equal(significanceHold({ significance: null }), null);
});

test("a result below the bar becomes one request to the lab director per claim judged", () => {
  const root = lab();
  const asked = request();
  assert.equal(asked.claim_it_would_support, "The result meets RSS 2027's bar for significance (claim c0ffee012345).");
  assert.match(asked.experiment, /^\(1\) Run the paired audit on a released benchmark\. \(2\) Cross the wrap/);
  assert.equal(asked.result_that_licenses_the_claim, "the comparison changes on an independent workload");
  assert.match(asked.why_current_evidence_is_short, /^One simulated task and two compact recipes\. Accepted papers/);

  const row = registerSignificanceRequest({ root, cycleId: "cyc", request: asked });
  assert.deepEqual([row.status, row.raised_by, row.decision], ["pending", SIGNIFICANCE_SOURCE, null]);
  // The same claim asks nothing new, however often the gate is rebuilt.
  registerSignificanceRequest({ root, cycleId: "cyc", request: request() });
  assert.equal(readExperimentRequests({ root, cycleId: "cyc" }).requests.length, 1);

  // The director is asked; no line of the ledger holds the paper, because the
  // referee's verdict does (significanceHold) and one hold says it once.
  const pending = undecidedExperimentFindings({ root, cycleId: "cyc" });
  assert.deepEqual(pending.blockers, []);
  assert.deepEqual(pending.actions.map((action) => [action.type, action.preferred_role, action.priority, action.required_for_gate]),
    [["experiment_request_decision_followup", "lab-director", "critical", true]]);
  assert.match(pending.actions[0].description, /novelty referee judged the result below RSS 2027's bar for significance: One simulated task/);
  assert.match(pending.actions[0].description, /This is the one extension RSS 2027 is given/);
  assert.match(pending.actions[0].description, /or decline it, and the author moves the paper to a venue whose bar the result meets/);
  assert.match(pending.actions[0].description, /copying claim_it_would_support verbatim \("The result meets RSS 2027's bar for significance \(claim c0ffee012345\)\."\)/);
  assert.match(significanceHold({ significance: BELOW, venue: "RSS 2027", laneId: "followup-gatekeeper-2477", request: row }),
    /^the result is below RSS 2027's bar for significance \(novelty referee followup-gatekeeper-2477\): One simulated task and two compact recipes\. Wording does not raise it and no writer is asked to \(owner decision 2026-12-04\): the request for the one extension RSS 2027 is given is with the lab director$/);

  // A claim that changed and is still below the bar is a new question.
  registerSignificanceRequest({ root, cycleId: "cyc", request: request("beef000000000000") });
  assert.equal(undecidedExperimentFindings({ root, cycleId: "cyc" }).actions.length, 2);
});

test("a closed author channel does not close the request, and declining it retargets the paper", () => {
  const root = lab();
  const authored = Array.from({ length: EXPERIMENT_CHANNEL_EXHAUSTED_DECLINES }, (_, index) => ({
    claim_it_would_support: `claim ${index}`, experiment: `refit ${index}`,
  }));
  recordExperimentRequests({ root, cycleId: "cyc", requests: authored, source: "author-02" });
  for (const item of authored) {
    decideExperimentRequest({ root, cycleId: "cyc", claim: item.claim_it_would_support, adopt: false, reason: "the panel is fixed" });
  }
  const closed = () => experimentChannelExhausted(readExperimentRequests({ root, cycleId: "cyc" }).requests);
  assert.equal(closed().declined, EXPERIMENT_CHANNEL_EXHAUSTED_DECLINES);

  const row = registerSignificanceRequest({ root, cycleId: "cyc", request: request() });
  assert.equal(row.status, "pending", "registered although the author's channel is closed");
  const pending = undecidedExperimentFindings({ root, cycleId: "cyc" });
  assert.deepEqual(pending.actions.map((action) => [action.preferred_role, action.priority, action.required_for_gate]),
    [["lab-director", "critical", true]], "and the author is not told to bound the claim on its account");

  const declined = decideExperimentRequest({
    root, cycleId: "cyc", claim: row.claim_it_would_support, adopt: false, reason: "a released-benchmark audit is ordered instead",
  }).request;
  assert.equal(closed().declined, EXPERIMENT_CHANNEL_EXHAUSTED_DECLINES, "not counted among the author's refusals");
  assert.deepEqual(undecidedExperimentFindings({ root, cycleId: "cyc" }), { blockers: [], actions: [] });
  const route = significanceRoute({ significance: BELOW, venue: "RSS 2027", requests: readExperimentRequests({ root, cycleId: "cyc" }).requests });
  assert.equal(route.route, "retarget");
  assert.match(significanceHold({ significance: BELOW, venue: "RSS 2027", laneId: "followup-gatekeeper-2477", request: declined, route }),
    /the lab director declined the one extension RSS 2027 is given \(a released-benchmark audit is ordered instead\); the paper goes to a venue whose bar the result meets, and the author retargets it$/);
});

test("far below the venue retargets at once; near gets one round of extension for the venue", () => {
  const far = significanceOf({ recommendation: "weak_reject", venue_significance: {
    verdict: "below", gap: "far", shortfall: "one task", fits_venue: { name: "IEEE RA-L", why: "accepts single-task evaluation audits" },
  } });
  assert.deepEqual([far.gap, far.fits_venue.name], ["far", "IEEE RA-L"]);
  assert.deepEqual(significanceRoute({ significance: far, venue: "RSS 2027", requests: [] }).route, "retarget");
  const rejected = significanceOf({ recommendation: "Reject", venue_significance: { verdict: "below" } });
  assert.equal(significanceRoute({ significance: rejected, venue: "RSS 2027", requests: [] }).route, "retarget");
  const near = significanceOf({ recommendation: "weak_reject", venue_significance: { verdict: "below", gap: "near" } });
  assert.equal(significanceRoute({ significance: near, venue: "RSS 2027", requests: [] }).route, "extend");
  // No gap given: one round, as for near.
  assert.equal(significanceRoute({ significance: BELOW, venue: "RSS 2027", requests: [] }).route, "extend");
  assert.equal(significanceRoute({ significance: significanceOf({ venue_significance: { verdict: "meets" } }), venue: "RSS 2027", requests: [] }), null);

  // Adopted: the venue waits for its one round, then judges it.
  const asked = { raised_by: SIGNIFICANCE_SOURCE, venue: "RSS 2027", evidence_sha256: "e1", decision: { adopt: true } };
  assert.equal(significanceRoute({ significance: near, venue: "RSS 2027", requests: [asked], evidence: "e1" }).route, "extend");
  const ran = { ...asked, executed_by: [{ lane_id: "followup-runner-900" }] };
  assert.equal(significanceRoute({ significance: near, venue: "RSS 2027", requests: [ran], evidence: "e1" }).route, "extend",
    "run, but not yet in the paper: the referee has not read it");
  assert.match(significanceRoute({ significance: near, venue: "RSS 2027", requests: [ran], evidence: "e2" }).why,
    /the extension adopted for RSS 2027 has run and the paper rests on it, and the result is still below the bar/);
  // Another venue's round is not this venue's.
  assert.equal(significanceRoute({ significance: near, venue: "IEEE SMC 2027", requests: [ran], evidence: "e2" }).route, "extend");
});

test("a venue given up is recorded once and is not chosen again on the same runs", () => {
  const root = lab();
  const far = significanceOf({ recommendation: "reject", venue_significance: {
    verdict: "below", gap: "far", fits_venue: { name: "IEEE RA-L", why: "single-task evaluation audits" },
  } });
  recordAbandonedVenue({ root, cycleId: "cyc", venue: "RSS 2027", why: "far below", significance: far, evidence: "e1", at: "2026-12-04T07:00:00Z" });
  recordAbandonedVenue({ root, cycleId: "cyc", venue: "rss  2027", why: "far below", significance: far, evidence: "e1" });
  const history = readVenueHistory({ root, cycleId: "cyc" });
  assert.deepEqual(history.abandoned.map((item) => [item.venue, item.evidence_sha256, item.fits_venue.name]), [["RSS 2027", "e1", "IEEE RA-L"]]);
  assert.ok(returnedToAbandonedVenue({ history, venue: "RSS-2027", evidence: "e1" }));
  assert.equal(returnedToAbandonedVenue({ history, venue: "RSS 2027", evidence: "e2" }), null, "new runs may go back");
  assert.equal(returnedToAbandonedVenue({ history, venue: "IEEE RA-L", evidence: "e1" }), null);
  const action = retargetAction({ venue: "RSS 2027", why: "the novelty referee judged the result far below RSS 2027's bar", significance: far, history });
  assert.deepEqual([action.type, action.preferred_role, action.priority, action.required_for_gate],
    ["venue_retarget_followup", "author", "critical", true]);
  assert.equal(action.blocker_reasons[0], action.description, "a round hands its lane the finding itself");
  assert.match(action.description, /^RETARGET THE PAPER \(owner decision 2026-12-04\): the novelty referee judged the result far below RSS 2027's bar, so RSS 2027 is set above what this result is/);
  assert.match(action.description, /the novelty referee named IEEE RA-L \(single-task evaluation audits\) -- and not one given up \(RSS 2027\)/);
});

test("a venue set below the result sends the paper up, once on the same runs", () => {
  const root = lab();
  // MEASURED 2026-12-04: author 353 moved the paper from RSS 2027 to IEEE SMC
  // 2027 on its own, on the referee's "below RSS".
  const tooLow = significanceOf({ recommendation: "accept", venue_significance: {
    verdict: "meets", level: "too low", higher_venue: { name: "IEEE Robotics and Automation Letters", why: "publishes single-benchmark evaluation audits" },
  } });
  assert.deepEqual([tooLow.level, tooLow.higher_venue.name], ["too_low", "IEEE Robotics and Automation Letters"]);
  assert.equal(significanceOf({ venue_significance: { verdict: "meets", level: "too_low" } }).level, null, "too low names the venue above");
  assert.equal(significanceOf({ venue_significance: { verdict: "below", level: "too_low", higher_venue: "X" } }).higher_venue, null);
  const matched = significanceOf({ venue_significance: { verdict: "meets", level: "matched" } });
  assert.equal(significanceRoute({ significance: matched, venue: "IEEE SMC 2027", requests: [] }), null);

  const history = () => readVenueHistory({ root, cycleId: "cyc" });
  const route = significanceRoute({ significance: tooLow, venue: "IEEE SMC 2027", requests: [], evidence: "e1", history: history() });
  assert.equal(route.route, "raise");
  assert.match(route.why, /above IEEE SMC 2027's bar: it also meets IEEE Robotics and Automation Letters's/);
  const action = raiseAction({ venue: "IEEE SMC 2027", why: route.why, significance: tooLow, history: history() });
  assert.deepEqual([action.type, action.preferred_role, action.required_for_gate], ["venue_retarget_followup", "author", true]);
  assert.match(action.blocker_reasons[0], /^RETARGET THE PAPER UPWARD \(owner decision 2026-12-04\): .* so IEEE SMC 2027 is set below what this result is\. Move it to IEEE Robotics and Automation Letters \(publishes single-benchmark evaluation audits\)/);

  recordRaisedVenue({ root, cycleId: "cyc", venue: "IEEE SMC 2027", why: route.why, significance: tooLow, evidence: "e1" });
  recordRaisedVenue({ root, cycleId: "cyc", venue: "IEEE SMC 2027", why: route.why, significance: tooLow, evidence: "e1" });
  assert.deepEqual(history().raised.map((item) => [item.from, item.to]), [["IEEE SMC 2027", "IEEE Robotics and Automation Letters"]]);
  // Sent up once on these runs: a second "too low" on them moves nothing.
  assert.equal(significanceRoute({ significance: tooLow, venue: "IEEE SMC 2027", requests: [], evidence: "e1", history: history() }), null);
  // New runs may go up again, but never to a venue given up on them.
  assert.equal(significanceRoute({ significance: tooLow, venue: "IEEE SMC 2027", requests: [], evidence: "e2", history: history() }).route, "raise");
  recordAbandonedVenue({ root, cycleId: "cyc", venue: "IEEE Robotics and Automation Letters", why: "far below", significance: null, evidence: "e2" });
  assert.equal(significanceRoute({ significance: tooLow, venue: "IEEE SMC 2027", requests: [], evidence: "e2", history: history() }), null);
  assert.equal(history().abandoned.length, 1, "the two lists are kept side by side");
});

test("the owner's floor of venues: a paper moved down goes to one, and below one it returns to research", () => {
  for (const name of ["IEEE Robotics and Automation Letters", "IEEE RA-L", "ICRA 2027",
    "2027 IEEE/RSJ International Conference on Intelligent Robots and Systems (IROS)", "Conference on Robot Learning 2027"]) {
    assert.equal(isFloorVenue(name), true, name);
  }
  for (const name of ["IEEE International Conference on Systems, Man, and Cybernetics 2027", "ECTI-CON 2027",
    "Robotics: Science and Systems 2027", "Moral Philosophy Quarterly"]) {
    assert.equal(isFloorVenue(name), false, name);
  }
  const far = significanceOf({ recommendation: "weak_reject", venue_significance: {
    verdict: "below", gap: "far", fits_venue: { name: "ECTI-CON 2027", why: "one MuJoCo push-box task" },
  } });
  // Above the floor, a far result moves down -- and only as far as the floor.
  assert.equal(significanceRoute({ significance: far, venue: "IEEE SMC 2027", requests: [] }).route, "retarget");
  const action = retargetAction({ venue: "IEEE SMC 2027", why: "far below", significance: far, history: { abandoned: [] } });
  assert.match(action.description, /no lower than the owner's floor of venues: IEEE Robotics and Automation Letters \(RA-L\), IEEE International Conference on Robotics and Automation \(ICRA\)/);
  assert.match(action.description, /the novelty referee named ECTI-CON 2027, which is below that floor, so go no lower than the floor/);
  // At the floor there is nowhere lower: research, whatever the gap or the director.
  const atFloor = significanceRoute({ significance: far, venue: "IEEE Robotics and Automation Letters", requests: [] });
  assert.deepEqual(atFloor, { route: "research", why: "IEEE Robotics and Automation Letters is at the owner's floor of venues and the result is below its bar" });
  const declined = [{ raised_by: SIGNIFICANCE_SOURCE, venue: "IEEE Robotics and Automation Letters", decision: { adopt: false, reason: "no" } }];
  assert.equal(significanceRoute({ significance: far, venue: "IEEE Robotics and Automation Letters", requests: declined }).route, "research");
  assert.match(significanceHold({ significance: far, venue: "IEEE Robotics and Automation Letters", laneId: "g", request: declined[0], route: atFloor }),
    /the paper is paused, no writer works on it, and the lab director declined the extension \(no\), and the paper stays paused until the research extends it$/);
  const asked = significanceRequest({ significance: far, venue: "IEEE Robotics and Automation Letters", claim: "c", evidence: "e" });
  assert.equal(asked.at_floor, true);
  const root = lab();
  registerSignificanceRequest({ root, cycleId: "cyc", request: asked });
  const [director] = undecidedExperimentFindings({ root, cycleId: "cyc" }).actions;
  assert.match(director.description, /is at the owner's floor of venues, so the paper does not move down: it is paused until the result reaches the bar/);
  assert.match(director.description, /A decline does not release the paper\./);
});

test("a venue given up asks the director nothing more and designs nothing more", () => {
  const root = lab();
  const row = registerSignificanceRequest({ root, cycleId: "cyc", request: request() });
  assert.equal(undecidedExperimentFindings({ root, cycleId: "cyc", significanceVenue: "IEEE RA-L" }).actions.length, 0);
  assert.equal(undecidedExperimentFindings({ root, cycleId: "cyc", significanceVenue: "RSS 2027" }).actions.length, 1);
  decideExperimentRequest({ root, cycleId: "cyc", claim: row.claim_it_would_support, adopt: true, reason: "one round" });
  assert.equal(adoptedExperimentFollowupActions({ root, cycleId: "cyc", significanceVenue: "IEEE RA-L" }).length, 0);
  assert.equal(adoptedExperimentFollowupActions({ root, cycleId: "cyc", significanceVenue: "RSS 2027" }).length, 1);
});

test("an adopted extension is designed by an analyst, and reported by the author until the claim has changed", () => {
  const root = lab();
  const row = registerSignificanceRequest({ root, cycleId: "cyc", request: request() });
  const adopted = decideExperimentRequest({
    root, cycleId: "cyc", claim: row.claim_it_would_support, adopt: true, reason: "the audit is the cheapest route to reach",
  }).request;
  assert.match(significanceHold({ significance: BELOW, venue: "RSS 2027", laneId: "followup-gatekeeper-2477", request: adopted }),
    /the lab director adopted the extension, and the paper is read against the bar again when it rests on the new runs$/);
  const design = adoptedExperimentFollowupActions({ root, cycleId: "cyc" });
  assert.deepEqual(design.map((action) => [action.type, action.preferred_role, action.required_for_gate]),
    [["author_requested_experiment", "analyst", true]]);
  assert.match(design[0].description, /^design the extension the lab director adopted to bring the result to RSS 2027's bar for significance: \(1\) Run the paired audit/);

  // The run has executed: the author reports it once, on the claim it was
  // raised for.
  const file = path.join(root, "state", "cyc-experiment-requests.json");
  const ledger = JSON.parse(fs.readFileSync(file, "utf8"));
  ledger.requests[0].executed_by = [{ lane_id: "followup-runner-900", check_id: "audit", pass_fail: "pass" }];
  fs.writeFileSync(file, JSON.stringify(ledger));
  const report = adoptedExperimentFollowupActions({ root, cycleId: "cyc", currentClaim: "c0ffee0123456789" });
  assert.deepEqual(report.map((action) => [action.type, action.preferred_role]), [["author_requested_experiment_answered", "author"]]);
  assert.match(report[0].description, /^the extension the lab director adopted to bring the result to RSS 2027's bar for significance has run -- report it/);
  assert.match(report[0].blocker_reasons[0], /state the claim at the reach the evidence now supports, wider or not: the novelty referee reads the changed claim/);
  assert.deepEqual(adoptedExperimentFollowupActions({ root, cycleId: "cyc", currentClaim: "a-claim-that-reports-it" }), []);
});

test("a request raised on a body of evidence is reported until the paper rests on other runs, whatever its wording", () => {
  const root = lab();
  const row = registerSignificanceRequest({ root, cycleId: "cyc", request: significanceRequest({
    significance: BELOW, venue: "RSS 2027", claim: "c0ffee0123456789", evidence: "e5e5e5e5e5e5e5e5",
  }) });
  // Reworded on the same runs: the same request, asked once.
  registerSignificanceRequest({ root, cycleId: "cyc", request: significanceRequest({
    significance: BELOW, venue: "RSS 2027", claim: "aaaa000000000000", evidence: "e5e5e5e5e5e5e5e5",
  }) });
  assert.equal(readExperimentRequests({ root, cycleId: "cyc" }).requests.length, 1);
  decideExperimentRequest({ root, cycleId: "cyc", claim: row.claim_it_would_support, adopt: true, reason: "run it" });
  const file = path.join(root, "state", "cyc-experiment-requests.json");
  const ledger = JSON.parse(fs.readFileSync(file, "utf8"));
  ledger.requests[0].executed_by = [{ lane_id: "followup-runner-900", check_id: "audit", pass_fail: "pass" }];
  fs.writeFileSync(file, JSON.stringify(ledger));
  const reported = (currentClaim, currentEvidence) => adoptedExperimentFollowupActions({ root, cycleId: "cyc", currentClaim, currentEvidence })
    .map((action) => action.type);
  assert.deepEqual(reported("a-reworded-claim", "e5e5e5e5e5e5e5e5"), ["author_requested_experiment_answered"],
    "rewording the claim does not report the run");
  assert.deepEqual(reported("a-reworded-claim", "f0f0f0f0f0f0f0f0"), []);
});
