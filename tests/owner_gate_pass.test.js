"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { activeOwnerGatePass } = require("../src/reporting/owner_gate_pass");
const { buildConclusionReview } = require("../src/reporting/conclusion_review");
const { runtimeRoot } = require("../src/runtime/native_client");

// OWNER DECISION 2026-12-01: the owner passed the yaw-cut lead into writing at
// an independent average of 77. The pass is the owner's record; the reviewers'
// scores stay as they are.
const STATEMENT = "On the fixed simulated lineage_0 panel, moving the scalar yaw observation cut changes the gap.";

function lab({ lead, pass, gate }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "owner-pass-"));
  const state = path.join(runtimeRoot(cwd), "state");
  fs.mkdirSync(state, { recursive: true });
  const write = (kind, value) => fs.writeFileSync(path.join(state, `cyc-${kind}.json`), JSON.stringify(value));
  if (lead) write("lab-director-hypothesis", lead);
  if (pass) write("owner-gate-pass", pass);
  if (gate) write("gate-review", gate);
  return cwd;
}

test("an active pass names the current lead, and only that lead", () => {
  const root = (cwd) => runtimeRoot(cwd);
  const pass = { active: true, statement: STATEMENT, issued_at: "2026-12-01T06:00:00Z", reason: "owner decision" };
  let cwd = lab({ lead: { status: "selected", selected_hypothesis: { statement: `  ${STATEMENT}` } }, pass });
  assert.equal(activeOwnerGatePass({ root: root(cwd), cycleId: "cyc" }).reason, "owner decision");
  cwd = lab({ lead: { status: "selected", statement: "a different lead" }, pass });
  assert.equal(activeOwnerGatePass({ root: root(cwd), cycleId: "cyc" }), null);
  cwd = lab({ lead: { status: "withdrawn", statement: STATEMENT }, pass });
  assert.equal(activeOwnerGatePass({ root: root(cwd), cycleId: "cyc" }), null);
  cwd = lab({ lead: { status: "selected", statement: STATEMENT }, pass: { ...pass, active: false } });
  assert.equal(activeOwnerGatePass({ root: root(cwd), cycleId: "cyc" }), null);
});

test("the conclusion says the pass is the owner's, with the reviewers' scores unchanged", () => {
  const gate = {
    gatekeeper_review_status: "parsed", gate_passed: true, independent_gate_passed: false, mode: "hold", score: 77,
    owner_gate_pass: { issued_by: "owner", statement: STATEMENT },
    rubric: [{ name: "novelty", score: 82 }, { name: "technical_quality", score: 77 }, { name: "reproducibility", score: 78 },
      { name: "clarity", score: 79 }, { name: "impact", score: 69 }],
  };
  const cwd = lab({ lead: { status: "selected", statement: STATEMENT }, gate });
  const review = buildConclusionReview({ cwd, cycleId: "cyc", researcherView: { summary: { conclusion_readiness_score: 76 } }, fs }).review;
  assert.equal(review.conclusion_gate_passed, true);
  assert.equal(review.conclusion_band, "owner-passed");
  assert.equal(review.conclusion_score, 77);
  assert.equal(review.independent_gate_verdict.owner_gate_pass.issued_by, "owner");
  assert.deepEqual(review.conclusion_rubric.map((item) => item.score), [82, 77, 78, 79, 69]);
});
