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

function review(root, lane, paperHash, guideReview) {
  const dir = path.join(root, "lanes", "c", lane);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({
    action_type: "writing_guide_review",
    planner_metadata: { review_action: { guide_review_request: { paper_hash: paperHash } } },
  }));
  fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: "completed" }));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: { guide_review: guideReview } }));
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
