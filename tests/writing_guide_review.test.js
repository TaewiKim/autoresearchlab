"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { guideReviewAssessment, renderedPaperHash } = require("../src/reporting/document_reviews/guide_review");

// OWNER DECISION 2026-12-02: guide compliance is part of the paper gate, read by
// an independent reviewer on the rendered revision. MEASURED 2026-12-01/02: the
// gate passed a paper at 92 whose PDF printed a placeholder Limitations section,
// generator paths and internal figure ids.
function lab({ guide = true } = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "guide-review-"));
  const root = path.join(project, ".research-lab");
  if (guide) {
    fs.mkdirSync(path.join(project, "docs", "writing-guide"), { recursive: true });
    fs.writeFileSync(path.join(project, "docs", "writing-guide", "how_to_write_a_paper_v15.md"), "# guide");
  }
  const papers = path.join(root, "papers");
  fs.mkdirSync(papers, { recursive: true });
  const paperPath = path.join(papers, "c-paper-v0001.json");
  const paper = { title: "t", figures: [] };
  fs.writeFileSync(paperPath, JSON.stringify(paper));
  fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), "\\documentclass{article}\\begin{document}x\\end{document}");
  return { root, paper, paperPath };
}

function review(root, lane, paperHash, guideReview, { request = {}, mtime = null } = {}) {
  const dir = path.join(root, "lanes", "c", lane);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({
    action_type: "writing_guide_review",
    planner_metadata: { review_action: { guide_review_request: { paper_hash: paperHash, ...request } } },
  }));
  fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: "completed" }));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: { guide_review: guideReview } }));
  if (mtime) fs.utimesSync(path.join(dir, "result.json"), new Date(mtime), new Date(mtime));
}

test("a figure review preserves the owner and location of each finding", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-04: Guide 2454's F9 score
  // and author-owned caption finding described the same issue on Figure 1.
  const { root, paper, paperPath } = lab();
  t.after(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));
  review(root, "followup-gatekeeper-2454", renderedPaperHash(paper, paperPath), {
    verdict: "fail",
    figures: [
      { figure_id: "1", verdict: "partly", violations: [
        { rule: "F9", owner: "author", where: "Page 2, caption, panel c", quote: "two intervals", fix: "Name each interval." },
      ] },
      { figure_id: "3", verdict: "partly", violations: [{ rule: "R18", quote: "missing key" }] },
    ],
    presentation: { figures: ["1", "2"].map((figure_id) => ({ figure_id, scores: { F9: 3 } })) },
  });
  const { items } = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.deepEqual(items[0].reasons, ["F9 (Page 2, caption, panel c): two intervals -- fix: Name each interval."]);
  assert.deepEqual(items[1].reasons, ["R18 (3): missing key", "F9 (2): scored 3 of 5; the bar is 4"]);
  assert.ok(items.every((item) => item.blocking));
});

test("a revision with no guide review is not passed, and asks for one", () => {
  const { root, paper, paperPath } = lab();
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.deepEqual(assessment.items, [], "pending holds the gate without scoring figures nobody has reviewed");
  assert.match(assessment.pending_blocker, /^R14: no independent writing-guide review/);
  assert.equal(assessment.actions[0].type, "writing_guide_review");
  assert.equal(assessment.actions[0].preferred_role, "gatekeeper");
  assert.equal(assessment.actions[0].target_rubric, "writing_guide");
  assert.equal(assessment.actions[0].guide_review_request.paper_hash, renderedPaperHash(paper, paperPath));
});

test("violations go to the author or the illustrator by rule, and a figure verdict short of yes blocks", () => {
  const { root, paper, paperPath } = lab();
  review(root, "followup-gatekeeper-1", renderedPaperHash(paper, paperPath), {
    verdict: "fail",
    violations: [
      { rule: "R10", owner: "author", where: "Section 8", quote: "Figure Regeneration", fix: "delete" },
      { rule: "R7", where: "Figure 1", quote: "a chain of text boxes" },
    ],
    figures: [{ figure_id: "yaw-claim-2", verdict: "partly", violations: [] }],
  });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  const [text, figures] = assessment.items;
  assert.equal(text.reasons.length, 1);
  assert.match(text.reasons[0], /^R10 \(Section 8\): Figure Regeneration -- fix: delete/);
  assert.equal(figures.reasons.length, 2, "R7 goes to the illustrator, and so does a partly verdict");
  assert.equal(assessment.actions.length, 0);
});

test("a review of another revision does not count", () => {
  const { root, paper, paperPath } = lab();
  review(root, "followup-gatekeeper-1", "0000000000000000", { verdict: "pass", violations: [], figures: [] });
  assert.ok(guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).pending_blocker);
  review(root, "followup-gatekeeper-2", renderedPaperHash(paper, paperPath), { verdict: "pass", violations: [], figures: [] });
  assert.deepEqual(guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).items.map((item) => item.score), [100, 100]);
});

test("without the owner's guide in the tree there is nothing to review against", () => {
  const { root, paper, paperPath } = lab({ guide: false });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.equal(assessment.pending_blocker, null);
  assert.deepEqual(assessment.actions, []);
});

// MEASURED 2026-12-02: Gatekeeper 2299 could not return guide_review in its
// schema-bound reply, wrote it to guide-review.json in its lane, and bound it
// by the SHA-256 of the .tex it read because its plan lacked the request.
test("a review written to the lane file and bound by the reviewed .tex hash is read", () => {
  const crypto = require("crypto");
  const { root, paper, paperPath } = lab();
  const dir = path.join(root, "lanes", "c", "followup-gatekeeper-2299");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: "writing_guide_review", planner_metadata: {} }));
  fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: "completed" }));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: { verdict: "challenge" } }));
  const texSha = crypto.createHash("sha256").update(fs.readFileSync(paperPath.replace(/\.json$/, ".tex"))).digest("hex");
  fs.writeFileSync(path.join(dir, "guide-review.json"), JSON.stringify({
    review_evidence: { tex_sha256: texSha },
    guide_review: { verdict: "fail", violations: [{ rule: "R1", owner: "author", where: "Title", quote: "t", fix: "name the method" }],
      figures: [{ figure_id: "f1", verdict: "no", violations: [{ rule: "F8", where: "Figure 1", quote: "one axis", fix: "two quantities" }] }] },
  }));
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.equal(assessment.pending_blocker, null);
  assert.deepEqual(assessment.items.map((item) => [item.name, item.reasons.length]), [["writing_guide_text", 1], ["writing_guide_figures", 1]]);
  fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), "changed");
  assert.ok(guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).pending_blocker, "a review of the old .tex does not cover the new one");
});

// MEASURED 2026-12-02: author-79 revised the paper while Gatekeeper 2299's 35
// findings on the previous render were unread.
test("while the current render waits, the newest earlier review's findings reach the writers", () => {
  const { root, paper, paperPath } = lab();
  review(root, "followup-gatekeeper-2299", "0000000000000000", {
    verdict: "fail",
    violations: [{ rule: "R1", owner: "author", where: "Title", quote: "t", fix: "name the method" }],
    figures: [{ figure_id: "f1", verdict: "no", violations: [{ rule: "F8", quote: "one axis" }] }],
  });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.ok(assessment.pending_blocker, "the gate still holds for the current render");
  assert.equal(assessment.actions[0].type, "writing_guide_review");
  const [text, figures] = assessment.items;
  assert.match(text.reasons[0], /^\[review of an earlier render, followup-gatekeeper-2299\] R1 \(Title\)/);
  assert.equal(figures.reasons.length, 1);
  assert.equal(assessment.review.earlier_render, true);
});

// OWNER DECISION 2026-12-03: the reviewer checks the previous review's findings
// and adds only blocking ones. MEASURED 2026-12-02/03: forty reviews in ten
// hours found 35 to 85 violations each and scored both guide items at 0.
test("the next review gets the previous review's open blocking findings to check", () => {
  const { root, paper, paperPath } = lab();
  review(root, "followup-gatekeeper-2384", "0000000000000000", {
    verdict: "fail",
    violations: [
      { rule: "R1", owner: "author", where: "Title", quote: "t", fix: "name the method" },
      { rule: "R17", owner: "author", where: "Intro", quote: "very", fix: "drop", severity: "minor" },
    ],
    figures: [{ figure_id: "f1", verdict: "no", violations: [{ rule: "R18", quote: "no key", severity: "blocking" }] }],
  });
  const request = guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).actions[0].guide_review_request;
  assert.equal(request.previous_review_lane, "followup-gatekeeper-2384");
  assert.deepEqual(request.previous_violations.map((item) => [item.id, item.rule, item.owner]),
    [["P1", "R1", "author"], ["P2", "R18", "illustrator"]], "a minor finding is not carried");
});

test("only blocking findings hold the paper: fixed and minor ones do not, unfixed and unchecked ones do", () => {
  const { root, paper, paperPath } = lab();
  const previous = [
    { id: "P1", rule: "R1", owner: "author", where: "Title", quote: "t", fix: "name the method" },
    { id: "P2", rule: "R18", owner: "illustrator", where: "f1", quote: "no key", fix: "add a key" },
    { id: "P3", rule: "R5", owner: "author", where: "Methods", quote: "code", fix: "define" },
    { id: "P4", rule: "R27", owner: "author", where: "Abstract", quote: "words", fix: "cut" },
  ];
  review(root, "followup-gatekeeper-2390", renderedPaperHash(paper, paperPath), {
    verdict: "fail",
    violations: [
      { rule: "R6", owner: "author", where: "Results", quote: "a weak contrast", fix: "remove", severity: "blocking" },
      { rule: "R17", owner: "author", where: "Intro", quote: "very", fix: "drop", severity: "minor" },
    ],
    figures: [{ figure_id: "f1", verdict: "yes", violations: [{ rule: "T2", quote: "tight spacing", severity: "minor" }] }],
    prior_checks: [
      { id: "P1", status: "fixed" },
      { id: "P2", status: "unfixed", severity: "blocking" },
      { id: "P4", status: "unfixed", severity: "minor" },
    ],
  }, { request: { previous_violations: previous } });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  const [text, figures] = assessment.items;
  assert.deepEqual(text.reasons.map((reason) => reason.replace(/ \(.*$/, "")),
    ["R6", "[unfixed from the previous review] R5"], "a new blocking finding, and P3 which was not checked");
  assert.deepEqual(figures.reasons, ["[unfixed from the previous review] R18 (f1): no key -- fix: add a key"]);
  assert.equal(assessment.review.minor_count, 2);
  assert.equal(assessment.review.previous_unfixed, 2);
});

test("a figure's bare verdict is not carried beside the finding that explains it", () => {
  // MEASURED ON cycle-a-20260919, 2026-12-03: Review 2438 named one
  // caption sentence in Figure 1, and the illustrator was also sent Review
  // 2431's "[unfixed from the previous review] section 8.8 (1): figures-only
  // verdict "partly"". Illustrator 225 redrew panel 1c from another design.
  const { root, paper, paperPath } = lab();
  const previous = [
    { id: "P1", rule: "F9", owner: "illustrator", where: "1", quote: "covers both neighborhoods", fix: "name the interval" },
    { id: "P2", rule: "section 8.8", owner: "illustrator", where: "1", quote: "figures-only verdict \"partly\"", fix: "" },
    { id: "P3", rule: "section 8.8", owner: "illustrator", where: "2", quote: "figures-only verdict \"partly\"", fix: "" },
  ];
  review(root, "followup-gatekeeper-2438", renderedPaperHash(paper, paperPath), {
    verdict: "fail",
    violations: [],
    figures: [
      { figure_id: "1", verdict: "partly", violations: [{ rule: "F9", quote: "the caption sentence", fix: "split it", severity: "blocking" }] },
      { figure_id: "2", verdict: "partly", violations: [] },
    ],
    prior_checks: [{ id: "P1", status: "fixed" }, { id: "P2", status: "unfixed", severity: "blocking" }, { id: "P3", status: "unfixed", severity: "blocking" }],
  }, { request: { previous_violations: previous } });
  const [, figures] = guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).items;
  assert.deepEqual(figures.reasons, [
    // Figure 1: the reason the review names. Figure 2: the verdict, once, as this review gives it.
    "F9 (1): the caption sentence -- fix: split it",
    "section 8.8 (2): figures-only verdict \"partly\"",
  ]);
});

test("a review with only minor findings and every previous finding fixed passes", () => {
  const { root, paper, paperPath } = lab();
  review(root, "followup-gatekeeper-2391", renderedPaperHash(paper, paperPath), {
    verdict: "pass",
    violations: [{ rule: "R17", owner: "author", where: "Intro", quote: "very", fix: "drop", severity: "minor" }],
    figures: [{ figure_id: "f1", verdict: "yes", violations: [] }],
    prior_checks: [{ id: "P1", status: "fixed" }],
  }, { request: { previous_violations: [{ id: "P1", rule: "R1", owner: "author", quote: "t" }] } });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.deepEqual(assessment.items.map((item) => [item.score, item.blocking]), [[100, false], [100, false]]);
  assert.equal(assessment.review.minor_count, 1);
  // "For the writers to take or leave": the writer who would make it is told.
  assert.deepEqual(assessment.suggestions, {
    author: ["writing-guide review, minor: R17 (Intro): very -- fix: drop"], illustrator: [],
  });
});

// OWNER DECISION 2026-12-03: writing and figures that would not carry the paper
// past its first reading hold it. The harness's own presentation standard
// (docs/presentation-standard.md) defines the bar: first-reading tests G1 to
// G6, writing W1 to W9, figures F1 to F10, 1 to 5 with 4 the bar.
function standardLab({ guide = true } = {}) {
  const made = lab({ guide });
  const docs = path.join(path.dirname(made.root), "docs");
  fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(docs, "presentation-standard.md"), "# standard");
  return made;
}

test("the review is asked to judge the presentation, with or without the owner's guide", () => {
  const withGuide = standardLab();
  const asked = guideReviewAssessment({ root: withGuide.root, cycleId: "c", paper: withGuide.paper, paperPath: withGuide.paperPath });
  const request = asked.actions[0].guide_review_request;
  assert.equal(request.presentation_standard_path, "docs/presentation-standard.md");
  assert.equal(request.guide_path, "docs/writing-guide/how_to_write_a_paper_v15.md");
  assert.match(asked.actions[0].description, /against the owner's writing guide \(.*\) and the presentation standard \(docs\/presentation-standard\.md\);/);

  // The standard ships with the harness: a tree without the guide is still reviewed.
  const alone = standardLab({ guide: false });
  const standardOnly = guideReviewAssessment({ root: alone.root, cycleId: "c", paper: alone.paper, paperPath: alone.paperPath });
  assert.equal(standardOnly.actions[0].type, "writing_guide_review");
  assert.equal(standardOnly.actions[0].guide_review_request.guide_path, null);
  assert.match(standardOnly.actions[0].description, /against the presentation standard \(docs\/presentation-standard\.md\);/);
});

test("a review made before the standard did not judge this render's presentation", () => {
  const { root, paper, paperPath } = standardLab();
  const hash = renderedPaperHash(paper, paperPath);
  review(root, "followup-gatekeeper-1", hash, {
    verdict: "fail", violations: [{ rule: "R10", owner: "author", where: "Section 8", quote: "paths", fix: "delete" }], figures: [],
  });
  const waiting = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.match(waiting.pending_blocker, /^R14: no independent writing-guide review/);
  assert.equal(waiting.actions[0].type, "writing_guide_review");
  // Its findings still reach the writers while the render waits.
  assert.match(waiting.items[0].reasons[0], /R10 \(Section 8\)/);

  review(root, "followup-gatekeeper-2", hash, { verdict: "pass", violations: [], figures: [], presentation: {} },
    { request: { presentation_standard_path: "docs/presentation-standard.md" } });
  const judged = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.equal(judged.pending_blocker, null);
  assert.deepEqual(judged.items.map((item) => item.score), [100, 100]);
});

test("a failed first-reading test or a score under the bar holds the paper, named or not", () => {
  const { root, paper, paperPath } = standardLab();
  review(root, "followup-gatekeeper-1", renderedPaperHash(paper, paperPath), {
    verdict: "pass",
    violations: [
      { rule: "W3", owner: "author", where: "Introduction, paragraph 1", quote: "In recent years", fix: "open on the problem", severity: "blocking" },
      { rule: "F4", owner: "illustrator", where: "Figure 2, panel b", quote: "four marks in a third of the figure", fix: "draw the per-seed distribution", severity: "blocking" },
    ],
    figures: [{ figure_id: "2", verdict: "yes", violations: [] }, { figure_id: "3", verdict: "yes", violations: [] }],
    presentation: {
      first_reading: [{ test: "G1", passed: false, what_i_could_say: "nothing about what is new" }, { test: "G2", passed: true }],
      writing: { W1: 4, W2: 5, W3: 3, W6: 2, note: "ignored" },
      figures: [{ figure_id: "2", scores: { F1: 4, F4: 2, F7: 2 } }, { figure_id: "3", scores: { F1: 5, F4: 4, F8: 3 } }],
      set: { F10: 3 },
    },
  }, { request: { presentation_standard_path: "docs/presentation-standard.md" } });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  const [text, figures] = assessment.items;
  // W3 and Figure 2's F4 were named by the reviewer; G1, W6, Figure 2's F7,
  // Figure 3's F8 and the set's F10 were scored and left unnamed.
  assert.deepEqual(text.reasons.map((reason) => reason.split(":")[0]), ["W3 (Introduction, paragraph 1)", "G1 (first reading)", "W6 (writing)"]);
  assert.deepEqual(figures.reasons.map((reason) => reason.split(":")[0]), ["F4 (Figure 2, panel b)", "F7 (2)", "F8 (3)", "F10 (the figure set)"]);
  assert.match(figures.reasons[1], /^F7 \(2\): scored 2 of 5; the bar is 4$/);
  assert.ok(text.blocking && figures.blocking);
  assert.deepEqual(assessment.review.presentation.set, [["F10", 3]]);
  assert.deepEqual(assessment.review.presentation.first_reading, [{ test: "G1", passed: false }, { test: "G2", passed: true }]);
});

// OWNER DECISION 2026-12-04: the paper gate is to be passed within about twenty
// reviews, by reviews that each move the paper (src/policy/review_rounds.js).
// MEASURED ON cycle-a-20260919, 2026-12-03/04: eight reviews in a row
// found the previous findings fixed and named two to four new ones in passages
// earlier reviews had passed; R27 was named in seventeen reviews in a row.
test("a review is numbered, and is complete the first time and under a changed standard", () => {
  const { standardsDigest } = require("../src/reporting/document_reviews/guide_review");
  const { root, paper, paperPath } = lab();
  const requestOf = () => guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).actions[0].guide_review_request;
  assert.deepEqual(requestOf().review_round, { number: 1, target: 20, scope: "complete" });
  assert.equal(requestOf().previous_render, undefined);
  const earlierTex = path.join(root, "earlier.tex");
  fs.writeFileSync(earlierTex, "earlier");
  review(root, "followup-gatekeeper-1", "0000000000000000", { verdict: "fail", violations: [{ rule: "R1", quote: "t" }], figures: [] }, {
    request: { standards_digest: standardsDigest(root), paper_tex_path: earlierTex, figure_images: [{ id: "f1", sha256: "aa" }] },
  });
  const second = requestOf();
  assert.deepEqual(second.review_round, { number: 2, target: 20, scope: "revision" });
  assert.deepEqual(second.previous_render, {
    lane_id: "followup-gatekeeper-1", paper_hash: "0000000000000000", paper_tex_path: earlierTex, figure_sha256: { f1: "aa" },
  });
  assert.equal(second.previous_violations[0].rounds_open, 1);
  // Two reviews of one render are one review of the paper.
  review(root, "followup-gatekeeper-2", "0000000000000000", { verdict: "fail", violations: [], figures: [] },
    { request: { standards_digest: standardsDigest(root) }, mtime: Date.now() + 60_000 });
  assert.deepEqual(requestOf().review_round, { number: 2, target: 20, scope: "revision" });
  // The owner changes the guide: the next review reads everything again, once.
  fs.writeFileSync(path.join(path.dirname(root), "docs", "writing-guide", "how_to_write_a_paper_v15.md"), "# guide, revised");
  assert.equal(requestOf().review_round.scope, "complete");
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.equal(assessment.reviews_done, 1, "the current render has no review yet");
});

test("a review of a revision holds the paper only for what the revision changed or the evidence contradicts", () => {
  const { root, paper, paperPath } = lab();
  const earlierTex = path.join(root, "earlier.tex");
  const stood = "The paired comparison measures how much the encoding convention changes the gap between the two recipes.";
  fs.writeFileSync(earlierTex, `\\section{Results}\n${stood}\nAn older sentence.`);
  const scoped = (scope) => ({ request: {
    review_round: { number: 3, target: 20, scope },
    previous_render: { paper_tex_path: earlierTex, figure_sha256: { f1: "aa", f2: "bb" } },
    figure_images: [{ id: "f1", sha256: "aa" }, { id: "f2", sha256: "cc" }],
  } });
  const findings = {
    verdict: "fail",
    violations: [
      { rule: "W8", owner: "author", where: "Introduction", quote: "a quotation mark", fix: "use TeX quotes", severity: "blocking", basis: "missed" },
      { rule: "R27", owner: "author", where: "Results", quote: `"${stood}" The next one is short.`, fix: "join them", severity: "blocking", basis: "revision" },
      { rule: "R13", owner: "author", where: "Results", quote: `${stood} (table S4 gives 28.1)`, fix: "report 28.1", severity: "blocking", basis: "error" },
      { rule: "W5", owner: "author", where: "Results", quote: "a sentence the revision added about the second contrast", fix: "cite the panel", severity: "blocking", basis: "revision" },
      { rule: "R5", owner: "author", where: "Methods", quote: "a coined code with no basis given", fix: "define it", severity: "blocking" },
    ],
    figures: [
      { figure_id: "f1", verdict: "partly", violations: [{ rule: "F4", owner: "illustrator", quote: "an empty corner", fix: "fill it", severity: "blocking", basis: "revision" }] },
      { figure_id: "f2", verdict: "partly", violations: [{ rule: "R18", owner: "illustrator", quote: "no key", fix: "add a key", severity: "blocking", basis: "revision" }] },
    ],
  };
  const rules = (item) => item.reasons.map((reason) => reason.replace(/ \(.*$/, ""));
  review(root, "followup-gatekeeper-3", renderedPaperHash(paper, paperPath), findings, scoped("revision"));
  const revision = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.deepEqual(rules(revision.items[0]), ["R13", "W5", "R5"],
    "a missed finding and one on a passage that stood are minor; an error, a changed passage and an unclassified one hold");
  assert.deepEqual(rules(revision.items[1]), ["R18"], "Figure f1 is the image the last review saw; f2 was redrawn");
  assert.equal(revision.review.filed_minor_by_scope, 3);
  assert.equal(revision.review.minor_count, 3);
  assert.deepEqual(revision.review.round, { number: 3, target: 20, scope: "revision" });
  assert.equal(revision.suggestions.author.length, 2, "what is filed as minor still reaches its writer");
  assert.match(revision.suggestions.illustrator[0], /F4/);
  // The same findings from a complete review all hold.
  review(root, "followup-gatekeeper-3", renderedPaperHash(paper, paperPath), findings, scoped("complete"));
  const complete = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  assert.deepEqual(rules(complete.items[0]), ["W8", "R27", "R13", "W5", "R5"]);
  assert.deepEqual(rules(complete.items[1]), ["F4", "R18"]);
});

test("a finding two reviews left open comes back as the exact replacement, or is filed as minor", () => {
  const { root, paper, paperPath } = lab();
  const previous = [
    { id: "P1", rule: "R27", owner: "author", where: "Methods", quote: "short sentences", fix: "join related sentences", rounds_open: 2 },
    { id: "P2", rule: "W6", owner: "author", where: "Methods", quote: "two calculations", fix: "name each", rounds_open: 3 },
    { id: "P3", rule: "R5", owner: "author", where: "Methods", quote: "a code", fix: "define it", rounds_open: 1 },
    { id: "P4", rule: "R18", owner: "illustrator", where: "f1", quote: "no key", fix: "add a key", rounds_open: 2 },
  ];
  const replacement = "Replace \"All pairs were used. The interval used 46.\" with \"All 48 pairs determined when sampling ended; the interval uses the 46 eligible pairs.\"";
  review(root, "followup-gatekeeper-4", renderedPaperHash(paper, paperPath), {
    verdict: "fail", violations: [], figures: [],
    prior_checks: [
      { id: "P1", status: "unfixed", severity: "blocking" },
      { id: "P2", status: "unfixed", severity: "blocking", replacement },
      { id: "P3", status: "unfixed", severity: "blocking" },
    ],
  }, { request: { previous_violations: previous } });
  const assessment = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  const [text, figures] = assessment.items;
  assert.equal(text.reasons.length, 2);
  assert.equal(text.reasons[0], "[left open by 3 reviews: make the reviewer's replacement as it is written, or say in your reply why it would make the paper wrong] "
    + `W6 (Methods): two calculations -- fix: ${replacement}`);
  assert.match(text.reasons[1], /^\[unfixed from the previous review\] R5 /, "open once: carried as it was");
  assert.deepEqual(figures.reasons, ["[unfixed from the previous review] R18 (f1): no key -- fix: add a key"],
    "a contested finding the reviewer did not check stays open");
  assert.equal(assessment.review.filed_minor_contested, 1);
  assert.equal(assessment.review.contested_with_replacement, 1);
  assert.match(assessment.suggestions.author.join("\n"), /R27 \(Methods\)/, "the one with no replacement goes to the author as a suggestion");
  // The next review is handed the replacement in full and the count carried on.
  fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), "a new render");
  const next = guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).actions[0].guide_review_request;
  assert.deepEqual(next.previous_violations.map((item) => [item.rule, item.rounds_open]), [["W6", 4], ["R5", 2], ["R18", 3]]);
  assert.equal(next.previous_violations[0].fix, replacement);
});

// OWNER DECISION 2026-12-04: the AI-use statement says that the paper was
// produced by the autoresearchlab harness with minimal human intervention and
// gives the harness's public repository (writing guide R26).
//
// MEASURED ON cycle-a-20260919, 2026-12-04: the paper printed
// "Generative AI assisted with editorial work. The authors inspected the
// manuscript" on a study the harness's lanes produced end to end, as the
// guide's rule then asked.
test("the AI-use statement names the harness that produced the paper and gives its repository", () => {
  const { aiUseStatementReasons } = require("../src/reporting/document_reviews/guide_checks");
  const { HARNESS_REPOSITORY_URL } = require("../src/policy/provenance");
  const { AI_USE_DISCLOSURE } = require("./helpers/ai_use");
  assert.equal(HARNESS_REPOSITORY_URL, "https://github.com/TaewiKim/autoresearchlab");
  assert.match(aiUseStatementReasons({})[0], /^R26 \(owner decision 2026-12-04\): the paper carries no AI-use statement/);
  const old = aiUseStatementReasons({ ai_use_disclosure: {
    writing: "Generative AI assisted with editorial work. The authors inspected the manuscript.",
    code: "Generative AI assisted with parts of the analysis code.",
  } });
  assert.equal(old.length, 2);
  assert.match(old[0], /does not name the autoresearchlab harness/);
  assert.match(old[1], /does not give the harness's public repository, https:\/\/github\.com\/TaewiKim\/autoresearchlab, in full/);
  assert.deepEqual(aiUseStatementReasons({ ai_use_disclosure: AI_USE_DISCLOSURE }), []);
  // The statement the author wrote as a section is the one read, and a name
  // without the address is half of it.
  const section = (text) => ({ ai_use_disclosure: AI_USE_DISCLOSURE, authored_sections: [{ heading: "AI Use Disclosure", text }] });
  assert.deepEqual(aiUseStatementReasons(section(AI_USE_DISCLOSURE.writing)), []);
  assert.equal(aiUseStatementReasons(section("Generative AI assisted with editorial work.")).length, 2,
    "the section is what is printed, whatever the fields beside it say");
  assert.equal(aiUseStatementReasons({ authored_sections: [{ heading: "AI Use Disclosure", text: "Written by agents in the autoresearchlab harness." }] }).length, 1);
});
