"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { collectAuthoredDocument } = require("../src/reporting/document_artifacts/authored");

// MEASURED ON cycle-a-20260919, 2026-12-03: illustrators 170 to 198
// all returned "draft" -- a submission replaced the whole figure set, so a lane
// that finished one figure could not submit it without dropping the others.
function lab() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "figures-merge-"));
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: "selected" }));
  let clock = Date.parse("2026-12-03T00:00:00Z");
  const illustrator = (lane, extracted, { offeredMerge = true } = {}) => {
    const dir = path.join(root, "lanes", "cyc", lane);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "prompt.txt"), offeredMerge ? "... set inventory_complete to true only when ..." : "... return the figures ...");
    fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: "figure_submission_discipline_followup", planner_metadata: { target_rubric: "writing_guide_figures" } }));
    const file = path.join(dir, "result.json");
    fs.writeFileSync(file, JSON.stringify({ extracted_json: extracted }));
    clock += 60_000;
    fs.utimesSync(file, new Date(clock), new Date(clock));
  };
  return { root, illustrator };
}

const figure = (id, file) => ({ id, path: `/figs/${file}`, caption: id });

test("a submitted figure replaces its published slot and the rest of the set stays", () => {
  const { root, illustrator } = lab();
  illustrator("followup-illustrator-97", { status: "submitted", figures: [figure("rates", "r1.png"), figure("gap", "g1.png"), figure("schematic", "s1.png")] });
  illustrator("followup-illustrator-199", { status: "submitted", figures: [figure("gap", "g2.png")] });
  const ids = collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((item) => [item.id, item.path]);
  assert.deepEqual(ids, [["rates", "/figs/r1.png"], ["gap", "/figs/g2.png"], ["schematic", "/figs/s1.png"]]);
});

test("a new id is added, remove_figure_ids drops one, and inventory_complete replaces the set", () => {
  const { root, illustrator } = lab();
  illustrator("followup-illustrator-1", { status: "submitted", figures: [figure("rates", "r1.png"), figure("schematic", "s1.png")] });
  illustrator("followup-illustrator-2", { status: "submitted", figures: [figure("case", "c1.png")], remove_figure_ids: ["schematic"] });
  assert.deepEqual(collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((item) => item.id), ["rates", "case"]);
  illustrator("followup-illustrator-3", { status: "submitted", inventory_complete: true, figures: [figure("headline", "h1.png")] });
  assert.deepEqual(collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((item) => item.id), ["headline"]);
});

test("a draft still leaves the published set unchanged", () => {
  const { root, illustrator } = lab();
  illustrator("followup-illustrator-1", { status: "submitted", figures: [figure("rates", "r1.png")] });
  illustrator("followup-illustrator-2", { status: "draft", figures: [figure("rates", "r-draft.png")] });
  assert.equal(collectAuthoredDocument({ root, cycleId: "cyc" }).figures[0].path, "/figs/r1.png");
});

test("a submission from before the merge was offered still replaces the whole set", () => {
  // MEASURED 2026-12-03: merging those by id turned a three-figure paper into forty-eight figures.
  const { root, illustrator } = lab();
  illustrator("followup-illustrator-7", { status: "submitted", figures: [figure("old-a", "a.png"), figure("old-b", "b.png")] }, { offeredMerge: false });
  illustrator("followup-illustrator-97", { figures: [figure("rates", "r1.png"), figure("gap", "g1.png")] }, { offeredMerge: false });
  assert.deepEqual(collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((item) => item.id), ["rates", "gap"]);
  illustrator("followup-illustrator-201", { status: "submitted", figures: [figure("gap", "g2.png")] });
  assert.deepEqual(collectAuthoredDocument({ root, cycleId: "cyc" }).figures.map((item) => [item.id, item.path]),
    [["rates", "/figs/r1.png"], ["gap", "/figs/g2.png"]]);
});
