"use strict";

// What the supervisor could not see.
//
// MEASURED ON cycle-a-20260919, 2026-09-20: the lead hypothesis was
// recorded at 15:02:55 local (lab-director-hypothesis.selected_at_epoch_ms =
// 1789884175267) and for the next 5h38m the pipeline did not move. Forty-seven
// lanes finished in that window -- lab_director_requery_followup thirty times,
// chronicle_evidence_request_followup fifteen, labdirector_comparator_
// validation_followup six -- almost all of them `completed`. There was no
// pause, no harness stop, no repeated identical failure and no exhausted
// recovery chain, so maintainer.js's four triggers all stayed silent while the
// cycle burned 13.0M counted tokens and 23 hours of wall-clock.
//
// These tests are that window, in fixtures.

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const { CASE_AT_THE_BAR, MEETS_THE_BAR, CITES_MAIN_FLOATS, MAIN_FLOATS, LANE_FLOATS, writeLaneFloats } = require("./helpers/main_floats");
const { AI_USE_DISCLOSURE } = require("./helpers/ai_use");

const {
  MILESTONE_IDS,
  DEFAULT_STALL_MINUTES,
  DEFAULT_LANE_CHURN,
  DEFAULT_NO_EVIDENCE_MINUTES,
  deriveProgress,
  recordProgress,
  progressPath,
  stallFindings,
  supervisorConfig,
} = require("../src/orchestrator/cycle_progress");

const {
  budgetLimits,
  budgetPath,
  readTurnsIncremental,
  updateBudget,
} = require("../src/orchestrator/cycle_budget");

const { maybeRunMaintainer, __private } = require("../src/orchestrator/maintainer");
const { buildGateReview } = require("../src/reporting/gate_review");
const { buildPaperReview, buildReportReview } = require("../src/reporting/document_reviews");
const { pastWritingStages } = require("./helpers/writing_stage");
const { refereesAccept } = require("./helpers/referee_reviews");
const { writeFigureManifest, DESIGNED_SET, DRAWN_SET, DESIGNED_FIGURE } = require("./helpers/figure_manifest");
const { FULL_DRAFT_ACTION, FULL_FIGURE_SET_ACTION, fullDraftKey, figureSetKey } = require("../src/reporting/document_reviews/writing_rounds");
const { applyAuthoredDocument, collectAuthoredDocument } = require("../src/reporting/document_artifacts/authored");
const { buildSubmissionPackage, citedArtifacts } = require("../src/reporting/submission_package");
const { applyDirectorExperimentDecisions, decideExperimentRequest, recordExperimentRequests } = require("../src/reporting/experiment_requests");
const hypothesisProgress = require("../src/reporting/hypothesis_progress");
const { validationOfCurrentLead } = require("../src/reporting/reviews/gate/build/progress");
const { runnerLeadMatchScore } = require("../src/agents/shared/lead_evidence_match");
const { currentAnalysisContract } = require("../src/policy/analysis_contract");

const CYCLE = "stall-cycle";
const LEAD_MS = Date.parse("2026-09-20T06:02:55.267Z");
const MINUTE = 60 * 1000;
// A main figure of a paper is a composite of lettered panels: the paper review
// holds one that is not (guide_checks.js figureCompositionReasons).
const COMPOSITE = {
  question: "What changes at the observation cut?",
  panels: [{ letter: "a", shows: "paired outcomes on matched starts" }, { letter: "b", shows: "the contrast per seed" }],
  // Designed and critiqued (document_reviews/figure_design.js).
  ...DESIGNED_FIGURE,
};
// A caption opens with a bold title phrase and describes every panel by its
// letter (guide_checks.js captionContractProblems).
const contractCaption = (title) => `**${title}** a, Comparison of paired terminal outcomes on matched starts.`
  + ` b, Trajectory of the contrast per seed.${" Bars are simultaneous 95% intervals over the fit pairs.".repeat(6)}`;
// The text cites every panel at the sentence it supports (guide_checks.js uncitedPanels).
const citesPanels = (count) => Array.from({ length: count }, (_, index) =>
  `Figure ${index + 1}a and b show the paired outcomes and the contrast per seed.`).join(" ");

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function figureReviewEvidence(request) {
  const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return {
    image_sha256: digest(request.review_inputs.image.path),
    source_sha256: request.review_inputs.source_tables.map(({ path: input }) => digest(input)),
  };
}

function stateDir(cwd) {
  return path.join(cwd, ".research-lab", "state");
}

function writeState(cwd, kind, value) {
  writeJson(path.join(stateDir(cwd), `${CYCLE}-${kind}.json`), value);
}

function appendJsonl(cwd, kind, rows) {
  const filePath = path.join(stateDir(cwd), `${CYCLE}-${kind}.jsonl`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, rows.map((row) => `${JSON.stringify(row)}\n`).join(""), "utf8");
}

// The stage artifacts of a cycle, in the order the harness publishes them, each
// one exactly as much of the real shape as its milestone predicate reads.
const STAGES = {
  field_landscape: (cwd) => writeState(cwd, "field-landscape", {
    cycle_id: CYCLE, projected_at: "2026-09-19T13:46:00Z", subfields: [{ subfield_id: "a", open_problems: [{ open_problem_id: "op-1" }] }],
  }),
  frontier_harvest_reviewed: (cwd) => writeState(cwd, "frontier-harvest", {
    cycle_id: CYCLE, reviewed_at: "2026-09-20T05:59:02Z",
    top_k: [{ paper_id: "doi:a", title: "A", review_status: "accepted" }, { paper_id: "doi:b", title: "B", review_status: "excluded" }],
  }),
  sota_cards: (cwd) => writeState(cwd, "sota-cards", { projected_at: "2026-09-19T22:59:47Z", cards: [{ paper_id: "doi:a" }] }),
  field_beliefs: (cwd) => writeState(cwd, "field-beliefs", { projected_at: "2026-09-19T23:06:12Z", beliefs: [{ belief_id: "b1" }] }),
  candidate_slate: (cwd) => writeState(cwd, "candidate-slate", { projected_at: "2026-09-19T23:12:32Z", candidates: [{ candidate_id: "c1" }] }),
  expert_panel: (cwd) => writeState(cwd, "expert-panel", { projected_at: "2026-09-19T23:20:41Z", ranking: [{ candidate_id: "c1" }] }),
  novelty_audit: (cwd) => writeState(cwd, "novelty-audit", { updated_at: "2026-09-19T20:34:42Z", audits: [{ candidate_id: "c1" }] }),
  candidate_feasibility: (cwd) => writeState(cwd, "candidate-feasibility", {
    updated_at: "2026-09-19T22:52:04Z",
    assessments: [{ candidate_id: "c1", verdict: "pass", reproduction_anchor: { paper_id: "doi:a", reported_value: "85%" } }],
  }),
  owner_checkpoint: (cwd) => writeState(cwd, "owner-candidates", {
    published_at: "2026-09-19T22:52:06Z", candidates: [{ candidate_id: "c1" }],
  }),
  owner_selection: (cwd) => writeState(cwd, "owner-selection", { candidate_id: "c1", note: "the owner's pick" }),
  lead_selected: (cwd) => writeState(cwd, "lab-director-hypothesis", {
    status: "selected",
    statement: "coverage, not the policy class, explains the gap",
    selected_at_epoch_ms: LEAD_MS,
    updated_at: "2026-09-20T06:02:55Z",
    validation_data_status: "materialized",
    generated_by: "followup-lab-director-38",
    lab_director_decision: { next_actions: [{ type: "gate_restart_followup", description: "adjudicate novelty" }] },
  }),
  reproduction_anchor: (cwd) => writeState(cwd, "simulation-orders", {
    updated_at: "2026-09-20T11:40:58Z", generated_by: "followup-lab-director-46", simulation_orders: [{ conditions: [] }],
  }),
  experiment_data: (cwd) => {
    const file = path.join(cwd, ".research-lab", "datasets", CYCLE, "simulations", "episodes.csv");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "episode_id,success\n1,1\n", "utf8");
  },
  analysis: (cwd) => {
    writeState(cwd, "validation-results", { validation_results: [{ validation_id: "v1" }] });
    writeState(cwd, "evidence-packets", { evidence_packets: [{ evidence_packet_id: "e1" }] });
  },
  gate_review: (cwd) => appendJsonl(cwd, "gate-review-history", [{ ts: "2026-09-20T13:00:00Z", gate_passed: false }]),
  conclusion: (cwd) => writeState(cwd, "conclusion-review", { ts: "2026-09-20T14:00:00Z", conclusion_gate_passed: true }),
};

function buildCycle(upTo) {
  const cwd = tmpdir("rl-stall-");
  fs.mkdirSync(stateDir(cwd), { recursive: true });
  for (const id of MILESTONE_IDS) {
    STAGES[id](cwd);
    if (id === upTo) break;
  }
  return cwd;
}

function addFinishedLane(cwd, { laneId, actionType, status = "completed", finishedMs }) {
  const laneDir = path.join(cwd, ".research-lab", "lanes", CYCLE, laneId);
  writeJson(path.join(laneDir, "role-plan.json"), { lane_id: laneId, role: laneId.split("-").slice(-2, -1)[0], action_type: actionType });
  writeJson(path.join(laneDir, "final-status.json"), {
    lane_id: laneId,
    status,
    failure_category: status === "failed" ? "lane_failed" : null,
    completed_at: new Date(finishedMs).toISOString(),
  });
  return laneDir;
}

// ---------------------------------------------------------------------------
// milestone derivation

test("the completed reproduction survives withdrawal of the failed experiment order", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-22: Director 2077 cited
  // Engineer 1272's completed reproduction and withdrew the failed visual
  // order. Eleven capability lanes were attributed to waiting for the anchor.
  const cwd = buildCycle("lead_selected");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-22T02:40:12Z");
  const selectedAt = Date.parse("2026-11-21T11:13:41Z");
  const directorId = "followup-lab-director-2077";
  const engineerId = "followup-engineer-1272";
  const director = addFinishedLane(cwd, {
    laneId: directorId, actionType: "blocking_lane_recovery_planning", finishedMs: now - 26 * MINUTE,
  });
  const engineer = addFinishedLane(cwd, {
    laneId: engineerId, actionType: "capability_provisioning_followup",
    finishedMs: Date.parse("2026-11-18T05:05:36Z"),
  });
  writeState(cwd, "lab-director-hypothesis", {
    status: "selected", statement: "coverage explains the performance gap", selected_at_epoch_ms: selectedAt,
    projection_source: "lab_director_lane_result", generated_by: directorId,
    validation_data_status: "needs_materialization", dataset_or_accession: "common_support_pose_v1",
  });
  writeState(cwd, "simulation-orders", {
    generated_by: directorId, updated_at: "2026-11-22T02:14:30Z", simulation_orders: null,
  });
  for (let i = 0; i < 11; i += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-engineer-${1283 + i}`, actionType: "capability_provisioning_followup",
      status: i === 4 ? "failed" : "completed", finishedMs: now - (25 - i) * MINUTE,
    });
  }
  const manifestRef = `.research-lab/artifacts/${CYCLE}/${engineerId}/reproduction/manifest.json`;
  const manifestPath = path.join(cwd, manifestRef);
  const manifest = {
    target_episodes: 500, published_success: 0.654,
    episodes: Array.from({ length: 500 }, (_, i) => ({ success: i < 334 })),
  };
  const writeReceipt = (complete) => {
    writeJson(manifestPath, { ...manifest, complete });
    const sha256 = createHash("sha256").update(fs.readFileSync(manifestPath)).digest("hex");
    writeJson(path.join(engineer, "result.json"), { extracted_json: {
      final_manifest: { path: manifestPath, sha256 }, execution_audit: { verdict: "pass" },
    } });
  };
  writeJson(path.join(director, "lab-director-research-notes.json"), {
    cycle_id: CYCLE,
    evidence_snapshot: [{ source: manifestRef }],
  });
  const csv = path.join(cwd, ".research-lab", "datasets", CYCLE, "simulations", "common_support_pose_v1", "episodes.csv");
  writeJson(path.join(path.dirname(csv), "manifest.json"), {
    request_id: "common_support_pose_v1", rows: 0, pilot: { passed: false },
  });
  fs.writeFileSync(csv, "episode_id,success\n");
  const derive = () => deriveProgress({ cwd, cycleId: CYCLE, now });
  const record = () => recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  const findings = (progress) => stallFindings({ progress, config: supervisorConfig({}), now });

  writeReceipt(false);
  const stuck = record();
  assert.equal(stuck.current_milestone, "lead_selected");
  assert.deepEqual(stuck.waiting_on, ["lead_validation_data_status=needs_materialization"]);
  assert.equal(stuck.lanes_since_milestone.by_action_type.capability_provisioning_followup.total, 11);
  const signature = "lane_churn:lead_selected:capability_provisioning_followup";
  assert.ok(findings(stuck).some((finding) => finding.signature === signature));

  writeReceipt(true);
  const advanced = record();
  assert.equal(advanced.current_milestone, "reproduction_anchor");
  assert.equal(advanced.previous_milestone, "lead_selected");
  assert.equal(advanced.next_milestone, "experiment_data");
  assert.equal(advanced.reached_at, new Date(selectedAt).toISOString());
  assert.ok(findings(advanced).some((finding) => finding.signature === "lane_churn:reproduction_anchor:capability_provisioning_followup"));

  fs.appendFileSync(manifestPath, "\n");
  assert.equal(derive().current_milestone, "lead_selected", "a changed manifest cannot satisfy the anchor");
  writeReceipt(true);
  fs.rmSync(path.join(director, "lab-director-research-notes.json"));
  assert.equal(derive().current_milestone, "lead_selected", "the accepted Director must cite the receipt");
});

test("the milestone list is the pipeline the harness actually publishes", () => {
  assert.deepEqual(MILESTONE_IDS, [
    "field_landscape",
    "frontier_harvest_reviewed",
    "sota_cards",
    "field_beliefs",
    "candidate_slate",
    "expert_panel",
    "novelty_audit",
    "candidate_feasibility",
    "owner_checkpoint",
    "owner_selection",
    "lead_selected",
    "reproduction_anchor",
    "experiment_data",
    "analysis",
    "gate_review",
    "conclusion",
  ]);
  // Every milestone has a fixture, so a new row cannot be added without one.
  assert.deepEqual(Object.keys(STAGES).sort(), [...MILESTONE_IDS].sort());
});

test("each published stage moves the milestone by exactly one", () => {
  for (const id of MILESTONE_IDS) {
    const cwd = buildCycle(id);
    const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-20T15:00:00Z") });
    assert.equal(progress.current_milestone, id, `after publishing ${id}`);
    const index = MILESTONE_IDS.indexOf(id);
    assert.equal(progress.next_milestone, MILESTONE_IDS[index + 1] || null);
  }
});

test("a published blocking conclusion review advances out of gate_review", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: 187 lanes finished
  // while progress stayed at gate_review and claimed conclusion-review had not
  // been written. Publication enters conclusion; passing remains a separate
  // scientific gate and is not weakened here.
  const cwd = buildCycle("gate_review");
  writeState(cwd, "conclusion-review", {
    ts: "2026-09-20T14:00:00Z",
    conclusion_gate_passed: false,
    conclusion_blockers: [{ blocker: "matched execution evidence is still missing" }],
  });

  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-20T15:00:00Z") });
  assert.equal(progress.current_milestone, "conclusion");
  assert.equal(progress.next_milestone, null);
});

test("a selected lead advances from the measured conclusion churn into document review", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-01: the gate passed
  // into writing and four manuscript-standard lanes finished. Progress had
  // no stage after conclusion, even with v0215 built and v0213 reviewed.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const now = Date.parse("2026-12-01T13:30:34.169Z");
  const reachedAt = "2026-12-01T07:48:41.421Z";
  writeState(cwd, "conclusion-review", { ts: reachedAt, conclusion_gate_passed: true });
  for (const [id, completedAt] of [
    ["09", "2026-12-01T08:35:23Z"], ["12", "2026-12-01T10:44:33Z"],
    ["14", "2026-12-01T11:57:58Z"], ["16", "2026-12-01T13:06:00Z"],
  ]) {
    addFinishedLane(cwd, { laneId: `followup-author-${id}`,
      actionType: "manuscript_standard_followup", finishedMs: Date.parse(completedAt) });
  }
  const config = supervisorConfig({});
  const observe = (at = now) => recordProgress({ cwd, cycleId: CYCLE, now: at }).progress;
  const gate = { ts: "2026-12-01T13:27:05.768Z", gate_passed: true, score: 77,
    owner_gate_pass: { issued_at: "2026-12-01T06:02:42Z" } };
  writeState(cwd, "gate-review", gate);
  const publish = (revision, generatedAt) => {
    const artifacts = {
      report_path: path.join(root, "reports", `${CYCLE}-research-report-v${revision}.json`),
      paper_path: path.join(root, "papers", `${CYCLE}-paper-v${revision}.json`),
    };
    for (const file of Object.values(artifacts)) {
      writeJson(file, { generated_by: "document-artifact-builder", generated_at: generatedAt, content_hash: "current-claim" });
    }
    return artifacts;
  };
  const previous = publish("0213", "2026-12-01T13:23:29.858Z");
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, {
      ts: "2026-12-01T13:24:52.234Z", [`${kind}_gate_passed`]: false,
      [`${kind}_path`]: previous[`${kind}_path`],
    });
  }
  const documentArtifacts = publish("0215", "2026-12-01T13:27:13.477Z");
  const stuck = {
    ...deriveProgress({ cwd, cycleId: CYCLE, now, pinnedReachedAtMs: Date.parse(reachedAt) }),
    current_milestone: "conclusion",
    reached_at: reachedAt,
    next_milestone: null,
    next_milestone_artifact: null,
    waiting_on: [],
  };
  writeJson(progressPath({ cwd, cycleId: CYCLE }), stuck);
  assert.equal(stuck.lanes_since_milestone.by_action_type.manuscript_standard_followup.completed, 4);
  const signature = "lane_churn:conclusion:manuscript_standard_followup";
  assert.ok(stallFindings({ progress: stuck, config, now }).some((finding) => finding.signature === signature));

  const outputs = observe();
  assert.equal(outputs.current_milestone, "document_outputs");
  assert.equal(outputs.next_milestone, "document_review", "reviews of v0213 do not cover v0215");
  assert.equal(outputs.previous_milestone, "conclusion");

  const report = buildReportReview({ cwd, cycleId: CYCLE, documentArtifacts }).review;
  const paper = buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts }).review;
  const reviewedAt = Math.max(now, Date.parse(paper.ts), Date.parse(report.ts));
  const reviewed = observe(reviewedAt);
  assert.equal(reviewed.current_milestone, "document_review");
  assert.equal(reviewed.next_milestone, "document_complete");
  assert.ok(reviewed.waiting_on.some((entry) => entry.startsWith("paper_blocker:")));
  assert.equal(report.report_gate_passed, false);
  assert.equal(paper.paper_gate_passed, false);
  assert.equal(reviewed.lanes_since_milestone.total, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-gate-review.json`))), gate);

  for (let index = 0; index < 3; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-author-${17 + index}`,
      actionType: "manuscript_standard_followup", finishedMs: reviewedAt + (index + 1) * MINUTE });
  }
  const later = reviewedAt + 4 * MINUTE;
  publish("0215", new Date(later).toISOString());
  assert.ok(stallFindings({ progress: observe(later), config, now: later })
    .some((finding) => finding.signature === "lane_churn:document_review:manuscript_standard_followup"));
});

test("document review keeps the integrated figure set through scoped repairs and verifies every input", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-01: eleven completed
  // figure repairs left document_review waiting on two existing CSVs read as
  // one path, and a three-panel inventory overwritten by a one-panel repair.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  // These repairs come after the whole-paper stages (writing_rounds.js).
  pastWritingStages(root, CYCLE);
  const reachedAt = "2026-12-01T15:34:20.238Z";
  const now = Date.parse("2026-12-01T20:09:58.094Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const observe = (at) => recordProgress({ cwd, cycleId: CYCLE, now: at }).progress;
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find((finding) => finding.signature === "lane_churn:document_review:figure_submission_discipline_followup");
  const report = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const paper = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const documentArtifacts = { report_path: report, paper_path: paper };
  const output = { generated_by: "document-artifact-builder", generated_at: reachedAt, content_hash: "current-claim" };
  writeJson(report, output);
  writeJson(paper, output);
  writeState(cwd, "gate-review", { ts: reachedAt, gate_passed: true });
  writeState(cwd, "report-review", { ts: reachedAt, report_path: report, report_gate_passed: true });
  const source = (name) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, "seed,value\n1,0.3\n");
    return file;
  };
  const seeds = source("per_seed_contrasts.csv");
  const primary = source("primary_contrasts.csv");
  const joined = `${seeds}; ${primary}`;
  const reportedBlockers = [
    `yaw-gap-seed-distribution: source artifact is not on disk (${joined})`,
    `yaw-gap-seed-distribution: on-image claims have not been verified against ${joined}`,
    "paper integration needs at least three inserted figure panels",
  ];
  writeState(cwd, "paper-review", {
    ts: reachedAt, paper_path: paper, paper_gate_passed: false, paper_blockers: reportedBlockers,
  });
  assert.equal(observe(Date.parse(reachedAt)).current_milestone, "document_review");

  const makeFigure = (id, name, sourceArtifact) => {
    const image = path.join(root, `${name}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, 1));
    return { id, path: image, source_artifact: sourceArtifact, generator: source("draw.py"),
      caption: "Paired estimates across fixed starts.",
      claim_carried: "The comparison holds each physical start fixed while varying the observation cut and displays both paired policy outcomes for every seed.",
      layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  };
  const figures = [makeFigure("yaw-claim-1", "distribution", `${seeds}; primary_contrasts.csv`),
    makeFigure("yaw-claim-2", "rates", seeds), makeFigure("yaw-claim-3", "intervals", primary)];
  const lane = (id, actionType, finishedMs, payload, metadata) => {
    const dir = addFinishedLane(cwd, { laneId: id, actionType, finishedMs });
    if (metadata) writeJson(path.join(dir, "role-plan.json"), {
      role: id.split("-")[1], action_type: actionType, planner_metadata: metadata,
    });
    if (payload) {
      const result = path.join(dir, "result.json");
      writeJson(result, { status: "completed", extracted_json: payload });
      const finished = new Date(finishedMs);
      fs.utimesSync(result, finished, finished);
    }
    return dir;
  };
  const repairType = "figure_submission_discipline_followup";
  lane("followup-illustrator-16", "paper_integration_followup", now - 20 * MINUTE, { figures });
  for (let index = 0; index < 10; index += 1) {
    lane(`followup-illustrator-${index + 1}`, repairType, now - (35 - index) * MINUTE);
  }
  const wrongId = makeFigure("yaw-gap-seed-distribution", "renamed", joined);
  lane("followup-illustrator-18", repairType, now - 7 * MINUTE, { figures: [wrongId] }, {
    target_rubric: "figure_evidence", blocker_reasons: ["yaw-claim-1: name the existing source file"],
  });
  const stuck = observe(now);
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.reached_at, reachedAt);
  assert.deepEqual(stuck.waiting_on, reportedBlockers.map((blocker) => `paper_blocker: ${blocker}`));
  assert.equal(stuck.lanes_since_milestone.by_action_type[repairType].completed, 11);
  assert.ok(churn(stuck));

  const prose = "The comparison held the checkpoints and the physical starts fixed and measured terminal success on every eligible start in the panel.";
  const manifestPath = path.join(root, "figure-deck.json");
  writeJson(manifestPath, { pptx_generation_method: "python-pptx", slides: [] });
  const figureDeck = { pptx_path: source("figure-deck.pptx"), manifest_path: manifestPath, policy: "SVG artwork" };
  const rebuild = () => {
    const authored = collectAuthoredDocument({ root, cycleId: CYCLE });
    const document = applyAuthoredDocument({
      ...output, ...MAIN_FLOATS,
      title: "Paired observation cuts change the policy gap",
      abstract: { background: prose, methods: prose, results: `The correlation was 0.984. ${prose}`, interpretation: prose },
      results: [...figures.map(({ id }, index) => `Figure ${index + 1} (${id}) shows the measured contrast for each eligible fit on the shared panel of starts.`),
        ...Array(12).fill(prose)],
      references: Array.from({ length: 5 }, (_, index) => ({
        title: `Indexed study ${index}`, type: "article", pmid: String(index + 1), cited_by_count: 300,
      })),
      data_code_availability: [
        "The supplementary repository contains the input tables and scripts that regenerate the reported statistics.",
        "The per-seed input records each matched start and the primary table records the estimates. Run the plotting script against those two CSVs to reproduce the distribution and intervals.",
      ],
      figure_deck: figureDeck,
      supplementary_tables: { model_feasibility: seeds, category_background_normalized: seeds, validation_panels: primary },
      contribution_type: "method", ai_use_disclosure: AI_USE_DISCLOSURE,
      controls_that_reproduce_the_result: [],
    }, authored);
    writeJson(paper, document);
    return document;
  };
  const evaluate = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts }).review;
  const restored = rebuild();
  assert.deepEqual(restored.figures.map(({ id }) => id), figures.map(({ id }) => id));
  assert.deepEqual(restored.figure_panels[0].source_tables, [seeds, primary]);
  assert.ok([seeds, primary].every((file) => citedArtifacts(restored).some((entry) => entry.path === file && entry.present)));
  let review = evaluate();
  assert.equal(review.paper_integration_gate_passed, true);
  assert.equal(review.paper_gate_passed, false);
  const requests = new Map(review.figure_verification_requests.map((request) => [request.figure_id, request]));
  assert.deepEqual(requests.get(figures[0].id)?.source_tables, [seeds, primary]);

  const recordVerdict = (id, request, checked, discrepancies = []) => {
    const dir = lane(`followup-gatekeeper-${id}`, "figure_claim_verification", now + id,
      null, { figure_verification_request: request });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: request.figure_id, verified: discrepancies.length === 0, checked_against: checked.join(", "),
      checked_sources: checked, discrepancies, review_evidence: figureReviewEvidence(request),
    }] });
  };
  recordVerdict(1, requests.get(figures[0].id), [seeds]);
  recordVerdict(2, requests.get(figures[1].id), [seeds], ["The figure needs its population label."]);
  recordVerdict(3, requests.get(figures[2].id), [primary]);
  review = evaluate();
  assert.equal(review.paper_gate_passed, false);
  assert.deepEqual(review.figure_verification_requests.map(({ figure_id }) => figure_id), [figures[0].id]);
  const repair = review.recommended_followup_actions.find((action) => action.type === repairType);
  assert.deepEqual(repair.figure_repair_request, { figure_id: figures[1].id, image_path: figures[1].path });
  const revised = makeFigure(figures[1].id, "rates-revised", null);
  revised.source_tables = [seeds];
  lane("followup-illustrator-19", repairType, now + 1000, { figures: [revised] },
    { target_rubric: repair.target_rubric, figure_repair_request: repair.figure_repair_request });
  assert.deepEqual(rebuild().figures.map(({ path: image }) => image), [figures[0].path, revised.path, figures[2].path]);
  review = evaluate();
  const newRequest = review.figure_verification_requests.find(({ figure_id }) => figure_id === revised.id);
  assert.notEqual(newRequest.input_binding, requests.get(revised.id).input_binding);
  recordVerdict(4, newRequest, [seeds]);
  recordVerdict(5, requests.get(figures[0].id), [seeds, primary]);
  fs.appendFileSync(primary, "2,0.4\n");
  review = evaluate();
  assert.equal(review.paper_gate_passed, false, "a change to the second CSV invalidates its verdict");
  assert.deepEqual(review.figure_verification_requests.map(({ figure_id }) => figure_id), [figures[0].id, figures[2].id]);
  review.figure_verification_requests.forEach((request, index) => recordVerdict(6 + index, request, request.source_tables));
  review = evaluate();
  assert.equal(review.paper_gate_passed, true, JSON.stringify(review.paper_blockers));
  const advanced = observe(now + MINUTE);
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(advanced.advanced, true);
  assert.equal(churn(advanced), undefined);
});

test("document review advances when figure verdicts read the pinned inputs", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-03: six figure audits
  // finished at document_review. Gatekeepers 2389 and 2391 received the same
  // binding but read a ranked plot and a histogram at the same image path.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  pastWritingStages(root, CYCLE);
  const reachedAt = "2026-12-02T23:04:41.491Z";
  const now = Date.parse("2026-12-03T08:42:54.147Z");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(reachedAt) });
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: reachedAt };
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts: reachedAt, gate_passed: true });
  writeState(cwd, "report-review", { ts: reachedAt, report_path: reportPath, report_gate_passed: true });
  const file = (name, contents) => {
    const target = path.join(root, name);
    fs.writeFileSync(target, contents);
    return target;
  };
  const primary = file("primary_contrasts.csv", "estimate,lower,upper\n0.31,0.06,0.56\n");
  const seeds = file("per_seed_neighborhood_contrasts.csv", "seed,contrast\n1,0.31\n");
  const generator = file("draw.py", "# fixture\n");
  const rankedPlot = Buffer.alloc(8192, 1);
  const builtImage = (name, contents) => {
    const image = file(name, contents);
    writeFigureManifest(image);
    return image;
  };
  const figures = ["yaw-cut-rates", "yaw-gap-distribution", "yaw-boundary-schematic"].map((id) => ({
    id, path: builtImage(`${id}.png`, rankedPlot), source_tables: [seeds, primary], generator,
    caption: contractCaption("Comparisons across fixed starts."),
    claim_carried: "The comparison holds each physical start and checkpoint fixed and displays paired terminal-success outcomes for every eligible start.",
    ...COMPOSITE, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 },
  }));
  const prose = "The paired comparison holds each physical start and checkpoint fixed and measures two policies under each convention.";
  const paper = applyAuthoredDocument({
    ...pair, ...MAIN_FLOATS,
    target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines",
      checked_on: "2026-12-03", format: { figure_submission: "direct_image_files" },
      standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-03", acceptance_rate: 0.85,
        evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
    supplementary_tables: { model_feasibility: primary, category_background_normalized: primary, validation_panels: primary },
  }, {
    ...DESIGNED_SET,
    figures, figure_panels: figures.map((figure) => ({
      figure_id: figure.id, image_path: figure.path, source_tables: figure.source_tables,
      caption: figure.caption, detailed_explanation: figure.claim_carried,
    })),
    contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE, evaluation_scale: { matches_venue_norm: true },
    manuscript: {
      title: "Paired observation cuts change the policy gap",
      abstract: { background: prose, methods: prose, results: `The 95% confidence interval was 0.06 to 0.56. ${prose}`, interpretation: prose },
      references: Array.from({ length: 5 }, (_, i) => ({ title: `Study ${i}`, type: "article", pmid: String(i + 1), cited_by_count: 300 })),
      sections: [{ heading: "Results", body: [...figures.map(({ id }) => `Figure ${id} shows the results.`), citesPanels(figures.length), ...Array(12).fill(prose)].join("\n\n") },
        { heading: "Data and Code Availability", body: `The supplement contains the outcome tables and scripts needed to reproduce this study. ${prose} Run the plotting script against the two archived tables to regenerate the estimates and intervals.` }],
    },
    numbers_manifest: ["0.31", "0.06", "0.56"].map((value) => ({ value, source_artifact: primary })),
  });
  writeJson(paperPath, paper);
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const [rates, distribution, schematic] = review().figure_verification_requests;
  const observe = (at) => recordProgress({ cwd, cycleId: CYCLE, now: at }).progress;
  assert.equal(observe(Date.parse(reachedAt)).current_milestone, "document_review");
  t.mock.timers.setTime(now);
  const lane = (id, request, verdict) => {
    const dir = addFinishedLane(cwd, { laneId: `followup-gatekeeper-${id}`, actionType: "figure_claim_verification",
      finishedMs: now - (2405 - id) * MINUTE });
    writeJson(path.join(dir, "role-plan.json"), { role: "gatekeeper", action_type: "figure_claim_verification",
      planner_metadata: { figure_verification_request: request } });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: request.figure_id, verified: true, checked_sources: request.source_tables,
      checked_against: request.source_tables.join(", "), discrepancies: [], ...verdict,
    }] });
  };
  const histogram = Buffer.alloc(8192, 2);
  fs.writeFileSync(distribution.image_path, histogram);
  fs.appendFileSync(seeds, "2,0.12\n");
  assert.ok(distribution.review_inputs?.image, "the assigned audit needs a pinned image");
  const observed = figureReviewEvidence(distribution);
  assert.equal(observed.image_sha256, createHash("sha256").update(rankedPlot).digest("hex"));
  assert.notEqual(observed.source_sha256[0], createHash("sha256").update(fs.readFileSync(seeds)).digest("hex"));
  lane(2387, distribution, { review_evidence: observed });
  lane(2389, distribution, { review_evidence: observed });
  lane(2391, distribution, { verified: false, discrepancies: ["The assigned image was replaced by a histogram."],
    review_evidence: { ...observed, image_sha256: createHash("sha256").update(histogram).digest("hex") } });
  for (const id of [2393, 2394, 2396]) {
    lane(id, rates, { verified: false, discrepancies: ["The displayed rates are reversed."], review_evidence: figureReviewEvidence(rates) });
  }
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === "lane_churn:document_review:figure_claim_verification");
  const stale = review();
  assert.equal(stale.paper_gate_passed, false);
  const stuck = observe(now);
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type.figure_claim_verification.completed, 6);
  assert.equal(stuck.next_milestone, "document_complete");
  assert.ok(stuck.waiting_on.some((reason) => reason.startsWith("paper_blocker: yaw-gap-distribution:")));
  assert.ok(churn(stuck));

  // A refresh can restore the exact reviewed bytes at different mtimes.
  fs.writeFileSync(distribution.image_path, rankedPlot);
  fs.copyFileSync(distribution.review_inputs.source_tables[0].path, seeds);
  const restored = review();
  assert.ok(!restored.figure_verification_requests.some(({ figure_id }) => figure_id === distribution.figure_id));
  assert.ok(restored.recommended_followup_actions.some((action) =>
    action.figure_repair_request?.figure_id === rates.figure_id));
  fs.writeFileSync(rates.image_path, Buffer.alloc(8192, 3));
  // The repair is a build of the figure kit: a new image, and the manifest of its checks.
  writeFigureManifest(rates.image_path);
  const repaired = review().figure_verification_requests.find(({ figure_id }) => figure_id === rates.figure_id);
  lane(2400, repaired, { review_evidence: figureReviewEvidence(repaired) });
  lane(2401, schematic, { review_evidence: figureReviewEvidence(schematic) });
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = observe(now);
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("document review keeps verified panels when citation-only work returned a redraw", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-01: after 28 author
  // followups, Illustrator 28's response to R27 (g) displaced Illustrator 27's
  // three-panel inventory. Gatekeeper 2292 verified the displaced first panel.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  // These repairs come after the whole-paper stages (writing_rounds.js).
  pastWritingStages(root, CYCLE);
  const reachedAt = "2026-12-01T15:34:20.238Z";
  const now = Date.parse("2026-12-01T22:42:38.599Z");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(reachedAt) });
  const observe = (at) => recordProgress({ cwd, cycleId: CYCLE, now: at }).progress;
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === "lane_churn:document_review:manuscript_standard_followup");
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const output = { generated_by: "document-artifact-builder", generated_at: reachedAt, content_hash: "current-claim" };
  writeJson(reportPath, output);
  writeJson(paperPath, output);
  writeState(cwd, "gate-review", { ts: reachedAt, gate_passed: true });
  writeState(cwd, "report-review", { ts: reachedAt, report_path: reportPath, report_gate_passed: true });
  writeState(cwd, "paper-review", { ts: reachedAt, paper_path: paperPath, paper_gate_passed: false });
  assert.equal(observe(Date.parse(reachedAt)).current_milestone, "document_review");
  t.mock.timers.setTime(now);

  const file = (name, contents) => {
    const target = path.join(root, name);
    fs.writeFileSync(target, contents);
    return target;
  };
  const seeds = file("per_seed_contrasts.csv", "seed,value\n1,0.3\n");
  const primary = file("primary_contrasts.csv", "contrast,value\n1,0.3\n");
  const paired = file("paired_recipe_outcomes.csv", "seed,success\n1,1\n");
  const generator = file("draw.py", "# fixture\n");
  const figure = (number, sources, lane) => ({
    id: `yaw-claim-${number}`, path: file(`${lane}-panel-${number}.png`, Buffer.alloc(8192, lane)),
    source_tables: sources, generator, caption: "Matched starts.",
    claim_carried: "The comparison holds the physical starts and checkpoints fixed and reports terminal success for the eligible seeds under each observation cut.",
    layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 },
  });
  const figures = [figure(1, [seeds, primary], 27), figure(2, [paired], 27), figure(3, [primary], 27)];
  const manuscriptType = "manuscript_standard_followup";
  const drawType = "figure_submission_discipline_followup";
  const lane = (role, number, actionType, minutesAgo, payload, metadata) => {
    const laneId = `followup-${role}-${number}`;
    const finishedMs = now - minutesAgo * MINUTE;
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs });
    if (metadata) writeJson(path.join(dir, "role-plan.json"), {
      role, action_type: actionType, planner_metadata: metadata,
    });
    if (payload) {
      const result = path.join(dir, "result.json");
      writeJson(result, { status: "completed", extracted_json: payload });
      fs.utimesSync(result, new Date(finishedMs), new Date(finishedMs));
    }
    return dir;
  };
  const prose = "The comparison held the checkpoints and the physical starts fixed and measured terminal success on every eligible start in the panel.";
  const body = [...figures.map(({ id }) => `Figure ${id} shows the measured contrast for each eligible fit on the matched panel of physical starts.`),
    ...Array(12).fill(prose)].join("\n\n");
  for (let index = 31; index <= 58; index += 1) {
    lane("author", index, manuscriptType, 59 - index, index === 58 ? {
      manuscript: { sections: [{ heading: "Results", body }] },
    } : null);
  }
  lane("illustrator", 27, "paper_integration_followup", 17, { figures });
  const manifestPath = path.join(root, "figure-deck.json");
  writeJson(manifestPath, { pptx_generation_method: "python-pptx", slides: [] });
  const basePaper = {
    ...output, ...MAIN_FLOATS,
    title: "Paired observation cuts change the policy gap",
    abstract: { background: prose, methods: prose, results: `The correlation was 0.984. ${prose}`, interpretation: prose },
    references: Array.from({ length: 5 }, (_, index) => ({
      title: `Indexed study ${index}`, type: "article", pmid: String(index + 1), cited_by_count: 300,
    })),
    data_code_availability: [
      "The supplementary repository contains the input tables and scripts that regenerate the reported statistics.",
      "The per-seed input records each matched start and the primary table records the estimates. Run the plotting script against those two CSVs to reproduce the distribution and intervals.",
    ],
    figure_deck: { pptx_path: file("figure-deck.pptx", "fixture"), manifest_path: manifestPath, policy: "SVG artwork" },
    supplementary_tables: { model_feasibility: seeds, category_background_normalized: paired, validation_panels: primary },
    contribution_type: "method", ai_use_disclosure: AI_USE_DISCLOSURE,
    controls_that_reproduce_the_result: [],
  };
  const rebuild = () => applyAuthoredDocument({ ...basePaper }, collectAuthoredDocument({ root, cycleId: CYCLE }));
  const review = (paper) => {
    writeJson(paperPath, paper);
    return buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  };
  const verify = (number, request) => {
    const dir = lane("gatekeeper", number, "figure_claim_verification", 4, null, {
      figure_verification_request: request,
    });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: request.figure_id, verified: true, checked_sources: request.source_tables,
      checked_against: request.source_tables.join(", "), discrepancies: [], review_evidence: figureReviewEvidence(request),
    }] });
  };
  const integrated = rebuild();
  verify(2292, review(integrated).figure_verification_requests[0]);
  const redraw = [figure(1, [seeds, primary], 28), figure(2, [paired], 28)];
  lane("illustrator", 28, drawType, 8, { figures: redraw }, {
    target_rubric: "figures_cited_and_reproducible",
    blocker_reasons: [1, 2, 3].map((n) => `R27 (g): Figure ${n} is not the subject of any sentence`),
  });
  // Replay the persisted projection that the maintainer's lane_churn read.
  review({ ...integrated, figures: redraw, figure_panels: redraw.map((panel, index) => ({
    ...integrated.figure_panels[index], image_path: panel.path,
  })) });
  const stuck = observe(now);
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type[manuscriptType].completed, 28);
  assert.ok(churn(stuck));
  assert.deepEqual(stuck.waiting_on, [
    `paper_blocker: yaw-claim-1: on-image claims have not been verified against ${seeds}; ${primary}`,
    `paper_blocker: yaw-claim-2: on-image claims have not been verified against ${paired}`,
    "paper_blocker: paper integration needs at least three inserted figure panels",
  ]);

  const restored = rebuild();
  assert.deepEqual(restored.figures.map(({ path: image }) => image), figures.map(({ path: image }) => image));
  const pending = review(restored);
  assert.equal(pending.paper_integration_gate_passed, true);
  assert.equal(pending.paper_gate_passed, false);
  assert.deepEqual(pending.figure_verification_requests.map(({ figure_id: id }) => id), ["yaw-claim-2", "yaw-claim-3"]);
  assert.ok(!pending.recommended_followup_actions.some(({ type }) => type === drawType));

  const uncitedPaper = {
    ...restored, sections: [], results: [prose.repeat(12)],
    figure_panels: restored.figure_panels.map((panel) => ({ ...panel, caption: `Figure ${panel.figure_number}` })),
  };
  const uncited = review(uncitedPaper);
  const citationActions = uncited.recommended_followup_actions.filter(({ type, target_rubric }) =>
    type === drawType || target_rubric === "figure_evidence");
  assert.equal(citationActions.filter(({ preferred_role }) => preferred_role === "author").length, 3);
  assert.ok(!citationActions.some(({ preferred_role }) => preferred_role === "illustrator"));
  const mixed = review({ ...uncitedPaper, figures: restored.figures.map((panel) => ({ ...panel, generator: null })) });
  const production = mixed.recommended_followup_actions.find(({ type }) => type === drawType);
  assert.equal(production.preferred_role, "illustrator");
  assert.deepEqual(production.blocker_reasons, ["Section 8.8: every figure must name the generator script that drew it"]);
  pending.figure_verification_requests.forEach((request, index) => verify(2293 + index, request));
  const passed = review(restored);
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = observe(now + MINUTE);
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("a writing-guide verdict is consumed before a queued manuscript revision is published", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-02: 16 paper followups
  // finished in document_review. Gatekeeper 2305's request named one v0215
  // TeX hash and three images, but the files it opened belonged to a later render.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  // The render is held for its review in the rounds that follow the whole-paper
  // stages (writing_rounds.js); during those stages the paper is being replaced.
  pastWritingStages(root, CYCLE);
  const reached = Date.parse("2026-12-02T07:04:51.942Z");
  const now = Date.parse("2026-12-02T09:27:21.500Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");
  const deckManifest = path.join(root, "deck.json");
  writeJson(deckManifest, { pptx_generation_method: "python-pptx", slides: [] });
  t.mock.method(require("../src/reporting/figure_deck"), "buildFigureDeck",
    () => ({ manifest_path: deckManifest, pptx_path: "fixture.pptx", policy: "SVG artwork" }));
  const { buildDocumentArtifacts } = require("../src/reporting/document_artifacts");
  const compiler = path.join(cwd, "pdflatex");
  fs.writeFileSync(compiler, `#!/usr/bin/env node
if (process.argv.includes("--version")) process.exit(0);
const tex = process.argv.at(-1);
require("node:fs").writeFileSync(tex.replace(/\\.tex$/, ".pdf"), "PDF fixture " + Math.random());
`, { mode: 0o755 });
  const oldCompiler = process.env.RESEARCHLAB_PDFLATEX;
  process.env.RESEARCHLAB_PDFLATEX = compiler;
  t.after(() => {
    if (oldCompiler === undefined) delete process.env.RESEARCHLAB_PDFLATEX;
    else process.env.RESEARCHLAB_PDFLATEX = oldCompiler;
  });

  const gateReview = { ts: new Date(reached).toISOString(), gate_passed: true };
  writeState(cwd, "gate-review", gateReview);
  const build = () => buildDocumentArtifacts({
    cwd, cycleId: CYCLE, gateReview,
    researcherView: { focus_hypotheses: [{ hypothesis_id: "test-lead", statement: "The comparison changes a measured gap." }] },
  });
  const lane = (laneId, actionType, age, extracted) => {
    const finishedMs = now - age * MINUTE;
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs });
    if (extracted) {
      const result = path.join(dir, "result.json");
      writeJson(result, { status: "completed", extracted_json: extracted });
      fs.utimesSync(result, new Date(finishedMs), new Date(finishedMs));
    }
    return dir;
  };
  const prose = "The comparison held both the checkpoints and the physical starts fixed and measured terminal success on every eligible start in the panel.";
  const csv = path.join(root, "evidence.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(csv, "seed,value\n1,0.3\n");
  fs.writeFileSync(generator, "# fixture");
  const figures = [1, 2, 3].map((n) => {
    const image = path.join(root, `panel-${n}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, n));
    return { id: `yaw-panel-${n}`, path: image, caption: "Matched starts.", claim_carried: prose,
      source_tables: [csv], generator,
      layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const title = "A paired observation audit measures the policy gap";
  const actionType = "paper_high_impact_followup";
  lane("followup-illustrator-49", "paper_integration_followup", 148, { figures });
  writeLaneFloats(lane("followup-author-89", actionType, 147, {
    contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    supplementary_material: [{ id: "S1", kind: "table", title: "Model feasibility", source_artifact: csv }],
    manuscript: {
      title,
      abstract: { background: prose, methods: prose, results: `The correlation was 0.984. ${prose}`, interpretation: prose },
      ...LANE_FLOATS,
      sections: [
        { heading: "Results", body: [CITES_MAIN_FLOATS, ...figures.map(({ id }) => `Figure ${id} shows the measured contrast across eligible physical starts.`),
          ...Array(12).fill(prose)].join("\n\n") },
        { heading: "Data and Code Availability", body: `The repository contains the data and scripts that regenerate the reported statistics. ${prose} The supplement links each figure to its analysis table and provides the command to rebuild it.` },
      ],
      references: Array.from({ length: 5 }, (_, n) => ({
        title: `Indexed study ${n}`, type: "article", pmid: String(n + 1), cited_by_count: 300,
      })),
    },
  }));
  const first = build();
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: first }).review;
  writeState(cwd, "report-review", { ts: gateReview.ts, report_path: first.report_path, report_gate_passed: true });
  const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const writeVerdict = (n, request, evidence, violations) => {
    const dir = lane(`followup-gatekeeper-${n}`, "writing_guide_review", 1, {});
    writeJson(path.join(dir, "role-plan.json"), { action_type: "writing_guide_review",
      planner_metadata: { guide_review_request: request } });
    writeJson(path.join(dir, "guide-review.json"), {
      paper_hash: request.paper_hash, review_evidence: evidence,
      guide_review: { verdict: violations.length ? "fail" : "pass", violations,
        figures: request.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })) },
    });
  };
  const identityFinding = { rule: "§8.8 Manifest", owner: "author", quote: "Requested TeX differs from on-disk TeX" };
  writeState(cwd, "paper-review", { ts: gateReview.ts, paper_path: first.paper_path,
    paper_gate_passed: false, paper_blockers: ["[review of an earlier render, followup-gatekeeper-2305] " + identityFinding.quote] });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);
  for (let i = 0; i < 16; i += 1) {
    lane(`followup-author-${90 + i}`, actionType, 20 - i,
      i === 15 ? { manuscript: { title: `${title} on matched starts` } } : null);
  }
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${actionType}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type[actionType].completed, 16);
  assert.match(stuck.waiting_on[0], /2305.*Requested TeX differs/);
  assert.ok(churn(stuck));

  const pending = review();
  const request = pending.writing_guide_review_request;
  writeVerdict(2305, { ...request, bundle_version: undefined }, { tex_sha256: "different-render" }, [identityFinding]);
  assert.equal(review().writing_guide_review, null);
  assert.notEqual(request.paper_tex_path, first.paper_tex_path);
  assert.deepEqual(request.figure_images.map(({ embedded_path }) => embedded_path), figures.map(({ path: image }) => image));
  for (const image of request.figure_images) {
    assert.ok(fs.readFileSync(request.paper_tex_path, "utf8").includes(`{${image.tex_reference}}`));
    assert.equal(path.resolve(path.dirname(request.paper_tex_path), image.tex_reference), image.path);
    assert.equal(digest(image.path), digest(image.embedded_path));
  }
  const packaged = buildSubmissionPackage({ root, cycleId: CYCLE, paperPath: first.paper_path });
  const packagedFigures = packaged.parts.manuscript.filter(({ role }) => role === "manuscript_figure");
  assert.deepEqual(packagedFigures.map(({ bundle_name, present }) => [bundle_name, present]),
    request.figure_images.map(({ tex_reference }) => [tex_reference, true]));
  const evidence = {
    tex_sha256: digest(request.paper_tex_path), pdf_sha256: digest(request.paper_pdf_path),
    figure_sha256: request.figure_images.map(({ path: image }) => digest(image)),
  };
  assert.equal(build().paper_path, first.paper_path);
  assert.equal(digest(first.paper_tex_path), evidence.tex_sha256, "finished author work cannot overwrite the pending render");

  writeVerdict(2307, request, { ...evidence, pdf_sha256: "wrong-pdf" }, []);
  assert.equal(review().paper_gate_passed, false);
  assert.equal(review().writing_guide_review_pending, true);
  for (const [i, figure] of pending.figure_verification_requests.entries()) {
    const dir = lane(`followup-gatekeeper-${2300 + i}`, "figure_claim_verification", 3, {});
    writeJson(path.join(dir, "role-plan.json"), { role: "gatekeeper", action_type: "figure_claim_verification",
      planner_metadata: { figure_verification_request: figure } });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: figure.figure_id, verified: true, checked_sources: figure.source_tables,
      checked_against: csv, discrepancies: [], review_evidence: figureReviewEvidence(figure),
    }] });
  }
  writeVerdict(2307, request, evidence, []);
  // OWNER DECISION 2026-12-03: the writing guide passing leaves the paper's
  // science to its referees, who read the same render; it stays held for them.
  const refereed = review();
  assert.equal(refereed.paper_gate_passed, false);
  assert.equal(refereed.writing_guide_review_pending, true);
  assert.ok(refereed.paper_blockers.some((reason) => /no independent referee review/.test(reason)), JSON.stringify(refereed.paper_blockers));
  assert.deepEqual(refereed.recommended_followup_actions.filter(({ preferred_role }) => preferred_role === "gatekeeper").map(({ type }) => type),
    ["paper_referee_novelty_review", "paper_referee_experiments_review", "paper_concept_figure_review"]);
  assert.equal(refereed.recommended_followup_actions[0].referee_review_request.paper_tex_path, request.paper_tex_path);
  assert.equal(build().paper_path, first.paper_path);
  assert.equal(digest(first.paper_tex_path), evidence.tex_sha256, "nor can it overwrite the render its referees are reading");
  refereesAccept(root, CYCLE, request);
  build(); // The production refresh builds first, then consumes the review.
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  assert.equal(passed.decision_reason,
    "high-impact manuscript gate passed; referees: novelty and significance 7/10 accept, case for the claim lowest 4/5; experiments and statistics 7/10 accept;"
      + " the concept figure lowest criterion 4/5",
    "a pass reports what the referees would decide");
  assert.equal(passed.referee_review.mean_score, 7);
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);

  build();
  assert.notEqual(digest(first.paper_tex_path), evidence.tex_sha256);
  assert.equal(digest(request.paper_tex_path), evidence.tex_sha256, "the old review bundle keeps its bytes");
  const next = review();
  assert.equal(next.writing_guide_review_pending, true);
  const nextRequest = next.writing_guide_review_request;
  writeVerdict(2308, nextRequest, { ...evidence, tex_sha256: digest(nextRequest.paper_tex_path),
    pdf_sha256: digest(nextRequest.paper_pdf_path) }, [{ rule: "R1", owner: "author", quote: "Title needs the comparison" }]);
  // One reviewer's findings wait for the others': each writer gets one lane per render.
  const reviewing = review();
  assert.equal(reviewing.writing_rounds.round, "reviews_in_progress");
  assert.ok(!reviewing.recommended_followup_actions.some(({ preferred_role }) => preferred_role === "author" || preferred_role === "illustrator"));
  refereesAccept(root, CYCLE, nextRequest, 9710);
  const rejected = review();
  assert.equal(rejected.paper_gate_passed, false);
  assert.ok(rejected.recommended_followup_actions.some(({ target_rubric }) => target_rubric === "writing_guide_text"));
  assert.equal(digest(build().paper_pdf_path), digest(nextRequest.paper_pdf_path));
  assert.equal(review().writing_guide_review.lane_id, "followup-gatekeeper-2308");
});

test("completed document drafts leave submitted work available for the paper gate", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-02: 23 integration lanes
  // finished at document_review. Partial figure output displaced a three-panel
  // set, and even an integrated direct-image paper was held on the fallback PPT.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  // These repairs come after the whole-paper stages (writing_rounds.js).
  pastWritingStages(root, CYCLE);
  const reached = Date.parse("2026-12-02T07:05:36.511Z");
  const now = Date.parse("2026-12-02T14:52:12.511Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(paperPath, pair);
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  const waiting = [
    "no core quantitative result: report either a concordance or correlation figure, or at least three artifact-bound numbers with an uncertainty statement",
    "R24: reference list needs at least 5 article references",
    "R24: reference list needs at least 4 verified DOI/PMID/PMCID/trusted-source article references",
    "data/code availability statement is incomplete: it does not say how the reported numbers are regenerated from what ships",
  ];
  writeState(cwd, "paper-review", { ts, paper_path: paperPath, paper_gate_passed: false, paper_blockers: waiting });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);
  const lane = (laneId, actionType, minutesAgo, payload, status) => {
    const finishedMs = now - minutesAgo * MINUTE;
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs, status });
    if (payload) {
      const resultPath = path.join(dir, "result.json");
      writeJson(resultPath, { status: "completed", extracted_json: payload });
      fs.utimesSync(resultPath, new Date(finishedMs), new Date(finishedMs));
    }
    return dir;
  };
  const source = path.join(root, "contrasts.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(source, "pair,value\n1,0.3\n");
  fs.writeFileSync(generator, "# fixture");
  const prose = "The comparison holds each physical start fixed while varying the observation cut and displays both paired policy outcomes for every eligible fit.";
  const figures = ["yaw-cut-rates", "yaw-gap-distribution", "yaw-boundary-schematic"].map((id, i) => {
    const image = path.join(root, `${id}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, i + 1));
    writeFigureManifest(image);
    return { id, path: image, source_tables: [source], generator, caption: contractCaption("Comparison on matched starts."),
      claim_carried: prose, ...COMPOSITE, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const integration = "paper_integration_followup";
  for (let i = 0; i < 22; i += 1) {
    lane(`followup-illustrator-${60 + i}`, integration, 42 - i, null, i < 2 ? "failed" : "completed");
  }
  lane("followup-illustrator-97", integration, 4, { figures, ...DRAWN_SET });
  lane("followup-illustrator-98", "figure_submission_discipline_followup", 3, { status: "partial", figures: [figures[0]] });
  const references = Array.from({ length: 5 }, (_, i) => ({
    type: "article", title: `Indexed study ${i}`, pmid: String(i + 1), cited_by_count: 300,
  }));
  lane("followup-author-177", "paper_high_impact_followup", 9, {
    status: "submitted",
    manuscript: {
      title: "Paired observation cuts change the policy gap",
      abstract: { background: prose, methods: prose, results: `The 95% confidence interval was 0.06 to 0.56. ${prose}`, interpretation: prose },
      references,
      sections: [
        { heading: "Results", body: [...figures.map(({ id }) => `Figure ${id} shows the comparison.`), citesPanels(figures.length), ...Array(12).fill(prose)].join("\n\n") },
        { heading: "Data and Code Availability", body: `The supplementary repository contains the input tables and scripts that regenerate the reported statistics. ${prose} Run the plotting script against the archived table to reproduce the distribution and intervals.` },
      ],
    },
    numbers_manifest: ["0.31", "0.06", "0.56", "46 fits"].map((value) => ({ value, source_artifact: source })),
    contribution_type: "method", ai_use_disclosure: AI_USE_DISCLOSURE,
    controls_that_reproduce_the_result: [],
  });
  lane("followup-author-179", "paper_high_impact_followup", 5, {
    status: "incomplete",
    manuscript: { references: references.slice(0, 2), sections: [{ heading: "Results", body: prose }] },
    numbers_manifest: [{ value: "0.31", source_artifact: source }],
    additional_experiments_requested: [{ claim_it_would_support: "The effect transfers to another task.",
      experiment: "Evaluate the two policies on the second task." }],
  });
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${integration}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.next_milestone, "document_complete");
  assert.deepEqual(stuck.waiting_on, waiting.map((reason) => `paper_blocker: ${reason}`));
  assert.equal(stuck.lanes_since_milestone.by_action_type[integration].completed, 21);
  assert.equal(stuck.lanes_since_milestone.by_action_type[integration].failed, 2);
  assert.ok(churn(stuck));

  const authored = collectAuthoredDocument({ root, cycleId: CYCLE });
  assert.match(authored.provenance.illustrator_lane_result, /followup-illustrator-97/);
  assert.match(authored.provenance.author_lane_result, /followup-author-177/);
  assert.match(authored.experiment_request_source, /followup-author-179/);
  assert.equal(authored.additional_experiments_requested.length, 1);
  const fallbackManifest = path.join(root, "fallback-deck.json");
  writeJson(fallbackManifest, { pptx_generation_method: "python-pptx", slides: [{
    figure_id: "figure-1-primary-signal", ppt_text_boxes: [],
  }] });
  const paper = applyAuthoredDocument({
    ...pair, ...MAIN_FLOATS,
    target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines",
      checked_on: "2026-12-02", format: { figure_submission: "direct_image_files" },
      standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-02", acceptance_rate: 0.85,
        evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
    evaluation_scale: { matches_venue_norm: true },
    figure_deck: { manifest_path: fallbackManifest, pptx_path: "fallback.pptx", policy: "SVG artwork" },
    supplementary_tables: { model_feasibility: source, category_background_normalized: source, validation_panels: source },
  }, authored);
  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");
  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const images = [];
  const tex = renderPaperTex(paper, (id, image) =>
    images.push({ id, path: image, sha256: sha256(fs.readFileSync(image)) }));
  fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
  paper.render_manifest = { tex_sha256: sha256(tex), pdf_sha256: null, figure_images: images };
  writeJson(paperPath, paper);
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const pending = review();
  assert.equal(pending.paper_integration_gate_passed, true);
  assert.equal(pending.paper_gate_passed, false);
  assert.equal(pending.figure_verification_requests.length, 3);
  assert.equal(pending.writing_guide_review_pending, true);
  assert.ok(pending.paper_blockers.every((reason) => !waiting.includes(reason)), JSON.stringify(pending.paper_blockers));
  for (const [i, request] of pending.figure_verification_requests.entries()) {
    const dir = lane(`followup-gatekeeper-${i + 1}`, "figure_claim_verification", 1, {});
    writeJson(path.join(dir, "role-plan.json"), { role: "gatekeeper", action_type: "figure_claim_verification",
      planner_metadata: { figure_verification_request: request } });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: request.figure_id, verified: true, checked_sources: request.source_tables,
      checked_against: source, discrepancies: [], review_evidence: figureReviewEvidence(request),
    }] });
  }
  assert.equal(review().paper_gate_passed, false, "the figures passing still leaves independent writing-guide review");
  const request = pending.writing_guide_review_request;
  const guideLane = lane("followup-gatekeeper-4", "writing_guide_review", 0, {});
  writeJson(path.join(guideLane, "role-plan.json"), {
    action_type: "writing_guide_review", planner_metadata: { guide_review_request: request },
  });
  writeJson(path.join(guideLane, "guide-review.json"), {
    paper_hash: request.paper_hash,
    review_evidence: {
      tex_sha256: request.tex_sha256, pdf_sha256: request.pdf_sha256,
      figure_sha256: request.figure_images.map(({ sha256: digest }) => digest),
    },
    guide_review: { verdict: "pass", violations: [],
      figures: request.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })) },
  });
  assert.equal(review().paper_gate_passed, false, "the writing guide passing still leaves the paper's referees");
  refereesAccept(root, CYCLE, request);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("submitted manuscript repairs survive body edits and reach the independent writing-guide review", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-02: 23 guide reviews
  // finished at document_review. Author 198's availability section disappeared
  // after a body edit, Author 201's submitted availability field was dropped,
  // and Gatekeeper 2344 still read literal citations and no AI disclosure.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  // These repairs come after the whole-paper stages (writing_rounds.js).
  pastWritingStages(root, CYCLE);
  const reached = Date.parse("2026-12-02T07:04:51.942Z");
  const now = Date.parse("2026-12-02T18:32:03.429Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");

  const source = path.join(root, "paired.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(source, "pair,contrast\n1,0.3\n2,0.5\n3,0.7\n");
  fs.writeFileSync(generator, "# fixture");
  const prose = "The comparison holds every physical start and saved policy fixed while it measures paired outcomes across the recorded panel.";
  const figures = ["rates", "distribution", "schematic"].map((id, i) => {
    const image = path.join(root, `${id}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, i + 1));
    writeFigureManifest(image);
    return { id, path: image, source_tables: [source], generator, caption: contractCaption("Matched starts."),
      claim_carried: prose, ...COMPOSITE, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const base = {
    ...pair, ...MAIN_FLOATS,
    target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines",
      checked_on: "2026-12-02", format: { figure_submission: "direct_image_files" },
      standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-02", acceptance_rate: 0.85,
        evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
    evaluation_scale: { matches_venue_norm: true },
    data_code_availability: ["Primary runner result: analysis outputs."],
    supplementary_tables: { model_feasibility: source, category_background_normalized: source, validation_panels: source },
  };
  const lane = (laneId, actionType, finishedMs, payload) => {
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs });
    const result = path.join(dir, "result.json");
    writeJson(result, { status: "completed", extracted_json: payload || {} });
    fs.utimesSync(result, new Date(finishedMs), new Date(finishedMs));
    return dir;
  };
  const author = (n, age, payload) => lane(`followup-author-${n}`, "paper_high_impact_followup",
    now - age * MINUTE, { status: "submitted", ...payload });
  const rebuild = () => applyAuthoredDocument({ ...base }, collectAuthoredDocument({ root, cycleId: CYCLE }));
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const publish = (paper) => {
    const images = [];
    const tex = renderPaperTex(paper, (id, image) =>
      images.push({ id, path: image, sha256: digest(fs.readFileSync(image)) }));
    const pdf = `PDF fixture for ${digest(tex)}`;
    const pdfPath = paperPath.replace(/\.json$/, ".pdf");
    fs.mkdirSync(path.dirname(paperPath), { recursive: true });
    fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
    fs.writeFileSync(pdfPath, pdf);
    writeJson(paperPath, { ...paper, paper_pdf_path: pdfPath,
      render_manifest: { tex_sha256: digest(tex), pdf_sha256: digest(pdf), figure_images: images } });
    return tex;
  };
  const type = "writing_guide_review";
  const verdict = (dir, request, violations) => {
    writeJson(path.join(dir, "role-plan.json"), { action_type: type,
      planner_metadata: { guide_review_request: request } });
    writeJson(path.join(dir, "guide-review.json"), {
      paper_hash: request.paper_hash,
      review_evidence: { tex_sha256: digest(fs.readFileSync(request.paper_tex_path)),
        pdf_sha256: digest(fs.readFileSync(request.paper_pdf_path)),
        figure_sha256: request.figure_images.map(({ path: image }) => digest(fs.readFileSync(image))) },
      guide_review: { verdict: violations.length ? "fail" : "pass", violations,
        figures: request.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })) },
    });
  };
  const results = [
    `Figure 1 shows the paired rate. Figure distribution shows the contrasts. Figure schematic shows the setup. ${citesPanels(3)}`,
    ...Array(12).fill(prose),
  ].join("\n\n");
  lane("followup-illustrator-97", "paper_integration_followup", now - 65 * MINUTE, { figures, ...DRAWN_SET });
  author(182, 62, {
    contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    manuscript: { title: "Paired policy inputs", abstract: { background: prose, methods: prose,
      results: `The rate gap was 0.5. ${prose}`, interpretation: prose },
      sections: [{ heading: "Results", body: results }],
      references: Array.from({ length: 5 }, (_, i) => ({ key: `study${i}`, type: "article", title: `Study ${i}`,
        citation: `Lee K. Study ${i}.`, pmid: String(i + 1), cited_by_count: 300 })),
    },
    numbers_manifest: ["0.5", "3 pairs"].map((value) => ({ value, source_artifact: source })),
  });
  publish(rebuild());
  const first = review();
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);
  for (let i = 0; i < 22; i += 1) lane(`followup-gatekeeper-${2309 + i}`, type, now - (80 - i) * MINUTE);
  verdict(lane("followup-gatekeeper-2344", type, now - 9 * MINUTE), first.writing_guide_review_request, [
    { rule: "R1", where: "Title", owner: "author", quote: "Paired policy inputs" },
    { rule: "R3", where: "Introduction", owner: "author", quote: "Explain the wrap" },
  ]);
  // Replay the published projection after the body edit had lost availability.
  const lost = rebuild();
  lost.authored_sections = [{ heading: "Results", text: `Revised comparison. ${results}` }];
  publish(lost);
  const blocked = review();
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${type}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.next_milestone, "document_complete");
  assert.equal(stuck.lanes_since_milestone.by_action_type[type].completed, 23);
  assert.ok(churn(stuck));
  assert.deepEqual(stuck.waiting_on, blocked.paper_blockers.slice(0, 4).map((reason) => `paper_blocker: ${reason}`));
  assert.match(stuck.waiting_on[0], /no core quantitative result/);
  assert.match(stuck.waiting_on[1], /data\/code availability statement is incomplete/);
  assert.match(stuck.waiting_on[2], /earlier render, followup-gatekeeper-2344.*R1/);
  assert.match(stuck.waiting_on[3], /earlier render, followup-gatekeeper-2344.*R3/);

  const availability = "The accompanying artifact package contains the paired outcomes, fit-level tables and analysis code. Run python reproduce.py from the package directory to regenerate the contrast table and verify the recorded aggregate against the paired outcomes.";
  const revised = [{ heading: "Introduction", body: `Earlier work [study0] describes the setup. ${prose}` },
    { heading: "Results", body: results }];
  author(198, 33, { manuscript: { sections: [...revised, { heading: "Data and Code Availability", body: availability }] } });
  author(200, 30, { manuscript: { sections: revised } });
  assert.deepEqual(rebuild().data_code_availability, [availability]);
  author(201, 23, { data_code_availability: [availability.replace("reproduce.py", "regenerate.py")] });
  author(205, 3, { manuscript: { sections: revised } });
  author(206, 2, { status: "draft", data_code_availability: ["Unpublished statement."] });
  const tex = publish(rebuild());
  assert.match(tex, /\\section\{Data and Code Availability\}[\s\S]+regenerate\.py/);
  // OWNER DECISION 2026-12-04 (writing guide R26): the statement names the
  // harness that produced the paper and prints its repository in full.
  assert.match(tex, /\\section\{AI Use Disclosure\}\s+The study was carried out and the paper written by AI agents running in the autoresearchlab harness \(https:\/\/github\.com\/TaewiKim\/autoresearchlab\) with minimal human intervention/);
  assert.ok(tex.includes("\\caption{\\textbf{Matched starts.} a, Comparison of paired terminal outcomes"));
  // Each float is written before the paragraph that first cites it. Nothing
  // breaks the page before the reference list (OWNER DECISION 2026-12-04: a
  // paper has no blank space).
  for (const id of ["rates", "distribution"]) {
    const float = tex.indexOf(`\\label{fig:${id}}`);
    assert.ok(float > 0 && float < tex.indexOf(`Figure~\\ref{fig:${id}}`), id);
    assert.ok(tex.indexOf("\\end{figure}", float) < tex.indexOf("\\begin{thebibliography}"), id);
  }
  assert.match(tex, /\n\\nobreak\\write16\{RESEARCHLAB-BODY-PAGES=[^\n]*\n\\begin\{thebibliography\}/);
  assert.doesNotMatch(tex, /\\clearpage|\\newpage/);
  assert.ok(tex.includes("\\cite{study0}") && tex.includes("\\bibitem{study0} Lee K.")
    && tex.includes("Figure~\\ref{fig:rates}") && tex.includes("Figure~\\ref{fig:distribution}"));
  const repaired = review();
  assert.ok(!repaired.paper_blockers.some((reason) => reason.startsWith("data/code availability")));
  assert.ok(repaired.paper_blockers.some((reason) => reason.startsWith("no core quantitative result")));
  assert.equal(repaired.paper_gate_passed, false);

  author(207, 1, { manuscript: { sections: [revised[0],
    { heading: "Results", body: `${results}\n\nThe bootstrap interval spans 0.3 to 0.7.` }] },
    numbers_manifest: ["0.5", "0.3", "0.7"].map((value) => ({ value, source_artifact: source })) });
  publish(rebuild());
  const pending = review();
  assert.equal(pending.writing_guide_review_pending, true);
  for (const [i, request] of pending.figure_verification_requests.entries()) {
    const dir = lane(`followup-gatekeeper-${2350 + i}`, "figure_claim_verification", now - 1);
    writeJson(path.join(dir, "role-plan.json"), { role: "gatekeeper", action_type: "figure_claim_verification",
      planner_metadata: { figure_verification_request: request } });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{
      figure_id: request.figure_id, verified: true, checked_sources: request.source_tables,
      checked_against: source, discrepancies: [], review_evidence: figureReviewEvidence(request),
    }] });
  }
  assert.equal(review().paper_gate_passed, false, "the current render still needs its own verdict");
  verdict(lane("followup-gatekeeper-2353", type, now), pending.writing_guide_review_request, []);
  assert.equal(review().paper_gate_passed, false, "the writing guide passing still leaves the paper's referees");
  refereesAccept(root, CYCLE, pending.writing_guide_review_request);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("an author can resolve a caption finding after the full figure set has been delivered", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-03: three aborted author
  // lanes and Illustrator 216's completed figure set triggered lane churn at
  // document_review. After Illustrator 217's revision, Gatekeeper 2411 sent a
  // caption prose correction to the author, whose revisions could not reach it.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const reached = Date.parse("2026-12-02T23:04:41.491Z");
  const now = Date.parse("2026-12-03T11:47:49.014Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(paperPath, pair);
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  writeState(cwd, "paper-review", { ts, paper_path: paperPath, paper_gate_passed: false });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);
  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");

  const source = path.join(root, "contrasts.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(source, "pair,contrast\n1,0.25\n2,0.50\n3,0.75\n");
  fs.writeFileSync(generator, "# fixture");
  const oldCaption = contractCaption("The common conditional mean gap change is 50 percentage points.");
  const newCaption = `${contractCaption("The observed mean gap change across three fit pairs is 50 percentage points.")} The interval gives simultaneous coverage across both contrasts.`;
  const prose = "The comparison held each physical start fixed while varying the observation cut and measured paired policy outcomes across the recorded panel.";
  const figures = ["rates", "distribution", "3", "4"].map((id, i) => {
    const image = path.join(root, `${id}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, i + 1));
    writeFigureManifest(image);
    return { id, path: image, source_tables: [source], generator, caption: i === 0 ? oldCaption : contractCaption("Paired outcomes."),
      claim_carried: prose, ...COMPOSITE, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const key = fullDraftKey({ root, cycleId: CYCLE });
  const lane = (laneId, actionType, age, payload, status = "completed") => {
    const finishedMs = now - age * MINUTE;
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs, status });
    const action = { type: actionType, writing_stage: { draft_key: actionType === FULL_FIGURE_SET_ACTION ? figureSetKey(key) : key } };
    const plan = path.join(dir, "role-plan.json");
    writeJson(plan, { ...JSON.parse(fs.readFileSync(plan)), source_brief_id: "paper-review",
      planner_metadata: { review_action: { review_action: action } } });
    const contract = path.join(dir, "lane-contract.json");
    writeJson(contract, {});
    fs.utimesSync(contract, new Date(finishedMs - MINUTE), new Date(finishedMs - MINUTE));
    if (payload) {
      const result = path.join(dir, "result.json");
      writeJson(result, { status: "completed", extracted_json: payload });
      fs.utimesSync(result, new Date(finishedMs), new Date(finishedMs));
    }
    return dir;
  };
  const oldResults = "Both recipes succeeded on all six starts. The main contrast was 50 points.";
  const sections = (results) => [
    { heading: "Results", body: [results, ...figures.map(({ id }) => `Figure ${id} shows the comparison.`), citesPanels(figures.length), ...Array(12).fill(prose)].join("\n\n") },
  ];
  lane("followup-author-332", FULL_DRAFT_ACTION, 100, {
    status: "submitted", contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    manuscript: { title: "Paired observation cuts change the policy gap",
      abstract: { background: prose, methods: prose, results: `The 95% interval was 0.25 to 0.75. ${prose}`, interpretation: prose },
      sections: sections(oldResults),
      references: Array.from({ length: 5 }, (_, i) => ({ type: "article", title: `Indexed study ${i}`, pmid: String(i + 1), cited_by_count: 300 })) },
    numbers_manifest: ["0.50", "0.25", "0.75"].map((value) => ({ value, source_artifact: source })),
  });
  for (const n of [333, 334, 335]) lane(`followup-author-${n}`, FULL_FIGURE_SET_ACTION, 420 - n, null, "aborted");
  lane("followup-illustrator-216", FULL_FIGURE_SET_ACTION, 60, { status: "submitted", inventory_complete: true, figures, ...DRAWN_SET });
  lane("followup-illustrator-217", "figure_submission_discipline_followup", 40,
    { status: "submitted", inventory_complete: false, figures: figures.slice(0, 1) });

  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const publish = () => {
    const paper = applyAuthoredDocument({ ...pair, ...MAIN_FLOATS,
      target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines",
        checked_on: "2026-12-03", format: { figure_submission: "direct_image_files" },
        standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-03", acceptance_rate: 0.85,
          evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
      evaluation_scale: { matches_venue_norm: true },
      data_code_availability: ["The archive contains the input tables and analysis scripts. Run python reproduce.py from the archive directory to regenerate the reported estimates and intervals from the paired outcomes. The archive manifest lists the input and output for each command."],
      supplementary_tables: { model_feasibility: source, category_background_normalized: source, validation_panels: source },
    }, collectAuthoredDocument({ root, cycleId: CYCLE }));
    const images = [];
    const tex = renderPaperTex(paper, (id, file) => images.push({ id, path: file, sha256: digest(fs.readFileSync(file)) }));
    fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
    writeJson(paperPath, { ...paper, render_manifest: { tex_sha256: digest(tex), pdf_sha256: null, figure_images: images } });
    return { paper, tex };
  };
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const verdict = (dir, request, violations, prior_checks = []) => {
    writeJson(path.join(dir, "role-plan.json"), { action_type: "writing_guide_review", planner_metadata: { guide_review_request: request } });
    writeJson(path.join(dir, "guide-review.json"), { paper_hash: request.paper_hash,
      review_evidence: { tex_sha256: digest(fs.readFileSync(request.paper_tex_path)), pdf_sha256: null,
        figure_sha256: request.figure_images.map(({ path: file }) => digest(fs.readFileSync(file))) },
      guide_review: { verdict: violations.length ? "fail" : "pass", violations, prior_checks,
        figures: request.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })) } });
  };
  const original = publish();
  const first = review();
  const finding = { rule: "R13", owner: "author", where: "Figure 1 caption, after panel (b)", quote: oldCaption,
    fix: "Identify the observed mean and distinguish it from the target of the interval." };
  const resultsFinding = { rule: "R13", owner: "author", where: "Results, paragraph 1", quote: oldResults,
    fix: "Distinguish rollouts from distinct starts." };
  first.writing_guide_review_request.previous_violations = [{ id: "P1", ...resultsFinding }];
  verdict(lane("followup-gatekeeper-2411", "writing_guide_review", 17, {}), first.writing_guide_review_request, [finding]);
  refereesAccept(root, CYCLE, first.writing_guide_review_request, 2412);
  const novelty = path.join(root, "lanes", CYCLE, "followup-gatekeeper-2412");
  const noveltyPlan = JSON.parse(fs.readFileSync(path.join(novelty, "role-plan.json")));
  noveltyPlan.planner_metadata.referee_review_request.previous_musts = [
    { id: "P1", owner: "author", where: "Related Work", issue: "The nearest comparison is missing.", fix: "Distinguish the two procedures." },
    { id: "P2", owner: "author", where: "Results and Figure 1 caption", issue: "Only one neighborhood comparison is reported.",
      fix: "Report the second contrast and state the scope of simultaneous coverage in the caption." },
  ];
  writeJson(path.join(novelty, "role-plan.json"), noveltyPlan);
  for (const n of [2412, 2413]) {
    const dir = path.join(root, "lanes", CYCLE, `followup-gatekeeper-${n}`);
    const finished = new Date(now - (2424 - n) * MINUTE);
    for (const file of ["lane-contract.json", "result.json"]) fs.utimesSync(path.join(dir, file), finished, finished);
  }
  for (const [i, request] of first.figure_verification_requests.slice(0, 2).entries()) verifyFigure(2420 + i, request);
  function verifyFigure(n, request) {
    const dir = lane(`followup-gatekeeper-${n}`, "figure_claim_verification", 5);
    writeJson(path.join(dir, "role-plan.json"), { role: "gatekeeper", action_type: "figure_claim_verification",
      planner_metadata: { figure_verification_request: request } });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{ figure_id: request.figure_id,
      verified: true, checked_against: source, checked_sources: request.source_tables, review_evidence: figureReviewEvidence(request) }] });
  }
  const blocked = review();
  const waiting = blocked.paper_blockers.find((item) => item.startsWith("R13 (Figure 1 caption"));
  const action = blocked.recommended_followup_actions.find(({ preferred_role }) => preferred_role === "author");
  assert.ok(action, JSON.stringify({ rounds: blocked.writing_rounds, blockers: blocked.paper_blockers }));
  assert.ok(action.blocker_reasons.includes(waiting));
  assert.equal(blocked.writing_rounds.full_figure_set.lane, "followup-illustrator-216");
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${FULL_FIGURE_SET_ACTION}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.next_milestone, "document_complete");
  assert.equal(stuck.lanes_since_milestone.by_action_type[FULL_FIGURE_SET_ACTION].total, 4);
  assert.equal(stuck.lanes_since_milestone.by_action_type[FULL_FIGURE_SET_ACTION].completed, 1);
  assert.deepEqual(stuck.waiting_on, blocked.paper_blockers.slice(0, 4).map((reason) => `paper_blocker: ${reason}`));
  assert.equal(stuck.waiting_on[0], `paper_blocker: ${waiting}`);
  assert.match(stuck.waiting_on[1], /unfixed.*R13 \(Results/);
  assert.match(stuck.waiting_on[2], /unfixed.*referee.*Related Work/);
  assert.match(stuck.waiting_on[3], /unfixed.*referee.*Results and Figure 1 caption/);
  assert.ok(churn(stuck));

  const edit = { id: figures[0].id, image_path: figures[0].path, previous_caption: oldCaption, caption: newCaption };
  lane("followup-author-337", action.type, 4, { status: "submitted",
    manuscript: { sections: [
      { heading: "Related Work", body: "The nearest procedure varies the checkpoint. This comparison holds the checkpoint fixed." },
      ...sections("Both recipes succeeded on six rollouts from two distinct starts. The second contrast was 25 points."),
    ] },
    figure_caption_revisions: [edit, { ...edit, id: figures[1].id, previous_caption: figures[1].caption }] });
  lane("followup-author-338", action.type, 3, { status: "draft", figure_caption_revisions: [
    { ...edit, previous_caption: newCaption, caption: "Provisional prose." }] });
  lane("followup-author-339", action.type, 2, { status: "submitted", figure_caption_revisions: [
    { ...edit, caption: "Stale prose." }] });
  const revised = publish();
  assert.deepEqual(revised.paper.figures, original.paper.figures.map((figure, i) => i === 0 ? { ...figure, caption: newCaption } : figure));
  assert.ok(revised.tex.includes("The interval gives simultaneous coverage across both contrasts.")
    && revised.tex.includes("The observed mean gap change across three fit pairs")
    && !revised.tex.includes("The common conditional mean gap change"));
  assert.equal(revised.paper.figure_panels[0].caption, newCaption);
  assert.match(revised.tex, /two distinct starts/);
  const pending = review();
  assert.notEqual(pending.writing_guide_review_request.paper_hash, first.writing_guide_review_request.paper_hash);
  assert.equal(pending.paper_gate_passed, false);
  assert.deepEqual(pending.figure_verification_requests.map(({ figure_id }) => figure_id), ["3", "4"],
    "the unchanged pixels and source tables keep their independent verdicts");
  pending.figure_verification_requests.forEach((request, index) => verifyFigure(2422 + index, request));
  const next = pending.writing_guide_review_request;
  verdict(lane("followup-gatekeeper-2424", "writing_guide_review", 0, {}), next, [],
    next.previous_violations.map(({ id }) => ({ id, status: "fixed" })));
  const awaitingReferees = review();
  assert.equal(awaitingReferees.paper_gate_passed, false, "referees have yet to read the revised render");
  refereesAccept(root, CYCLE, next, 2425);
  const nextNovelty = path.join(root, "lanes", CYCLE, "followup-gatekeeper-2425");
  const nextNoveltyRequest = awaitingReferees.recommended_followup_actions
    .find(({ type }) => type === "paper_referee_novelty_review").referee_review_request;
  assert.equal(nextNoveltyRequest.previous_musts.length, 2);
  writeJson(path.join(nextNovelty, "role-plan.json"), { action_type: "paper_referee_novelty_review",
    planner_metadata: { referee_review_request: nextNoveltyRequest } });
  const nextNoveltyReview = path.join(nextNovelty, "referee-review.json");
  const checked = JSON.parse(fs.readFileSync(nextNoveltyReview));
  checked.referee_review.prior_checks = nextNoveltyRequest.previous_musts.map(({ id }) => ({ id, status: "fixed" }));
  writeJson(nextNoveltyReview, checked);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("the same paper can clear referee churn through its submitted reproducibility archive", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-03: five novelty referee
  // lanes completed at document_review. Referee 2418 accepted Author 337's
  // additional results, Guide 2417 asked to remove them, then Referee 2421
  // asked for them again. Author 338's ZIP never reached the review request.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const reached = Date.parse("2026-12-02T23:05:00Z");
  const now = Date.parse("2026-12-03T14:23:29Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(paperPath, pair);
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  writeState(cwd, "paper-review", { ts, paper_path: paperPath, paper_gate_passed: false });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);
  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");

  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const source = path.join(root, "paired.csv");
  fs.writeFileSync(source, "pair,contrast\n1,0.25\n2,0.50\n3,0.75\n");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(generator, "# fixture");
  const prose = "The comparison held each physical start fixed while varying the observation cut and measured paired policy outcomes across the recorded panel.";
  const figures = ["1", "2", "3", "4"].map((id) => {
    const image = path.join(root, `${id}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, Number(id)));
    writeFigureManifest(image);
    return { id, path: image, source_tables: [source], generator, caption: contractCaption("Paired outcomes."),
      claim_carried: prose, ...COMPOSITE, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const finish = (laneId, actionType, minutes, plan, result = {}) => {
    const finishedMs = now + minutes * MINUTE;
    const dir = addFinishedLane(cwd, { laneId, actionType, finishedMs });
    writeJson(path.join(dir, "role-plan.json"), {
      role: laneId.split("-")[1], action_type: actionType, source_brief_id: "paper-review", planner_metadata: plan,
    });
    for (const [name, data] of [["lane-contract.json", {}], ["result.json", { extracted_json: result }]]) {
      const file = path.join(dir, name);
      writeJson(file, data);
      fs.utimesSync(file, new Date(finishedMs), new Date(finishedMs));
    }
    return dir;
  };
  const key = fullDraftKey({ root, cycleId: CYCLE });
  const stage = (draft_key) => ({ review_action: { writing_stage: { draft_key } } });
  const venue = { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines", checked_on: "2026-12-03",
    format: { figure_submission: "direct_image_files", length_limit: "Eight body pages" },
    standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-03", acceptance_rate: 0.85,
      evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } };
  const draft = finish("followup-author-338", FULL_DRAFT_ACTION, -65, stage(key), {
    status: "submitted", target_venue: venue, contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    manuscript: { title: "Paired observation cuts change the policy gap",
      abstract: { background: prose, methods: prose, results: `The 95% interval was 0.25 to 0.75. ${prose}`, interpretation: prose },
      sections: [{ heading: "Results", body: [citesPanels(figures.length), ...Array(12).fill(prose)].join("\n\n") }],
      references: Array.from({ length: 5 }, (_, i) => ({ type: "article", title: `Indexed study ${i}`, pmid: String(i + 1), cited_by_count: 300 })) },
    numbers_manifest: ["0.50", "0.25", "0.75"].map((value) => ({ value, source_artifact: source })),
    supplementary_material: [{ id: "S1", title: "Paired contrasts and sensitivity", what_it_contains: "Counts and uncertainty for each contrast.", source_artifact: source }],
    scope_records: { reproduction_archive: "reproduction.zip" },
  });
  finish("followup-illustrator-218", FULL_FIGURE_SET_ACTION, -64, stage(figureSetKey(key)), { status: "submitted", figures, ...DRAWN_SET });
  // Stored ZIP fixtures each carry README.md and the same paired.csv. The
  // corrected README replaces its generic description with "S1: paired.csv".
  const zip = (dir, indexed) => {
    const file = path.join(dir, "reproduction.zip");
    const bytes = indexed
      ? "UEsDBBQAAAAAAAAAIQBYhD2iDgAAAA4AAAAJAAAAUkVBRE1FLm1kUzE6IHBhaXJlZC5jc3ZQSwMEFAAAAAAAAAAhABc0fFM9AAAAPQAAAAoAAABwYWlyZWQuY3N2Y29udHJhc3QsZXN0aW1hdGUsbG93ZXIsdXBwZXIsbgpzZWNvbmRhcnksMC4wMywtMC4yMSwwLjI4LDQ2ClBLAQIUAxQAAAAAAAAAIQBYhD2iDgAAAA4AAAAJAAAAAAAAAAAAAACAAQAAAABSRUFETUUubWRQSwECFAMUAAAAAAAAACEAFzR8Uz0AAAA9AAAACgAAAAAAAAAAAAAAgAE1AAAAcGFpcmVkLmNzdlBLBQYAAAAAAgACAG8AAACaAAAAAAA="
      : "UEsDBBQAAAAAAAAAIQDsAW7OEQAAABEAAAAJAAAAUkVBRE1FLm1kUmVwcm9kdWN0aW9uIGRhdGFQSwMEFAAAAAAAAAAhABc0fFM9AAAAPQAAAAoAAABwYWlyZWQuY3N2Y29udHJhc3QsZXN0aW1hdGUsbG93ZXIsdXBwZXIsbgpzZWNvbmRhcnksMC4wMywtMC4yMSwwLjI4LDQ2ClBLAQIUAxQAAAAAAAAAIQDsAW7OEQAAABEAAAAJAAAAAAAAAAAAAACAAQAAAABSRUFETUUubWRQSwECFAMUAAAAAAAAACEAFzR8Uz0AAAA9AAAACgAAAAAAAAAAAAAAgAE4AAAAcGFpcmVkLmNzdlBLBQYAAAAAAgACAG8AAACdAAAAAAA=";
    fs.writeFileSync(file, Buffer.from(bytes, "base64"));
    return file;
  };
  zip(draft, false);
  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const publish = () => {
    const paper = applyAuthoredDocument({ ...pair, ...MAIN_FLOATS, evaluation_scale: { matches_venue_norm: true },
      data_code_availability: ["The archive reproduction.zip contains the input tables and analysis scripts. Its README maps the supplementary labels to their files. Run the analysis from the archive directory to recompute the paired contrasts and intervals from the included outcomes."],
      category_normalized_tests: [], validation_panels: [],
      paper_pdf_build: { passed: true, body_pages: 5 },
    }, collectAuthoredDocument({ root, cycleId: CYCLE }));
    const images = [];
    const tex = renderPaperTex(paper, (id, file) => images.push({ id, path: file, sha256: digest(fs.readFileSync(file)) }));
    fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
    writeJson(paperPath, { ...paper, render_manifest: { tex_sha256: digest(tex), pdf_sha256: null, figure_images: images } });
  };
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const novelty = "paper_referee_novelty_review";
  const experiments = "paper_referee_experiments_review";
  const meta = "paper_referee_meta_review";
  const concept = "paper_concept_figure_review";
  const conceptAtTheBar = { concept_figure: "Figure 1a", must: [], criteria: Object.fromEntries(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"].map((name) => [name, 4])) };
  const guideAction = "writing_guide_review";
  const actionRequest = (state, action) => state.recommended_followup_actions.find(({ type }) => type === action)?.referee_review_request;
  const receipt = (n, action, minutes, request, data, archiveSha) => {
    const kind = action === guideAction ? "guide_review" : action === meta ? "meta_review" : "referee_review";
    const file = action === meta ? "referee-meta-review.json" : kind.replace("_", "-") + ".json";
    const dir = finish(`followup-gatekeeper-${n}`, action, minutes, {
      [action === guideAction ? "guide_review_request" : "referee_review_request"]: request,
    });
    writeJson(path.join(dir, file), { paper_hash: request.paper_hash,
      review_evidence: { tex_sha256: request.tex_sha256, pdf_sha256: null,
        figure_sha256: request.figure_images.map(({ sha256 }) => sha256), reproduction_archive_sha256: archiveSha },
      // A novelty review carries the referee's verdict on the venue's bar for significance.
      [kind]: action === novelty ? { venue_significance: MEETS_THE_BAR, ...data } : data });
    return path.join(dir, file);
  };
  const checkedArchive = (request) => request.reproduction_archive && digest(fs.readFileSync(request.reproduction_archive.path));
  publish();
  const initial = review();
  const first = initial.writing_guide_review_request;
  const must = { owner: "author", where: "Results", issue: "The secondary contrast and continuous endpoints are unavailable to the reader.",
    evidence: "The paired tables contain both comparisons.", fix: "Report the other comparisons with their denominators and intervals." };
  const violation = { rule: "§9.2", owner: "author", where: "Methods", quote: "The supplementary label has no archive index.", fix: "Map S1 to the paired contrasts." };
  const guideVerdict = (request, violations) => ({
    verdict: violations.length ? "fail" : "pass", violations,
    figures: request.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })),
  });
  for (const [i, n] of [2399, 2402, 2412, 2418, 2421].entries()) {
    const request = actionRequest(initial, novelty);
    const assigned = n === 2421 ? request : { ...request, paper_hash: `previous-${n}` };
    receipt(n, novelty, -28 + i, assigned, { must: [must], score: 5 }, checkedArchive(request));
  }
  receipt(2420, guideAction, -26, first, guideVerdict(first, [violation]), checkedArchive(first));
  const experimentRequest = actionRequest(initial, experiments);
  receipt(2422, experiments, -22, experimentRequest, { must: [], score: 7 }, checkedArchive(experimentRequest));
  const conceptRequest = actionRequest(initial, concept);
  receipt(2417, concept, -24, conceptRequest, conceptAtTheBar, checkedArchive(conceptRequest));
  const metaRequest = actionRequest(review(), meta);
  receipt(2423, meta, -6, metaRequest, { checks: [{ id: "N1", status: "confirmed" }] }, checkedArchive(metaRequest));
  const blocked = review();
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${novelty}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type[novelty].completed, 5);
  assert.ok(churn(stuck));
  assert.match(stuck.waiting_on[0], /body_page_limit/);
  assert.ok(blocked.paper_blockers.some((reason) => reason.includes(must.issue)));
  assert.ok(blocked.recommended_followup_actions.some(({ preferred_role, blocker_reasons }) =>
    preferred_role === "author" && blocker_reasons.some((reason) => reason.includes(must.issue))));
  assert.ok(first.reproduction_archive, "the submitted ZIP must reach writing-guide review");
  assert.deepEqual(metaRequest.reproduction_archive, first.reproduction_archive);

  const repair = finish("followup-author-339", "paper_high_impact_followup", 1, {}, {
    status: "submitted", reproduction_archive: "reproduction.zip",
    target_venue: { ...venue, format: { ...venue.format, body_page_limit: 6 } },
  });
  const archive = zip(repair, true);
  t.mock.timers.setTime(now + 2 * MINUTE);
  publish();
  const pending = review();
  const next = pending.writing_guide_review_request;
  assert.equal(next.tex_sha256, first.tex_sha256);
  assert.notEqual(next.paper_hash, first.paper_hash);
  const { renderedPaperHash } = require("../src/reporting/document_reviews/guide_review");
  const published = JSON.parse(fs.readFileSync(paperPath));
  assert.notEqual(next.paper_hash, renderedPaperHash({ ...published, reproduction_archive: first.reproduction_archive }, paperPath));
  assert.equal(pending.paper_gate_passed, false);
  assert.equal(pending.writing_guide_review.earlier_render, true);
  fs.writeFileSync(archive, "Replaced the lane copy after the request");
  assert.equal(checkedArchive(next), next.reproduction_archive.sha256, "reviewers get a pinned copy");
  assert.ok(fs.readFileSync(next.reproduction_archive.path).includes("S1: paired.csv"));
  const packaged = buildSubmissionPackage({ root, cycleId: CYCLE, paperPath }).parts.supplementary;
  assert.ok(packaged.some(({ bundle_name, present, path: file }) =>
    bundle_name === "reproduction.zip" && present && file === next.reproduction_archive.path));

  const guidePass = guideVerdict(next, []);
  guidePass.prior_checks = next.previous_violations.map(({ id }) => ({ id, status: "fixed" }));
  const guideReceipt = receipt(2424, guideAction, 3, next, guidePass, first.reproduction_archive.sha256);
  assert.equal(review().writing_guide_review.earlier_render, true, "a receipt for other archive bytes cannot clear the writing guide");
  const bound = JSON.parse(fs.readFileSync(guideReceipt));
  bound.review_evidence.reproduction_archive_sha256 = checkedArchive(next);
  writeJson(guideReceipt, bound);
  for (const [i, action] of [novelty, experiments, concept].entries()) {
    const request = actionRequest(pending, action);
    // The concept-figure reviewer reads a picture and is not sent the archive.
    assert.deepEqual(request.reproduction_archive, action === concept ? undefined : next.reproduction_archive);
    const prior_checks = (request.previous_musts || []).map(({ id }) => ({ id, status: "fixed" }));
    receipt(2425 + i, action, 4 + i, request,
      action === concept ? { ...conceptAtTheBar, prior_checks } : { must: [], prior_checks, score: 7 }, checkedArchive(request));
  }
  for (const [i, request] of pending.figure_verification_requests.entries()) {
    const dir = finish(`followup-gatekeeper-${2431 + i}`, "figure_claim_verification", 6,
      { figure_verification_request: request });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{ figure_id: request.figure_id,
      verified: true, checked_against: source, checked_sources: request.source_tables, review_evidence: figureReviewEvidence(request) }] });
  }
  t.mock.timers.setTime(now + 7 * MINUTE);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: now + 7 * MINUTE }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
});

test("a figure-set replacement preserves review findings and the drawing inputs", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-03: seven experiments
  // referees finished at document_review. Illustrator 221's replacement kept
  // Author 339's text, but the next guide review got no prior prose findings.
  // All three new figures pinned the previous bytes of the published paper JSON.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const reached = Date.parse("2026-12-02T23:04:41.491Z");
  const now = Date.parse("2026-12-03T16:24:46.371Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(paperPath, pair);
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  writeState(cwd, "paper-review", { ts, paper_path: paperPath, paper_gate_passed: false });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);

  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");
  const source = path.join(root, "paired.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(source, "pair,contrast\n1,0.25\n2,0.50\n3,0.75\n");
  fs.writeFileSync(generator, "# Fixture");
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const prose = "The comparison held each physical start fixed while varying the observation cut and measured paired policy outcomes across the recorded panel.";
  const figures = (set, context) => ["1", "2", "3"].map((id) => {
    const image = path.join(root, `set-${set}-${id}.png`);
    const letters = context && id === "3" ? "abcd" : "ab";
    fs.writeFileSync(image, Buffer.alloc(8192, set + Number(id)));
    const file = writeFigureManifest(image, { panels: letters.length });
    const sources = context ? [source, paperPath] : [source];
    writeJson(file, { ...JSON.parse(fs.readFileSync(file)),
      sources: sources.map((input) => ({ path: input, sha256: digest(fs.readFileSync(input)) })) });
    const caption = contractCaption("Paired outcomes.") + (letters.length === 4 ? " c, Estimates per group. d, Paired changes by start." : "");
    return { ...COMPOSITE, id, path: image, source_tables: sources, generator, caption,
      panels: [...letters].map((letter) => ({ letter, shows: "paired contrast" })),
      claim_carried: prose, layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const finish = (id, action, minutes, plan, extracted_json = {}, duration = 0) => {
    const at = now + minutes * MINUTE;
    const dir = addFinishedLane(cwd, { laneId: id, actionType: action, finishedMs: at });
    writeJson(path.join(dir, "role-plan.json"), { role: id.split("-")[1], action_type: action,
      source_brief_id: "paper-review", planner_metadata: plan });
    for (const [name, data, time] of [["lane-contract.json", {}, at - duration * MINUTE], ["result.json", { extracted_json }, at]]) {
      const file = path.join(dir, name);
      writeJson(file, data);
      fs.utimesSync(file, new Date(time), new Date(time));
    }
    return dir;
  };
  const novelty = "paper_referee_novelty_review";
  const experiments = "paper_referee_experiments_review";
  const meta = "paper_referee_meta_review";
  const concept = "paper_concept_figure_review";
  const conceptAtTheBar = { concept_figure: "Figure 1a", must: [], criteria: Object.fromEntries(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"].map((name) => [name, 4])) };
  const guideAction = "writing_guide_review";
  const request = (review, type) => review.recommended_followup_actions.find((item) => item.type === type)?.referee_review_request;
  const receipt = (n, type, at, req, data, duration) => {
    const guideLane = type === guideAction;
    const kind = guideLane ? "guide_review" : type === meta ? "meta_review" : "referee_review";
    const file = type === meta ? "referee-meta-review.json" : kind.replace("_", "-") + ".json";
    const dir = finish(`followup-gatekeeper-${n}`, type, at, { [guideLane ? "guide_review_request" : "referee_review_request"]: req }, {}, duration);
    writeJson(path.join(dir, file), { paper_hash: req.paper_hash,
      review_evidence: { tex_sha256: req.tex_sha256, pdf_sha256: req.pdf_sha256, figure_sha256: req.figure_images.map(({ sha256 }) => sha256) },
      // A novelty review carries the referee's verdict on the venue's bar for significance.
      [kind]: type === novelty ? { venue_significance: MEETS_THE_BAR, ...data } : data });
  };
  const key = fullDraftKey({ root, cycleId: CYCLE });
  const stage = (draft_key) => ({ review_action: { writing_stage: { draft_key } } });
  const body = (fixed) => [{ heading: "Results",
    body: [citesPanels(3), "Figure 3c shows paired loading.", fixed ? "Figure 3d shows the paired endpoint changes. Each fit pair shares one training seed." : "",
      ...Array(12).fill(prose)].join("\n\n") }];
  finish("followup-author-338", FULL_DRAFT_ACTION, -150, stage(key), {
    status: "submitted", contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines", checked_on: "2026-12-03",
      format: { figure_submission: "direct_image_files", body_page_limit: 6 },
      standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-03", acceptance_rate: 0.85,
        evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
    manuscript: { title: "Paired observation cuts change the policy gap", sections: body(false),
      abstract: { background: prose, methods: prose, results: `The 95% interval was 0.25 to 0.75. ${prose}`, interpretation: prose },
      references: Array.from({ length: 5 }, (_, i) => ({ type: "article", title: `Indexed study ${i}`, pmid: String(i + 1), cited_by_count: 300 })) },
    numbers_manifest: ["0.50", "0.25", "0.75"].map((value) => ({ value, source_artifact: source })),
    supplementary_material: [{ id: "S1", title: "Sensitivity of paired contrasts", what_it_contains: "Counts and intervals.", source_artifact: source }],
  });
  const figureStage = stage(figureSetKey(key));
  finish("followup-illustrator-220", FULL_FIGURE_SET_ACTION, -63, figureStage, { status: "submitted", figures: figures(1), ...DRAWN_SET });
  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const publish = () => {
    const paper = applyAuthoredDocument({ ...pair, ...MAIN_FLOATS, evaluation_scale: { matches_venue_norm: true },
      data_code_availability: [`The results and executable scripts are archived with the paired values. ${prose}`],
      category_normalized_tests: [], validation_panels: [],
      paper_pdf_build: { passed: true, body_pages: 5 },
    }, collectAuthoredDocument({ root, cycleId: CYCLE }));
    const images = [];
    const tex = renderPaperTex(paper, (id, file) => images.push({ id, path: file, sha256: digest(fs.readFileSync(file)) }));
    fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
    writeJson(paperPath, { ...paper, render_manifest: { tex_sha256: digest(tex), pdf_sha256: null, figure_images: images } });
  };
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const guideVerdict = (req, violations) => ({ verdict: violations.length ? "fail" : "pass", violations,
    figures: req.figure_images.map(({ id }) => ({ figure_id: id, verdict: "yes" })),
    prior_checks: (req.previous_violations || []).map(({ id }) => ({ id, status: "fixed" })) });
  const finding = (rule, quote) => ({ rule, owner: "author", where: "Abstract", quote, fix: "Define the unit and report one interval." });
  const findings = [finding("G4", "Under independent uniform reference draws"), finding("W2", "The nominal simultaneous interval"), finding("W3", "The gap widened")];

  publish();
  const drawnFrom = fs.readFileSync(paperPath);
  const { snapshotFigureInput } = require("../src/reporting/figure_sources");
  const context = snapshotFigureInput(root, CYCLE, { file: paperPath, bytes: drawnFrom, sha256: digest(drawnFrom) });
  const prior = review();
  const priorExperiments = request(prior, experiments);
  for (const [i, n] of [2400, 2403, 2413, 2419, 2422].entries()) {
    receipt(n, experiments, -120 + i, { ...priorExperiments, paper_hash: `earlier-${n}` }, { score: 5, must: [] });
  }
  receipt(2424, guideAction, -50, prior.writing_guide_review_request, guideVerdict(prior.writing_guide_review_request, findings));
  receipt(2425, novelty, -42, request(prior, novelty), { score: 5, must: [], criteria: CASE_AT_THE_BAR, venue_significance: MEETS_THE_BAR });
  receipt(2423, concept, -44, request(prior, concept), conceptAtTheBar);
  receipt(2426, experiments, -26, priorExperiments, { score: 5, must: [
    { owner: "author", where: "Abstract", issue: "The uncertainty lacks its seed model." },
  ] }, 34);

  finish("followup-illustrator-221", FULL_FIGURE_SET_ACTION, -31, figureStage, { status: "submitted", figures: figures(2, true), ...DRAWN_SET });
  publish();
  const next = review();
  assert.equal(next.writing_guide_review_pending, true);
  const nextGuide = next.writing_guide_review_request;
  // The same three prose findings remained on the redraw.
  const checked = nextGuide.previous_violations || [];
  receipt(2427, guideAction, -13, nextGuide, {
    ...guideVerdict(nextGuide, checked.length ? [] : findings), verdict: "fail",
    prior_checks: checked.map(({ id }) => ({ id, status: "unfixed", severity: "blocking" })),
  });
  // OWNER DECISION 2026-12-04: the redraw left the claim as it was, so the
  // novelty review of the earlier render (2425) stands for this one.
  assert.equal(request(next, novelty), undefined);
  receipt(2440, concept, -11, request(next, concept), conceptAtTheBar);
  receipt(2429, experiments, -8, request(next, experiments), { score: 5, must: [
    { owner: "author", where: "Abstract", issue: "The uncertainty lacks its seed model." },
  ] });
  const blocked = review();
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${experiments}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type[experiments].completed, 7);
  assert.ok(churn(stuck));
  assert.match(stuck.waiting_on[0], /Figure 3 panel d is not cited/);
  assert.deepEqual(stuck.waiting_on.slice(1).map((reason) => reason.match(/\b(G4|W2|W3)\b/)?.[0]), ["G4", "W2", "W3"]);
  assert.ok(request(blocked, meta));
  assert.equal(nextGuide.previous_review_lane, "followup-gatekeeper-2424");
  assert.deepEqual(nextGuide.previous_violations.map(({ rule }) => rule), ["G4", "W2", "W3"]);
  assert.deepEqual(request(next, experiments).previous_musts, [], "an unadjudicated MUST requires a fresh finding");

  receipt(2430, meta, 1, request(blocked, meta), { checks: [{ id: "E1", status: "confirmed" }] });
  const round = review();
  const repair = round.recommended_followup_actions.find(({ preferred_role }) => preferred_role === "author");
  assert.ok(repair.blocker_reasons.some((reason) => reason.includes("seed model")));
  assert.ok(repair.blocker_reasons.some((reason) => reason.includes("Figure 3 panel d")));
  finish("followup-author-340", repair.type, 2, {}, { status: "submitted", manuscript: { sections: body(true) } });
  t.mock.timers.setTime(now + 3 * MINUTE);
  publish();
  const repaired = review();
  const revised = repaired.writing_guide_review_request;
  assert.notEqual(revised.paper_hash, nextGuide.paper_hash);
  assert.equal(repaired.paper_gate_passed, false, "a new render requires new independent verdicts");
  assert.notEqual(digest(fs.readFileSync(paperPath)), context.sha256);
  assert.equal(repaired.figure_verification_requests.length, 3);
  assert.deepEqual(repaired.figure_verification_requests.map(({ input_binding }) => input_binding),
    blocked.figure_verification_requests.map(({ input_binding }) => input_binding));
  for (const [i, item] of repaired.figure_verification_requests.entries()) {
    assert.deepEqual(item.review_inputs.source_tables[1], context);
    const dir = finish(`followup-gatekeeper-${2431 + i}`, "figure_claim_verification", 5, { figure_verification_request: item });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{ figure_id: item.figure_id, verified: true,
      checked_against: source, checked_sources: item.source_tables, review_evidence: figureReviewEvidence(item) }] });
  }
  receipt(2434, guideAction, 6, revised, guideVerdict(revised, []));
  for (const [i, type] of [novelty, experiments, concept].entries()) {
    const req = request(repaired, type);
    // The repair revised the Results; the claim the novelty referee read stands.
    if (type === novelty) {
      assert.equal(req, undefined);
      continue;
    }
    const prior_checks = (req.previous_musts || []).map(({ id }) => ({ id, status: "fixed" }));
    receipt(2435 + i, type, 7, req, type === concept ? { ...conceptAtTheBar, prior_checks } : { score: 7, must: [], prior_checks });
  }
  t.mock.timers.setTime(now + 8 * MINUTE);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const packageSources = buildSubmissionPackage({ root, cycleId: CYCLE, paperPath }).parts.artifacts;
  assert.ok(packageSources.some(({ path: file, present }) => file === context.path && present));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: now + 8 * MINUTE }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
  fs.writeFileSync(source, "pair,contrast\n1,0.99\n");
  const stale = review();
  assert.equal(stale.paper_gate_passed, false);
  assert.match(stale.paper_blockers.join("\n"), /differs from the figure build input/);
});

test("concept-review churn ends when the author's caption finding leaves artwork intact", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-04: three concept reviews
  // finished at document_review. Guide 2454 assigned a caption correction
  // inside figures[0].violations to the author. Illustrator 228 got it instead,
  // redrew Figure 1, and the new render was back to waiting for concept review
  // while all three figure source checks and an author prose finding remained.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const reached = Date.parse("2026-12-02T23:05:00Z");
  const now = Date.parse("2026-12-04T00:06:20Z");
  t.mock.timers.enable({ apis: ["Date"], now: reached });
  const ts = new Date(reached).toISOString();
  const paperPath = path.join(root, "papers", `${CYCLE}-paper-v0215.json`);
  const reportPath = path.join(root, "reports", `${CYCLE}-research-report-v0215.json`);
  const pair = { content_hash: "current-claim", generated_at: ts };
  writeJson(paperPath, pair);
  writeJson(reportPath, pair);
  writeState(cwd, "gate-review", { ts, gate_passed: true });
  writeState(cwd, "report-review", { ts, report_path: reportPath, report_gate_passed: true });
  writeState(cwd, "paper-review", { ts, paper_path: paperPath, paper_gate_passed: false });
  recordProgress({ cwd, cycleId: CYCLE, now: reached });
  t.mock.timers.setTime(now);

  const guide = path.join(cwd, "docs/writing-guide/how_to_write_a_paper_v15.md");
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, "# Writing guide");
  const source = path.join(root, "paired.csv");
  const generator = path.join(root, "draw.py");
  fs.writeFileSync(source, "pair,contrast\n1,0.25\n2,0.50\n3,0.75\n");
  fs.writeFileSync(generator, "# fixture");
  const oldCaption = contractCaption("Both intervals cover the two neighborhoods.");
  const newCaption = contractCaption("Each row shows the interval for the positive neighborhood.");
  const figures = ["1", "2", "3"].map((id) => {
    const image = path.join(root, `figure-${id}.png`);
    fs.writeFileSync(image, Buffer.alloc(8192, Number(id)));
    writeFigureManifest(image);
    return { ...COMPOSITE, id, path: image, source_tables: [source], generator,
      caption: id === "1" ? oldCaption : contractCaption("Paired outcomes."),
      claim_carried: "The comparison holds each physical start fixed while varying the observation cut and measuring paired outcomes across the recorded panel.",
      layout_check: { text_overlaps: 0, text_over_data_overlaps: 0, clipped_artists: 0, min_font_pt: 8 } };
  });
  const finish = (n, role, actionType, minutes, plan = {}, extracted_json = {}) => {
    const finishedMs = now + minutes * MINUTE;
    const dir = addFinishedLane(cwd, { laneId: `followup-${role}-${n}`, actionType, finishedMs });
    writeJson(path.join(dir, "role-plan.json"), { role, action_type: actionType, source_brief_id: "paper-review", planner_metadata: plan });
    for (const [name, at, data] of [["lane-contract.json", finishedMs - MINUTE, {}], ["result.json", finishedMs, { extracted_json }]]) {
      const file = path.join(dir, name);
      writeJson(file, data);
      fs.utimesSync(file, new Date(at), new Date(at));
    }
    return dir;
  };
  const stage = (draft_key) => ({ review_action: { writing_stage: { draft_key } } });
  const key = fullDraftKey({ root, cycleId: CYCLE });
  const prose = "The comparison held each physical start fixed while varying the observation cut and measured paired outcomes across the recorded panel.";
  const oldText = "The simultaneous intervals cover those starts and their mirrored starts.";
  const sections = (text) => [{ heading: "Results", body: [
    text, citesPanels(3), ...figures.map(({ id }) => `Figure ${id} shows the comparison. ${prose}`),
    ...Array(9).fill(prose),
  ].join("\n\n") }];
  finish(338, "author", FULL_DRAFT_ACTION, -180, stage(key), {
    status: "submitted", contribution_type: "method", controls_that_reproduce_the_result: [], ai_use_disclosure: AI_USE_DISCLOSURE,
    target_venue: { name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines", checked_on: "2026-12-03",
      format: { figure_submission: "direct_image_files", body_page_limit: 6 },
      standard: { source_url: "https://example.invalid/standard", checked_on: "2026-12-03", acceptance_rate: 0.85,
        evaluation_norm: { described: "Matched policy comparisons" }, accepts_contribution_types: ["method"] } },
    manuscript: { title: "Paired observation cuts change the policy gap", sections: sections(oldText),
      abstract: { background: prose, methods: prose, results: `The 95% interval was 0.25 to 0.75. ${prose}`, interpretation: prose },
      references: Array.from({ length: 5 }, (_, i) => ({ type: "article", title: `Indexed study ${i}`, pmid: String(i + 1), cited_by_count: 300 })) },
    numbers_manifest: ["0.50", "0.25", "0.75"].map((value) => ({ value, source_artifact: source })),
    supplementary_material: [{ id: "S1", title: "Sensitivity of paired contrasts", what_it_contains: "Counts and intervals.", source_artifact: source }],
  });
  finish(227, "illustrator", FULL_FIGURE_SET_ACTION, -120, stage(figureSetKey(key)), { status: "submitted", figures, ...DRAWN_SET });
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");
  const publish = () => {
    const paper = applyAuthoredDocument({ ...pair, ...MAIN_FLOATS, evaluation_scale: { matches_venue_norm: true }, paper_pdf_build: { passed: true, body_pages: 5 },
      category_normalized_tests: [], validation_panels: [],
      data_code_availability: [`The results and executable scripts are archived with the paired values. ${prose}`],
    }, collectAuthoredDocument({ root, cycleId: CYCLE }));
    const images = [];
    const tex = renderPaperTex(paper, (id, file) => images.push({ id, path: file, sha256: digest(fs.readFileSync(file)) }));
    fs.writeFileSync(paperPath.replace(/\.json$/, ".tex"), tex);
    writeJson(paperPath, { ...paper, render_manifest: { tex_sha256: digest(tex), pdf_sha256: null, figure_images: images } });
    return paper;
  };
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE, documentArtifacts: { paper_path: paperPath } }).review;
  const concept = "paper_concept_figure_review";
  const actionRequest = (round, type) => round.recommended_followup_actions.find((action) => action.type === type)?.referee_review_request;
  // OWNER DECISION 2026-12-04: a render whose claim is unchanged asks no
  // novelty referee, and none is answered.
  const referee = (n, action, at, request) => {
    if (!request && action === "paper_referee_novelty_review") return;
    const dir = finish(n, "gatekeeper", action, at, { referee_review_request: request });
    writeJson(path.join(dir, "referee-review.json"), { paper_hash: request.paper_hash, angle: request.angle,
      review_evidence: { tex_sha256: request.tex_sha256, pdf_sha256: request.pdf_sha256 },
      referee_review: { score: 6, must: [], concept_figure: "Figure 1a",
        criteria: { ...CASE_AT_THE_BAR, ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`C${i + 1}`, 4])) },
        venue_significance: MEETS_THE_BAR } });
  };
  const guideReceipt = (n, at, request, guide_review) => {
    const dir = finish(n, "gatekeeper", "writing_guide_review", at, { guide_review_request: request });
    writeJson(path.join(dir, "guide-review.json"), { paper_hash: request.paper_hash,
      review_evidence: { tex_sha256: request.tex_sha256, pdf_sha256: request.pdf_sha256, figure_sha256: request.figure_images.map(({ sha256 }) => sha256) },
      guide_review });
  };
  const original = publish();
  const first = review();
  const firstConcept = actionRequest(first, concept);
  for (const [i, n] of [2448, 2452].entries()) {
    referee(n, concept, -90 + i * 10, { ...firstConcept, paper_hash: `earlier-render-${i}` });
  }
  const caption = { rule: "F9", owner: "author", where: "Page 2, Figure 1 caption, panel b", quote: oldCaption,
    fix: "Identify the interval shown in each row and keep the plot coordinates." };
  guideReceipt(2454, -60, first.writing_guide_review_request, {
    verdict: "fail", violations: [],
    figures: [{ figure_id: "1", verdict: "partly", violations: [caption] }],
    presentation: { figures: [{ figure_id: "1", scores: { F9: 3 } }] },
  });
  const novelty = "paper_referee_novelty_review";
  const experiments = "paper_referee_experiments_review";
  for (const [i, action] of [novelty, experiments, concept].entries()) {
    referee(2455 + i, action, -56 + i * 4, actionRequest(first, action));
  }
  t.mock.timers.setTime(now - 40 * MINUTE);
  const reviewed = review();
  const captionRepair = reviewed.recommended_followup_actions.find(({ preferred_role }) => preferred_role === "author");
  assert.ok(captionRepair?.blocker_reasons.some((reason) => reason.startsWith("F9 (Page 2, Figure 1 caption")));
  assert.equal(reviewed.recommended_followup_actions.some(({ preferred_role }) => preferred_role === "illustrator"), false);
  assert.equal(reviewed.recommended_followup_actions.filter(({ type }) => type === "figure_claim_verification").length, 3);
  finish(346, "author", captionRepair.type, -30, {}, { status: "submitted",
    figure_caption_revisions: [{ id: "1", image_path: figures[0].path, previous_caption: oldCaption, caption: newCaption }],
  });
  t.mock.timers.setTime(now - 25 * MINUTE);
  assert.deepEqual(publish().figures, original.figures.map((figure) => figure.id === "1" ? { ...figure, caption: newCaption } : figure));
  const next = review();
  assert.deepEqual(next.figure_verification_requests.map(({ input_binding }) => input_binding),
    first.figure_verification_requests.map(({ input_binding }) => input_binding));
  const captionRequest = next.writing_guide_review_request;
  assert.equal(actionRequest(next, "paper_referee_novelty_review"), undefined, "a caption fix leaves the claim as it was");
  assert.notEqual(captionRequest.paper_hash, first.writing_guide_review_request.paper_hash);
  assert.deepEqual(captionRequest.previous_violations.map(({ rule, owner }) => [rule, owner]), [["F9", "author"]]);

  // The sentence stood in the render the first review read. A review of a
  // revision holds the paper for such a passage only when it contradicts the
  // evidence (owner decision 2026-12-04, guide_review.js scopedFinding).
  const w6 = { rule: "W6", owner: "author", where: "Results", quote: oldText, basis: "error",
    fix: "Name the estimand for each interval." };
  guideReceipt(2458, -16, captionRequest, {
    verdict: "fail", violations: [w6], prior_checks: [{ id: captionRequest.previous_violations[0].id, status: "fixed" }],
    figures: figures.map(({ id }) => ({ figure_id: id, verdict: "yes" })),
  });
  for (const [i, action] of [novelty, experiments].entries()) {
    referee(2459 + i, action, -12 + i * 6, actionRequest(next, action));
  }
  t.mock.timers.setTime(now);
  const waiting = review();
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === `lane_churn:document_review:${concept}`);
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.lanes_since_milestone.by_action_type[concept].completed, 3);
  assert.ok(churn(stuck));
  assert.match(stuck.waiting_on[0], /^paper_blocker: W6/);
  assert.deepEqual(stuck.waiting_on.slice(1), figures.map(({ id }) =>
    `paper_blocker: ${id}: on-image claims have not been verified against ${source}`));
  assert.deepEqual(waiting.figure_verification_requests.map(({ figure_id }) => figure_id), ["1", "2", "3"]);
  assert.deepEqual(waiting.recommended_followup_actions.map(({ type }) => type), [concept]);

  referee(2461, concept, 1, actionRequest(waiting, concept));
  t.mock.timers.setTime(now + 2 * MINUTE);
  const finalRound = review();
  const author = finalRound.recommended_followup_actions.find(({ preferred_role }) => preferred_role === "author");
  assert.ok(author?.blocker_reasons.some((reason) => reason.startsWith("W6")));
  const audits = finalRound.recommended_followup_actions.filter(({ type }) => type === "figure_claim_verification");
  assert.equal(audits.length, 3);
  finish(347, "author", author.type, 4, {}, { status: "submitted",
    manuscript: { sections: sections("Within each neighborhood, the interval estimates the mean gap change over fit seeds.") },
  });
  for (const [i, { figure_verification_request: request }] of audits.entries()) {
    const dir = finish(2462 + i, "gatekeeper", "figure_claim_verification", 5 + i, { figure_verification_request: request });
    writeJson(path.join(dir, "figure-verifications.json"), { figure_verifications: [{ figure_id: request.figure_id, verified: true,
      checked_against: source, checked_sources: request.source_tables, review_evidence: figureReviewEvidence(request) }] });
  }
  t.mock.timers.setTime(now + 8 * MINUTE);
  assert.deepEqual(publish().figures, original.figures.map((figure) => figure.id === "1" ? { ...figure, caption: newCaption } : figure));
  const revised = review();
  assert.deepEqual(revised.figure_verification_requests, []);
  assert.equal(revised.paper_gate_passed, false, "the new TeX still needs independent review");
  const request = revised.writing_guide_review_request;
  assert.notEqual(request.paper_hash, captionRequest.paper_hash);
  assert.deepEqual(request.previous_violations.map(({ rule, owner }) => [rule, owner]), [["W6", "author"]]);
  guideReceipt(2465, 9, request, { verdict: "pass", violations: [],
    prior_checks: request.previous_violations.map(({ id }) => ({ id, status: "fixed" })),
    figures: figures.map(({ id }) => ({ figure_id: id, verdict: "yes" })) });
  for (const [i, action] of [novelty, experiments, concept].entries()) {
    referee(2466 + i, action, 10 + i, actionRequest(revised, action));
  }
  t.mock.timers.setTime(now + 13 * MINUTE);
  const passed = review();
  assert.equal(passed.paper_gate_passed, true, JSON.stringify(passed.paper_blockers));
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: now + 13 * MINUTE }).progress;
  assert.equal(advanced.current_milestone, "document_complete");
  assert.equal(churn(advanced), undefined);
  // OWNER DECISION 2026-12-04: the novelty referee's verdict reflects the
  // venue's bar for significance, and a result below it returns to the
  // research side as a request to extend the experiments.
  //
  // MEASURED ON cycle-a-20260919, 2026-12-04: review 2477 called the
  // reach "narrow for RSS" and returned 6 of 10 weak_accept; its gaps held
  // nothing, and the paper stood three blockers from passing on wording and
  // one figure. Here the same paper, every writer's finding answered, with the
  // referee saying the result is below the bar.
  const lanesDir = path.join(root, "lanes", CYCLE);
  for (const name of fs.readdirSync(lanesDir)) {
    const file = path.join(lanesDir, name, "referee-review.json");
    if (!fs.existsSync(file)) continue;
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (stored.angle !== "novelty_significance") continue;
    stored.referee_review.venue_significance = {
      verdict: "below", basis: "Accepted papers report several tasks across benchmarks.",
      shortfall: "One simulated task and two compact recipes.",
      extensions: [{ experiment: "Run the paired audit on a released benchmark.", meets_bar_if: "the comparison changes there" }],
    };
    writeJson(file, stored);
  }
  const held = review();
  assert.equal(held.paper_gate_passed, false);
  assert.deepEqual(held.paper_blockers.map((blocker) => blocker.replace(/ \(novelty referee [^)]+\)/, "")), [
    "the result is below Image-based proceedings's bar for significance: One simulated task and two compact recipes."
    + " Wording does not raise it and no writer is asked to (owner decision 2026-12-04): the request for the one extension Image-based proceedings is given is with the lab director",
  ]);
  assert.deepEqual(held.recommended_followup_actions.map(({ type, preferred_role, required_for_gate }) => [type, preferred_role, required_for_gate]),
    [["experiment_request_decision_followup", "lab-director", true]], "the director is asked, and no writer");
  assert.deepEqual([held.venue_significance.verdict, held.venue_significance.holds_paper, held.venue_significance.extension_request.status],
    ["below", true, "pending"]);
  const asked = held.recommended_followup_actions[0].experiment_request;
  assert.equal(asked.raised_by, "paper-gate:venue-significance");
  // OWNER DECISION 2026-12-04, the same day: the venue gets that one
  // extension. The director declines it, so the venue was set above the
  // result: the author retargets the paper, and nobody runs more experiments
  // to reach this venue.
  assert.equal(decideExperimentRequest({ root, cycleId: CYCLE, claim: asked.claim_it_would_support, adopt: false,
    reason: "the venue asks for more than one round can show" }).ok, true);
  const declined = review();
  assert.equal(declined.paper_gate_passed, false);
  assert.match(declined.paper_blockers[0],
    /the lab director declined the one extension Image-based proceedings is given \(the venue asks for more than one round can show\); the paper goes to a venue whose bar the result meets, and the author retargets it$/);
  assert.deepEqual(declined.recommended_followup_actions.map(({ preferred_role, required_for_gate }) => [preferred_role, required_for_gate]),
    [["author", true]], "the author is asked, and the director is not asked again");
  assert.match(declined.recommended_followup_actions[0].blocker_reasons.join(" "), /^RETARGET THE PAPER \(owner decision 2026-12-04\)/);
  assert.deepEqual([declined.venue_significance.route, declined.venue_significance.extension_request.status], ["retarget", "declined"]);
  assert.deepEqual(declined.venues_given_up.map((item) => item.venue), ["Image-based proceedings"]);
  // Read again, the venue is given up once.
  assert.equal(review().venues_given_up.length, 1);
});

test("paper review consumes the Director's decision through its existing handoff", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-01: Authors 12 and 14
  // were asked to clear a pending experiment decision. The ledger accepted
  // the reasoned decline only from the LabDirector, who answered in lane 2443.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const claim = "An independently seeded refit reproduces the fixed-panel contrast.";
  recordExperimentRequests({ root, cycleId: CYCLE, requests: [
    { claim_it_would_support: claim, experiment: "Refit the two policies on an independently generated seed schedule." },
  ] });
  const review = () => buildPaperReview({ cwd, cycleId: CYCLE }).review;
  const pending = review();
  const blocker = pending.paper_blockers.find((item) => item.includes("has not been decided"));
  assert.ok(blocker);
  assert.equal(pending.paper_gate_passed, false);
  const actions = pending.recommended_followup_actions.filter((item) =>
    item.type === "experiment_request_decision_followup" || item.blocker_reasons.includes(blocker));
  assert.deepEqual(actions.map(({ type, preferred_role, required_for_gate }) => ({ type, preferred_role, required_for_gate })), [
    { type: "experiment_request_decision_followup", preferred_role: "lab-director", required_for_gate: true },
  ]);
  writeJson(path.join(root, "lanes", CYCLE, "followup-lab-director-2443", "result.json"), { extracted_json: {
    experiment_request_decisions: [{ claim_it_would_support: claim, decision: "decline", reason: "Keep the claim scoped to the existing panel." }],
  } });
  assert.equal(applyDirectorExperimentDecisions({ root, cycleId: CYCLE }).applied.length, 1);
  const decided = review();
  assert.ok(!decided.paper_blockers.includes(blocker));
  assert.ok(!decided.recommended_followup_actions.some((item) => item.type === "experiment_request_decision_followup"));
  assert.equal(decided.paper_gate_passed, false, "the missing manuscript still fails the paper gate");
});

test("a withdrawn lead leaves the Director free to select a successor despite historical focus hypotheses", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-25: the progress observer
  // counted 222 interpretations at owner_selection after Director 2153 withdrew
  // the incumbent. The next gate builds started a novelty window on a historical
  // loss/refinement hypothesis that was still in the researcher view.
  const cwd = buildCycle("owner_selection");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const now = Date.parse("2026-11-25T06:52:55.657Z");
  const observe = () => recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  const signature = "lane_churn:owner_selection:runner_result_interpretation_followup";
  const churn = (progress) => stallFindings({ progress, config: supervisorConfig({}), now })
    .find((finding) => finding.signature === signature);
  fs.rmSync(path.join(stateDir(cwd), `${CYCLE}-owner-selection.json`));
  writeState(cwd, "expert-selection", { rounds: [{ spent_round: { owner_selection: {
    candidate_id: "release", decision: "slate_released", selected_at: "2026-11-09T02:40:34Z",
  } } }] });
  const retired = {
    status: "withdrawn", selected_hypothesis: null, requery_decision: "restart",
    projection_source: "lab_director_lane_result", generated_by: "followup-lab-director-2154",
    selected_at_epoch_ms: Date.parse("2026-11-25T06:42:45Z"),
    withdrawn_hypothesis: { statement: "Five robot policies converge on a shared demonstration bank." },
  };
  writeState(cwd, "lab-director-hypothesis", retired);
  for (let i = 0; i < 222; i += 1) {
    addFinishedLane(cwd, { laneId: `followup-analyst-${1629 + i}`,
      actionType: "runner_result_interpretation_followup", finishedMs: now - (240 - i) * MINUTE });
  }
  const stuck = observe();
  assert.equal(stuck.current_milestone, "owner_selection");
  assert.equal(stuck.reached_at, "2026-11-09T02:40:34.000Z");
  assert.deepEqual(stuck.waiting_on, ["lead_selected_not_published: lab-director-hypothesis has not been written"]);
  assert.equal(stuck.lead.status, "withdrawn");
  assert.equal(stuck.lanes_since_milestone.by_action_type.runner_result_interpretation_followup.total, 222);
  assert.ok(churn(stuck));

  const historical = "A loss-by-refinement factorial changes robot policy support-distance slopes.";
  const staleDeny = { decision: "deny", reason: "novelty_refinement_window",
    lead: hypothesisProgress.hypothesisKey({ statement: historical }) };
  hypothesisProgress.appendDecisionEvent(root, CYCLE, staleDeny, fs, "2026-11-25T06:44:30Z");
  writeState(cwd, "lead-protection", { ...staleDeny, directive: "Keep refining the historical lead." });
  const gateDir = addFinishedLane(cwd, { laneId: "followup-gatekeeper-2116",
    actionType: "independent_gate_review_followup", finishedMs: now - 4 * MINUTE });
  writeJson(path.join(gateDir, "result.json"), { status: "completed", output_last_message: JSON.stringify({
    verdict: "reject", reviewer_focus_rubric: "novelty", restart_recommended: true,
    rubric: [{ name: "novelty", score: 55, reasons: ["The incumbent procedure is incremental."], applicable: true }],
  }) });
  const build = () => buildGateReview({ cwd, cycleId: CYCLE,
    researcherView: { summary: { objective: "Robot imitation coverage", focus_hypotheses: [{ statement: historical }] } },
    conclusionReview: { conclusion_gate_passed: true, conclusion_rubric: [{ name: "novelty", score: 55 }] },
  }).review;
  const protection = () => JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-lead-protection.json`)));
  const gate = build();
  assert.equal(gate.current_hypothesis_identity.lead_key, null);
  assert.equal(gate.gate_passed, false);
  assert.equal(protection().decision, "allow");
  assert.equal(protection().directive, "");
  assert.ok(gate.recommended_followup_actions.some((action) =>
    action.type === "gate_restart_followup" && action.preferred_role === "lab-director"));
  assert.deepEqual(hypothesisProgress.readDecisionTrail(root, CYCLE).map(({ decision }) => decision.reason),
    ["novelty_refinement_window", "no_active_lead_to_protect"]);
  assert.ok(hypothesisProgress.readProgressLog(root, CYCLE).every((row) => row.event_type === "lead_supersession_decision"));
  assert.equal(observe().current_milestone, "owner_selection", "the gate cannot select a lead");

  // Replay an accepted Director decision after the successor screening.
  writeState(cwd, "lab-director-hypothesis", { status: "selected",
    statement: "A fixed-budget support allocation changes placement success.", selected_at_epoch_ms: now,
    generated_by: "followup-lab-director-2155", projection_source: "lab_director_lane_result",
  });
  const advanced = observe();
  assert.equal(advanced.current_milestone, "lead_selected");
  assert.equal(advanced.advanced, true);
  assert.equal(churn(advanced), undefined);
  assert.notEqual(build().current_hypothesis_identity.lead_key, staleDeny.lead);
  assert.equal(protection().reason, "novelty_refinement_window", "a selected successor gets its own window");
});

test("accepted document releases advance a withdrawn cycle past the measured owner_selection churn", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-06: 253 comparator
  // completions from the scientific path were blamed on owner_selection even
  // after Director 1873 withdrew the lead, released documents, and those lanes
  // completed and received fresh (failing) document reviews.
  const cwd = buildCycle("owner_selection");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-06T15:30:00Z");
  const config = supervisorConfig({});
  const observe = () => recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  const findings = (progress) => stallFindings({ progress, config, now });
  writeState(cwd, "owner-selection", { candidate_id: "c1", decided_at: "2026-10-01T22:48:00Z" });
  writeState(cwd, "lab-director-hypothesis", {
    status: "withdrawn", selected_hypothesis: null, generated_by: "followup-lab-director-1873",
    selected_at_epoch_ms: Date.parse("2026-11-06T13:58:02Z"),
  });
  for (let index = 0; index < 253; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-analyst-${index}`, actionType: "labdirector_comparator_validation_followup",
      finishedMs: Date.parse("2026-10-30T12:00:00Z") + index * MINUTE });
  }
  const before = observe();
  assert.equal(before.current_milestone, "owner_selection");
  assert.equal(findings(before).find((item) => item.kind === "lane_churn").action_type, "labdirector_comparator_validation_followup");
  assert.equal(before.lanes_since_milestone.total, 253);

  const releaseAt = "2026-11-06T14:20:00Z";
  const lanes = [{ laneId: "author-01", role: "author" }, { laneId: "illustrator-01", role: "illustrator" }];
  for (const { laneId, role } of lanes) {
    writeJson(path.join(cwd, ".research-lab", "lanes", CYCLE, laneId, "lane-contract.json"), { role });
  }
  writeState(cwd, "dependency-gate-overrides", { releases: lanes.map(({ laneId }) => ({
    lane_id: laneId, blocker: "waiting-for-hypothesis-gate gate_passed=false",
    released_by: "lab-director", rationale: "Bounded audit closure only; scientific gate remains failed.", recorded_at: releaseAt,
  })) });
  const authorized = observe();
  assert.equal(authorized.current_milestone, "document_authorized");
  assert.equal(authorized.next_milestone, "document_outputs");
  assert.equal(authorized.lead.selected, false);
  assert.equal(authorized.lanes_since_milestone.total, 0);
  const authorDir = path.join(cwd, ".research-lab", "lanes", CYCLE, "author-01");
  writeJson(path.join(authorDir, "run-state.json"), { status: "running" });
  assert.deepEqual(findings({ ...observe(), lanes_since_milestone: before.lanes_since_milestone }), [],
    "a running document lane can advance this path even while unrelated scientific lanes churn");

  for (const { laneId, role } of lanes) {
    const laneDir = addFinishedLane(cwd, { laneId, actionType: `${role}:unspecified`, finishedMs: now - 3 * MINUTE });
    writeJson(path.join(laneDir, "result.json"), { scoped_closure_status: "completed", scientific_gate_passed: false });
  }
  writeState(cwd, "gate-review", { gate_passed: false, score: 20 });
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, { ts: "2026-10-30T12:00:00Z", [`${kind}_gate_passed`]: false });
  }
  assert.equal(observe().current_milestone, "document_outputs", "historical reviews do not cover the new outputs");
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, { ts: "2026-11-06T15:29:00Z", [`${kind}_gate_passed`]: false });
  }
  const reviewed = observe();
  assert.equal(reviewed.current_milestone, "document_review");
  assert.equal(reviewed.advanced, true);
  assert.deepEqual(findings(reviewed), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-gate-review.json`))), { gate_passed: false, score: 20 });

  // Republishing the same reviews cannot hide another round of actual churn.
  for (let index = 0; index < 3; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-analyst-new-${index}`, actionType: "labdirector_comparator_validation_followup", finishedMs: now + index * MINUTE });
  }
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, { ts: "2026-11-06T16:29:00Z", [`${kind}_gate_passed`]: false });
  }
  const stuck = recordProgress({ cwd, cycleId: CYCLE, now: now + 60 * MINUTE }).progress;
  assert.equal(stuck.reached_at, reviewed.reached_at);
  assert.ok(stallFindings({ progress: stuck, config, now: now + 60 * MINUTE }).some((item) => item.kind === "lane_churn"));
});

test("a reopened selection round advances past historical document_review", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-07: document_review
  // was pinned at 17:06 on Nov 6 despite a durable selection restart at 05:46
  // and three completed selection lanes. Old releases remained valid audit
  // records, but no longer described the pipeline the scheduler was running.
  const cwd = buildCycle("owner_selection");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-07T06:05:29Z");
  const config = supervisorConfig({});
  const observe = (at = now) => recordProgress({ cwd, cycleId: CYCLE, now: at }).progress;
  const reviewAt = "2026-11-06T17:06:24.829Z";
  writeState(cwd, "lab-director-hypothesis", {
    status: "withdrawn", selected_hypothesis: null, requery_decision: "restart",
    generated_by: "followup-lab-director-1873", updated_at: "2026-11-06T13:58:02Z",
  });
  const releases = ["author", "illustrator"].map((role) => {
    const laneId = `${role}-01`;
    const laneDir = addFinishedLane(cwd, { laneId, actionType: `${role}:unspecified`,
      finishedMs: Date.parse("2026-11-06T15:22:09Z") });
    writeJson(path.join(laneDir, "result.json"), { status: "completed" });
    return { lane_id: laneId, blocker: "waiting-for-hypothesis-gate gate_passed=false",
      released_by: "lab-director", rationale: "Bounded methodological-audit closure; scientific gate remains failed.",
      recorded_at: "2026-11-01T14:21:06Z" };
  });
  writeState(cwd, "dependency-gate-overrides", { releases });
  writeState(cwd, "gate-review", { gate_passed: false, score: 35 });
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, { ts: reviewAt, [`${kind}_gate_passed`]: false });
  }
  writeState(cwd, "expert-selection", { engaged_at: "2026-09-19T14:01:43Z", updated_at: "2026-11-07T06:00:00Z" });
  const reviewed = observe();
  assert.equal(reviewed.current_milestone, "document_review", "a projection rewrite does not reopen selection");

  // The scheduler sets aside the spent round, then publishes the new stages.
  for (const kind of ["field-beliefs", "candidate-slate", "expert-panel", "novelty-audit",
    "candidate-feasibility", "owner-candidates", "owner-selection"]) {
    const file = path.join(stateDir(cwd), `${CYCLE}-${kind}.json`);
    fs.renameSync(file, `${file}.spent-round`);
  }
  const completions = [
    ["followup-selection-beliefs-02", "expert_field_beliefs_map", "2026-11-07T05:48:37Z"],
    ["followup-selection-slate-02", "expert_candidate_slate", "2026-11-07T05:53:15Z"],
    ["followup-selection-panel-06", "expert_panel_review", "2026-11-07T06:02:36Z"],
  ];
  for (const [laneId, actionType, at] of completions) {
    addFinishedLane(cwd, { laneId, actionType, finishedMs: Date.parse(at) });
  }
  // Without the round transition this is precisely the measured trigger state.
  const stuck = observe();
  assert.equal(stuck.current_milestone, "document_review");
  assert.equal(stuck.next_milestone, null);
  assert.deepEqual(stuck.waiting_on, []);
  assert.equal(stuck.lanes_since_milestone.total, 3);
  assert.equal(stallFindings({ progress: stuck, config, now })[0].signature,
    "no_milestone_progress:document_review");

  writeState(cwd, "expert-selection", {
    engaged_at: "2026-09-19T14:01:43Z", round: 1,
    rounds: [{ round: 1, reopened_at: "2026-11-07T05:46:02Z", reopened_for: "followup-lab-director-1873" }],
  });
  writeState(cwd, "field-beliefs", { beliefs: [{ belief_id: "b2" }], projected_at: completions[0][2] });
  assert.equal(observe().current_milestone, "field_beliefs");
  writeState(cwd, "candidate-slate", { candidates: [{ candidate_id: "c2" }], projected_at: completions[1][2] });
  const advancing = observe();
  assert.equal(advancing.current_milestone, "candidate_slate");
  assert.equal(advancing.advanced, true);
  assert.equal(advancing.next_milestone, "expert_panel", "one panel submission does not finish the panel");
  assert.equal(advancing.reached_at, "2026-11-07T05:53:15.000Z");
  assert.deepEqual(stallFindings({ progress: advancing, config, now }), []);

  // A real stall on this new contract must still be detected at the same limit.
  const later = now + 31 * MINUTE;
  assert.ok(stallFindings({ progress: observe(later), config, now: later })
    .some((item) => item.signature === "no_milestone_progress:candidate_slate"));
  writeState(cwd, "expert-panel", { ranking: [{ candidate_id: "c2" }], projected_at: new Date(later).toISOString() });
  assert.equal(observe(later).current_milestone, "expert_panel");

  // Fresh document authority can still choose that path after a restart.
  writeState(cwd, "document-authorization", {
    authorized: true, reason: "Owner requests a new closure package.", authorized_at: new Date(later).toISOString(),
  });
  assert.equal(observe(later).current_milestone, "document_authorized");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-gate-review.json`))),
    { gate_passed: false, score: 35 });
});

test("director projection updates cannot renew historical document authority after selection reopens", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-07: six lanes finished
  // during a 54-minute document_authorized wait. Documents had completed on
  // Nov 6 and selection reopened at 05:46, but Director 1885's 07:53 withdrawal
  // projection was read as fresh authority for the Nov 1 document releases.
  const cwd = buildCycle("candidate_feasibility");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-07T08:13:52.574Z");
  const config = supervisorConfig({});
  const observe = () => recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  const releases = [];
  writeState(cwd, "candidate-feasibility", {
    updated_at: "2026-11-07T06:43:54Z", assessments: [{ candidate_id: "c2", verdict: "fail" }],
  });
  for (const [laneId, role, completedAt, releasedAt] of [
    ["illustrator-01", "illustrator", "2026-11-06T14:47:02Z", "2026-11-01T14:21:06Z"],
    ["author-01", "author", "2026-11-06T14:56:10Z", "2026-11-01T14:21:06Z"],
    ["author-02", "author", "2026-11-06T15:22:09Z", "2026-11-01T14:21:06Z"],
    ["followup-author-01", "author", "2026-11-01T14:22:15Z", "2026-11-01T14:21:06Z"],
    ["author-01-recovery-01", "author", null, "2026-11-06T15:00:53Z"],
    ["author-02-recovery-01", "author", null, "2026-11-06T15:24:59Z"],
  ]) {
    const laneDir = path.join(cwd, ".research-lab", "lanes", CYCLE, laneId);
    if (completedAt) {
      addFinishedLane(cwd, { laneId, actionType: `${role}:unspecified`, finishedMs: Date.parse(completedAt) });
      writeJson(path.join(laneDir, "result.json"), { status: "completed" });
    }
    writeJson(path.join(laneDir, "role-plan.json"), { role });
    releases.push({ lane_id: laneId, blocker: "waiting-for-hypothesis-gate gate_passed=false",
      released_by: "lab-director", rationale: "Bounded audit closure; scientific gate remains failed.", recorded_at: releasedAt });
  }
  writeState(cwd, "dependency-gate-overrides", { releases });
  writeState(cwd, "lab-director-hypothesis", {
    status: "withdrawn", selected_hypothesis: null, requery_decision: "restart",
    generated_by: "followup-lab-director-1885", selected_at_epoch_ms: 1794038033947,
    updated_at: "2026-11-07T07:53:53Z",
  });
  writeState(cwd, "gate-review", { gate_passed: false, score: 35 });
  // Output publication still counts when a later director restates withdrawal.
  assert.equal(observe().current_milestone, "document_outputs");
  for (const kind of ["report", "paper"]) {
    writeState(cwd, `${kind}-review`, { ts: "2026-11-07T08:13:12Z", [`${kind}_gate_passed`]: false });
  }
  assert.equal(observe().current_milestone, "document_review");

  writeState(cwd, "expert-selection", {
    round: 1, rounds: [{ reopened_at: "2026-11-07T05:46:02Z", reopened_for: "followup-lab-director-1873" }],
  });
  for (let index = 0; index < 6; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-lab-director-${1880 + index}`,
      actionType: index < 4 ? "lab_director_requery_followup" : index === 4
        ? "chronicle_evidence_request_followup" : "gate_restart_followup",
      finishedMs: Date.parse("2026-11-07T07:25:00Z") + index * 5 * MINUTE });
  }
  // The persisted state is the same stuck contract read by the stall trigger.
  const stuck = { ...observe(), current_milestone: "document_authorized",
    reached_at: "2026-11-07T07:19:13.870Z", minutes_in_milestone: 54,
    next_milestone: "document_outputs",
    waiting_on: ["document_outputs_pending: illustrator and author must complete after authorization"] };
  writeJson(progressPath({ cwd, cycleId: CYCLE }), stuck);
  assert.equal(stuck.lanes_since_milestone.total, 6);
  assert.equal(stallFindings({ progress: stuck, config, now })[0].signature,
    "no_milestone_progress:document_authorized");

  const resumed = observe();
  assert.equal(resumed.current_milestone, "candidate_feasibility");
  assert.equal(resumed.next_milestone, "owner_checkpoint");
  assert.equal(resumed.advanced, true);
  assert.ok(!stallFindings({ progress: resumed, config, now })
    .some((item) => item.signature.includes("document_authorized")));
  STAGES.owner_checkpoint(cwd);
  assert.equal(observe().current_milestone, "owner_checkpoint");
  STAGES.owner_selection(cwd);
  assert.equal(observe().current_milestone, "owner_selection");
  writeState(cwd, "document-authorization", {
    authorized: true, reason: "Owner requests a new closure package.", authorized_at: new Date(now).toISOString(),
  });
  assert.equal(observe().current_milestone, "document_authorized", "fresh authority still requires fresh outputs");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-gate-review.json`))),
    { gate_passed: false, score: 35 });
});

test("only accepted document authority takes the alternate path, and a new lead restores scientific selection", (t) => {
  const cwd = buildCycle("owner_selection");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-06T15:30:00Z");
  const observe = () => deriveProgress({ cwd, cycleId: CYCLE, now });
  writeState(cwd, "document-authorization", { authorized: true, reason: "" });
  assert.equal(observe().current_milestone, "owner_selection", "an unexplained flag supplies no authority");
  writeState(cwd, "document-authorization", { authorized: true, reason: "Owner requests an honest negative-result writeup.", authorized_at: "2026-11-06T15:00:00Z" });
  assert.equal(observe().current_milestone, "document_authorized");
  STAGES.lead_selected(cwd);
  assert.equal(observe().current_milestone, "lead_selected", "document permission cannot replace a new lead's evidence path");
});

test("unaccepted or unrelated releases and failed document lanes cannot satisfy document progress", (t) => {
  const cwd = buildCycle("owner_selection");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-11-06T15:30:00Z");
  const observe = () => deriveProgress({ cwd, cycleId: CYCLE, now });
  const laneDir = addFinishedLane(cwd, { laneId: "author-01", actionType: "author:unspecified", status: "failed", finishedMs: now });
  writeJson(path.join(laneDir, "lane-contract.json"), { role: "author" });
  const release = { lane_id: "author-01", blocker: "waiting-for-hypothesis-gate gate_passed=false",
    released_by: "lab-director", rationale: "Audit report only.", recorded_at: "2026-11-06T15:00:00Z" };
  for (const change of [{ rationale: "" }, { released_by: "author" }, { blocker: "waiting-for-data-acquisition" }, { lane_id: "../author-01" }]) {
    writeState(cwd, "dependency-gate-overrides", { releases: [{ ...release, ...change }] });
    assert.equal(observe().current_milestone, "owner_selection");
  }
  writeState(cwd, "dependency-gate-overrides", { releases: [release] });
  writeJson(path.join(laneDir, "result.json"), { status: "failed" });
  assert.equal(observe().current_milestone, "document_authorized", "a failed lane has not supplied the output");
  writeJson(path.join(laneDir, "final-status.json"), { status: "completed", completed_at: new Date(now).toISOString() });
  fs.unlinkSync(path.join(laneDir, "result.json"));
  assert.equal(observe().current_milestone, "document_authorized", "a marker without an output is insufficient");
  writeJson(path.join(laneDir, "result.json"), { status: "completed" });
  assert.equal(observe().current_milestone, "document_outputs", "an author-only release does not wait for an unauthorized illustrator");
});

test("a falsification release reopens lead selection until a replacement is selected", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-07: progress stayed at
  // terminal conclusion while three novelty followups completed, even though
  // the typed lead-protection decision had retired the selected method.
  const cwd = buildCycle("conclusion");
  for (let index = 0; index < 3; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-analyst-${471 + index * 5}`,
      actionType: "novelty_followup",
      finishedMs: Date.parse(`2026-10-07T17:${20 + index}:00Z`),
    });
  }
  const stalled = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-07T18:05:00Z") });
  const trigger = stallFindings({
    progress: stalled,
    config: { stallMinutes: 30, laneChurn: 3, noEvidenceMinutes: 90 },
    now: Date.parse("2026-10-07T18:05:00Z"),
  }).find((item) => item.kind === "lane_churn");
  assert.equal(trigger.signature, "lane_churn:conclusion:novelty_followup");

  writeState(cwd, "lead-protection", {
    ts: "2026-10-07T18:04:47.554Z",
    cycle_id: CYCLE,
    decision: "allow",
    reason: "lead_falsified_by_completed_run",
    lead: "hyp:retired",
  });

  const reopened = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-07T18:05:00Z") });
  assert.equal(reopened.current_milestone, "owner_selection");
  assert.equal(reopened.next_milestone, "lead_selected");
  assert.equal(reopened.lead.selected, false);
  assert.deepEqual(reopened.waiting_on, [
    "lead_falsified: the LabDirector must select a replacement method for the surviving research question",
  ]);
  assert.equal(
    stallFindings({
      progress: reopened,
      config: { stallMinutes: 30, laneChurn: 3, noEvidenceMinutes: 90 },
      now: Date.parse("2026-10-07T18:05:00Z"),
    }).some((item) => item.signature === "lane_churn:conclusion:novelty_followup"),
    false,
  );

  writeState(cwd, "lab-director-hypothesis", {
    status: "selected",
    statement: "a replacement method for the surviving coverage question",
    selected_at_epoch_ms: Date.parse("2026-10-07T18:06:00Z"),
    updated_at: "2026-10-07T18:06:00Z",
    validation_data_status: "needs_materialization",
    generated_by: "followup-lab-director-505",
  });
  const replaced = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-07T18:07:00Z") });
  assert.equal(replaced.current_milestone, "reproduction_anchor");
  assert.equal(replaced.next_milestone, "experiment_data");
  assert.equal(replaced.lead.selected, true);
});

test("a fresh falsification replacement wait does not inherit the old owner-selection churn window", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-09: owner_selection was
  // reported as 10,249 minutes old with 191 gate_restart_followup completions,
  // although the current lead was first released only minutes earlier.
  const cwd = buildCycle("lead_selected");
  writeState(cwd, "owner-selection", {
    candidate_id: "c1",
    decided_at: "2026-10-01T22:47:00Z",
  });
  for (let index = 0; index < 4; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-lab-director-${613 + index}`,
      actionType: "gate_restart_followup",
      finishedMs: Date.parse(`2026-10-08T18:${42 + index}:00Z`),
    });
  }
  writeState(cwd, "lead-protection", {
    ts: "2026-10-09T01:36:56.031Z",
    decision: "allow",
    reason: "lead_falsified_by_completed_run",
    lead: "hyp:freshly-retired",
  });
  appendJsonl(cwd, "hypothesis-progress", [{
    event_type: "lead_supersession_decision",
    ts: "2026-10-09T01:29:59.753Z",
    decision: {
      decision: "allow",
      reason: "lead_falsified_by_completed_run",
      lead: "hyp:freshly-retired",
    },
  }]);
  writeJson(progressPath({ cwd, cycleId: CYCLE }), {
    current_milestone: "owner_selection",
    reached_at: "2026-10-01T22:47:03.537Z",
    history: [],
  });

  const reopened = recordProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-10-09T01:37:10Z"),
  }).progress;
  assert.equal(reopened.current_milestone, "owner_selection");
  assert.equal(reopened.reached_at, "2026-10-09T01:29:59.753Z");
  assert.equal(reopened.lanes_since_milestone.total, 0);
  assert.deepEqual(stallFindings({
    progress: reopened,
    config: { stallMinutes: 30, laneChurn: 3, noEvidenceMinutes: 90 },
    now: Date.parse("2026-10-09T01:37:10Z"),
  }), []);

  writeState(cwd, "lab-director-hypothesis", {
    status: "selected",
    statement: "a replacement method for the surviving research question",
    selected_at_epoch_ms: Date.parse("2026-10-09T01:38:00Z"),
    updated_at: "2026-10-09T01:38:00Z",
    validation_data_status: "needs_materialization",
    generated_by: "followup-lab-director-623",
  });
  const advanced = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-09T01:38:01Z") });
  assert.equal(advanced.current_milestone, "lead_selected");
  assert.equal(advanced.next_milestone, "reproduction_anchor");
});

test("an off-family falsification finishing after replacement does not hold owner_selection open", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-07: 158 independent gate
  // reviews finished while owner_selection waited for a replacement that had
  // already been selected; a queued old-family run had falsely retired it.
  const cwd = buildCycle("lead_selected");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    primary_family: "coverage_diversity_randomized_factorial",
  });
  writeState(cwd, "owner-selection", {
    candidate_id: "c1",
    decided_at: "2026-09-20T06:00:00Z",
  });
  for (let index = 0; index < 3; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-gatekeeper-${319 + index}`,
      actionType: "independent_gate_review_followup",
      // Keep this test's churn after the (incorrect) off-family release; the
      // replacement-window regression above deliberately excludes older work.
      finishedMs: Date.parse(`2026-10-07T19:04:${45 + index * 5}Z`),
    });
  }
  writeState(cwd, "lead-protection", {
    ts: "2026-10-07T19:04:40.894Z",
    decision: "allow",
    reason: "lead_falsified_by_completed_run",
    lead: "hyp:replacement",
  });
  const stuck = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-07T19:05:00Z") });
  assert.equal(stuck.current_milestone, "owner_selection");
  assert.equal(
    stallFindings({
      progress: stuck,
      config: { stallMinutes: 30, laneChurn: 3, noEvidenceMinutes: 90 },
      now: Date.parse("2026-10-07T19:05:00Z"),
    }).find((item) => item.kind === "lane_churn")?.signature,
    "lane_churn:owner_selection:independent_gate_review_followup",
  );

  const leadIdentity = {
    family: "coverage_diversity_randomized_factorial",
    tokens: new Set(["diffusion", "support", "distance"]),
    hasIdentity: true,
  };
  const staleRunner = {
    hypothesis_results: [{
      family: "loss_refinement_support_factorial",
      statement: "diffusion support distance slopes for the old method",
    }],
  };
  const matchScore = runnerLeadMatchScore(staleRunner, leadIdentity);
  const boundValidation = validationOfCurrentLead({
    root: path.join(cwd, ".research-lab"),
    cycleId: CYCLE,
    progressSignals: {
      latestValidationSummary: {
        handoff_check_resolutions: [{ resolution_status: "valid_falsification" }],
      },
      latestValidationMtime: Date.parse("2026-10-07T18:41:46Z"),
      latestValidationLeadMatchScore: matchScore,
    },
  });
  assert.equal(boundValidation, null, "the old method's result is not the replacement's falsification");

  const corrected = hypothesisProgress.evaluateLeadSupersession({
    records: [],
    cycleId: CYCLE,
    currentLeadKey: "hyp:replacement",
    strongValidationCommit: { active: true, leadKey: "hyp:replacement", kind: "novelty_refinement" },
    leadValidationSummary: boundValidation,
  });
  assert.notEqual(corrected.reason, "lead_falsified_by_completed_run");
  writeState(cwd, "lead-protection", {
    ts: "2026-10-07T19:06:00Z",
    decision: corrected.decision,
    reason: corrected.reason,
    lead: corrected.lead || "hyp:replacement",
  });

  const advanced = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-07T19:07:00Z") });
  assert.equal(advanced.current_milestone, "lead_selected");
  assert.equal(advanced.next_milestone, "reproduction_anchor");
  assert.equal(advanced.lead.selected, true);
});

test("an unmaterialized lead cannot inherit stale data through conclusion", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: progress reported
  // terminal conclusion with no next milestone while the selected lead said
  // needs_materialization and the files under datasets belonged to its pilot.
  const cwd = buildCycle("conclusion");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  writeState(cwd, "conclusion-review", {
    ts: "2026-09-20T14:00:00Z",
    conclusion_gate_passed: false,
    conclusion_blockers: [],
  });

  const blocked = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-20T15:00:00Z") }).progress;
  assert.equal(blocked.current_milestone, "reproduction_anchor");
  assert.equal(blocked.next_milestone, "experiment_data");
  assert.deepEqual(blocked.waiting_on, ["lead_validation_data_status=needs_materialization"]);

  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "materialized",
  });
  writeState(cwd, "conclusion-review", {
    ts: "2026-09-20T15:01:00Z",
    conclusion_gate_passed: true,
  });
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-20T15:01:00Z") }).progress;
  assert.equal(advanced.current_milestone, "conclusion");
  assert.equal(advanced.advanced, true);
});

test("a validated selected simulation output satisfies stale needs_materialization", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: the selected
  // coverage_decay_planar_push_v1 order wrote episodes.csv and manifest.json
  // with passing in-support validation, but progress remained at
  // reproduction_anchor because the earlier lead projection still recorded
  // needs_materialization. No executor owns rewriting that planning field.
  const cwd = buildCycle("reproduction_anchor");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  const outputPath = `.research-lab/datasets/${CYCLE}/simulations/coverage_decay_planar_push_v1/episodes.csv`;
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-09-21T14:21:34Z",
    simulation_orders: [{
      request_id: "coverage_decay_planar_push_v1",
      output_path: outputPath,
      emitted_columns: [{ name: "success", unit: "binary", meaning: "task completion" }],
    }],
  });
  const outputDir = path.join(cwd, path.dirname(outputPath));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: "coverage_decay_planar_push_v1",
    in_support_validation: {
      passed: false,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0 }],
    },
  });

  const rejected = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-21T15:00:00Z") }).progress;
  assert.equal(rejected.current_milestone, "reproduction_anchor", "the rejected pilot remains excluded");

  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: "coverage_decay_planar_push_v1",
    in_support_validation: {
      passed: true,
      arms: [
        { name: "diffusion_policy", in_support_success_rate: 0.7 },
        { name: "chunked_behavior_cloning", in_support_success_rate: 1 },
        { name: "nearest_neighbour_action_chunk_retrieval", in_support_success_rate: 1 },
      ],
    },
  });
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-21T15:01:00Z") }).progress;
  assert.equal(advanced.current_milestone, "experiment_data");
  assert.equal(advanced.next_milestone, "analysis");
  assert.equal(advanced.advanced, true);
});

test("a selected sealed simulation advances after its order record was erased", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-02: H-ARR selected the
  // sealed support_metric_discordance_v2 output, but simulation_orders was null
  // and three methods_followup lanes completed without moving lead_selected.
  const cwd = buildCycle("lead_selected");
  const requestId = "support_metric_discordance_v2";
  const sourceDir = path.join(cwd, ".research-lab", "datasets", CYCLE, "simulations", requestId);
  const sealedDir = path.join(cwd, ".research-lab", "sealed-datasets", CYCLE, `abc123-${requestId}`);
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(sealedDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  fs.writeFileSync(path.join(sealedDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(sourceDir, "manifest.json"), {
    request_id: requestId,
    rows: 2,
    in_support_validation: {
      passed: true,
      arms: [{ name: "retrieval", in_support_success_rate: 0.5 }],
    },
  });
  writeJson(path.join(sealedDir, ".sealed.json"), {
    data_file: "episodes.csv",
    sha256: "abc123",
    source_bundle: sourceDir,
  });
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
    replacement_deferred: [{ deferred_at: "2026-10-02T10:18:01Z", rationale: "replace H-ARR" }],
    selected_hypothesis: {
      statement: "adaptive retrieval rescue on the materialized simulation",
      identification_strategy: {
        validation_data_status: "materialized",
        materialized_dataset: path.join(sealedDir, "episodes.csv"),
      },
    },
  });
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-10-02T09:02:49Z",
    generated_by: "followup-lab-director-327",
    simulation_orders: null,
  });

  const progress = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-02T10:18:32Z") }).progress;
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(progress.advanced, true);
});

test("a selected validated source simulation advances despite a stale projected status", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-03: the selected hypothesis
  // named a validated 20,000-row procedural CSV as materialized, but its
  // projected top-level status stayed needs_materialization and simulation_orders
  // was null through four completed lab-director requery lanes.
  const cwd = buildCycle("lead_selected");
  const requestId = "coverage_prior_art_head_to_head_v1";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const sourceDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(sourceDir, "manifest.json"), {
    request_id: requestId,
    rows: 20000,
    in_support_validation: {
      passed: true,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0.6 }],
    },
  });
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
    selected_hypothesis: {
      statement: "shared-state policy comparison",
      validation_data_status: "materialized",
      identification_strategy: {
        validation_data_status: "materialized",
        materialized_dataset: relativeCsv,
      },
    },
  });
  writeState(cwd, "simulation-orders", { simulation_orders: null });

  const progress = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-03T00:41:39Z") }).progress;
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(progress.advanced, true);
});

test("a canonical materialized-dataset record advances past the reproduction anchor", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-03: the lead projection
  // recorded the analysed 20,000-row CSV as an object, simulation_orders was
  // null, and five gate-restart followups finished while lead_selected held.
  const cwd = buildCycle("lead_selected");
  const requestId = "coverage_prior_art_head_to_head_v1";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const sourceDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(sourceDir, "manifest.json"), {
    request_id: requestId,
    rows: 20000,
    in_support_validation: {
      passed: true,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0.6 }],
    },
  });
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "materialized",
    identification_strategy: {
      validation_data_status: "materialized",
      materialized_dataset: {
        path: relativeCsv,
        manifest: path.join(path.dirname(relativeCsv), "manifest.json"),
        rows: 20000,
        sha256: "82321d590311ca970abd486704b81f8d36cf0c9905c2b8364d5547ac41f71423",
      },
    },
    replacement_deferred: [{
      deferred_at: "2026-10-03T01:42:22Z",
      rationale: "Runner-112 already falsified the equivalence method",
    }],
  });
  writeState(cwd, "simulation-orders", { simulation_orders: null });

  const progress = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-03T01:42:36Z") }).progress;
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(progress.advanced, true);
});

test("pathless materialization metadata does not hide the selected dataset accession", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-10: simulation_orders was
  // null and materialized_dataset recorded only mode, rows, and sha256. Its
  // sibling dataset_or_accession named a validated 34,560-row CSV, yet five
  // adaptive_search_followup lanes finished while lead_selected stayed stuck.
  const cwd = buildCycle("lead_selected");
  const requestId = "state_support_randomized_intervention_v1";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const sourceDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(sourceDir, "manifest.json"), {
    request_id: requestId,
    rows: 34560,
    status: "complete",
    in_support_validation: {
      passed: true,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0.9 }],
    },
  });
  const bundleTime = new Date("2026-10-10T00:06:00Z");
  fs.utimesSync(path.join(sourceDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(sourceDir, "manifest.json"), bundleTime, bundleTime);

  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "materialized",
    selected_hypothesis: {
      statement: "randomized support-removal intervention",
      dataset_or_accession: relativeCsv,
      validation_data_status: "materialized",
      identification_strategy: {
        dataset_or_accession: relativeCsv,
        validation_data_status: "materialized",
        materialized_dataset: {
          mode: "procedural",
          rows: 34560,
          sha256: "4faf7da5c0245e79855881ca002cbeb31a81e92833c05f9ff2b4537ba80f8441",
        },
      },
    },
    replacement_deferred: [{
      deferred_at: "2026-10-09T20:56:39Z",
      rationale: "approved literature services throttled retrieval",
    }],
  });
  writeState(cwd, "simulation-orders", { simulation_orders: null });
  for (let index = 0; index < 5; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-scout-${342 + index}`,
      actionType: "adaptive_search_followup",
      finishedMs: Date.parse(`2026-10-10T01:${10 + index}:00Z`),
    });
  }

  const progress = deriveProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-10-10T01:33:03Z"),
  });
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(
    stallFindings({
      progress,
      config: { stallMinutes: 30, laneChurn: 3, noEvidenceMinutes: 90 },
      now: Date.parse("2026-10-10T01:33:03Z"),
    }).some((item) => item.signature === "lane_churn:lead_selected:adaptive_search_followup"),
    false,
  );
});

test("a completed selected dataset path advances without a rewritten materialization flag", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-03: the selected lead kept
  // materialized_dataset=null and needs_materialization after its named
  // residual-guided bundle completed with row_count=4,000 and passed in-support
  // validation. Four execution-audit lanes finished while lead_selected held.
  const cwd = buildCycle("lead_selected");
  const requestId = "residual_guided_support_acquisition_v1";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const sourceDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(sourceDir, "manifest.json"), {
    request_id: requestId,
    row_count: 4000,
    status: "complete",
    in_support_validation: {
      passed: true,
      arms: [{ name: "chunked_bc", in_support_success_rate: 0.4 }],
    },
  });
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
    identification_strategy: {
      dataset_or_accession: relativeCsv,
      validation_data_status: "needs_materialization",
    },
    selected_hypothesis: {
      statement: "residual-guided acquisition transfers across policy classes",
      dataset_or_accession: relativeCsv,
      validation_data_status: "needs_materialization",
      identification_strategy: {
        dataset_or_accession: relativeCsv,
        materialized_dataset: null,
        validation_data_status: "needs_materialization",
      },
    },
  });
  writeState(cwd, "simulation-orders", { simulation_orders: null });

  const progress = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-03T13:35:19Z") }).progress;
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(progress.advanced, true);
});

test("a reissued simulation order does not inherit the rejected pilot through conclusion", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: a 09:39 stand-in
  // pilot passed its manifest checks, then LabDirector rejected it and reissued
  // the order at 15:28. Progress still reported terminal conclusion, with no
  // next milestone, instead of making the replacement data actionable.
  const cwd = buildCycle("conclusion");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  const outputPath = `.research-lab/datasets/${CYCLE}/simulations/coverage_decay_planar_push_v1/episodes.csv`;
  const outputDir = path.join(cwd, path.dirname(outputPath));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: "coverage_decay_planar_push_v1",
    in_support_validation: {
      passed: true,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0.7 }],
    },
  });
  const pilotTime = new Date("2026-09-21T09:39:26Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), pilotTime, pilotTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), pilotTime, pilotTime);
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-09-21T15:28:22Z",
    generated_by: "followup-lab-director-133",
    simulation_orders: [{
      request_id: "coverage_decay_planar_push_v1",
      output_path: outputPath,
      emitted_columns: [{ name: "success", unit: "binary", meaning: "task completion" }],
    }],
  });

  const blocked = recordProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-21T15:31:42Z") }).progress;
  assert.equal(blocked.current_milestone, "reproduction_anchor");
  assert.equal(blocked.next_milestone, "experiment_data");

  const replacementTime = new Date("2026-09-21T15:32:00Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), replacementTime, replacementTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), replacementTime, replacementTime);
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: replacementTime.getTime() }).progress;
  assert.equal(advanced.current_milestone, "experiment_data");
  assert.equal(advanced.next_milestone, "analysis");
  assert.equal(advanced.advanced, true);
});

test("a matching resumable bundle survives narrative requery drift", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: while the v2 order
  // retained the same request, factors, seeds, 2,842-episode cells and schema,
  // director prose drift reset updated_at after 10/90 complete cells and held
  // progress at reproduction_anchor with needs_materialization.
  const cwd = buildCycle("reproduction_anchor");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  const outputPath = `.research-lab/datasets/${CYCLE}/simulations/coverage_decay_planar_push_power_v2/episodes.csv`;
  const order = {
    request_id: "coverage_decay_planar_push_power_v2",
    simulator_backend: "mujoco",
    output_path: outputPath,
    conditions: [
      { factor: "policy_class", levels: ["diffusion_policy", "chunked_behavior_cloning"] },
      { factor: "normalized_support_distance", levels: ["0.00", "1.00"] },
    ],
    seeds: [0, 1, 2],
    episodes_per_condition: 2842,
    emitted_columns: [
      { name: "episode_id", unit: "id", meaning: "unique episode" },
      { name: "success", unit: "binary", meaning: "task completion" },
    ],
  };
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-09-21T21:18:07Z",
    generated_by: "followup-lab-director-149",
    simulation_orders: [order],
  });
  const outputDir = path.join(cwd, path.dirname(outputPath));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: order.request_id,
    simulator_backend: "mujoco",
    seeds: [0, 1, 2],
    episodes_per_condition: 2842,
    emitted_columns: ["episode_id", "success"],
    condition_levels: {
      policy_class: ["diffusion_policy", "chunked_behavior_cloning"],
      normalized_support_distance: [0, 1],
    },
    completed_cells: [{ cell: "diffusion_policy__d0.00__s0", episodes: 2842 }],
    remaining_cells: ["diffusion_policy__d1.00__s0"],
    rows: 2842,
    in_support_validation: {
      passed: true,
      arms: [
        { name: "diffusion_policy", in_support_success_rate: 0.7 },
        { name: "chunked_behavior_cloning", in_support_success_rate: 1 },
      ],
    },
  });
  const bundleTime = new Date("2026-09-21T20:37:40Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), bundleTime, bundleTime);

  const progress = recordProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-09-21T21:18:15Z"),
  }).progress;
  assert.equal(progress.current_milestone, "experiment_data");
  assert.equal(progress.next_milestone, "analysis");
  assert.equal(progress.advanced, true);
});

test("replacement simulation data invalidates republished pre-bundle analysis and reviews", () => {
  // MEASURED ON cycle-a-20260919, 2026-09-21: the conforming 4,500-row
  // bundle completed at 17:05, but validation-results/evidence-packets still
  // cited only failed runners from the prior day. Their projections and the
  // conclusion review were rewritten at 17:07, so mtimes made progress claim
  // terminal conclusion and offered no next milestone.
  const cwd = buildCycle("conclusion");
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  const outputPath = `.research-lab/datasets/${CYCLE}/simulations/coverage_decay_planar_push_v1/episodes.csv`;
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-09-21T16:32:43Z",
    simulation_orders: [{
      request_id: "coverage_decay_planar_push_v1",
      output_path: outputPath,
      emitted_columns: [{ name: "success", unit: "binary", meaning: "task completion" }],
    }],
  });
  const outputDir = path.join(cwd, path.dirname(outputPath));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: "coverage_decay_planar_push_v1",
    in_support_validation: {
      passed: true,
      arms: [{ name: "diffusion_policy", in_support_success_rate: 0.7 }],
    },
  });
  const bundleTime = new Date("2026-09-21T17:05:26Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), bundleTime, bundleTime);

  addFinishedLane(cwd, {
    laneId: "followup-runner-08",
    actionType: "methods_followup",
    finishedMs: Date.parse("2026-09-20T14:11:40Z"),
  });
  for (const [laneId, finishedAt] of [
    ["followup-engineer-28", "2026-09-21T15:55:02Z"],
    ["followup-engineer-29", "2026-09-21T16:29:13Z"],
    ["followup-engineer-30", "2026-09-21T17:07:03Z"],
  ]) {
    addFinishedLane(cwd, {
      laneId,
      actionType: "simulation_data_generation_followup",
      finishedMs: Date.parse(finishedAt),
    });
  }
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "old", provenance: { lane_id: "followup-runner-08" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "old", provenance: ["followup-runner-08"] }],
  });
  writeState(cwd, "conclusion-review", {
    ts: "2026-09-21T17:07:08Z",
    conclusion_gate_passed: false,
  });
  writeJson(progressPath({ cwd, cycleId: CYCLE }), {
    current_milestone: "conclusion",
    reached_at: "2026-09-21T15:31:42Z",
  });

  const blocked = recordProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-09-21T17:07:11Z"),
  }).progress;
  assert.equal(blocked.current_milestone, "experiment_data");
  assert.equal(blocked.next_milestone, "analysis");
  assert.equal(blocked.advanced, true);
  assert.deepEqual(blocked.waiting_on, [
    "analysis_stale_for_experiment_data: validation results and evidence packets cite no lane completed after the selected simulation bundle",
  ]);

  const analysisMs = Date.parse("2026-09-21T17:12:00Z");
  addFinishedLane(cwd, {
    laneId: "followup-runner-09",
    actionType: "hypothesis_followup",
    finishedMs: analysisMs,
  });
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "fresh", provenance: { lane_id: "followup-runner-09" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "fresh", provenance: ["followup-runner-09"] }],
  });
  const analysed = deriveProgress({ cwd, cycleId: CYCLE, now: analysisMs });
  assert.equal(analysed.current_milestone, "analysis");
  assert.equal(analysed.next_milestone, "gate_review");

  appendJsonl(cwd, "gate-review-history", [{ ts: "2026-09-21T17:13:00Z", gate_passed: false }]);
  const gated = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-21T17:13:00Z") });
  assert.equal(gated.current_milestone, "gate_review");
  assert.equal(gated.next_milestone, "conclusion");

  writeState(cwd, "conclusion-review", {
    ts: "2026-09-21T17:14:00Z",
    conclusion_gate_passed: false,
  });
  const concluded = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-21T17:14:00Z") });
  assert.equal(concluded.current_milestone, "conclusion");
  assert.equal(concluded.next_milestone, null);
});

test("an audited full-order pilot reaches analysis while claim review still waits for validation", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-11-22: Engineer 1336 measured
  // the entire 56-row calibration order and Engineer 1337 audited its criteria.
  // Three interpretations of Runner 862 finished after the bundle, but the
  // validation and packet projections still cited only the older run.
  const cwd = buildCycle("analysis");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
  });
  const requestId = "compact_state_v2_phase_matched_replication";
  const outputPath = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const seeds = [2114002];
  const criteria = [{ name: "retrieval_placement_activation", threshold: 0.15, comparator: ">=" }];
  const orderPilot = { seeds, episodes_per_condition: 14, criteria };
  writeState(cwd, "simulation-orders", {
    updated_at: "2026-11-22T19:32:00Z",
    simulation_orders: [{
      request_id: requestId, output_path: outputPath, seeds, episodes_per_condition: 14,
      emitted_columns: [{ name: "success" }], pilot: orderPilot, pilot_only: false,
    }],
  });
  const csvPath = path.join(cwd, outputPath);
  const manifestPath = path.join(path.dirname(csvPath), "manifest.json");
  const csv = `success\n${"1\n".repeat(40)}${"0\n".repeat(16)}`;
  const csvHash = createHash("sha256").update(csv).digest("hex");
  const producerId = "followup-engineer-1336";
  const manifest = {
    request_id: requestId, lane_id: producerId, row_count: 56, status: "complete",
    analysis_eligible: true, complete_sweep: true, full_sweep_executed: false,
    pilot: {
      seeds, episodes_per_condition: 14, passed: true, csv_sha256_at_gate: csvHash,
      criteria_results: criteria.map(({ name, threshold }) => ({ name, threshold, observed: 1, passed: true })),
    },
    in_support_validation: { passed: true, arms: [{ in_support_success_rate: 1 }] },
  };
  const bundleTime = new Date("2026-11-22T19:36:57.415Z");
  writeJson(manifestPath, manifest);
  fs.writeFileSync(csvPath, csv);
  for (const file of [csvPath, manifestPath]) fs.utimesSync(file, bundleTime, bundleTime);

  const finish = (laneId, actionType, ts) => addFinishedLane(cwd, {
    laneId, actionType, finishedMs: Date.parse(ts),
  });
  const oldRunner = "followup-runner-862";
  finish(oldRunner, "methods_followup", "2026-11-22T17:10:48Z");
  const cite = (laneId) => {
    writeState(cwd, "validation-results", { validation_results: [{ provenance: { lane_id: laneId } }] });
    writeState(cwd, "evidence-packets", { evidence_packets: [{ provenance: [laneId] }] });
  };
  cite(oldRunner);

  const producer = finish(producerId, "simulation_data_generation_followup", "2026-11-22T19:37:35Z");
  writeJson(path.join(producer, "result.json"), {
    status: "completed",
    extracted_json: { simulation_outputs: [{ request_id: requestId, csv_path: csvPath, manifest_path: manifestPath, rows: 56, return_code: 0 }] },
  });
  for (const [laneId, ts] of [
    ["followup-analyst-1703", "2026-11-22T19:39:03Z"],
    ["followup-analyst-1700", "2026-11-22T19:40:17Z"],
    ["followup-analyst-1695", "2026-11-22T19:42:58Z"],
  ]) {
    const lane = finish(laneId, "runner_result_interpretation_followup", ts);
    writeJson(path.join(lane, "result.json"), {
      status: "completed", extracted_json: { lab_director_validation_report: { runner_lane_id: oldRunner } },
    });
  }
  const auditDir = finish("followup-engineer-1337", "runner_execution_audit_followup", "2026-11-22T19:41:41Z");
  writeJson(path.join(auditDir, "role-plan.json"), {
    role: "engineer", action_type: "runner_execution_audit_followup",
    planner_metadata: { audit_target: { lane_id: producerId } },
  });
  const auditChecks = ["identity", "no_silent_fallback", "plausibility", "completeness", "positive_control"]
    .map((check) => ({ check, verdict: "pass" }));
  const audit = { target_lane_id: producerId, verdict: "pass", checks: auditChecks };
  const publishAudit = (report) => writeJson(path.join(auditDir, "result.json"), {
    status: "completed", extracted_json: { execution_audit: report },
  });
  const now = Date.parse("2026-11-22T19:45:29.848Z");
  const progress = () => recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  const churn = (observed) => stallFindings({ progress: observed, config: supervisorConfig({}), now })
    .find(({ signature }) => signature === "lane_churn:experiment_data:runner_result_interpretation_followup");

  publishAudit({ ...audit, target_lane_id: oldRunner });
  const blocked = progress();
  assert.equal(blocked.current_milestone, "experiment_data");
  assert.deepEqual(churn(blocked).lane_ids.slice().sort(), ["followup-analyst-1695", "followup-analyst-1700", "followup-analyst-1703"]);

  // A gate round after the audit still has no fresh claim evidence to review.
  appendJsonl(cwd, "gate-review-history", [{ ts: "2026-11-22T19:44:00Z", gate_passed: false }]);
  publishAudit(audit);
  const analysed = progress();
  assert.equal(analysed.current_milestone, "analysis");
  assert.equal(analysed.reached_at, "2026-11-22T19:41:41.000Z");
  assert.equal(analysed.next_milestone, "gate_review");
  assert.match(analysed.waiting_on[0], /^claim_validation_not_published:/);
  assert.equal(analysed.advanced, true);
  assert.equal(churn(analysed), undefined);

  publishAudit({ ...audit, verdict: "fail" });
  assert.equal(progress().current_milestone, "experiment_data");
  publishAudit({ ...audit, checks: auditChecks.filter(({ check }) => check !== "positive_control") });
  assert.equal(progress().current_milestone, "experiment_data");
  publishAudit(audit);
  fs.writeFileSync(csvPath, csv.replace("1", "0"));
  fs.utimesSync(csvPath, bundleTime, bundleTime);
  assert.equal(progress().current_milestone, "experiment_data");
  fs.writeFileSync(csvPath, csv);
  fs.utimesSync(csvPath, bundleTime, bundleTime);

  const newRunner = "followup-runner-863";
  finish(newRunner, "methods_followup", "2026-11-22T19:43:30Z");
  cite(newRunner);
  assert.equal(progress().current_milestone, "gate_review");
});

test("fresh evidence for a selected materialized bundle reopens a stale conclusion", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-04: progress stayed at
  // terminal conclusion through three completed methods followups even though
  // the selected materialized 90,000-row bundle had fresh Runner-128 evidence
  // newer than the last gate round. The materialized planning flag must not
  // disable the selected bundle's evidence epoch.
  const cwd = buildCycle("conclusion");
  const requestId = "randomized_local_gap_placement_v1";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const outputDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: requestId,
    rows: 2,
    in_support_validation: {
      passed: true,
      arms: [{ name: "compact_diffusion_policy", in_support_success_rate: 0.75 }],
    },
  });
  const bundleTime = new Date("2026-09-20T14:30:00Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), bundleTime, bundleTime);

  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "materialized",
    selected_hypothesis: {
      identification_strategy: {
        materialized_dataset: { path: relativeCsv, rows: 2 },
      },
    },
  });
  const runnerMs = Date.parse("2026-09-20T14:40:00Z");
  addFinishedLane(cwd, {
    laneId: "followup-runner-128",
    actionType: "methods_followup",
    finishedMs: runnerMs,
  });
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "fresh", provenance: { lane_id: "followup-runner-128" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "fresh", provenance: ["followup-runner-128"] }],
  });

  const progress = deriveProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-09-20T15:00:00Z"),
  });
  assert.equal(progress.current_milestone, "analysis");
  assert.equal(progress.next_milestone, "gate_review");
  assert.deepEqual(progress.waiting_on, [
    "gate_review_not_published: gate-review-history has not been written",
  ]);
});

test("supporting analyses leave a selected lead's published gate and document reviews current", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-04: Runners 881/882
  // published supporting results after the gate reviewed primary Runner 872.
  // The progress file returned to analysis while four interpretations finished
  // and report and paper reviews were already being published.
  const cwd = buildCycle("analysis");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, ".research-lab");
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/selected/episodes.csv`;
  const csv = path.join(cwd, relativeCsv);
  fs.mkdirSync(path.dirname(csv), { recursive: true });
  fs.writeFileSync(csv, "episode_id,success\n1,1\n");
  const manifest = path.join(path.dirname(csv), "manifest.json");
  writeJson(manifest, {
    request_id: "selected", rows: 1,
    in_support_validation: { passed: true, arms: [{ in_support_success_rate: 1 }] },
  });
  const bundleTime = new Date("2026-11-30T17:00:00Z");
  fs.utimesSync(csv, bundleTime, bundleTime);
  fs.utimesSync(manifest, bundleTime, bundleTime);
  writeState(cwd, "lab-director-hypothesis", {
    status: "selected",
    selected_at_epoch_ms: Date.parse("2026-11-30T16:00:44Z"),
    validation_data_status: "materialized",
    selected_hypothesis: {
      primary_family: "paired_cut", statement: "The paired gap changes with the observation cut.",
      identification_strategy: { materialized_dataset: { path: relativeCsv, rows: 1 } },
    },
  });
  writeState(cwd, "analysis-contract-policy", {
    enabled: true, specs: { paired_cut: { comparator: "baseline", required_contrast_ids: ["gap"] } },
  });
  const contractId = currentAnalysisContract(root, CYCLE).contract_id;
  const runners = [];
  function finishRunner(number, finishedAt, evidenceRole) {
    const lane_id = `followup-runner-${number}`;
    const dir = addFinishedLane(cwd, { laneId: lane_id, actionType: "methods_followup", finishedMs: Date.parse(finishedAt) });
    if (evidenceRole === "primary") writeJson(path.join(dir, "analysis-contract-preflight.json"), { contract_id: contractId });
    writeJson(path.join(dir, "result.json"), {
      status: "completed", analysis_contract_validation: {
        contract_id: contractId, evidence_role: evidenceRole,
        status: evidenceRole === "primary" ? "verified" : "supporting",
      },
    });
    runners.push(lane_id);
    writeState(cwd, "cycle-run-state", { lane_statuses: runners.map((id) => ({ lane_id: id, status: "completed" })) });
    writeState(cwd, "validation-results", { validation_results: runners.map((id) => ({ provenance: { lane_id: id } })) });
    writeState(cwd, "evidence-packets", { evidence_packets: [{ provenance: [...runners] }] });
    return lane_id;
  }
  const primary = finishRunner(872, "2026-11-30T21:27:03Z", "primary");
  const reachedAt = "2026-12-04T03:59:34.000Z";
  finishRunner(881, reachedAt, "supporting");
  const interpretations = [[2383, "04:35:53"], [2384, "04:37:42"],
    [2386, "05:38:29"], [2387, "05:40:18"]].map(([id, time]) => {
    const laneId = `followup-analyst-${id}`;
    addFinishedLane(cwd, {
      laneId, actionType: "runner_result_interpretation_followup",
      finishedMs: Date.parse(`2026-12-04T${time}Z`),
    });
    return laneId;
  });
  finishRunner(882, "2026-12-04T05:36:53Z", "supporting");
  const now = Date.parse("2026-12-04T06:11:25Z");
  const reviewRound = (ts, validation_lane_id) => appendJsonl(cwd, "gate-review-history", [{
    ts, score: 77, pass: true, evidence_revision: { analysis_contract_id: contractId, validation_lane_id },
  }]);
  const publishGate = (ts, validation_lane_id) => writeState(cwd, "gate-review", {
    ts, gate_passed: true, independent_gate_passed: false,
    gate_scientific_blockers: ["Coverage limitation remains."],
    review_measurement: {
      under_contract: true, measured: true, analysis_contract_id: contractId, validation_lane_id,
    },
  });
  publishGate("2026-12-04T06:08:55Z", primary);
  writeState(cwd, "conclusion-review", { ts: "2026-12-04T06:08:26Z", conclusion_gate_passed: true });
  for (const [kind, counter] of [["paper", "paper"], ["report", "research-report"]]) {
    const document = path.join(root, `${kind}s`, `${CYCLE}-${counter}-v0218.json`);
    writeJson(document, { content_hash: "paired-cut", generated_at: "2026-12-04T05:55:00Z" });
    writeState(cwd, `${kind}-review`, {
      ts: "2026-12-04T06:08:21Z", [`${kind}_path`]: document, [`${kind}_gate_passed`]: false,
      [`${kind}_blockers`]: ["Independent document review requires a disclosure repair."],
    });
  }

  const config = supervisorConfig({});
  const signature = "lane_churn:analysis:runner_result_interpretation_followup";
  const unreconciled = deriveProgress({ cwd, cycleId: CYCLE, now, pinnedReachedAtMs: Date.parse(reachedAt) });
  assert.equal(unreconciled.current_milestone, "analysis");
  assert.deepEqual(stallFindings({ progress: unreconciled, config, now }).find((r) => r.signature === signature)?.lane_ids, interpretations);
  writeJson(progressPath({ cwd, cycleId: CYCLE }), unreconciled);

  // The gate's last changed history row predates both supporting runs.
  reviewRound("2026-12-02T22:19:43Z", primary);
  const progress = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(progress.previous_milestone, "analysis");
  assert.equal(progress.current_milestone, "document_review");
  assert.equal(progress.next_milestone, "document_complete");
  assert.ok(progress.waiting_on.includes("paper_blocker: Independent document review requires a disclosure repair."));
  publishGate("2026-12-02T22:19:43Z", primary);
  assert.equal(deriveProgress({ cwd, cycleId: CYCLE, now }).current_milestone, "document_review",
    "a supporting run also leaves the gate current before its projection refreshes");

  // New verified primary evidence still requires a round for that specific run.
  const fresh = finishRunner(883, "2026-12-04T06:10:00Z", "primary");
  assert.equal(deriveProgress({ cwd, cycleId: CYCLE, now }).current_milestone, "analysis");
  publishGate("2026-12-04T06:10:15Z", fresh);
  reviewRound("2026-12-04T06:10:30Z", primary);
  assert.equal(deriveProgress({ cwd, cycleId: CYCLE, now }).current_milestone, "analysis");
  reviewRound("2026-12-04T06:10:45Z", fresh);
  assert.equal(deriveProgress({ cwd, cycleId: CYCLE, now }).current_milestone, "gate_review");
});

test("replacement bundle starts a new experiment-data churn epoch", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-06: progress retained the
  // 17:36 v1 experiment_data timestamp after v2 landed at 20:25, so the stall
  // detector attributed Runner-156, Runner-157 and Analyst-436's v1 work to
  // the v2 freshness wait. Analyst-437 had just produced the runnable v2
  // handoff; those earlier lanes could not diagnose whether v2 was stuck.
  const cwd = buildCycle("experiment_data");
  const requestId = "coverage_allocation_factorial_v2";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const outputDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: requestId,
    rows: 2,
    in_support_validation: {
      passed: true,
      arms: [{ name: "compact_diffusion_policy", in_support_success_rate: 1 }],
    },
  });
  const bundleMs = Date.parse("2026-10-06T20:25:31.895Z");
  const bundleTime = new Date(bundleMs);
  fs.utimesSync(path.join(outputDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), bundleTime, bundleTime);

  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "materialized",
    selected_hypothesis: {
      identification_strategy: { materialized_dataset: { path: relativeCsv, rows: 2 } },
    },
  });
  for (const [laneId, finishedAt] of [
    ["followup-analyst-436", "2026-10-06T18:40:42Z"],
    ["followup-runner-156", "2026-10-06T18:47:05Z"],
    ["followup-runner-157", "2026-10-06T18:47:08Z"],
  ]) {
    addFinishedLane(cwd, {
      laneId,
      actionType: "methods_followup",
      finishedMs: Date.parse(finishedAt),
    });
  }
  const freshHandoffLane = addFinishedLane(cwd, {
    laneId: "followup-analyst-437",
    actionType: "novelty_followup",
    finishedMs: Date.parse("2026-10-06T20:55:18Z"),
  });
  writeJson(path.join(freshHandoffLane, "handoff-validation-plan.json"), {
    analysis_design_memo: {
      final_handoff_readiness: { ready_for_runner: true, blocking_reason: null },
    },
    handoff_checks: [{
      check_id: "coverage_allocation_factorial_v2_primary",
      dataset_declared: relativeCsv,
      dataset: relativeCsv,
      exposures: ["support_allocation", "normalized_support_distance"],
    }],
    validation_code_blueprints: [{
      check_id: "coverage_allocation_factorial_v2_primary",
      code: "print('validate v2')",
    }],
  });
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "v1", provenance: { lane_id: "followup-runner-157" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "v1", provenance: ["followup-runner-157"] }],
  });
  writeJson(progressPath({ cwd, cycleId: CYCLE }), {
    current_milestone: "experiment_data",
    reached_at: "2026-10-06T17:36:18.061Z",
  });

  const now = Date.parse("2026-10-06T20:55:54Z");
  const blocked = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(blocked.current_milestone, "experiment_data");
  assert.equal(blocked.reached_at, "2026-10-06T20:55:18.000Z");
  assert.deepEqual(Object.keys(blocked.lanes_since_milestone.by_action_type), []);
  assert.deepEqual(stallFindings({ progress: blocked, config: supervisorConfig({}), now }), []);

  const freshRunnerMs = Date.parse("2026-10-06T20:56:30Z");
  addFinishedLane(cwd, {
    laneId: "followup-runner-158",
    actionType: "methods_followup",
    finishedMs: freshRunnerMs,
  });
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "v2", provenance: { lane_id: "followup-runner-158" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "v2", provenance: ["followup-runner-158"] }],
  });
  const advanced = recordProgress({ cwd, cycleId: CYCLE, now: freshRunnerMs }).progress;
  assert.equal(advanced.current_milestone, "analysis");
  assert.equal(advanced.next_milestone, "gate_review");
});

test("a conclusion built before its sibling gate-history write advances", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-04: gatekeeper-187
  // completed at 17:06:22, conclusion-review consumed it at 17:06:25, and the
  // same refresh appended gate-review-history at 17:06:28. Four gate and four
  // execution-audit lanes finished while the impossible write-order check kept
  // the pipeline at gate_review.
  const cwd = buildCycle("gate_review");
  const requestId = "support_metric_discordance_v2";
  const relativeCsv = `.research-lab/datasets/${CYCLE}/simulations/${requestId}/episodes.csv`;
  const outputDir = path.join(cwd, path.dirname(relativeCsv));
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "episodes.csv"), "episode_id,success\n1,1\n2,0\n", "utf8");
  writeJson(path.join(outputDir, "manifest.json"), {
    request_id: requestId,
    rows: 2,
    in_support_validation: {
      passed: true,
      arms: [{ name: "compact_diffusion_policy", in_support_success_rate: 0.75 }],
    },
  });
  const bundleTime = new Date("2026-10-04T15:45:00Z");
  fs.utimesSync(path.join(outputDir, "episodes.csv"), bundleTime, bundleTime);
  fs.utimesSync(path.join(outputDir, "manifest.json"), bundleTime, bundleTime);

  const leadPath = path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`);
  writeJson(leadPath, {
    ...JSON.parse(fs.readFileSync(leadPath, "utf8")),
    validation_data_status: "needs_materialization",
    selected_hypothesis: {
      identification_strategy: {
        materialized_dataset: { path: relativeCsv, rows: 2 },
      },
    },
  });
  const analysisMs = Date.parse("2026-10-04T16:50:21Z");
  addFinishedLane(cwd, {
    laneId: "followup-runner-135",
    actionType: "methods_followup",
    finishedMs: analysisMs,
  });
  writeState(cwd, "validation-results", {
    validation_results: [{ validation_id: "fresh", provenance: { lane_id: "followup-runner-135" } }],
  });
  writeState(cwd, "evidence-packets", {
    evidence_packets: [{ evidence_packet_id: "fresh", provenance: ["followup-runner-135"] }],
  });

  const gateSourceMs = Date.parse("2026-10-04T17:06:22Z");
  writeState(cwd, "gate-review", {
    gate_passed: false,
    gatekeeper_review_status_by_rubric: [{
      rubric: "technical_quality",
      lane_id: "followup-gatekeeper-187",
      source_mtime: gateSourceMs,
    }],
  });
  fs.writeFileSync(
    path.join(stateDir(cwd), `${CYCLE}-gate-review-history.jsonl`),
    `${JSON.stringify({ ts: "2026-10-04T17:06:28.264Z", score: 43, pass: false })}\n`,
    "utf8",
  );
  writeState(cwd, "conclusion-review", {
    ts: "2026-10-04T17:06:25.993Z",
    conclusion_gate_passed: false,
    conclusion_blockers: [
      "Clarity: clearer primary and robustness figures are still needed",
      "Bounded by the gatekeeper's critical clarity score (28)",
    ],
  });

  const progress = deriveProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-10-04T17:06:31Z"),
  });
  assert.equal(progress.current_milestone, "conclusion");
  assert.equal(progress.next_milestone, null);

  writeState(cwd, "gate-review", {
    gate_passed: false,
    gatekeeper_review_status_by_rubric: [{
      rubric: "technical_quality",
      lane_id: "followup-gatekeeper-188",
      source_mtime: Date.parse("2026-10-04T17:06:27Z"),
    }],
  });
  const stale = deriveProgress({
    cwd,
    cycleId: CYCLE,
    now: Date.parse("2026-10-04T17:06:31Z"),
  });
  assert.equal(stale.current_milestone, "gate_review", "new gate evidence must still reopen conclusion");
});

test("an empty cycle has no milestone and waits on the field landscape", () => {
  const cwd = tmpdir("rl-stall-empty-");
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.now() });
  assert.equal(progress.current_milestone, null);
  assert.equal(progress.next_milestone, "field_landscape");
  assert.equal(progress.lead.selected, false);
});

test("a gate round from before the lead does not skip the cycle forward", () => {
  // The real shape: cycle-a-20260919 held 11 gate rounds in
  // gate-review-history.jsonl from BEFORE the lead existed. A high-water mark
  // over "which artifacts exist" would have called that cycle gate_review while
  // it had not run one experiment.
  const cwd = buildCycle("lead_selected");
  appendJsonl(cwd, "gate-review-history", [
    { ts: "2026-09-19T13:46:57Z", gate_passed: false },
    { ts: "2026-09-20T06:07:09Z", gate_passed: false },
  ]);
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-09-20T12:00:00Z") });
  assert.equal(progress.current_milestone, "lead_selected");
  assert.equal(progress.next_milestone, "reproduction_anchor");
});

test("unreviewed harvest candidates are named as what the cycle waits on", () => {
  const cwd = buildCycle("field_landscape");
  writeState(cwd, "frontier-harvest", {
    top_k: [
      { paper_id: "doi:10.48550/arxiv.2505.06111", title: "UniVLA", review_status: "pending" },
      { paper_id: "doi:10.48550/arxiv.2506.19850", title: "Unified VLA", review_status: "pending" },
      { paper_id: "doi:ok", title: "Reviewed", review_status: "accepted" },
    ],
  });
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.now() });
  assert.equal(progress.current_milestone, "field_landscape");
  assert.equal(progress.next_milestone, "frontier_harvest_reviewed");
  assert.match(progress.waiting_on[0], /frontier_harvest_unreviewed: 2 harvested top-K/);
  assert.match(progress.waiting_on[0], /arxiv\.2505\.06111/);
});

test("the newest lead-selection rejection reasons remain visible as history", () => {
  const cwd = buildCycle("owner_selection");
  writeState(cwd, "lead-selection-rejections", {
    cycle_id: CYCLE,
    rejections: [
      { rejected_at: "2026-09-20T04:00:00Z", reasons: ["an older reason"] },
      { rejected_at: "2026-09-20T05:35:53Z", reasons: ["frontier_harvest_unreviewed: 12 harvested top-K candidate(s)"] },
    ],
  });
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: Date.now() });
  assert.equal(progress.next_milestone, "lead_selected");
  assert.deepEqual(progress.lead_selection_rejections, ["frontier_harvest_unreviewed: 12 harvested top-K candidate(s)"]);
});

test("a settled frontier clears its historical lead rejection and the cycle can advance", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-02: owner_selection was
  // stuck for 429 minutes while progress treated a Sep 20 12-paper rejection as
  // live after the frontier artifact had settled every top-K review on Sep 21.
  const cwd = buildCycle("owner_selection");
  writeState(cwd, "lead-selection-rejections", {
    cycle_id: CYCLE,
    rejections: [{
      rejected_at: "2026-09-20T05:50:25Z",
      reasons: ["frontier_harvest_unreviewed: 12 harvested top-K candidate(s)"],
    }],
  });
  const waiting = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-02T05:56:00Z") });
  assert.equal(waiting.current_milestone, "owner_selection");
  assert.deepEqual(waiting.waiting_on, ["lead_selected_not_published: lab-director-hypothesis has not been written"]);

  STAGES.lead_selected(cwd);
  const advanced = deriveProgress({ cwd, cycleId: CYCLE, now: Date.parse("2026-10-02T05:57:00Z") });
  assert.equal(advanced.current_milestone, "lead_selected");
  assert.equal(advanced.next_milestone, "reproduction_anchor");
});

test("lanes finished since the milestone advanced are grouped by action_type", () => {
  const cwd = buildCycle("lead_selected");
  addFinishedLane(cwd, { laneId: "followup-lab-director-39", actionType: "lab_director_requery_followup", finishedMs: LEAD_MS + 10 * MINUTE });
  addFinishedLane(cwd, { laneId: "followup-lab-director-40", actionType: "lab_director_requery_followup", finishedMs: LEAD_MS + 20 * MINUTE });
  addFinishedLane(cwd, { laneId: "followup-scout-40", actionType: "adaptive_search_followup", status: "failed", finishedMs: LEAD_MS + 30 * MINUTE });
  // Before the lead: history, not churn.
  addFinishedLane(cwd, { laneId: "followup-scout-01", actionType: "adaptive_search_followup", finishedMs: LEAD_MS - 60 * MINUTE });

  const progress = deriveProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 60 * MINUTE });
  assert.equal(progress.lanes_since_milestone.total, 3);
  assert.equal(progress.lanes_since_milestone.by_action_type.lab_director_requery_followup.total, 2);
  assert.equal(progress.lanes_since_milestone.by_action_type.adaptive_search_followup.failed, 1);
});

test("an explicitly bound pilot falsification releases a family-alias lead stall", () => {
  // MEASURED ON cycle-a-20260919, 2026-10-09: at lead_selected,
  // three reasoning_literature_scout lanes (and 24 other followups) finished
  // after runner-208 validly falsified hyp:8dfa8dc457fa6bfe. Its result used
  // family `pilot_eligibility_threshold` while the lead used
  // `factorial_support_geometry_decomposition`, so family matching returned
  // zero and novelty_refinement_window kept the retired method selected.
  const cwd = buildCycle("lead_selected");
  const leadKey = "hyp:8dfa8dc457fa6bfe";
  for (let index = 0; index < 3; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-scout-${319 + index}`,
      actionType: "reasoning_literature_scout",
      finishedMs: LEAD_MS + (index + 1) * MINUTE,
    });
  }
  const stalled = deriveProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 175 * MINUTE });
  const churn = stallFindings({
    progress: stalled,
    config: supervisorConfig({}),
    now: LEAD_MS + 175 * MINUTE,
  }).find((item) => item.signature === "lane_churn:lead_selected:reasoning_literature_scout");
  assert.ok(churn, "the measured lane-churn state must be reproduced");

  const validation = {
    primary_hypothesis_id: leadKey,
    handed_hypothesis_id: leadKey,
    hypothesis_alignment: { bound_to_handed_hypothesis: true, handed_hypothesis_id: leadKey },
    handoff_check_resolutions: [{
      check_id: "CHK-SGF-V1-PILOT-COMPETENCE-REPAIR",
      pass_fail: "fail",
      resolution_status: "valid_falsification",
    }],
  };
  const currentValidation = validationOfCurrentLead({
    root: path.join(cwd, ".research-lab"),
    cycleId: CYCLE,
    currentLeadKey: leadKey,
    progressSignals: {
      latestValidationMtime: LEAD_MS + 60 * MINUTE,
      latestValidationLeadMatchScore: 0,
      latestValidationSummary: validation,
    },
  });
  assert.equal(currentValidation, validation, "the exact driver binding must outrank a family alias");

  const release = hypothesisProgress.evaluateLeadSupersession({
    records: [],
    cycleId: CYCLE,
    currentLeadKey: leadKey,
    currentLeadStatement: "the support geometry lead",
    strongValidationCommit: { active: true, leadKey, kind: "novelty_refinement" },
    leadValidationSummary: currentValidation,
  });
  assert.equal(release.reason, "lead_falsified_by_completed_run");
  writeState(cwd, "lead-protection", {
    ...release,
    ts: new Date(LEAD_MS + 61 * MINUTE).toISOString(),
  });

  const reopened = deriveProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 176 * MINUTE });
  assert.equal(reopened.current_milestone, "owner_selection");
  assert.equal(reopened.next_milestone, "lead_selected");
  assert.notEqual(reopened.current_milestone, "lead_selected", "the falsified method must release replacement selection");
});

test("the progress file keeps the first moment a milestone was observed", () => {
  const cwd = buildCycle("lead_selected");
  const first = recordProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + MINUTE });
  assert.equal(first.progress.current_milestone, "lead_selected");
  assert.equal(fs.existsSync(progressPath({ cwd, cycleId: CYCLE })), true);

  // The harness republishes the lead file with a newer timestamp; nothing moved.
  writeState(cwd, "lab-director-hypothesis", {
    ...JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-lab-director-hypothesis.json`), "utf8")),
    updated_at: "2026-09-20T11:40:58Z",
    selected_at_epoch_ms: LEAD_MS + 300 * MINUTE,
  });
  const second = recordProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 330 * MINUTE });
  assert.equal(second.progress.reached_at, first.progress.reached_at);
  assert.equal(second.progress.advanced, false);
  assert.ok(second.progress.minutes_in_milestone >= 329);
});

// ---------------------------------------------------------------------------
// stall triggers

function stallCycle({ minutes, lanes, actionType = "lab_director_requery_followup" }) {
  const cwd = buildCycle("lead_selected");
  for (let index = 0; index < lanes; index += 1) {
    addFinishedLane(cwd, {
      laneId: `followup-lab-director-${String(index + 10)}`,
      actionType,
      finishedMs: LEAD_MS + (index + 1) * MINUTE,
    });
  }
  const now = LEAD_MS + minutes * MINUTE;
  return { cwd, now, progress: deriveProgress({ cwd, cycleId: CYCLE, now }) };
}

test("no_milestone_progress fires at the threshold, and not a minute before", () => {
  const config = supervisorConfig({});
  assert.equal(config.stallMinutes, DEFAULT_STALL_MINUTES);

  // One lane of each kind, so only the stall clock is under test here.
  const spread = { ...config, laneChurn: 99 };
  const early = stallCycle({ minutes: DEFAULT_STALL_MINUTES - 1, lanes: 5 });
  assert.deepEqual(stallFindings({ progress: early.progress, config: spread, now: early.now }).map((f) => f.kind), []);

  const late = stallCycle({ minutes: DEFAULT_STALL_MINUTES, lanes: 5 });
  const findings = stallFindings({ progress: late.progress, config: spread, now: late.now });
  const stall = findings.find((item) => item.kind === "no_milestone_progress");
  assert.ok(stall, "the stall must be seen at exactly the threshold");
  assert.equal(stall.signature, "no_milestone_progress:lead_selected");
  assert.match(stall.detail, new RegExp(`at milestone lead_selected for ${DEFAULT_STALL_MINUTES} minutes`));
  assert.match(stall.detail, /5 lane\(s\) finished/);
});

test("a milestone that is simply slow, with nothing running, is not a stall", () => {
  // Churn is half the definition: work IS happening and the cycle is not
  // moving. A quiet cycle is a different problem and gets a different trigger.
  const quiet = stallCycle({ minutes: 600, lanes: 0 });
  const kinds = stallFindings({ progress: quiet.progress, config: supervisorConfig({}), now: quiet.now }).map((f) => f.kind);
  assert.equal(kinds.includes("no_milestone_progress"), false);
});

test("a lane that can move the next milestone is work, not a stall", () => {
  // The thresholds are short (30 minutes, 3 lanes), so the guard against a
  // false alarm is this: a landscape scout or a deep read may run for an hour.
  const cycle = stallCycle({ minutes: 600, lanes: 9 });
  const config = supervisorConfig({});
  assert.ok(stallFindings({ progress: cycle.progress, config, now: cycle.now }).length > 0);

  const working = {
    ...cycle.progress,
    running_lanes: [{ lane_id: "followup-engineer-09", action_type: "simulation_data_generation_followup", started_at: null }],
  };
  assert.deepEqual(stallFindings({ progress: working, config, now: cycle.now }), []);

  // A director re-deciding is exactly the churn; it never counts as working.
  const deciding = {
    ...cycle.progress,
    running_lanes: [{ lane_id: "followup-lab-director-70", action_type: "lab_director_requery_followup", started_at: null }],
  };
  assert.ok(stallFindings({ progress: deciding, config, now: cycle.now }).length > 0);
});

test("RESEARCHLAB_SUPERVISOR_STALL_MINUTES moves the threshold", () => {
  const config = supervisorConfig({ RESEARCHLAB_SUPERVISOR_STALL_MINUTES: "30" });
  assert.equal(config.stallMinutes, 30);
  const cycle = stallCycle({ minutes: 31, lanes: 3 });
  const kinds = stallFindings({ progress: cycle.progress, config, now: cycle.now }).map((f) => f.kind);
  assert.equal(kinds.includes("no_milestone_progress"), true);
});

test("lane_churn counts one action_type against its own threshold", () => {
  const config = supervisorConfig({});
  assert.equal(config.laneChurn, DEFAULT_LANE_CHURN);

  const below = stallCycle({ minutes: 20, lanes: DEFAULT_LANE_CHURN - 1, actionType: "labdirector_comparator_validation_followup" });
  assert.deepEqual(stallFindings({ progress: below.progress, config, now: below.now }).map((f) => f.kind), []);

  const at = stallCycle({ minutes: 20, lanes: DEFAULT_LANE_CHURN, actionType: "labdirector_comparator_validation_followup" });
  const churn = stallFindings({ progress: at.progress, config, now: at.now }).find((f) => f.kind === "lane_churn");
  assert.ok(churn);
  assert.equal(churn.signature, "lane_churn:lead_selected:labdirector_comparator_validation_followup");
  assert.equal(churn.action_type, "labdirector_comparator_validation_followup");
  // Churn does not need the stall clock: six of the same action in twenty
  // minutes is already the cycle spinning.
  assert.ok(at.now - LEAD_MS < DEFAULT_STALL_MINUTES * MINUTE);
});

test("RESEARCHLAB_SUPERVISOR_LANE_CHURN moves the churn threshold", () => {
  const config = supervisorConfig({ RESEARCHLAB_SUPERVISOR_LANE_CHURN: "3" });
  assert.equal(config.laneChurn, 3);
  const cycle = stallCycle({ minutes: 10, lanes: 3, actionType: "novelty_followup" });
  const churn = stallFindings({ progress: cycle.progress, config, now: cycle.now }).find((f) => f.kind === "lane_churn");
  assert.ok(churn);
});

test("no_evidence fires once a lead exists and nothing has been measured since", () => {
  const config = supervisorConfig({});
  assert.equal(config.noEvidenceMinutes, DEFAULT_NO_EVIDENCE_MINUTES);

  const early = stallCycle({ minutes: DEFAULT_NO_EVIDENCE_MINUTES - 1, lanes: 2 });
  assert.equal(stallFindings({ progress: early.progress, config, now: early.now }).some((f) => f.kind === "no_evidence"), false);

  const late = stallCycle({ minutes: DEFAULT_NO_EVIDENCE_MINUTES, lanes: 2 });
  const finding = stallFindings({ progress: late.progress, config, now: late.now }).find((f) => f.kind === "no_evidence");
  assert.ok(finding);
  assert.equal(finding.signature, "no_evidence:lead_selected");
  assert.match(finding.detail, new RegExp(`no new measurement or evidence artifact for ${DEFAULT_NO_EVIDENCE_MINUTES} minutes`));
});

test("the maintainer hands an approved document cycle back to the controller to stop", (t) => {
  // MEASURED ON cycle-a-20260919, 2026-12-02: document_complete
  // had no successor and APPROVAL_GATE_PASSED was already on disk, but the
  // 1520-minute evidence clock started maintenance before the terminal handoff.
  const cwd = buildCycle("conclusion");
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const now = Date.parse("2026-12-02T00:49:20.256Z");
  const evidenceChangedAt = "2026-11-30T23:29:46.675Z";
  const documentAt = "2026-12-02T00:45:00Z";
  const reviewedAt = "2026-12-02T00:48:28.464Z";
  writeState(cwd, "lab-director-hypothesis", {
    status: "selected", statement: "current lead", validation_data_status: "materialized",
    selected_at_epoch_ms: Date.parse("2026-11-30T16:00:44.988Z"),
  });
  appendJsonl(cwd, "gate-review-history", [{ ts: "2026-12-01T07:47:00Z", gate_passed: true }]);
  writeState(cwd, "gate-review", { gate_passed: true });
  writeState(cwd, "conclusion-review", { ts: "2026-12-01T07:48:41.421Z", conclusion_gate_passed: true });
  const evidenceTime = new Date(evidenceChangedAt);
  for (const file of [`state/${CYCLE}-validation-results.json`, `state/${CYCLE}-evidence-packets.json`,
    `datasets/${CYCLE}/simulations/episodes.csv`]) {
    fs.utimesSync(path.join(cwd, ".research-lab", file), evidenceTime, evidenceTime);
  }
  writeState(cwd, "claim-traces", { updated_at: evidenceChangedAt, claim_traces: [{ id: "last-trace" }] });
  const documents = {
    report_path: path.join(cwd, ".research-lab", "reports", `${CYCLE}-research-report-v0215.json`),
    paper_path: path.join(cwd, ".research-lab", "papers", `${CYCLE}-paper-v0215.json`),
  };
  for (const kind of ["report", "paper"]) {
    writeJson(documents[`${kind}_path`], { generated_at: documentAt, content_hash: "v0215" });
    writeState(cwd, `${kind}-review`, {
      ts: reviewedAt, [`${kind}_gate_passed`]: true, [`${kind}_path`]: documents[`${kind}_path`],
    });
  }
  const approval = {
    cycle_id: CYCLE, generated_at: "2026-12-02T00:44:46Z", source: "lab-director",
    code: "APPROVAL_GATE_PASSED", category: "gate_passed", should_stop: true,
  };
  writeState(cwd, "termination-code", approval);
  const reviewed = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(reviewed.current_milestone, "document_review");
  assert.ok(__private.detectTriggers({ cwd, cycleId: CYCLE, progress: reviewed, now })
    .some(({ signature, quiet_minutes }) => signature === "no_evidence:document_review" && quiet_minutes === 1520));

  writeState(cwd, "claim-traces", { updated_at: "2026-12-02T00:46:20.103Z", claim_traces: [{ id: "last-trace" }] });
  writeState(cwd, "final-claim-package", {
    ...documents, generated_at: "2026-12-02T00:48:28.603Z", research_outcome: "approved",
  });
  const complete = recordProgress({ cwd, cycleId: CYCLE, now }).progress;
  assert.equal(complete.advanced, true);
  assert.equal(complete.current_milestone, "document_complete");
  assert.equal(complete.next_milestone, null);
  assert.equal(complete.evidence_changed_at, reviewed.evidence_changed_at);

  // Spend the only maintenance slot so any further diagnosis would overwrite
  // the approval with a cap pause. The controller needs the approval to stop.
  writeJson(__private.statePath({ cwd, cycleId: CYCLE }), { runs: [{ started_at: documentAt }] });
  const maintenance = maybeRunMaintainer({
    cwd, cycleId: CYCLE, deps: { now: () => now },
    env: { RESEARCHLAB_MAINTAINER: "1", RESEARCHLAB_MAINTAINER_MAX_RUNS_PER_WEEK: "1" },
  });
  assert.equal(maintenance, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-termination-code.json`))), approval);
  assert.equal(fs.existsSync(path.join(stateDir(cwd), `${CYCLE}-labdirector-pause.json`)), false);
});

test("no_evidence needs a lead: a cycle still choosing a problem is not measuring yet", () => {
  const cwd = buildCycle("owner_checkpoint");
  const now = Date.parse("2026-09-20T06:02:55Z") + 1000 * MINUTE;
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now });
  assert.equal(progress.lead.selected, false);
  assert.equal(stallFindings({ progress, config: supervisorConfig({}), now }).some((f) => f.kind === "no_evidence"), false);
});

test("evidence republished without new content does not reset the no-evidence clock", () => {
  // validation-results, evidence-packets and claim-traces carry no timestamp of
  // their own and the harness rewrites them every scheduling pass, so an mtime
  // would say "measured just now" forever. The fingerprint is the content.
  const cwd = buildCycle("lead_selected");
  writeState(cwd, "validation-results", { validation_results: [{ validation_id: "v1" }] });
  const first = recordProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + MINUTE });
  const changedAt = first.progress.evidence_changed_at;

  writeState(cwd, "validation-results", { validation_results: [{ validation_id: "v1" }] });
  const republished = recordProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 300 * MINUTE });
  assert.equal(republished.progress.evidence_changed_at, changedAt, "a rewrite with the same content is not new evidence");

  writeState(cwd, "validation-results", { validation_results: [{ validation_id: "v1" }, { validation_id: "v2" }] });
  const measured = recordProgress({ cwd, cycleId: CYCLE, now: LEAD_MS + 320 * MINUTE });
  assert.notEqual(measured.progress.evidence_changed_at, changedAt, "a new result IS new evidence");
});

test("the owner checkpoint is a wait on a person, never a stall", () => {
  // docs/incident-catalog.md's rule in this file's terms: a correct pause stays
  // a pause. The owner picking a candidate is the pipeline working.
  const cwd = buildCycle("owner_checkpoint");
  for (let index = 0; index < 20; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-scout-${index + 10}`, actionType: "adaptive_search_followup", finishedMs: Date.parse("2026-09-19T23:00:00Z") + index * MINUTE });
  }
  const now = Date.parse("2026-09-20T12:00:00Z");
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now });
  assert.equal(progress.next_milestone, "owner_selection");
  assert.deepEqual(stallFindings({ progress, config: supervisorConfig({}), now }), []);
});

test("the stall prompt tells the agent a stall is a contract defect, not a check to delete", () => {
  const cwd = buildCycle("lead_selected");
  addFinishedLane(cwd, { laneId: "followup-lab-director-39", actionType: "lab_director_requery_followup", finishedMs: LEAD_MS + MINUTE });
  const now = LEAD_MS + 200 * MINUTE;
  const progress = deriveProgress({ cwd, cycleId: CYCLE, now });
  const primary = { kind: "no_milestone_progress", signature: "no_milestone_progress:lead_selected", detail: "stuck", lane_ids: [] };
  const evidence = __private.buildEvidence({
    cwd, cycleId: CYCLE, triggers: [primary], primary, state: { runs: [] }, repo: null, deps: {}, progress, budget: null,
  });
  const prompt = __private.buildPrompt({ cycleId: CYCLE, runId: "r1", evidencePath: "e.json", evidence, primary, cwd });
  assert.match(prompt, /This is a STALL, not a failure/);
  assert.match(prompt, /CONTRACT OR PLUMBING DEFECT/);
  assert.match(prompt, /THE FIX MUST MAKE THE CYCLE ABLE TO MOVE/);
  assert.match(prompt, /removing the stall check is/);
  assert.match(prompt, /Current milestone: lead_selected/);
  assert.match(prompt, /lab_director_requery_followup: 1 finished/);

  // And the ordinary triggers are untouched by it.
  const pausePrimary = { kind: "pause", signature: "pause:x", detail: "blocked", lane_ids: [] };
  const pausePrompt = __private.buildPrompt({ cycleId: CYCLE, runId: "r1", evidencePath: "e.json", evidence, primary: pausePrimary, cwd });
  assert.equal(/This is a STALL/.test(pausePrompt), false);
});

// ---------------------------------------------------------------------------
// the existing triggers are unchanged

test("detectTriggers still finds nothing in a cycle that is merely young", () => {
  const cwd = buildCycle("lead_selected");
  addFinishedLane(cwd, { laneId: "followup-lab-director-39", actionType: "lab_director_requery_followup", finishedMs: LEAD_MS + MINUTE });
  const triggers = __private.detectTriggers({
    cwd, cycleId: CYCLE, state: { lane_watermark: new Date(LEAD_MS).toISOString(), attempted_signatures: [] }, now: LEAD_MS + 10 * MINUTE,
  });
  assert.deepEqual(triggers, []);
});

test("a plumbing pause still outranks a stall in the same pass", () => {
  const cwd = stallCycle({ minutes: 300, lanes: 8 }).cwd;
  writeJson(path.join(stateDir(cwd), `${CYCLE}-labdirector-pause.json`), {
    cycle_id: CYCLE,
    block_type: "windows_sandbox_setup",
    phase: "running",
    reason: "Windows sandbox setup helper was canceled or incomplete",
    evidence: "tool execution setup installation incomplete",
    source: "native-codex-watchdog",
  });
  const triggers = __private.detectTriggers({
    cwd, cycleId: CYCLE, state: { lane_watermark: new Date(LEAD_MS).toISOString(), attempted_signatures: [] }, now: LEAD_MS + 300 * MINUTE,
  });
  assert.equal(triggers[0].kind, "pause");
  assert.equal(triggers.some((item) => item.kind === "no_milestone_progress"), true);
});

test("a repeated failure still outranks a stall, and its signature is unchanged", () => {
  const cwd = buildCycle("lead_selected");
  for (let index = 0; index < 4; index += 1) {
    const laneDir = addFinishedLane(cwd, {
      laneId: `followup-runner-${70 + index}`,
      actionType: "validation_followup",
      status: "failed",
      finishedMs: LEAD_MS + (index + 1) * MINUTE,
    });
    writeJson(path.join(laneDir, "lane-contract.json"), { role: "runner" });
    writeJson(path.join(laneDir, "result.json"), { status: "failed", error: "ValueError: handoff check requires a non-empty column_mapping" });
  }
  const triggers = __private.detectTriggers({
    cwd, cycleId: CYCLE, state: { lane_watermark: new Date(LEAD_MS).toISOString(), attempted_signatures: [] }, now: LEAD_MS + 300 * MINUTE,
  });
  assert.equal(triggers[0].kind, "repeated_failure");
  assert.match(triggers[0].signature, /^repeated_failure:runner\|/);
});

// ---------------------------------------------------------------------------
// budget

function turnLine(usage) {
  return `${JSON.stringify({ type: "turn.completed", usage })}\n`;
}

function laneWithLog(cwd, laneId, { role, actionType, lines, startMs, endMs }) {
  const laneDir = path.join(cwd, ".research-lab", "lanes", CYCLE, laneId);
  fs.mkdirSync(laneDir, { recursive: true });
  writeJson(path.join(laneDir, "run-state.json"), { lane_id: laneId, role });
  writeJson(path.join(laneDir, "role-plan.json"), { lane_id: laneId, role, action_type: actionType });
  fs.writeFileSync(path.join(laneDir, "events.jsonl"), [
    JSON.stringify({ event_type: "lane_spawned", ts: new Date(startMs).toISOString(), payload: { lane_id: laneId } }),
    JSON.stringify({ event_type: "lane_completed", ts: new Date(endMs).toISOString(), payload: { lane_id: laneId } }),
  ].join("\n") + "\n", "utf8");
  writeJson(path.join(laneDir, "final-status.json"), { lane_id: laneId, status: "completed", completed_at: new Date(endMs).toISOString() });
  fs.writeFileSync(path.join(laneDir, "stdout.log"), lines, "utf8");
  return laneDir;
}

test("budget aggregation reads the runtime's own usage, cached tokens included", () => {
  const cwd = tmpdir("rl-budget-");
  // The real envelope, from cycle-a-20260919/analyst-01.
  laneWithLog(cwd, "analyst-01", {
    role: "analyst",
    actionType: "methods_followup",
    startMs: LEAD_MS,
    endMs: LEAD_MS + 155 * 1000,
    lines: [
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "noise" } }),
      turnLine({ input_tokens: 601636, cached_input_tokens: 571904, cache_write_input_tokens: 0, output_tokens: 8668, reasoning_output_tokens: 1687 }).trim(),
    ].join("\n") + "\n",
  });
  laneWithLog(cwd, "followup-lab-director-39", {
    role: "lab-director",
    actionType: "lab_director_requery_followup",
    startMs: LEAD_MS,
    endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 100000, cached_input_tokens: 40000, output_tokens: 5000, reasoning_output_tokens: 1000 }),
  });

  const { report } = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 600 * 1000 });
  assert.equal(report.totals.turns, 2);
  assert.equal(report.totals.input_tokens, 701636);
  assert.equal(report.totals.cached_input_tokens, 611904);
  assert.equal(report.totals.billed_input_tokens, 89732);
  assert.equal(report.totals.output_tokens, 13668);
  assert.equal(report.totals.counted_tokens, 89732 + 13668);
  assert.equal(report.by_role.analyst.counted_tokens, 601636 - 571904 + 8668);
  assert.equal(report.by_action_type.lab_director_requery_followup.counted_tokens, 60000 + 5000);
  assert.equal(report.by_lane["analyst-01"].wall_clock_seconds, 155);
  assert.equal(report.wall_clock.lane_seconds_total, 215);
  assert.equal(fs.existsSync(budgetPath({ cwd, cycleId: CYCLE })), true);
});

test("a log still being written is counted once: the partial last line waits", () => {
  const cwd = tmpdir("rl-budget-partial-");
  const laneDir = laneWithLog(cwd, "analyst-01", {
    role: "analyst", actionType: "methods_followup", startMs: LEAD_MS, endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 1000, cached_input_tokens: 200, output_tokens: 100 }),
  });
  const stdout = path.join(laneDir, "stdout.log");
  // The runtime is mid-write: a complete turn, then half of the next one.
  const truncated = turnLine({ input_tokens: 4000, cached_input_tokens: 1000, output_tokens: 400 }).trim().slice(0, 40);
  fs.appendFileSync(stdout, truncated, "utf8");

  const first = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 90 * 1000 });
  assert.equal(first.report.totals.turns, 1, "the half-written turn is not counted yet");
  assert.equal(first.report.totals.counted_tokens, 800 + 100);

  // The runtime finishes the line and adds one more.
  fs.appendFileSync(stdout, turnLine({ input_tokens: 4000, cached_input_tokens: 1000, output_tokens: 400 }).slice(40), "utf8");
  fs.appendFileSync(stdout, turnLine({ input_tokens: 500, cached_input_tokens: 0, output_tokens: 50 }), "utf8");

  const second = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 120 * 1000 });
  assert.equal(second.report.totals.turns, 3, "each turn counted exactly once across the two passes");
  assert.equal(second.report.totals.counted_tokens, (800 + 100) + (3000 + 400) + (500 + 50));
});

test("the second pass reads only what was appended", () => {
  const cwd = tmpdir("rl-budget-incremental-");
  const laneDir = laneWithLog(cwd, "analyst-01", {
    role: "analyst", actionType: "methods_followup", startMs: LEAD_MS, endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 1000, cached_input_tokens: 200, output_tokens: 100 }),
  });
  const first = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 90 * 1000 });
  const cursor = first.report.cursors["analyst-01"];
  assert.equal(cursor.offset, fs.statSync(path.join(laneDir, "stdout.log")).size);

  const { turns } = readTurnsIncremental(path.join(laneDir, "stdout.log"), cursor);
  assert.deepEqual(turns, [], "nothing new to read");

  fs.appendFileSync(path.join(laneDir, "stdout.log"), turnLine({ input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 }), "utf8");
  const again = readTurnsIncremental(path.join(laneDir, "stdout.log"), cursor);
  assert.equal(again.turns.length, 1);
  assert.equal(again.turns[0].input_tokens, 10);
});

test("a rewritten log is re-read from the start rather than silently skipped", () => {
  const cwd = tmpdir("rl-budget-rewrite-");
  const laneDir = laneWithLog(cwd, "analyst-01", {
    role: "analyst", actionType: "methods_followup", startMs: LEAD_MS, endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 9000, cached_input_tokens: 0, output_tokens: 900 }),
  });
  const stdout = path.join(laneDir, "stdout.log");
  const first = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 90 * 1000 });
  assert.equal(first.report.totals.counted_tokens, 9900);

  // A relaunched lane truncates its own log.
  fs.writeFileSync(stdout, turnLine({ input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }), "utf8");
  const { turns, cursor } = readTurnsIncremental(stdout, first.report.cursors["analyst-01"]);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].input_tokens, 10);
  assert.equal(cursor.offset, fs.statSync(stdout).size);
});

test("the maintainer's own Codex runs are counted too", () => {
  const cwd = tmpdir("rl-budget-maintainer-");
  fs.mkdirSync(stateDir(cwd), { recursive: true });
  const runDir = path.join(cwd, ".research-lab", "maintenance", CYCLE, "run-0001");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "codex.stdout.jsonl"), turnLine({ input_tokens: 50000, cached_input_tokens: 10000, output_tokens: 2000 }), "utf8");
  const { report } = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: Date.now() });
  assert.equal(report.maintainer_codex_runs, 1);
  assert.equal(report.by_role.maintainer.counted_tokens, 40000 + 2000);
  assert.equal(report.totals.counted_tokens, 42000);
});

test("no limits configured means no ceiling at all", () => {
  assert.deepEqual(budgetLimits({}), { token_budget: null, hours_budget: null });
  assert.deepEqual(budgetLimits({ RESEARCHLAB_CYCLE_TOKEN_BUDGET: "", RESEARCHLAB_CYCLE_HOURS_BUDGET: "0" }), {
    token_budget: null, hours_budget: null,
  });
  const cwd = tmpdir("rl-budget-nolimit-");
  laneWithLog(cwd, "analyst-01", {
    role: "analyst", actionType: "methods_followup", startMs: LEAD_MS, endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 10 ** 9, cached_input_tokens: 0, output_tokens: 10 ** 8 }),
  });
  const { report } = updateBudget({ cwd, cycleId: CYCLE, env: {}, now: LEAD_MS + 90 * 1000 });
  assert.equal(report.status.exhausted, false);
  assert.equal(report.status.token_fraction, null);
});

// ---------------------------------------------------------------------------
// 80% and 100%

function budgetCycle({ counted, env }) {
  const cwd = buildCycle("lead_selected");
  laneWithLog(cwd, "analyst-01", {
    role: "analyst",
    actionType: "methods_followup",
    startMs: LEAD_MS,
    endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: counted, cached_input_tokens: 0, output_tokens: 0 }),
  });
  return { cwd, report: updateBudget({ cwd, cycleId: CYCLE, env, now: LEAD_MS + 90 * 1000 }).report };
}

test("at 80% the budget warns and the cycle keeps running", () => {
  const env = { RESEARCHLAB_CYCLE_TOKEN_BUDGET: "1000" };
  const { cwd, report } = budgetCycle({ counted: 800, env });
  assert.equal(report.status.token_fraction, 0.8);
  assert.equal(report.status.warned, true);
  assert.equal(report.status.exhausted, false);

  const state = { runs: [], attempted_signatures: [] };
  const outcome = __private.enforceBudget({
    ctx: { cwd, cycleId: CYCLE, deps: {} }, cwd, cycleId: CYCLE, env, state, budget: report, progress: null, deps: {},
  });
  assert.equal(outcome, null, "a warning never stops the cycle");
  assert.ok(state.budget_warned_at);
  const events = fs.readFileSync(path.join(cwd, ".research-lab", "events", `${CYCLE}-maintainer.jsonl`), "utf8");
  assert.match(events, /maintainer_budget_warning/);
  assert.equal(fs.existsSync(path.join(stateDir(cwd), `${CYCLE}-termination-code.json`)), false);
});

test("at 100% the cycle stops and no Codex run is started", () => {
  const env = { RESEARCHLAB_MAINTAINER: "1", RESEARCHLAB_CYCLE_TOKEN_BUDGET: "1000" };
  const { cwd } = budgetCycle({ counted: 1000, env });
  // A stall is standing at the same time; the budget still wins.
  for (let index = 0; index < 8; index += 1) {
    addFinishedLane(cwd, { laneId: `followup-lab-director-${index + 20}`, actionType: "lab_director_requery_followup", finishedMs: LEAD_MS + index * MINUTE });
  }

  let codexRuns = 0;
  const outcome = maybeRunMaintainer({
    cwd,
    cycleId: CYCLE,
    env,
    deps: { now: () => LEAD_MS + 400 * MINUTE, runCodex: () => { codexRuns += 1; throw new Error("the maintainer must not run here"); } },
  });

  assert.equal(codexRuns, 0, "spending the exhausted budget to investigate it is the one thing that cannot be right");
  assert.equal(outcome.outcome, "budget_exhausted");
  assert.match(outcome.reason, /cycle token budget exhausted: 1000 of 1000/);
  assert.ok(outcome.reason.includes(`${CYCLE}-budget.json`), "the owner is told where the budget report is");
  assert.equal(outcome.resumed, false);

  const termination = JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-termination-code.json`), "utf8"));
  assert.equal(termination.code, __private.BUDGET_TERMINATION_CODE);
  assert.equal(termination.should_stop, true);
  assert.equal(termination.category, "budget_exhausted");
  assert.match(termination.metadata.budget_report_path, /-budget\.json$/);

  const pause = JSON.parse(fs.readFileSync(path.join(stateDir(cwd), `${CYCLE}-labdirector-pause.json`), "utf8"));
  assert.equal(pause.block_type, "budget_exhausted");
  assert.equal(pause.manual_resume_required, true);

  // And the decision stays with the owner: a later pass must not read its own
  // pause as plumbing and start diagnosing it.
  const triggers = __private.detectTriggers({
    cwd, cycleId: CYCLE, state: { lane_watermark: new Date(LEAD_MS).toISOString(), attempted_signatures: [] }, now: LEAD_MS + 400 * MINUTE,
  });
  assert.equal(triggers.some((item) => item.kind === "pause"), false);
  assert.equal(triggers.some((item) => item.kind === "termination"), false);

  // A second pass does not rewrite the marker or start a run either.
  const again = maybeRunMaintainer({
    cwd, cycleId: CYCLE, env,
    deps: { now: () => LEAD_MS + 410 * MINUTE, runCodex: () => { codexRuns += 1; throw new Error("no"); } },
  });
  assert.equal(codexRuns, 0);
  assert.equal(again.outcome, "budget_exhausted");
});

test("an hours budget stops the cycle the same way a token budget does", () => {
  const env = { RESEARCHLAB_MAINTAINER: "1", RESEARCHLAB_CYCLE_HOURS_BUDGET: "2" };
  const cwd = buildCycle("lead_selected");
  laneWithLog(cwd, "analyst-01", {
    role: "analyst", actionType: "methods_followup", startMs: LEAD_MS, endMs: LEAD_MS + 60 * 1000,
    lines: turnLine({ input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }),
  });
  const { report } = updateBudget({ cwd, cycleId: CYCLE, env, now: LEAD_MS + 3 * 3600 * 1000 });
  assert.equal(report.wall_clock.elapsed_hours, 3);
  assert.equal(report.status.exhausted, true);
  assert.equal(report.status.exhausted_by, "hours");

  let codexRuns = 0;
  const outcome = maybeRunMaintainer({
    cwd, cycleId: CYCLE, env,
    deps: { now: () => LEAD_MS + 3 * 3600 * 1000, runCodex: () => { codexRuns += 1; throw new Error("no"); } },
  });
  assert.equal(codexRuns, 0);
  assert.equal(outcome.outcome, "budget_exhausted");
  assert.match(outcome.reason, /wall-clock budget exhausted: 3 of 2 hours/);
});

test("with no budget configured the supervisor behaves exactly as before", () => {
  const env = { RESEARCHLAB_MAINTAINER: "1" };
  const { cwd } = budgetCycle({ counted: 10 ** 9, env });
  const state = { runs: [], attempted_signatures: [] };
  const { report } = updateBudget({ cwd, cycleId: CYCLE, env, now: LEAD_MS + 10 ** 7 });
  assert.equal(__private.enforceBudget({
    ctx: { cwd, cycleId: CYCLE, deps: {} }, cwd, cycleId: CYCLE, env, state, budget: report, progress: null, deps: {},
  }), null);
  assert.equal(fs.existsSync(path.join(stateDir(cwd), `${CYCLE}-termination-code.json`)), false);
});
