"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { buildEvidenceCatalog, csvCells } = require("../src/reporting/evidence_catalog");

const CYCLE = "c";

function writeRun(root, lane, { status = "passed", contract = null, tables = {}, findings = [] } = {}) {
  const laneDir = path.join(root, "lanes", CYCLE, lane);
  const artifactDir = path.join(root, "artifacts", "stats", CYCLE, lane);
  fs.mkdirSync(laneDir, { recursive: true });
  fs.mkdirSync(artifactDir, { recursive: true });
  const tableEntries = Object.entries(tables).map(([name, body]) => {
    const tablePath = path.join(artifactDir, name);
    fs.writeFileSync(tablePath, body);
    return { kind: "table", name, path: tablePath };
  });
  fs.writeFileSync(path.join(artifactDir, "summary.md"), `# Summary\n\n- Analyst summary: ${lane} measured something.\n`);
  fs.writeFileSync(path.join(laneDir, "result.json"), JSON.stringify({
    status: "completed",
    analysis_contract: contract,
    analysis_contract_validation: contract ? { contract_id: contract.contract_id, evidence_role: "primary", status: "verified" } : null,
    validation_summary: { overall_status: status, checks_passed: 5, checks_total: 5 },
    blueprint_executions: [{ metrics: { acquired_seeds: 48 }, tables: tableEntries, figures: [{ path: path.join(artifactDir, "f.png") }] }],
    hypothesis_results: findings,
  }));
  fs.writeFileSync(path.join(laneDir, "final-status.json"), JSON.stringify({ status: "completed", completed_at: `2026-11-30T0${lane.slice(-1)}:00:00Z` }));
}

// MEASURED 2026-12-02: 291 verified runs; the writers were handed five.
test("every verified run of the cycle is catalogued, with the contrasts its headline table reports", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-catalog-"));
  writeRun(root, "followup-runner-1", {
    contract: { contract_id: "analysis:yaw", primary_family: "paired_observation_cut_intervention", statement: "Moving the yaw cut widens the gap.", dataset: { name: "yaw_panel" } },
    tables: {
      // The per-look table sorts first by name; the headline table must win.
      "confidence_sequence_looks.csv": "contrast_id,estimate,simultaneous_lower,simultaneous_upper\npositive_yaw_cut_gap_change,0.29,-1.5,2\n",
      "primary_contrasts.csv": "contrast_id,status,estimate,simultaneous_lower,simultaneous_upper,eligible_seeds\npositive_yaw_cut_gap_change,estimable,0.3143,0.0607,0.5677,46\n",
    },
    findings: [{ status: "robust", statement: "The positive-yaw gap change is +31.4 points." }],
  });
  writeRun(root, "followup-runner-2", {
    contract: { contract_id: "analysis:support", primary_family: "cross_architecture_support_distance_curves", statement: "Success decays with support distance for every architecture." },
    tables: { "primary_contrasts.csv": "contrast_id,estimate,ci_lower,ci_upper,n\n\"diffusion, slope\",-0.12,-0.2,-0.05,30\n" },
  });
  writeRun(root, "followup-runner-3", { status: "failed" });
  fs.mkdirSync(path.join(root, "lanes", CYCLE, "followup-author-4"), { recursive: true });

  const built = buildEvidenceCatalog({ root, cycleId: CYCLE });
  assert.equal(built.run_count, 2, "the failed run and the non-runner lane are left out");
  const catalog = JSON.parse(fs.readFileSync(built.json, "utf8"));
  const yaw = catalog.entries.find((entry) => entry.lane_id === "followup-runner-1");
  assert.equal(yaw.contrasts.length, 1);
  assert.deepEqual(yaw.contrasts[0], {
    contrast: "positive_yaw_cut_gap_change", estimate: 0.3143, interval: [0.0607, 0.5677], n: 46, status: "estimable", table: "primary_contrasts.csv", strength: "strong",
  });
  assert.equal(yaw.findings[0].status, "robust");
  assert.equal(yaw.claim, "Moving the yaw cut widens the gap.");
  const support = catalog.entries.find((entry) => entry.lane_id === "followup-runner-2");
  assert.equal(support.contrasts[0].contrast, "diffusion, slope");
  assert.deepEqual(catalog.families.map((family) => family.family).sort(), [
    "cross_architecture_support_distance_curves", "paired_observation_cut_intervention",
  ]);
  const markdown = fs.readFileSync(built.md, "utf8");
  assert.match(markdown, /## paired_observation_cut_intervention \(1 runs, 1 with a strong result\)/);
  assert.match(markdown, /\[strong\] positive_yaw_cut_gap_change: 0\.3143 \[0\.0607, 0\.5677\], n=46/);
  // The R6 shortlist comes first, one line per strong contrast.
  assert.match(markdown, /## Strong results\n\n- followup-runner-1 \| paired_observation_cut_intervention \| positive_yaw_cut_gap_change/);
});

test("a refresh reuses entries whose result file is unchanged and reads new runs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-catalog-"));
  writeRun(root, "followup-runner-1", { contract: { contract_id: "a", primary_family: "f" } });
  const first = buildEvidenceCatalog({ root, cycleId: CYCLE });
  const json = JSON.parse(fs.readFileSync(first.json, "utf8"));
  json.entries[0].claim = "kept from the cache";
  fs.writeFileSync(first.json, JSON.stringify(json));
  writeRun(root, "followup-runner-2", { contract: { contract_id: "b", primary_family: "f" } });
  const second = buildEvidenceCatalog({ root, cycleId: CYCLE });
  const entries = JSON.parse(fs.readFileSync(second.json, "utf8")).entries;
  assert.equal(second.run_count, 2);
  assert.equal(entries.find((entry) => entry.lane_id === "followup-runner-1").claim, "kept from the cache");
});

test("csv cells keep quoted commas", () => {
  assert.deepEqual(csvCells('a,"b, c",d'), ["a", "b, c", "d"]);
});

// The writing guide's R6: only strong results that agree with the claim.
test("a contrast is strong when estimable with an interval that excludes zero", () => {
  const { contrastStrength } = require("../src/reporting/evidence_catalog");
  assert.equal(contrastStrength({ estimate: 0.31, interval: [0.06, 0.57], status: "estimable" }), "strong");
  assert.equal(contrastStrength({ estimate: -0.12, interval: [-0.2, -0.05] }), "strong");
  assert.equal(contrastStrength({ estimate: 0.04, interval: [-0.22, 0.29] }), "weak");
  assert.equal(contrastStrength({ estimate: 0.5, interval: null }), "unresolved");
  assert.equal(contrastStrength({ estimate: 0.5, interval: [0.1, 0.9], status: "non_estimable" }), "unresolved");
});
