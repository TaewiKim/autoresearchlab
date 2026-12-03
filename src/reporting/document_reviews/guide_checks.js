"use strict";

// The paper gate's checks, taken from the owner's writing guide v15 (§10,
// docs/writing-guide/). OWNER DECISION 2026-12-01: these replace the keyword
// rubric that scored a manuscript for listing at least four limitations and for
// hedging words ("hypothesis-generating", "external validity"), which is what
// the guide forbids (§7, R6, R11, R28). Only the checks the guide itself states
// as greppable or countable are made here; each reason names its rule.

const { builtPanelCount, figureBuild } = require("./figure_build");

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function flatText(value) {
  if (value == null) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "number" || typeof value === "boolean") return [];
  if (Array.isArray(value)) return value.flatMap(flatText);
  if (typeof value === "object") {
    // A section object carries its prose in body/text; a figure in caption and
    // detailed_explanation. Paths, ids and provenance fields are not prose.
    const prose = ["body", "text", "caption", "detailed_explanation", "summary", "background", "methods", "results", "interpretation", "title", "heading"];
    return prose.flatMap((key) => flatText(value[key]));
  }
  return [];
}

// What a reader reads: the title, the abstract, the body, the captions and the
// supplement. The body alone is what R27's counts are taken on.
function manuscriptText(paper) {
  const body = [
    ...flatText(paper?.introduction),
    ...flatText(paper?.methods),
    ...flatText(paper?.results),
    ...flatText(paper?.discussion),
    ...flatText(paper?.sections),
  ].join("\n\n");
  const all = [
    ...flatText(paper?.title),
    ...flatText(paper?.abstract),
    body,
    ...flatText(paper?.limitations),
    ...flatText(paper?.tables_and_figures),
    ...flatText(paper?.figure_panels),
    ...flatText(paper?.figure_captions),
    ...flatText(paper?.supplementary_material),
  ].join("\n\n");
  return { body, all };
}

function hits(text, patterns) {
  const found = [];
  for (const [label, pattern] of patterns) {
    const matches = text.match(pattern);
    if (matches && matches.length) found.push(`${label} (${matches.length}x)`);
  }
  return found;
}

// R10 and §10 step 0. Phrases that describe how the study was run. Bare
// "prediction", "session" or "fix" are left out: in this field they name
// quantities and objects, and the guide's own test is whether the sentence
// describes running the study.
const RESEARCH_PROCESS = [
  ["pre-registration", /\bpre-?regist\w*/gi],
  ["registered plan or hypothesis", /\bregistered\s+(plan|hypothes\w*|protocol|analysis|threshold|prediction)/gi],
  ["frozen plan", /\bfrozen\s+(plan|protocol|analysis|hypothes\w*|specification)/gi],
  ["confirmatory or exploratory label", /\b(confirmatory|exploratory)\s+(analysis|run|test|result|phase|block)\w*/gi],
  ["predicted versus observed", /\bpredicted\s+(versus|vs\.?)\s+observed\b/gi],
  ["rerun or redo", /\b(re-?run\w*|redone|re-?did|refill\w*)\b/gi],
  ["earlier version or superseded variant", /\b(earlier\s+(version|port|variant)|superseded|first\s+tried|discarded\s+variant)\b/gi],
  ["failed or stopped run", /\b(run|runs|job|jobs|rollout\w*)\s+(crashed|timed\s+out|failed|was\s+stopped|were\s+stopped|resumed)\b/gi],
  ["credits, quota or billing", /\b(quota|billing|spending\s+cap|rate\s+limit\w*|ran\s+out\s+of\s+credit\w*)\b/gi],
  ["pilot run", /\bpilot\s+(run|study|block|experiment)s?\b/gi],
  ["deviation or departure from the plan", /\b(deviation|departure)s?\s+from\b/gi],
  ["calendar or session", /\b(later|earlier|previous|next)\s+session\b/gi],
  ["review round", /\breview\s+round\w*\b|\breviewer\s+(asked|requested)\b/gi],
  ["gate or harness vocabulary", /\b(gatekeeper|gate\s+review|lab\s?director|runner\s+\d+|lane\s+\d+)\b/gi],
];

// §7 and R6, R11. Sentences that shrink or retract the paper's own result.
const RETRACTION = [
  ["does not necessarily", /\bdoes\s+not\s+necessarily\b/gi],
  ["may merely / only suggests", /\b(may\s+merely|only\s+suggests?)\b/gi],
  ["within noise", /\bwithin\s+(the\s+)?noise\b/gi],
  ["modest or marginal result", /\b(modest|marginal)\s+(gain|effect|improvement|difference|increase)\w*/gi],
  ["limitation or caveat framing", /\b(a\s+limitation\s+of|this\s+work\s+does\s+not\s+establish|we\s+cannot\s+rule\s+out|should\s+be\s+interpreted\s+with\s+caution|hypothesis-generating)\b/gi],
];

// R19. Negative comparatives that read as weaknesses.
const NEGATIVE_COMPARATIVE = [
  ["second to", /\bsecond\s+to\b/gi],
  ["does not lead", /\bdoes\s+not\s+lead\b/gi],
  ["falls short", /\bfalls?\s+short\b/gi],
  ["loses to", /\bloses?\s+to\b/gi],
  ["worse than", /\bworse\s+than\b/gi],
  ["lags behind", /\blags?\s+behind\b/gi],
];

// R28 (b, d). Novelty words and interpretation on top of a number.
const NOVELTY_AND_INTERPRETATION = [
  ["novel / unprecedented", /\b(novel|unprecedented)\b/gi],
  ["first / to our knowledge", /\b(for\s+the\s+first\s+time|the\s+first\s+to|to\s+(the\s+best\s+of\s+)?our\s+knowledge)\b/gi],
  ["unique", /\bunique(ly)?\b/gi],
  ["indicates / demonstrates / confirms", /\b(indicat(es|ing)\s+that|demonstrat\w+|confirm\w*)\b/gi],
];

// R17 and R27 (j). Stage-setting, conversational frames and signposting.
const REGISTER = [
  ["stage-setting", /\b(a\s+fair\s+objection|the\s+sharpest\s+objection|this\s+is\s+the\s+answer\s+to|the\s+key\s+question\s+is|put\s+differently|it\s+is\s+natural\s+to\s+ask)\b/gi],
  ["conversational frame", /\b(what\s+this\s+means\s+is|here\s+is\s+the\s+thing|the\s+point\s+is|it\s+turns\s+out|the\s+upshot|simply\s+put|put\s+simply|in\s+short|in\s+other\s+words|that\s+said|to\s+be\s+clear|the\s+catch\s+is|boils\s+down\s+to|at\s+its\s+core|under\s+the\s+hood|let\s+us)\b/gi],
  ["signposting adverb", /\b(notably|importantly|crucially|interestingly)\b/gi],
  ["promotional word", /\b(leverag\w+|delve\w*|comprehensive|seamless\w*|pivotal|holistic|paradigm|it\s+is\s+worth\s+noting)\b/gi],
  ["sentence-initial And/But/So", /(^|[.!?]\s+)(And|But|So)\s/g],
  ["question to the reader", /\?\s/g],
];

function sentences(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z(])/)
    .map((item) => item.trim())
    .filter((item) => item.split(/\s+/).length >= 3);
}

// R27's measurable targets, per 1,000 words of body text.
function proseStatistics(body) {
  const words = String(body || "").split(/\s+/).filter(Boolean).length;
  const per1000 = (count) => (words > 0 ? (count * 1000) / words : 0);
  const list = sentences(body);
  const lengths = list.map((item) => item.split(/\s+/).length);
  const mean = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  return {
    words,
    semicolons_per_1000: per1000((body.match(/;/g) || []).length),
    colons_per_1000: per1000((body.match(/:(?!\/\/)/g) || []).length),
    dashes_per_1000: per1000((body.match(/—|–|\s-\s/g) || []).length),
    mean_sentence_words: mean,
    sentence_count: lengths.length,
  };
}

function scoreFromViolations(count, perViolation = 10, floor = 0) {
  return Math.max(floor, 100 - count * perViolation);
}

function guideChecks(paper) {
  const { body, all } = manuscriptText(paper);
  const process = hits(all, RESEARCH_PROCESS);
  const retraction = hits(all, RETRACTION);
  const negative = hits(all, NEGATIVE_COMPARATIVE);
  const novelty = hits(all, NOVELTY_AND_INTERPRETATION);
  const register = hits(body, REGISTER);
  const stats = proseStatistics(body);
  const proseReasons = [];
  if (stats.words >= 300) {
    if (stats.semicolons_per_1000 > 2) proseReasons.push(`R27: ${stats.semicolons_per_1000.toFixed(1)} semicolons per 1,000 words (at most 2)`);
    if (stats.colons_per_1000 > 4) proseReasons.push(`R27: ${stats.colons_per_1000.toFixed(1)} colons per 1,000 words (at most 4)`);
    if (stats.dashes_per_1000 > 2) proseReasons.push(`R27: ${stats.dashes_per_1000.toFixed(1)} dashes per 1,000 words (at most 2)`);
    if (stats.mean_sentence_words < 15 || stats.mean_sentence_words > 35) {
      proseReasons.push(`R27: mean sentence length ${stats.mean_sentence_words.toFixed(1)} words (aim 25-30, most between 15 and 35)`);
    }
  } else {
    proseReasons.push(`R27: the body has ${stats.words} words, too few to write the argument`);
  }
  // Section 10, step 7: a section the venue requires is present and follows the
  // venue's instructions. MEASURED 2026-12-01: RSS's author page, as the author
  // recorded it, requires a Limitations section, so there it is not a breach of
  // section 7; what the section says is still read for retractions above.
  const venueRequiresLimitations = /limitation/i.test(
    JSON.stringify(paper?.target_venue?.format?.section_structure || "")
    + JSON.stringify(paper?.target_venue?.format?.required_sections || ""),
  );
  const limitationsSection = !venueRequiresLimitations && (
    asArray(paper?.limitations).length > 0
    || asArray(paper?.sections).some((section) => /limitation/i.test(String(section?.heading || ""))));
  return {
    statistics: stats,
    items: [
      {
        name: "no_research_process",
        rule: "R10",
        score: process.length ? Math.max(0, 70 - (process.length - 1) * 10) : 100,
        reasons: process.map((item) => `R10: research-process wording in the paper: ${item}`),
      },
      {
        name: "strong_results_only",
        rule: "R6, R11, section 7",
        score: scoreFromViolations(retraction.length + (limitationsSection ? 1 : 0), 12),
        reasons: [
          ...retraction.map((item) => `R6/R11: a sentence shrinks or excuses the paper's own result: ${item}`),
          ...(limitationsSection ? ["Section 7: the paper carries a limitations section; scope is defined once where the problem is, and a weakness is answered with an experiment"] : []),
        ],
      },
      {
        name: "positive_comparatives",
        rule: "R19",
        score: scoreFromViolations(negative.length, 8),
        reasons: negative.map((item) => `R19: negative comparative: ${item}`),
      },
      {
        name: "one_story_dry_results",
        rule: "R28",
        score: scoreFromViolations(novelty.length, 8),
        reasons: novelty.map((item) => `R28: novelty word or interpretation added to a result: ${item}`),
      },
      {
        name: "prose_register",
        rule: "R17, R27",
        score: scoreFromViolations(register.length + proseReasons.length, 6, 40),
        reasons: [...register.map((item) => `R17/R27: ${item}`), ...proseReasons],
      },
    ],
  };
}

function figureCitationText(paper) {
  return [
    ...flatText(paper?.abstract), manuscriptText(paper).body,
    ...flatText(paper?.body), ...flatText(paper?.limitations),
  ].join("\n\n");
}

// MEASURED ON cycle-a-20260919, 2026-12-01: the evidence gate
// told authors to cite by ID, but R27 (g) accepted only figure numbers.
// Both gates recognize a reference to the same figure in manuscript prose.
function citesFigure(prose, id, number) {
  const figureLabel = "\\b(?:Figure|Fig\\.)\\s*";
  if (id) {
    const name = String(id);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefix = /^\w+$/.test(name) ? figureLabel : "(?:^|[^\\w-])";
    // "Figure 2b" cites panel b of Figure 2 (venue_tex.js figureReference).
    const end = /[^a-z]$/.test(name) ? "(?:[a-z](?![\\w-])|(?![\\w-]))" : "(?![\\w-])";
    if (new RegExp(`${prefix}${escaped}${end}`).test(prose)) return true;
  }
  return new RegExp(`${figureLabel}${number}(?:[a-z]\\b|\\b)`).test(prose);
}

// R27 (g): every figure is the subject of at least one sentence.
function figureCitationChecks(paper) {
  const drawn = Array.isArray(paper?.figures) ? paper.figures : [];
  const panels = asArray(paper?.figure_panels);
  const inventory = drawn.length ? drawn : panels.length ? panels : asArray(paper?.tables_and_figures);
  const prose = figureCitationText(paper);
  return inventory.map((figure, index) => {
    const number = index + 1;
    const id = String(figure?.id || figure?.figure_id || (drawn.length ? `figure-${number}` : ""));
    return {
      figure_id: id, figure_number: number, check: "cited_in_manuscript",
      passed: citesFigure(prose, id, number),
    };
  });
}

// Section 8 and L1: a main figure is a composite that answers one question in
// several lettered panels.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (paper v0215): four
// figures, two of them a single panel lettered "a" that answered the same
// question (the increase of the success gap, once as a distribution and once
// by yaw magnitude), each set in one column. The writing-guide reviewer gave
// all four figures "yes".
//
// Counted from the panels the figure kit laid out when it built the image
// (figure_build.js), and from the panels the illustrator declares where the
// kit did not build it; whether the image shows them is the reviewer's to
// check (the writing-guide review opens every image).
function uncomposedFigures(paper) {
  return asArray(paper?.figures)
    .map((figure, index) => ({
      path: figure?.path,
      id: figure?.id || `figure-${index + 1}`,
      panels: builtPanelCount(figure)
        ?? asArray(figure?.panels).filter((panel) => panel && typeof panel === "object").length,
    }))
    .filter((figure) => figure.path && figure.panels < 2);
}

// One reason names every such figure: the illustrator composes the set in one
// piece of work, and a reason per figure would fill the four blockers that
// cycle progress shows (cycle_progress.js) with the same sentence.
function figureCompositionReasons(paper) {
  const figures = uncomposedFigures(paper);
  if (!figures.length) return [];
  const named = figures.map(({ id, panels }) => `${id} (${panels === 1 ? "one panel" : "no panels declared"})`).join(", ");
  return [`Section 8 (L1): ${figures.length === 1 ? `figure ${named} is not a composite` : `figures ${named} are not composites`};`
    + " a main figure answers one question in several lettered panels."
    + " Make each plot a panel of the figure whose question it answers (that figure's replaces and"
    + " remove_figure_ids name the ids taken in), or add the panels that complete its question, and list"
    + " each figure's question and panels in its record"];
}

function uncitedFigures(paper) {
  return figureCitationChecks(paper).filter((row) => !row.passed).map((row) => row.figure_number);
}

// The panels the text cites, by the figure reference as written: "Figure 2b",
// "Fig. 2(b)", "Figure 2a and c", "Figure 2a-c", "Figures 1a and 2b".
function citedPanels(prose) {
  const cited = new Map();
  const add = (reference, letter) => {
    if (!cited.has(reference)) cited.set(reference, new Set());
    cited.get(reference).add(letter);
  };
  const opening = /\b(?:Figures?|Figs?\.?)\s+/g;
  // [separator] [figure reference ending in a digit or capital] letter
  const item = /^(\s*(?:,\s*and|,|and|;|to|[\u2013\u2014-])\s*)?([\w-]*[0-9A-Z])?(?:\s?\(([a-z])\)|([a-z]))(?![\w(])/;
  let found;
  while ((found = opening.exec(String(prose || "")))) {
    let rest = prose.slice(found.index + found[0].length, found.index + found[0].length + 160);
    let reference = null;
    let previous = null;
    for (let first = true; ; first = false) {
      const part = item.exec(rest);
      if (!part || first === Boolean(part[1])) break;
      const sameFigure = !part[2] || part[2] === reference;
      if (part[2]) reference = part[2];
      if (!reference) break;
      const letter = part[3] || part[4];
      if (previous && sameFigure && /to|[\u2013\u2014-]/.test(part[1] || "")) {
        for (let code = previous.charCodeAt(0) + 1; code < letter.charCodeAt(0); code += 1) add(reference, String.fromCharCode(code));
      }
      add(reference, letter);
      previous = letter;
      rest = rest.slice(part[0].length);
    }
  }
  return cited;
}

// Section 8.8 and the author's part of the guide: every panel is cited in the
// body at the sentence it supports. Counted on the panels the figure kit laid
// out (figure_build.js), or those the illustrator declares.
function uncitedPanels(paper) {
  const cited = citedPanels(figureCitationText(paper));
  return asArray(paper?.figures)
    .map((figure, index) => {
      const number = index + 1;
      if (!figure?.path) return null;
      const built = figureBuild(figure).manifest;
      const letters = asArray(built ? built.panels : figure.panels)
        .map((panel) => String(panel?.letter || "").trim().toLowerCase())
        .filter((letter) => /^[a-z]$/.test(letter));
      if (letters.length < 2) return null;
      const seen = new Set([...(cited.get(String(figure.id || "")) || []), ...(cited.get(String(number)) || [])]);
      const missing = letters.filter((letter) => !seen.has(letter));
      return missing.length ? { figure_number: number, figure_id: String(figure.id || number), panels: missing } : null;
    })
    .filter(Boolean);
}

module.exports = {
  guideChecks, manuscriptText, proseStatistics, figureCitationChecks, figureCompositionReasons, uncomposedFigures, uncitedFigures, uncitedPanels, RESEARCH_PROCESS,
};
