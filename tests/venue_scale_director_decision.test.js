"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { venueScaleExperimentRequest, VENUE_SCALE_SOURCE } = require("../src/reporting/document_reviews/venue_standard");
const { recordExperimentRequests, readExperimentRequests, decideExperimentRequest, undecidedExperimentFindings } = require("../src/reporting/experiment_requests");

// OWNER DECISION 2026-12-01: whether to run more experiments to reach a venue's
// evaluation scale is the director's decision. MEASURED: the yaw-cut manuscript
// targeted RSS and the gate found its evaluation below RSS's own norm.
const paper = {
  target_venue: {
    name: "Robotics: Science and Systems (RSS)",
    guidelines_url: "https://roboticsconference.org/information/authorinfo/",
    checked_on: "2026-12-01",
    standard: {
      acceptance_rate: "30%",
      source_url: "https://roboticsconference.org",
      checked_on: "2026-12-01",
      evaluation_norm: { described: "real-robot trials across several tasks", papers_read: [{ title: "x" }] },
      accepts_contribution_types: ["method"],
    },
  },
  evaluation_scale: { described: "one simulated panel", matches_venue_norm: false, why: "Add real-robot trials on two tasks." },
};

test("a venue-scale gap becomes one experiment request the director decides", () => {
  const request = venueScaleExperimentRequest(paper);
  assert.ok(request, "a recorded norm the evaluation does not meet is a request");
  assert.equal(request.experiment, "Add real-robot trials on two tasks.");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "venue-scale-"));
  recordExperimentRequests({ root, cycleId: "c", requests: [request], source: VENUE_SCALE_SOURCE });
  recordExperimentRequests({ root, cycleId: "c", requests: [venueScaleExperimentRequest(paper)], source: VENUE_SCALE_SOURCE });
  const ledger = readExperimentRequests({ root, cycleId: "c" });
  assert.equal(ledger.requests.length, 1, "the same claim every round, one ledger entry");
  const pending = undecidedExperimentFindings({ root, cycleId: "c" });
  assert.equal(pending.actions[0].preferred_role, "lab-director");
  assert.match(pending.actions[0].description, /Decide whether to run more experiments/);
  decideExperimentRequest({ root, cycleId: "c", claim: request.claim_it_would_support, adopt: false, reason: "budget goes to the next lead" });
  assert.equal(undecidedExperimentFindings({ root, cycleId: "c" }).actions.length, 0);
});

test("an evaluation that meets the venue norm raises no request", () => {
  assert.equal(venueScaleExperimentRequest({ ...paper, evaluation_scale: { matches_venue_norm: true } }), null);
});

// OWNER DECISION 2026-12-02: the paper gate does not demand experiments without
// bound. MEASURED: six venue-scale requests, one per venue the author moved to.
test("one decision on the evaluation's scale settles it for every later venue", () => {
  const { registerVenueScaleRequest } = require("../src/reporting/experiment_requests");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "venue-settled-"));
  const first = registerVenueScaleRequest({ root, cycleId: "c", request: venueScaleExperimentRequest(paper), source: VENUE_SCALE_SOURCE });
  assert.equal(first.status, "pending");
  decideExperimentRequest({ root, cycleId: "c", claim: first.claim_it_would_support, adopt: false, reason: "the norm is qualitative" });
  const moved = JSON.parse(JSON.stringify(paper));
  moved.target_venue.name = "PLOS ONE";
  const second = registerVenueScaleRequest({ root, cycleId: "c", request: venueScaleExperimentRequest(moved), source: VENUE_SCALE_SOURCE });
  assert.equal(second.status, "declined", "the earlier decision answers the new venue");
  assert.equal(readExperimentRequests({ root, cycleId: "c" }).requests.length, 1, "no new request");
});

test("a closed experiment channel opens no venue-scale request", () => {
  const { registerVenueScaleRequest } = require("../src/reporting/experiment_requests");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "venue-closed-"));
  for (let i = 0; i < 5; i += 1) {
    recordExperimentRequests({ root, cycleId: "c", requests: [{ claim_it_would_support: `c${i}`, experiment: "e" }], source: "author" });
    decideExperimentRequest({ root, cycleId: "c", claim: `c${i}`, adopt: false, reason: "no" });
  }
  assert.equal(registerVenueScaleRequest({ root, cycleId: "c", request: venueScaleExperimentRequest(paper), source: VENUE_SCALE_SOURCE }), null);
  assert.equal(readExperimentRequests({ root, cycleId: "c" }).requests.length, 5);
});
