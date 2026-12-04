"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const {
  ANGLES, META_ACTION, claimDigest, paperReviewState, refereeReviewAssessment, refereeStanding,
} = require("../src/reporting/document_reviews/referee_review");
const { paceWritingActions } = require("../src/reporting/document_reviews/writing_rounds");
const { evidenceDigest } = require("../src/reporting/document_reviews/venue_significance");
const { pastWritingStages } = require("./helpers/writing_stage");

// OWNER DECISION 2026-12-03: the gate must judge the paper's quality.
// MEASURED ON cycle-a-20260919, 2026-12-03: a three-page, 750-word
// manuscript scored 83 against a threshold of 80 with 291 verified runs unused;
// the one independent reviewer was told not to score the science. The owner's
// writing guide (section 10) asks for a novelty referee, an experiments referee
// and a meta-reviewer of their MUST findings; these tests are that review.
const T0 = Date.parse("2026-12-03T10:00:00Z");
const MIN = 60_000;
const [NOVELTY, EXPERIMENTS, CONCEPT] = ANGLES;
const AT_THE_BAR = Object.fromEntries(CONCEPT.criteria.map((name) => [name, 4]));
// The case the paper makes for its claim (presentation standard, section 3.1),
// as the novelty referee scores it; the other referees' reviews carry no such
// scores and none is read from them.
const CASE_AT_THE_BAR = Object.fromEntries(NOVELTY.criteria.map((name) => [name, 4]));

// `concept`: the concept-figure reviewer has already read every render these
// tests assess and found it at the bar, so a test of the two referees of the
// science reads as it did before that review existed.
function lab({ guide = true, concept = true } = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "referee-review-"));
  const root = path.join(project, ".research-lab");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ statement: "the lead" }));
  fs.writeFileSync(path.join(root, "state", "cyc-evidence-catalog.md"), "# catalog");
  if (guide) {
    fs.mkdirSync(path.join(project, "docs", "writing-guide"), { recursive: true });
    fs.writeFileSync(path.join(project, "docs", "writing-guide", "how_to_write_a_paper_v15.md"), "# guide");
  }
  const paper = {
    title: "t",
    target_venue: { name: "RSS 2027", format: { length_limit: "eight pages excluding references", section_structure: "free" } },
  };
  const render = (hash) => ({
    request_id: "writing_guide_compliance", bundle_version: 1, paper_hash: hash, tex_sha256: `tex-${hash}`, pdf_sha256: `pdf-${hash}`,
    paper_json_path: `/bundle/${hash}/paper.json`, paper_tex_path: `/bundle/${hash}/paper.tex`,
    paper_pdf_path: `/bundle/${hash}/paper.pdf`, figure_images: [],
  });
  // A gatekeeper lane as the dispatcher and the reviewer leave it: the request
  // in the plan's planner_metadata, the review in a file in the lane.
  const lane = (name, { action, request, at, minutes = 10, review = null, file = null, status = "completed", plan = true }) => {
    const dir = path.join(root, "lanes", "cyc", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "lane-contract.json"), "{}");
    fs.utimesSync(path.join(dir, "lane-contract.json"), new Date(at), new Date(at));
    if (plan) {
      fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: action, planner_metadata: { referee_review_request: request } }));
    }
    if (!status) return dir;
    fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status }));
    fs.writeFileSync(path.join(dir, "result.json"), "{}");
    fs.utimesSync(path.join(dir, "result.json"), new Date(at + minutes * MIN), new Date(at + minutes * MIN));
    const meta = action === META_ACTION;
    const body = file || (review && {
      paper_hash: request.paper_hash, review_evidence: { tex_sha256: request.tex_sha256 },
      [meta ? "meta_review" : "referee_review"]: review,
    });
    if (body) fs.writeFileSync(path.join(dir, meta ? "referee-meta-review.json" : "referee-review.json"), JSON.stringify(body));
    return dir;
  };
  const seen = new Set();
  // Each render claims something of its own unless a test says it repeats
  // a claim (`title`): the novelty referee reads a claim once.
  const assess = (hash, { title = `t ${hash}`, numbers_manifest = null, venue = null, ...extra } = {}) => {
    if (concept && !seen.has(hash)) {
      seen.add(hash);
      lane(`followup-gatekeeper-${9000 + seen.size}`, {
        action: CONCEPT.action, request: { request_id: "referee_review", angle: CONCEPT.key, ...render(hash) },
        at: (extra.freshSinceMs || T0) - 30 * MIN + seen.size * MIN, minutes: 1,
        review: { summary: "s", concept_figure: "Figure 1a", criteria: AT_THE_BAR, must: [] },
      });
    }
    return refereeReviewAssessment({
      root,
      cycleId: "cyc",
      paper: {
        ...paper, title, ...(numbers_manifest && { numbers_manifest }),
        ...(venue && { target_venue: { ...paper.target_venue, name: venue } }),
      },
      guideRequest: render(hash),
      ...extra,
    });
  };
  // Run the dispatcher's part: open a lane for an action the assessment asked for.
  const answer = (name, action, at, review, extra = {}) => lane(name, { action: action.type, request: action.referee_review_request, at, review, ...extra });
  return { project, root, paper, render, lane, assess, answer };
}

// The result as the novelty referee judges it against the venue's bar for
// significance (venue_significance.js): at the bar unless a test says otherwise.
// A review without the verdict is not a novelty review of the render.
const MEETS_THE_BAR = { verdict: "meets", basis: "the evaluation has the reach the venue publishes" };
const must = (issue, extra = {}) => ({ where: "Results", issue, evidence: "runs.csv row 3", fix: "state it at the measured strength", owner: "author", ...extra });
const review = (extra = {}) => ({
  summary: "s", strengths: ["a"], weaknesses: ["w"], must: [], should: ["x"], could: [], score: 6, confidence: 4,
  recommendation: "weak_accept", criteria: CASE_AT_THE_BAR, venue_significance: MEETS_THE_BAR, ...extra,
});

test("without the owner's guide, or a render published as a snapshot, there is no referee review", () => {
  const off = lab({ guide: false });
  assert.equal(off.assess("h1").active, false);
  const on = lab();
  const legacy = refereeReviewAssessment({ root: on.root, cycleId: "cyc", paper: on.paper, guideRequest: { paper_hash: "h1" } });
  assert.deepEqual([legacy.active, legacy.actions.length, legacy.pending_blocker], [false, 0, null]);
  assert.equal(refereeReviewAssessment({ root: on.root, cycleId: "cyc", paper: on.paper, guideRequest: null }).active, false);
});

test("a render nobody has refereed asks for both referees and the concept-figure review, and holds the gate", () => {
  const { assess } = lab({ concept: false });
  const first = assess("h1");
  assert.deepEqual(first.actions.map((action) => [action.type, action.preferred_role, action.target_rubric, action.required_for_gate]), [
    ["paper_referee_novelty_review", "gatekeeper", "referee_novelty", true],
    ["paper_referee_experiments_review", "gatekeeper", "referee_experiments", true],
    ["paper_concept_figure_review", "gatekeeper", "concept_figure", true],
  ]);
  assert.match(first.pending_blocker, /no independent referee review \(novelty and significance; experiments and statistics; the concept figure\).*h1/);
  assert.deepEqual(first.items, [], "pending scores nothing of its own");
  assert.equal(first.current_reviews, 0);
  const request = first.actions[1].referee_review_request;
  assert.equal(request.angle, "experiments_statistics");
  assert.equal(request.paper_hash, "h1");
  assert.equal(request.venue.length_limit, "eight pages excluding references", "the referee is told what the venue allows");
  assert.match(request.evidence_catalog_path, /cyc-evidence-catalog\.md$/, "and where the whole verified record is");
  assert.equal(request.previous_musts, undefined);
  assert.match(first.actions[0].description, /render h1/, "each render's request is its own task for the dispatcher");
});

test("the referees' MUST findings go to a meta-reviewer before they hold the paper", () => {
  const { assess, answer } = lab();
  const asked = assess("h1").actions;
  answer("followup-gatekeeper-3001", asked[0], T0, review({ must: [must("the related work omits the closest paper")] }));
  const half = assess("h1");
  assert.deepEqual(half.actions.map((action) => action.type), ["paper_referee_experiments_review"], "only the missing referee is asked for");
  assert.equal(half.current_reviews, 2, "the novelty referee's and the concept-figure reviewer's");
  assert.deepEqual(half.items.map((item) => item.reasons.length), [0, 0], "one referee's unchecked findings reach no writer");

  answer("followup-gatekeeper-3002", asked[1], T0 + 5 * MIN, review({
    score: 4, recommendation: "weak_reject",
    must: [must("the abstract's 0.42 gap recomputes to 0.24"), must("panel b has no axis scale", { owner: "illustrator", where: "Figure 2b" })],
    recomputed: [{ claim: "0.42", agrees: false }], experiment_gaps: [{ gap: "one robot only", would_settle: "a second platform" }],
  }));
  const both = assess("h1");
  assert.deepEqual(both.actions.map((action) => action.type), ["paper_referee_meta_review"]);
  assert.match(both.pending_blocker, /3 MUST finding\(s\).*await the meta-reviewer/);
  const metaRequest = both.actions[0].referee_review_request;
  assert.deepEqual(metaRequest.musts.map((item) => [item.id, item.angle, item.owner]), [
    ["N1", "novelty_significance", "author"], ["E1", "experiments_statistics", "author"], ["E2", "experiments_statistics", "illustrator"],
  ]);
  assert.equal(metaRequest.review_files.length, 2);
  assert.match(metaRequest.review_files[0], /followup-gatekeeper-3001[\\/]referee-review\.json$/);
  assert.deepEqual(both.items.map((item) => item.reasons.length), [0, 0], "nothing holds the paper on an unchecked MUST");

  answer("followup-gatekeeper-3003", both.actions[0], T0 + 20 * MIN, { checks: [
    { id: "N1", status: "not_confirmed", note: "reference 7 is that paper" },
    { id: "E1", status: "confirmed", note: "runs.csv gives 0.24" },
    { id: "E2", status: "partly", note: "the scale is missing on the right panel only" },
  ] });
  const done = assess("h1");
  assert.equal(done.pending_blocker, null);
  assert.deepEqual(done.actions, []);
  const [text, figures] = done.items;
  assert.deepEqual([text.name, text.blocking, text.score], ["referee_review_text", true, 90]);
  assert.equal(text.reasons.length, 1, "the finding the meta-reviewer rejected is gone");
  assert.match(text.reasons[0], /referee \(experiments and statistics\) MUST \(Results\): the abstract's 0\.42 gap.*evidence: runs\.csv row 3.*fix:/);
  assert.deepEqual([figures.name, figures.blocking], ["referee_review_figures", true]);
  assert.match(figures.reasons[0], /Figure 2b.*the meta-reviewer confirmed this in part: the scale is missing on the right panel only/);
  assert.equal(done.round_anchor_ms, T0 + 30 * MIN, "the round opens when the last review of the render is in");
  assert.deepEqual(done.review.meta_review, { lane_id: "followup-gatekeeper-3003", checked: 3, confirmed: 1, partly: 1, not_confirmed: 1, unchecked: 0 });
  // The referees' own verdicts are reported as given.
  assert.deepEqual(done.review.referees.map((referee) => [referee.angle, referee.score, referee.recommendation, referee.must_open]), [
    ["novelty_significance", 6, "weak_accept", 0], ["experiments_statistics", 4, "weak_reject", 2], ["concept_figure", null, null, 0],
  ]);
  assert.equal(done.review.mean_score, 5);
  assert.equal(done.review.referees[1].recomputed_disagreeing, 1);
  assert.deepEqual(done.review.referees[1].experiment_gaps, ["one robot only"]);
});

test("a MUST the meta-reviewer did not check stays open, and referees with no MUST need no meta-review", () => {
  const unchecked = lab();
  const asked = unchecked.assess("h1").actions;
  unchecked.answer("followup-gatekeeper-3001", asked[0], T0, review({ must: [must("a"), must("b")] }));
  unchecked.answer("followup-gatekeeper-3002", asked[1], T0, review());
  unchecked.answer("followup-gatekeeper-3003", unchecked.assess("h1").actions[0], T0 + 20 * MIN, { checks: [{ id: "N1", status: "Not Confirmed" }] });
  const left = unchecked.assess("h1");
  assert.equal(left.items[0].reasons.length, 1);
  assert.match(left.items[0].reasons[0], /: b --/);
  assert.equal(left.review.meta_review.unchecked, 1);

  const clean = lab();
  const first = clean.assess("h1").actions;
  clean.answer("followup-gatekeeper-3001", first[0], T0, review({ score: 7, recommendation: "accept" }));
  clean.answer("followup-gatekeeper-3002", first[1], T0, review({ score: 5, recommendation: "weak_reject", experiment_gaps: [{ gap: "g" }] }));
  const passed = clean.assess("h1");
  assert.deepEqual([passed.pending_blocker, passed.actions.length], [null, 0]);
  assert.deepEqual(passed.items.map((item) => [item.score, item.blocking]), [[100, false], [100, false]]);
  assert.equal(
    refereeStanding(passed.review),
    "referees: novelty and significance 7/10 accept, case for the claim lowest 4/5; experiments and statistics 5/10 weak_reject, 1 gap(s) only new data would settle;"
      + " the concept figure lowest criterion 4/5",
    "a pass says no fixable MUST is left, and what the referees would decide is said beside it",
  );
});

test("the next render's referee checks what the last one left open and adds only what is new", () => {
  const { assess, answer } = lab();
  const asked = assess("h1").actions;
  answer("followup-gatekeeper-3001", asked[0], T0, review());
  answer("followup-gatekeeper-3002", asked[1], T0, review({ must: [must("claim A outruns its runs"), must("no interval on the gap"), must("dropped by the meta-reviewer")] }));
  answer("followup-gatekeeper-3003", assess("h1").actions[0], T0 + 20 * MIN, { checks: [
    { id: "E1", status: "confirmed" }, { id: "E2", status: "confirmed" }, { id: "E3", status: "not_confirmed" },
  ] });

  // The writers revised: a new render, not yet refereed.
  const next = assess("h2");
  assert.match(next.pending_blocker, /h2/);
  assert.equal(next.current_reviews, 1, "the concept-figure review alone");
  assert.equal(next.items[0].reasons.length, 2, "the last review's open findings are carried to the writers meanwhile");
  assert.match(next.items[0].reasons[0], /^\[referee review of an earlier render, followup-gatekeeper-3002\] referee/);
  const [novelty, experiments] = next.actions.map((action) => action.referee_review_request);
  assert.deepEqual(novelty.previous_musts, [], "the novelty referee left nothing open");
  assert.equal(experiments.previous_review_lane, "followup-gatekeeper-3002");
  assert.deepEqual(experiments.previous_musts.map((item) => [item.id, item.issue]), [["P1", "claim A outruns its runs"], ["P2", "no interval on the gap"]]);

  answer("followup-gatekeeper-3004", next.actions[0], T0 + 60 * MIN, review());
  answer("followup-gatekeeper-3005", next.actions[1], T0 + 60 * MIN, review({ prior_checks: [{ id: "P1", status: "fixed" }, { id: "P2", status: "unfixed" }] }));
  const second = assess("h2");
  assert.deepEqual([second.pending_blocker, second.actions.length], [null, 0], "no new MUST, so nothing for a meta-reviewer to check");
  assert.equal(second.items[0].reasons.length, 1);
  assert.match(second.items[0].reasons[0], /^\[unfixed from the previous review\] referee \(experiments and statistics\) MUST \(Results\): no interval on the gap/);
  assert.equal(second.review.referees[1].previous_unfixed, 1);

  // A third render: the unfixed finding is handed on again, and a previous
  // finding the referee did not check stays open.
  const third = assess("h3");
  assert.deepEqual(third.actions[1].referee_review_request.previous_musts.map((item) => item.issue), ["no interval on the gap"]);
  answer("followup-gatekeeper-3006", third.actions[0], T0 + 120 * MIN, review());
  answer("followup-gatekeeper-3007", third.actions[1], T0 + 120 * MIN, review());
  assert.equal(assess("h3").items[0].reasons.length, 1);
});

// OWNER DECISION 2026-12-04: the novelty referee reads the paper again only
// when what it claims has changed. MEASURED ON cycle-a-20260919,
// 2026-12-04: sixteen novelty reviews, one per render, each 5 of 10
// weak_reject, six of the last seven with no MUST.
test("the novelty referee is not asked again about a render whose claim is unchanged", () => {
  const sections = (results) => [
    { heading: "Introduction", text: "The claim." }, { heading: "Related Work", text: "Prior work." },
    { heading: "Results", text: results },
  ];
  const base = { title: "T", abstract: { summary: "A." }, sections: sections("Figure 1 shows 0.31."), references: [{ key: "k1", doi: "10.1/x" }] };
  // What the claim is: the title, abstract, contribution type, the sections
  // that state and position it, and the references -- not the results text.
  assert.equal(claimDigest({ ...base, sections: sections("Figure 1a shows 0.31 over 46 pairs.") }), claimDigest(base));
  for (const changed of [
    { title: "T2" }, { abstract: { summary: "B." } }, { contribution_type: "evaluation" },
    { sections: [{ heading: "Introduction", text: "Another claim." }, ...sections("Figure 1 shows 0.31.").slice(1)] },
    { references: [{ key: "k1", doi: "10.1/y" }] },
  ]) assert.notEqual(claimDigest({ ...base, ...changed }), claimDigest(base), JSON.stringify(changed));
  assert.equal(claimDigest(null), null);

  const { assess, answer } = lab();
  const first = assess("h1", { title: "same claim" });
  assert.match(first.actions[0].referee_review_request.claim_sha256, /^[0-9a-f]{64}$/);
  answer("followup-gatekeeper-3101", first.actions[0], T0, review({ score: 5, recommendation: "weak_reject" }));
  answer("followup-gatekeeper-3102", first.actions[1], T0, review());

  // A render that changed a figure or a results sentence: the novelty review
  // of the earlier render stands, and only the experiments referee is asked.
  const next = assess("h2", { title: "same claim" });
  assert.deepEqual(next.actions.map((action) => action.type), ["paper_referee_experiments_review"]);
  assert.match(next.pending_blocker, /no independent referee review \(experiments and statistics\) of this revision/);
  const novelty = next.review.referees.find((referee) => referee.angle === NOVELTY.key);
  assert.deepEqual([novelty.lane_id, novelty.reused_for_unchanged_claim, novelty.earlier_render, novelty.score],
    ["followup-gatekeeper-3101", true, false, 5]);
  answer("followup-gatekeeper-3103", next.actions[0], T0 + 60 * MIN, review());
  const reviewed = assess("h2", { title: "same claim" });
  assert.deepEqual([reviewed.pending_blocker, reviewed.actions.length, reviewed.current_reviews], [null, 0, 3]);
  assert.match(refereeStanding(reviewed.review), /novelty and significance 5\/10 weak_reject/);
  // Its suggestions reached the writers with its own render.
  assert.ok(!reviewed.suggestions.author.some((text) => /novelty and significance/.test(text)));

  // A changed claim is read again.
  assert.equal(assess("h3", { title: "a new claim" }).actions[0].type, NOVELTY.action);

  // A novelty review that left a MUST open does not stand for the next render:
  // the fix is checked by a referee who reads it.
  const open = assess("h4", { title: "claim with a gap" });
  answer("followup-gatekeeper-3104", open.actions[0], T0 + 120 * MIN, review({ must: [must("the closest prior work is not cited", { where: "Section V" })] }));
  answer("followup-gatekeeper-3105", open.actions[1], T0 + 120 * MIN, review());
  answer("followup-gatekeeper-3106", assess("h4", { title: "claim with a gap" }).actions[0], T0 + 140 * MIN, { checks: [{ id: "N1", status: "confirmed" }] });
  const again = assess("h5", { title: "claim with a gap" });
  assert.equal(again.actions[0].type, NOVELTY.action);
  assert.deepEqual(again.actions[0].referee_review_request.previous_musts.map((item) => item.issue), ["the closest prior work is not cited"]);
});

// OWNER DECISION 2026-12-04: the same result is judged new and important, or
// not, by how the paper defines its problem, states what the result changes,
// and brings its reader to agree. MEASURED ON cycle-a-20260919,
// 2026-12-04: sixteen novelty reviews scored 5 of 10 for "practical
// significance" and sent that reason to nobody.
test("the novelty referee scores the case the paper makes for its claim, and a dimension under the bar goes to the author", () => {
  assert.deepEqual([NOVELTY.criteria.length, NOVELTY.bar, EXPERIMENTS.criteria], [8, 4, undefined]);
  const { assess, answer } = lab();
  const asked = assess("h1").actions;
  assert.equal(asked[0].referee_review_request.venue.review_criteria, null, "the venue's own criteria, when the author recorded them");
  answer("followup-gatekeeper-3201", asked[0], T0, review({
    score: 5, recommendation: "weak_reject",
    criteria: { ...CASE_AT_THE_BAR, A1: 2, A4: 3, A7: 2 },
    // A1 is named by the referee, with the change; A4 is scored and not named.
    must: [must("the introduction opens on the measured number before the reader knows whose comparison it bears on",
      { where: "Introduction, paragraph 1", criterion: "A1", fix: "open on the practice: benchmarks that report one yaw convention" })],
    // A7 would take data the cycle does not hold: recorded, and holds nothing.
    experiment_gaps: [{ gap: "how often a convention changes a comparison elsewhere", would_settle: "a second benchmark", criterion: "A7" }],
    venue_criteria: [{ criterion: "Value of Hypothesis", scale: "1-4", score: 2, why: "the value is not motivated" }],
    score_levers: [{ change: "state whose practice the result bears on", raises: "A1", kind: "framing" }],
  }));
  // The experiments referee's criteria are nobody's: that angle has none.
  answer("followup-gatekeeper-3202", asked[1], T0, review({ criteria: { A1: 1 } }));
  const pending = assess("h1");
  assert.match(pending.pending_blocker, /2 MUST finding\(s\).*await the meta-reviewer/);
  assert.deepEqual(pending.actions[0].referee_review_request.musts.map(({ id, criterion, owner }) => [id, criterion, owner]),
    [["N1", "A1", "author"], ["N-A4", "A4", "author"]]);
  answer("followup-gatekeeper-3203", pending.actions[0], T0 + 20 * MIN, { checks: [{ id: "N1", status: "confirmed" }, { id: "N-A4", status: "confirmed" }] });
  const held = assess("h1");
  assert.equal(held.items[0].blocking, true);
  assert.deepEqual(held.items[0].reasons.map((reason) => reason.replace(/ -- .*$/, "")), [
    "referee (novelty and significance) MUST (Introduction, paragraph 1) [A1]: the introduction opens on the measured number before the reader knows whose comparison it bears on",
    "referee (novelty and significance) MUST (novelty and significance) [A4]: A4 scored 3 of 5; the bar is 4",
  ]);
  const novelty = held.review.referees.find((referee) => referee.angle === NOVELTY.key);
  assert.deepEqual([novelty.criteria.A1, novelty.criteria.A7, novelty.bar], [2, 2, 4]);
  assert.deepEqual(novelty.venue_criteria, [{ criterion: "Value of Hypothesis", scale: "1-4", score: 2, why: "the value is not motivated" }]);
  assert.deepEqual(novelty.score_levers, [{ change: "state whose practice the result bears on", kind: "framing", raises: "A1" }]);
  assert.equal(novelty.concept_figure, undefined);
  assert.equal(held.review.referees.find((referee) => referee.angle === EXPERIMENTS.key).criteria, undefined);
  assert.match(refereeStanding(held.review), /novelty and significance 5\/10 weak_reject, case for the claim lowest 2\/5/);
});

test("a novelty review made before the case was scored does not stand for a later render", () => {
  const { assess, answer } = lab();
  const first = assess("h1", { title: "same claim" });
  answer("followup-gatekeeper-3301", first.actions[0], T0, review({ criteria: undefined }));
  answer("followup-gatekeeper-3302", first.actions[1], T0, review());
  assert.equal(assess("h1", { title: "same claim" }).pending_blocker, null);
  // The claim is unchanged, but nobody has judged the case made for it.
  assert.equal(assess("h2", { title: "same claim" }).actions[0].type, NOVELTY.action);
});

test("a review is bound to the render it was asked about, and the first review of a render stands", () => {
  const { assess, answer, lane, render } = lab({ concept: false });
  const asked = assess("h1").actions;
  const request = asked[0].referee_review_request;
  // Not a review of this render: another hash in the file, another .tex read,
  // no file at all, a lane that failed, a lane launched before the rewrite.
  lane("followup-gatekeeper-2990", { action: asked[0].type, request, at: T0, file: { paper_hash: "other", referee_review: review({ must: [must("x")] }) } });
  lane("followup-gatekeeper-2991", { action: asked[0].type, request, at: T0, file: { paper_hash: "h1", review_evidence: { tex_sha256: "tex-other" }, referee_review: review({ must: [must("x")] }) } });
  lane("followup-gatekeeper-2992", { action: asked[0].type, request, at: T0 });
  lane("followup-gatekeeper-2993", { action: asked[0].type, request, at: T0, review: review(), status: "failed" });
  lane("followup-gatekeeper-2994", { action: asked[0].type, request: { ...request, ...render("h0") }, at: T0, review: review({ must: [must("of another render")] }) });
  const still = assess("h1", { freshSinceMs: T0 + MIN });
  assert.equal(still.actions.length, 3, "none of them is a review of this render");
  assert.deepEqual(still.items, [], "and a referee who read the paper before it was rewritten is not carried over");

  answer("followup-gatekeeper-3001", asked[0], T0 + 10 * MIN, review({ score: 3 }));
  answer("followup-gatekeeper-3002", asked[0], T0 + 30 * MIN, review({ score: 8 }));
  const one = assess("h1", { freshSinceMs: T0 + MIN });
  assert.equal(one.review.referees[0].lane_id, "followup-gatekeeper-3001");
  assert.equal(one.review.referees[0].score, 3);
});

test("a lane whose plan is not written yet is read once it is", () => {
  const { assess, lane, root } = lab({ concept: false });
  const asked = assess("h1").actions[0];
  const dir = lane("followup-gatekeeper-3001", { action: asked.type, request: asked.referee_review_request, at: T0, review: review(), plan: false });
  assert.equal(assess("h1").current_reviews, 0);
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: asked.type, planner_metadata: { referee_review_request: asked.referee_review_request } }));
  assert.equal(assess("h1").current_reviews, 1, "the index did not record it as some other lane");
  const index = JSON.parse(fs.readFileSync(path.join(root, "state", "cyc-referee-lanes.json"), "utf8"));
  assert.equal(index.lanes["followup-gatekeeper-3001"], asked.type);
});

test("nobody rewrites a render while its reviews are still coming in", () => {
  const { root } = lab();
  pastWritingStages(root, "cyc", T0 - 600 * MIN);
  const actions = [
    { type: "paper_high_impact_followup", preferred_role: "author", target_rubric: "writing_guide_text", blocker_reasons: ["R3: abstract"] },
    { type: "figure_submission_discipline_followup", preferred_role: "illustrator", target_rubric: "writing_guide_figures", blocker_reasons: ["R18: no key"] },
    { type: "paper_referee_experiments_review", preferred_role: "gatekeeper" },
    { type: "author_requested_experiment", preferred_role: "analyst" },
  ];
  const guide = { available: true, request: { paper_hash: "h1" }, pending_blocker: null, round_anchor_ms: T0 };
  const referee = { active: true, pending_blocker: "R13/R14: no independent referee review", round_anchor_ms: T0 + 5 * MIN, current_reviews: 1 };
  const state = paperReviewState(guide, referee);
  assert.deepEqual(state, { available: true, pending_blocker: referee.pending_blocker, round_anchor_ms: T0 + 5 * MIN, in_progress: true });
  const paced = paceWritingActions({ root, cycleId: "cyc", paperPath: "/p.json", actions, guideReview: state, now: T0 + 6 * MIN });
  assert.deepEqual(paced.actions.map((action) => action.type), ["paper_referee_experiments_review", "author_requested_experiment"],
    "the guide reviewer's findings wait for the referees': one lane per writer per render");
  assert.equal(paced.review_requested, true, "and the render is held for them");
  assert.equal(paced.summary.round, "reviews_in_progress");

  // Every review in: one round for each writer, anchored at the last review.
  const complete = paperReviewState(guide, { ...referee, pending_blocker: null, current_reviews: 2 });
  assert.equal(complete.in_progress, false);
  const round = paceWritingActions({ root, cycleId: "cyc", paperPath: "/p.json", actions: actions.filter((action) => action.preferred_role !== "gatekeeper"), guideReview: complete, now: T0 + 6 * MIN });
  assert.deepEqual(round.actions.map((action) => action.preferred_role), ["author", "illustrator", "analyst"]);
  assert.equal(round.actions[0].review_round, undefined, "no review count known, none claimed");

  // The writers' round carries the number of the review it answers, through
  // the state the rounds are paced by: thirteen reviews reported, the next
  // render will be the fourteenth.
  const counted = paperReviewState(
    { ...guide, review_round: { number: 14, target: 20, scope: "revision" }, reviews_done: 13 },
    { ...referee, pending_blocker: null, current_reviews: 2 },
  );
  assert.equal(counted.reviews_done, 13);
  const numbered = paceWritingActions({ root, cycleId: "cyc", paperPath: "/p.json", actions: actions.filter((action) => action.preferred_role !== "gatekeeper"), guideReview: counted, now: T0 + 6 * MIN });
  assert.deepEqual(numbered.actions.filter((action) => action.preferred_role !== "analyst").map((action) => action.review_round),
    [{ number: 13, target: 20 }, { number: 13, target: 20 }]);

  // A render no reviewer has read yet is not "in progress": the writers who
  // have not answered the last round still do, as before.
  assert.equal(paperReviewState({ ...guide, pending_blocker: "R14: no review" }, { ...referee, current_reviews: 0 }).in_progress, false);
  // And where the referee review does not run, the guide review paces alone.
  assert.equal(paperReviewState({ ...guide, pending_blocker: "R14: no review" }, { active: false, pending_blocker: null, current_reviews: 0 }).in_progress, false);
});

// MEASURED ON cycle-a-20260919, 2026-12-03: the experiments referee
// suggested in reviews 2436 and 2440 that the mirrored interval be labelled
// nominal, the novelty referee asked for one citation in 2439 and 2442, and no
// writer was sent either. Presentation review 2441 held the paper on the first.
test("what a referee suggests without requiring it rides with the writer's round", () => {
  const { root, assess, answer } = lab();
  const asked = assess("h1").actions;
  answer("followup-gatekeeper-3001", asked[0], T0, review({
    should: ["cite the task-matched study in Related Work", { text: "give Figure 1c's count legend more room", owner: "illustrator" }],
    could: ["name the README heading in the Results pointer", " "],
  }));
  answer("followup-gatekeeper-3002", asked[1], T0 + MIN, review({ should: ["label the mirrored interval nominal"], could: [] }));
  const done = assess("h1");
  assert.equal(done.pending_blocker, null);
  assert.deepEqual(done.items.map((item) => [item.blocking, item.score]), [[false, 100], [false, 100]], "a suggestion holds nothing");
  assert.deepEqual(done.suggestions, {
    author: [
      "referee (novelty and significance) SHOULD: cite the task-matched study in Related Work",
      "referee (novelty and significance) COULD: name the README heading in the Results pointer",
      "referee (experiments and statistics) SHOULD: label the mirrored interval nominal",
    ],
    illustrator: ["referee (novelty and significance) SHOULD: give Figure 1c's count legend more room"],
  });

  // The author has a finding to answer, the illustrator has none: one round,
  // with the author's suggestions beside its findings, and no lane for the
  // illustrator's.
  pastWritingStages(root, "cyc", T0 - 600 * MIN);
  const guide = { available: true, request: { paper_hash: "h1" }, pending_blocker: null, round_anchor_ms: T0 + 2 * MIN };
  const finding = { type: "paper_high_impact_followup", preferred_role: "author", target_rubric: "writing_guide_text", blocker_reasons: ["W5: nominal"] };
  const pace = (actions) => paceWritingActions({
    root, cycleId: "cyc", paperPath: "/p.json", actions, guideReview: paperReviewState(guide, done),
    suggestions: { author: done.suggestions.author.concat(done.suggestions.author[0]), illustrator: done.suggestions.illustrator },
    now: T0 + 6 * MIN,
  });
  const round = pace([finding]).actions;
  assert.deepEqual(round.map((action) => action.preferred_role), ["author"]);
  assert.deepEqual(round[0].blocker_reasons, ["W5: nominal"]);
  assert.deepEqual(round[0].suggested_revisions, done.suggestions.author, "each once");
  assert.equal(finding.suggested_revisions, undefined, "the review's own action is not changed");
  assert.deepEqual(pace([]).actions, [], "a suggestion opens no round");
});

// OWNER DECISION 2026-12-04: the figure that explains the paper's idea and its
// novelty is reviewed by itself.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: presentation review 2441
// gave Figure 1 "yes" with F8 at 5 of 5 while panel 1a was a render of the task
// with three name labels, and the owner judged it poor.
test("the concept figure has a reviewer of its own, whose findings hold without a meta-review", () => {
  const { assess, answer } = lab({ concept: false });
  const asked = assess("h1").actions;
  answer("followup-gatekeeper-3001", asked[0], T0, review());
  answer("followup-gatekeeper-3002", asked[1], T0, review());
  const waiting = assess("h1");
  assert.deepEqual(waiting.actions.map((action) => action.type), ["paper_concept_figure_review"]);
  assert.match(waiting.pending_blocker, /no independent referee review \(the concept figure\)/);
  assert.equal(waiting.actions[0].referee_review_request.angle, "concept_figure");

  answer("followup-gatekeeper-3003", waiting.actions[0], T0 + 10 * MIN, {
    summary: "s", concept_figure: "Figure 1a",
    first_look: { system: "a pusher and a T-shaped block", idea: "cannot tell", novelty: "cannot tell" },
    criteria: { C1: 2, C2: 1, C3: 2, C4: 3, C5: 3, C6: 4, C7: 5, C8: 4 },
    must: [
      { criterion: "C1", where: "Figure 1a", issue: "the angle and the cut that recodes it are drawn nowhere", evidence: "a render with three name labels", fix: "show the heading and the cut on the object" },
      { criterion: "C2", where: "Introduction", issue: "the text never says what was assumed before", evidence: "e", fix: "f", owner: "author" },
      { where: "Figure 1a", issue: "C3 and C4: the path from the cut to the command is two plots to decode", evidence: "e", fix: "f" },
    ],
    should: ["quieten the floor gradient"],
  });
  const done = assess("h1");
  assert.deepEqual([done.pending_blocker, done.actions.length], [null, 0], "a picture is judged on the picture: no meta-review");
  assert.equal(done.review.meta_review, null);
  const [text, figures] = done.items;
  assert.deepEqual([text.blocking, text.reasons.length, figures.blocking, figures.reasons.length], [true, 1, true, 3]);
  assert.match(figures.reasons[0], /^referee \(the concept figure\) MUST \(Figure 1a\) \[C1\]: the angle and the cut.*fix: show the heading/);
  assert.match(figures.reasons[2], /MUST \(the concept figure\) \[C5\]: C5 scored 3 of 5; the bar is 4/, "a score under the bar with no finding still holds");
  assert.match(text.reasons[0], /\[C2\]: the text never says/, "the author's when the reviewer says so");
  assert.deepEqual(done.suggestions.illustrator, ["referee (the concept figure) SHOULD: quieten the floor gradient"]);
  const said = done.review.referees[2];
  assert.deepEqual([said.angle, said.concept_figure, said.criteria.C2, said.bar, said.score, said.must_open], ["concept_figure", "Figure 1a", 1, 4, null, 4]);
  assert.match(said.first_look, /cannot tell/);
  assert.equal(done.review.mean_score, 6, "the referees' ten-point scores alone");
  assert.match(refereeStanding(done.review), /the concept figure lowest criterion 1\/5$/);

  // The next render's concept reviewer checks those four first.
  const next = assess("h2");
  const again = next.actions.find((action) => action.type === CONCEPT.action);
  assert.deepEqual(again.referee_review_request.previous_musts.map((item) => [item.id, item.owner]),
    [["P1", "illustrator"], ["P2", "author"], ["P3", "illustrator"], ["P4", "illustrator"]]);
  answer("followup-gatekeeper-3004", next.actions[0], T0 + 60 * MIN, review());
  answer("followup-gatekeeper-3005", next.actions[1], T0 + 60 * MIN, review());
  answer("followup-gatekeeper-3006", again, T0 + 60 * MIN, {
    summary: "s", concept_figure: "Figure 1a", criteria: AT_THE_BAR, must: [],
    prior_checks: [{ id: "P1", status: "unfixed" }, { id: "P2", status: "fixed" }, { id: "P3", status: "fixed" }, { id: "P4", status: "fixed" }],
  });
  const second = assess("h2");
  assert.deepEqual(second.items.map((item) => item.reasons.length), [0, 1]);
  assert.match(second.items[1].reasons[0], /^\[unfixed from the previous review\] referee \(the concept figure\) MUST \(Figure 1a\): the angle/);
});

// OWNER DECISION 2026-12-04: the novelty referee's verdict reflects the
// venue's bar for significance, and a result below it is not sent back to the
// writers: it returns to the research side as a request to extend the
// experiments.
//
// MEASURED ON cycle-a-20260919, 2026-12-04: novelty referee 2477
// wrote "The empirical reach is narrow for RSS", set the paper beside accepted
// papers with 12 tasks in four benchmarks, and returned 6 of 10 weak_accept
// with A1 to A8 all at 4; its two experiment gaps held nothing, and the paper
// was three blockers from passing on wording and one figure.
test("a well-argued result below the venue's bar for significance is no writer's finding, and is reported apart from the case", () => {
  assert.equal(NOVELTY.significance, true);
  assert.equal(EXPERIMENTS.significance, undefined);
  const { assess, answer, paper } = lab();
  const asked = assess("h1").actions;
  assert.match(asked[0].description, /and whether the result meets the venue's bar for significance$/);
  assert.doesNotMatch(asked[1].description, /bar for significance/);
  const below = {
    verdict: "below",
    basis: "Accepted policy papers at this venue report several tasks across benchmarks; this result is one simulated task and two recipes.",
    shortfall: "One simulated task, one demonstration bank and two compact recipes.",
    comparators: [{ paper: "Diffusion Policy", evaluation: "12 tasks in four benchmarks" }, "3D Diffusion Policy: 72 simulated and four physical tasks"],
    extensions: [
      { experiment: "Run the paired audit on a released state-input benchmark with its own reset weights.",
        establishes: "how often the convention changes a published comparison",
        meets_bar_if: "the comparison changes on an independently defined workload",
        does_not_if: "the change is confined to the constructed panel" },
      "Cross the wrap with an encoded-distance-matched control.",
    ],
  };
  // The case is made (A1 to A8 at the bar, no MUST) and the result is small.
  answer("followup-gatekeeper-3301", asked[0], T0, review({ score: 4, recommendation: "weak_reject", venue_significance: below }));
  answer("followup-gatekeeper-3302", asked[1], T0 + MIN, review());
  const judged = assess("h1");
  assert.equal(judged.pending_blocker, null);
  assert.deepEqual(judged.actions, [], "no MUST, so no meta-review, and nothing for a writer");
  assert.deepEqual(judged.items.map((item) => [item.name, item.blocking, item.reasons.length]),
    [["referee_review_text", false, 0], ["referee_review_figures", false, 0]]);
  assert.deepEqual([judged.significance.verdict, judged.significance.lane_id, judged.significance.venue],
    ["below", "followup-gatekeeper-3301", "RSS 2027"]);
  assert.equal(judged.significance.claim_sha256, claimDigest({ ...paper, title: "t h1" }));
  assert.deepEqual(judged.significance.comparators,
    ["Diffusion Policy: 12 tasks in four benchmarks", "3D Diffusion Policy: 72 simulated and four physical tasks"]);
  assert.deepEqual(judged.significance.extensions.map((item) => [item.experiment.slice(0, 20), Boolean(item.meets_bar_if)]),
    [["Run the paired audit", true], ["Cross the wrap with ", false]]);
  const [novelty, experiments] = judged.review.referees;
  assert.equal(novelty.venue_significance.verdict, "below");
  assert.equal("venue_significance" in experiments, false, "the other referee is not asked");
  assert.match(refereeStanding(judged.review), /novelty and significance 4\/10 weak_reject, case for the claim lowest 4\/5, result below the venue's bar for significance/);

  // A redraw leaves the claim as it was, and the verdict with it.
  const redrawn = assess("h2", { title: "t h1" });
  assert.deepEqual(redrawn.actions.map((action) => action.type), [EXPERIMENTS.action]);
  assert.deepEqual([redrawn.significance.verdict, redrawn.significance.lane_id], ["below", "followup-gatekeeper-3301"]);
  // A claim that changed is judged again: until it is, nothing is said here
  // and the review that is asked for holds the paper.
  const changed = assess("h3", { title: "a wider claim" });
  assert.equal(changed.significance, null);
  assert.match(changed.pending_blocker, /novelty and significance/);
  // So is a result below the bar that now rests on new runs, though the
  // sentences that state the claim did not move: the extension is what the
  // verdict asked for.
  const runs = [{ value: "+12.0", source_artifact: "audit/released-benchmark.csv", lane_id: "followup-runner-900" }];
  const extended = assess("h4", { title: "t h1", numbers_manifest: runs });
  assert.equal(extended.significance, null);
  const reread = extended.actions.find((action) => action.type === NOVELTY.action);
  assert.ok(reread, "the novelty referee reads the extended paper");
  assert.equal(reread.referee_review_request.evidence_sha256, evidenceDigest({ numbers_manifest: runs }));
  // And so is a paper retargeted to another venue on the same claim and runs:
  // the bar is the venue's (owner decision 2026-12-04).
  const retargeted = assess("h5", { title: "t h1", venue: "IEEE Robotics and Automation Letters" });
  assert.equal(retargeted.significance, null);
  const judgedThere = retargeted.actions.find((action) => action.type === NOVELTY.action);
  assert.equal(judgedThere.referee_review_request.venue.name, "IEEE Robotics and Automation Letters");
});

test("a novelty review that does not judge the result against the venue's bar is not a review of the render", () => {
  const { assess, answer } = lab();
  const asked = assess("h1").actions;
  // As every review before the referee was asked: the case scored, a MUST
  // named, and nothing about the bar.
  answer("followup-gatekeeper-3401", asked[0], T0, review({
    venue_significance: undefined, must: [must("the closest prior work is not cited")],
  }));
  answer("followup-gatekeeper-3402", asked[1], T0 + MIN, review());
  const unjudged = assess("h1");
  assert.match(unjudged.pending_blocker, /no independent referee review \(novelty and significance\)/);
  assert.equal(unjudged.significance, null);
  assert.deepEqual(unjudged.actions.map((action) => action.type), [NOVELTY.action]);
  // What it did find is carried, as a review before the one now asked for.
  const request = unjudged.actions[0].referee_review_request;
  assert.equal(request.previous_review_lane, "followup-gatekeeper-3401");
  assert.deepEqual(request.previous_musts.map((item) => item.issue), ["the closest prior work is not cited"]);
  assert.match(unjudged.items[0].reasons[0], /^\[referee review of this render, being read again, followup-gatekeeper-3401\] /);

  // It does not stand for a later render that repeats its claim either.
  assert.deepEqual(assess("h2", { title: "t h1" }).actions.map((action) => action.type), [NOVELTY.action, EXPERIMENTS.action]);

  // The review that judges it is the render's review.
  answer("followup-gatekeeper-3403", unjudged.actions[0], T0 + 30 * MIN, review({ prior_checks: [{ id: "P1", status: "fixed" }] }));
  const judged = assess("h1");
  assert.equal(judged.pending_blocker, null);
  assert.deepEqual([judged.significance.verdict, judged.significance.lane_id], ["meets", "followup-gatekeeper-3403"]);
  assert.equal(judged.items[0].blocking, false);
});
