"use strict";

// Who writes next: the stages of the paper and the rounds of its review.
//
// MEASURED ON cycle-a-20260919, 2026-12-01 to 12-03: 321 author lanes
// ran (76, 190 and 65 a day), and every one was a repair of one to twenty-four
// review findings, two to six minutes long, under a 180,000-character prompt.
// No lane was ever asked to write the paper. The manuscript began as a 462-word
// template fill and was patched to 700 words and three pages while the cycle's
// evidence catalog held 291 verified runs. The same findings went to lane after
// lane -- the abstract's opening to thirteen lanes in a row (292 to 306) -- as
// each refresh re-issued the review's actions while the render waited for its
// next review; only the newest result was read, so the rest was discarded.
//
// OWNER DECISION 2026-12-03: add a whole-paper writing stage.
//
// 1. Full draft. One author lane writes the complete manuscript from the whole
//    evidence catalog, with the time to do it, and reads its own render.
// 2. Full figure set. One illustrator lane draws every figure that draft plans.
// 3. Review rounds. One review per render by each independent reviewer (the
//    writing guide, guide_review.js; the two referees and their meta-reviewer,
//    referee_review.js); together their findings go to one author lane and one
//    illustrator lane; the next review is asked for when both have answered.
//    Nothing is re-issued while a round is open, and nobody rewrites a render
//    whose reviews are still coming in.
//
// A stage or a round that keeps failing is given up after its attempts, so the
// loop always moves: the gate then holds on what the review says, as before.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FULL_DRAFT_ACTION = "paper_full_draft";
const FULL_FIGURE_SET_ACTION = "paper_figure_full_set";
const { REFEREE_ACTIONS } = require("./referee_review");
// Every independent review of the rendered paper.
const REVIEW_ACTIONS = new Set(["writing_guide_review", ...REFEREE_ACTIONS]);
// The rubric of the lane that answers a whole review round
// (runtime/codex_prompt.rs gives it the round as its task).
const REVIEW_ROUND_RUBRIC = "review_round";
// The gatekeeper's check of one drawn figure against its source tables
// (figure_evidence.js). Its verdict holds for that image only.
const FIGURE_CHECK_ACTION = "figure_claim_verification";
// Bump to have every cycle write its paper again under a changed stage contract.
// 2 (2026-12-03): the figure plan is a storyboard of composite figures, one
// question and several panels each, drawn at the full text width
// (runtime/codex_prompt.rs; writing guide section 8).
const FULL_DRAFT_VERSION = 2;
// Bump to have every cycle draw its figure set again, from the manuscript it
// has, under a changed figure contract.
// 2 (2026-12-03, owner decision): the figures are held to the presentation
// standard (docs/presentation-standard.md): designed from a brief, drawn with
// the paper's own style sheet on the top model, critiqued on the render.
// MEASURED ON cycle-a-20260919, 2026-12-03: the set of
// followup-illustrator-218 was drawn in fourteen minutes in the plotting
// library's typeface; a repair round is asked to fix findings one by one, and
// the whole set is what has to be designed again.
// 3 (2026-12-03): a plot panel shows more than a sentence carries (figure kit
// version 4 counts the values each panel shows). MEASURED: five of the ten
// panels of followup-illustrator-219 showed four to nine values each, and a
// set an earlier kit built carries no count.
const FULL_FIGURE_SET_VERSION = 3;
const STAGE_ATTEMPTS = 3;
// A lane with no final status that has written nothing for this long is not
// running. The longest writing lane (the full figure set) is 120 minutes and
// logs throughout.
const OPEN_LANE_QUIET_MS = 2 * 60 * 60 * 1000;
// After a day of silence a lane without a final status will not write one.
const DEAD_LANE_QUIET_MS = 24 * 60 * 60 * 1000;
// Bump when a lane's indexed facts are read differently, so the index is rebuilt.
const INDEX_VERSION = 2;
const UNPUBLISHED = new Set(["draft", "partial", "incomplete", "blocked", "declined_pending_experiment"]);
const MAX_KNOWN_FINDINGS = 40;
const MAX_SUGGESTIONS = 20;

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

function cachePath(root, cycleId) {
  return path.join(root, "state", `${cycleId}-writer-lanes.json`);
}

function laneOfRole(name, role) {
  return name === role || name.startsWith(`${role}-`) || name.startsWith(`followup-${role}-`);
}

// One writer lane's facts. A finished lane's facts do not change, so they are
// read once (a role plan is 260 KB and there are hundreds of lanes).
function readLane(dir, name, now) {
  const launched = mtimeMs(path.join(dir, "lane-contract.json")) ?? mtimeMs(path.join(dir, "role-plan.json"));
  if (launched == null) return null;
  const status = readJsonIfExists(path.join(dir, "final-status.json"));
  let state;
  let quietMs = 0;
  if (status) {
    state = status.status === "completed" ? "completed" : "failed";
  } else {
    const last = Math.max(launched, mtimeMs(path.join(dir, "stdout.log")) || 0, mtimeMs(path.join(dir, "run-state.json")) || 0);
    quietMs = now - last;
    state = quietMs <= OPEN_LANE_QUIET_MS ? "open" : "failed";
  }
  // The dispatcher writes the lane contract first and the role plan seconds
  // later (07:09:33 and 07:09:41 for followup-author-325): until then the lane
  // is open and what it was opened for is not known.
  const planned = readJsonIfExists(path.join(dir, "role-plan.json"));
  const plan = planned || {};
  // The dispatcher stores the review's own action one level down, under the
  // queued action it was ranked as (labdirector/plan/task_graph.rs).
  const queued = plan.planner_metadata?.review_action;
  const stage = queued?.review_action?.writing_stage || queued?.writing_stage || null;
  const authored = state === "completed" ? readJsonIfExists(path.join(dir, "result.json"))?.extracted_json : null;
  const published = Boolean(authored) && typeof authored === "object" && !UNPUBLISHED.has(authored.status);
  return {
    lane_id: name,
    // The report has its own author lanes; rounds count the paper's.
    brief: plan.source_brief_id || queued?.brief_id || null,
    action_type: plan.action_type || plan.requested_action_type || null,
    draft_key: stage?.draft_key || null,
    launched_ms: launched,
    finished_ms: state === "completed" ? mtimeMs(path.join(dir, "result.json")) : null,
    state,
    unplanned: !planned,
    // Only a lane with a final status is settled; one that merely went quiet
    // may still finish, until it has been silent for a day.
    final: Boolean(status) || quietMs > DEAD_LANE_QUIET_MS,
    published,
    has_sections: asArray(authored?.manuscript?.sections).length > 0,
    figure_count: asArray(authored?.figures).filter((figure) => figure?.path).length,
  };
}

function writerLanes({ root, cycleId, now = Date.now() }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  let names = [];
  try {
    names = fs.readdirSync(lanesDir);
  } catch {
    return { author: [], illustrator: [] };
  }
  const file = cachePath(root, cycleId);
  const index = readJsonIfExists(file);
  const cached = index?.version === INDEX_VERSION ? index.lanes || {} : {};
  const next = {};
  const out = { author: [], illustrator: [] };
  let changed = false;
  for (const name of names) {
    const role = laneOfRole(name, "author") ? "author" : laneOfRole(name, "illustrator") ? "illustrator" : null;
    if (!role) continue;
    let lane = cached[name];
    if (!lane || !lane.final) {
      lane = readLane(path.join(lanesDir, name), name, now);
      if (!lane) continue;
      changed = true;
    }
    next[name] = lane;
    out[role].push(lane);
  }
  if (changed || Object.keys(next).length !== Object.keys(cached).length) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ cycle_id: cycleId, version: INDEX_VERSION, lanes: next }));
    } catch {
      // The cache is an optimisation; the lanes are the record.
    }
  }
  for (const role of Object.keys(out)) out[role].sort((a, b) => a.launched_ms - b.launched_ms);
  return out;
}

// The paper is written once per lead: a new lead is a new paper.
function fullDraftKey({ root, cycleId }) {
  const lead = readJsonIfExists(path.join(root, "state", `${cycleId}-lab-director-hypothesis.json`)) || {};
  const identity = String(lead.hypothesis_id || lead.selected_hypothesis?.hypothesis_id || lead.statement
    || lead.selected_hypothesis?.statement || "");
  return crypto.createHash("sha256").update(`${FULL_DRAFT_VERSION}\n${identity}`).digest("hex").slice(0, 16);
}

// The key a full figure set is drawn under: the draft's, and the figure contract's.
function figureSetKey(draftKey) {
  return FULL_FIGURE_SET_VERSION === 1 ? draftKey : `${draftKey}-f${FULL_FIGURE_SET_VERSION}`;
}

// Where one stage stands: done by a published lane, open, due, or given up.
function stageStatus(lanes, actionType, key, accepts) {
  const mine = lanes.filter((lane) => lane.action_type === actionType && lane.draft_key === key);
  const done = mine.filter((lane) => lane.state === "completed" && lane.published && accepts(lane)).pop() || null;
  // A lane of this role just opened, its plan not yet written, may be this stage's.
  const open = mine.some((lane) => lane.state === "open")
    || lanes.some((lane) => lane.state === "open" && lane.unplanned);
  const attempts = mine.length;
  return {
    done,
    open,
    attempts,
    abandoned: !done && !open && attempts >= STAGE_ATTEMPTS,
    settled: Boolean(done) || (!open && attempts >= STAGE_ATTEMPTS),
  };
}

function writingStages({ root, cycleId, now = Date.now() }) {
  const lanes = writerLanes({ root, cycleId, now });
  const key = fullDraftKey({ root, cycleId });
  const draft = stageStatus(lanes.author, FULL_DRAFT_ACTION, key, (lane) => lane.has_sections);
  const figureKey = figureSetKey(key);
  const figures = stageStatus(lanes.illustrator, FULL_FIGURE_SET_ACTION, figureKey, (lane) => lane.figure_count > 0);
  const stage = !draft.settled ? "full_draft" : draft.done && !figures.settled ? "full_figure_set" : "review_rounds";
  const draftedAt = draft.done ? draft.done.finished_ms || draft.done.launched_ms : null;
  return {
    key,
    figure_key: figureKey,
    stage,
    draft,
    figures,
    lanes,
    // MEASURED ON cycle-a-20260919, 2026-12-03: illustrator 221
    // replaced the figures while the same manuscript text stayed in print.
    // The new render needs new verdicts, but its reviewers still need the
    // findings from this draft, including those made before the redraw.
    findings_since_ms: draftedAt,
    fresh_since_ms: draftedAt == null ? null : Math.max(draftedAt, figures.done?.finished_ms || 0),
  };
}

const isWriterAction = (action, role) => action?.preferred_role === role;

function knownFindings(actions, role) {
  const seen = new Set();
  for (const action of actions) {
    if (!isWriterAction(action, role)) continue;
    for (const reason of asArray(action.blocker_reasons)) {
      if (typeof reason === "string" && reason.trim()) seen.add(reason.trim());
    }
  }
  return [...seen].slice(0, MAX_KNOWN_FINDINGS);
}

function fullDraftAction({ stages, actions, paperPath }) {
  const attempt = stages.draft.attempts + 1;
  return {
    type: FULL_DRAFT_ACTION,
    priority: "critical",
    preferred_role: "author",
    target_document: "paper",
    target_rubric: "full_draft",
    required_for_gate: true,
    writing_stage: { stage: "full_draft", draft_key: stages.key, attempt, current_paper_path: paperPath || null },
    blocker_reasons: knownFindings(actions, "author"),
    description:
      `write the complete paper for the current lead from the cycle's whole evidence catalog (full draft ${stages.key}):`
      + " every section at the target venue's length, the figure plan, and a check of your own rendered PDF;"
      + " this replaces the manuscript, it does not patch it",
  };
}

function fullFigureSetAction({ stages, actions, paperPath }) {
  const attempt = stages.figures.attempts + 1;
  return {
    type: FULL_FIGURE_SET_ACTION,
    priority: "critical",
    preferred_role: "illustrator",
    target_document: "paper",
    target_rubric: "full_figure_set",
    required_for_gate: true,
    writing_stage: {
      stage: "full_figure_set", draft_key: stages.figure_key, attempt, current_paper_path: paperPath || null,
      draft_lane: stages.draft.done?.lane_id || null,
    },
    blocker_reasons: knownFindings(actions, "illustrator"),
    description:
      `draw the complete figure set the new manuscript plans (full figure set ${stages.figure_key}, draft ${stages.draft.done?.lane_id || "unknown"}):`
      + " every figure in the manuscript's figure plan under its planned id, drawn from the verified result tables,"
      + " each opened and checked; this replaces the published figures",
  };
}

// The newest writing-guide review anchors a round: a paper lane launched after
// it answers it.
function roundStatus(lanes, anchorMs) {
  const after = lanes.filter((lane) => lane.launched_ms > anchorMs && (lane.brief == null || lane.brief === "paper-review"));
  const open = after.some((lane) => lane.state === "open");
  const answered = after.some((lane) => lane.state === "completed" && lane.published);
  return {
    open,
    answered,
    attempts: after.length,
    // Every attempt of the round ended without a published answer.
    abandoned: !open && !answered && after.length >= STAGE_ATTEMPTS,
  };
}

// One lane answers a round, so it is handed every finding of the round at
// once, and its task is the round.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-author-336): the
// round's ten findings, seven referee MUSTs among them, went out under the
// first action's own task, "revise the manuscript ... for
// data_code_availability". The author rewrote the availability statement in
// six minutes and returned; the round counted as answered and the render went
// back to its reviewers with nine findings as they were.
function mergedRoundAction(due) {
  if (due.length === 1) return due[0];
  const reasons = [];
  for (const action of due) {
    for (const reason of asArray(action.blocker_reasons)) if (!reasons.includes(reason)) reasons.push(reason);
  }
  const rubrics = [...new Set(due.map((action) => action.target_rubric).filter(Boolean))];
  const merged = {
    ...due[0],
    target_rubric: REVIEW_ROUND_RUBRIC,
    description: `answer every finding of this review round in one revision of the paper: ${reasons.length} findings`
      + ` (${rubrics.join(", ")}), each listed in blocker_reasons`,
    priority: due.some((action) => action.priority === "critical") ? "critical" : due[0].priority,
    blocker_reasons: reasons,
    round_findings_from: due.map((action) => ({ type: action.type, target_rubric: action.target_rubric || null })),
  };
  // A repair scoped to one figure keeps that figure alone from the lane's
  // reply (document_artifacts/authored.js); a round redraws what it must.
  delete merged.figure_repair_request;
  return merged;
}

// What the reviewers suggested and did not require goes out with a round that
// is going out anyway: suggested_revisions beside the round's blocker_reasons,
// which the writer's prompt lists apart from the findings (native:
// runtime/codex_prompt.rs review_suggestions_clause). A suggestion opens no
// round and holds nothing, so a role with no finding gets no lane for it.
function withSuggestions(action, suggestions) {
  const seen = new Set();
  for (const item of asArray(suggestions)) {
    if (typeof item === "string" && item.trim()) seen.add(item.trim());
  }
  return seen.size ? { ...action, suggested_revisions: [...seen].slice(0, MAX_SUGGESTIONS) } : action;
}

// The writers are told which review of the paper their round answers and how
// many the cycle aims to pass within (policy/review_rounds.js; native:
// runtime/codex_prompt.rs review_round_clause). The review they answer is the
// last one that reported (guide_review.js reviews_done): once a writer's
// revision is published, review_round already numbers the review the new
// render is waiting for. MEASURED ON cycle-a-20260919, 2026-12-04
// 03:27: thirteen reviews done, a new render waiting for the fourteenth, and
// the round answering the thirteenth's findings was numbered 14.
function withReviewRound(action, guideReview) {
  const round = guideReview?.review_round;
  const number = Number(guideReview?.reviews_done ?? round?.number);
  if (!round || !Number.isFinite(number) || number < 1) return action;
  return { ...action, review_round: { number, target: round.target } };
}

// Which of the review's actions go out now.
//
// `suggestions` is {author, illustrator}: what those reviews suggested to each
// writer without requiring it.
//
// `actions` is everything the paper review would ask for; `guideReview` is the
// state of the paper's independent reviews (referee_review.js paperReviewState;
// the writing-guide assessment alone has the same fields): `available` says
// whether the owner's guide is in the tree, `round_anchor_ms` when the newest
// review of the paper as it stands finished, `pending_blocker` whether the
// current render still waits for a review of its own, `in_progress` whether
// some of that render's reviews are already in.
function paceWritingActions({ root, cycleId, paperPath, actions, guideReview, stages = null, suggestions = null, now = Date.now() }) {
  const state = stages || writingStages({ root, cycleId, now });
  const isReview = (action) => REVIEW_ACTIONS.has(action?.type);
  // A figure is checked against its sources once nobody is about to redraw it:
  // the render has its reviews, and their findings for the illustrator, if
  // any, have been answered.
  //
  // MEASURED ON cycle-a-20260919, 2026-12-03: gatekeepers 2404 and
  // 2406 verified two figures at 10:37 and 10:44 while the render's reviews
  // were coming in; the reviews asked for the figures to be redrawn (R8) and
  // illustrator 217 replaced them at 11:03. Gatekeeper 2408, ordered at 10:49
  // beside that illustrator round, started at 11:03:37 on the image replaced
  // one second earlier. Four checks, about twelve minutes, of images that were
  // no longer in the paper.
  const withoutFigureChecks = (list) => list.filter((action) => action?.type !== FIGURE_CHECK_ACTION);
  const isWriter = (action) => isWriterAction(action, "author") || isWriterAction(action, "illustrator");
  const reviewActions = actions.filter(isReview);
  const summary = {
    stage: state.stage,
    draft_key: state.key,
    full_draft: { lane: state.draft.done?.lane_id || null, attempts: state.draft.attempts, open: state.draft.open, abandoned: state.draft.abandoned },
    full_figure_set: { lane: state.figures.done?.lane_id || null, attempts: state.figures.attempts, open: state.figures.open, abandoned: state.figures.abandoned },
  };
  if (state.stage !== "review_rounds") {
    // A review of the paper that is about to be replaced clears nothing, so
    // the gatekeeper's document reviews wait for the new one too.
    const others = actions.filter((action) => !isWriter(action) && action?.preferred_role !== "gatekeeper");
    const stage = state.stage === "full_draft" ? state.draft : state.figures;
    const build = state.stage === "full_draft" ? fullDraftAction : fullFigureSetAction;
    const due = stage.open ? [] : [build({ stages: state, actions, paperPath })];
    return { actions: due.concat(others), review_requested: false, summary };
  }
  const others = actions.filter((action) => !isWriter(action) && !isReview(action));
  const anchor = Number(guideReview?.round_anchor_ms) || 0;
  const pending = Boolean(guideReview?.pending_blocker);
  // Without the owner's guide there is no review to pace rounds by, and before
  // the first review of a paper nobody rewrote there is no round yet: the
  // review's actions go out as they always did.
  if (!guideReview?.available || (!anchor && !state.draft.done)) {
    return { actions, review_requested: reviewActions.length > 0, summary: { ...summary, round: "unpaced" } };
  }
  // A render with some of its reviews in is being reviewed: the rest of its
  // reviews are asked for, and its findings go to the writers together when the
  // last one is in. Handing out the first reviewer's findings would change the
  // render under the others, and each writer would get a second lane for the
  // same render an hour later.
  if (guideReview.in_progress) {
    return {
      actions: reviewActions.concat(withoutFigureChecks(others)), review_requested: reviewActions.length > 0,
      summary: { ...summary, round: "reviews_in_progress", figure_checks_held: true },
    };
  }
  const out = [];
  let waiting = false;
  let redrawing = false;
  for (const role of ["author", "illustrator"]) {
    const due = actions.filter((action) => isWriterAction(action, role));
    // The new paper is itself the answer to everything said about the old one.
    const round = anchor
      ? roundStatus(state.lanes[role], anchor)
      : { open: false, answered: true, attempts: 0, abandoned: false };
    summary[`${role}_round`] = { due: due.length, ...round };
    if (round.open) {
      waiting = true;
      redrawing ||= role === "illustrator";
      continue;
    }
    // Answered and the render changed: the answer waits for its review. Answered
    // and the render did not change (it still has its review): the answer
    // changed nothing, and the findings go out again.
    if (!due.length || (round.answered && pending)) continue;
    // A role that could not answer in its attempts does not hold back the
    // review of a render the other role changed; the new review opens a new
    // round for both. With the render unchanged there is nothing to review, and
    // the findings stay with the writer.
    if (round.abandoned && pending) continue;
    out.push(withSuggestions(withReviewRound(mergedRoundAction(due), guideReview), suggestions?.[role]));
    waiting = true;
    redrawing ||= role === "illustrator";
  }
  // The next review reads the render both writers have finished with.
  const reviewRequested = !waiting && reviewActions.length > 0;
  // A render that waits for its review may come back with figures to redraw.
  summary.figure_checks_held = redrawing || pending;
  return {
    actions: out.concat(reviewRequested ? reviewActions : []).concat(summary.figure_checks_held ? withoutFigureChecks(others) : others),
    review_requested: reviewRequested,
    summary,
  };
}

module.exports = {
  FULL_DRAFT_ACTION, FULL_FIGURE_SET_ACTION, FULL_DRAFT_VERSION, FULL_FIGURE_SET_VERSION, STAGE_ATTEMPTS,
  fullDraftKey, figureSetKey, paceWritingActions, writerLanes, writingStages,
};
