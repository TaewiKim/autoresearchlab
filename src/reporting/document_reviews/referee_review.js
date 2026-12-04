"use strict";

// The mock review of the paper's science: two referees with fresh contexts and
// a meta-reviewer who checks what they require against source and data.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: the paper gate scored a
// three-page, 750-word manuscript at 83 against a threshold of 80, with nine of
// its ten deterministic items at 100, while the cycle's evidence catalog held
// 291 verified runs and the venue it named allows eight pages. The one
// independent reviewer of the paper (guide_review.js) is told "You are not
// scoring the science here", and nothing in the gate read the venue's length
// limit, the evidence catalog or a number's data file. The owner's writing
// guide asks for more (section 10, R13 and R14): three reviewers -- novelty and
// significance; experiments and statistics, recomputing a sample of the
// headline numbers; presentation and figures -- and a meta-reviewer who checks
// each MUST against source and data, repeated until no confirmed MUST the
// paper can still fix remains. Only the third reviewer existed.
//
// OWNER DECISION 2026-12-03: the gate must judge the paper's quality.
//
// So each rendered revision also gets one review per angle below, on the same
// snapshot the writing-guide reviewer reads, and one meta-review of the MUST
// findings they add. A MUST the meta-reviewer confirms holds the paper and goes
// to the author or the illustrator; the next render's referee checks it first
// and adds only what is new. A MUST never orders an experiment (owner decision
// 2026-12-02: the claim is written at the strength in hand; runs are the
// director's to decide): what only new data would settle is recorded with the
// referee's score and recommendation, which the paper review reports as given.
//
// OWNER DECISION 2026-12-04: the figure that explains the paper's idea and its
// novelty is reviewed by itself. The third angle below is that review: a
// reviewer who looks at Figure 1 before reading the paper and scores the
// concept figure against section 4.3 of docs/presentation-standard.md.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: presentation review 2441
// gave Figure 1 "yes" with F8 (schematics and illustrations) at 5 of 5. Panel
// 1a was a render of the task labelled "Pusher", "T object" and "Goal centre"
// beside two small arrow plots; the angle the paper is about and the cut that
// recodes it were drawn nowhere. The owner: the figure that explains the
// paper's concept and novelty is still poor.

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { guideAvailable, observedArchiveMatches } = require("./guide_review");
const { evidenceDigest, significanceOf, venueKey } = require("./venue_significance");

const ANGLES = [
  {
    key: "novelty_significance", label: "novelty and significance",
    action: "paper_referee_novelty_review", rubric: "referee_novelty", prefix: "N",
    // OWNER DECISION 2026-12-04: the novelty referee reads the paper again
    // only when what the paper claims has changed (claimDigest below).
    reuse: "claim",
    // OWNER DECISION 2026-12-04: the same result is judged new and important,
    // or not, by how the paper defines the problem, states what the result
    // changes, and brings its reader to agree. The referee scores the case
    // the paper makes for its claim (docs/presentation-standard.md, section
    // 3.1, A1 to A8); a criterion under the bar is a required change, unless
    // the referee records that only new data would raise it.
    //
    // MEASURED ON cycle-a-20260919, 2026-12-04: sixteen novelty
    // reviews gave 5 of 10 weak_reject and, after the fourth, almost no MUST:
    // "practical significance" was the reason for the score every time and
    // was sent to nobody. The introduction opened on the measured number and
    // never named whose practice it bears on or what a reader does next.
    criteria: ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"], bar: 4,
    // OWNER DECISION 2026-12-04: this referee also says whether the result,
    // however well argued, meets the venue's bar for significance
    // (venue_significance.js). A review that does not say is not a review of
    // the render on this angle: reviews made before the referee was asked
    // scored the case for the claim and nothing else.
    significance: true,
  },
  {
    key: "experiments_statistics", label: "experiments and statistics",
    action: "paper_referee_experiments_review", rubric: "referee_experiments", prefix: "E",
  },
  {
    key: "concept_figure", label: "the concept figure",
    action: "paper_concept_figure_review", rubric: "concept_figure", prefix: "CF",
    // What a picture shows is judged on the picture: its findings hold as the
    // presentation reviewer's do, without the meta-review of source and data,
    // and they are the illustrator's unless the reviewer names the author.
    meta: false, owner: "illustrator",
    // It reviews a picture: the reproduction archive is not sent to it, and its
    // review is not bound to the archive's bytes.
    archive: false,
    criteria: ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"], bar: 4,
    picture: true,
  },
];
const META_ACTION = "paper_referee_meta_review";
const META_RUBRIC = "referee_meta";
const REFEREE_ACTIONS = new Set(ANGLES.map((angle) => angle.action).concat(META_ACTION));
const REVIEW_FILE = "referee-review.json";
const META_FILE = "referee-meta-review.json";
// Bump when a lane's indexed action type is read differently.
const INDEX_VERSION = 1;
// A referee is asked for at most eight; a few more are still read.
const MAX_MUSTS = 12;
const MAX_PREVIOUS_MUSTS = 30;
// SHOULD and COULD together, per referee.
const MAX_SUGGESTIONS = 10;

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function mtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function clip(value, length) {
  return String(value == null ? "" : value).trim().slice(0, length);
}

function indexPath(root, cycleId) {
  return path.join(root, "state", `${cycleId}-referee-lanes.json`);
}

// Which gatekeeper lanes are referee lanes. A lane's action type does not
// change once its plan is written, and a cycle has thousands of gatekeeper
// lanes with plans of 100 KB and more, so each plan is opened for this once.
function refereeLaneTypes({ root, cycleId }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  let names = [];
  try {
    names = fs.readdirSync(lanesDir).filter((name) => /gatekeeper-\d+(-recovery-\d+)?$/.test(name));
  } catch {
    return [];
  }
  const file = indexPath(root, cycleId);
  const index = readJsonIfExists(file);
  const cached = index?.version === INDEX_VERSION && index.lanes && typeof index.lanes === "object" ? index.lanes : {};
  const next = {};
  let changed = false;
  for (const name of names) {
    if (typeof cached[name] === "string") {
      next[name] = cached[name];
      continue;
    }
    // The dispatcher writes the plan seconds after the lane directory: until
    // then what the lane was opened for is not known, and nothing is recorded.
    const plan = readJsonIfExists(path.join(lanesDir, name, "role-plan.json"));
    if (!plan) continue;
    const type = [plan.action_type, plan.requested_action_type].find((value) => REFEREE_ACTIONS.has(value)) || "";
    next[name] = type;
    changed = true;
  }
  if (changed || Object.keys(next).length !== Object.keys(cached).length) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ cycle_id: cycleId, version: INDEX_VERSION, lanes: next }));
    } catch {
      // The index is an optimisation; the lanes are the record.
    }
  }
  return Object.entries(next).filter(([, type]) => type).map(([name, type]) => ({ name, type, dir: path.join(lanesDir, name) }));
}

// Every completed referee and meta-review lane whose file is bound to the
// render its request named, oldest first by when it finished.
//
// The gatekeeper's response schema has no slot for a review (the writing-guide
// reviewer met the same wall on 2026-12-02), so each lane writes a file in its
// own directory. It is bound twice: the file repeats the request's render hash,
// and the .tex digest the reviewer measured is the one the request named.
function refereeLanes({ root, cycleId, launchedAfterMs = null }) {
  const out = [];
  for (const { name, type, dir } of refereeLaneTypes({ root, cycleId })) {
    if (readJsonIfExists(path.join(dir, "final-status.json"))?.status !== "completed") continue;
    const launched = mtimeMs(path.join(dir, "lane-contract.json")) || 0;
    // A referee launched before the paper was rewritten read another paper
    // (writing_rounds.js).
    if (launchedAfterMs != null && launched < launchedAfterMs) continue;
    const plan = readJsonIfExists(path.join(dir, "role-plan.json"));
    const request = plan?.planner_metadata?.referee_review_request
      || plan?.planner_metadata?.review_action?.referee_review_request
      || null;
    if (!request?.paper_hash) continue;
    const meta = type === META_ACTION;
    const file = readJsonIfExists(path.join(dir, meta ? META_FILE : REVIEW_FILE));
    const review = meta ? file?.meta_review : file?.referee_review;
    if (!review || typeof review !== "object" || file.paper_hash !== request.paper_hash) continue;
    const observed = file.review_evidence?.tex_sha256;
    if (observed && request.tex_sha256 && observed !== request.tex_sha256) continue;
    if (!observedArchiveMatches(request, file.review_evidence)) continue;
    out.push({
      lane_id: name,
      action_type: type,
      render: request.paper_hash,
      request,
      review,
      launched_ms: launched,
      finished_ms: mtimeMs(path.join(dir, "result.json")) || mtimeMs(path.join(dir, "final-status.json")) || launched,
    });
  }
  return out.sort((a, b) => a.finished_ms - b.finished_ms);
}

// The first review of a render stands. MEASURED 2026-12-03 on the writing-guide
// review: one render reviewed twice within ten minutes gave 63 findings, then
// 40, and the paper's blockers changed without the paper changing.
function reviewOf(lanes, action, render) {
  return lanes.find((lane) => lane.action_type === action && lane.render === render) || null;
}

// The first review of a render that judged everything its angle is asked to.
// For the novelty referee that includes the venue's bar for significance: a
// review without that verdict stays in the record, its open findings are
// carried to the next referee, and the render is read again.
function judgedReviewOf(lanes, angle, render) {
  return lanes.find((lane) => lane.action_type === angle.action && lane.render === render
    && (!angle.significance || significanceOf(lane.review))) || null;
}

// The review of the render most recently sent to this reviewer, other than the
// current one.
function earlierReviewOf(lanes, action, render) {
  const others = lanes.filter((lane) => lane.action_type === action && lane.render !== render);
  if (!others.length) return null;
  const newest = others.reduce((a, b) => (b.launched_ms > a.launched_ms ? b : a));
  return reviewOf(lanes, action, newest.render);
}

// What the paper claims and where it stands against prior work: its title,
// abstract, contribution type, the sections that state and position the
// contribution, and its references. The novelty referee judges these.
//
// OWNER DECISION 2026-12-04: the novelty referee is not run again on a render
// whose claim is unchanged. MEASURED ON cycle-a-20260919,
// 2026-12-04: sixteen novelty reviews, one per render, each 5 of 10
// weak_reject; six of the last seven named no MUST, on renders that changed a
// figure or a results sentence.
const CLAIM_HEADING = /\b(introduction|related|prior work|background|contribution|conclusion)/i;

function claimDigest(paper) {
  if (!paper || typeof paper !== "object") return null;
  const sections = asArray(asArray(paper.authored_sections).length ? paper.authored_sections : paper.sections)
    .filter((section) => CLAIM_HEADING.test(String(section?.heading || "")))
    .map((section) => [String(section.heading || ""), String(section.text ?? section.body ?? "")]);
  const references = asArray(paper.references).map((item) => [item?.key, item?.title, item?.doi, item?.citation]
    .map((value) => String(value ?? "")));
  return createHash("sha256").update(JSON.stringify({
    title: String(paper.title || ""),
    abstract: paper.abstract ?? null,
    contribution_type: paper.contribution_type ?? null,
    sections,
    references,
  })).digest("hex");
}

// The claim a referee read: recorded in its request, or taken from the paper
// snapshot its request named (requests made before the digest was recorded).
const snapshotClaims = new Map();
function claimOf(lane) {
  if (lane.request?.claim_sha256) return lane.request.claim_sha256;
  const file = lane.request?.paper_json_path;
  if (!file) return null;
  if (!snapshotClaims.has(file)) snapshotClaims.set(file, claimDigest(readJsonIfExists(file)));
  return snapshotClaims.get(file);
}

// The runs a referee's paper rested on: recorded in its request, or taken
// from the paper snapshot its request named (requests made before it was
// recorded).
const snapshotEvidence = new Map();
function evidenceOf(lane) {
  if (lane.request && "evidence_sha256" in lane.request) return lane.request.evidence_sha256 || null;
  const file = lane.request?.paper_json_path;
  if (!file) return null;
  if (!snapshotEvidence.has(file)) snapshotEvidence.set(file, evidenceDigest(readJsonIfExists(file)));
  return snapshotEvidence.get(file);
}

// The review of an earlier render that read the same claim and left nothing
// open: it stands for this render. One that left a MUST open does not, so the
// writers' fix is checked by a referee who reads the new render.
function sameClaimReview(lanes, angle, claim, evidence = null, venue = null) {
  if (angle.reuse !== "claim" || !claim) return null;
  const same = lanes.filter((lane) => lane.action_type === angle.action && claimOf(lane) === claim);
  if (!same.length) return null;
  const newest = same.reduce((a, b) => (b.launched_ms > a.launched_ms ? b : a));
  const lane = judgedReviewOf(lanes, angle, newest.render);
  if (!lane || claimOf(lane) !== claim) return null;
  // A review made before the referee scored the case for the claim did not
  // judge it, and does not stand for a render that has to be judged on it.
  if (Object.values(criteriaOf(lane, angle) || {}).some((score) => score == null)) return null;
  // A result judged below the venue's bar is judged again when the paper rests
  // on other evidence, whether or not the sentences that state the claim moved.
  if (angle.significance && significanceOf(lane.review)?.verdict === "below" && evidenceOf(lane) !== evidence) {
    return null;
  }
  // The bar is the venue's: a verdict on one venue says nothing of another,
  // and a paper retargeted is judged against the venue it now names.
  if (angle.significance && venueKey(lane.request?.venue?.name) !== venueKey(venue)) return null;
  return outstandingMusts(lane, angle, reviewOf(lanes, META_ACTION, lane.render)).length ? null : lane;
}

function ownerOf(item, fallback = "author") {
  const owner = String(item?.owner || "").toLowerCase();
  return owner === "illustrator" || owner === "author" ? owner : fallback;
}

// The scores an angle with criteria gave, by criterion; null where none was given.
function criteriaOf(lane, angle) {
  if (!angle.criteria) return null;
  const given = lane.review.criteria && typeof lane.review.criteria === "object" ? lane.review.criteria : {};
  return Object.fromEntries(angle.criteria.map((name) => [name, finiteOrNull(given[name])]));
}

// One referee's new MUST findings, each with the id the meta-reviewer answers by.
function mustsOf(lane, angle) {
  const named = asArray(lane.review.must).slice(0, MAX_MUSTS).map((item, index) => {
    const must = typeof item === "object" && item ? item : { issue: item };
    return {
      id: `${angle.prefix}${index + 1}`,
      angle: angle.key,
      owner: ownerOf(must, angle.owner),
      where: clip(must.where, 200),
      issue: clip(must.issue || must.weakness || must.text, 400),
      evidence: clip(must.evidence, 300),
      fix: clip(must.fix, 300),
      ...(angle.criteria && { criterion: clip(must.criterion, 8) }),
    };
  }).filter((must) => must.issue);
  // A criterion under the bar holds the figure whether or not the reviewer
  // wrote a finding for it (guide_review.js does the same with a presentation
  // score): a 2 with nothing said is not a pass.
  const scores = criteriaOf(lane, angle) || {};
  // What only new data would raise is recorded with the gap and holds nothing
  // (a MUST never orders an experiment).
  const needsData = new Set(asArray(lane.review.experiment_gaps).flatMap((gap) => asArray(gap?.criterion ?? gap?.criteria))
    .map((name) => String(name).trim()));
  const unnamed = Object.entries(scores)
    .filter(([name, score]) => score != null && score < angle.bar && !needsData.has(name)
      && !named.some((must) => must.criterion === name || new RegExp(`\\b${name}\\b`).test(`${must.where} ${must.issue}`)))
    .map(([name, score]) => ({
      id: `${angle.prefix}-${name}`, angle: angle.key, owner: angle.owner || "author", where: angle.label,
      issue: `${name} scored ${score} of 5; the bar is ${angle.bar}`, evidence: "", fix: "", criterion: name,
    }));
  return named.concat(unnamed);
}

// What one referee suggested without requiring it: SHOULD and COULD, each
// with who would make it. A referee writes them as sentences, or as {text,
// owner}; a sentence is the author's.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: the referees' SHOULD and
// COULD were counted in the paper review and sent to nobody. The novelty
// referee asked for the same citation in reviews 2439 and 2442, and the
// experiments referee asked in 2436 and again in 2440 for the mirrored
// interval to be labelled nominal; presentation review 2441 then held the
// paper on exactly that (W5, blocking), two writer rounds later.
function suggestionsOf(lane, angle) {
  const out = [];
  for (const [kind, list] of [["SHOULD", lane.review.should], ["COULD", lane.review.could]]) {
    for (const item of asArray(list)) {
      const said = typeof item === "object" && item ? item : { text: item };
      const text = clip(said.text || said.suggestion || said.issue || said.fix, 500);
      if (text) out.push({ owner: ownerOf(said, angle.owner), text: `referee (${angle.label}) ${kind}: ${text}` });
    }
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

const statusOf = (check) => String(check?.status || "").toLowerCase().replace(/[\s-]+/g, "_");

function metaChecks(meta) {
  return new Map(asArray(meta?.review?.checks).filter((check) => check?.id).map((check) => [String(check.id), check]));
}

// The MUST findings one referee's review leaves open: the new ones the
// meta-reviewer did not reject, and every previous one the referee did not find
// fixed. A finding nobody checked stays open -- each was handed over to be
// checked. `meta` is the meta-review of the same render, or null before it ran.
function outstandingMusts(lane, angle, meta) {
  const checks = metaChecks(meta);
  const fresh = mustsOf(lane, angle)
    .filter((must) => statusOf(checks.get(must.id)) !== "not_confirmed")
    .map((must) => {
      const check = checks.get(must.id);
      return statusOf(check) === "partly" ? { ...must, partly: clip(check.note, 300) } : must;
    });
  return fresh.concat(carriedMusts(lane));
}

function carriedMusts(lane) {
  const prior = new Map(asArray(lane.review.prior_checks).filter((check) => check?.id).map((check) => [String(check.id), check]));
  return asArray(lane.request?.previous_musts)
    .filter((previous) => statusOf(prior.get(String(previous.id))) !== "fixed")
    .map((previous) => ({ ...previous, owner: ownerOf(previous), carried: true }));
}

function mustText(must, angle, prefix = "") {
  return `${prefix}${must.carried ? "[unfixed from the previous review] " : ""}referee (${angle.label}) MUST`
    + `${must.where ? ` (${must.where})` : ""}${must.criterion ? ` [${must.criterion}]` : ""}: ${must.issue}`
    + `${must.evidence ? ` -- evidence: ${must.evidence}` : ""}`
    + `${must.fix ? ` -- fix: ${must.fix}` : ""}`
    + `${must.partly ? ` -- the meta-reviewer confirmed this in part: ${must.partly}` : ""}`;
}

function evidencePaths(root, cycleId) {
  const existing = (name) => {
    const filePath = path.join(root, "state", `${cycleId}-${name}`);
    return fs.existsSync(filePath) ? filePath : null;
  };
  return { evidence_catalog_path: existing("evidence-catalog.md"), evidence_catalog_json_path: existing("evidence-catalog.json") };
}

// What every referee lane is handed: the snapshot of the render the
// writing-guide reviewer reads, the venue the paper is measured against, and
// the cycle's whole verified record.
function baseRequest({ root, cycleId, paper, guideRequest }) {
  const format = paper?.target_venue?.format || {};
  return {
    bundle_version: guideRequest.bundle_version,
    paper_hash: guideRequest.paper_hash,
    tex_sha256: guideRequest.tex_sha256,
    pdf_sha256: guideRequest.pdf_sha256,
    paper_json_path: guideRequest.paper_json_path,
    paper_tex_path: guideRequest.paper_tex_path,
    paper_pdf_path: guideRequest.paper_pdf_path,
    figure_images: guideRequest.figure_images,
    ...(guideRequest.reproduction_archive && { reproduction_archive: guideRequest.reproduction_archive }),
    claim_sha256: claimDigest(paper),
    evidence_sha256: evidenceDigest(paper),
    venue: {
      name: paper?.target_venue?.name || null,
      guidelines_url: paper?.target_venue?.guidelines_url || null,
      // What the venue asks its own reviewers to score, as the author read it.
      review_criteria: paper?.target_venue?.review_criteria || null,
      length_limit: format.length_limit || null,
      section_structure: format.section_structure || null,
    },
    ...evidencePaths(root, cycleId),
  };
}

function scoreOf(reasons) {
  return reasons.length ? Math.max(0, 100 - reasons.length * 10) : 100;
}

function finiteOrNull(value) {
  const number = Number(value);
  return value != null && value !== "" && Number.isFinite(number) ? number : null;
}

// What one referee said, for the paper review: the score and recommendation are
// reported as given, whatever the gate then holds on.
function refereeSummary(angle, lane, { earlier, open, reused = false }) {
  const review = lane.review;
  const lines = (value, count, length) => asArray(value).slice(0, count)
    .map((item) => clip(typeof item === "object" && item ? item.gap || item.issue || item.text || JSON.stringify(item) : item, length));
  return {
    angle: angle.key,
    lane_id: lane.lane_id,
    render: lane.render,
    earlier_render: earlier,
    // A review of an earlier render whose claim this render repeats.
    ...(reused && { reused_for_unchanged_claim: true }),
    score: finiteOrNull(review.score),
    confidence: finiteOrNull(review.confidence),
    recommendation: clip(review.recommendation, 40) || null,
    summary: clip(review.summary, 600),
    strengths: lines(review.strengths, 4, 240),
    weaknesses: lines(review.weaknesses, 6, 240),
    must_named: asArray(review.must).length,
    must_open: open.length,
    previous_checked: asArray(lane.request?.previous_musts).length,
    previous_unfixed: open.filter((must) => must.carried).length,
    should_count: asArray(review.should).length,
    could_count: asArray(review.could).length,
    // What only new data would settle: recorded, not demanded.
    experiment_gaps: lines(review.experiment_gaps, 6, 300),
    recomputed: asArray(review.recomputed).length,
    recomputed_disagreeing: asArray(review.recomputed).filter((item) => item && item.agrees === false).length,
    // The concept-figure review: what the reviewer took the picture to be, what
    // it said before reading the paper, and each criterion's score.
    ...(angle.picture && {
      concept_figure: clip(review.concept_figure, 80) || null,
      first_look: clip(typeof review.first_look === "object" && review.first_look ? JSON.stringify(review.first_look) : review.first_look, 900),
    }),
    ...(angle.criteria && { criteria: criteriaOf(lane, angle), bar: angle.bar }),
    // The novelty referee: the venue's own review criteria as it scored them,
    // and what would raise its score, by whether writing, evidence in hand or
    // only new data would do it.
    ...(angle.significance && { venue_significance: significanceOf(review) }),
    ...(angle.reuse === "claim" && {
      venue_criteria: asArray(review.venue_criteria).slice(0, 6).map((item) => ({
        criterion: clip(item?.criterion, 80), scale: clip(item?.scale, 40), score: finiteOrNull(item?.score), why: clip(item?.why, 300),
      })).filter((item) => item.criterion),
      score_levers: asArray(review.score_levers).slice(0, 8).map((item) => ({
        change: clip(item?.change, 300), kind: clip(item?.kind, 24), raises: clip(item?.raises, 60),
      })).filter((item) => item.change),
    }),
  };
}

function refereeAction({ angle, request, reason }) {
  return {
    type: angle.action,
    priority: "critical",
    preferred_role: "gatekeeper",
    target_document: "paper",
    target_rubric: angle.rubric,
    required_for_gate: true,
    blocker_reasons: [reason],
    description:
      // The render hash makes each revision's request its own task: the
      // dispatcher's duplicate check reads role, source and text.
      `referee render ${request.paper_hash} of the paper (${request.paper_tex_path}) for ${angle.label}`
      + ` as a reviewer of ${request.venue.name || "its venue"} would: summary, strengths, ranked weaknesses,`
      + " MUST/SHOULD/COULD, score, confidence and recommendation"
      + (angle.significance ? ", and whether the result meets the venue's bar for significance" : ""),
    referee_review_request: request,
  };
}

function metaAction({ request, reason }) {
  return {
    type: META_ACTION,
    priority: "critical",
    preferred_role: "gatekeeper",
    target_document: "paper",
    target_rubric: META_RUBRIC,
    required_for_gate: true,
    blocker_reasons: [reason],
    description:
      `meta-review the referees' ${request.musts.length} MUST finding(s) on render ${request.paper_hash} of the paper`
      + ` (${request.paper_tex_path}): check each against the paper, its sources and its data files, and mark it`
      + " confirmed, partly or not confirmed",
    referee_review_request: request,
  };
}

const INACTIVE = Object.freeze({
  active: false, items: [], actions: [], review: null, pending_blocker: null, round_anchor_ms: null, current_reviews: 0,
  significance: null,
});

// Rubric items for the paper gate, and the actions that ask for the reviews
// this revision still lacks. `referee_review_figures` is the illustrator's
// (requests.js FIGURE_RUBRIC_ITEMS); the rest is the author's.
//
// `guideRequest` is the writing-guide review's request for the current render
// (guide_review.js): the referees read the same snapshot. Like that review,
// this one runs where the owner's guide is in the working tree, and only on a
// render published as a snapshot.
function refereeReviewAssessment({ root, cycleId, paper, guideRequest, freshSinceMs = null, findingsSinceMs = freshSinceMs }) {
  if (!paper || !guideAvailable(root) || guideRequest?.bundle_version !== 1 || !guideRequest.paper_hash) return INACTIVE;
  const render = guideRequest.paper_hash;
  const history = refereeLanes({ root, cycleId, launchedAfterMs: findingsSinceMs });
  const lanes = freshSinceMs == null ? history : history.filter((lane) => lane.launched_ms >= freshSinceMs);
  const base = baseRequest({ root, cycleId, paper, guideRequest });
  const meta = reviewOf(lanes, META_ACTION, render);
  const claim = claimDigest(paper);
  const evidence = evidenceDigest(paper);
  const states = ANGLES.map((angle) => {
    const own = judgedReviewOf(lanes, angle, render);
    // A redraw of the figure set leaves the claim as it was: the review that
    // stands may come from any render of this draft (`history`).
    const reusedLane = own ? null : sameClaimReview(history, angle, claim, evidence, base.venue.name);
    const current = own || reusedLane;
    // A review of this render that left part of its angle unjudged is, for
    // what it did find, the review before the one now asked for.
    const earlier = current ? null : reviewOf(lanes, angle.action, render) || earlierReviewOf(lanes, angle.action, render);
    return { angle, current, earlier, reused: Boolean(reusedLane) };
  });
  const missing = states.filter((state) => !state.current);
  // What the meta-reviewer checks: the MUST findings of the referees of the
  // science. An angle with meta: false is not sent there.
  // A reused review's findings were checked on its own render.
  const refereed = states.filter((state) => state.angle.meta !== false && !state.reused);
  const fresh = missing.length ? [] : refereed.flatMap((state) => mustsOf(state.current, state.angle));
  const metaPending = fresh.length > 0 && !meta;
  const anchor = lanes.length ? Math.max(...lanes.map((lane) => lane.finished_ms)) : null;

  // What each angle leaves open, and from which review. While this render waits
  // for a referee, the review of the earlier render is carried to the writers,
  // marked as such (MEASURED 2026-12-02 on the writing-guide review: a revision
  // made while the previous render's findings were unread lost all of them).
  // A new MUST on this render holds nothing until both referees are in and the
  // meta-reviewer has checked it; until then only what earlier rounds left open
  // and this render's referee found unfixed counts.
  const unchecked = missing.length > 0 || metaPending;
  const reasons = { author: [], illustrator: [] };
  // Not reasons: they hold nothing and open no round (writing_rounds.js).
  const suggestions = { author: [], illustrator: [] };
  const referees = [];
  let openCount = 0;
  for (const { angle, current, earlier, reused } of states) {
    const lane = current || earlier;
    if (!lane) continue;
    // A reused review left nothing open (sameClaimReview), and its suggestions
    // reached the writers with its own render.
    const open = reused ? []
      : current
        ? (unchecked ? carriedMusts(current) : outstandingMusts(current, angle, meta))
        : outstandingMusts(earlier, angle, reviewOf(lanes, META_ACTION, earlier.render));
    const prefix = current ? ""
      : `[referee review of ${earlier.render === render ? "this render, being read again" : "an earlier render"}, ${earlier.lane_id}] `;
    for (const must of open) reasons[must.owner].push(mustText(must, angle, prefix));
    if (!reused) for (const said of suggestionsOf(lane, angle)) suggestions[said.owner].push(prefix + said.text);
    openCount += open.length;
    referees.push(refereeSummary(angle, lane, { earlier: !current, open, reused }));
  }

  const actions = [];
  let pendingBlocker = null;
  if (missing.length) {
    pendingBlocker = `R13/R14: no independent referee review (${missing.map((state) => state.angle.label).join("; ")})`
      + ` of this revision yet (rendered hash ${render}); no review is not a pass`;
    for (const { angle, earlier } of missing) {
      const request = { request_id: "referee_review", angle: angle.key, ...base };
      if (angle.archive === false) delete request.reproduction_archive;
      // OWNER DECISION 2026-12-03 (writing-guide review, applied here from the
      // start): the reviewer checks the previous review's open findings one by
      // one, and only new findings are added.
      const previous = earlier || earlierReviewOf(history, angle.action, render);
      if (previous) {
        const priorMeta = reviewOf(history, META_ACTION, previous.render);
        // Findings from a superseded round still need independent confirmation.
        // Only carry previously open findings when that round never got to meta-review.
        const prior = angle.meta === false || earlier || priorMeta
          ? outstandingMusts(previous, angle, priorMeta) : carriedMusts(previous);
        request.previous_review_lane = previous.lane_id;
        request.previous_musts = prior
          .slice(0, MAX_PREVIOUS_MUSTS)
          .map((must, index) => ({
            id: `P${index + 1}`, angle: angle.key, owner: must.owner, where: must.where, issue: must.issue,
            evidence: must.evidence, fix: must.fix,
          }));
      }
      actions.push(refereeAction({ angle, request, reason: pendingBlocker }));
    }
  } else if (metaPending) {
    pendingBlocker = `R13/R14: the referees' ${fresh.length} MUST finding(s) on this revision (rendered hash ${render})`
      + " await the meta-reviewer's check against source and data";
    const lanesDir = path.join(root, "lanes", cycleId);
    actions.push(metaAction({
      reason: pendingBlocker,
      request: {
        request_id: "referee_meta_review",
        ...base,
        musts: fresh,
        review_lanes: refereed.map((state) => state.current.lane_id),
        review_files: refereed.map((state) => path.join(lanesDir, state.current.lane_id, REVIEW_FILE)),
      },
    }));
  }

  // Whether the result meets the venue's bar, from the review that stands for
  // this render's claim. While that review is still asked for, nothing is said
  // here and the pending review holds the paper.
  const judging = states.find((state) => state.angle.significance && state.current);
  const verdict = judging ? significanceOf(judging.current.review) : null;
  const significance = verdict && {
    ...verdict, lane_id: judging.current.lane_id, venue: base.venue.name || null, claim_sha256: claim, evidence_sha256: evidence,
  };

  const checks = metaChecks(meta);
  const counted = (status) => fresh.filter((must) => statusOf(checks.get(must.id)) === status).length;
  const scores = referees.map((referee) => referee.score).filter((score) => score != null);
  return {
    active: true,
    round_anchor_ms: anchor,
    // How many of this render's referee reviews are in: a render with some of
    // its reviews is being reviewed, and nobody rewrites it meanwhile
    // (writing_rounds.js).
    current_reviews: states.length - missing.length + (meta ? 1 : 0),
    pending_blocker: pendingBlocker,
    actions,
    suggestions,
    // Not an item and nobody's finding: a result below the venue's bar holds
    // the paper as a dependency on the research side (document_reviews.js).
    significance: significance || null,
    items: referees.length ? [
      {
        name: "referee_review_text", score: scoreOf(reasons.author), reasons: reasons.author,
        blocking: reasons.author.length > 0, applicable: true,
      },
      {
        name: "referee_review_figures", score: scoreOf(reasons.illustrator), reasons: reasons.illustrator,
        blocking: reasons.illustrator.length > 0, applicable: true,
      },
    ] : [],
    review: {
      render,
      pending: Boolean(pendingBlocker),
      must_open: openCount,
      mean_score: scores.length ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)) : null,
      referees,
      meta_review: meta ? {
        lane_id: meta.lane_id, checked: fresh.length, confirmed: counted("confirmed"), partly: counted("partly"),
        not_confirmed: counted("not_confirmed"),
        unchecked: fresh.filter((must) => !checks.has(must.id)).length,
      } : null,
    },
  };
}

// One line of where the paper stands with its referees, for the gate's reason:
// a pass says the paper holds no confirmed MUST it can still fix, not that a
// referee would accept it.
function refereeStanding(review) {
  const parts = asArray(review?.referees).filter((referee) => !referee.earlier_render).map((referee) => {
    const label = ANGLES.find((angle) => angle.key === referee.angle)?.label || referee.angle;
    const gaps = referee.experiment_gaps.length;
    const scores = Object.values(referee.criteria || {}).filter((score) => score != null);
    if (referee.criteria && referee.score == null) {
      return `${label} ${scores.length ? `lowest criterion ${Math.min(...scores)}/5` : "unscored"}`;
    }
    return `${label} ${referee.score == null ? "unscored" : `${referee.score}/10`}`
      + `${referee.recommendation ? ` ${referee.recommendation}` : ""}`
      + `${scores.length ? `, case for the claim lowest ${Math.min(...scores)}/5` : ""}`
      + `${referee.venue_significance?.verdict === "below" ? ", result below the venue's bar for significance" : ""}`
      + `${gaps ? `, ${gaps} gap(s) only new data would settle` : ""}`;
  });
  return parts.length ? `referees: ${parts.join("; ")}` : "";
}

// The independent reviews of one render, as the writing rounds pace by them
// (writing_rounds.js paceWritingActions): pending while any is missing, in
// progress once the first is in, and anchored at the newest to finish.
function paperReviewState(guideReview, refereeReview) {
  const pending = guideReview?.pending_blocker || refereeReview?.pending_blocker || null;
  const guideCurrent = Boolean(guideReview?.available && guideReview.request && !guideReview.pending_blocker);
  const anchor = Math.max(Number(guideReview?.round_anchor_ms) || 0, Number(refereeReview?.round_anchor_ms) || 0);
  return {
    available: Boolean(guideReview?.available),
    pending_blocker: pending,
    round_anchor_ms: anchor || null,
    // Which review of the paper the render is at (guide_review.js reviewRound),
    // and how many have reported: a writers' round is numbered by the review it
    // answers (writing_rounds.js withReviewRound). MEASURED ON
    // cycle-a-20260919, 2026-12-04 03:44: this state carried the
    // first and not the second, and the round answering review 13 went out
    // numbered 14 after the fix that reads the second was deployed.
    ...(guideReview?.review_round && { review_round: guideReview.review_round }),
    ...(guideReview?.reviews_done != null && { reviews_done: guideReview.reviews_done }),
    in_progress: Boolean(pending) && Boolean(refereeReview?.active)
      && (guideCurrent || Number(refereeReview.current_reviews) > 0),
  };
}

module.exports = {
  ANGLES, META_ACTION, META_FILE, REFEREE_ACTIONS, REVIEW_FILE,
  claimDigest, paperReviewState, refereeLanes, refereeReviewAssessment, refereeStanding,
};
