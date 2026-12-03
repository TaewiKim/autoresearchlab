"use strict";

// Where each figure is written in the paper's TeX, so that it prints on the
// page that reads it.
//
// The renderer writes a float before the paragraph that first cites it
// (venue_tex.js). In a two-column class a figure that spans both columns can
// print no earlier than the top of the page after the one it is written on,
// and one page takes one such figure; a paper set by hand writes each wide
// figure about a page ahead of its first citation for that reason.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (render 3fa85647, RSS
// two-column, three figures at the text width): Figures 2 and 3 were first
// cited on page 3 and printed on pages 4 and 5; Figure 3 stood alone on page
// 5 after the Discussion, the AI disclosure and the availability statement.
// The independent review held the paper on it (W8, followup-gatekeeper-2424),
// and no lane can move a float: the harness writes the TeX.
//
// The page a float lands on is known only after compiling, so the placement
// is measured: a probe of the paper is compiled with a label at every
// paragraph, at every first citation and on every float, each late float is
// written at the last paragraph that starts early enough, and the probe is
// compiled again, up to ROUNDS times. The placement with the fewest pages
// between figures and their citations is kept; the paper's own TeX carries
// no probe label.

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const { execFileSync } = require("child_process");
const { findPdflatex } = require("./figures");

const ROUNDS = 3;
const PROBE_TIMEOUT_MS = 60000;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

// The balanced {...} group that opens at `start`; null when it does not close.
function group(text, start) {
  if (text[start] !== "{") return null;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === "{") depth += 1;
    else if (text[index] === "}" && (depth -= 1) === 0) return { body: text.slice(start + 1, index), end: index + 1 };
  }
  return null;
}

// \newlabel{name}{{number}{page}...} of an .aux file: Map(name -> page).
function labelPages(aux) {
  const pages = new Map();
  const pattern = /\\newlabel\{([^{}]+)\}/g;
  let match;
  while ((match = pattern.exec(String(aux || "")))) {
    const fields = group(aux, pattern.lastIndex);
    const number = fields && group(fields.body, 0);
    const page = number && group(fields.body, number.end);
    const value = page && Number(page.body.trim());
    if (Number.isInteger(value) && value > 0) pages.set(match[1], value);
  }
  return pages;
}

// What the renderer says about each float in a probe: the paragraph that
// first cites it, the paragraph it is written at, and whether it spans the
// text width.
function probeFloats(tex) {
  return [...String(tex || "").matchAll(/^% RESEARCHLAB-FLOAT (\S+) cite=(\d+) at=(\d+) wide=([01])$/gm)]
    .map(([, label, cite, at, wide]) => ({ label, cite: Number(cite), at: Number(at), wide: wide === "1" }));
}

function compileProbe(tex, texPath, templateDir) {
  const pdflatex = findPdflatex();
  if (!pdflatex) return null;
  const cwd = path.dirname(texPath);
  const stem = `${path.basename(texPath, path.extname(texPath))}.float-probe`;
  const probePath = path.join(cwd, `${stem}.tex`);
  const clean = () => {
    for (const extension of [".tex", ".aux", ".log", ".out", ".pdf"]) fs.rmSync(path.join(cwd, `${stem}${extension}`), { force: true });
  };
  try {
    fs.writeFileSync(probePath, tex, "utf8");
    // Twice: the second pass sets the references the first one printed as "??".
    for (let pass = 0; pass < 2; pass += 1) {
      execFileSync(pdflatex, ["-draftmode", "-interaction=nonstopmode", "-halt-on-error", `-output-directory=${cwd}`, probePath], {
        cwd,
        env: templateDir
          ? { ...process.env, TEXINPUTS: `${templateDir}//${path.delimiter}${process.env.TEXINPUTS || ""}` }
          : process.env,
        timeout: PROBE_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    return fs.readFileSync(path.join(cwd, `${stem}.aux`), "utf8");
  } catch {
    return null;
  } finally {
    clean();
  }
}

// Pages between each float and its first citation, either way.
function distance(floats) {
  return floats.reduce((sum, float) => sum + Math.abs(float.float_page - float.cite_page), 0);
}

// The next placement to try: { label: paragraph } for every float that moves.
function proposal(floats, pages) {
  const next = {};
  let floor = 0;
  for (const float of floats) {
    let position = float.at;
    if (float.float_page > float.cite_page) {
      // A figure at the text width prints at the top of the page after the
      // one it is written on.
      const want = float.wide ? Math.max(float.cite_page - 1, 1) : float.cite_page;
      for (let paragraph = float.cite; paragraph >= 0; paragraph -= 1) {
        const page = pages.get(`rlp:${paragraph}`);
        if (Number.isInteger(page) && page <= want) {
          position = Math.min(position, paragraph);
          break;
        }
      }
    }
    // Floats of one kind print in the order they are written.
    position = Math.max(position, floor);
    floor = position;
    if (position !== float.cite) next[float.label] = position;
  }
  return next;
}

// `render({ floatAt, probe })` gives the paper's TeX. Returns
// { at, pages_apart_before, pages_apart_after, rounds } when moving floats
// brings them nearer their citations, and null otherwise.
function measureFloatPlacement({ render, texPath, templateDir = null, compile = compileProbe }) {
  let at = {};
  let best = null;
  let first = null;
  let rounds = 0;
  for (; rounds < ROUNDS; rounds += 1) {
    const tex = render({ floatAt: at, probe: true });
    const declared = probeFloats(tex);
    if (!declared.length) return null;
    const aux = compile(tex, texPath, templateDir);
    if (!aux) break;
    const pages = labelPages(aux);
    const floats = declared
      .map((float) => ({ ...float, float_page: pages.get(float.label), cite_page: pages.get(`rlcite:${float.label}`) }))
      .filter((float) => Number.isInteger(float.float_page) && Number.isInteger(float.cite_page));
    if (!floats.length) break;
    const apart = distance(floats);
    if (first === null) first = apart;
    if (!best || apart < best.apart) best = { at, apart };
    const next = proposal(floats, pages);
    if (JSON.stringify(next) === JSON.stringify(at)) break;
    at = next;
  }
  return best && first !== null && best.apart < first
    ? { at: best.at, pages_apart_before: first, pages_apart_after: best.apart, rounds: rounds + 1 }
    : null;
}

// The placement for this paper, measured once per TeX: a paper published
// again unchanged is not compiled again. The record is <paper>.tex.floats
// beside the .tex, and not a .json: the papers directory is searched for the
// newest <cycle>-paper-*.json (document_artifacts.js latestVersionedJson).
function floatPlacement({ plainTex, render, texPath, templateDir = null }) {
  if (!probeFloats(render({ probe: true })).length) return null;
  const cachePath = `${texPath}.floats`;
  const source = sha256(plainTex);
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (cached?.source_sha256 === source) return cached.placement || null;
  } catch {
    // Not measured yet.
  }
  if (!findPdflatex()) return null;
  const placement = measureFloatPlacement({ render, texPath, templateDir });
  try {
    fs.writeFileSync(cachePath, `${JSON.stringify({ source_sha256: source, placement }, null, 2)}\n`, "utf8");
  } catch {
    // The cache only saves a compile.
  }
  return placement;
}

module.exports = { floatPlacement, measureFloatPlacement, labelPages, probeFloats, proposal, ROUNDS };
