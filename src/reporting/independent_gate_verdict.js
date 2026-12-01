"use strict";

// The independent gate's verdict on the selected lead, as the conclusion and
// approval reviews read it.
//
// OWNER DECISION 2026-12-01, after cycle-a-20260919, 2026-11-30: the
// gate approved the yaw-cut lead at 85 with its confirming re-review done
// (novelty 82, technical_quality 88, reproducibility 88, clarity 87, impact 78),
// but writing never began. The pipeline also required the conclusion review to
// pass, and the conclusion score came from the researcher view's readiness
// heuristic (src/reporting/visualizer/analysis.js), which counts lanes, traced
// claims and falsification links across the whole cycle and reads no evidence.
// Its technical_quality 68, reproducibility 66, clarity 86 and impact 77 had
// not moved for days and were the same with no lead at all. The gatekeepers
// read the evidence; the heuristic only repeats a lower number. So the
// conclusion now reports the gatekeepers' scores and passes when the gate does.

const path = require("path");
const { selectedLeadIdentity, reviewMatchesSelectedLead } = require("../agents/shared/lead_evidence_match");

function independentGateVerdict({ root, cycleId, fs = require("fs") }) {
  try {
    const gatePath = path.join(root, "state", `${cycleId}-gate-review.json`);
    if (!fs.existsSync(gatePath)) return null;
    const raw = JSON.parse(fs.readFileSync(gatePath, "utf8"));
    const gate = raw?.review || raw;
    if (!gate || typeof gate !== "object") return null;
    if (!reviewMatchesSelectedLead(gate, selectedLeadIdentity(root, cycleId))) return null;
    // Only a review a gatekeeper actually wrote counts; before one runs the
    // gate's rubric is a placeholder.
    const status = String(gate.gatekeeper_review_status || "").toLowerCase();
    if (status !== "parsed" && status !== "partial") return null;
    const pending = new Set([
      ...(Array.isArray(gate.gatekeeper_pending_rubrics) ? gate.gatekeeper_pending_rubrics : []),
      ...(Array.isArray(gate.gatekeeper_unconfirmed_rubrics) ? gate.gatekeeper_unconfirmed_rubrics : []),
    ].map(String));
    const rubric = (Array.isArray(gate.rubric) ? gate.rubric : [])
      .filter((item) => item && item.focused_review_missing !== true && !pending.has(String(item.name || "")))
      .filter((item) => String(item.name || "").trim() && Number.isFinite(Number(item.score)))
      .map((item) => ({
        name: String(item.name).trim(),
        score: Number(item.score),
        reasons: Array.isArray(item.reasons) ? item.reasons : [],
        source: "independent_gate",
      }));
    const score = Number.isFinite(Number(gate.score)) && gate.score !== null ? Number(gate.score) : null;
    return {
      passed: gate.gate_passed === true,
      // Set when the pass is the owner's decision rather than the reviewers'
      // (owner_gate_pass.js); carried so the conclusion says so too.
      owner_gate_pass: gate.owner_gate_pass || null,
      score,
      rubric,
      pending_rubrics: [...pending],
      mode: gate.mode || null,
      ts: gate.ts || null,
      lead_key: gate.current_hypothesis_identity?.lead_key || null,
    };
  } catch {
    return null;
  }
}

module.exports = { independentGateVerdict };
