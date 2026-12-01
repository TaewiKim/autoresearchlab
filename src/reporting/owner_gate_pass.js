"use strict";

// An owner's decision to pass a lead through the gate, recorded as the
// owner's and nobody else's.
//
// OWNER DECISION 2026-12-01: the owner passed the yaw-cut lead of
// cycle-a-20260919 into writing. Its latest independent review
// averaged 77 (novelty 82, technical_quality 77, reproducibility 78, clarity
// 79, impact 69), below the gate's average of 80. The reviewers' scores are
// left as they are. The pass is a separate record, state/<cycle>-owner-gate-pass.json,
// and the gate review names it (owner_gate_pass) next to independent_gate_passed,
// so nobody reading the cycle can mistake it for the reviewers' verdict.
//
// The pass binds one lead, by its statement. It ends when the record is set
// inactive or deleted, or when the lead in the file is a different one.

const path = require("path");

function normalized(text) {
  return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function leadStatement(lead) {
  if (!lead || typeof lead !== "object") return "";
  const selected = lead.selected_hypothesis;
  if (selected && typeof selected === "object" && selected.statement) return String(selected.statement);
  return String(lead.statement || "");
}

function ownerGatePassPath(root, cycleId) {
  return path.join(root, "state", `${cycleId}-owner-gate-pass.json`);
}

function activeOwnerGatePass({ root, cycleId, fs = require("fs") }) {
  try {
    const record = JSON.parse(fs.readFileSync(ownerGatePassPath(root, cycleId), "utf8"));
    if (!record || record.active !== true || !record.statement) return null;
    const lead = JSON.parse(fs.readFileSync(path.join(root, "state", `${cycleId}-lab-director-hypothesis.json`), "utf8"));
    if (String(lead?.status || "").toLowerCase() === "withdrawn") return null;
    const current = normalized(leadStatement(lead));
    if (!current || current !== normalized(record.statement)) return null;
    return {
      issued_at: record.issued_at || null,
      issued_by: record.issued_by || "owner",
      reason: record.reason || null,
      statement: record.statement,
      independent_scores_at_pass: record.independent_scores_at_pass || null,
    };
  } catch {
    return null;
  }
}

module.exports = { activeOwnerGatePass, ownerGatePassPath, leadStatement };
