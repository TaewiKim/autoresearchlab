"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { collectAuthoredDocument } = require("../src/reporting/document_artifacts/authored");

// MEASURED ON cycle-a-20260919, 2026-12-01: the yaw-cut lead reached
// writing and paper v0004 was followup-author-01's manuscript of 2026-11-01,
// "Matched Support Removal ...", about a lead retired a month before.
function lab() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "authored-lead-"));
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  const author = (lane, title, mtimeMs) => {
    const dir = path.join(root, "lanes", "cyc", lane);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "result.json");
    fs.writeFileSync(file, JSON.stringify({ extracted_json: { manuscript: { title, abstract: `${title} abstract` } } }));
    fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
  };
  const lead = (value) => fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify(value));
  return { root, author, lead };
}

test("a manuscript written before the current lead was selected is not that lead's paper", () => {
  const { root, author, lead } = lab();
  const selected = Date.parse("2026-11-30T16:00:00Z");
  author("followup-author-01", "Matched Support Removal", Date.parse("2026-11-01T14:22:00Z"));
  lead({ status: "selected", statement: "yaw cut", selected_at_epoch_ms: selected });
  assert.equal(collectAuthoredDocument({ root, cycleId: "cyc" }), null);

  author("followup-author-07", "Yaw recoding changes the recipe gap", Date.parse("2026-12-01T07:00:00Z"));
  const authored = collectAuthoredDocument({ root, cycleId: "cyc" });
  assert.equal(authored.manuscript.title, "Yaw recoding changes the recipe gap");
  assert.match(authored.provenance.author_lane_result, /followup-author-07/);
});

test("a cycle whose lead carries no selection time keeps every manuscript, as before", () => {
  const { root, author, lead } = lab();
  author("followup-author-01", "Older manuscript", Date.parse("2026-11-01T14:22:00Z"));
  lead({ status: "selected", statement: "undated lead" });
  assert.equal(collectAuthoredDocument({ root, cycleId: "cyc" }).manuscript.title, "Older manuscript");
});
