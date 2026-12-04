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
const { spawnSync } = require("child_process");
const { panelEvidence } = require("./figure_build");
const { REVIEW_ROUND_TARGETS } = require("../../policy/review_rounds");

const GUIDE_PATH = "docs/writing-guide/how_to_write_a_paper_v15.md";
// OWNER DECISION 2026-12-03: writing and figures that would not carry the paper
// past its first reading hold it. The harness's own presentation standard
// defines that bar (first-reading tests G1 to G6, writing W1 to W9, figures F1
// to F10, each scored 1 to 5 with 4 the bar), and the same independent reviewer
// judges it on the same render. MEASURED ON cycle-a-20260919,
// 2026-12-03: the reviewer gave all four figures of paper v0215 "yes" and
// the three composites of followup-illustrator-218 passed every layout check;
// the owner judged both sets far under the bar. Nothing the reviewer was
// given defined a level of craft.
const PRESENTATION_STANDARD_PATH = "docs/presentation-standard.md";
const PRESENTATION_BAR = 4;
const REVIEW_ACTION = "writing_guide_review";
// OWNER DECISION 2026-12-04: the paper gate is to be passed within about twenty
// reviews (policy/review_rounds.js), by reviews that each move the paper.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 10:04 to 12-04 02:26, the
// seventeen reviews of the paper after its full draft: the open findings fell
// from 7 to 2 in nine reviews and then stayed at 2 to 4 for eight more. Each of
// those eight found the previous findings fixed and named new ones in passages
// its predecessors had read and passed (a quotation mark, a pointer sentence,
// two sentences to join), and R27, "join related sentences", was named in every
// one of the seventeen on a different pair of sentences each time.
//
// So a review has a scope. The first review of a paper, and the first under a
// changed standard, is complete: everything that holds the paper is named then.
// A later review rules on what was left open, and holds the paper for something
// new only where the revision put it there or where the paper states something
// its evidence does not support; what it merely notices in a passage or figure
// that stood in the render already reviewed is filed as minor and goes to the
// writers as a suggestion. A finding the writers were handed twice and the
// reviewer still finds unfixed comes back as the exact replacement, or it is
// filed as minor too: a finding nobody can state as a change is not one the
// writers can close.
//
// Bump when the reviewer's contract changes what holds a paper: the next review
// of every paper is then complete once.
const REVIEW_CONTRACT_VERSION = 1;
// How many reviews may leave a finding open before the reviewer has to state
// its fix as the exact replacement.
const CONTESTED_ROUNDS = 2;
// The shortest quoted passage that identifies a passage of the previous render
// (letters and digits only).
const UNCHANGED_QUOTE_MIN = 40;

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

// Bind verdicts to the printed paper and its submitted review inputs.
function renderedPaperHash(paper, paperPath) {
  if (paper?.render_manifest) {
    const archiveDigest = paper.reproduction_archive?.sha256;
    const pageLimit = paper.target_venue?.format?.body_page_limit;
    // An archive or venue declaration can change without changing the PDF.
    const inputs = archiveDigest || pageLimit !== undefined
      ? { manifest: paper.render_manifest, reproduction_archive_sha256: archiveDigest, body_page_limit: pageLimit }
      : paper.render_manifest;
    return sha256(JSON.stringify(inputs));
  }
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
  return fileSha256(String(paperPath || "").replace(/\.json$/i, ".tex"));
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function fileSha256(filePath) {
  try {
    return sha256(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

function renderAssetPath(paperPath, reference) {
  return typeof reference === "string" && /^figure-assets\/[a-f0-9]{64}(?:\.[a-z0-9]+)?$/.test(reference)
    ? path.join(path.dirname(paperPath), reference) : null;
}

function reviewBundlePath(root, cycleId, paperHash) {
  return path.join(root, "papers", "guide-reviews", cycleId, paperHash);
}

function renderMatchesFiles(paper, paperPath) {
  const manifest = paper.render_manifest;
  return Boolean(manifest?.tex_sha256)
    && manifest.tex_sha256 === texSha256(paperPath)
    && (!manifest.pdf_sha256 || manifest.pdf_sha256 === fileSha256(paper.paper_pdf_path))
    && Array.isArray(manifest.figure_images)
    && manifest.figure_images.every(({ path: image, sha256, tex_reference: reference, tex_vector: vector, vector_sha256: vectorSha }) => sha256
      && sha256 === fileSha256(image)
      && (reference === undefined || sha256 === fileSha256(renderAssetPath(paperPath, reference)))
      && (vector === undefined || (Boolean(vectorSha) && vectorSha === fileSha256(renderAssetPath(paperPath, vector)))));
}

// The pages of the compiled paper as images, so that a reviewer reads the
// paper as it prints (presentation standard, section 0.3 and tests G1 to G6).
// MEASURED ON cycle-a-20260919, 2026-12-03: the container held no
// PDF rasteriser, and a lane that wanted to see its page called a private
// library of another package through ctypes.
const PAGE_IMAGE_DPI = 144;
function pageImages(bundle) {
  const pdf = path.join(bundle, "paper.pdf");
  const dir = path.join(bundle, "pages");
  const list = () => {
    try {
      return fs.readdirSync(dir).filter((name) => /^page-\d+\.png$/.test(name)).sort().map((name) => path.join(dir, name));
    } catch {
      return [];
    }
  };
  if (!fs.existsSync(pdf)) return [];
  if (fs.existsSync(dir)) return list();
  let staged;
  try {
    staged = fs.mkdtempSync(path.join(bundle, ".pages-"));
    const done = spawnSync("pdftoppm", ["-r", String(PAGE_IMAGE_DPI), "-png", pdf, path.join(staged, "page")],
      { timeout: 120_000, windowsHide: true, stdio: "ignore" });
    // No rasteriser on this machine: the reviewer opens the PDF itself.
    if (done.error || done.status !== 0) return [];
    try {
      fs.renameSync(staged, dir);
    } catch (error) {
      if (!fs.existsSync(dir)) throw error;
    }
  } catch {
    return [];
  } finally {
    if (staged) fs.rmSync(staged, { recursive: true, force: true });
  }
  return list();
}

// MEASURED ON cycle-a-20260919, 2026-12-02: Gatekeeper 2305 opened
// v0215 after it had been overwritten. Its TeX and embedded panels belonged
// to another render. Publish one read-only-by-contract bundle per render so
// a dispatched lane's input paths keep naming the bytes in its request.
function snapshotGuideRequest({ root, cycleId, paper, paperPath }) {
  const manifest = paper.render_manifest;
  if (!renderMatchesFiles(paper, paperPath)) return null;
  const archive = paper.reproduction_archive;
  const paperHash = renderedPaperHash(paper, paperPath);
  const bundle = reviewBundlePath(root, cycleId, paperHash);
  const parent = path.dirname(bundle);
  const files = [["paper.tex", paperPath.replace(/\.json$/i, ".tex"), manifest.tex_sha256]];
  if (manifest.pdf_sha256) files.push(["paper.pdf", paper.paper_pdf_path, manifest.pdf_sha256]);
  if (archive) files.push(["reproduction.zip", archive.path, archive.sha256]);
  const figureImages = manifest.figure_images.map(({ id, path: image, sha256, tex_reference: reference, tex_vector: vector, vector_sha256: vectorSha }, index) => {
    const name = reference || `figure-${index + 1}${path.extname(image)}`;
    files.push([name, reference ? renderAssetPath(paperPath, reference) : image, sha256]);
    // The vector file the paper includes travels with the bundle's .tex.
    if (vector) files.push([vector, renderAssetPath(paperPath, vector), vectorSha]);
    // What the figure kit counted in each panel (the values its marks show,
    // the numbers printed on it): the reviewer scores density with it.
    const panels = panelEvidence({ path: image });
    return { id, path: path.join(bundle, name), embedded_path: image, sha256,
      ...(reference && { tex_reference: reference }),
      ...(vector && { vector_path: path.join(bundle, vector) }),
      ...(panels && { panels }) };
  });
  if (!fs.existsSync(bundle)) {
    fs.mkdirSync(parent, { recursive: true });
    const staged = fs.mkdtempSync(path.join(parent, ".staged-"));
    try {
      for (const [name, source, digest] of files) {
        const bytes = fs.readFileSync(source);
        if (sha256(bytes) !== digest) return null;
        const target = path.join(staged, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      fs.writeFileSync(path.join(staged, "paper.json"), JSON.stringify(paper));
      try {
        fs.renameSync(staged, bundle);
      } catch (error) {
        if (!fs.existsSync(bundle)) throw error;
      }
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    } finally {
      fs.rmSync(staged, { recursive: true, force: true });
    }
  }
  if (!files.every(([name, , digest]) => fileSha256(path.join(bundle, name)) === digest)) return null;
  const pages = pageImages(bundle);
  return {
    request_id: "writing_guide_compliance",
    bundle_version: 1,
    paper_hash: paperHash,
    tex_sha256: manifest.tex_sha256,
    pdf_sha256: manifest.pdf_sha256,
    ...reviewStandards(root),
    paper_json_path: path.join(bundle, "paper.json"),
    paper_tex_path: path.join(bundle, "paper.tex"),
    paper_pdf_path: manifest.pdf_sha256 ? path.join(bundle, "paper.pdf") : null,
    target_venue: paper?.target_venue?.name || null,
    figure_images: figureImages,
    ...(archive && { reproduction_archive: { path: path.join(bundle, "reproduction.zip"), sha256: archive.sha256 } }),
    ...(pages.length && { page_images: pages }),
  };
}

function guideReviewRequest({ root, cycleId, paper, paperPath }) {
  if (paper?.render_manifest) return snapshotGuideRequest({ root, cycleId, paper, paperPath });
  const jsonPath = String(paperPath || "");
  const pdfPath = jsonPath.replace(/\.json$/i, ".pdf");
  return {
    request_id: "writing_guide_compliance",
    paper_hash: renderedPaperHash(paper, paperPath),
    tex_sha256: texSha256(paperPath),
    ...reviewStandards(root),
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
// Every completed writing-guide review of the cycle whose lane read the files
// it was asked to read. One pass over the lanes serves every question asked of
// them in one build of the paper review (a role plan is 260 KB).
function completedGuideReviews({ root, cycleId }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  let names = [];
  try {
    names = fs.readdirSync(lanesDir).filter((name) => /gatekeeper-\d+(-recovery-\d+)?$/.test(name));
  } catch {
    return [];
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
    let launched = 0;
    try {
      launched = fs.statSync(path.join(dir, "lane-contract.json")).mtimeMs;
    } catch {
      launched = 0;
    }
    const result = readJsonIfExists(path.join(dir, "result.json"));
    const laneFile = readJsonIfExists(path.join(dir, "guide-review.json"));
    const observed = laneFile?.review_evidence;
    if (request?.tex_sha256 && observed?.tex_sha256 && request.tex_sha256 !== observed.tex_sha256) continue;
    if (request?.bundle_version === 1) {
      if (laneFile?.paper_hash !== request.paper_hash || observed?.tex_sha256 !== request.tex_sha256
          || observed?.pdf_sha256 !== request.pdf_sha256
          || !Array.isArray(request.figure_images)
          || JSON.stringify(observed?.figure_sha256) !== JSON.stringify(request.figure_images.map((image) => image.sha256))) continue;
      if (!observedArchiveMatches(request, observed)) continue;
    }
    const review = request?.bundle_version === 1 ? laneFile?.guide_review
      : result?.extracted_json?.guide_review || result?.guide_review
        || laneFile?.guide_review || (laneFile?.verdict ? laneFile : null);
    if (!review || typeof review !== "object") continue;
    let mtime = 0;
    try {
      mtime = fs.statSync(path.join(dir, "result.json")).mtimeMs;
    } catch {
      mtime = 0;
    }
    const render = request?.paper_hash || laneFile?.paper_hash || observed?.tex_sha256 || name;
    reviews.push({ lane_id: name, mtime, launched, review, request, render, lane_file: laneFile });
  }
  return reviews;
}

function readGuideReview({
  root, cycleId, paperHash, texSha = null, bundleVersion = null, anyRevision = false, launchedAfterMs = null,
  // The review of this render has to have been asked to judge the presentation.
  presentation = false,
  // The cycle's completed reviews, when the caller has already listed them.
  completed = null,
}) {
  const reviews = [];
  for (const item of completed || completedGuideReviews({ root, cycleId })) {
    const { request, lane_file: laneFile } = item;
    // A reviewer launched before the paper was rewritten read another paper
    // (document_reviews/writing_rounds.js).
    if (launchedAfterMs != null && item.launched < launchedAfterMs) continue;
    if (request?.bundle_version !== 1 && bundleVersion && !anyRevision) continue;
    // A review made before the standard existed did not judge the render's
    // presentation; its findings are still carried to the writers (anyRevision).
    if (presentation && !anyRevision && !request?.presentation_standard_path) continue;
    const boundByRequest = Boolean(request) && request.paper_hash === paperHash;
    const boundByFile = laneFile?.paper_hash === paperHash
      || (Boolean(texSha) && String(laneFile?.review_evidence?.tex_sha256 || "") === texSha);
    if (!anyRevision && !boundByRequest && (request?.bundle_version === 1 || !boundByFile)) continue;
    reviews.push({ lane_id: item.lane_id, mtime: item.mtime, review: item.review, request, render: item.render });
  }
  reviews.sort((a, b) => b.mtime - a.mtime);
  if (!reviews.length) return null;
  // The first review of a render stands. MEASURED 2026-12-03: one render was
  // reviewed twice within ten minutes (Gatekeepers 2383 and 2384: 63 findings,
  // then 40), and the paper's blockers changed without the paper changing.
  const sameRender = reviews.filter((item) => item.render === reviews[0].render);
  return sameRender[sameRender.length - 1];
}

function observedArchiveMatches(request, observed) {
  const archive = request?.reproduction_archive;
  return !archive || (Boolean(archive.sha256) && observed?.reproduction_archive_sha256 === archive.sha256);
}

function violationText(item) {
  const rule = String(item?.rule || "guide").trim();
  const where = String(item?.where || "").trim();
  const quote = String(item?.quote || item?.text || "").trim();
  const fix = String(item?.fix || "").trim();
  // The exact replacement of a contested finding is the finding: all of it.
  const fixLength = item?.contested ? CONTESTED_FIX_LENGTH : 200;
  return `${rule}${where ? ` (${where})` : ""}: ${quote.slice(0, 200)}${fix ? ` -- fix: ${fix.slice(0, fixLength)}` : ""}`;
}

function ownerOf(item, fallback) {
  const owner = String(item?.owner || "").toLowerCase();
  if (owner === "illustrator") return "illustrator";
  if (owner === "author") return "author";
  if (fallback) return fallback;
  if (/^W\d+\b/i.test(String(item?.rule || ""))) return "author";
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

// The presentation standard ships with the harness, so a tree without the
// owner's guide still has a standard to review against.
function presentationStandardAvailable(root) {
  return fs.existsSync(path.join(path.dirname(path.resolve(root)), PRESENTATION_STANDARD_PATH));
}

// What a review judges by: the owner's guide, the presentation standard and
// the reviewer's contract. A review under another digest judged by other rules.
function standardsDigest(root) {
  const base = path.dirname(path.resolve(root));
  const hash = crypto.createHash("sha256").update(`review-contract:${REVIEW_CONTRACT_VERSION}`);
  for (const file of [GUIDE_PATH, PRESENTATION_STANDARD_PATH]) {
    try {
      hash.update(fs.readFileSync(path.join(base, file)));
    } catch {
      hash.update(`absent:${file}`);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

// Which review of the paper this one is, and what it is asked to do.
function reviewRound({ root, completed, request, previous, sinceMs }) {
  const standards = standardsDigest(root);
  const reviewed = new Set(completed
    .filter((item) => sinceMs == null || item.launched >= sinceMs)
    .map((item) => item.render));
  reviewed.delete(request.paper_hash);
  const round = {
    number: reviewed.size + 1,
    target: REVIEW_ROUND_TARGETS.paper_gate,
    // Complete: the first review of this paper, or the first by this standard.
    scope: previous && previous.request?.standards_digest === standards ? "revision" : "complete",
  };
  const render = previous?.request?.paper_tex_path ? {
    lane_id: previous.lane_id,
    paper_hash: previous.request.paper_hash || null,
    paper_tex_path: previous.request.paper_tex_path,
    figure_sha256: Object.fromEntries(asArray(previous.request.figure_images)
      .filter((image) => image?.id != null && image?.sha256)
      .map((image) => [String(image.id), image.sha256])),
  } : null;
  return { standards_digest: standards, review_round: round, ...(render && { previous_render: render }) };
}

function reviewStandards(root) {
  return {
    guide_path: guideAvailable(root) ? GUIDE_PATH : null,
    ...(presentationStandardAvailable(root) ? { presentation_standard_path: PRESENTATION_STANDARD_PATH } : {}),
  };
}

function guideReviewAssessment({ root, cycleId, paper, paperPath, freshSinceMs = null, findingsSinceMs = freshSinceMs }) {
  if (!paper || !(guideAvailable(root) || presentationStandardAvailable(root))) {
    return { items: [], actions: [], request: null, review: null, pending_blocker: null, available: false, round_anchor_ms: null };
  }
  const request = guideReviewRequest({ root, cycleId, paper, paperPath });
  const completed = completedGuideReviews({ root, cycleId });
  // The newest review of any render, among those of the paper as it now stands.
  const previous = readGuideReview({
    root, cycleId, paperHash: request?.paper_hash || "", anyRevision: true, launchedAfterMs: freshSinceMs, completed,
  });
  const base = { available: true, round_anchor_ms: previous ? previous.mtime : null };
  if (request) {
    // OWNER DECISION 2026-12-03: the reviewer checks the previous review's
    // blocking findings one by one, and only new blocking findings are added.
    const findings = previous || (findingsSinceMs < freshSinceMs && readGuideReview({
      root, cycleId, paperHash: request.paper_hash, anyRevision: true, launchedAfterMs: findingsSinceMs, completed,
    }));
    if (findings) {
      request.previous_review_lane = findings.lane_id;
      request.previous_violations = outstandingFindings(findings).slice(0, MAX_PREVIOUS_VIOLATIONS).map((item, index) => ({
        id: `P${index + 1}`,
        rule: String(item.rule || "guide").slice(0, 80),
        owner: ownerOf(item),
        where: String(item.where || "").slice(0, 200),
        quote: String(item.quote || item.text || "").slice(0, 300),
        fix: String(item.fix || "").slice(0, item.contested ? CONTESTED_FIX_LENGTH : 300),
        // How many reviews have left it open, this one's predecessor included.
        rounds_open: (Number(item.rounds_open) || 0) + 1,
      }));
    }
    Object.assign(request, reviewRound({
      root, completed, request, previous: findings || null, sinceMs: findingsSinceMs ?? freshSinceMs,
    }));
    base.review_round = request.review_round;
  }
  if (!request) return {
    ...base, items: [], actions: [], request: null, review: null,
    pending_blocker: "R14: the published TeX, PDF, embedded figures or reproduction archive differ from the review inputs",
  };
  const found = readGuideReview({
    root, cycleId, paperHash: request.paper_hash, texSha: request.tex_sha256, bundleVersion: request.bundle_version,
    launchedAfterMs: freshSinceMs, presentation: Boolean(request.presentation_standard_path), completed,
  });
  // The reviews this paper has had: the renders reviewed, this one included
  // once its own review is in.
  base.reviews_done = request.review_round.number - (found ? 0 : 1);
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
    const earlier = previous;
    const carried = earlier ? itemsFromReview(earlier, { earlier: true }) : null;
    return {
      ...base,
      request,
      review: carried ? carried.review : null,
      items: carried ? carried.items : [],
      suggestions: carried ? carried.suggestions : null,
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
          `review render ${request.paper_hash} of the paper (${request.paper_tex_path}) and its figures against ${
            [request.guide_path && `the owner's writing guide (${GUIDE_PATH})`,
              request.presentation_standard_path && `the presentation standard (${PRESENTATION_STANDARD_PATH})`]
              .filter(Boolean).join(" and ")
          }; report every violation with its rule, where it is, and whether the author or the illustrator fixes it`,
        guide_review_request: request,
      }],
    };
  }
  return { ...base, request, ...itemsFromReview(found), actions: [], pending_blocker: null };
}

const MAX_PREVIOUS_VIOLATIONS = 60;
const CONTESTED_FIX_LENGTH = 900;

const isMinor = (item) => String(item?.severity || "").toLowerCase() === "minor";
const VERDICT_ALONE_RULE = "section 8.8";

const comparable = (text) => String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const previousTex = new Map();

function previousRenderText(request) {
  const file = request?.previous_render?.paper_tex_path;
  if (!file) return "";
  if (!previousTex.has(file)) {
    let text = "";
    try {
      text = comparable(fs.readFileSync(file, "utf8"));
    } catch {
      text = "";
    }
    if (previousTex.size >= 8) previousTex.clear();
    previousTex.set(file, text);
  }
  return previousTex.get(file);
}

// Whether what a finding cites stood as it is in the render the last review
// read: the same image for a finding on the artwork, the quoted passage for a
// finding on the text. Unknown is "changed": the finding then holds as named.
function stoodInPreviousRender(item, request) {
  const previous = request?.previous_render;
  if (!previous) return false;
  if (item?.figure_id != null && ownerOf(item, "illustrator") === "illustrator") {
    const before = previous.figure_sha256?.[String(item.figure_id)];
    const now = asArray(request.figure_images).find((image) => String(image?.id) === String(item.figure_id))?.sha256;
    return Boolean(before) && before === now;
  }
  // The longest stretch of the quote the reviewer copied, between its own
  // quotation marks and ellipses.
  const passage = String(item?.quote || item?.text || "").split(/[\u201c\u201d"]|\.{3}|\u2026/)
    .map(comparable).sort((a, b) => b.length - a.length)[0] || "";
  return passage.length >= UNCHANGED_QUOTE_MIN && previousRenderText(request).includes(passage);
}

// The severity a new finding has under the review's scope (see the note at
// REVIEW_CONTRACT_VERSION). A complete review's findings stand as named.
function scopedFinding(item, request) {
  if (request?.review_round?.scope !== "revision" || isMinor(item)) return item;
  const basis = String(item?.basis || "").toLowerCase();
  // What the evidence does not support holds the paper whenever it is found.
  if (basis === "error") return item;
  if (basis === "missed" || stoodInPreviousRender(item, request)) {
    return { ...item, severity: "minor", filed_minor: "stood_in_the_reviewed_render" };
  }
  return item;
}

// Every finding of one review, figure findings included, with its severity.
// A review written before severities existed marks nothing minor. `request` is
// the request the review answered: it carries the review's scope.
function reviewFindings(review, request = null) {
  const named = namedFindings(review).map((item) => scopedFinding(item, request));
  // A score under the bar holds the paper where the reviewer named nothing for
  // it; the reviewer's own scores are not a late finding.
  return named.concat(unnamedPresentationFindings(review, named));
}

function namedFindings(review) {
  const violations = asArray(review.violations).map((item) => (typeof item === "object" && item ? item : { quote: String(item) }));
  for (const figure of asArray(review.figures)) {
    const items = asArray(figure?.violations).map((item) => (typeof item === "object" && item ? item : { quote: String(item) }));
    // MEASURED ON cycle-a-20260919, 2026-12-04: Guide 2454 assigned
    // a caption correction to the author inside Figure 1's findings. Replacing
    // that owner sent Illustrator 228 to redraw the independently reviewed panel.
    for (const item of items) {
      violations.push({ ...item, owner: ownerOf(item, "illustrator"),
        where: item.where || figure?.figure_id, figure_id: figure?.figure_id });
    }
    if (String(figure?.verdict || "").toLowerCase() !== "yes" && !items.length) {
      violations.push({ rule: VERDICT_ALONE_RULE, owner: "illustrator", where: figure?.figure_id, quote: `figures-only verdict "${figure?.verdict || "none"}"` });
    }
  }
  return violations;
}

// The reviewer's own scores, read back: a failed first-reading test or a
// dimension under the bar holds the paper (presentation standard, section 5)
// also when the reviewer scored it and named no violation for it.
function presentationScores(review) {
  const presentation = review?.presentation;
  if (!presentation || typeof presentation !== "object") return null;
  const numbers = (scores) => Object.entries(scores && typeof scores === "object" ? scores : {})
    .map(([dimension, score]) => [String(dimension).toUpperCase(), Number(score)])
    .filter(([dimension, score]) => /^[WFG]\d+$/.test(dimension) && Number.isFinite(score) && score >= 1 && score <= 5);
  return {
    first_reading: asArray(presentation.first_reading)
      .filter((row) => row && /^G\d+$/i.test(String(row.test || "")))
      .map((row) => ({ test: String(row.test).toUpperCase(), passed: row.passed === true })),
    writing: numbers(presentation.writing),
    figures: asArray(presentation.figures).map((figure) => ({
      figure_id: String(figure?.figure_id || ""), scores: numbers(figure?.scores),
    })),
    set: numbers(presentation.set),
  };
}

function unnamedPresentationFindings(review, named) {
  const scores = presentationScores(review);
  if (!scores) return [];
  const names = (rule, where) => named.some((item) =>
    String(item?.rule || "").toUpperCase().split(/[^A-Z0-9]+/).includes(rule)
    && (!where || (item?.figure_id != null
      ? String(item.figure_id) === where : String(item?.where || "").includes(where))));
  const under = (score) => `scored ${score} of 5; the bar is ${PRESENTATION_BAR}`;
  const findings = [];
  for (const { test, passed } of scores.first_reading) {
    if (!passed && !names(test)) findings.push({ rule: test, owner: "author", where: "first reading", quote: "the first-reading test was not passed" });
  }
  for (const [dimension, score] of scores.writing) {
    if (score < PRESENTATION_BAR && !names(dimension)) findings.push({ rule: dimension, owner: "author", where: "writing", quote: under(score) });
  }
  for (const figure of scores.figures) {
    for (const [dimension, score] of figure.scores) {
      if (score < PRESENTATION_BAR && !names(dimension, figure.figure_id)) {
        findings.push({ rule: dimension, owner: "illustrator", where: figure.figure_id, quote: under(score) });
      }
    }
  }
  for (const [dimension, score] of scores.set) {
    if (score < PRESENTATION_BAR && !names(dimension)) findings.push({ rule: dimension, owner: "illustrator", where: "the figure set", quote: under(score) });
  }
  return findings;
}

// The blocking findings a review leaves open: its new blocking violations and
// every previous finding it did not find fixed. A previous finding it did not
// check stays open -- the reviewer was handed each one to check.
// MEASURED ON cycle-a-20260919, 2026-12-02/03: forty reviews in ten
// hours each found 35 to 85 violations, two reviews of one render differed by
// 21, and every review scored both guide items at 0: each reviewer re-read the
// paper from scratch and named whatever it noticed, so no revision could pass.
//
// A figure's verdict alone ("section 8.8: figures-only verdict ...") is not
// carried: reviewFindings states it again for a figure the review still does
// not pass and names no reason for, and where the review names the reasons
// they are the finding.
// MEASURED ON cycle-a-20260919, 2026-12-03: Review 2431 gave Figure
// 1 "partly" with no finding. Reviews 2434 and 2438 each named one (F4, then a
// caption sentence, F9), and the verdict of 2431 went to the illustrator with
// them as "[unfixed from the previous review] section 8.8 (1): figures-only
// verdict "partly"". Illustrator 225, sent the caption sentence and that
// line, drew panel 1c again from another design.
const isVerdictAlone = (item) => item?.rule === VERDICT_ALONE_RULE && /^figures-only verdict /.test(String(item?.quote || ""));

function outstandingFindings(found) {
  const open = reviewFindings(found.review, found.request).filter((item) => !isMinor(item));
  return open.concat(carriedFindings(found).open);
}

// The previous findings a review leaves open, and those it settles as minor.
//
// A finding that two reviews have already left open is contested: the writers
// answered it twice and the reviewer still reads the same problem. The reviewer
// then states the fix as the exact replacement (prior_checks[].replacement),
// which goes to the writer in place of the description, or the finding is filed
// as minor. A contested finding the reviewer did not check at all stays open.
function carriedFindings(found) {
  const open = [];
  const settled = [];
  // A review with no prior_checks at all was not written under the checking
  // contract: it read the whole paper and named what it found, and its verdict
  // stands on that.
  if (!Array.isArray(found.review.prior_checks)) return { open, settled };
  const checks = new Map(asArray(found.review.prior_checks).filter((check) => check?.id).map((check) => [String(check.id), check]));
  for (const previous of asArray(found.request?.previous_violations)) {
    const check = checks.get(String(previous.id));
    if (String(check?.status || "").toLowerCase() === "fixed" || isMinor(check) || isVerdictAlone(previous)) continue;
    if (!check || !(Number(previous.rounds_open) >= CONTESTED_ROUNDS)) {
      open.push({ ...previous, carried: true });
      continue;
    }
    const replacement = String(check.replacement || "").trim();
    if (replacement.length >= 12) open.push({ ...previous, carried: true, contested: true, fix: replacement });
    else settled.push({ ...previous, severity: "minor", filed_minor: "contested_without_a_replacement" });
  }
  return { open, settled };
}

// Rubric items from one review: only blocking findings count against the paper;
// minor ones are counted in the review summary for the writers to take or leave.
// `earlier` marks findings carried from the review of a previous render while
// the current one waits for its own review.
function itemsFromReview(found, { earlier = false } = {}) {
  const review = found.review;
  const all = reviewFindings(review, found.request);
  const violations = outstandingFindings(found);
  const settled = carriedFindings(found).settled;
  const minor = all.filter(isMinor).concat(settled);
  const failedWithoutReasons = String(review.verdict || "").toLowerCase() !== "pass" && all.length === 0
    && !asArray(found.request?.previous_violations).length;
  const prefix = earlier ? `[review of an earlier render, ${found.lane_id}] ` : "";
  const byOwner = (owner) => violations.filter((item) => ownerOf(item) === owner)
    .map((item) => prefix + (item.contested
      ? `[left open by ${item.rounds_open} reviews: make the reviewer's replacement as it is written, or say in your reply why it would make the paper wrong] `
      : item.carried ? "[unfixed from the previous review] " : "") + violationText(item));
  const score = (reasons) => (reasons.length ? Math.max(0, 100 - reasons.length * 10) : failedWithoutReasons ? 60 : 100);
  const text = byOwner("author");
  const figures = byOwner("illustrator");
  // "For the writers to take or leave" needs the writers to be told
  // (referee_review.js suggestionsOf has the measurement): each minor finding
  // rides with the round of the writer who would make it.
  const minorFor = (owner) => minor.filter((item) => ownerOf(item) === owner).slice(0, 20)
    .map((item) => `${prefix}writing-guide review, minor: ${violationText(item)}`);
  return {
    suggestions: { author: minorFor("author"), illustrator: minorFor("illustrator") },
    review: {
      lane_id: found.lane_id, verdict: review.verdict || null, violation_count: violations.length,
      blocking_count: violations.length, minor_count: minor.length,
      previous_checked: asArray(found.request?.previous_violations).length,
      previous_unfixed: violations.filter((item) => item.carried).length,
      // What this review was asked to do, and what its scope filed as minor.
      round: found.request?.review_round || null,
      contested_with_replacement: violations.filter((item) => item.contested).length,
      filed_minor_by_scope: all.filter((item) => item.filed_minor).length,
      filed_minor_contested: settled.length,
      minor: minor.slice(0, 20).map(violationText),
      earlier_render: earlier,
      // The scores as the reviewer gave them; null when the review judged no
      // presentation (it was made before the standard, or left it out).
      presentation: presentationScores(review),
    },
    items: [
      {
        name: "writing_guide_text",
        score: score(text),
        reasons: failedWithoutReasons && !text.length ? [`${prefix}the writing-guide review failed this revision without naming a violation`] : text,
        blocking: text.length > 0 || failedWithoutReasons,
        applicable: true,
      },
      { name: "writing_guide_figures", score: score(figures), reasons: figures, blocking: figures.length > 0, applicable: true },
    ],
  };
}

module.exports = {
  guideAvailable, guideReviewAssessment, guideReviewRequest, readGuideReview, renderedPaperHash,
  fileSha256, sha256, renderAssetPath, reviewBundlePath, renderMatchesFiles, REVIEW_ACTION, GUIDE_PATH,
  observedArchiveMatches, completedGuideReviews, standardsDigest, CONTESTED_ROUNDS, REVIEW_CONTRACT_VERSION,
  PRESENTATION_STANDARD_PATH, PRESENTATION_BAR, presentationStandardAvailable, presentationScores,
};
