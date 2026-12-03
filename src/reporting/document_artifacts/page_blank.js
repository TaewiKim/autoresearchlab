"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

// The blank space on the pages of the compiled paper.
//
// OWNER DECISION 2026-12-04: a paper has no blank space.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: the 20:47 render had two
// lines of text on page 5 above an empty page. No check read the pages: the
// page limit counted them, and the reviewers read the text.
//
// Each page is rendered small and grey, and read as rows of ink. The text area
// is the box that holds the ink of every page. A page other than the last is
// reported when the empty bands of one of its columns add up to
// BLANK_PAGE_FRACTION of the text area's height. The last page ends where the
// paper ends and is not measured.

const DPI = 36;
// A pixel darker than this is ink (0 is black, 255 is paper).
const INK = 200;
// An empty band shorter than this share of the text area's height is spacing:
// the space between paragraphs, around a heading, or between a float and text.
const BLANK_RUN_FRACTION = 0.08;
const BLANK_PAGE_FRACTION = 0.3;

// A binary PGM (P5) as pdftoppm -gray writes it.
function readPgm(file) {
  const bytes = fs.readFileSync(file);
  const fields = [];
  let at = 0;
  while (fields.length < 4 && at < bytes.length) {
    while (at < bytes.length && /\s/.test(String.fromCharCode(bytes[at]))) at += 1;
    if (bytes[at] === 0x23) {
      while (at < bytes.length && bytes[at] !== 0x0a) at += 1;
      continue;
    }
    let end = at;
    while (end < bytes.length && !/\s/.test(String.fromCharCode(bytes[end]))) end += 1;
    fields.push(bytes.toString("latin1", at, end));
    at = end;
  }
  const [magic, width, height, depth] = [fields[0], Number(fields[1]), Number(fields[2]), Number(fields[3])];
  const data = bytes.subarray(at + 1);
  if (magic !== "P5" || depth !== 255 || !(width > 0) || !(height > 0) || data.length < width * height) return null;
  return { width, height, data };
}

function rowHasInk(page, y, x0, x1) {
  const start = y * page.width;
  for (let x = x0; x <= x1; x += 1) if (page.data[start + x] < INK) return true;
  return false;
}

// The box that holds the ink of every page: the text area.
function textArea(pages) {
  const box = { x0: Infinity, x1: -1, y0: Infinity, y1: -1 };
  for (const page of pages) {
    for (let y = 0; y < page.height; y += 1) {
      const start = y * page.width;
      for (let x = 0; x < page.width; x += 1) {
        if (page.data[start + x] >= INK) continue;
        if (x < box.x0) box.x0 = x;
        if (x > box.x1) box.x1 = x;
        if (y < box.y0) box.y0 = y;
        if (y > box.y1) box.y1 = y;
      }
    }
  }
  return box.x1 < 0 ? null : box;
}

// The share of a column's height taken by its empty bands.
function blankFraction(page, box, x0, x1) {
  const height = box.y1 - box.y0 + 1;
  const least = Math.max(2, Math.ceil(height * BLANK_RUN_FRACTION));
  let blank = 0;
  let run = 0;
  for (let y = box.y0; y <= box.y1 + 1; y += 1) {
    if (y <= box.y1 && y < page.height && !rowHasInk(page, y, x0, x1)) {
      run += 1;
      continue;
    }
    if (run >= least) blank += run;
    run = 0;
  }
  return blank / height;
}

// pages: [{width, height, data}], one per page in order, grey bytes by row.
// Returns [{page, column: "left"|"right"|"page", blank_fraction}] for the pages
// before the last that leave a column's worth of space empty.
function blankSpaceOfPages(pages) {
  const usable = pages.filter(Boolean);
  if (usable.length !== pages.length || pages.length < 2) return [];
  const box = textArea(pages);
  if (!box || box.x1 - box.x0 < 20 || box.y1 - box.y0 < 20) return [];
  const middle = Math.round((box.x0 + box.x1) / 2);
  const found = [];
  pages.slice(0, -1).forEach((page, index) => {
    // Two columns when most rows of ink leave the gutter between them empty.
    let inked = 0;
    let gutterEmpty = 0;
    for (let y = box.y0; y <= box.y1 && y < page.height; y += 1) {
      if (!rowHasInk(page, y, box.x0, Math.min(box.x1, page.width - 1))) continue;
      inked += 1;
      if (!rowHasInk(page, y, middle - 1, middle + 1)) gutterEmpty += 1;
    }
    const right = Math.min(box.x1, page.width - 1);
    const columns = inked > 0 && gutterEmpty / inked >= 0.5
      ? [["left", box.x0, middle - 2], ["right", middle + 2, right]]
      : [["page", box.x0, right]];
    for (const [column, x0, x1] of columns) {
      const fraction = blankFraction(page, box, x0, x1);
      if (fraction >= BLANK_PAGE_FRACTION) {
        found.push({ page: index + 1, column, blank_fraction: Math.round(fraction * 100) / 100 });
      }
    }
  });
  return found;
}

// Null when the pages cannot be rendered here (pdftoppm is part of poppler,
// which a TeX installation does not always bring).
function pageBlankSpace(pdfPath) {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "paper-pages-"));
    execFileSync("pdftoppm", ["-gray", "-r", String(DPI), pdfPath, path.join(dir, "p")], {
      timeout: 60000,
      stdio: ["ignore", "ignore", "ignore"],
    });
    const number = (name) => Number(/-(\d+)\.pgm$/.exec(name)[1]);
    const files = fs.readdirSync(dir).filter((name) => /-\d+\.pgm$/.test(name)).sort((a, b) => number(a) - number(b));
    if (!files.length) return null;
    return blankSpaceOfPages(files.map((name) => readPgm(path.join(dir, name))));
  } catch (error) {
    return null;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { pageBlankSpace, blankSpaceOfPages, BLANK_PAGE_FRACTION };
