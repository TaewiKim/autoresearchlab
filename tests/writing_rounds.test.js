"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const {
  FULL_DRAFT_ACTION, FULL_FIGURE_SET_ACTION, STAGE_ATTEMPTS, fullDraftKey, figureSetKey, paceWritingActions, writingStages,
} = require("../src/reporting/document_reviews/writing_rounds");
const { collectAuthoredDocument } = require("../src/reporting/document_artifacts/authored");
const { guideReviewAssessment, renderedPaperHash } = require("../src/reporting/document_reviews/guide_review");

// OWNER DECISION 2026-12-03: the paper is written whole, then reviewed in rounds.
// MEASURED ON cycle-a-20260919, 2026-12-01 to 12-03: 321 author lanes,
// every one a two-to-six-minute repair; the same findings went to thirteen lanes
// in a row; the manuscript stayed at 700 words.
const T0 = Date.parse("2026-12-03T00:00:00Z");
const MIN = 60_000;

function lab() {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "writing-rounds-"));
  const root = path.join(project, ".research-lab");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: "selected", statement: "the lead" }));
  const key = fullDraftKey({ root, cycleId: "cyc" });
  const stamp = (file, at) => fs.utimesSync(file, new Date(at), new Date(at));
  // state: "open" (no final status), "completed" or "failed"; `authored` is the lane's reply.
  // The role plan is shaped as the dispatcher writes it: the review's own action
  // sits under the queued action it was ranked as (labdirector/plan/task_graph.rs,
  // followups/dispatch.rs). `flat` is a plan written without that wrapper.
  const lane = (name, {
    action, at, state = "completed", authored = null, brief = "paper-review",
    // A figure set is drawn under the draft's key and the figure contract's.
    stageKey = action === FULL_FIGURE_SET_ACTION ? figureSetKey(key) : key, minutes = 5, flat = false,
  }) => {
    const dir = path.join(root, "lanes", "cyc", name);
    fs.mkdirSync(dir, { recursive: true });
    const reviewAction = { type: action, preferred_role: "author", writing_stage: { draft_key: stageKey } };
    fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({
      action_type: action, source_brief_id: brief,
      planner_metadata: { review_action: flat ? reviewAction : { brief_id: brief, type: action, priority_score: 9900, review_action: reviewAction } },
    }));
    fs.writeFileSync(path.join(dir, "lane-contract.json"), "{}");
    stamp(path.join(dir, "lane-contract.json"), at);
    if (state === "open") {
      fs.writeFileSync(path.join(dir, "stdout.log"), "");
      stamp(path.join(dir, "stdout.log"), at);
      return dir;
    }
    fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: state }));
    if (authored) {
      fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: authored }));
      stamp(path.join(dir, "result.json"), at + minutes * MIN);
    }
    return dir;
  };
  return { project, root, key, lane };
}

const fullDraft = (extra = {}) => ({ status: "submitted", manuscript: { title: "New", sections: [{ heading: "Introduction", body: "x" }] }, ...extra });
const fullSet = { status: "submitted", inventory_complete: true, figures: [{ id: "f1", path: "/figs/f1.png", caption: "c" }] };
const ACTIONS = [
  { type: "paper_high_impact_followup", preferred_role: "author", target_rubric: "writing_guide_text", priority: "high", blocker_reasons: ["R3: abstract", "R5: codes"] },
  { type: "manuscript_standard_followup", preferred_role: "author", target_rubric: "claim_strength", priority: "critical", blocker_reasons: ["the claim outruns its evidence", "R3: abstract"] },
  { type: "figure_submission_discipline_followup", preferred_role: "illustrator", target_rubric: "writing_guide_figures", blocker_reasons: ["R18: no key"] },
  { type: "writing_guide_review", preferred_role: "gatekeeper", guide_review_request: { paper_hash: "h" } },
  { type: "figure_claim_verification", preferred_role: "gatekeeper" },
  { type: "author_requested_experiment", preferred_role: "analyst" },
];
const pace = (root, guideReview, now) => paceWritingActions({
  root, cycleId: "cyc", paperPath: "/papers/p.json", actions: ACTIONS, guideReview, now,
});
const types = (result) => result.actions.map((action) => action.type);

test("first the whole paper: one full-draft lane, and no review of the paper it replaces", () => {
  const { root, key, lane } = lab();
  const first = pace(root, { available: true, round_anchor_ms: T0 - 60 * MIN, pending_blocker: null }, T0);
  assert.deepEqual(types(first), [FULL_DRAFT_ACTION, "author_requested_experiment"]);
  assert.equal(first.review_requested, false);
  const [draft] = first.actions;
  assert.equal(draft.preferred_role, "author");
  assert.equal(draft.required_for_gate, true);
  assert.equal(draft.writing_stage.draft_key, key);
  assert.deepEqual(draft.blocker_reasons, ["R3: abstract", "R5: codes", "the claim outruns its evidence"], "what reviewers found in the old paper, once each");
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, state: "open" });
  assert.deepEqual(types(pace(root, { available: true }, T0 + 10 * MIN)), ["author_requested_experiment"], "nothing is issued beside the open draft lane");
});

test("then its whole figure set, then the review of the new paper", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft(), minutes: 80 });
  const second = pace(root, { available: true, round_anchor_ms: null, pending_blocker: "R14: no review yet" }, T0 + 90 * MIN);
  assert.deepEqual(types(second), [FULL_FIGURE_SET_ACTION, "author_requested_experiment"]);
  assert.equal(second.actions[0].writing_stage.draft_lane, "followup-author-322");
  assert.deepEqual(second.actions[0].blocker_reasons, ["R18: no key"]);
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 91 * MIN, authored: fullSet, minutes: 40 });
  const third = pace(root, { available: true, round_anchor_ms: null, pending_blocker: "R14: no review yet" }, T0 + 140 * MIN);
  assert.deepEqual(types(third), ["writing_guide_review", "author_requested_experiment"],
    "the new paper answers what was said about the old one: it goes to review, not to another repair");
  assert.equal(third.review_requested, true);
  assert.equal(third.summary.figure_checks_held, true, "the review may ask for the figures to be redrawn");
  assert.equal(writingStages({ root, cycleId: "cyc", now: T0 + 140 * MIN }).fresh_since_ms, T0 + 131 * MIN);
});

test("a draft that is returned unfinished is asked for again, and a stage that keeps failing is given up", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: { status: "draft", manuscript: { sections: [{ heading: "I", body: "x" }] } } });
  assert.equal(types(pace(root, { available: true }, T0 + 10 * MIN))[0], FULL_DRAFT_ACTION);
  lane("followup-author-323", { action: FULL_DRAFT_ACTION, at: T0 + 10 * MIN, state: "failed" });
  lane("followup-author-324", { action: FULL_DRAFT_ACTION, at: T0 + 20 * MIN, authored: { status: "blocked" } });
  assert.equal(STAGE_ATTEMPTS, 3);
  const after = pace(root, { available: true, round_anchor_ms: T0 - MIN, pending_blocker: null }, T0 + 30 * MIN);
  assert.equal(after.summary.stage, "review_rounds");
  assert.equal(after.summary.full_draft.abandoned, true);
  assert.ok(types(after).includes("paper_high_impact_followup"), "the review loop goes on as before");
});

test("the stage is read where the dispatcher writes it", () => {
  // MEASURED ON cycle-a-20260919, 2026-12-03 (followup-author-324):
  // planner_metadata.review_action is the queued action (brief_id,
  // priority_score, ...) and the paper review's own action, with every field
  // the review put on it, is planner_metadata.review_action.review_action. A
  // stage read one level up finds no key, counts no attempt and asks for the
  // full draft for ever.
  for (const flat of [false, true]) {
    const { root, lane } = lab();
    lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, state: "open", flat });
    let stages = writingStages({ root, cycleId: "cyc", now: T0 + MIN });
    assert.deepEqual([stages.draft.attempts, stages.draft.open], [1, true], `flat=${flat}`);
    assert.deepEqual(types(pace(root, { available: true }, T0 + MIN)), ["author_requested_experiment"]);
    // Opened seconds ago: the contract is written, the role plan is not yet.
    const opening = path.join(root, "lanes", "cyc", "followup-author-323");
    fs.mkdirSync(opening);
    fs.writeFileSync(path.join(opening, "lane-contract.json"), "{}");
    fs.utimesSync(path.join(opening, "lane-contract.json"), new Date(T0 + 2 * MIN), new Date(T0 + 2 * MIN));
    fs.rmSync(path.join(root, "lanes", "cyc", "followup-author-322"), { recursive: true });
    assert.deepEqual(types(pace(root, { available: true }, T0 + 2 * MIN)), ["author_requested_experiment"],
      "a lane whose plan is not written yet may be the draft: nothing is issued beside it");
    fs.rmSync(opening, { recursive: true });
    lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft(), flat });
    stages = writingStages({ root, cycleId: "cyc", now: T0 + 10 * MIN });
    assert.equal(stages.draft.done?.lane_id, "followup-author-322", `flat=${flat}`);
    assert.equal(stages.stage, "full_figure_set");
  }
});

test("a new lead is a new paper", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft() });
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 10 * MIN, authored: fullSet });
  assert.equal(writingStages({ root, cycleId: "cyc", now: T0 + MIN * 30 }).stage, "review_rounds");
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: "selected", statement: "another lead" }));
  assert.equal(writingStages({ root, cycleId: "cyc", now: T0 + MIN * 30 }).stage, "full_draft");
});

test("each review's findings go to one author lane and one illustrator lane, then to the next review", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft() });
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 10 * MIN, authored: fullSet });
  const review = T0 + 60 * MIN;
  const reviewed = { available: true, round_anchor_ms: review, pending_blocker: null };
  const first = pace(root, reviewed, review + MIN);
  assert.deepEqual(types(first), ["paper_high_impact_followup", "figure_submission_discipline_followup", "author_requested_experiment"],
    "the figures the illustrator is about to redraw are not checked against their sources");
  assert.equal(first.summary.figure_checks_held, true);
  const [author, illustrator] = first.actions;
  assert.deepEqual(author.blocker_reasons, ["R3: abstract", "R5: codes", "the claim outruns its evidence"], "one lane gets every finding of the round");
  assert.equal(author.priority, "critical");
  // The lane's task is the round, not the first finding's rubric.
  assert.equal(author.target_rubric, "review_round");
  assert.equal(author.description,
    "answer every finding of this review round in one revision of the paper: 3 findings (writing_guide_text, claim_strength), each listed in blocker_reasons");
  assert.deepEqual(author.round_findings_from.map((from) => from.target_rubric), ["writing_guide_text", "claim_strength"]);
  // One action is its own task and keeps it.
  assert.equal(illustrator.target_rubric, "writing_guide_figures");
  // A round that redraws several figures is not scoped to the first one.
  const figureRound = paceWritingActions({
    root, cycleId: "cyc", paperPath: "/papers/p.json", now: review + MIN, guideReview: reviewed,
    actions: [
      { type: "figure_submission_discipline_followup", preferred_role: "illustrator", target_rubric: "figure_evidence", blocker_reasons: ["3: the label has no source"], figure_repair_request: { figure_id: "3", image_path: "/figs/3.png" } },
      { type: "figure_submission_discipline_followup", preferred_role: "illustrator", target_rubric: "writing_guide_figures", blocker_reasons: ["R8 (yaw-cut-rates): unequal axes"] },
    ],
  }).actions[0];
  assert.equal(figureRound.figure_repair_request, undefined);
  assert.equal(figureRound.target_rubric, "review_round");
  assert.deepEqual(figureRound.blocker_reasons, ["3: the label has no source", "R8 (yaw-cut-rates): unequal axes"]);
  assert.equal(first.review_requested, false, "the next review waits for both writers");
  // The writers are told which review of the paper they answer, and the number
  // of reviews the cycle aims to pass within (owner decision 2026-12-04).
  assert.equal(author.review_round, undefined, "a review that is not numbered says nothing");
  // A revision is already published and waits for review 5: the writers who
  // are still due answer review 4, the last one that reported.
  const waiting = pace(root, { ...reviewed, reviews_done: 4, review_round: { number: 5, target: 20, scope: "revision" } }, review + MIN);
  assert.deepEqual(waiting.actions.slice(0, 2).map((action) => action.review_round), [{ number: 4, target: 20 }, { number: 4, target: 20 }]);
  const numbered = pace(root, { ...reviewed, reviews_done: 4, review_round: { number: 4, target: 20, scope: "revision" } }, review + MIN);
  assert.deepEqual(numbered.actions.slice(0, 2).map((action) => action.review_round), [{ number: 4, target: 20 }, { number: 4, target: 20 }]);

  lane("followup-author-323", { action: "paper_high_impact_followup", at: review + 2 * MIN, state: "open" });
  assert.deepEqual(types(pace(root, reviewed, review + 5 * MIN)), ["figure_submission_discipline_followup", "author_requested_experiment"],
    "the author's round is open: nothing more goes to the author");

  // Both answered and the render changed, so it waits for its own review.
  const pending = { ...reviewed, pending_blocker: "R14: no review of this render yet" };
  fs.rmSync(path.join(root, "lanes", "cyc", "followup-author-323"), { recursive: true });
  lane("followup-author-323", { action: "paper_high_impact_followup", at: review + 2 * MIN, authored: { status: "submitted", manuscript: { title: "t2" } } });
  const afterAuthor = pace(root, pending, review + 10 * MIN);
  assert.deepEqual(types(afterAuthor), ["figure_submission_discipline_followup", "author_requested_experiment"]);
  assert.equal(afterAuthor.review_requested, false, "the illustrator has not answered yet");
  lane("followup-illustrator-211", { action: "figure_submission_discipline_followup", at: review + 11 * MIN, state: "open" });
  const drawing = pace(root, pending, review + 12 * MIN);
  assert.deepEqual(types(drawing), ["author_requested_experiment"], "nor are the figures checked while the illustrator draws");
  fs.rmSync(path.join(root, "lanes", "cyc", "followup-illustrator-211"), { recursive: true });
  lane("followup-illustrator-211", { action: "figure_submission_discipline_followup", at: review + 11 * MIN, authored: { status: "submitted", figures: [{ id: "f1", path: "/figs/f1b.png" }] } });
  const afterBoth = pace(root, pending, review + 20 * MIN);
  assert.deepEqual(types(afterBoth), ["writing_guide_review", "author_requested_experiment"],
    "the new render goes to its review first: the review may ask for the figures again");
  assert.equal(afterBoth.review_requested, true);

  // The review is in and has nothing for the illustrator: the figures are the
  // ones the paper keeps, and each is checked against its sources. The author
  // still has findings; an author does not redraw.
  const nextReview = review + 40 * MIN;
  const textOnly = paceWritingActions({
    root, cycleId: "cyc", paperPath: "/papers/p.json", now: nextReview + MIN,
    actions: ACTIONS.filter((action) => action.preferred_role !== "illustrator"),
    guideReview: { available: true, round_anchor_ms: nextReview, pending_blocker: null },
  });
  assert.deepEqual(types(textOnly), ["paper_high_impact_followup", "figure_claim_verification", "author_requested_experiment"]);
  assert.equal(textOnly.summary.figure_checks_held, false);
});

test("an answer that changed nothing does not end the round, and neither does a report lane", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft() });
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 10 * MIN, authored: fullSet });
  const review = T0 + 60 * MIN;
  const reviewed = { available: true, round_anchor_ms: review, pending_blocker: null };
  lane("followup-author-323", { action: "report_high_impact_followup", at: review + MIN, brief: "report-review", authored: { status: "submitted" } });
  assert.ok(types(pace(root, reviewed, review + 5 * MIN)).includes("paper_high_impact_followup"), "a report lane answers nothing about the paper");
  lane("followup-author-324", { action: "paper_high_impact_followup", at: review + 6 * MIN, authored: { status: "submitted", manuscript: { title: "same" } } });
  // Still not pending: the render is the one the review already read.
  assert.ok(types(pace(root, reviewed, review + 12 * MIN)).includes("paper_high_impact_followup"), "the findings stand and the render did not change");
});

test("a writer who cannot answer does not hold back the review of a render the other one changed", () => {
  const { root, lane } = lab();
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft() });
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 10 * MIN, authored: fullSet });
  const review = T0 + 60 * MIN;
  const pending = { available: true, round_anchor_ms: review, pending_blocker: "R14: no review of this render yet" };
  lane("followup-illustrator-211", { action: "figure_submission_discipline_followup", at: review + MIN, authored: { status: "submitted", figures: [{ id: "f1", path: "/figs/f1b.png" }] } });
  lane("followup-author-323", { action: "paper_high_impact_followup", at: review + 2 * MIN, state: "failed" });
  lane("followup-author-324", { action: "paper_high_impact_followup", at: review + 10 * MIN, authored: { status: "blocked" } });
  const twice = pace(root, pending, review + 20 * MIN);
  assert.ok(types(twice).includes("paper_high_impact_followup"), "two failed attempts: the author is asked again");
  assert.equal(twice.review_requested, false);
  lane("followup-author-325", { action: "paper_high_impact_followup", at: review + 20 * MIN, state: "failed" });
  const given = pace(root, pending, review + 30 * MIN);
  assert.equal(given.summary.author_round.abandoned, true);
  assert.deepEqual(types(given), ["writing_guide_review", "author_requested_experiment"],
    "the changed render goes to its review, which opens a new round for both");
  assert.equal(given.review_requested, true);
  // With the render unchanged there is no review to move to: the findings stay with the author.
  const unchanged = pace(root, { ...pending, pending_blocker: null }, review + 30 * MIN);
  assert.ok(types(unchanged).includes("paper_high_impact_followup"));
});

test("without the owner's guide the rounds are not paced, but the paper is still written whole first", () => {
  const { root, lane } = lab();
  const none = { available: false, round_anchor_ms: null, pending_blocker: null };
  assert.equal(types(pace(root, none, T0))[0], FULL_DRAFT_ACTION);
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft() });
  lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 10 * MIN, authored: fullSet });
  assert.deepEqual(types(pace(root, none, T0 + 30 * MIN)), ACTIONS.map((action) => action.type));
});

test("a full draft replaces the manuscript the repairs added up to, and a full set replaces the figures", () => {
  const { root, lane } = lab();
  const prompt = (dir) => fs.writeFileSync(path.join(dir, "prompt.txt"), "... inventory_complete ...");
  lane("followup-author-100", { action: "paper_high_impact_followup", at: T0 - 100 * MIN,
    authored: { status: "submitted", contribution_type: "evaluation", target_venue: { name: "The venue" }, supplementary_material: [{ id: "S1" }],
      manuscript: { title: "Old", abstract: "old abstract", sections: [{ heading: "Old section", body: "o" }], references: [{ key: "a", title: "A" }] } } });
  prompt(lane("followup-illustrator-97", { action: "figure_submission_discipline_followup", at: T0 - 90 * MIN,
    authored: { status: "submitted", figures: [{ id: "old-1", path: "/figs/o1.png" }, { id: "old-2", path: "/figs/o2.png" }] } }));
  lane("followup-author-322", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft({ contribution_type: "method" }) });
  let paper = collectAuthoredDocument({ root, cycleId: "cyc" });
  assert.equal(paper.manuscript.title, "New");
  assert.equal(paper.manuscript.abstract, undefined, "what the full draft leaves out is left out");
  assert.equal(paper.manuscript.references, undefined);
  assert.equal(paper.contribution_type, "method");
  assert.deepEqual(paper.supplementary_material, [], "nor is the old supplement carried under it");
  assert.deepEqual(paper.target_venue, { name: "The venue" }, "the venue it did not restate stays the venue");
  assert.deepEqual(paper.manuscript.sections.map((section) => section.heading), ["Introduction"]);
  // A later repair is a revision of the new paper.
  lane("followup-author-323", { action: "paper_high_impact_followup", at: T0 + 30 * MIN, authored: { status: "submitted", manuscript: { abstract: "new abstract" } } });
  paper = collectAuthoredDocument({ root, cycleId: "cyc" });
  assert.equal(paper.manuscript.title, "New");
  assert.equal(paper.manuscript.abstract, "new abstract");
  // The full set replaces the figures even if the lane forgot the flag.
  prompt(lane("followup-illustrator-210", { action: FULL_FIGURE_SET_ACTION, at: T0 + 40 * MIN, authored: { status: "submitted", figures: [{ id: "f1", path: "/figs/f1.png" }] } }));
  assert.deepEqual(collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((figure) => figure.id), ["f1"]);
});

function guideLab() {
  const { project, root, lane } = lab();
  fs.mkdirSync(path.join(project, "docs", "writing-guide"), { recursive: true });
  fs.writeFileSync(path.join(project, "docs", "writing-guide", "how_to_write_a_paper_v15.md"), "# guide");
  const paperPath = path.join(root, "papers", "cyc-paper-v0001.json");
  fs.mkdirSync(path.dirname(paperPath), { recursive: true });
  const paper = { title: "t", figures: [] };
  fs.writeFileSync(paperPath, JSON.stringify(paper));
  fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), "\\documentclass{article}");
  const review = (name, hash, at, guideReview) => {
    const dir = path.join(root, "lanes", "cyc", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: "writing_guide_review", planner_metadata: { guide_review_request: { paper_hash: hash } } }));
    fs.writeFileSync(path.join(dir, "lane-contract.json"), "{}");
    fs.utimesSync(path.join(dir, "lane-contract.json"), new Date(at), new Date(at));
    fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: "completed" }));
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: { guide_review: guideReview } }));
    fs.utimesSync(path.join(dir, "result.json"), new Date(at + 10 * MIN), new Date(at + 10 * MIN));
  };
  return { root, lane, paper, paperPath, review };
}

test("a review launched before the paper was rewritten is a review of another paper", () => {
  const { root, paper, paperPath, review } = guideLab();
  const old = { verdict: "fail", violations: [{ rule: "R1", owner: "author", where: "Title", quote: "old title" }], figures: [] };
  review("followup-gatekeeper-2385", "0000", T0 - 60 * MIN, old);
  const carried = guideReviewAssessment({ root, cycleId: "cyc", paper, paperPath });
  assert.equal(carried.items[0].reasons.length, 1, "before the rewrite its findings are carried to the writers");
  assert.equal(carried.round_anchor_ms, T0 - 50 * MIN);
  assert.equal(carried.actions[0].guide_review_request.previous_violations.length, 1);
  const fresh = guideReviewAssessment({ root, cycleId: "cyc", paper, paperPath, freshSinceMs: T0 });
  assert.deepEqual(fresh.items, [], "after it, they are not");
  assert.equal(fresh.round_anchor_ms, null);
  assert.equal(fresh.available, true);
  assert.equal(fresh.actions[0].guide_review_request.previous_violations, undefined, "nor handed to the next reviewer to check");
  assert.ok(fresh.pending_blocker);
});

test("the first review of a render stands", () => {
  const { root, paper, paperPath, review } = guideLab();
  const hash = renderedPaperHash(paper, paperPath);
  review("followup-gatekeeper-2383", hash, T0, { verdict: "fail", violations: [{ rule: "R1", owner: "author", quote: "a" }, { rule: "R2", owner: "author", quote: "b" }], figures: [] });
  review("followup-gatekeeper-2384", hash, T0 + 20 * MIN, { verdict: "fail", violations: [{ rule: "R9", owner: "author", quote: "c" }], figures: [] });
  const assessment = guideReviewAssessment({ root, cycleId: "cyc", paper, paperPath });
  assert.equal(assessment.review.lane_id, "followup-gatekeeper-2383");
  assert.equal(assessment.items[0].reasons.length, 2);
  assert.equal(assessment.round_anchor_ms, T0 + 10 * MIN, "a second reading of the same render opens no new round");
});

test("a writer can render its draft as the paper would print it, and nothing is published", () => {
  const { previewPaper } = require("../src/reporting/document_artifacts");
  const { project, root, lane } = lab();
  const papers = path.join(root, "papers");
  fs.mkdirSync(papers, { recursive: true });
  const published = {
    cycle_id: "cyc", title: "Published title", abstract: { summary: "a" }, sections: [{ heading: "Introduction", text: "old" }],
    introduction: ["old"], methods: [], results: [], discussion: [], limitations: [], data_code_availability: [],
    tables_and_figures: [], figures: [], references: [],
  };
  const publishedPath = path.join(papers, "cyc-paper-v0001.json");
  fs.writeFileSync(publishedPath, JSON.stringify(published));
  const before = fs.readFileSync(publishedPath, "utf8");
  lane("followup-author-100", { action: "paper_high_impact_followup", at: T0 - 100 * MIN, authored: { status: "submitted", manuscript: { title: "Repaired title", references: [{ key: "a", title: "Old reference" }] } } });
  const laneDir = path.join(root, "lanes", "cyc", "followup-author-322");
  fs.mkdirSync(laneDir, { recursive: true });
  const draft = fullDraft();
  draft.manuscript.sections = [{ heading: "Introduction", body: "The draft introduction." }, { heading: "Results", body: "The draft result." }];
  const result = previewPaper({
    cwd: project, cycleId: "cyc", draft, draftPath: path.join(laneDir, "draft.json"), role: "author",
    actionType: FULL_DRAFT_ACTION, outDir: path.join(laneDir, "preview"),
  });
  const tex = fs.readFileSync(path.join(laneDir, "preview", "paper.tex"), "utf8");
  assert.match(tex, /The draft introduction\./);
  assert.match(tex, /New/);
  assert.doesNotMatch(tex, /Repaired title|Old reference/, "a full draft previews as it will fold: over nothing");
  assert.equal(result.paper.title, "New");
  assert.equal(fs.readFileSync(publishedPath, "utf8"), before, "the published paper is untouched");
  assert.deepEqual(fs.readdirSync(papers), ["cyc-paper-v0001.json"]);
});

test("a figure set drawn under an earlier figure contract is drawn again from the same manuscript", () => {
  // OWNER DECISION 2026-12-03: the figures are held to the presentation
  // standard. followup-illustrator-218 drew its set before the standard, in
  // fourteen minutes; the manuscript it drew for stands.
  const { root, key, lane } = lab();
  lane("followup-author-338", { action: FULL_DRAFT_ACTION, at: T0, authored: fullDraft(), minutes: 20 });
  lane("followup-illustrator-218", { action: FULL_FIGURE_SET_ACTION, at: T0 + 25 * MIN, authored: fullSet, minutes: 14, stageKey: key });
  const stages = writingStages({ root, cycleId: "cyc", now: T0 + 60 * MIN });
  assert.equal(stages.stage, "full_figure_set");
  assert.equal(stages.figure_key, figureSetKey(key));
  assert.notEqual(stages.figure_key, key);
  assert.equal(stages.figures.attempts, 0);
  const due = pace(root, { available: true, round_anchor_ms: null, pending_blocker: "R14: no review yet" }, T0 + 60 * MIN);
  // The reviews wait for the figures that are about to replace the ones in the paper.
  assert.deepEqual(types(due), [FULL_FIGURE_SET_ACTION, "author_requested_experiment"]);
  assert.equal(due.actions[0].writing_stage.draft_key, figureSetKey(key));
  assert.equal(due.actions[0].writing_stage.draft_lane, "followup-author-338");
  // Drawn under the current contract, the set goes to review; the draft is not written again.
  lane("followup-illustrator-219", { action: FULL_FIGURE_SET_ACTION, at: T0 + 61 * MIN, authored: fullSet, minutes: 90 });
  const after = pace(root, { available: true, round_anchor_ms: null, pending_blocker: "R14: no review yet" }, T0 + 160 * MIN);
  assert.deepEqual(types(after), ["writing_guide_review", "author_requested_experiment"]);
});
