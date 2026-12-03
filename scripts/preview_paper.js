#!/usr/bin/env node
"use strict";

// Render a writer's draft as the paper would print it, without publishing it.
//
//   node scripts/preview_paper.js --cycle <cycle_id> --draft <draft.json>
//        [--role author|illustrator] [--action paper_full_draft|paper_figure_full_set|...]
//        [--out <dir>]
//
// `draft.json` is the JSON the lane would return (the role's Output Contract).
// The draft is folded over the published paper the way a finished lane's result
// is, rendered through the venue's LaTeX template into <out> (default: a
// `preview` directory beside the draft), and the PDF is built there. The script
// prints one JSON object: the files to open, the page count, the words per
// section and each figure's image. Open the PDF and the figures before you
// submit (writing guide R14).

const fs = require("fs");
const path = require("path");
const { previewPaper } = require("../src/reporting/document_artifacts");

function parseArgs(argv) {
  const args = { role: "author", action: null };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--cycle") args.cycle = argv[++i];
    else if (argv[i] === "--draft") args.draft = argv[++i];
    else if (argv[i] === "--role") args.role = argv[++i];
    else if (argv[i] === "--action") args.action = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--cwd") args.cwd = argv[++i];
  }
  return args;
}

const words = (text) => String(text || "").split(/\s+/).filter(Boolean).length;

// Pages as pdfTeX reported them ("Output written on paper.pdf (6 pages, ...)").
function pdfPageCount(build) {
  for (const line of build?.log_tail || []) {
    const match = /\((\d+) pages?,/.exec(String(line));
    if (match) return Number(match[1]);
  }
  return null;
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.cycle || !args.draft) {
    process.stderr.write("usage: node scripts/preview_paper.js --cycle <cycle_id> --draft <draft.json> [--role author|illustrator] [--action <action_type>] [--out <dir>]\n");
    process.exit(2);
  }
  if (!["author", "illustrator"].includes(args.role)) {
    process.stderr.write(`--role must be author or illustrator, not ${args.role}\n`);
    process.exit(2);
  }
  const draftPath = path.resolve(args.draft);
  let draft;
  try {
    draft = JSON.parse(fs.readFileSync(draftPath, "utf8"));
  } catch (error) {
    process.stderr.write(`cannot read the draft as JSON (${draftPath}): ${error.message}\n`);
    process.exit(1);
  }
  // A draft marked provisional is still previewed: looking is what the preview is for.
  const previewed = { ...draft, status: "submitted" };
  const outDir = path.resolve(args.out || path.join(path.dirname(draftPath), "preview"));
  const result = previewPaper({
    cwd: args.cwd ? path.resolve(args.cwd) : process.cwd(),
    cycleId: args.cycle,
    draft: previewed,
    draftPath,
    role: args.role,
    actionType: args.action,
    outDir,
  });
  const paper = result.paper;
  const sections = (paper.sections || []).map((section) => ({
    heading: section.heading || section.title || "",
    words: words(section.text || section.body),
  }));
  const report = {
    preview_only: true,
    paper_pdf_path: result.paper_pdf_build?.passed ? result.paper_pdf_path : null,
    paper_tex_path: result.paper_tex_path,
    paper_markdown_path: path.join(outDir, "paper.md"),
    pdf_build: result.paper_pdf_build,
    pages: result.paper_pdf_build?.passed ? pdfPageCount(result.paper_pdf_build) : null,
    target_venue: paper.target_venue?.name || null,
    length_limit: paper.target_venue?.format?.length_limit || null,
    body_words: sections.reduce((sum, section) => sum + section.words, 0),
    abstract_words: words(typeof paper.abstract === "string" ? paper.abstract : paper.abstract?.summary),
    sections,
    figures: (paper.figures || []).map((figure) => ({
      id: figure.id,
      path: figure.path || null,
      image_exists: Boolean(figure.path) && fs.existsSync(path.resolve(args.cwd || process.cwd(), figure.path)),
    })),
    references: (paper.references || []).length,
    based_on: result.base_paper_path,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main();
