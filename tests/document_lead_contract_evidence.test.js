"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { collectLeadEvidence, buildPaperDocument, highImpactSections } = require("../src/reporting/document_artifacts");

// MEASURED ON cycle-a-20260919, 2026-12-01: the yaw-cut lead carries no
// hypothesis_id, so the paper template linked "0 validation result(s)" while
// Runners 871-873 had run under its analysis contract.
const CONTRACT = "analysis:23423ed6";

function runner(root, lane, binding) {
  const dir = path.join(root, "lanes", "cyc", lane);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ analysis_contract_validation: binding, validation_summary: { blueprints_passed: 1 } }));
}

test("the lead's evidence is every run under its analysis contract", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lead-contract-"));
  runner(root, "followup-runner-869", { contract_id: "analysis:other", evidence_role: "primary", status: "verified" });
  runner(root, "followup-runner-872", { contract_id: CONTRACT, evidence_role: "primary", status: "verified" });
  runner(root, "followup-runner-873", { contract_id: CONTRACT, evidence_role: "supporting", status: "supporting" });
  const evidence = collectLeadEvidence({ root, cycleId: "cyc", leadHypothesis: { statement: "yaw cut", hypothesis_id: null }, contractId: CONTRACT });
  assert.deepEqual(evidence.lead_evidence.lanes.map((lane) => lane.lane_id).sort(), ["followup-runner-872", "followup-runner-873"]);
  assert.equal(evidence.metrics.validation_result_count, 2);
  assert.match(evidence.artifacts.runner_result, /followup-runner-872/, "numbers come from the verified primary run");
  const sections = highImpactSections({ cycleId: "cyc", leadHypothesis: { statement: "yaw cut" }, evidence, gateReview: {} });
  const paper = buildPaperDocument({ cycleId: "cyc", revision: 1, sections, evidence, contentHash: "h" });
  assert.equal(paper.lead_evidence.analysis_contract_id, CONTRACT);
  assert.equal(paper.lead_evidence.lanes.length, 2);
});

test("without a contract id nothing is bound by contract", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lead-contract-"));
  runner(root, "followup-runner-872", { contract_id: CONTRACT, evidence_role: "primary", status: "verified" });
  const evidence = collectLeadEvidence({ root, cycleId: "cyc", leadHypothesis: { statement: "x" } });
  assert.deepEqual(evidence.lead_evidence.lanes, []);
});
