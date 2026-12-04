"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { renderPaperTex } = require("../src/reporting/document_artifacts/renderers");

// OWNER DECISION 2026-12-01: the paper is compiled on the target venue's class.
function paperWithTemplate(dir) {
  return {
    title: "Scalar yaw recoding changes the gap",
    abstract: { summary: "The gap rose by 31 points (46 seeds)." },
    target_venue: {
      format: { anonymity: "double-anonymous" },
      latex_template: { dir, documentclass: "\\documentclass[conference]{venueclass}", preamble: ["\\usepackage{amsmath}"] },
    },
    authored_sections: [
      { heading: "Introduction", text: "First paragraph.\n\nSecond paragraph with 5_x." },
      { heading: "Limitations", text: "Required by the venue." },
    ],
    references: [{ key: "chi2023", authors: "C. Chi", title: "Diffusion Policy", venue: "RSS", year: 2023, doi: "10.15607/RSS.2023.XIX.026" }],
    figures: [{ id: "gap", path: "missing.png", generator: "make_fig.py", caption: "c" }],
  };
}

test("a recorded venue template renders the author's manuscript on the venue's class", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venue-tex-"));
  const tex = renderPaperTex(paperWithTemplate(dir));
  assert.ok(tex.startsWith("\\documentclass[conference]{venueclass}"));
  assert.ok(tex.includes("\\usepackage{amsmath}"));
  assert.ok(tex.includes("\\author{Anonymous}"));
  assert.ok(tex.includes("\\section{Introduction}\nFirst paragraph.\n\nSecond paragraph with 5\\_x."));
  assert.ok(tex.includes("\\section{Limitations}"), "the venue's own required section comes from the author");
  assert.ok(tex.includes("\\bibitem{chi2023} C. Chi. Diffusion Policy. RSS. 2023. doi:10.15607/RSS.2023.XIX.026"));
  assert.ok(!/Figure Regeneration|generator:|make_fig\.py/.test(tex), "no research process in the paper (R10)");
});

test("a venue that reviews with names prints the owner's placeholder, never names", () => {
  // OWNER DECISION 2026-12-04: the owner enters the byline at submission.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venue-tex-"));
  const paper = paperWithTemplate(dir);
  paper.target_venue.format.anonymity = "single-blind";
  const tex = renderPaperTex(paper);
  assert.ok(tex.includes("\\author{Author names and affiliations are entered at submission}"));
});

test("without a template on disk the existing renderer is used", () => {
  const paper = {
    ...paperWithTemplate("/no/such/dir"),
    introduction: [], methods: [], results: [], discussion: [], limitations: [],
    data_code_availability: [], tables_and_figures: [],
    abstract: { background: "b", methods: "m", results: "r", interpretation: "i" },
  };
  assert.ok(renderPaperTex(paper).startsWith("\\documentclass[11pt]{article}"));
});
