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

function paragraphs(text) {
  return String(text || "")
    .split(/\n\s*\n/)
    .map((item) => latexEscape(item.trim()))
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
  const authored = asArray(paper?.authored_sections).length ? asArray(paper.authored_sections) : asArray(paper?.sections);
  const sections = authored.length
    ? authored.map((section) => `\\section{${latexEscape(section.heading || "Section")}}\n${paragraphs(section.text || section.body || "")}`)
    : [
        ["Introduction", paper?.introduction],
        ["Methods", paper?.methods],
        ["Results", paper?.results],
        ["Discussion", paper?.discussion],
      ].map(([heading, body]) => `\\section{${heading}}\n${asArray(body).map(paragraphs).join("\n\n")}`);
  const figures = asArray(paper?.figures)
    .filter((figure) => figure?.path && fs.existsSync(path.resolve(String(figure.path))))
    .map((figure, index) => {
      const image = path.resolve(String(figure.path)).split(path.sep).join("/");
      recordFigure(figure.id || `figure-${index + 1}`, image);
      return [
        "\\begin{figure}[t]",
        "\\centering",
        `\\includegraphics[width=\\linewidth]{${image}}`,
        `\\caption{${latexEscape(figure.caption || "")}}`,
        `\\label{fig:${String(figure.id || "figure").replace(/[^A-Za-z0-9:-]/g, "-")}}`,
        "\\end{figure}",
      ].join("\n");
    });
  const references = asArray(paper?.references).map((item, index) => {
    const key = String(item?.key || `ref${index + 1}`).replace(/[^A-Za-z0-9:-]/g, "") || `ref${index + 1}`;
    const parts = [item?.authors, item?.title, item?.venue, item?.year]
      .map((part) => String(part || "").trim())
      .filter(Boolean);
    const doi = item?.doi ? ` doi:${latexEscape(item.doi)}` : "";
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
    latexEscape(abstractText),
    "\\end{abstract}",
    ...sections,
    ...figures,
    references.length ? ["\\begin{thebibliography}{99}", ...references, "\\end{thebibliography}"].join("\n") : "",
    "\\end{document}",
    "",
  ].join("\n");
}

module.exports = { venueLatexTemplate, renderVenuePaperTex };
