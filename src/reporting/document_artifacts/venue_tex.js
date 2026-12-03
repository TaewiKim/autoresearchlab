"use strict";

// The paper on the target venue's own LaTeX class.
//
// OWNER DECISION 2026-12-01: the manuscript is compiled as a PDF on the class
// the target venue publishes. The author fetches the venue's template into its
// lane and records it in target_venue.latex_template:
//   { dir, documentclass, preamble: [...], source_url, files: [{name, sha256}] }
// This renderer writes the author's own sections in their order, the abstract
// as one paragraph, the figures from their emitted images and the reference
// list -- and nothing about how the paper was produced: no generator paths, no
// "figure regeneration" section, no fixed Limitations heading (writing guide
// v15, R10; a venue that requires a Limitations section gets it from the
// author's own sections).

const fs = require("fs");
const path = require("path");

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function latexEscape(value) {
  return String(value || "")
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/&/g, "\\&")
    .replace(/%/g, "\\%")
    .replace(/\$/g, "\\$")
    .replace(/#/g, "\\#")
    .replace(/_/g, "\\_")
    .replace(/{/g, "\\{")
    .replace(/}/g, "\\}")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/\u2212/g, "$-$")
    .replace(/\u2013/g, "--")
    .replace(/\u2014/g, "---")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, "\"")
    .replace(/\u00b1/g, "$\\pm$")
    .replace(/\u00d7/g, "$\\times$")
    .replace(/\u2264/g, "$\\le$")
    .replace(/\u2265/g, "$\\ge$")
    .replace(/\u2248/g, "$\\approx$")
    .replace(/\u00b0/g, "$^{\\circ}$");
}

function venueLatexTemplate(paper) {
  const template = paper?.target_venue?.latex_template;
  if (!template || typeof template !== "object") return null;
  const documentclass = String(template.documentclass || "").trim();
  const dir = String(template.dir || "").trim();
  if (!documentclass.startsWith("\\documentclass") || !dir) return null;
  const resolved = path.resolve(dir);
  try {
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch {
    return null;
  }
  return {
    dir: resolved,
    documentclass,
    preamble: asArray(template.preamble).map((line) => String(line || "").trim()).filter(Boolean),
    source_url: template.source_url || null,
  };
}


function loadsPackage(preamble, name) {
  return preamble.some((line) => line.startsWith("\\usepackage") && new RegExp(`[{,]\\s*${name}\\s*[,}]`).test(line));
}

// `floatAt` writes a float at an earlier paragraph than the one that first
// cites it ({ label: paragraph }), and `probe` adds the labels that
// float_placement.js reads the compiled pages from; a paper's own TeX is
// rendered without the probe.
// One line on pdflatex's terminal naming the page this mark is set on. A
// \write is carried out when its page is shipped out, so the mark breaks no
// page; buildPaperPdf (figures.js) takes the last page any mark names as the
// page the body ends on.
const BODY_PAGE_MARK = "\\write16{RESEARCHLAB-BODY-PAGES=\\the\\value{page}.}";

function renderVenuePaperTex(paper, template, recordFigure = () => {}, { floatAt = null, probe = false } = {}) {
  const anonymous = /double.?anonymous|double.?blind/i.test(String(paper?.target_venue?.format?.anonymity || ""));
  const abstract = paper?.abstract || {};
  const abstractText = String(abstract.summary || "").trim()
    || ["background", "methods", "results", "interpretation"]
      .map((key) => String(abstract[key] || "").trim())
      .filter(Boolean)
      .join(" ");
  const figureEntries = asArray(paper?.figures).map((figure, index) => ({
    figure,
    number: index + 1,
    label: `fig:${String(figure?.id || `figure-${index + 1}`).replace(/[^A-Za-z0-9:-]/g, "-")}`,
  })).filter(({ figure }) => figure?.path && fs.existsSync(path.resolve(String(figure.path))));
  const referenceEntries = asArray(paper?.references).map((item, index) => ({
    item,
    key: String(item?.key || `ref${index + 1}`).replace(/[^A-Za-z0-9:-]/g, "") || `ref${index + 1}`,
  }));
  const citationKeys = new Map(referenceEntries.map(({ item, key }) => [String(item?.key || key), key]));
  const byFigureId = new Map(figureEntries.map(({ figure, label }) => [String(figure.id || ""), label]));
  const byFigureNumber = new Map(figureEntries.map(({ number, label }) => [String(number), label]));
  // A composite that took other figures in as panels answers for their ids
  // until the text is revised to cite the panel (authored.js figureComposition).
  for (const { figure, label } of figureEntries) {
    for (const id of asArray(figure.replaces)) {
      if (!byFigureId.has(String(id))) byFigureId.set(String(id), label);
    }
  }
  // "Figure 2b" cites panel b of Figure 2: the letter is kept behind the number.
  const figureReference = (target) => {
    const whole = byFigureId.get(target) || byFigureNumber.get(target);
    if (whole) return { label: whole, panel: "" };
    const lettered = /^(.*[^a-z])([a-z])$/.exec(target);
    const stem = lettered && (byFigureId.get(lettered[1]) || byFigureNumber.get(lettered[1]));
    return stem ? { label: stem, panel: lettered[2] } : null;
  };
  // MEASURED ON cycle-a-20260919, 2026-12-02: Gatekeeper 2344
  // saw raw bibliography keys and literal figure numbers even
  // though the author supplied the cited records and every panel had a label.
  // Resolve known references before escaping prose. Unknown tokens stay text.
  const figureBlocks = new Map(figureEntries
    .map(({ figure, number, label }) => {
      const image = path.resolve(String(figure.path)).split(path.sep).join("/");
      const reference = recordFigure(figure.id || `figure-${number}`, image, { portable: true });
      const texReference = typeof reference === "string" && reference ? reference : image;
      const caption = String(figure.caption || "");
      const boldOpening = /^\*\*([^*]+)\*\*([\s\S]*)$/.exec(caption);
      // A composite is drawn for the full text width and spans both columns
      // of a two-column class (writing guide section 8.3; in a one-column
      // class figure* is figure). MEASURED ON cycle-a-20260919,
      // 2026-12-03: every figure was set in one column of the venue's
      // two-column class, whatever it held.
      const float = figure.span === "text" ? "figure*" : "figure";
      return [label, [
        // A float is written where the text first cites it, and LaTeX numbers
        // floats in the order they are written. The printed number stays the
        // figure's place in the paper's figure list: that is the number the
        // text, the reviews and the lanes call it by (byFigureNumber above,
        // guide_checks.js citesFigure), so a finding on "Figure 2" read off
        // the page is a finding on the second figure of the record.
        `\\setcounter{figure}{${number - 1}}`,
        `\\begin{${float}}[t]`,
        "\\centering",
        `\\includegraphics[width=${figure.span === "text" ? "\\textwidth" : "\\linewidth"}]{${texReference}}`,
        `\\caption{${boldOpening
          ? `\\textbf{${latexEscape(boldOpening[1])}}${latexEscape(boldOpening[2])}`
          : latexEscape(caption)}}`,
        `\\label{${label}}`,
        // The page this float is set on, written when that page is shipped
        // out: a float LaTeX moved past the end of the text still counts as
        // body (BODY_PAGE_MARK above). A paper without references is all
        // body, and nothing is marked.
        ...(referenceEntries.length ? [BODY_PAGE_MARK] : []),
        `\\end{${float}}`,
      ].join("\n")];
    }));
  const citedLabels = [];
  const wideLabels = new Set(figureEntries.filter(({ figure }) => figure.span === "text").map(({ label }) => label));
  const probeCited = new Set();
  let inBody = false;
  const renderText = (value) => String(value || "")
    .split(/(\[[\w:-]+\]|\b(?:Figure|Fig\.)[ \t]+[\w-]+(?::[\w-]+)*)/g)
    .map((token, index) => {
      if (index % 2 === 0) return latexEscape(token);
      if (token.startsWith("[")) {
        const key = citationKeys.get(token.slice(1, -1));
        return key ? `\\cite{${key}}` : latexEscape(token);
      }
      const [, prefix, target] = /^(Figure|Fig\.)[ \t]+(.+)$/.exec(token);
      const reference = figureReference(target);
      if (!reference) return latexEscape(token);
      citedLabels.push(reference.label);
      // The page of the first citation in the body, for the probe.
      const first = probe && inBody && figureBlocks.has(reference.label) && !probeCited.has(reference.label);
      if (first) probeCited.add(reference.label);
      return `${prefix}~\\ref{${reference.label}}${reference.panel}${first ? `\\label{rlcite:${reference.label}}` : ""}`;
    }).join("");
  // A figure floats from the paragraph that first cites it, as in a paper set
  // by hand, so it prints beside the text that reads it and the figures are
  // numbered in the order the text calls them.
  //
  // MEASURED ON cycle-a-20260919, 2026-12-03 (paper v0215 and the
  // render after it): every float was written after the last section, so
  // three pages of text carried no figure, all four figures filled page four,
  // and the Introduction's first citation was "Figure 4a".
  //
  // A figure at the text width prints no earlier than the top of the page
  // after the one it is written on, so the paragraph of first citation is the
  // latest place to write it and often a page late: float_placement.js
  // measures the compiled pages and passes an earlier paragraph in `floatAt`.
  const paragraphs = [];
  const slot = (index) => `\u0000${index}\u0000`;
  inBody = true;
  const bodyParagraphs = (text) => String(text || "")
    .split(/\n\s*\n/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      citedLabels.length = 0;
      const rendered = renderText(item);
      paragraphs.push({ rendered, labels: [...new Set(citedLabels)].filter((label) => figureBlocks.has(label)) });
      return slot(paragraphs.length - 1);
    })
    .join("\n\n");
  const authored = asArray(paper?.authored_sections).length ? asArray(paper.authored_sections) : asArray(paper?.sections);
  const sectionSlots = authored.length
    ? authored.map((section) => `\\section{${latexEscape(section.heading || "Section")}}\n${bodyParagraphs(section.text || section.body || "")}`)
    : [
        ["Introduction", paper?.introduction],
        ["Methods", paper?.methods],
        ["Results", paper?.results],
        ["Discussion", paper?.discussion],
      ].map(([heading, body]) => `\\section{${heading}}\n${asArray(body).map((text) => bodyParagraphs(text)).filter(Boolean).join("\n\n")}`);
  inBody = false;
  // Each float goes before one paragraph: the one that first cites it, or the
  // earlier one asked for. Floats print in the order they are written, so a
  // float is never written before one that is cited before it.
  const firstCite = new Map();
  paragraphs.forEach(({ labels }, index) => labels.forEach((label) => {
    if (!firstCite.has(label)) firstCite.set(label, index);
  }));
  const floatsBefore = new Map();
  const probeFacts = [];
  let floor = 0;
  for (const [label, cite] of firstCite) {
    const asked = floatAt && Object.prototype.hasOwnProperty.call(floatAt, label) ? Number(floatAt[label]) : cite;
    const position = Math.max(floor, Number.isInteger(asked) && asked >= 0 && asked < cite ? asked : cite);
    floor = position;
    floatsBefore.set(position, [...(floatsBefore.get(position) || []), label]);
    probeFacts.push(`% RESEARCHLAB-FLOAT ${label} cite=${cite} at=${position} wide=${wideLabels.has(label) ? 1 : 0}`);
  }
  const sections = sectionSlots.map((section) => section.replace(/\u0000(\d+)\u0000/g, (_, number) => {
    const index = Number(number);
    return (floatsBefore.get(index) || []).map((label) => figureBlocks.get(label))
      .concat(`${probe ? `\\leavevmode\\label{rlp:${index}}%\n` : ""}${paragraphs[index].rendered}`)
      .join("\n\n");
  }));
  const disclosure = [paper?.ai_use_disclosure?.writing, paper?.ai_use_disclosure?.code]
    .filter((value) => typeof value === "string" && value.trim());
  if (disclosure.length && !authored.some(({ heading }) => /\bAI[- ]use\b/i.test(heading))) {
    sections.push(`\\section{AI Use Disclosure}\n${disclosure.map(latexEscape).join("\n\n")}`);
  }
  // A figure no paragraph cites is still printed, after the text.
  const figures = [...figureBlocks].filter(([label]) => !firstCite.has(label)).map(([, block]) => block);
  const references = referenceEntries.map(({ item, key }) => {
    const citation = String(item?.citation || "").trim();
    const doi = item?.doi ? ` doi:${latexEscape(item.doi)}` : "";
    if (!item?.authors && citation) {
      const missingDoi = doi && !citation.toLowerCase().includes(String(item.doi).toLowerCase());
      return `\\bibitem{${key}} ${latexEscape(citation)}${missingDoi ? doi : ""}`;
    }
    const parts = [item?.authors, item?.title, item?.venue, item?.year]
      .map((part) => String(part || "").trim())
      .filter(Boolean);
    return `\\bibitem{${key}} ${latexEscape(parts.join(". "))}.${doi}`;
  });
  const extraPackages = ["graphicx", "url"]
    .filter((name) => !loadsPackage(template.preamble, name))
    .map((name) => `\\usepackage{${name}}`);
  // A link is drawn on screen with a coloured frame unless the venue's
  // preamble says otherwise; the frame is not part of the printed page.
  // MEASURED ON cycle-a-20260919, 2026-12-03: red and green boxes
  // around every citation and figure reference in the rendered pages
  // (followup-gatekeeper-2424, W8).
  const framedLinks = template.preamble.some((line) => line.startsWith("\\usepackage") && /[{,]\s*hyperref\s*[,}]/.test(line)
    && !/hidelinks|colorlinks|pdfborder/.test(line))
    && !template.preamble.some((line) => /\\hypersetup\s*\{[^}]*(hidelinks|colorlinks|pdfborder)/.test(line));
  return [
    template.documentclass,
    "\\pdfsuppressptexinfo=-1",
    ...template.preamble,
    ...extraPackages,
    ...(framedLinks ? ["\\hypersetup{pdfborder={0 0 0}}"] : []),
    ...(probe ? probeFacts : []),
    `\\title{${latexEscape(paper?.title || "")}}`,
    `\\author{${anonymous ? "Anonymous" : latexEscape(paper?.authors_line || "")}}`,
    "\\begin{document}",
    "\\maketitle",
    "\\begin{abstract}",
    renderText(abstractText),
    "\\end{abstract}",
    ...sections,
    ...figures,
    // Report the page the body ends on: the venue's page limit counts the body
    // (writing guide section 8.8; figures.js buildPaperPdf reads the line,
    // guide_checks.js pageLimitReasons checks it). The line is written when
    // that page is shipped out, so the references follow the text on the same
    // page.
    //
    // OWNER DECISION 2026-12-04: a paper has no blank space; the references do
    // not start a page of their own. MEASURED ON cycle-a-20260919,
    // 2026-12-03: the count was taken after a \clearpage, and the 20:47 render
    // had two lines of text on page 5 above an empty page, with the references
    // alone on page 6.
    ...(references.length
      ? [`\\nobreak${BODY_PAGE_MARK}`]
      : []),
    references.length ? ["\\begin{thebibliography}{99}", ...references, "\\end{thebibliography}"].join("\n") : "",
    "\\end{document}",
    "",
  ].join("\n");
}

module.exports = { venueLatexTemplate, renderVenuePaperTex };
