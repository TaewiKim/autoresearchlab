"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { renderVenuePaperTex } = require("../src/reporting/document_artifacts/venue_tex");
const { parseCsvGrid, laneTables } = require("../src/reporting/document_artifacts/main_tables");
const { foldAuthoredResults, applyAuthoredDocument } = require("../src/reporting/document_artifacts/authored");
const { tableAndAlgorithmReasons } = require("../src/reporting/document_reviews/guide_checks");
const { buildPaperPdf } = require("../src/reporting/document_artifacts/figures");

// OWNER DECISION 2026-12-04: the main text carries tables and algorithms.
//
// MEASURED ON cycle-a-20260919, 2026-12-04: the paper printed three
// figures and no table or algorithm. The author's contract had no field for a
// main-text table, every table went to the supplement (S1 to S7), the venue
// renderer could print none, and the body ended on page 5 of the 8 allowed.

const TWO_COLUMN = { documentclass: "\\documentclass[twocolumn]{article}", preamble: ["\\usepackage{hyperref}"] };

function table(extra = {}) {
  return {
    id: "1", caption: "**Success by method.** Rates over 120 resets.", span: "column",
    rows: [["Method", "Success (%)", "Resets"], ["Ours_cut", "91.2 $\\pm$ 1.0", "120"], ["Baseline, fixed", "80.1", "120"]],
    ...extra,
  };
}

function algorithm(extra = {}) {
  return {
    id: "1", caption: "**Yaw cut.** The cut applied at each reset.",
    inputs: ["map $M$"], outputs: ["path $P$"],
    steps: [{ text: "for each cell $c \\in M$" }, { text: "cut at yaw $\\theta_c$", depth: 1 }, { text: "return $P$" }],
    ...extra,
  };
}

function paper(extra = {}) {
  return {
    title: "T", abstract: { summary: "A." }, document_source: "lane-authored",
    sections: [{ heading: "Method", text: "Algorithm 1 states the cut. Table 1 compares the methods and Table S1 lists the resets [k1]." }],
    references: [{ key: "k1", citation: "A. Author. A title. 2026." }],
    tables: [table()], algorithms: [algorithm()],
    ...extra,
  };
}

test("a table and an algorithm are printed in the main text and the text cites them by number", () => {
  const tex = renderVenuePaperTex(paper(), TWO_COLUMN);
  // The packages are loaded only for what the paper prints.
  for (const name of ["booktabs", "algorithm", "algpseudocode"]) assert.match(tex, new RegExp(`\\\\usepackage\\{${name}\\}`));
  assert.doesNotMatch(renderVenuePaperTex(paper({ tables: [], algorithms: [] }), TWO_COLUMN), /booktabs|algpseudocode/);
  // Each cites the float it names; a table the paper does not print stays text.
  assert.match(tex, /Algorithm~\\ref\{alg:1\} states the cut\. Table~\\ref\{tab:1\} compares the methods and Table S1 lists the resets \\cite\{k1\}\./);
  // The table: caption above, numbers set flush right, cells escaped, math kept.
  const block = tex.slice(tex.indexOf("\\setcounter{table}{0}"), tex.indexOf("\\end{table}"));
  assert.match(block, /\\caption\{\\textbf\{Success by method\.\} Rates over 120 resets\.\}\n\\label\{tab:1\}/);
  assert.match(block, /\\begin\{tabular\}\{lrr\}\n\\toprule\nMethod & Success \(\\%\) & Resets \\\\\n\\midrule\nOurs\\_cut & 91\.2 \$\\pm\$ 1\.0 & 120 \\\\\nBaseline, fixed & 80\.1 & 120 \\\\\n\\bottomrule/);
  // The algorithm: inputs, outputs and the nested step.
  const steps = tex.slice(tex.indexOf("\\begin{algorithmic}[1]"), tex.indexOf("\\end{algorithmic}"));
  assert.match(steps, /\\Require map \$M\$\n\\Ensure path \$P\$\n\\State for each cell \$c \\in M\$\n\\State \\hspace\*\{1\\algorithmicindent\}cut at yaw \$\\theta_c\$\n\\State return \$P\$/);
  // Both are floats of the body: the page they print on counts as body.
  assert.equal((tex.match(/RESEARCHLAB-BODY-PAGES/g) || []).length, 3);
  // A table at the text width spans both columns.
  assert.match(renderVenuePaperTex(paper({ tables: [table({ span: "text" })] }), TWO_COLUMN), /\\begin\{table\*\}\[t\]/);
  // Math that reads or writes files is not math: it is printed as text.
  const unsafe = renderVenuePaperTex(paper({ algorithms: [algorithm({ steps: ["a", "b", "c $\\input{secret}$"] })] }), TWO_COLUMN);
  assert.match(unsafe, /\\State c \\\$\\textbackslash\{\}input\\\{secret\\\}\\\$/);
});

test("a table's rows are read from the CSV its generator wrote inside the lane", () => {
  assert.deepEqual(parseCsvGrid("\uFEFFMethod,\"Rate, %\"\r\n\"Ours \"\"cut\"\"\",91.2\n\n"), [["Method", "Rate, %"], ["Ours \"cut\"", "91.2"]]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "main-tables-"));
  const lane = path.join(root, "followup-author-1");
  fs.mkdirSync(path.join(lane, "tables"), { recursive: true });
  fs.writeFileSync(path.join(lane, "tables", "t1.csv"), "Method,Success\nOurs,91.2\nBase,80.1\n");
  fs.writeFileSync(path.join(root, "outside.csv"), "a,b\n1,2\n");
  const resultPath = path.join(lane, "result.json");
  const [read, outside, unnamed] = laneTables(resultPath, [
    { id: "1", csv: "tables/t1.csv", rows: [["typed", "1"]] },
    { id: "2", csv: "../outside.csv" },
    { id: "3", rows: [["a"], ["1"]] },
  ]);
  assert.deepEqual(read.rows, [["Method", "Success"], ["Ours", "91.2"], ["Base", "80.1"]]);
  assert.equal(read.source.path, fs.realpathSync(path.join(lane, "tables", "t1.csv")));
  assert.match(read.source.sha256, /^[0-9a-f]{64}$/);
  assert.match(outside.problem, /is not a file inside the lane that supplied the table/);
  assert.equal(outside.rows, undefined);
  assert.match(unnamed.problem, /names no CSV/);

  // The fold reads the table against the lane that supplied it; a later lane
  // that revises only the text keeps it.
  const entries = [
    { path: resultPath, action_type: "paper_revision", result: { extracted_json: { status: "submitted", manuscript: { tables: [{ id: "1", caption: "**R.** r.", csv: "tables/t1.csv" }], algorithms: [algorithm()] } } } },
    { path: path.join(root, "followup-author-2", "result.json"), action_type: "paper_revision", result: { extracted_json: { status: "submitted", manuscript: { title: "Later" } } } },
  ];
  const { folded } = foldAuthoredResults(entries);
  assert.deepEqual(folded.manuscript.tables[0].rows[1], ["Ours", "91.2"]);
  assert.equal(folded.manuscript.title, "Later");
  const applied = applyAuthoredDocument({ tables_and_figures: [] }, { ...folded, provenance: {} });
  assert.equal(applied.tables.length, 1);
  assert.equal(applied.algorithms.length, 1);
  assert.deepEqual(applied.tables_and_figures, ["Table 1: **R.** r."]);
});

test("a paper without a table or an algorithm, or with one the text does not cite, goes back to the author", () => {
  assert.deepEqual(tableAndAlgorithmReasons(paper()), []);
  // A template paper is not checked; the lanes write the tables.
  assert.deepEqual(tableAndAlgorithmReasons(paper({ document_source: undefined, tables: [], algorithms: [] })), []);
  const none = tableAndAlgorithmReasons(paper({ tables: [], algorithms: [] }));
  assert.equal(none.length, 2);
  assert.match(none[0], /^Section 4 \(Methods\): the paper states its procedure only in prose; .* as Algorithm 1/);
  assert.match(none[1], /^Section 8\.8: the main text has no table; .*\(R20\)/);
  const faults = tableAndAlgorithmReasons(paper({
    sections: [{ heading: "Method", text: "No float is cited." }],
    tables: [
      table({ caption: "Plain caption." }),
      table({ id: "2", rows: [Array.from({ length: 9 }, (_, i) => `c${i}`), ...Array.from({ length: 30 }, () => Array(9).fill("1"))] }),
      { id: "3", caption: "**T.**", problem: "its CSV t3.csv is not a file inside the lane that supplied the table" },
    ],
    algorithms: [algorithm({ steps: ["only one"] })],
  }));
  assert.deepEqual(faults.map((reason) => reason.replace(/;.*$/, "")), [
    "Section 8.8: the caption of Table 1 does not open with a bold title phrase stating what the table shows",
    "Section 8.8: Table 1 is not cited in the text",
    "Section 8.8: Table 2 has 30 rows",
    "Section 8.8: Table 2 has 9 columns, more than one column sets legibly (at most 7",
    "Section 8.8: Table 2 is not cited in the text",
    "Section 8.8: Table 3 is not printed because its CSV t3.csv is not a file inside the lane that supplied the table",
    "Section 4 (Methods): Algorithm 1 states 1 step",
    "Section 4 (Methods): Algorithm 1 is not cited in the text",
  ]);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const { paperAuthorFollowupActions } = require("../src/reporting/document_reviews/requests");
  const rubric = paperRubric(paper({ tables: [], algorithms: [] }));
  const item = rubric.find(({ name }) => name === "tables_and_algorithms");
  assert.deepEqual([item.score, item.blocking, item.reasons.length], [60, true, 2]);
  assert.equal(paperAuthorFollowupActions(rubric).find((action) => action.target_rubric === "tables_and_algorithms").preferred_role, "author");
});

test("a paper with a table and an algorithm compiles on a two-column class", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "main-tables-pdf-"));
  const texPath = path.join(dir, "paper.tex");
  fs.writeFileSync(texPath, renderVenuePaperTex(paper(), TWO_COLUMN));
  const built = buildPaperPdf(texPath);
  if (!built.paper_pdf_build.attempted) return t.skip("pdflatex is not installed");
  assert.equal(built.paper_pdf_build.passed, true, JSON.stringify(built.paper_pdf_build).slice(0, 600));
  assert.equal(built.paper_pdf_build.body_pages, 1);
});
