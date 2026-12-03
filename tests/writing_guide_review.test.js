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
});
