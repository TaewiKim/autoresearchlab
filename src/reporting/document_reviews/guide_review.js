"use strict";

// The writing guide, checked by an independent reviewer on the paper as it is
// rendered.
//
// OWNER DECISION 2026-12-02: guide compliance is part of the paper gate. MEASURED
// ON cycle-a-20260919, 2026-12-01/02: the author and illustrator lanes
// each received their part of the writing guide and read it (3 to 14 reads per
// lane), and the paper gate passed the manuscript at 92 while its PDF carried a
// "This section has not been written yet." Limitations heading, a figure-
// regeneration section listing absolute generator paths, three single-panel
// figures with internal ids for captions and no Figure 1 showing the problem.
// Nothing checked the guide after it was delivered: the mechanical checks
// (guide_checks.js) read the author's JSON fields, not the rendered paper, and
// most of the guide (R6, R7, R8, R20, R22, R28, section 8) is a judgement.
//
// So each paper revision gets one independent review (guide R14, section 8.8
// review 3, section 10): a gatekeeper with a fresh context reads the full guide,
// the rendered .tex and PDF, and every figure image, and returns each violation
// with its rule, where it is, and whose it is to fix. The review binds to the
// revision by a hash of what it read; a newer revision needs a new review, and
// no review is not a pass.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const GUIDE_PATH = "docs/writing-guide/how_to_write_a_paper_v15.md";
const REVIEW_ACTION = "writing_guide_review";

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

function figureImages(paper) {
  const fromFigures = asArray(paper?.figures).map((figure) => ({ id: figure?.id || null, path: figure?.path || null }));
  const fromPanels = asArray(paper?.figure_panels).map((panel) => ({ id: panel?.figure_id || null, path: panel?.image_path || null }));
  const seen = new Set();
  return [...fromFigures, ...fromPanels].filter((item) => {
    const key = String(item.path || "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// What the reviewer reads: the rendered .tex and every figure image. Hashing
// those, not the JSON, is what binds a verdict to the paper a reader would see.
function renderedPaperHash(paper, paperPath) {
  const hash = crypto.createHash("sha256");
  const texPath = String(paperPath || "").replace(/\.json$/i, ".tex");
  try {
    hash.update(fs.readFileSync(texPath));
  } catch {
    hash.update(JSON.stringify(paper || {}));
  }
  for (const image of figureImages(paper)) {
    try {
      hash.update(fs.readFileSync(path.resolve(String(image.path))));
    } catch {
      hash.update(`missing:${image.path}`);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

function texSha256(paperPath) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(String(paperPath || "").replace(/\.json$/i, ".tex"))).digest("hex");
  } catch {
    return null;
  }
}

function guideReviewRequest({ paper, paperPath }) {
  const jsonPath = String(paperPath || "");
  const pdfPath = jsonPath.replace(/\.json$/i, ".pdf");
  return {
    request_id: "writing_guide_compliance",
    paper_hash: renderedPaperHash(paper, paperPath),
    tex_sha256: texSha256(paperPath),
    guide_path: GUIDE_PATH,
    paper_json_path: jsonPath || null,
    paper_tex_path: jsonPath ? jsonPath.replace(/\.json$/i, ".tex") : null,
    paper_pdf_path: jsonPath && fs.existsSync(pdfPath) ? pdfPath : null,
    target_venue: paper?.target_venue?.name || null,
    figure_images: figureImages(paper),
  };
}

// The newest completed review of exactly this rendered revision.
// MEASURED 2026-12-02: the first review (Gatekeeper 2299) found 22 text and 13
// figure violations and could not return them -- the gatekeeper's response
// schema has no slot for guide_review -- so it wrote them to guide-review.json
// in its lane. Its plan also lacked the request, so it bound itself by the
// SHA-256 of the .tex it read. Both are read here: the lane file as well as the
// reply, and the reviewed .tex hash as well as the request hash.
function readGuideReview({ root, cycleId, paperHash, texSha = null, anyRevision = false }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  let names = [];
  try {
    names = fs.readdirSync(lanesDir).filter((name) => /gatekeeper-\d+(-recovery-\d+)?$/.test(name));
  } catch {
    return null;
  }
  const reviews = [];
  for (const name of names) {
    const dir = path.join(lanesDir, name);
    const plan = readJsonIfExists(path.join(dir, "role-plan.json"));
    if (plan?.action_type !== REVIEW_ACTION && plan?.requested_action_type !== REVIEW_ACTION) continue;
    const request = plan?.planner_metadata?.guide_review_request
      || plan?.planner_metadata?.review_action?.guide_review_request
      || null;
    const status = readJsonIfExists(path.join(dir, "final-status.json"));
    if (status?.status !== "completed") continue;
    const result = readJsonIfExists(path.join(dir, "result.json"));
    const laneFile = readJsonIfExists(path.join(dir, "guide-review.json"));
    const review = result?.extracted_json?.guide_review || result?.guide_review
      || laneFile?.guide_review || (laneFile?.verdict ? laneFile : null);
    if (!review || typeof review !== "object") continue;
    const boundByRequest = Boolean(request) && request.paper_hash === paperHash;
    const boundByFile = laneFile?.paper_hash === paperHash
      || (Boolean(texSha) && String(laneFile?.review_evidence?.tex_sha256 || "") === texSha);
    if (!anyRevision && !boundByRequest && !boundByFile) continue;
    let mtime = 0;
    try {
      mtime = fs.statSync(path.join(dir, "result.json")).mtimeMs;
    } catch {
      mtime = 0;
    }
    reviews.push({ lane_id: name, mtime, review });
  }
  reviews.sort((a, b) => b.mtime - a.mtime);
  return reviews[0] || null;
}

function violationText(item) {
  const rule = String(item?.rule || "guide").trim();
  const where = String(item?.where || "").trim();
  const quote = String(item?.quote || item?.text || "").trim();
  const fix = String(item?.fix || "").trim();
  return `${rule}${where ? ` (${where})` : ""}: ${quote.slice(0, 200)}${fix ? ` -- fix: ${fix.slice(0, 200)}` : ""}`;
}

function ownerOf(item) {
  const owner = String(item?.owner || "").toLowerCase();
  if (owner === "illustrator") return "illustrator";
  if (owner === "author") return "author";
  return /^R(7|8|9|15|16|18|20)\b|^F\d+|section 8|figure/i.test(`${item?.rule || ""} ${item?.where || ""}`)
    ? "illustrator"
    : "author";
}

// Rubric items for the paper gate, and the action that asks for the review
// when this revision has none. `writing_guide_figures` is the illustrator's
// (document_reviews/requests.js FIGURE_RUBRIC_ITEMS); the rest is the author's.
// The guide is the owner's and lives in the working tree only (it is not in the
// public export); without it there is nothing to review against, as the
// prompt clause that hands it to the writing lanes already assumes.
function guideAvailable(root) {
  return fs.existsSync(path.join(path.dirname(path.resolve(root)), GUIDE_PATH));
}

function guideReviewAssessment({ root, cycleId, paper, paperPath }) {
  if (!paper || !guideAvailable(root)) return { items: [], actions: [], request: null, review: null, pending_blocker: null };
  const request = guideReviewRequest({ paper, paperPath });
  const found = readGuideReview({ root, cycleId, paperHash: request.paper_hash, texSha: request.tex_sha256 });
  if (!found) {
    // Pending is a gate hold and a request for the review. It scores nothing of
    // its own: a zero on the figure item would send the illustrator to redraw
    // figures nobody has reviewed. What it does carry is below.
    const reason = `R14: no independent writing-guide review of this revision yet (rendered hash ${request.paper_hash}); no review is not a pass`;
    // MEASURED 2026-12-02: author-79 revised the paper while Gatekeeper 2299's
    // 35 findings on the previous render were still unread, so none of them
    // reached the author or the illustrator. While the current render waits for
    // its own review, the newest review of an earlier render is carried to them,
    // marked as such; the gate still holds for the current one.
    const earlier = readGuideReview({ root, cycleId, paperHash: request.paper_hash, anyRevision: true });
    const carried = earlier ? itemsFromReview(earlier, { earlier: true }) : null;
    return {
      request,
      review: carried ? carried.review : null,
      items: carried ? carried.items : [],
      pending_blocker: reason,
      actions: [{
        type: REVIEW_ACTION,
        priority: "critical",
        preferred_role: "gatekeeper",
        target_document: "paper",
        target_rubric: "writing_guide",
        required_for_gate: true,
        blocker_reasons: [reason],
        description:
          // The render hash is in the text so each revision's request is its own
          // task: the dispatcher's duplicate check reads role, source and text.
          `review render ${request.paper_hash} of the paper (${request.paper_tex_path}) and its figures against the owner's writing guide`
          + ` (${GUIDE_PATH}); report every violation with its rule, where it is, and whether the author or the illustrator fixes it`,
        guide_review_request: request,
      }],
    };
  }
  return { request, ...itemsFromReview(found), actions: [], pending_blocker: null };
}

// Rubric items from one review. `earlier` marks findings carried from the review
// of a previous render while the current one waits for its own review.
function itemsFromReview(found, { earlier = false } = {}) {
  const review = found.review;
  const violations = asArray(review.violations).slice();
  for (const figure of asArray(review.figures)) {
    for (const item of asArray(figure?.violations)) {
      violations.push({ ...(typeof item === "object" ? item : { quote: String(item) }), owner: "illustrator", where: figure?.figure_id || item?.where });
    }
    if (String(figure?.verdict || "").toLowerCase() !== "yes" && !asArray(figure?.violations).length) {
      violations.push({ rule: "section 8.8", owner: "illustrator", where: figure?.figure_id, quote: `figures-only verdict "${figure?.verdict || "none"}"` });
    }
  }
  const failedWithoutReasons = String(review.verdict || "").toLowerCase() !== "pass" && violations.length === 0;
  const prefix = earlier ? `[review of an earlier render, ${found.lane_id}] ` : "";
  const byOwner = (owner) => violations.filter((item) => ownerOf(item) === owner).map((item) => prefix + violationText(item));
  const score = (reasons) => (reasons.length ? Math.max(0, 100 - reasons.length * 10) : failedWithoutReasons ? 60 : 100);
  const text = byOwner("author");
  const figures = byOwner("illustrator");
  return {
    review: { lane_id: found.lane_id, verdict: review.verdict || null, violation_count: violations.length, earlier_render: earlier },
    items: [
      {
        name: "writing_guide_text",
        score: score(text),
        reasons: failedWithoutReasons && !text.length ? [`${prefix}the writing-guide review failed this revision without naming a violation`] : text,
        applicable: true,
      },
      { name: "writing_guide_figures", score: score(figures), reasons: figures, applicable: true },
    ],
  };
}

module.exports = { guideAvailable, guideReviewAssessment, guideReviewRequest, readGuideReview, renderedPaperHash, REVIEW_ACTION, GUIDE_PATH };
