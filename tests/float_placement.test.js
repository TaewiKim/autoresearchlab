"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const { renderVenuePaperTex } = require("../src/reporting/document_artifacts/venue_tex");
const {
  labelPages, probeFloats, proposal, measureFloatPlacement, ROUNDS,
} = require("../src/reporting/document_artifacts/float_placement");

// MEASURED ON cycle-a-20260919, 2026-12-03 (render 3fa85647): three
// figures at the text width in a two-column class; Figures 2 and 3 were first
// cited on page 3 and printed on pages 4 and 5, the last alone after the end
// matter. The independent review held the paper on it and no lane writes the
// TeX.

const TEMPLATE = { documentclass: "\\documentclass[twocolumn]{article}", preamble: ["\\usepackage[bookmarks=true]{hyperref}"] };

function lab() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "float-placement-"));
  return { dir, image: (name) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, png(300, 110));
    return file;
  } };
}

// A grey PNG of the given size, so that pdflatex can measure and include it.
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, 200);
  for (let row = 0; row < height; row += 1) rows[row * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

function paperWith(image, { paragraphs = 6, words = 12 } = {}) {
  const filler = (n) => Array.from({ length: words }, (_, index) => `word${n}x${index}`).join(" ");
  const text = (from, cites) => Array.from({ length: paragraphs }, (_, index) => `${filler(from + index)}.${cites[index] || ""}`).join("\n\n");
  return {
    title: "T", abstract: { summary: "A." },
    sections: [
      { heading: "Introduction", text: text(0, { 1: " Figure 1 shows the instance." }) },
      { heading: "Methods", text: text(100, {}) },
      { heading: "Results", text: text(200, { 0: " Figure 2a gives the gap and Figure 1b the start.", 1: " Figure 3 gives the control." }) },
    ],
    figures: ["1", "2", "3"].map((id) => ({ id, path: image(`${id}.png`), caption: `Caption ${id}.`, span: "text" })),
    references: [],
  };
}

test("the pages of an .aux file are read whatever the label carries", () => {
  const aux = [
    "\\relax ",
    "\\newlabel{rlp:0}{{I}{1}{Introduction}{section.1}{}}",
    "\\newlabel{fig:1}{{1}{2}{\\textbf  {A {nested} title.} (a) x\\relax }{figure.1}{}}",
    "\\newlabel{rlcite:fig:1}{{I}{1}}",
    "\\newlabel{fig:2}{{2}{12}{Caption}{figure.2}{}}",
    "\\newlabel{roman}{{1}{iv}}",
    "\\newlabel{broken}{{1}",
  ].join("\n");
  assert.deepEqual([...labelPages(aux)], [["rlp:0", 1], ["fig:1", 2], ["rlcite:fig:1", 1], ["fig:2", 12]]);
  assert.deepEqual([...labelPages("")], []);
});

test("a float is written where the text first cites it unless an earlier paragraph is asked for", () => {
  const { image } = lab();
  const paper = paperWith(image);
  const plain = renderVenuePaperTex(paper, TEMPLATE);
  // The paper's own TeX carries nothing of the probe.
  assert.doesNotMatch(plain, /rlp:|rlcite:|RESEARCHLAB-FLOAT/);
  const order = (tex) => [...tex.matchAll(/\\label\{(fig:\d)\}|(word\d+x0) /g)].map((match) => match[1] || match[2]);
  assert.deepEqual(order(plain).filter((item) => /^fig|word(1|200|201)x0$/.test(item)),
    ["fig:1", "word1x0", "fig:2", "word200x0", "fig:3", "word201x0"]);

  const probe = renderVenuePaperTex(paper, TEMPLATE, () => {}, { probe: true });
  assert.deepEqual(probeFloats(probe), [
    { label: "fig:1", cite: 1, at: 1, wide: true },
    { label: "fig:2", cite: 12, at: 12, wide: true },
    { label: "fig:3", cite: 13, at: 13, wide: true },
  ]);
  // One label per paragraph, and one where each figure is first cited in the body.
  assert.equal((probe.match(/\\leavevmode\\label\{rlp:\d+\}%\n/g) || []).length, 18);
  assert.deepEqual(probe.match(/\\label\{rlcite:[^}]+\}/g), ["\\label{rlcite:fig:1}", "\\label{rlcite:fig:2}", "\\label{rlcite:fig:3}"]);
  assert.match(probe, /Figure~\\ref\{fig:2\}a\\label\{rlcite:fig:2\} gives the gap and Figure~\\ref\{fig:1\}b the start\./);

  // An earlier paragraph is taken; a later one, or one before a float cited earlier, is not.
  const moved = renderVenuePaperTex(paper, TEMPLATE, () => {}, { floatAt: { "fig:2": 7, "fig:3": 5 } });
  assert.deepEqual(order(moved).filter((item) => /^fig|word(1|100|101|200)x0$/.test(item)),
    ["fig:1", "word1x0", "word100x0", "fig:2", "fig:3", "word101x0", "word200x0"]);
  assert.deepEqual(probeFloats(renderVenuePaperTex(paper, TEMPLATE, () => {}, { floatAt: { "fig:1": 9, "fig:3": 0 }, probe: true }))
    .map(({ label, at }) => [label, at]), [["fig:1", 1], ["fig:2", 12], ["fig:3", 12]]);
  // Each float keeps the number of its place in the paper's figure list.
  assert.match(moved, /\\setcounter\{figure\}\{1\}\n\\begin\{figure\*\}\[t\]/);
  // The text is the same, float for float and word for word.
  const words = (tex) => tex.replace(/\\setcounter\{figure\}[\s\S]*?\\end\{figure\*\}\n\n/g, "");
  assert.equal(words(moved), words(plain));
});

test("a link is not framed on screen unless the venue's preamble sets its links", () => {
  const { image } = lab();
  const paper = paperWith(image);
  assert.match(renderVenuePaperTex(paper, TEMPLATE), /\\usepackage\{url\}\n\\hypersetup\{pdfborder=\{0 0 0\}\}\n\\title/);
  for (const preamble of [
    [], ["\\usepackage[hidelinks]{hyperref}"], ["\\usepackage[colorlinks=true]{hyperref}"],
    ["\\usepackage{hyperref}", "\\hypersetup{colorlinks=true, linkcolor=blue}"],
  ]) {
    assert.doesNotMatch(renderVenuePaperTex(paper, { ...TEMPLATE, preamble }), /pdfborder/, preamble.join(" "));
  }
});

// A page model of a two-column class: `perPage` paragraphs to a page; a
// figure at the text width prints at the top of the page after the one it is
// written on, one to a page, in the order written, and takes `cost`
// paragraphs of room from that page.
function pageModel({ perPage = 6, cost = 3 } = {}) {
  return (tex) => {
    const floats = probeFloats(tex);
    const total = (tex.match(/\\label\{rlp:\d+\}/g) || []).length;
    const lines = [];
    const queue = [];
    let page = 1;
    let room = perPage;
    let lastFloatPage = 0;
    const land = () => {
      // The floats waiting when a page starts: one takes its top.
      if (queue.length && lastFloatPage < page) {
        lines.push(`\\newlabel{${queue.shift()}}{{1}{${page}}{caption}{figure.1}{}}`);
        lastFloatPage = page;
        room -= cost;
      }
    };
    for (let paragraph = 0; paragraph < total; paragraph += 1) {
      if (room <= 0) {
        page += 1;
        room = perPage;
        land();
      }
      for (const float of floats.filter(({ at }) => at === paragraph)) queue.push(float.label);
      lines.push(`\\newlabel{rlp:${paragraph}}{{1}{${page}}}`);
      for (const float of floats.filter(({ cite }) => cite === paragraph)) lines.push(`\\newlabel{rlcite:${float.label}}{{1}{${page}}}`);
      room -= 1;
    }
    while (queue.length) {
      page += 1;
      room = perPage;
      land();
    }
    return lines.join("\n");
  };
}

test("a late float is written at the last paragraph that starts early enough, and the pages are measured again", () => {
  const { image } = lab();
  const paper = paperWith(image);
  const render = (options) => renderVenuePaperTex(paper, TEMPLATE, () => {}, options);
  const compile = pageModel();
  const pagesOf = (at) => {
    const tex = render({ floatAt: at, probe: true });
    const pages = labelPages(compile(tex));
    return probeFloats(tex).map(({ label }) => [label, pages.get(`rlcite:${label}`), pages.get(label)]);
  };
  // As written at the citation: Figure 3 prints two pages after the text that reads it.
  assert.deepEqual(pagesOf({}), [["fig:1", 1, 2], ["fig:2", 3, 4], ["fig:3", 3, 5]]);
  const placement = measureFloatPlacement({ render, texPath: "unused.tex", compile });
  assert.deepEqual(placement.at, { "fig:2": 8, "fig:3": 8 });
  assert.deepEqual([placement.pages_apart_before, placement.pages_apart_after], [4, 2]);
  assert.ok(placement.rounds <= ROUNDS);
  assert.deepEqual(pagesOf(placement.at), [["fig:1", 1, 2], ["fig:2", 4, 3], ["fig:3", 4, 4]]);

  // Nothing to gain, nothing compiled, or nothing that floats: the paper is written as before.
  assert.equal(measureFloatPlacement({ render, texPath: "unused.tex", compile: pageModel({ perPage: 40 }) }), null);
  assert.equal(measureFloatPlacement({ render, texPath: "unused.tex", compile: () => null }), null);
  const uncited = { ...paper, sections: [{ heading: "Results", text: "No figure is cited." }] };
  let compiled = 0;
  assert.equal(measureFloatPlacement({
    render: (options) => renderVenuePaperTex(uncited, TEMPLATE, () => {}, options), texPath: "unused.tex",
    compile: () => { compiled += 1; return ""; },
  }), null);
  assert.equal(compiled, 0);

  // A float in one column prints on the page it is written on: the citing page itself is early enough.
  const floats = [{ label: "fig:1", cite: 5, at: 5, wide: false, cite_page: 2, float_page: 3 }];
  const pages = new Map([["rlp:3", 1], ["rlp:4", 2], ["rlp:5", 2]]);
  assert.deepEqual(proposal(floats, pages), {});
  assert.deepEqual(proposal([{ ...floats[0], wide: true }], pages), { "fig:1": 3 });
});

test("a published paper prints each wide figure on or beside the page that first cites it", (t) => {
  const { publishPaper } = require("../src/reporting/document_artifacts");
  const { findPdflatex } = require("../src/reporting/document_artifacts/figures");
  if (!findPdflatex()) return t.skip("pdflatex is not installed");
  const { dir, image } = lab();
  const templateDir = path.join(dir, "template");
  fs.mkdirSync(templateDir);
  const paper = {
    ...paperWith(image, { paragraphs: 9, words: 150 }),
    document_source: "lane-authored",
    introduction: [], methods: [], results: [], discussion: [], limitations: [], data_code_availability: [], tables_and_figures: [],
    target_venue: { name: "Two-column proceedings", latex_template: { documentclass: TEMPLATE.documentclass, dir: templateDir, preamble: TEMPLATE.preamble } },
  };
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  const paths = { paperPath: path.join(out, "paper.json"), markdownPath: path.join(out, "paper.md"), texPath: path.join(out, "paper.tex") };
  const published = publishPaper({ paper, ...paths });
  assert.equal(published.paper_pdf_build.passed, true);
  const tex = fs.readFileSync(paths.texPath, "utf8");
  assert.doesNotMatch(tex, /rlp:|rlcite:|RESEARCHLAB-FLOAT/);
  // Nothing beside the paper reads as another paper record.
  assert.deepEqual(fs.readdirSync(out).filter((name) => name.endsWith(".json")), ["paper.json"]);
  const cache = JSON.parse(fs.readFileSync(path.join(out, "paper.tex.floats"), "utf8"));
  assert.ok(cache.placement, "the late floats were moved");
  assert.ok(cache.placement.pages_apart_after < cache.placement.pages_apart_before);
  // No probe file is left beside the paper.
  assert.deepEqual(fs.readdirSync(out).filter((name) => name.includes("float-probe")), []);
  // The compiled paper: each figure is on the page of its first citation, or the one before or after.
  const pages = labelPages(fs.readFileSync(path.join(out, "paper.aux"), "utf8"));
  for (const label of ["fig:1", "fig:2", "fig:3"]) assert.ok(Number.isInteger(pages.get(label)), `${label} is in the compiled paper`);
  assert.ok(pages.get("fig:3") - pages.get("fig:2") <= 1 && pages.get("fig:2") <= pages.get("fig:3"));

  // Published again unchanged, the placement is read back and the TeX is the same.
  const stamp = fs.statSync(path.join(out, "paper.tex.floats")).mtimeMs;
  const again = { ...paper };
  for (const key of ["render_manifest", "paper_pdf_path", "paper_pdf_build"]) delete again[key];
  publishPaper({ paper: again, ...paths, previous: paper });
  assert.equal(fs.readFileSync(paths.texPath, "utf8"), tex);
  assert.equal(fs.statSync(path.join(out, "paper.tex.floats")).mtimeMs, stamp);
  assert.equal(again.render_manifest.tex_sha256, paper.render_manifest.tex_sha256);
});
