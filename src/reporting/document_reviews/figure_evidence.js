"use strict";

// What the figure gate could not see.
//
// The figure gate scored `tables_figures_submission_discipline`: figure count, a
// PPTX path, whether the string "svg" appears in the deck, slide count, caption
// length. Every one of those is satisfied by a figure that is wrong.
//
// On cycle-g-v89 the emitted figures included a panel titled "Query-efficiency
// threshold is cleared only by active and sham" drawn over bars showing four arms
// past the threshold it names, and a parity panel that added +0.015 to one series
// and -0.015 to the other so that two measurements of exactly 0.0 landed on
// opposite sides of the zero line -- in the figure whose whole purpose was to
// show that they are equal. Both passed the gate, because the gate was counting
// figures.
//
// Two layers here, and the second is the one that matters.
//
// The mechanical layer is cheap and fail-closed: the source artifact exists, the
// emitted image exists and is not a stub, the generator belongs to the lane that
// claims to have drawn it, and the manuscript actually cites the figure. These
// catch adoption and dangling references, and they catch nothing about whether
// the figure tells the truth.
//
// The judgement layer says so out loud. A figure asserts things in pixels -- its
// title, its annotations, its reference lines, the relative position of its marks
// -- and whether those assertions match the artifact is a reading task, not a
// predicate. So each figure raises a verification request naming the image and
// the table it must be read against, and the figure stays a blocker until a
// recorded verdict clears it. No verdict is not a pass.

const fs = require("fs");
const path = require("path");
const { writeFileAtomic } = require("../../shared/json");
const { figureSourceTables } = require("../figure_sources");
const { figureCitationChecks } = require("./guide_checks");
const { fileSha256, sha256 } = require("./guide_review");
const { venueUsesDirectFigureInsertion } = require("./venue_fit");

function asArray(value) {
  return Array.isArray(value) ? value : [];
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

// A rendered figure is a few hundred KB. A file this small is an axis and no
// data, which is how an empty panel reaches a manuscript looking like a figure.
const MIN_RENDERED_IMAGE_BYTES = 4096;

// A generator under the stats tree belongs to a validation runner: the figure was
// selected from that run's diagnostics, not drawn for this manuscript.
function generatorIsAdopted(generator) {
  const normalized = String(generator || "").replace(/\\/g, "/");
  return /\/artifacts\/stats\//.test(normalized) || /\/blueprints\//.test(normalized);
}

// Older papers without a render manifest can still consume their shared,
// single-source verdicts. Published renders use the input-bound lane receipts.
function readVerdicts({ root, cycleId }) {
  const filePath = path.join(root, "state", `${cycleId}-figure-verification.json`);
  const stored = readJsonIfExists(filePath);
  const map = new Map();
  for (const entry of asArray(stored?.verdicts)) {
    const id = String(entry?.figure_id || "");
    if (id) map.set(id, entry);
  }
  return { path: filePath, map };
}

function verdictClears(verdict) {
  if (!verdict || typeof verdict !== "object") return false;
  if (verdict.verified !== true) return false;
  // A verdict that names no evidence is an opinion. The reviewer has to say what
  // it compared, or the figure is not verified.
  return String(verdict.checked_against || "").trim().length > 0;
}

function readInput(file) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    const bytes = fs.readFileSync(file);
    return { file, bytes, sha256: sha256(bytes) };
  } catch {
    return null;
  }
}

// MEASURED ON cycle-a-20260919, 2026-12-03: Gatekeepers 2389
// and 2391 opened different PNGs for the same input_binding after the
// assigned path was overwritten. Bind the request to bytes and give the
// reviewer stable copies of both the image and every source table.
function snapshotInput(root, cycleId, input) {
  const file = path.join(root, "figures", "verification-inputs", cycleId, input.sha256, path.basename(input.file));
  if (fileSha256(file) !== input.sha256) writeFileAtomic(file, input.bytes);
  return { path: file, sha256: input.sha256 };
}

function laneFigureVerdicts(root, cycleId) {
  // MEASURED ON cycle-a-20260919, 2026-12-01: Gatekeeper 2280
  // saved its pixel audit in its writable lane. The paper gate read only a
  // shared state file, and the figure ID alone deduplicated every later audit.
  const newest = new Map();
  const lanes = path.join(root, "lanes", cycleId);
  let names;
  try { names = fs.readdirSync(lanes); } catch { return newest; }
  for (const lane of names.filter((name) => /^(?:followup-)?gatekeeper-/.test(name))) {
    const entry = (name) => readJsonIfExists(path.join(lanes, lane, name));
    const verdicts = entry("figure-verifications.json")?.figure_verifications;
    if (!Array.isArray(verdicts)) continue;
    const completed = entry("final-status.json");
    if (completed?.status !== "completed") continue;
    const plan = entry("role-plan.json");
    if (plan?.role !== "gatekeeper" || plan.action_type !== "figure_claim_verification") continue;
    const request = plan.planner_metadata?.figure_verification_request;
    const verdict = verdicts.find((item) => item?.figure_id === request?.figure_id);
    if (!request?.input_binding || typeof verdict?.verified !== "boolean"
        || typeof verdict.checked_against !== "string" || !verdict.checked_against.trim()
        || (verdict.verified && asArray(verdict.discrepancies).length)) continue;
    const inputs = request.review_inputs;
    const observed = verdict.review_evidence;
    if (!inputs?.image || !Array.isArray(inputs.source_tables)
        || observed?.image_sha256 !== inputs.image.sha256
        || JSON.stringify(observed?.source_sha256) !== JSON.stringify(inputs.source_tables.map((source) => source.sha256))) continue;
    const key = JSON.stringify([request.figure_id, request.input_binding]);
    const finished = Date.parse(completed.completed_at) || 0;
    if (!newest.has(key) || newest.get(key).finished <= finished) newest.set(key, { verdict, finished });
  }
  return newest;
}

// These checks are about figures a lane DREW for this manuscript: they ask which
// script produced the image and whether the drawing matches the artifact. The
// template path builds figure_panels from a slide manifest, where "the generator
// belongs to this lane" has no meaning, so the deck rubric keeps governing there
// exactly as before. Lane-authored and direct-image papers need figures here.
function laneAuthored(paper) {
  return paper?.document_source === "lane-authored";
}

function figureEvidenceChecks({ root, cycleId, paper }) {
  const figures = asArray(paper?.figures);
  const citations = figureCitationChecks(paper);
  const verdicts = readVerdicts({ root, cycleId });

  const checks = [];
  const blockers = [];
  const verificationRequests = [];
  const repairActions = [];

  if (!figures.length) {
    if (!laneAuthored(paper) && !venueUsesDirectFigureInsertion(paper)) {
      return {
        checks: [],
        blockers: [],
        verification_requests: [],
        verdict_store: verdicts.path,
        applicable: false,
      };
    }
    return {
      checks: [
        {
          figure_id: null,
          check: "figure_inventory",
          passed: false,
          detail: "the manuscript carries no figure set",
        },
      ],
      blockers: ["manuscript carries no figures to audit"],
      verification_requests: [],
      verdict_store: verdicts.path,
      applicable: true,
    };
  }

  const laneVerdicts = laneFigureVerdicts(root, cycleId);
  figures.forEach((figure, index) => {
    const { figure_id: id, passed: cited } = citations[index];
    const sources = figureSourceTables(figure);
    const sourceArtifact = sources.join("; ");
    const sourceInputs = sources.map(readInput);
    const missingSources = sources.filter((_, index) => !sourceInputs[index]);
    const sourcesPresent = sources.length > 0 && missingSources.length === 0;
    const generator = figure?.generator || null;
    const imagePath = figure?.path || figure?.image_path || null;

    const record = (check, passed, detail) => {
      checks.push({ figure_id: id, check, passed, detail });
      if (!passed) blockers.push(`${id}: ${detail}`);
    };

    record(
      "source_artifact_exists",
      sourcesPresent,
      sourcesPresent
        ? `source files are on disk (${sourceArtifact})`
        : sources.length
        ? `source artifact is not on disk (${missingSources.join("; ")})`
        : "figure names no source artifact",
    );

    const image = imagePath ? readInput(imagePath) : null;
    const size = image?.bytes.length ?? -1;
    record(
      "rendered_image_present",
      size >= MIN_RENDERED_IMAGE_BYTES,
      imagePath
        ? `rendered image is missing or too small to contain data (${size} bytes)`
        : "figure names no emitted image",
    );

    record(
      "generator_is_the_lane_s_own",
      Boolean(generator) && !generatorIsAdopted(generator),
      generator
        ? `generator ${generator} belongs to a validation runner, so this figure was selected rather than drawn`
        : "figure names no generator",
    );

    record(
      "cited_in_manuscript",
      cited,
      `figure is not cited anywhere in the manuscript text`,
    );

    // Layout is measurable, so it is checked rather than reviewed. A figure whose
    // labels collide is unreadable even when every number in it is right, and the
    // deck workflow that used to check this (font size, overlap count,
    // out-of-bounds boxes) only ever applied to PowerPoint text boxes -- a figure
    // drawn by a script had nothing looking at it.
    const layout = figure?.layout_check;
    if (!layout || typeof layout !== "object") {
      record(
        "layout_measured",
        false,
        "figure reports no layout_check, so text collisions and clipping are unmeasured",
      );
    } else {
      const collisions =
        Number(layout.text_overlaps || 0) + Number(layout.text_over_data_overlaps || 0);
      const clipped = Number(layout.clipped_artists || 0);
      record(
        "layout_has_no_collisions",
        collisions === 0 && clipped === 0,
        `figure layout has ${collisions} text collision(s) and ${clipped} clipped artist(s)`,
      );
      // The writing guide v15 (section 8.7, P2) sets the floor at 6 pt printed,
      // with panel letters at 8 pt and the venue's own minimum where it states
      // one. MEASURED 2026-12-01: an 8 pt floor here refused a 7.5 pt label the
      // guide allows.
      const minFont = Number(layout.min_font_pt || 0);
      record(
        "layout_labels_are_legible",
        minFont >= 6,
        `figure has text at ${minFont} pt, below the 6 pt printed minimum (writing guide P2)`,
      );
    }

    // The reading task. Everything above can pass on a figure that asserts
    // something its data refutes.
    const embedded = asArray(paper?.render_manifest?.figure_images)
      .find((item) => item?.id === id && item.path === imagePath);
    const imageMatchesRender = !embedded || image?.sha256 === embedded.sha256;
    const binding = size >= MIN_RENDERED_IMAGE_BYTES && sourcesPresent && imageMatchesRender
      ? sha256(JSON.stringify([image, ...sourceInputs].map((input) => [input.file, input.sha256]))) : null;
    const verdict = laneVerdicts.get(JSON.stringify([id, binding]))?.verdict
      || (!paper?.render_manifest && sources.length === 1 ? verdicts.map.get(id) : null);
    const cleared = Boolean(binding) && verdictClears(verdict)
      && (sources.length === 1 || sources.every((source) => asArray(verdict.checked_sources).includes(source)));
    checks.push({
      figure_id: id,
      check: "on_image_claims_verified_against_source",
      passed: cleared,
      detail: cleared
        ? `verified against ${verdict.checked_against}`
        : "no recorded verdict comparing the drawn figure against its source artifact",
      verdict: verdict || null,
    });
    if (!cleared) {
      blockers.push(
        `${id}: on-image claims have not been verified against ${sourceArtifact || "the source artifact"}`,
      );
      if (!imageMatchesRender) {
        blockers.push(`${id}: the figure image differs from the published render`);
        return;
      }
      if (!binding || verdict?.verified === false) {
        const repair = verdict?.verified === false && asArray(verdict.discrepancies).length
          ? verdict.discrepancies.join("; ")
          : "list all existing source files separately in source_tables and provide a readable rendered image";
        repairActions.push({
          type: "figure_submission_discipline_followup", preferred_role: "illustrator",
          priority: "high", target_document: "paper", target_rubric: "figure_evidence",
          required_for_gate: true, blocker_reasons: [`${id}: ${repair}`],
          description: `repair figure ${id}: ${repair}`,
          figure_repair_request: { figure_id: id, image_path: imagePath },
        });
        return;
      }
      verificationRequests.push({
        request_id: "figure_claim_verification",
        figure_id: id,
        priority: "high",
        required_for_gate: true,
        preferred_role: "gatekeeper",
        image_path: imagePath,
        source_artifact: sourceArtifact,
        source_tables: sources,
        input_binding: binding,
        // Original paths identify provenance and the illustrator's repair
        // target. The gatekeeper opens only the copies assigned here.
        review_inputs: {
          image: snapshotInput(root, cycleId, image),
          source_tables: sourceInputs.map((source) => snapshotInput(root, cycleId, source)),
        },
        generator,
        caption: figure?.caption || null,
        claim_carried: figure?.claim_carried || null,
        reference_marks: asArray(figure?.reference_marks),
        objective:
          "open the pinned review_inputs.image and read every assertion it makes in pixels - panel titles, " +
          "annotations, reference lines, and the relative position of marks - against " +
          "all files in review_inputs.source_tables. A title that the panel's own marks refute, " +
          "or an offset that separates values the table records as equal, is a failed verification.",
        verdict_contract: {
          write_to: "figure-verifications.json in the assigned lane",
          shape: {
            figure_id: id,
            verified: "true only when every on-image assertion is supported by the source artifact",
            checked_against: "the artifact paths and the columns you read",
            checked_sources: "original source_tables paths corresponding to the pinned tables you checked",
            discrepancies: "each on-image assertion the artifact does not support",
            review_evidence: {
              image_sha256: "observed SHA-256 of the pinned image",
              source_sha256: "observed SHA-256 of each pinned source file, in request order",
            },
          },
        },
      });
    }
  });

  return {
    checks,
    blockers,
    verification_requests: verificationRequests,
    repair_actions: repairActions,
    verdict_store: verdicts.path,
    applicable: true,
  };
}

// Routed to the gatekeeper, not the illustrator: the lane that drew the figure is
// not the lane that should certify it.
function figureVerificationFollowupActions(verificationRequests) {
  return asArray(verificationRequests).map((item) => ({
    type: "figure_claim_verification",
    priority: "high",
    preferred_role: "gatekeeper",
    target_document: "paper",
    target_rubric: "figure_evidence",
    // The request carries this; the action used to drop it. A gate-required
    // document action scores 9,900 in the task graph and everything else
    // competes in the low hundreds, so losing the flag is the difference between
    // dispatched next and dispatched eventually.
    required_for_gate: item?.required_for_gate === true,
    blocker_reasons: [
      `figure ${item.figure_id} has not been read against ${item.source_artifact || "its source artifact"}`,
    ],
    description: `verify the drawn figure against its source artifact: ${item.figure_id} (${item.input_binding || "unbound"})`,
    figure_verification_request: item,
  }));
}

// A figure nobody cites is the author's to fix -- it is a sentence in the
// manuscript text, not a redraw. On cycle-g-v89 three such blockers stood with
// no action of any kind behind them: a score cap nobody had been asked to lift.
function figureCitationFollowupActions(checks) {
  // The recorded shape is one flat row per check -- {figure_id, check, detail,
  // passed} -- not a figure carrying a list of its own. Verified against the 21
  // rows cycle-g-v89 had recorded when this was written.
  const uncited = new Set();
  for (const row of asArray(checks)) {
    if (row?.check !== "cited_in_manuscript" || row?.passed !== false) continue;
    const reference = String(row.figure_id || (row.figure_number ? `Figure ${row.figure_number}` : "")).trim();
    if (reference) uncited.add(reference);
  }
  return [...uncited]
    .map((reference) => ({
      type: "manuscript_standard_followup",
      priority: "critical",
      preferred_role: "author",
      target_document: "paper",
      target_rubric: "figure_evidence",
      required_for_gate: true,
      blocker_reasons: [`${reference}: figure is not cited anywhere in the manuscript text`],
      description:
        `cite ${reference} in the manuscript text where it carries its claim `
        + "and say in that sentence what the reader should take from it. A figure the text never "
        + "refers to is decoration the venue will ask you to remove",
    }));
}

module.exports = {
  figureCitationFollowupActions,
  figureEvidenceChecks,
  figureVerificationFollowupActions,
  generatorIsAdopted,
  verdictClears,
  MIN_RENDERED_IMAGE_BYTES,
};
