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
//
// OWNER DECISION 2026-12-04, the same day: a result far below the target
// venue's bar means the venue was set wrong. The programme does not extend the
// experiments without end to reach it; it lowers the venue. The rule
// (significanceRoute):
//
//   FAR BELOW -- retarget at once, no extension. The referee says the gap is
//   "far": one round of extensions the programme can run with what it has
//   (simulation, released benchmarks and datasets, its compute) would not bring
//   the result to the bar -- it needs several rounds, means the programme does
//   not have (physical robots, data it cannot obtain), or a different result.
//   A referee who recommends reject has said the same.
//
//   NEAR -- one round of extension for this venue, and one only. The lab
//   director adopts it or declines it. A decline retargets the paper; so does
//   a result still below the bar once the adopted extension has run and the
//   paper rests on it.
//
//   RETARGET -- the author moves the paper to a venue whose accepted papers on
//   the nearest topic report the reach this result has (the referee names one
//   in fits_venue). A venue given up is recorded and is not chosen again on
//   the same evidence. Only the significance bar follows the venue: the gate's
//   threshold is the owner's floor whatever the venue (venue_standard.js).
//
// THE FLOOR (owner decision 2026-12-04, the same day; policy/venue_floor.js):
// a paper is not moved below the main robotics conferences and journals. A
// paper moved down goes to one of them, and a result below the bar of one of
// them stops the paper: no writer works on it, and the request to extend the
// experiments goes to research, where a decline does not release it.
//
// And the other way (owner decision 2026-12-04, the same day): the venue is
// not set below the result either. MEASURED ON cycle-a-20260919,
// 2026-12-04: author 353, asked only to rewrite the AI-use statement, read the
// referee's "below RSS" in its context and moved the paper to IEEE SMC 2027,
// whose society reports a 55% acceptance rate, before the lab director had
// decided the venue's one extension. The author chooses the venue (owner
// decision 2026-12-01); the referee says when it is set too low, names a
// clearly more selective venue whose accepted papers report this reach, and
// the paper goes up -- once per body of evidence, so that a paper cannot be
// sent up and down between two venues without end.

const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");
const { SIGNIFICANCE_SOURCE, isSignificanceRequest } = require("../experiment_requests");
const { FLOOR_NAMES, isFloorVenue } = require("../../policy/venue_floor");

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

// Whether a venue the result meets is set below it: level too_low with the
// more selective venue it also meets. Read only with a verdict of meets.
function higherVenueOf(said) {
  if (String(said.verdict || "").trim().toLowerCase() !== "meets") return { level: null, higher_venue: null };
  const level = String(said.level || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const higher = said.higher_venue && typeof said.higher_venue === "object" ? said.higher_venue : { name: said.higher_venue };
  const name = clip(higher.name, 120);
  if (level !== "too_low" || !name) return { level: level === "matched" ? "matched" : null, higher_venue: null };
  return { level: "too_low", higher_venue: { name, why: clip(higher.why, 300) || null } };
}

// What the referee decided, or null when it decided nothing: a review that
// does not say "meets" or "below" did not judge the result against the bar.
function significanceOf(review) {
  const said = review?.venue_significance;
  if (!said || typeof said !== "object") return null;
  const verdict = String(said.verdict || "").trim().toLowerCase();
  if (verdict !== "meets" && verdict !== "below") return null;
  const gap = String(said.gap || "").trim().toLowerCase();
  const fits = said.fits_venue && typeof said.fits_venue === "object" ? said.fits_venue : { name: said.fits_venue };
  return {
    verdict,
    gap: gap === "near" || gap === "far" ? gap : null,
    recommendation: clip(review?.recommendation, 40).toLowerCase() || null,
    fits_venue: clip(fits.name, 120) ? { name: clip(fits.name, 120), why: clip(fits.why, 300) || null } : null,
    ...higherVenueOf(said),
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
    at_floor: isFloorVenue(name),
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
function significanceHold({ significance, venue, laneId, request, route = null }) {
  if (significance?.verdict !== "below") return null;
  const name = clip(venue, 80) || "the target venue";
  const decision = request?.decision || null;
  const standing = route?.route === "retarget"
    ? `${route.why}; the paper goes to a venue whose bar the result meets, and the author retargets it`
    : route?.route === "research"
      ? `${route.why}: the paper is paused, no writer works on it, and ${
        !request ? "the request to extend the experiments could not be recorded"
          : !decision ? "the request to extend the experiments is with the lab director"
            : decision.adopt === true ? "the lab director adopted the extension; the paper resumes when it rests on the new runs"
              : `the lab director declined the extension (${clip(decision.reason, 200)}), and the paper stays paused until the research extends it`}`
    : !request ? "the request to extend the experiments could not be recorded"
      : !decision ? `the request for the one extension ${name} is given is with the lab director`
        : "the lab director adopted the extension, and the paper is read against the bar again when it rests on the new runs";
  return `the result is below ${name}'s bar for significance (novelty referee ${laneId || "review"}):`
    + ` ${significance.shortfall || significance.basis || "the referee gave no reason"}`
    + ` Wording does not raise it and no writer is asked to (owner decision 2026-12-04): ${standing}`;
}

// Two names for one venue are compared on their letters and digits.
function venueKey(name) {
  return clip(name, 80).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Extend the experiments for this venue, or retarget the paper. `requests` is
// the experiment-request ledger; `evidence` the runs the paper rests on now.
function significanceRoute({ significance, venue, requests, evidence = null, history = null }) {
  const name = clip(venue, 80) || "the target venue";
  if (significance?.verdict === "meets") {
    if (significance.level !== "too_low" || !significance.higher_venue) return null;
    // Up once per body of evidence, and never to a venue given up on it.
    const raised = asArray(history?.raised).some((item) => (item.evidence_sha256 || null) === (evidence || null));
    const givenUp = returnedToAbandonedVenue({ history, venue: significance.higher_venue.name, evidence });
    if (raised || givenUp) return null;
    return {
      route: "raise",
      why: `the novelty referee judged the result above ${name}'s bar: it also meets ${significance.higher_venue.name}'s`,
    };
  }
  if (significance?.verdict !== "below") return null;
  // At the floor there is no venue to go down to: the research extends the
  // result, however far below the bar it is and whatever the director answers.
  if (isFloorVenue(name)) {
    return {
      route: "research",
      why: `${name} is at the owner's floor of venues and the result is below its bar`,
    };
  }
  if (significance.gap === "far" || significance.recommendation === "reject") {
    return {
      route: "retarget",
      why: `the novelty referee judged the result far below ${name}'s bar`
        + (significance.gap === "far" ? ": one round of extensions the programme can run would not reach it" : " and recommended reject"),
    };
  }
  const here = asArray(requests).filter((item) => isSignificanceRequest(item) && venueKey(item.venue) === venueKey(name));
  const declined = here.find((item) => item.decision && item.decision.adopt !== true);
  if (declined) {
    return {
      route: "retarget",
      why: `the lab director declined the one extension ${name} is given (${clip(declined.decision.reason, 200)})`,
    };
  }
  const ran = here.find((item) => item.decision?.adopt === true && asArray(item.executed_by).length
    && (item.evidence_sha256 ? Boolean(evidence) && item.evidence_sha256 !== evidence : true));
  if (ran) {
    return {
      route: "retarget",
      why: `the extension adopted for ${name} has run and the paper rests on it, and the result is still below the bar`,
    };
  }
  return { route: "extend", why: `one round of extension for ${name}` };
}

// The venues this cycle's paper has given up, and on what evidence.
function venueHistoryPath(root, cycleId) {
  return path.join(root, "state", `${cycleId}-venue-history.json`);
}

function readVenueHistory({ root, cycleId }) {
  try {
    const history = JSON.parse(fs.readFileSync(venueHistoryPath(root, cycleId), "utf8"));
    return { abandoned: asArray(history?.abandoned), raised: asArray(history?.raised) };
  } catch {
    return { abandoned: [], raised: [] };
  }
}

function writeVenueHistory({ root, cycleId, history }) {
  fs.mkdirSync(path.dirname(venueHistoryPath(root, cycleId)), { recursive: true });
  fs.writeFileSync(venueHistoryPath(root, cycleId), JSON.stringify({
    abandoned: asArray(history.abandoned), raised: asArray(history.raised),
  }, null, 2));
}

// A paper sent up from a venue set below its result: once per body of evidence.
function recordRaisedVenue({ root, cycleId, venue, why, significance, evidence = null, at = new Date().toISOString() }) {
  const history = readVenueHistory({ root, cycleId });
  const known = history.raised.find((item) => (item.evidence_sha256 || null) === (evidence || null));
  if (known) return known;
  const entry = {
    from: clip(venue, 120),
    to: significance?.higher_venue?.name || null,
    raised_at: at,
    why: clip(why, 400),
    referee_lane: significance?.lane_id || null,
    evidence_sha256: evidence || null,
  };
  writeVenueHistory({ root, cycleId, history: { ...history, raised: history.raised.concat([entry]) } });
  return entry;
}

// Recorded once per venue and body of evidence.
function recordAbandonedVenue({ root, cycleId, venue, why, significance, evidence = null, at = new Date().toISOString() }) {
  const history = readVenueHistory({ root, cycleId });
  const known = history.abandoned.find((item) => venueKey(item.venue) === venueKey(venue) && (item.evidence_sha256 || null) === (evidence || null));
  if (known) return known;
  const entry = {
    venue: clip(venue, 120),
    abandoned_at: at,
    why: clip(why, 400),
    referee_lane: significance?.lane_id || null,
    evidence_sha256: evidence || null,
    fits_venue: significance?.fits_venue || null,
  };
  writeVenueHistory({ root, cycleId, history: { ...history, abandoned: history.abandoned.concat([entry]) } });
  return entry;
}

// A paper sent back to a venue it gave up, on the evidence it gave it up on.
function returnedToAbandonedVenue({ history, venue, evidence = null }) {
  return asArray(history?.abandoned).find((item) => venueKey(item.venue) === venueKey(venue)
    && (item.evidence_sha256 || null) === (evidence || null)) || null;
}

// The author's action when the venue is set below the result.
function raiseAction({ venue, why, significance, history }) {
  const name = clip(venue, 80) || "the target venue";
  const higher = significance?.higher_venue;
  const given = asArray(history?.abandoned).map((item) => item.venue).filter(Boolean);
  const instruction =
    `RETARGET THE PAPER UPWARD (owner decision 2026-12-04): ${why}, so ${name} is set below what this result is.`
    + ` Move it to ${higher?.name || "the more selective venue the referee named"}${higher?.why ? ` (${higher.why})` : ""}`
    + " or a venue of the same standing on the nearest topic"
    + (given.length ? `, not one given up (${given.join("; ")})` : "")
    + ". Read its own author guidelines and template as in Stage 0, rewrite the manuscript to its format and review"
    + " criteria, and record the venue you left in target_venue.previous_venues. A paper is sent up once on the same runs.";
  return {
    type: "venue_retarget_followup",
    priority: "critical",
    preferred_role: "author",
    target_rubric: "venue_significance",
    required_for_gate: true,
    description: instruction,
    blocker_reasons: [instruction],
  };
}

// The author's action: move the paper to a venue the result meets.
function retargetAction({ venue, why, significance, history }) {
  const name = clip(venue, 80) || "the target venue";
  const given = asArray(history?.abandoned).map((item) => item.venue).filter(Boolean);
  const fits = significance?.fits_venue;
  const floor = FLOOR_NAMES.join(", ");
  const named = !fits ? ""
    : isFloorVenue(fits.name) ? ` -- the novelty referee named ${fits.name}${fits.why ? ` (${fits.why})` : ""}`
      : ` -- the novelty referee named ${fits.name}, which is below that floor, so go no lower than the floor`;
  // A round hands its lane the findings' blocker_reasons and one description
  // for all of them (writing_rounds.js mergedRoundAction), so the instruction
  // is the finding itself.
  const instruction =
    `RETARGET THE PAPER (owner decision 2026-12-04): ${why}, so ${name} is set above what this result is, and no`
    + " further experiment is run for it. Choose the most selective venue whose accepted papers on the nearest topic"
    + ` report the reach this result has, and no lower than the owner's floor of venues: ${floor}`
    + named
    + ` -- and not one given up (${given.length ? given.join("; ") : name}). Read its own author guidelines and`
    + " template as in Stage 0, rewrite the manuscript to its format and review criteria, and record the venue you left"
    + " in target_venue.previous_venues. Do not choose above the result to keep the paper ambitious, or below what it reaches.";
  return {
    type: "venue_retarget_followup",
    priority: "critical",
    preferred_role: "author",
    target_rubric: "venue_significance",
    required_for_gate: true,
    description: instruction,
    blocker_reasons: [instruction],
  };
}

module.exports = {
  SIGNIFICANCE_SOURCE,
  evidenceDigest,
  raiseAction,
  readVenueHistory,
  recordAbandonedVenue,
  recordRaisedVenue,
  retargetAction,
  returnedToAbandonedVenue,
  significanceHold,
  significanceOf,
  significanceRequest,
  significanceRoute,
  venueKey,
  FLOOR_NAMES,
  isFloorVenue,
};
