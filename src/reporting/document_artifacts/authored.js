"use strict";

// The manuscript the author wrote, and the paper the gate reviews, were two
// different documents.
//
// `buildDocumentArtifacts` synthesizes a paper from the lead hypothesis and the
// evidence bundle: a template with fixed introduction and methods paragraphs. The
// author lane, meanwhile, writes a real manuscript into its own result.json --
// venue decision, abstract, sections, references, numbers manifest -- and the
// illustrator writes a figure set beside it. Neither ever reached `papers/`, so
// `buildPaperReview` read `paper_path: None`, scored 0, and recorded the blocker
// "no manuscript JSON artifact exists". On cycle-g-v89 that had been true for the
// whole cycle, and it is true for every cycle in this tree: the papers directory
// is empty.
//
// So a gate that cannot see the manuscript cannot review it, and the review I
// would otherwise do by hand has nowhere to live. This module carries the lanes'
// own output into the paper document, and records where each piece came from so
// the gate can tell authored content from template.

const fs = require("fs");
const path = require("path");
const { figureSourceTables } = require("../figure_sources");
const { fileSha256 } = require("../document_reviews/guide_review");
const { FULL_DRAFT_ACTION, FULL_FIGURE_SET_ACTION, writerLanes } = require("../document_reviews/writing_rounds");
const { zipMemberNames } = require("../../shared/zip_members");
const { laneTables } = require("./main_tables");

function asArray(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function readJsonIfExists(filePath) {
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    return null;
  }
}

// Lanes are named `<role>-NN`, and the ones the dispatcher opens later are
// `followup-<role>-NN`. Only the first shape was matched here, so every lane the
// gate itself asked for was invisible to the document builder: followup-author-02
// listed the sham that reproduced its own result, the paper still read "not
// stated", and the same blocker was raised again against a manuscript that had
// already answered it.
//
// The most recent completed lane of either shape owns the document.
function laneBelongsToRole(name, role) {
  return name === role || name.startsWith(`${role}-`) || name.startsWith(`followup-${role}-`);
}

function legacyIllustratorCitationAssignment(resultPath) {
  const plan = readJsonIfExists(path.join(path.dirname(resultPath), "role-plan.json"));
  const metadata = plan?.planner_metadata;
  const reasons = asArray(metadata?.blocker_reasons);
  // MEASURED ON cycle-a-20260919, 2026-12-01: Illustrator 28
  // was assigned only manuscript citations. Its two redrawn panels replaced
  // Illustrator 27's three and stranded Gatekeeper 2292's verification.
  // Older plans record the citation-only assignment as R27 (g) findings.
  return plan?.action_type === "figure_submission_discipline_followup"
    && metadata?.target_rubric === "figures_cited_and_reproducible"
    && reasons.length > 0
    && reasons.every((reason) => typeof reason === "string" && reason.startsWith("R27 (g): "));
}

// When the current lead was selected, or null when the cycle has no dated lead.
//
// MEASURED ON cycle-a-20260919, 2026-12-01: when the yaw-cut lead
// reached the writing stage, paper v0004 came out as "Matched Support Removal
// Changes Learned-Policy Versus Retrieval Discordance...", the manuscript
// followup-author-01 wrote on 2026-11-01 for a lead retired a month earlier,
// with no mention of yaw. Every author lane of the cycle was folded in, and the
// only completed one was about a different lead. A manuscript is the current
// lead's only when it was written after that lead was selected.
function currentLeadSelectedMs({ root, cycleId }) {
  const lead = readJsonIfExists(path.join(root, "state", `${cycleId}-lab-director-hypothesis.json`));
  const selected = Number(lead?.selected_at_epoch_ms);
  return Number.isFinite(selected) && selected > 0 ? selected : null;
}

function laneResultsOldestFirst({ root, cycleId, role, sinceMs = null }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  let entries = [];
  try {
    entries = fs.readdirSync(lanesDir);
  } catch (error) {
    return [];
  }
  return entries
    .filter((name) => laneBelongsToRole(name, role))
    .map((name) => path.join(lanesDir, name, "result.json"))
    .filter((filePath) => fs.existsSync(filePath))
    .map((filePath) => ({ filePath, mtime: fs.statSync(filePath).mtimeMs }))
    .filter((item) => sinceMs == null || item.mtime >= sinceMs)
    .sort((a, b) => a.mtime - b.mtime)
    .map(({ filePath }) => ({ path: filePath, result: readJsonIfExists(filePath) }))
    .filter((item) => item.result);
}

// A revision is a revision, not a replacement.
//
// The paper is rebuilt from the TEMPLATE on every pass and the authored content
// is overlaid, so whatever the newest lane did not supply falls back to
// boilerplate rather than to what the previous lane wrote. Followup author lanes
// answer one blocker at a time and return a partial manuscript, so once they
// became eligible to own the document, sixteen of them ground it down: the
// complete manuscript that had seven references and seven sections became one
// with none of either, and the sham declaration made in round two was gone by
// round three.
//
// Folding the lanes oldest-first reconstructs what the revisions add up to. A
// later lane overrides a field it actually supplied; everything it left alone
// keeps the last value some lane gave it.
//
// An empty array normally means "did not supply". `controls_that_reproduce_the_result`
// is the exception: there, an empty list is the author asserting that no control
// matched, and the gate treats that differently from silence.
const EMPTY_IS_AN_ASSERTION = new Set(["controls_that_reproduce_the_result"]);

function supplied(key, value) {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0 || EMPTY_IS_AN_ASSERTION.has(key);
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

// The lane's prompt names inventory_complete only since figures merge by id;
// an explicit inventory_complete: false is a merge whatever the prompt said.
function offeredFigureMerge(resultPath, authored) {
  if (authored.inventory_complete === false) return true;
  try {
    return fs.readFileSync(path.join(path.dirname(resultPath), "prompt.txt"), "utf8").includes("inventory_complete");
  } catch {
    return false;
  }
}

// The action a lane was opened for. An entry may carry it (a preview of a draft
// that is not yet a lane result); otherwise it is in the lane's role plan.
function entryActionType(entry) {
  if (entry && Object.prototype.hasOwnProperty.call(entry, "action_type")) return entry.action_type;
  const plan = readJsonIfExists(path.join(path.dirname(entry.path), "role-plan.json"));
  return plan?.action_type || plan?.requested_action_type || null;
}

// The ZIP a lane submitted, when it lies inside that lane's directory. An
// author names it by a path relative to the lane; an illustrator's reply has
// also given {path, sha256} with the absolute path (followup-illustrator-223).
function laneArchivePath(resultPath, archive) {
  const name = archive && typeof archive === "object" ? archive.path : archive;
  if (typeof name !== "string" || !/\.zip$/i.test(name)) return null;
  try {
    const dir = fs.realpathSync(path.dirname(resultPath));
    const file = fs.realpathSync(path.resolve(dir, name));
    return file.startsWith(dir + path.sep) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function foldAuthoredResults(entries, drawnFigures = []) {
  let folded = {};
  let manuscript = {};
  let availabilitySection = null;
  let publishedBy = null;
  let experimentRequests = null;
  let archivePath = null;
  let archiveEntry = null;
  const drawnById = new Map(drawnFigures.map((figure) => [figure.id, figure]));
  const figureCaptions = new Map();
  for (const entry of entries) {
    const authored = entry?.result?.extracted_json;
    if (!authored || typeof authored !== "object") continue;
    const requests = asArray(authored.additional_experiments_requested);
    if (requests.length) experimentRequests = { requests, source: entry.path };
    // MEASURED ON cycle-a-20260919, 2026-12-02: Illustrator 94
    // finished with a partial one-image draft that displaced the integrated
    // set. A completed execution can carry a draft or an experiment request.
    if (["draft", "partial", "incomplete", "blocked", "declined_pending_experiment"].includes(authored.status)) continue;
    let published = false;
    // OWNER DECISION 2026-12-03: a full draft is the paper written again from
    // the evidence, not one more revision. What 321 repair lanes added up to is
    // not carried under it: a field the full draft leaves out is left out.
    const actionType = entryActionType(entry);
    if (actionType === FULL_DRAFT_ACTION && asArray(authored.manuscript?.sections).length) {
      // The venue is a decision about where the paper goes, not a part of its
      // text: a full draft that does not restate it keeps the one in force, so
      // the new manuscript is still rendered in the venue's template.
      folded = folded.target_venue ? { target_venue: folded.target_venue } : {};
      manuscript = {};
      availabilitySection = null;
      archivePath = null;
      figureCaptions.clear();
    }
    // MEASURED ON cycle-a-20260919, 2026-12-03: Authors 337 and
    // 338 submitted a reproduction ZIP, but the published paper dropped it.
    // Reviewers need the actual submitted evidence alongside the rendered prose.
    const archive = authored.reproduction_archive ?? authored.lane_records?.reproduction_bundle
      ?? authored.scope_records?.reproduction_archive;
    if (authored.status === "submitted" && archive != null) {
      archivePath = laneArchivePath(entry.path, archive);
      archiveEntry = archivePath && entry.path;
      published ||= Boolean(archivePath);
    }
    // MEASURED ON cycle-a-20260919, 2026-12-03: Guide review 2411
    // assigned the Figure 1 caption correction to the author, but the builder
    // sourced all published captions from illustrator 217. Let the author edit
    // caption prose against the figure they read. A concurrent redraw or caption
    // edit supersedes that base, and the image and its evidence stay illustrator-owned.
    if (authored.status === "submitted") {
      for (const edit of asArray(authored.figure_caption_revisions)) {
        if (edit.id == null) continue;
        const figure = drawnById.get(edit.id);
        if (!figure?.path || figure.path !== edit.image_path
            || typeof edit.caption !== "string" || !edit.caption.trim()) continue;
        const caption = figureCaptions.get(figure.id) ?? (figure.caption || null);
        if (caption !== edit.previous_caption || caption === edit.caption) continue;
        figureCaptions.set(figure.id, edit.caption);
        published = true;
      }
    }
    for (const [key, value] of Object.entries(authored)) {
      if (["manuscript", "status", "additional_experiments_requested", "data_code_availability", "figure_caption_revisions",
        "reproduction_archive"].includes(key)) continue;
      if (key === "figures" && Array.isArray(value)) {
        const plan = readJsonIfExists(path.join(path.dirname(entry.path), "role-plan.json"));
        const metadata = plan?.planner_metadata;
        const request = metadata?.figure_repair_request;
        const legacyRepair = plan?.action_type === "figure_submission_discipline_followup"
          && metadata?.target_rubric === "figure_evidence";
        if (request || legacyRepair) {
          // MEASURED ON cycle-a-20260919, 2026-12-01: an individual
          // repair replaced Illustrator 16's three-panel inventory with one
          // panel. Apply patches to the assigned slot of the current set.
          const revisions = new Map(value.filter((figure) => figure?.id).map((figure) => [figure.id, figure]));
          folded.figures = asArray(folded.figures).map((figure) => {
            // Older plans identified the target with the gate's "ID: reason"
            // field. Match that prefix only within the current inventory.
            const assigned = request
              ? request.figure_id === figure.id && request.image_path === (figure.path || null)
              : asArray(metadata.blocker_reasons).some((reason) =>
                typeof reason === "string" && reason.startsWith(`${figure.id}: `));
            const revised = assigned && revisions.get(figure.id);
            if (revised) published = true;
            return revised || figure;
          });
          continue;
        }
        // MEASURED ON cycle-a-20260919, 2026-12-03: thirty
        // illustrator lanes in a row (170 to 198, three and a half hours)
        // returned status "draft". Each redrew one or two figures well enough
        // to submit, but a submission replaced the whole set, so each marked its
        // single figure provisional rather than drop the others -- and the paper
        // kept the same figures through fourteen guide reviews. A returned
        // figure now replaces the published one with its id and the others
        // stay; inventory_complete replaces the set, and remove_figure_ids
        // takes figures out.
        // Only a lane whose contract offered the merge submits a partial set.
        // MEASURED 2026-12-03: merging every earlier submission by id turned
        // the three-figure paper into a forty-eight-figure one, because each
        // submission before the merge was offered was meant as the whole set.
        // A full figure set is the whole set by its task, whatever the flag says.
        if (value.length && authored.inventory_complete !== true && actionType !== FULL_FIGURE_SET_ACTION
            && offeredFigureMerge(entry.path, authored)) {
          const merged = new Map(asArray(folded.figures).filter((figure) => figure?.id).map((figure) => [figure.id, figure]));
          for (const figure of value) if (figure?.id) merged.set(figure.id, figure);
          for (const id of asArray(authored.remove_figure_ids)) merged.delete(id);
          folded.figures = [...merged.values()];
          published = true;
          continue;
        }
      }
      if (key === "remove_figure_ids" && asArray(value).length) {
        const removed = new Set(asArray(value));
        folded.figures = asArray(folded.figures).filter((figure) => !removed.has(figure?.id));
        published = true;
        continue;
      }
      if (key === "inventory_complete") continue;
      if (supplied(key, value)) {
        folded[key] = value;
        published = true;
      }
    }
    const revision = authored.manuscript;
    if (revision && typeof revision === "object") {
      for (const [key, value] of Object.entries(revision)) {
        if (supplied(key, value)) {
          // A table's CSV is named by a path inside this lane (main_tables.js).
          manuscript[key] = key === "tables" ? laneTables(entry.path, value) : value;
          published = true;
        }
      }
    }
    // MEASURED ON cycle-a-20260919, 2026-12-02: Author 198's
    // availability section vanished on the next body edit. Author 201's
    // standalone repair never reached the paper. Fold either submitted form
    // into the same section that the renderer and availability rubric read.
    const sections = normalizeSections(revision);
    const inline = sections.filter((section) => AVAILABILITY_PATTERN.test(section.heading));
    const standalone = asArray(authored.data_code_availability)
      .filter((value) => typeof value === "string" && value.trim());
    if (inline.length) {
      availabilitySection = {
        heading: inline[0].heading,
        text: inline.map((section) => section.text).filter(Boolean).join("\n\n"),
      };
    } else if (standalone.length) {
      availabilitySection = { heading: availabilitySection?.heading || "Data and Code Availability",
        text: standalone.join("\n\n") };
      published = true;
    }
    if (published) publishedBy = entry.path;
  }
  if (availabilitySection) {
    const sections = normalizeSections(manuscript);
    const index = sections.findIndex((section) => AVAILABILITY_PATTERN.test(section.heading));
    const body = sections.filter((section) => !AVAILABILITY_PATTERN.test(section.heading));
    body.splice(index < 0 ? body.length : index, 0, availabilitySection);
    manuscript.sections = body;
  }
  if (Object.keys(manuscript).length) folded.manuscript = manuscript;
  return { folded, publishedBy, experimentRequests, figureCaptions, archivePath, archiveEntry };
}

// When a lane's result was written; a preview that is not on disk is folded
// last, as if its lane had just finished.
function entryTimeMs(resultPath) {
  try {
    return fs.statSync(resultPath).mtimeMs;
  } catch (error) {
    return Infinity;
  }
}

// The archive submitted with the paper: the author's, or the illustrator's
// redrawn copy of it.
//
// The author's archive holds the scripts that draw the figures. An illustrator
// who redraws a figure afterwards makes those scripts stale, and the only
// archive the paper took was the author's.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: three presentation
// reviews in a row (2427, 2431, 2434) held "§10 step 9 (Data and Code
// Availability and submitted reproduction.zip)" as unfixed, and Referee 2436
// went from weak accept to weak reject on a MUST for the illustrator: "The
// documented rebuild command generates superseded figures." Illustrators 222
// and 223 had each returned the author's archive with their drivers in it (56
// members kept, 6 added); the paper went out with Author 340's archive.
//
// The illustrator's archive is taken when it was submitted after the author's
// and holds every member of it: it is that archive redrawn, not another one.
function submittedArchive(author, illustrator) {
  if (!author.archivePath || !illustrator.archivePath) return author.archivePath;
  if (entryTimeMs(illustrator.archiveEntry) <= entryTimeMs(author.archiveEntry)) return author.archivePath;
  const kept = zipMemberNames(author.archivePath);
  const offered = zipMemberNames(illustrator.archivePath);
  if (!kept || !offered) return author.archivePath;
  const holds = new Set(offered);
  return kept.every((name) => holds.has(name)) ? illustrator.archivePath : author.archivePath;
}

function latestLaneResult({ root, cycleId, role }) {
  const entries = laneResultsOldestFirst({ root, cycleId, role });
  if (!entries.length) return null;
  return { path: entries[entries.length - 1].path, result: entries[entries.length - 1].result };
}

function sectionText(section) {
  return String(section?.text || section?.body || section?.content || "").trim();
}

function normalizeSections(manuscript) {
  return asArray(manuscript?.sections).map((section, index) => ({
    heading: section?.heading || section?.title || `Section ${index + 1}`,
    text: sectionText(section),
  }));
}

// How a figure is composed (writing guide section 8): the one question it
// answers, its lettered panels, the printed width it was drawn for, and the
// figures whose plots it took in as panels. Written only where the illustrator
// declared it, so a figure drawn before the contract asked is recorded as it was.
function figureComposition(figure) {
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const panels = asArray(figure?.panels)
    .filter((panel) => panel && typeof panel === "object" && !Array.isArray(panel))
    .map((panel) => ({
      letter: text(panel.letter),
      shows: text(panel.shows),
      ...(text(panel.kind) ? { kind: text(panel.kind) } : {}),
      ...(panel.axes && typeof panel.axes === "object" ? { axes: panel.axes } : {}),
    }));
  const span = text(figure?.span)?.toLowerCase();
  const replaces = asArray(figure?.replaces).map((id) => text(String(id ?? ""))).filter(Boolean);
  return {
    // Written by the figure kit beside the image it checked
    // (src/reporting/document_reviews/figure_build.js).
    ...(text(figure?.manifest) ? { manifest: text(figure.manifest) } : {}),
    ...(text(figure?.question) ? { question: text(figure.question) } : {}),
    ...(span === "text" || span === "column" ? { span } : {}),
    ...(panels.length ? { panels } : {}),
    ...(replaces.length ? { replaces } : {}),
  };
}

// The illustrator's figure record is already the shape the figure gate wants; the
// deck-oriented `figure_panels` slot gets the same content so the presence rubric
// and the evidence checks read one figure set rather than two.
function figurePanelsFromFigures(figures) {
  return figures.map((figure, index) => ({
    figure_id: figure.id,
    figure_number: index + 1,
    image_path: figure.path,
    source_tables: figure.source_tables,
    caption: figure.caption || "",
    detailed_explanation: [figure.claim_carried, figure.why_not_a_table]
      .filter(Boolean)
      .join(" "),
  }));
}

// The renderer and the IMRAD rubric read `introduction`, `methods`, `results`,
// `discussion` and `limitations` as arrays of paragraphs. The author writes
// `sections` with its own headings. Overlaying only `sections` left both reading
// the template, so cycle-g-v89 rendered a manuscript whose Introduction began
// "High-impact manuscript review rewards claims that are narrow enough to be
// falsifiable" and whose Results said "The validation blueprint passed 2 checks
// with method score n/a" -- and `imrad_structure` scored 100 on that boilerplate
// while the author's real body sat unread in `sections`.
//
// Headings are the author's, so the mapping is by what the heading says rather
// than by position. A section that matches nothing is kept: it goes to the body
// field for the part of the paper it follows, because dropping an author's
// section to fit a fixed skeleton loses the manuscript to save the schema.
const IMRAD_ROUTES = [
  { field: "introduction", pattern: /introduc|motivat|background|problem|contribution/i },
  { field: "methods", pattern: /method|procedure|data|benchmark|setup|experiment|protocol|material/i },
  { field: "results", pattern: /result|finding|evaluat|measurement|analysis/i },
  { field: "limitations", pattern: /limitation|threat|validity/i },
  { field: "discussion", pattern: /discussion|conclusion|interpretation|implication|future/i },
];

// Related work precedes the method in a paper, so it belongs with the
// introduction rather than trailing after the results.
IMRAD_ROUTES[0].pattern = /introduc|motivat|background|problem|contribution|related work|prior work/i;

// Availability is not an IMRaD body field, and it is checked before the IMRaD
// routes because "Data and Code Availability" matches the methods pattern on the
// word `data`. cycle-g-v89 filed the author's availability statement into
// Methods, so the paper kept the TEMPLATE availability list, which prints
//
//     Primary runner result: /opt/researchlab/.research-lab/artifacts/stats/
//     <cycle>/followup-runner-128/result.json
//
// at a double-anonymous venue -- while the author's own statement, one screen
// away in the same result.json, cited `artifacts/01-check.json` and named no
// path at all. Same shape as the manuscript body before this module existed: the
// lane wrote it and nothing read it.
const AVAILABILITY_PATTERN = /availab|data and code|code and data|artifact statement/i;

function paragraphs(text) {
  return String(text || "")
    .split(/\n\s*\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function applyAuthoredSectionsToImrad(paper, sections) {
  const routed = {
    introduction: [],
    methods: [],
    results: [],
    discussion: [],
    limitations: [],
  };
  const availability = [];
  let lastField = "introduction";
  for (const section of sections) {
    const body = paragraphs(section.text);
    if (AVAILABILITY_PATTERN.test(section.heading)) {
      availability.push(...(body.length ? body : [section.text].filter(Boolean)));
      continue;
    }
    const route = IMRAD_ROUTES.find((item) => item.pattern.test(section.heading));
    const field = route ? route.field : lastField;
    lastField = field;
    routed[field].push(...(body.length ? body : [section.text].filter(Boolean)));
  }
  // Every body field the author supplied a section for is replaced, and every
  // one they did not is EMPTIED rather than left holding template prose. A
  // manuscript that ships boilerplate under a real heading is the defect this
  // routing exists to fix, and a gate that then scores the boilerplate hides it.
  // An empty field fails its rubric item, which is the honest outcome and the
  // one that tells the author what is missing.
  for (const [field, value] of Object.entries(routed)) {
    paper[field] = value;
  }
  // Availability is the one field where the template is left standing when the
  // author supplied nothing: the rubric scores it, and an empty statement would
  // read as a manuscript with no availability policy rather than as one whose
  // author did not write it. When the author DID write it, theirs replaces the
  // template outright, paths and all.
  if (availability.length) {
    paper.data_code_availability = availability;
  }
  paper.authored_imrad_routing = sections.map((section) => ({
    heading: section.heading,
    routed_to: AVAILABILITY_PATTERN.test(section.heading)
      ? "data_code_availability"
      : (IMRAD_ROUTES.find((item) => item.pattern.test(section.heading)) || {}).field || "preceding section",
  }));
}

// `preview` is one more result folded last, as if its lane had just finished:
// {role, path, result, action_type} (scripts/preview_paper.js).
function collectAuthoredDocument({ root, cycleId, preview = null }) {
  // Fold submitted revisions oldest first. Keep experiment requests from drafts
  // on the decision path even when their manuscript changes are unpublished.
  const sinceMs = currentLeadSelectedMs({ root, cycleId });
  // Each lane's action comes from the writer-lane index, read once per lane
  // (a role plan is 260 KB, and there are hundreds of lanes to fold).
  const index = writerLanes({ root, cycleId });
  const actionOf = new Map(index.author.concat(index.illustrator).map((lane) => [lane.lane_id, lane.action_type]));
  const withPreview = (entries, role) => {
    const known = entries.map((entry) => {
      const lane = path.basename(path.dirname(entry.path));
      return actionOf.has(lane) ? { ...entry, action_type: actionOf.get(lane) } : entry;
    });
    return preview?.role === role ? known.filter((entry) => entry.path !== preview.path).concat([preview]) : known;
  };
  const authorLanes = withPreview(laneResultsOldestFirst({ root, cycleId, role: "author", sinceMs }), "author");
  const illustratorLanes = withPreview(laneResultsOldestFirst({ root, cycleId, role: "illustrator", sinceMs })
    .filter((entry) => !legacyIllustratorCitationAssignment(entry.path)), "illustrator");
  const drawnFold = foldAuthoredResults(illustratorLanes);
  const { folded: drawn, publishedBy: illustratorSource } = drawnFold;
  const drawnFigures = asArray(drawn.figures);
  const authorFold = foldAuthoredResults(authorLanes, drawnFigures);
  const { folded: authored, publishedBy: authorSource, experimentRequests, figureCaptions } = authorFold;
  const archivePath = submittedArchive(authorFold, drawnFold);
  const archiveDigest = archivePath && fileSha256(archivePath);
  const manuscript = authored?.manuscript || null;

  const experimentHandoff = {
    additional_experiments_requested: experimentRequests?.requests || [],
    experiment_request_source: experimentRequests?.source || null,
  };
  if (!manuscript && !illustratorSource) return experimentRequests ? experimentHandoff : null;

  const figures = drawnFigures.map((figure) => {
    const sources = figureSourceTables(figure);
    return {
      id: figure?.id || null,
      kind: figure?.kind || null,
      path: figure?.path || null,
      caption: figureCaptions.get(figure.id) ?? (figure.caption || null),
      claim_carried: figure?.claim_carried || null,
      why_not_a_table: figure?.why_not_a_table || null,
      source_tables: sources,
      source_artifact: sources.join("; ") || null,
      generator: figure?.generator || null,
      axes: figure?.axes || null,
      reference_marks: asArray(figure?.reference_marks),
      // Measured in the generator that drew the figure; the figure gate reads it
      // to decide whether labels collide, clip, or fall below print legibility.
      layout_check: figure?.layout_check || null,
      // How the figure was designed and what its illustrator saw when it
      // looked at the render (presentation standard, section 4.1).
      design_brief: figure?.design_brief && typeof figure.design_brief === "object" ? figure.design_brief : null,
      critique_rounds: asArray(figure?.critique_rounds),
      below_bar: figure?.below_bar || null,
      ...figureComposition(figure),
    };
  });

  return {
    manuscript,
    figures,
    figure_panels: figurePanelsFromFigures(figures),
    numbers_manifest: asArray(authored?.numbers_manifest),
    supplementary_material: asArray(authored?.supplementary_material),
    ...(archiveDigest && { reproduction_archive: { path: archivePath, sha256: archiveDigest } }),
    sensitivity_analyses: asArray(authored?.sensitivity_analyses),
    ...experimentHandoff,
    // What the manuscript claims, and what it admits about its own controls.
    // The gate reads all of these; without them here the author can answer a
    // blocker in its result and have the answer dropped on the way to the paper,
    // which is how the sham finding was raised twice against a manuscript that
    // had already listed the sham.
    contribution_type: authored?.contribution_type || null,
    controls_that_reproduce_the_result: Array.isArray(authored?.controls_that_reproduce_the_result)
      ? authored.controls_that_reproduce_the_result
      : null,
    baselines: asArray(authored?.baselines),
    evaluation_scale: authored?.evaluation_scale || null,
    withdrawn_claims: asArray(authored?.withdrawn_claims),
    refutes: authored?.refutes || null,
    next_approach: authored?.next_approach || null,
    target_venue: authored?.target_venue || null,
    ai_use_disclosure: authored?.ai_use_disclosure || null,
    author_self_check: authored?.self_check || null,
    figure_coverage_check: asArray(drawn?.coverage_check),
    figure_only_read: drawn?.figure_only_read || null,
    // What the illustrator took from the venue and the field, and the one
    // style sheet it fixed for this paper's figures (presentation standard,
    // section 1).
    venue_figure_profile: drawn?.venue_figure_profile && typeof drawn.venue_figure_profile === "object"
      ? drawn.venue_figure_profile : null,
    figure_style_sheet: drawn?.style_sheet && typeof drawn.style_sheet === "object" ? drawn.style_sheet : null,
    provenance: {
      author_lane_result: authorSource,
      illustrator_lane_result: illustratorSource,
    },
  };
}

// Overlay, not replacement. The template supplies the fields the rubric scores
// that no lane produces (availability statements, supplement context); the lanes
// supply the document itself. Where both exist the lanes win, because the lanes
// wrote a manuscript and the template wrote a form.
// The report is a different deliverable from the paper -- executive summary, key
// findings, next tests, sensitivity summary -- and it was left reading the
// template while the paper was fixed. Its review reported "reference list needs
// at least 4 article references" and "report needs at least four quantitative
// findings" for a cycle that had seven real citations and thirteen
// artifact-bound numbers.
//
// Only fields with a real lane source are carried. `sensitivity_summary` and
// `limitations` have none, so they are left as they are and their rubric items
// fail with the gate saying what is missing -- inventing them here would be
// writing the report rather than delivering it.
function applyAuthoredReport(report, authored) {
  if (!report || !authored || (authored.experiment_request_source && !authored.provenance)) return report;
  const manuscript = authored.manuscript;
  const abstract = manuscript?.abstract;
  const summary = typeof abstract === "string" ? abstract : text(abstract?.summary);
  if (summary) {
    report.executive_summary = summary;
  }
  if (manuscript?.title) {
    report.title = manuscript.title;
  }
  if (asArray(manuscript?.references).length) {
    const templateDatasets = asArray(report.references).filter(
      (item) => String(item?.type || "").toLowerCase() === "dataset",
    );
    report.references = templateDatasets.concat(asArray(manuscript.references));
  }
  // A quantitative finding, for this review, is a number a reader can trace.
  // numbers_manifest is exactly that: value, source artifact, and the assertion
  // the generator ran before writing it.
  const findings = asArray(authored.numbers_manifest)
    .filter((entry) => text(entry?.value) && text(entry?.source_artifact))
    .map((entry) => ({
      finding: text(entry.value),
      source_artifact: text(entry.source_artifact),
      assertion: text(entry.assertion) || null,
    }));
  if (findings.length) {
    report.key_findings = findings;
  }
  // The report blocks on an absent sensitivity summary. The cycle did probe the
  // result -- matched-SPP against matched-time, a three-fold resolution audit,
  // seed dispersion, a severity-label sham -- but nothing stated it, because no
  // lane was asked to. The author states it now, and it lands here.
  const sensitivity = asArray(authored.sensitivity_analyses).map((item) => ({
    class: item.what_was_varied,
    range: item.range,
    what_moved: item.what_moved,
    conclusion_holds: item.conclusion_holds,
    source_artifact: item.source_artifact,
  }));
  if (sensitivity.length) {
    report.sensitivity_summary = sensitivity;
  }
  report.authored_by_lanes = authored.provenance;
  report.document_source = "lane-authored";
  return report;
}

function text(value) {
  return String(value == null ? "" : value).trim();
}

function applyAuthoredDocument(paper, authored) {
  if (!paper || !authored || (authored.experiment_request_source && !authored.provenance)) return paper;
  const manuscript = authored.manuscript;
  if (manuscript?.title) {
    paper.title = manuscript.title;
  }
  if (manuscript?.abstract) {
    paper.abstract = typeof manuscript.abstract === "string"
      ? { summary: manuscript.abstract }
      : manuscript.abstract;
  }
  const sections = normalizeSections(manuscript);
  if (sections.length) {
    paper.sections = sections;
    paper.authored_sections = sections;
    applyAuthoredSectionsToImrad(paper, sections);
  }
  // The rubric reads `references`. Putting the author's citations anywhere else
  // is the same defect this project keeps paying for: the value exists, and the
  // consumer never sees it. cycle-g-v89 wrote seven real graphics papers with
  // DOIs into `authored_references` and the gate reported "reference list needs
  // at least 5 article references" against an empty list.
  //
  // Dataset entries the template contributes are kept, because they are
  // provenance rather than related work and the author does not re-derive them.
  if (asArray(manuscript?.references).length) {
    const authoredReferences = asArray(manuscript.references);
    const templateDatasets = asArray(paper.references).filter(
      (item) => String(item?.type || "").toLowerCase() === "dataset",
    );
    paper.references = templateDatasets.concat(authoredReferences);
    paper.authored_references = authoredReferences;
  }
  if (asArray(authored.figures).length) {
    paper.figures = authored.figures;
    paper.figure_panels = authored.figure_panels;
    // The template's inventory line advertised a PPTX deck with SVG artwork,
    // which the owner has removed from the workflow and which this venue never
    // asked for. The inventory now lists what the manuscript actually carries.
    // "Tables and figures" means both. Listing only the figures left the
    // inventory short of the rubric's count while six supplementary tables sat
    // beside it unlisted, which reads as a missing inventory rather than as the
    // complete one it is.
    paper.tables_and_figures = authored.figures
      .map((figure) => `${figure.id}: ${figure.caption || "figure"}`)
      .concat(
        asArray(authored.supplementary_material)
          .filter((item) => String(item?.kind || "").toLowerCase() === "table")
          .map((item) => `${item.id}: ${item.title || "supplementary table"}`),
      );
  }
  // The tables and algorithms of the main text (venue_tex.js); the inventory
  // lists the tables with the figures.
  if (asArray(manuscript?.tables).length) {
    paper.tables = asArray(manuscript.tables);
    paper.tables_and_figures = asArray(paper.tables_and_figures).concat(
      paper.tables.map((table, index) => `Table ${table.id || index + 1}: ${table.caption || "table"}`),
    );
  }
  if (asArray(manuscript?.algorithms).length) paper.algorithms = asArray(manuscript.algorithms);
  if (asArray(authored.numbers_manifest).length) {
    paper.numbers_manifest = authored.numbers_manifest;
  }
  if (asArray(authored.sensitivity_analyses).length) {
    paper.sensitivity_analyses = asArray(authored.sensitivity_analyses);
  }
  if (asArray(authored.supplementary_material).length) {
    paper.supplementary_material = asArray(authored.supplementary_material);
    // The rubric reads `supplementary_tables` as name -> location, and the
    // template filled it with three biomedical placeholders that pointed at
    // nothing this cycle produced. The author's supplement replaces them.
    paper.supplementary_tables = Object.fromEntries(
      asArray(authored.supplementary_material).map((item) => [
        `${item.id || "S"}. ${item.title || "supplementary item"}`,
        item.source_artifact || "generated with the manuscript",
      ]),
    );
  }
  if (authored.target_venue) {
    paper.target_venue = authored.target_venue;
  }
  if (authored.reproduction_archive) paper.reproduction_archive = authored.reproduction_archive;
  if (authored.ai_use_disclosure) {
    paper.ai_use_disclosure = authored.ai_use_disclosure;
  }
  // The claim declarations the paper gate reads. `controls_that_reproduce_the_result`
  // is copied even when empty, because an empty list is the author asserting that
  // no control matched -- which the gate treats differently from silence.
  for (const field of ["contribution_type", "evaluation_scale", "refutes", "next_approach"]) {
    if (authored[field]) paper[field] = authored[field];
  }
  if (Array.isArray(authored.controls_that_reproduce_the_result)) {
    paper.controls_that_reproduce_the_result = authored.controls_that_reproduce_the_result;
  }
  for (const field of ["baselines", "withdrawn_claims"]) {
    if (asArray(authored[field]).length) paper[field] = asArray(authored[field]);
  }
  paper.author_self_check = authored.author_self_check;
  paper.figure_coverage_check = authored.figure_coverage_check;
  paper.figure_only_read = authored.figure_only_read;
  paper.venue_figure_profile = authored.venue_figure_profile;
  paper.figure_style_sheet = authored.figure_style_sheet;
  paper.authored_by_lanes = authored.provenance;
  paper.document_source = "lane-authored";
  return paper;
}

module.exports = {
  collectAuthoredDocument,
  applyAuthoredDocument,
  applyAuthoredReport,
  applyAuthoredSectionsToImrad,
  latestLaneResult,
  foldAuthoredResults,
  submittedArchive,
};
