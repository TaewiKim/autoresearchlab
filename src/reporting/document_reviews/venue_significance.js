"use strict";

// Is the result large enough for the venue, however well the paper argues it?
//
// OWNER DECISION 2026-12-04: the novelty referee's verdict reflects the
// venue's bar for significance, and a result below it is not sent back to the
// writers: it returns to the research side as a request to extend the
// experiments.
//
// MEASURED ON cycle-a-20260919, 2026-12-04: novelty referee 2477
// wrote "The empirical reach is narrow for RSS. Both cohorts use one synthetic
// bank, one simulated task, six anchors and one friction setting", set the
// paper beside accepted policy papers with 12 tasks in four benchmarks and 72
// simulated and four physical tasks, scored the venue's own "Value of
// Hypothesis" 3 of 4 -- and returned 6 of 10, weak_accept, with A1 to A8 all at
// 4. The referee scored the case the paper makes for its claim
// (docs/presentation-standard.md, section 3.1), and the case was made. What
// only new data would settle went into experiment_gaps, which were "recorded
// for the owner" and held nothing; the experiments referee's two gaps said the
// same and also held nothing. The paper was three blockers from passing its
// gate on wording and one figure. The owner, the same day: the paper proposes
// something too narrow, and it is to be established by more advanced
// experiments, not by wording.
//
// So the referee decides two things and returns them apart: how well the
// claim is argued (A1 to A8, the writers'), and whether the result meets the
// venue's bar (venue_significance, the research side's). The second is read
// here.

const { createHash } = require("crypto");
const { SIGNIFICANCE_SOURCE } = require("../experiment_requests");

// The extensions a request carries to the director.
const MAX_EXTENSIONS = 3;

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function clip(value, length) {
  const said = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return said.length > length ? `${said.slice(0, length - 3)}...` : said;
}

// The evidence a paper rests on: the runs its numbers come from
// (numbers_manifest: each number with the lane that produced it, or, where no
// lane is named, the artifact it was read from). Rewording changes none of
// it; a new experiment written into the paper does. Null for a paper that
// binds no number.
//
// A request to extend the experiments is made once per body of evidence the
// referee judged. MEASURED ON cycle-a-20260919, 2026-12-04: the
// twenty renders refereed from 2026-12-03 10:09 to 2026-12-04 05:58 carried
// fifteen claim digests, six sets of cited artifacts and five sets of
// producing runs. A request keyed by the claim would have put the same
// shortfall before the lab director fifteen times.
function evidenceDigest(paper) {
  const entries = asArray(paper?.numbers_manifest);
  const runs = entries.map((entry) => String(entry?.lane_id ?? "").trim()).filter(Boolean);
  const sources = runs.length
    ? runs
    : entries.map((entry) => String(entry?.source_artifact ?? "").trim()).filter(Boolean);
  const set = [...new Set(sources)].sort();
  return set.length ? createHash("sha256").update(JSON.stringify(set)).digest("hex") : null;
}

// What the referee decided, or null when it decided nothing: a review that
// does not say "meets" or "below" did not judge the result against the bar.
function significanceOf(review) {
  const said = review?.venue_significance;
  if (!said || typeof said !== "object") return null;
  const verdict = String(said.verdict || "").trim().toLowerCase();
  if (verdict !== "meets" && verdict !== "below") return null;
  return {
    verdict,
    basis: clip(said.basis, 500),
    shortfall: clip(said.shortfall, 400),
    comparators: asArray(said.comparators).slice(0, 5)
      .map((item) => clip(typeof item === "object" && item ? [item.paper, item.evaluation].filter(Boolean).join(": ") : item, 240))
      .filter(Boolean),
    extensions: asArray(said.extensions).slice(0, MAX_EXTENSIONS + 2).map((item) => {
      const extension = typeof item === "object" && item ? item : { experiment: item };
      return {
        experiment: clip(extension.experiment, 400),
        establishes: clip(extension.establishes, 240),
        meets_bar_if: clip(extension.meets_bar_if, 240),
        does_not_if: clip(extension.does_not_if, 240),
      };
    }).filter((extension) => extension.experiment),
  };
}

// The request the ledger carries to the lab director
// (experiment_requests.js registerSignificanceRequest). The design stays the
// director's: these are the referee's proposals, named so that a decision can
// be recorded against them.
function significanceRequest({ significance, venue, claim, evidence = null, laneId }) {
  if (significance?.verdict !== "below") return null;
  const name = clip(venue, 80) || "the target venue";
  const extensions = significance.extensions.slice(0, MAX_EXTENSIONS);
  const first = extensions[0] || null;
  return {
    claim_it_would_support: evidence
      ? `The result meets ${name}'s bar for significance (evidence ${String(evidence).slice(0, 12)}).`
      : `The result meets ${name}'s bar for significance (claim ${String(claim || "unrecorded").slice(0, 12)}).`,
    why_current_evidence_is_short: [significance.shortfall, significance.basis].filter(Boolean).join(" ")
      || `the novelty referee judged the result below ${name}'s bar for significance`,
    experiment: extensions.length
      ? extensions.map((extension, index) => `(${index + 1}) ${extension.experiment}`).join(" ")
      : `Extend the experiments until the result has the reach ${name} publishes.`,
    what_it_would_measure: first?.establishes || "the result beyond the cases the paper tested",
    result_that_licenses_the_claim: first?.meets_bar_if || `the result holds at the reach ${name}'s accepted papers report`,
    result_that_refutes_it: first?.does_not_if || "the result does not hold beyond the cases the paper tested",
    venue: name,
    referee_lane: laneId || null,
    claim_sha256: claim || null,
    evidence_sha256: evidence || null,
    comparators: significance.comparators,
    extensions,
  };
}

// The line that holds the paper. It is addressed to nobody who writes: the
// author gate carries it as a dependency (document_reviews/requests.js), and
// the director's action comes from the ledger.
function significanceHold({ significance, venue, laneId, request }) {
  if (significance?.verdict !== "below") return null;
  const name = clip(venue, 80) || "the target venue";
  const decision = request?.decision || null;
  const standing = !request ? "the request to extend the experiments could not be recorded"
    : !decision ? "the request to extend the experiments is with the lab director"
      : decision.adopt === true
        ? "the lab director adopted the extension, and the paper is read against the bar again when its claim rests on the new evidence"
        : `the lab director declined the referee's extension (${clip(decision.reason, 200)}); the paper stays held until its`
          + " claim rests on evidence the referee judges at the bar";
  return `the result is below ${name}'s bar for significance (novelty referee ${laneId || "review"}):`
    + ` ${significance.shortfall || significance.basis || "the referee gave no reason"}`
    + ` Wording does not raise it and no writer is asked to (owner decision 2026-12-04): ${standing}`;
}

module.exports = { SIGNIFICANCE_SOURCE, evidenceDigest, significanceOf, significanceRequest, significanceHold };
