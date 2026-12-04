"use strict";
const fs = require("fs");
const path = require("path");
const { ANGLES } = require("../../src/reporting/document_reviews/referee_review");

// The paper's two referees and its concept-figure reviewer
// (src/reporting/document_reviews/referee_review.js), for a test about
// something else in the paper gate: each reads the render the writing-guide
// request names and requires nothing, so no meta-review is needed.
// `request` is the paper review's writing_guide_review_request; lane numbers
// start at `firstLane`, one per referee, and must be new for each render.
function refereesAccept(root, cycleId, request, firstLane = 9700) {
  ANGLES.forEach((angle, index) => {
    const dir = path.join(root, "lanes", cycleId, `followup-gatekeeper-${firstLane + index}`);
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    write("lane-contract.json", {});
    write("role-plan.json", {
      role: "gatekeeper", action_type: angle.action,
      planner_metadata: {
        target_rubric: angle.rubric,
        referee_review_request: {
          request_id: "referee_review", angle: angle.key, bundle_version: 1,
          paper_hash: request.paper_hash, tex_sha256: request.tex_sha256,
        },
      },
    });
    write("final-status.json", { status: "completed" });
    write("result.json", {});
    write("referee-review.json", {
      paper_hash: request.paper_hash, angle: angle.key, review_evidence: { tex_sha256: request.tex_sha256 },
      referee_review: angle.picture ? {
        summary: "The first panel shows the idea and what is new.", concept_figure: "Figure 1a",
        criteria: Object.fromEntries(angle.criteria.map((name) => [name, angle.bar])), must: [], should: [], could: [],
      } : {
        summary: "The claim is supported at the strength stated.", strengths: ["paired design"], weaknesses: [],
        must: [], should: [], could: [], score: 7, confidence: 4, recommendation: "accept",
        // The novelty referee also scores the case the paper makes for its claim.
        ...(angle.criteria ? { criteria: Object.fromEntries(angle.criteria.map((name) => [name, angle.bar])) } : {}),
        // And says whether the result meets the venue's bar for significance.
        ...(angle.significance ? { venue_significance: { verdict: "meets", basis: "the evaluation has the reach the venue publishes" } } : {}),
      },
    });
  });
}

module.exports = { refereesAccept };
