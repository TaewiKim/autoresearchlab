"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("path");
const os = require("os");
const fs = require("fs");

const { collectAuthoredDocument } = require("../src/reporting/document_artifacts/authored");
const { renderVenuePaperTex } = require("../src/reporting/document_artifacts/venue_tex");
const {
  figureCitationChecks, figureCompositionReasons, uncitedPanels, captionPanelLetters, captionContractProblems, pageLimitReasons,
} = require("../src/reporting/document_reviews/guide_checks");
const { paperFigureRubricFollowupActions, paperAuthorFollowupActions } = require("../src/reporting/document_reviews/requests");
const { buildPaperPdf } = require("../src/reporting/document_artifacts/figures");

// OWNER DECISION 2026-12-03: a main figure is a composite at the full text
// width that answers one question in several panels (writing guide section 8).
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (paper v0215): four
// figures, each set in one column of a two-column class; figures 2 and 3 were
// a single panel lettered "a" and answered the same question; the
// writing-guide reviewer gave all four "yes".

const VENUE = {
  name: "Image-based proceedings", guidelines_url: "https://example.invalid/guidelines",
  checked_on: "2026-12-03", format: { figure_submission: "direct_image_files" },
};
const panel = (letter, shows) => ({ letter, shows });

test("a main figure with fewer than two panels holds the paper and goes to the illustrator", () => {
  const paper = {
    target_venue: VENUE,
    figures: [
      { id: "1", path: "/figs/1.png", question: "what changes", panels: [panel("a", "the instance"), panel("b", "the rates"), panel("c", "the gap")] },
      { id: "gap-distribution", path: "/figs/2.png", panels: [panel("a", "the distribution")] },
      { id: "3", path: "/figs/3.png" },
      { id: "planned", panels: [] },
    ],
  };
  const reasons = figureCompositionReasons(paper);
  // One reason names every figure that is not a composite; a figure with no image is not in the paper yet.
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /^Section 8 \(L1\): figures gap-distribution \(one panel\), 3 \(no panels declared\) are not composites; a main figure answers one question in several lettered panels\./);
  assert.match(reasons[0], /replaces and remove_figure_ids name the ids taken in/);
  assert.doesNotMatch(reasons[0], /planned/);
  assert.match(figureCompositionReasons({ figures: [paper.figures[2]] })[0], /^Section 8 \(L1\): figure 3 \(no panels declared\) is not a composite;/);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const item = paperRubric(paper).find(({ name }) => name === "figure_set_composition");
  assert.equal(item.blocking, true);
  assert.equal(item.score, 50);
  assert.deepEqual(item.illustration_reasons, reasons);
  const actions = paperFigureRubricFollowupActions([item]);
  assert.deepEqual(
    actions.map((action) => [action.preferred_role, action.type, action.target_rubric, action.blocker_reasons.length]),
    [["illustrator", "figure_submission_discipline_followup", "figure_set_composition", 1]],
  );

  // A set of composites holds nothing, and neither does a deck venue's set,
  // which is composed on its slides.
  const composed = { target_venue: VENUE, figures: [paper.figures[0]] };
  const clear = paperRubric(composed).find(({ name }) => name === "figure_set_composition");
  assert.deepEqual([clear.score, clear.blocking, clear.reasons], [100, false, []]);
  assert.deepEqual(paperFigureRubricFollowupActions([clear]), []);
  const deck = { ...paper, target_venue: { ...VENUE, format: { figure_submission: "figure_deck" } } };
  assert.equal(paperRubric(deck).find(({ name }) => name === "figure_set_composition").blocking, false);
});

function texLab() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "figure-composition-"));
  const image = (name) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "png");
    return file;
  };
  return { dir, image };
}

test("a composite spans the text width, and the text cites its panels by letter", () => {
  const { image } = texLab();
  const paper = {
    title: "T",
    abstract: { summary: "A." },
    sections: [{
      heading: "Results",
      text: "Figure 1a draws the instance and Figure 1b the rates. Figure 2 shows the control, and Figure gap-distribution the spread."
        + " Figure yaw-case(b) gives the errors. Figure 3 and Figure 9c stay as written.",
    }],
    figures: [
      { id: "1", path: image("one.png"), caption: "**Headline.** (a) Instance.", span: "text", replaces: ["gap-distribution", "2"] },
      { id: "2", path: image("two.png"), caption: "Control.", span: "column" },
      { id: "yaw-case", path: image("three.png"), caption: "Case." },
    ],
    references: [],
  };
  const tex = renderVenuePaperTex(paper, { documentclass: "\\documentclass[conference]{IEEEtran}", preamble: [] });
  // The composite is a two-column float at the text width; the others stay in the column.
  assert.match(tex, /\\setcounter\{figure\}\{0\}\n\\begin\{figure\*\}\[t\]\n\\centering\n\\includegraphics\[width=\\textwidth\]\{[^}]*one\.png\}\n\\caption\{\\textbf\{Headline\.\} \(a\) Instance\.\}\n\\label\{fig:1\}\n\\end\{figure\*\}/);
  assert.equal(tex.match(/\\begin\{figure\}\[t\]\n\\centering\n\\includegraphics\[width=\\linewidth\]/g).length, 2);
  assert.equal(tex.match(/\\end\{figure\}/g).length, 2);
  // A panel citation keeps its letter behind the figure's number.
  assert.ok(tex.includes("Figure~\\ref{fig:1}a draws the instance and Figure~\\ref{fig:1}b the rates."));
  // A figure's own id wins over an id another figure says it took in.
  assert.ok(tex.includes("Figure~\\ref{fig:2} shows the control"));
  // A figure folded into the composite is found there until the text is revised.
  assert.ok(tex.includes("Figure~\\ref{fig:1} the spread"));
  assert.ok(tex.includes("Figure~\\ref{fig:yaw-case}(b) gives the errors"));
  // The third figure is cited by its position; a figure that does not exist stays text.
  assert.ok(tex.includes("Figure~\\ref{fig:yaw-case} and Figure 9c stay as written."));
});

test("a figure is printed where the text first cites it, under its number in the figure list", () => {
  // MEASURED ON cycle-a-20260919, 2026-12-03 (paper v0215): every
  // float followed the last section, so three pages of text carried no figure
  // and all four figures filled page four.
  const { image } = texLab();
  const paper = {
    title: "T",
    abstract: { summary: "A." },
    sections: [
      { heading: "Introduction", text: "The problem.\n\nFigure 2a shows the case first." },
      { heading: "Results", text: "Figure 1 gives the rates, and Figure 2b the errors.\n\nNothing cites the third." },
    ],
    figures: [
      { id: "1", path: image("one.png"), caption: "Rates.", span: "text" },
      { id: "2", path: image("two.png"), caption: "Case.", span: "text" },
      { id: "3", path: image("three.png"), caption: "Spare." },
    ],
    references: [{ key: "a", citation: "A. Author. A paper. 2026." }],
  };
  const tex = renderVenuePaperTex(paper, { documentclass: "\\documentclass[conference]{IEEEtran}", preamble: [] });
  const at = (text) => {
    const index = tex.indexOf(text);
    assert.ok(index >= 0, text);
    return index;
  };
  const order = [
    "The problem.",
    "\\setcounter{figure}{1}\n\\begin{figure*}[t]", "\\label{fig:2}",
    "Figure~\\ref{fig:2}a shows the case first.",
    "\\section{Results}",
    "\\setcounter{figure}{0}\n\\begin{figure*}[t]", "\\label{fig:1}",
    "Figure~\\ref{fig:1} gives the rates, and Figure~\\ref{fig:2}b the errors.",
    "Nothing cites the third.",
    // A figure no paragraph cites is still printed, after the text and before the references.
    "\\setcounter{figure}{2}\n\\begin{figure}[t]", "\\label{fig:3}",
    "\n\\nobreak\\write16{RESEARCHLAB-BODY-PAGES=",
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Each figure is written once.
  assert.equal(tex.match(/\\begin\{figure\*?\}/g).length, 3);
});

test("a sentence that cites a panel cites its figure", () => {
  const cited = (text, figures) => figureCitationChecks({ sections: [{ text }], figures }).map((row) => row.passed);
  const figures = [{ id: "1", path: "/a.png" }, { id: "yaw-case", path: "/b.png" }, { id: "fig-3", path: "/c.png" }];
  assert.deepEqual(cited("Figure 1b shows the rates.", figures), [true, false, false]);
  assert.deepEqual(cited("Figure 12 shows the rates, and Figure 1ab is a typo.", figures), [false, false, false]);
  assert.deepEqual(cited("Figure 2a shows the case, as does fig-3c.", figures), [false, true, true]);
  // A panel letter is read only behind a number: another word is not a citation.
  assert.deepEqual(cited("The yaw-cases differ.", figures), [false, false, false]);
});

test("the published figure record keeps how the illustrator composed it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "figure-record-"));
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: "selected" }));
  const dir = path.join(root, "lanes", "cyc", "followup-illustrator-1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "prompt.txt"), "... set inventory_complete to true only when ...");
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: "paper_figure_full_set" }));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: {
    status: "submitted",
    inventory_complete: true,
    figures: [
      {
        id: "1", path: "/figs/1.png", caption: "c", question: " what changes at the cut ", span: "TEXT", replaces: ["2", 3, ""],
        panels: [
          { letter: "a", shows: "the instance", kind: "schematic", axes: { x: "x (m)", y: "y (m)" }, source_tables: ["/t.csv"] },
          { letter: "b", shows: "the rates" }, "c", null,
        ],
      },
      { id: "old", path: "/figs/old.png", caption: "o", span: "poster", panels: "three" },
    ],
  } }));
  const [composite, plain] = collectAuthoredDocument({ root, cycleId: "cyc" }).figures;
  assert.equal(composite.question, "what changes at the cut");
  assert.equal(composite.span, "text");
  assert.deepEqual(composite.replaces, ["2", "3"]);
  assert.deepEqual(composite.panels, [
    { letter: "a", shows: "the instance", kind: "schematic", axes: { x: "x (m)", y: "y (m)" } },
    { letter: "b", shows: "the rates" },
  ]);
  // A figure drawn before the contract asked is recorded as it was: no empty fields.
  for (const key of ["question", "span", "panels", "replaces"]) assert.equal(key in plain, false, key);
});

// The guide's layout checks fail the build (section 8.7). The harness ships
// them as drivers/figures/figure_kit.py, and the paper review reads the
// manifest the kit writes beside an image it checked.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-216):
// the lane wrote its own layout helper in a 19-minute lane and reported its own
// layout_check as zeros; nothing the harness read was measured by anything else.
const { figureBuildReasons, figureBuild } = require("../src/reporting/document_reviews/figure_build");
const { writeFigureManifest } = require("./helpers/figure_manifest");

test("a figure the kit did not build, or whose image changed after its checks, holds the paper", () => {
  const { image } = texLab();
  const built = image("built.png");
  writeFigureManifest(built, { panels: 3 });
  const changed = image("changed.png");
  writeFigureManifest(changed);
  fs.writeFileSync(changed, "another image");
  const loose = image("loose.png");
  const spare = image("spare.png");
  writeFigureManifest(spare, { supplementary: true });
  // A row or column shrunk to a sliver takes a panel past the two-cell span
  // (section 8.3, L1): followup-illustrator-218 gave a third row 0.11 of 1.11.
  const thin = image("thin.png");
  writeFigureManifest(thin, { rowRatios: [1.11, 0.93, 0.11] });
  assert.equal(figureBuild({ path: thin }).problem, "a grid row or column under half the largest");
  writeFigureManifest(thin, { colRatios: [0.87, 0.87, 2.2] });
  assert.equal(figureBuild({ path: thin }).problem, "a grid row or column under half the largest");
  writeFigureManifest(thin, { rowRatios: [1.14, 0.89, 0.89], colRatios: [1, 1, 2] });
  assert.equal(figureBuild({ path: thin }).problem, undefined);
  const paper = {
    target_venue: VENUE,
    figures: [
      // The kit's panels count, whatever the record declares.
      { id: "1", path: built },
      { id: "2", path: changed, panels: [panel("a", "x"), panel("b", "y")] },
      { id: "3", path: loose, panels: [panel("a", "x"), panel("b", "y")] },
      { id: "4", path: spare, panels: [panel("a", "x"), panel("b", "y")] },
      { id: "planned" },
    ],
  };
  assert.equal(figureBuild(paper.figures[0]).manifest.panels.length, 3);
  assert.deepEqual(figureCompositionReasons({ figures: [paper.figures[0]] }), []);
  const reasons = figureBuildReasons(paper);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /^Section 8\.7: figures 2 \(image changed after its checks ran\), 3 \(no manifest\), 4 \(built as a supplementary figure\) are not checked builds of the figure kit; draw each with drivers\/figures\/figure_kit\.py/);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const item = paperRubric(paper).find(({ name }) => name === "figure_build_checks");
  assert.deepEqual([item.blocking, item.score, item.illustration_reasons], [true, 25, reasons]);
  assert.deepEqual(
    paperFigureRubricFollowupActions([item]).map((action) => [action.preferred_role, action.target_rubric]),
    [["illustrator", "figure_build_checks"]],
  );
  const clear = paperRubric({ target_venue: VENUE, figures: [paper.figures[0]] }).find(({ name }) => name === "figure_build_checks");
  assert.deepEqual([clear.blocking, clear.score, clear.reasons], [false, 100, []]);
  const deck = { ...paper, target_venue: { ...VENUE, format: { figure_submission: "figure_deck" } } };
  assert.equal(paperRubric(deck).find(({ name }) => name === "figure_build_checks").blocking, false);

  // The record keeps where the manifest is.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "figure-manifest-"));
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state", "cyc-lab-director-hypothesis.json"), JSON.stringify({ status: "selected" }));
  const dir = path.join(root, "lanes", "cyc", "followup-illustrator-1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "prompt.txt"), "... set inventory_complete to true only when ...");
  fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({ action_type: "paper_figure_full_set" }));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ extracted_json: {
    status: "submitted", inventory_complete: true,
    figures: [{ id: "1", path: built, caption: "c", manifest: ` ${built.replace(/\.png$/, ".manifest.json")} ` }],
  } }));
  const [recorded] = collectAuthoredDocument({ root, cycleId: "cyc" }).figures;
  assert.equal(recorded.manifest, built.replace(/\.png$/, ".manifest.json"));
});

test("every check of the figure kit fires on a figure that breaks it", (t) => {
  const { spawnSync } = require("child_process");
  const kit = path.join(__dirname, "..", "drivers", "figures", "figure_kit.py");
  const python = [process.env.RESEARCHLAB_FIGURE_PYTHON, "/opt/envs/research/bin/python", "python3", "python"]
    .filter(Boolean)
    .find((candidate) => spawnSync(candidate, ["-c", "import matplotlib, numpy"], { stdio: "ignore" }).status === 0);
  if (!python) return t.skip("no Python with matplotlib on this host");
  // Run from the kit's own directory: a stray module beside the caller must not shadow the standard library.
  const run = spawnSync(python, [kit, "self-test"], { cwd: path.dirname(kit), encoding: "utf8", timeout: 240000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /"failures": 0\}/);
});

test("every panel of a composite is cited in the text at the sentence it supports", () => {
  // Writing guide section 8.8 and the author's part: "The author cites every
  // panel at the sentence it supports."
  const { image } = texLab();
  const panels = (letters) => [...letters].map((letter) => panel(letter, `quantity ${letter}`));
  const paper = (text) => ({
    target_venue: VENUE,
    sections: [{ heading: "Results", text }],
    figures: [
      { id: "1", path: image("one.png"), panels: panels("abcd") },
      { id: "2", path: image("two.png"), panels: panels("abc") },
      { id: "yaw-case", path: image("three.png"), panels: panels("ab") },
      { id: "planned", panels: panels("ab") },
    ],
  });
  const missing = (text) => uncitedPanels(paper(text)).map((row) => `${row.figure_number}:${row.panels.join("")}`);
  assert.deepEqual(missing("Nothing is cited."), ["1:abcd", "2:abc", "3:ab"]);
  assert.deepEqual(missing("Figure 1a shows the instance and Fig. 1(b) the rates. Figure 2 shows the control."), ["1:cd", "2:abc", "3:ab"]);
  // Lists, ranges and a second figure in the same citation.
  assert.deepEqual(missing("Figure 1a–c and 1d agree, as do Figures 2a, b and 3b. Figure 2c and the table differ."), ["3:a"]);
  assert.deepEqual(missing("Figure 1a-d, Figure 2a to c and Figure 3a and b are cited."), []);
  // Another word after the number is not a panel letter, and neither is a letter of another figure.
  assert.deepEqual(missing("Figure 1 a comparison. Figure 2a–c. Figure 3ab. Figure 4a and b."), ["1:abcd", "3:ab"]);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const rubric = paperRubric(paper("Figure 1a-d, Figure 2a and Figure 3a and b are cited."));
  const item = rubric.find(({ name }) => name === "figure_captions_and_panel_citations");
  assert.ok(item.reasons.includes('Section 8.8: Figure 2 panels b, c are not cited in the text; every panel is cited at the sentence it supports ("Figure 2b")'));
  assert.equal(item.blocking, true);
  // The citation is the author's to write: the finding is an action of the
  // author's round, and the illustrator is not asked to redraw for it.
  // Counted in figures_cited_and_reproducible, the finding holds the figure
  // gate and no lane is asked to clear it.
  const asked = paperAuthorFollowupActions(rubric).find((action) => action.target_rubric === "figure_captions_and_panel_citations");
  assert.equal(asked.preferred_role, "author");
  assert.ok(asked.blocker_reasons.some((reason) => reason.startsWith("Section 8.8: Figure 2 panels b, c")));
  assert.ok(!paperFigureRubricFollowupActions(rubric).some((action) => action.blocker_reasons.some((reason) => /not cited in the text/.test(reason))));
  const cited = rubric.find(({ name }) => name === "figures_cited_and_reproducible");
  assert.ok(!cited.reasons.some((reason) => /panels b, c/.test(reason)));
});

test("a caption opens with a bold title phrase and describes every panel by its letter", () => {
  // Writing guide section 8.8, the caption contract.
  const letters = (caption) => [...captionPanelLetters(caption)].sort().join("");
  // The article "a" is followed by a word; a panel letter by punctuation.
  assert.equal(letters("**The cut changes the gap.** a, Recorded reset with a simultaneous interval. b, Terminal error. c, Counts per cut, with a 95% interval."), "abc");
  assert.equal(letters("**The cut changes the gap.** (a) Instance at a fixed start. (b-d) Rates at a cut."), "abcd");
  assert.equal(letters("**The cut changes the gap.** **a**, Schematic of a reset. **b** | Comparison. Panels c and d show a rate; panel e shows it."), "abcde");
  assert.equal(letters("**The cut changes the gap.** A, Schematic. B, Comparison. C\u2013E, Rates."), "abcde");
  assert.equal(letters("Comparison of a method and a baseline at a threshold, with a rate (95% interval)."), "");

  const { image } = texLab();
  const panels = (count) => [..."abcdef".slice(0, count)].map((letter) => panel(letter, `quantity ${letter}`));
  const filler = Array(12).fill("Bars are simultaneous 95% intervals over the fit pairs.").join(" ");
  const paper = {
    target_venue: VENUE,
    sections: [{ heading: "Results", text: "Figure 1a-c, Figure 2a and b, Figure 3a and b and Figure 4a and b are cited." }],
    figures: [
      { id: "1", path: image("one.png"), panels: panels(3), caption: `**The cut changes the gap.** a, Schematic of the reset. b, Comparison of the errors. c, Counts per cut. ${filler}` },
      { id: "2", path: image("two.png"), panels: panels(2), caption: `Comparison of rates. a, Rates per cut. ${filler}` },
      { id: "3", path: image("three.png"), panels: panels(2), caption: "**Rates agree.** a, Rates per cut. b, Rates per recipe." },
      { id: "4", path: image("four.png"), panels: panels(2), caption: `**Rates agree.** a, Rates per cut. b, Rates per recipe. ${filler} ${filler} ${filler}` },
      // One panel is the composition check's finding, and a planned figure is not in the paper yet.
      { id: "5", path: image("five.png"), panels: panels(1), caption: "Rates." },
      { id: "planned", panels: panels(2), caption: "Rates." },
    ],
  };
  assert.deepEqual(captionContractProblems(paper), [
    { figure_number: 2, problems: ["no bold title phrase", "panel b not described"] },
    { figure_number: 3, problems: ["10 words"] },
    { figure_number: 4, problems: ["334 words"] },
  ]);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const rubric = paperRubric(paper);
  const item = rubric.find(({ name }) => name === "figure_captions_and_panel_citations");
  assert.deepEqual(item.reasons, [
    "Section 8.8 (caption contract): Figure 2 (no bold title phrase; panel b not described), Figure 3 (10 words), Figure 4 (334 words);"
    + ' a caption opens with a bold title phrase ("**...**"), describes every panel by its letter ("a, Schematic of ...") and runs about 80 to 150 words',
  ]);
  assert.deepEqual([item.score, item.blocking], [70, true]);
  // The author revises a caption (figure_caption_revisions).
  assert.equal(paperAuthorFollowupActions(rubric).find((action) => action.target_rubric === item.name).preferred_role, "author");

  const kept = { ...paper, figures: [paper.figures[0]], sections: [{ heading: "Results", text: "Figure 1a-c is cited." }] };
  const clear = paperRubric(kept).find(({ name }) => name === "figure_captions_and_panel_citations");
  assert.deepEqual([clear.score, clear.blocking, clear.reasons], [100, false, []]);
  // A deck venue's captions sit on its slides.
  const deck = { ...paper, target_venue: { ...VENUE, format: { figure_submission: "figure_deck" } } };
  assert.equal(paperRubric(deck).find(({ name }) => name === "figure_captions_and_panel_citations").blocking, false);
});

test("the body of the compiled paper ends within the venue's page limit", (t) => {
  // Writing guide section 8.8 (Space) and section 10 step 3.
  const build = (body, extra = {}) => ({ attempted: true, passed: true, pages: body + 1, body_pages: body, floats_too_large: 0, ...extra });
  const paper = (format, pdf) => ({ target_venue: { ...VENUE, format: { ...VENUE.format, ...format } }, paper_pdf_build: pdf });
  assert.deepEqual(pageLimitReasons(paper({ length_limit: "8 pages excluding references", body_page_limit: 8 }, build(8))), []);
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 8 }, build(9))), [
    "Section 8.8 (Space): the body of the compiled paper ends on page 9 and the venue allows 8;"
    + " recover the space first from prose that duplicates a panel, then from captions",
  ]);
  // A limit the author recorded only as text is asked for as a number.
  assert.match(pageLimitReasons(paper({ length_limit: "Stage 2 permits up to 8 pages excluding references." }, build(5)))[0],
    /^Section 8\.8 \(Space\): the venue's length limit is recorded only as text; state target_venue\.format\.body_page_limit, .* \(its body ends on page 5\)/);
  // No stated limit, a venue without one, and a paper that did not compile have nothing to compare.
  assert.deepEqual(pageLimitReasons(paper({}, build(5))), []);
  assert.deepEqual(pageLimitReasons(paper({ length_limit: "none", body_page_limit: null }, build(5))), []);
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 4 }, { attempted: true, passed: false })), []);
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 4 }, undefined)), []);
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 8 }, build(7, { floats_too_large: 2 }))), [
    "Section 8.8 (Space): 2 floats are taller than the page in the compiled paper; a figure and its caption fit on one page",
  ]);

  const { paperRubric } = require("../src/reporting/document_reviews");
  // OWNER DECISION 2026-12-04: a paper has no blank space.
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 8 }, build(7, { blank_space: [] }))), []);
  const blank = pageLimitReasons(paper({ body_page_limit: 8 }, build(7, { blank_space: [{ page: 5, column: "right", blank_fraction: 0.62 }] })));
  assert.equal(blank.length, 1);
  assert.match(blank[0], /^Section 8\.8 \(Space\): page 5 of the compiled paper leaves 62% of its right column empty; a paper has no blank space before its last page/);
  // OWNER DECISION 2026-12-04: a paper uses the space its venue gives it.
  // One page short of the limit is a finished paper; two pages short leaves
  // out evidence the venue had room for, and the reason says what is missing.
  assert.deepEqual(pageLimitReasons(paper({ body_page_limit: 8 }, build(7))), []);
  const short = pageLimitReasons({
    ...paper({ body_page_limit: 8 }, build(5)),
    supplementary_material: [{ id: "S1", kind: "table" }, { id: "S2", kind: "protocol" }],
  });
  assert.equal(short.length, 1);
  assert.match(short[0], /^Section 8\.8 \(Space\): the body of the compiled paper ends on page 5 and the venue allows 8; .*as an algorithm \(the paper has none\), print the values the text compares in a table \(the paper has none\), .*supplement \(S1, S2\), .*never pad/);
  const rubric = paperRubric(paper({ body_page_limit: 8 }, build(9)));
  const item = rubric.find(({ name }) => name === "venue_page_limit");
  assert.deepEqual([item.score, item.blocking, item.reasons.length], [80, true, 1]);
  assert.equal(paperAuthorFollowupActions(rubric).find((action) => action.target_rubric === "venue_page_limit").preferred_role, "author");
  assert.equal(paperRubric(paper({ body_page_limit: 8 }, build(8))).find(({ name }) => name === "venue_page_limit").blocking, false);

  // The renderer reports where the body ends, and the build reads it.
  const { dir, image } = texLab();
  const tex = renderVenuePaperTex({
    target_venue: VENUE, title: "T",
    sections: [{ heading: "Results", text: "Figure 1 shows the rate [ref-1]." }],
    figures: [{ id: "1", path: image("one.png"), caption: "Rates." }],
    references: [{ id: "ref-1", citation: "A. Author. A title. 2026." }],
  }, { documentclass: "\\documentclass{article}", preamble: [] });
  // OWNER DECISION 2026-12-04: no blank space; the references follow the text.
  assert.match(tex, /\n\\nobreak\\write16\{RESEARCHLAB-BODY-PAGES=\\the\\value\{page\}\.\}\n\\begin\{thebibliography\}/);
  assert.doesNotMatch(tex, /\\clearpage|\\newpage/);
  const texPath = path.join(dir, "paper.tex");
  fs.writeFileSync(texPath, [
    "\\documentclass{article}", "\\begin{document}", "One.\\newpage Two.\\newpage Three.",
    // The references follow the text on its last page; a float that LaTeX
    // sets on a later page than the end of the text still counts as body.
    "\\nobreak\\write16{RESEARCHLAB-BODY-PAGES=\\the\\value{page}.}",
    "\\begin{thebibliography}{9}\\bibitem{a} A. Author. A title. 2026.\\end{thebibliography}", "\\end{document}", "",
  ].join("\n"));
  const built = buildPaperPdf(texPath);
  if (!built.paper_pdf_build.attempted) return t.skip("pdflatex is not installed");
  assert.equal(built.paper_pdf_build.passed, true);
  assert.deepEqual(
    [built.paper_pdf_build.pages, built.paper_pdf_build.body_pages, built.paper_pdf_build.floats_too_large],
    [3, 3, 0],
  );
  // Each of the first two pages holds one word: both are reported, and the
  // last page is not measured. (The pages are read only where poppler is.)
  if (built.paper_pdf_build.blank_space) {
    assert.deepEqual(built.paper_pdf_build.blank_space.map((blank) => blank.page).filter((page, at, all) => all.indexOf(page) === at), [1, 2]);
    assert.ok(built.paper_pdf_build.blank_space.every((blank) => blank.blank_fraction > 0.8));
  }
  // A float page after the end of the text is a page of the body.
  fs.writeFileSync(texPath, [
    "\\documentclass{article}", "\\begin{document}", "One.\\newpage Two.",
    "\\begin{figure}[p]A float.\\write16{RESEARCHLAB-BODY-PAGES=\\the\\value{page}.}\\end{figure}",
    "\\nobreak\\write16{RESEARCHLAB-BODY-PAGES=\\the\\value{page}.}",
    "\\begin{thebibliography}{9}\\bibitem{a} A. Author. A title. 2026.\\end{thebibliography}", "\\end{document}", "",
  ].join("\n"));
  const floated = buildPaperPdf(texPath).paper_pdf_build;
  assert.deepEqual([floated.pages, floated.body_pages], [3, 3]);
});

// OWNER DECISION 2026-12-04: a paper has no blank space. MEASURED ON
// cycle-a-20260919, 2026-12-03: page 5 of the 20:47 render held two
// lines of text above an empty page.
test("the pages of the compiled paper are read for blank space", () => {
  const { blankSpaceOfPages } = require("../src/reporting/document_artifacts/page_blank");
  const [width, height] = [300, 400];
  // A page of two columns of text lines; `rows` gives each column's last line.
  const page = ({ left = 380, right = 380, wide = null } = {}) => {
    const data = Buffer.alloc(width * height, 255);
    const line = (y, x0, x1) => data.fill(0, y * width + x0, y * width + x1 + 1);
    for (let y = 20; y <= 380; y += 4) {
      if (wide && y >= wide[0] && y <= wide[1]) {
        line(y, 20, 279);
        continue;
      }
      if (y <= left) line(y, 20, 145);
      if (y <= right) line(y, 155, 279);
    }
    return { width, height, data };
  };
  // Full pages, and a short last page: nothing to report.
  assert.deepEqual(blankSpaceOfPages([page(), page(), page({ left: 60, right: 0 })]), []);
  // A figure across both columns above full columns of text is a full page.
  assert.deepEqual(blankSpaceOfPages([page({ wide: [20, 120] }), page()]), []);
  // The 20:47 render: two lines in the left column of a page before the last.
  assert.deepEqual(blankSpaceOfPages([page(), page({ left: 24, right: 0 }), page()]), [
    { page: 2, column: "left", blank_fraction: 0.99 },
    { page: 2, column: "right", blank_fraction: 1 },
  ]);
  // A column that stops two thirds of the way down.
  assert.deepEqual(blankSpaceOfPages([page({ right: 250 }), page()]), [{ page: 1, column: "right", blank_fraction: 0.37 }]);
  // The space around a heading or a float is spacing.
  const spaced = page();
  spaced.data.fill(255, 200 * width, 222 * width);
  assert.deepEqual(blankSpaceOfPages([spaced, page()]), []);
  // One page, or a page that could not be read: nothing is claimed.
  assert.deepEqual(blankSpaceOfPages([page({ left: 24, right: 0 })]), []);
  assert.deepEqual(blankSpaceOfPages([null, page()]), []);
});

// OWNER DECISION 2026-12-03: the figures are held to the level of a selective
// venue, and no reference look is supplied, because venues and fields differ.
// The harness defines the bar and the method (docs/presentation-standard.md);
// each paper derives its own style sheet from its venue and field.
test("a figure is drawn with the paper's style sheet, and a set with one", () => {
  const { figureBuild, mixedStyleReasons, figureBuildReasons } = require("../src/reporting/document_reviews/figure_build");
  const { image } = texLab();
  const styled = image("styled.png");
  writeFigureManifest(styled);
  assert.equal(figureBuild({ path: styled }).problem, undefined);
  // followup-illustrator-218: the plotting library's typeface and the kit's one palette.
  const fallback = image("fallback.png");
  writeFigureManifest(fallback, { style: { declared: false, type_family: "DejaVu Sans" } });
  assert.equal(figureBuild({ path: fallback }).problem, "drawn without the paper's style sheet");
  const earlierKit = image("earlier.png");
  writeFigureManifest(earlierKit, { style: null });
  assert.equal(figureBuild({ path: earlierKit }).problem, "drawn without the paper's style sheet");
  assert.match(figureBuildReasons({ figures: [{ id: "2", path: fallback }] })[0],
    /^Section 8\.7: figure 2 \(drawn without the paper's style sheet\) is not a checked build of the figure kit; draw each with drivers\/figures\/figure_kit\.py after use_style\(\) has set the paper's style sheet/);

  const other = image("other.png");
  writeFigureManifest(other, { style: { declared: true, type_family: "Inter", sha256: "b".repeat(64) } });
  const third = image("third.png");
  writeFigureManifest(third);
  assert.deepEqual(mixedStyleReasons({ figures: [{ id: "1", path: styled }, { id: "3", path: third }] }), []);
  assert.deepEqual(mixedStyleReasons({ figures: [{ id: "1", path: styled }, { id: "2", path: other }, { id: "3", path: third }] }), [
    "Presentation standard, section 1: the figures were built with 2 different style sheets (1, 3 | 2);"
    + " one paper has one style sheet, and every figure is rebuilt with it",
  ]);

  // MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-222):
  // the same sheet, copied into the revision's directory, had another digest,
  // because the digest covered the path of the file.
  const sheet = { declared: true, type_family: "Liberation Serif", sizes_pt: { tick: 7, axis_label: 8 } };
  const kept = image("kept.png");
  writeFigureManifest(kept, { style: { ...sheet, source: "/lanes/illustrator-221/style.json", sha256: "c".repeat(64) } });
  const redrawn = image("redrawn.png");
  writeFigureManifest(redrawn, {
    style: { sizes_pt: { axis_label: 8, tick: 7 }, type_family: "Liberation Serif", declared: true,
      source: "/lanes/illustrator-222/reproduction/figures/style.json", sha256: "d".repeat(64) },
  });
  assert.deepEqual(mixedStyleReasons({ figures: [{ id: "1", path: redrawn }, { id: "2", path: kept }] }), []);
  const resized = image("resized.png");
  writeFigureManifest(resized, { style: { ...sheet, sizes_pt: { tick: 6, axis_label: 8 }, sha256: "c".repeat(64) } });
  assert.match(mixedStyleReasons({ figures: [{ id: "1", path: resized }, { id: "2", path: kept }] })[0],
    /2 different style sheets \(1 \| 2\)/);
});

test("a fix to the figure kit does not make a built figure's inputs differ", () => {
  // MEASURED ON cycle-a-20260919, 2026-12-03 17:31 UTC: the manifests
  // of Figures 1 to 3 named the kit by its sha256, the kit changed by four
  // lines, and each figure's source was "missing or differs".
  const { figureSourceInputs } = require("../src/reporting/figure_sources");
  const { dir, image } = texLab();
  const kit = path.resolve(__dirname, "..", "drivers", "figures", "figure_kit.py");
  const table = path.join(dir, "fits.csv");
  fs.writeFileSync(table, ["fit,gap", "1,0.5", ""].join(String.fromCharCode(10)));
  const built = image("built.png");
  const manifestPath = writeFigureManifest(built);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.sources = [{ path: kit, sha256: "e".repeat(64) }, { path: table, sha256: "f".repeat(64) }];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const inputs = figureSourceInputs({ id: "1", path: built, source_tables: [kit, table] }, { root: dir, cycleId: "c" });
  // The kit is read as it is; a table of the study is still held to its bytes.
  assert.deepEqual(inputs, [{ file: kit, original: kit }, { file: table, original: table, sha256: "f".repeat(64) }]);
});

test("a plot panel shows more than a sentence carries, as the kit counted it on the render", () => {
  const { figureBuild, figureBuildReasons, panelEvidence } = require("../src/reporting/document_reviews/figure_build");
  const { image } = texLab();
  const shown = image("shown.png");
  writeFigureManifest(shown, { values: [46, 12] });
  assert.equal(figureBuild({ path: shown }).problem, undefined);
  assert.deepEqual(panelEvidence({ path: shown }), [
    { letter: "a", kind: "plot", shows: "quantity 1", values: 46, printed_numbers: 1, area_in2: 4.1 },
    { letter: "b", kind: "plot", shows: "quantity 2", values: 12, printed_numbers: 1, area_in2: 4.1 },
  ]);
  // followup-illustrator-219, Figure 1: two pooled rates per frame and one interval per frame.
  const sparse = image("sparse.png");
  writeFigureManifest(sparse, { panels: 3, values: [98, 6, 9] });
  assert.equal(figureBuild({ path: sparse }).problem,
    "panel b shows 6, panel c shows 9: a plot panel shows at least 12 values, 4 in each repeated frame");
  assert.equal(panelEvidence({ path: sparse }), null);
  // A figure an earlier kit built was never counted.
  const earlier = image("uncounted.png");
  writeFigureManifest(earlier, { values: null });
  assert.equal(figureBuild({ path: earlier }).problem, "built before the kit counted what each panel shows");
  // OWNER DECISION 2026-12-04: every frame lies on the lines of the grid. A
  // figure a kit before version 5 built was never measured for it.
  const unaligned = image("unaligned.png");
  writeFigureManifest(unaligned, { aligned: false });
  assert.equal(figureBuild({ path: unaligned }).problem, "built before the kit held every frame to the lines of the grid (kit version 5)");
  assert.match(figureBuildReasons({ figures: [{ id: "2", path: unaligned }] })[0],
    /^Section 8\.7: figure 2 \(built before the kit held every frame to the lines of the grid \(kit version 5\)\) is not a checked build .* the x axes of frames side by side and the y axes of frames one above the other lie on one line/);
  assert.match(figureBuildReasons({ figures: [{ id: "1", path: sparse }] })[0],
    /^Section 8\.7: figure 1 \(panel b shows 6, panel c shows 9: .*\) is not a checked build of the figure kit; .* a plot panel shows at least 12 values - the units behind a summary/);

  // A drawn panel is judged by eye, and a repeated frame holds four values or more.
  const manifestPath = writeFigureManifest(image("frames.png"), { values: [5, 12] });
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.panels[0].kind = "schematic";
  Object.assign(manifest.panels[1], { facets: 4, evidence: { values: 12, frames: [3, 3, 3, 3], printed_numbers: 0, area_in2: 6 } });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.equal(figureBuild({ path: manifest.image.path }).problem,
    "panel b shows 3 in a frame: a plot panel shows at least 12 values, 4 in each repeated frame");
});

test("each figure is designed against alternatives and critiqued on its render before it is finished", () => {
  const { figureDesignReasons } = require("../src/reporting/document_reviews/figure_design");
  const { DESIGNED_SET, DESIGNED_FIGURE } = require("./helpers/figure_manifest");
  const { image } = texLab();
  const built = (name) => {
    const file = image(name);
    writeFigureManifest(file);
    return file;
  };
  const figure = (id, extra = {}) => ({ id, path: built(`${id}.png`), panels: [panel("a", "x"), panel("b", "y")], ...DESIGNED_FIGURE, ...extra });
  const designed = { target_venue: VENUE, ...DESIGNED_SET, figures: [figure("1"), figure("2")] };
  assert.deepEqual(figureDesignReasons(designed), []);
  // A figure with no image is not in the paper yet, and a paper without figures has nothing to design.
  assert.deepEqual(figureDesignReasons({ ...designed, figures: [figure("1"), { id: "planned" }] }), []);
  assert.deepEqual(figureDesignReasons({ target_venue: VENUE, figures: [] }), []);

  // followup-illustrator-218 returned figures and nothing of how they were arrived at.
  const { design_brief: brief, critique_rounds: rounds } = DESIGNED_FIGURE;
  const undesigned = {
    target_venue: VENUE,
    figures: [
      figure("1", { design_brief: null, critique_rounds: [] }),
      figure("2", { design_brief: { ...brief, candidates: brief.candidates.slice(0, 1) }, critique_rounds: rounds.slice(0, 1) }),
      // Its own last look left two dimensions under the bar and said nothing of why.
      figure("3", { critique_rounds: [rounds[0], { ...rounds[1], scores: { ...rounds[1].scores, F4: 2, F8: 3 } }] }),
      figure("4", { critique_rounds: [rounds[0], { ...rounds[1], scores: { ...rounds[1].scores, F8: 3 } }],
        below_bar: "F8: the cycle holds no render of the robot, only its joint traces" }),
    ],
  };
  assert.deepEqual(figureDesignReasons(undesigned), [
    "Presentation standard, section 1: the figure set has no venue figure profile (the venue's author and artwork instructions: widths, type, panel labels, colour)"
    + " and no paper style sheet (type family, sizes, strokes, palette with the meaning of each colour, panel-label format);"
    + " calibrate to the venue and the field first, fix one style sheet for the paper and return both (venue_figure_profile, style_sheet)",
    "Presentation standard, section 4.1: figures 1 (no message; 0 candidate designs; no chosen design; 0 critique rounds),"
    + " 2 (1 candidate design; 1 critique round), 3 (F4, F8 left under 4 with no reason) were not designed and critiqued;"
    + " each figure has a design brief (its message, the evidence, the reader's questions, at least 3 candidate designs and the one chosen)"
    + " written before it is plotted, and at least 2 critique rounds on its render at printed size, each scored F1 to F9",
  ]);
  // The venue was read and the field could not be reached: said, it is not a gap.
  const unreached = { ...designed, venue_figure_profile: { instructions_read: ["author kit"], not_reached: "no recent paper of the venue could be opened; relied on its author kit" } };
  assert.deepEqual(figureDesignReasons(unreached), []);
  assert.match(figureDesignReasons({ ...designed, venue_figure_profile: { instructions_read: ["author kit"] } })[0], /has no field idiom \(what a reader of the venue expects/);

  const { paperRubric } = require("../src/reporting/document_reviews");
  const item = paperRubric(undesigned).find(({ name }) => name === "figure_design_process");
  assert.deepEqual([item.blocking, item.score, item.illustration_reasons.length], [true, 50, 2]);
  assert.deepEqual(
    paperFigureRubricFollowupActions([item]).map((action) => [action.preferred_role, action.target_rubric, action.blocker_reasons.length]),
    [["illustrator", "figure_design_process", 2]],
  );
  const clear = paperRubric(designed).find(({ name }) => name === "figure_design_process");
  assert.deepEqual([clear.blocking, clear.score, clear.reasons], [false, 100, []]);
  const deck = { ...undesigned, target_venue: { ...VENUE, format: { figure_submission: "figure_deck" } } };
  assert.equal(paperRubric(deck).find(({ name }) => name === "figure_design_process").blocking, false);
});

test("the paper includes the vector file of each figure, and the reviewer gets its pages as images", (t) => {
  const { publishPaper } = require("../src/reporting/document_artifacts");
  const { renderMatchesFiles, guideReviewAssessment, fileSha256 } = require("../src/reporting/document_reviews/guide_review");
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "figure-vector-"));
  const root = path.join(project, ".research-lab");
  fs.mkdirSync(path.join(root, "papers"), { recursive: true });
  fs.mkdirSync(path.join(project, "docs"), { recursive: true });
  fs.writeFileSync(path.join(project, "docs", "presentation-standard.md"), "# standard");
  const lane = path.join(root, "lanes", "c", "followup-illustrator-1");
  fs.mkdirSync(lane, { recursive: true });
  // A real one-page PDF and PNG, so that pdflatex can include them where it is installed.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const withVector = path.join(lane, "figure-1.png");
  fs.writeFileSync(withVector, png);
  const vectorBytes = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
  writeFigureManifest(withVector, { vector: vectorBytes });
  const rasterOnly = path.join(lane, "figure-2.png");
  fs.writeFileSync(rasterOnly, Buffer.concat([png, Buffer.from("x")]));
  writeFigureManifest(rasterOnly);
  // A PDF beside the image that is not the one the kit wrote with it is not included.
  const stale = path.join(lane, "figure-3.png");
  fs.writeFileSync(stale, Buffer.concat([png, Buffer.from("y")]));
  writeFigureManifest(stale, { vector: vectorBytes });
  fs.writeFileSync(path.join(lane, "figure-3.pdf"), "another file");

  const paperPath = path.join(root, "papers", "c-paper-v0001.json");
  const paper = {
    target_venue: VENUE, document_source: "lane-authored",
    title: "T", abstract: { summary: "A." },
    // The fields the Markdown rendering of a paper lists.
    introduction: [], methods: [], results: [], discussion: [], limitations: [], data_code_availability: [], tables_and_figures: [],
    sections: [{ heading: "Results", text: "Figure 1 shows the rate, Figure 2 the gap and Figure 3 the control." }],
    figures: [
      { id: "1", path: withVector, caption: "Rates.", span: "text" },
      { id: "2", path: rasterOnly, caption: "Gap." },
      { id: "3", path: stale, caption: "Control." },
    ],
    references: [],
  };
  publishPaper({ paper, paperPath, markdownPath: paperPath.replace(/\.json$/, ".md"), texPath: paperPath.replace(/\.json$/, ".tex") });
  const tex = fs.readFileSync(paperPath.replace(/\.json$/, ".tex"), "utf8");
  const [first, second, third] = paper.render_manifest.figure_images;
  assert.equal(first.tex_vector, `figure-assets/${first.sha256}.pdf`);
  assert.equal(first.vector_sha256, fileSha256(path.join(lane, "figure-1.pdf")));
  assert.ok(tex.includes(`\\includegraphics[width=\\textwidth]{${first.tex_vector}}`));
  assert.equal(fs.readFileSync(path.join(root, "papers", first.tex_vector), "utf8"), vectorBytes);
  // The raster stays the image the checks and the reviews are bound to.
  assert.equal(first.tex_reference, `figure-assets/${first.sha256}.png`);
  assert.ok(fs.existsSync(path.join(root, "papers", first.tex_reference)));
  for (const raster of [second, third]) {
    assert.equal(raster.tex_vector, undefined);
    assert.ok(tex.includes(`{${raster.tex_reference}}`));
  }
  assert.equal(renderMatchesFiles(paper, paperPath), true);

  // The review bundle carries the vector file its .tex includes.
  const asked = guideReviewAssessment({ root, cycleId: "c", paper, paperPath });
  const request = asked.actions[0].guide_review_request;
  assert.equal(fs.readFileSync(request.figure_images[0].vector_path, "utf8"), vectorBytes);
  assert.equal(request.figure_images[1].vector_path, undefined);
  // And what the kit counted in each panel of each figure.
  assert.deepEqual(request.figure_images[0].panels.map(({ letter, values, printed_numbers: printed }) => [letter, values, printed]),
    [["a", 40, 1], ["b", 40, 1]]);
  // The submission ships the file the .tex includes.
  const { buildSubmissionPackage } = require("../src/reporting/submission_package");
  const shipped = buildSubmissionPackage({ root, cycleId: "c", paperPath }).parts.manuscript
    .filter((entry) => entry.role === "manuscript_figure").map((entry) => [entry.bundle_name, entry.present]);
  assert.deepEqual(shipped, [[first.tex_vector, true], [second.tex_reference, true], [third.tex_reference, true]]);
  // A vector file changed after the render is another render.
  fs.writeFileSync(path.join(root, "papers", first.tex_vector), "changed");
  assert.equal(renderMatchesFiles(paper, paperPath), false);
  fs.writeFileSync(path.join(root, "papers", first.tex_vector), vectorBytes);

  if (!paper.paper_pdf_build.attempted) return t.skip("pdflatex is not installed");
  assert.equal(paper.paper_pdf_build.passed, true, paper.paper_pdf_build.error || "");
  const { spawnSync } = require("child_process");
  if (spawnSync("pdftoppm", ["-v"]).error) return t.skip("pdftoppm is not installed");
  // The pages as the reader sees them (presentation standard, tests G1 to G6).
  assert.ok(request.page_images.length >= 1);
  assert.match(path.basename(request.page_images[0]), /^page-0*1\.png$/);
  assert.ok(fs.statSync(request.page_images[0]).size > 1000);
  assert.equal(path.dirname(request.page_images[0]), path.join(path.dirname(request.paper_pdf_path), "pages"));
  // Asked again, the same pages are named and none is rendered twice.
  const again = guideReviewAssessment({ root, cycleId: "c", paper, paperPath }).actions[0].guide_review_request;
  assert.deepEqual(again.page_images, request.page_images);
});
