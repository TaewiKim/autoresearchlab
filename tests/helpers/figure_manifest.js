"use strict";

// The manifest drivers/figures/figure_kit.py writes beside an image it built,
// for tests whose papers carry figures (src/reporting/document_reviews/figure_build.js).

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

// What a paper whose figures went through the design method carries (presentation
// standard, sections 1 and 4.1): spread into a paper, and into each figure.
const DESIGNED_SET = {
  venue_figure_profile: {
    instructions_read: ["the venue's author kit"], widths: "3.49 in and 7.14 in", type: "silent",
    panel_labels: "lowercase bold", colour: "RGB", field_idiom: [{ paper: "doi:10.0000/x", convention: "the system is shown on a recorded instance" }],
  },
  figure_style_sheet: {
    type_family: "TeX Gyre Heros", sizes_pt: { panel_label: 8, axis_label: 7, tick: 6.5, annotation: 6.5 },
    strokes_pt: { axis: 0.5, data: 1, reference: 0.5 },
    palette: [{ role: "accent", colour: "#d1495b", means: "the method", marker: "o" }],
    panel_label_format: "a", derived_from: "the venue's author kit",
  },
};
const DESIGNED_FIGURE = {
  design_brief: {
    message: "The gap opens at the cut.", evidence: ["the per-pair table"], reader_questions: ["compared with what?"],
    candidates: [
      { design: "paired dots per cut", shows: "every pair", hides: "nothing" },
      { design: "bars of means", shows: "the mean", hides: "the pairs" },
      { design: "a heat map", shows: "the grid", hides: "the size of the gap" },
    ],
    chosen: "paired dots: the pairs are the evidence", composition: "the comparison is the largest panel",
  },
  critique_rounds: [
    { render: "figure.proof.png", scores: { F1: 3, F2: 4, F3: 3, F4: 4, F5: 4, F6: 4, F7: 3, F8: 4, F9: 4 }, defects: ["the key is far from its marks"], changes: ["labelled the series directly"] },
    { render: "figure.png", scores: { F1: 4, F2: 4, F3: 4, F4: 4, F5: 4, F6: 4, F7: 4, F8: 4, F9: 4 }, defects: [], changes: [] },
  ],
};
// The same two as an illustrator lane returns them.
const DRAWN_SET = { venue_figure_profile: DESIGNED_SET.venue_figure_profile, style_sheet: DESIGNED_SET.figure_style_sheet };
const STYLE = { declared: true, type_family: "TeX Gyre Heros", sha256: "a".repeat(64) };

function writeFigureManifest(imagePath, {
  panels = 2, supplementary = false, rowRatios = [1, 1, 1], colRatios = [1, 1, 1], style = STYLE, vector = false,
  values = 40, aligned = true,
} = {}) {
  const image = path.resolve(imagePath);
  const manifestPath = path.join(path.dirname(image), `${path.basename(image, path.extname(image))}.manifest.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({
    kit: "figure_kit",
    kit_version: aligned ? 5 : 4,
    span: "text",
    supplementary,
    ...(style && { style }),
    canvas: { width_in: 7.14, height_in: 4.14, dpi: 400 },
    grid: { rows: 3, cols: 3, row_ratios: rowRatios, col_ratios: colRatios },
    // The lines the kit measured the frames on; a build of an earlier kit has none.
    ...(aligned && { alignment: { frames: panels, tolerance_in: 0.01, x_lines_in: [0.52, 2.4], y_lines_in: [0.38, 1.5] } }),
    panels: Array.from({ length: panels }, (_, index) => ({
      letter: "abcdefghi"[index], rows: [0, 1], cols: [index % 3, (index % 3) + 1], shows: `quantity ${index + 1}`, kind: "plot",
      // What the kit counted on the render; `values: null` is a build of an earlier kit.
      ...(values !== null && { evidence: { values: Array.isArray(values) ? values[index] : values, printed_numbers: 1, area_in2: 4.1 } }),
    })),
    image: { path: image, sha256: createHash("sha256").update(fs.readFileSync(image)).digest("hex") },
    ...(vector && { pdf: vectorFile(image, vector) }),
  }, null, 2));
  return manifestPath;
}

// The vector file the kit writes beside the image: `content` is its bytes.
function vectorFile(image, content) {
  const file = path.join(path.dirname(image), `${path.basename(image, path.extname(image))}.pdf`);
  fs.writeFileSync(file, content);
  return { path: file, sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
}

module.exports = { writeFigureManifest, DESIGNED_SET, DRAWN_SET, DESIGNED_FIGURE, STYLE };
