"use strict";

// The manifest drivers/figures/figure_kit.py writes beside an image it built,
// for tests whose papers carry figures (src/reporting/document_reviews/figure_build.js).

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

function writeFigureManifest(imagePath, { panels = 2, supplementary = false, rowRatios = [1, 1, 1], colRatios = [1, 1, 1] } = {}) {
  const image = path.resolve(imagePath);
  const manifestPath = path.join(path.dirname(image), `${path.basename(image, path.extname(image))}.manifest.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({
    kit: "figure_kit",
    kit_version: 2,
    span: "text",
    supplementary,
    canvas: { width_in: 7.14, height_in: 4.14, dpi: 400 },
    grid: { rows: 3, cols: 3, row_ratios: rowRatios, col_ratios: colRatios },
    panels: Array.from({ length: panels }, (_, index) => ({
      letter: "abcdefghi"[index], rows: [0, 1], cols: [index % 3, (index % 3) + 1], shows: `quantity ${index + 1}`, kind: "plot",
    })),
    image: { path: image, sha256: createHash("sha256").update(fs.readFileSync(image)).digest("hex") },
  }, null, 2));
  return manifestPath;
}

module.exports = { writeFigureManifest };
