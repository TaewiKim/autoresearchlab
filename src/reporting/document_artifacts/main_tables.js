"use strict";

// The tables of the main text, read from the CSV the author's generator wrote.
//
// OWNER DECISION 2026-12-04: the main text carries tables and algorithms.
// MEASURED ON cycle-a-20260919, 2026-12-04: the paper printed three
// figures and no table or algorithm. The author's contract had no field for a
// table in the main text, so every table the author wrote went to the
// supplement (S1 to S7), and the venue renderer could print none.
//
// A table's values are the numbers a reader compares, so they come from a
// file a generator wrote from committed results, as a figure's do, and never
// from numbers typed into the author's reply. The author names the CSV by a
// path inside its lane; the file is read when the lane's result is folded,
// because a later lane that does not touch the table keeps it and has no path
// of its own to resolve it against.

const fs = require("fs");
const path = require("path");
const { fileSha256 } = require("../document_reviews/guide_review");

const MAX_CSV_BYTES = 200_000;

// A quoted field may hold commas, quotes ("") and line breaks.
function parseCsvGrid(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = String(text || "").replace(/^﻿/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === "\"" && source[index + 1] === "\"") {
        field += "\"";
        index += 1;
      } else if (char === "\"") quoted = false;
      else field += char;
    } else if (char === "\"") quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows
    .map((cells) => cells.map((cell) => cell.trim()))
    .filter((cells) => cells.some((cell) => cell !== ""));
}

// A file named by a path inside the lane that wrote the result, or null.
function laneFile(resultPath, name) {
  if (typeof name !== "string" || !name.trim()) return null;
  try {
    const dir = fs.realpathSync(path.dirname(resultPath));
    const file = fs.realpathSync(path.resolve(dir, name.trim()));
    return file.startsWith(dir + path.sep) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

// Each table the author supplied, with its rows read from its CSV, or the
// reason it could not be read (guide_checks.js tableAndAlgorithmReasons).
function laneTables(resultPath, tables) {
  return (Array.isArray(tables) ? tables : []).filter((table) => table && typeof table === "object").map((table) => {
    const named = table.csv ?? table.path;
    const base = { ...table };
    delete base.rows;
    const file = laneFile(resultPath, named);
    if (!file) {
      return { ...base, problem: typeof named === "string" && named.trim()
        ? `its CSV ${named} is not a file inside the lane that supplied the table`
        : "it names no CSV (csv: the lane-relative path of the file its generator wrote)" };
    }
    if (fs.statSync(file).size > MAX_CSV_BYTES) return { ...base, problem: `its CSV ${named} is larger than a printed table` };
    const rows = parseCsvGrid(fs.readFileSync(file, "utf8"));
    if (rows.length < 2) return { ...base, problem: `its CSV ${named} holds no header row and body row` };
    return { ...base, rows, source: { path: file, sha256: fileSha256(file) } };
  });
}

module.exports = { parseCsvGrid, laneFile, laneTables };
