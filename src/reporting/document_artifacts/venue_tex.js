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

function paragraphs(text, renderText = latexEscape) {
  return String(text || "")
    .split(/\n\s*\n/)
    .map((item) => renderText(item.trim()))
    .filter(Boolean)
    .join("\n\n");
}

function loadsPackage(preamble, name) {
  return preamble.some((line) => line.startsWith("\\usepackage") && new RegExp(`[{,]\\s*${name}\\s*[,}]`).test(line));
}

function renderVenuePaperTex(paper, template, recordFigure = () => {}) {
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
  // MEASURED ON cycle-a-20260919, 2026-12-02: Gatekeeper 2344
  // saw raw bibliography keys and literal figure numbers even
  // though the author supplied the cited records and every panel had a label.
  // Resolve known references before escaping prose. Unknown tokens stay text.
  const renderText = (value) => String(value || "")
    .split(/(\[[\w:-]+\]|\b(?:Figure|Fig\.)[ \t]+[\w-]+(?::[\w-]+)*)/g)
    .map((token, index) => {
      if (index % 2 === 0) return latexEscape(token);
      if (token.startsWith("[")) {
        const key = citationKeys.get(token.slice(1, -1));
        return key ? `\\cite{${key}}` : latexEscape(token);
      }
      const [, prefix, target] = /^(Figure|Fig\.)[ \t]+(.+)$/.exec(token);
      const label = byFigureId.get(target) || byFigureNumber.get(target);
      return label ? `${prefix}~\\ref{${label}}` : latexEscape(token);
    }).join("");
  const authored = asArray(paper?.authored_sections).length ? asArray(paper.authored_sections) : asArray(paper?.sections);
  const sections = authored.length
    ? authored.map((section) => `\\section{${latexEscape(section.heading || "Section")}}\n${paragraphs(section.text || section.body || "", renderText)}`)
    : [
        ["Introduction", paper?.introduction],
        ["Methods", paper?.methods],
        ["Results", paper?.results],
        ["Discussion", paper?.discussion],
      ].map(([heading, body]) => `\\section{${heading}}\n${asArray(body).map((text) => paragraphs(text, renderText)).join("\n\n")}`);
  const disclosure = [paper?.ai_use_disclosure?.writing, paper?.ai_use_disclosure?.code]
    .filter((value) => typeof value === "string" && value.trim());
  if (disclosure.length && !authored.some(({ heading }) => /\bAI[- ]use\b/i.test(heading))) {
    sections.push(`\\section{AI Use Disclosure}\n${disclosure.map(latexEscape).join("\n\n")}`);
  }
  const figures = figureEntries
    .map(({ figure, number, label }) => {
      const image = path.resolve(String(figure.path)).split(path.sep).join("/");
      const reference = recordFigure(figure.id || `figure-${number}`, image, { portable: true });
      const texReference = typeof reference === "string" && reference ? reference : image;
      const caption = String(figure.caption || "");
      const boldOpening = /^\*\*([^*]+)\*\*([\s\S]*)$/.exec(caption);
      return [
        "\\begin{figure}[t]",
        "\\centering",
        `\\includegraphics[width=\\linewidth]{${texReference}}`,
        `\\caption{${boldOpening
          ? `\\textbf{${latexEscape(boldOpening[1])}}${latexEscape(boldOpening[2])}`
          : latexEscape(caption)}}`,
        `\\label{${label}}`,
        "\\end{figure}",
      ].join("\n");
    });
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
  return [
    template.documentclass,
    "\\pdfsuppressptexinfo=-1",
    ...template.preamble,
    ...extraPackages,
    `\\title{${latexEscape(paper?.title || "")}}`,
    `\\author{${anonymous ? "Anonymous" : latexEscape(paper?.authors_line || "")}}`,
    "\\begin{document}",
    "\\maketitle",
    "\\begin{abstract}",
    renderText(abstractText),
    "\\end{abstract}",
    ...sections,
    ...figures,
    // Flush floats before the bibliography so their order matches the text.
    ...(figures.length && references.length ? ["\\clearpage"] : []),
    references.length ? ["\\begin{thebibliography}{99}", ...references, "\\end{thebibliography}"].join("\n") : "",
    "\\end{document}",
    "",
  ].join("\n");
}

module.exports = { venueLatexTemplate, renderVenuePaperTex };
