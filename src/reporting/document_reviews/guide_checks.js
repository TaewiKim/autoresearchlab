"use strict";

// The paper gate's checks, taken from the owner's writing guide v15 (§10,
// docs/writing-guide/). OWNER DECISION 2026-12-01: these replace the keyword
// rubric that scored a manuscript for listing at least four limitations and for
// hedging words ("hypothesis-generating", "external validity"), which is what
// the guide forbids (§7, R6, R11, R28). Only the checks the guide itself states
// as greppable or countable are made here; each reason names its rule.

const { builtPanelCount, figureBuild } = require("./figure_build");
const { HARNESS_NAME, HARNESS_REPOSITORY_URL } = require("../../policy/provenance");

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

// R26 (owner decision 2026-12-04): the AI-use statement names the harness that
// produced the paper and gives its repository. Whether it says the rest -- that
// human intervention was minimal and what it was, where the numbers and
// references come from -- is the independent reviewer's to read; that the name
// and the address are printed is read here.
function aiUseStatement(paper) {
  const disclosure = paper?.ai_use_disclosure;
  const fields = typeof disclosure === "string" ? [disclosure]
    : disclosure && typeof disclosure === "object" ? Object.values(disclosure).filter((value) => typeof value === "string") : [];
  const sections = asArray(asArray(paper?.authored_sections).length ? paper.authored_sections : paper?.sections)
    .filter((section) => /\bAI[- ]use\b/i.test(String(section?.heading || "")))
    .flatMap((section) => flatText(section?.text ?? section?.body));
  // What is printed: a section the author wrote, or else the two fields
  // (document_artifacts/venue_tex.js prints the fields only without one).
  return (sections.length ? sections : fields).join("\n\n").trim();
}

function aiUseStatementReasons(paper) {
  const statement = aiUseStatement(paper);
  const rule = "R26 (owner decision 2026-12-04)";
  const says = `it says that the study was carried out and the paper written by AI agents running in the ${HARNESS_NAME} harness`
    + ` with minimal human intervention, and gives ${HARNESS_REPOSITORY_URL}`;
  if (!statement) return [`${rule}: the paper carries no AI-use statement; ${says}`];
  const reasons = [];
  if (!statement.toLowerCase().includes(HARNESS_NAME)) {
    reasons.push(`${rule}: the AI-use statement does not name the ${HARNESS_NAME} harness; ${says}`);
  }
  if (!statement.replace(/\s+/g, "").toLowerCase().includes(HARNESS_REPOSITORY_URL.toLowerCase())) {
    reasons.push(`${rule}: the AI-use statement does not give the harness's public repository, ${HARNESS_REPOSITORY_URL}, in full`);
  }
  return reasons;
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

// OWNER DECISION 2026-12-04 (replacing, on this point, the decision of
// 2026-12-01 that no sentence states a limit): the Discussion states the
// limits of the work in one or two sentences. There is still no limitations
// section, and no such sentence in the abstract, the introduction or the
// results. A third sentence of limits in the Discussion is one too many, and
// the Discussion does not end on them: its last sentence, and the paper's,
// states what the result establishes (writing guide section 7).
const LIMIT_SENTENCE = /\b(limitations?\b|a\s+limit\s+of|limited\s+to\b|does\s+not\s+establish|cannot\s+rule\s+out|(?:was|were|is|are|remains?)\s+(?:not\s+|un)(?:tested|measured|evaluated)|beyond\s+the\s+scope|should\s+be\s+interpreted\s+with\s+caution)/i;
const MAX_LIMIT_SENTENCES = 2;

function discussionTexts(paper) {
  const authored = asArray(asArray(paper?.authored_sections).length ? paper.authored_sections : paper?.sections)
    .filter((section) => /discussion|conclusion/i.test(String(section?.heading || "")))
    .map((section) => String(section.text ?? section.body ?? ""));
  return [...authored, flatText(paper?.discussion).join(" ")].filter((text) => text.trim());
}

function discussionLimitSentences(paper) {
  return sentences(discussionTexts(paper).join(" ")).filter((sentence) => LIMIT_SENTENCE.test(sentence));
}

// The closing sentence of a Discussion or Conclusion, when it is a limit.
function closingLimitSentences(paper) {
  return discussionTexts(paper).map((text) => sentences(text).at(-1)).filter((sentence) => sentence && LIMIT_SENTENCE.test(sentence));
}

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
  // The one or two sentences of limits the Discussion carries are not read as
  // retractions; everything else is.
  const limits = discussionLimitSentences(paper);
  const closingLimits = closingLimitSentences(paper);
  const retraction = hits(limits.slice(0, MAX_LIMIT_SENTENCES)
    .reduce((text, sentence) => text.replace(sentence, " "), all.replace(/\s+/g, " ")), RETRACTION);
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
        score: scoreFromViolations(retraction.length + (limitationsSection ? 1 : 0) + (limits.length > MAX_LIMIT_SENTENCES ? 1 : 0)
          + closingLimits.length, 12),
        reasons: [
          ...retraction.map((item) => `R6/R11: a sentence shrinks or excuses the paper's own result: ${item}`),
          ...(limitationsSection ? ["Section 7: the paper carries a limitations section; scope is defined once where the problem is, a weakness is answered with an experiment, and the limits of the work take one or two sentences of the Discussion"] : []),
          ...(limits.length > MAX_LIMIT_SENTENCES
            ? [`Section 7 (owner decision 2026-12-04): the Discussion states limits of the work in ${limits.length} sentences; one or two, after the claim is restated`]
            : []),
          ...closingLimits.map((sentence) => `Section 7 (owner decision 2026-12-04): the Discussion ends on a limit of the work ("${sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence}");`
            + " the one or two sentences of limits sit before its close, and its last sentence states what the result establishes or what its reader does with it"),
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

// The panel letters a caption describes: "a, Schematic of ...", "(b) Comparison
// of ...", "**c**, ...", "c and d, ...", "a-c, ...", "Panel d shows ...". The
// article "a" is followed by a word, a panel letter by punctuation.
function captionPanelLetters(caption) {
  const text = String(caption || "");
  const letters = new Set();
  const group = "[A-Za-z](?:\\s*(?:,|and|&|to|[\\u2013\\u2014-])\\s*[A-Za-z](?![A-Za-z]))*";
  const forms = [
    new RegExp(`\\((${group})\\)`, "g"),
    new RegExp(`\\*\\*\\(?(${group})\\)?[,.:|]?\\*\\*`, "g"),
    new RegExp(`(?<![\\w'\\u2019.(*])(${group})(?=\\s*[,:|)]|\\.\\s+[A-Z(])`, "g"),
    new RegExp(`\\b[Pp]anels?\\s+(${group})(?![A-Za-z])`, "g"),
  ];
  for (const form of forms) {
    for (const [, run] of text.matchAll(form)) {
      let previous = null;
      let ranged = false;
      for (const token of run.match(/and|to|[A-Za-z]|[,&\u2013\u2014-]/g) || []) {
        if (!/^[A-Za-z]$/.test(token)) {
          ranged = /^(?:to|[\u2013\u2014-])$/.test(token);
          continue;
        }
        const letter = token.toLowerCase();
        if (ranged && previous) {
          for (let code = previous.charCodeAt(0) + 1; code < letter.charCodeAt(0); code += 1) letters.add(String.fromCharCode(code));
        }
        letters.add(letter);
        previous = letter;
        ranged = false;
      }
    }
  }
  return letters;
}

// Section 8.8, the caption contract: a caption opens with the bold title
// phrase, describes every panel by its letter and runs about 80 to 150 words.
// What it says of each panel is the reviewer's to read; that it says something
// of each is counted here, on the panels the figure kit laid out
// (figure_build.js) or those the illustrator declares. The bounds leave a
// quarter either side of the guide's "about".
const CAPTION_WORDS = { stated: "about 80 to 150", fewest: 60, most: 190 };
function captionContractProblems(paper) {
  return asArray(paper?.figures)
    .map((figure, index) => {
      if (!figure?.path) return null;
      const built = figureBuild(figure).manifest;
      const letters = asArray(built ? built.panels : figure.panels)
        .map((panel) => String(panel?.letter || "").trim().toLowerCase())
        .filter((letter) => /^[a-z]$/.test(letter));
      if (letters.length < 2) return null;
      const caption = String(figure.caption || "");
      const problems = [];
      if (!/^\s*\*\*[^*]+\*\*/.test(caption)) problems.push("no bold title phrase");
      const described = captionPanelLetters(caption);
      const missing = letters.filter((letter) => !described.has(letter));
      if (missing.length) problems.push(`${missing.length === 1 ? "panel" : "panels"} ${missing.join(", ")} not described`);
      const words = (caption.replace(/\*\*/g, " ").match(/[A-Za-z0-9][^\s]*/g) || []).length;
      if (words < CAPTION_WORDS.fewest || words > CAPTION_WORDS.most) problems.push(`${words} words`);
      return problems.length ? { figure_number: index + 1, problems } : null;
    })
    .filter(Boolean);
}

// One reason names every figure (as figureCompositionReasons does): the cycle
// status shows the first four blockers of a paper.
function figureTextReasons(paper) {
  const panels = uncitedPanels(paper);
  const captions = captionContractProblems(paper);
  const reasons = [];
  if (panels.length) {
    const single = panels.length === 1 && panels[0].panels.length === 1;
    reasons.push(`Section 8.8: ${panels.map(({ figure_number: number, panels: letters }) =>
      `Figure ${number} ${letters.length === 1 ? "panel" : "panels"} ${letters.join(", ")}`).join("; ")}`
      + ` ${single ? "is" : "are"} not cited in the text; every panel is cited at the sentence it supports`
      + ` ("Figure ${panels[0].figure_number}${panels[0].panels[0]}")`);
  }
  if (captions.length) {
    reasons.push(`Section 8.8 (caption contract): ${captions.map(({ figure_number: number, problems }) =>
      `Figure ${number} (${problems.join("; ")})`).join(", ")}; a caption opens with a bold title phrase ("**...**"),`
      + ` describes every panel by its letter ("a, Schematic of ...") and runs ${CAPTION_WORDS.stated} words`);
  }
  return { reasons, findings: panels.length + captions.length };
}

// Section 8.8 (Space) and section 10 step 3: the body is within the page limit
// after the last figure change. Read from the compiled paper
// (document_artifacts/figures.js buildPaperPdf, venue_tex.js) against the limit
// the author records as a number; a limit recorded only as text cannot be
// checked, and is asked for (null records a venue that sets none).
function pageLimitReasons(paper) {
  const build = paper?.paper_pdf_build || {};
  const body = Number(build.body_pages);
  if (build.passed !== true || !Number.isInteger(body) || body < 1) return [];
  const format = paper?.target_venue?.format || {};
  const limit = Number(format.body_page_limit);
  const reasons = [];
  if (Number.isInteger(limit) && limit > 0) {
    if (body > limit) {
      reasons.push(`Section 8.8 (Space): the body of the compiled paper ends on page ${body} and the venue allows ${limit};`
        + " recover the space first from prose that duplicates a panel, then from captions");
    }
  } else if (format.body_page_limit === undefined && String(format.length_limit || "").trim()) {
    reasons.push("Section 8.8 (Space): the venue's length limit is recorded only as text; state"
      + " target_venue.format.body_page_limit, the number of pages the venue allows the body of this submission,"
      + ` so that the compiled paper (its body ends on page ${body}) is checked against it`);
  }
  // OWNER DECISION 2026-12-04: a paper uses the space its venue gives it.
  // MEASURED ON cycle-a-20260919, 2026-12-04: the body (2,340
  // words, three figures, no table, no algorithm) ended on page 5 of the 8 the
  // venue allows, while the supplement held seven items, four of them tables.
  // A body that ends two pages or more short of the limit leaves out evidence
  // the venue had room for; one page short is a finished paper.
  if (Number.isInteger(limit) && limit > 0 && body <= limit - 2) {
    const tables = asArray(paper?.tables).filter((table) => Array.isArray(table?.rows)).length;
    const algorithms = asArray(paper?.algorithms).length;
    const supplement = asArray(paper?.supplementary_material).map((item) => item?.id).filter(Boolean);
    reasons.push(`Section 8.8 (Space): the body of the compiled paper ends on page ${body} and the venue allows ${limit};`
      + " a submission spends the space its venue gives it on evidence a reader needs to check the claim: state the procedure"
      + ` as an algorithm${algorithms ? "" : " (the paper has none)"}, print the values the text compares in a table${tables ? "" : " (the paper has none)"},`
      + ` bring into the main text the results a reviewer would ask for that now sit only in the supplement${supplement.length ? ` (${supplement.join(", ")})` : ""},`
      + " and give each figure the sentences its panels support; never pad, repeat a result, or lengthen a caption to fill a page");
  }
  const oversize = Number(build.floats_too_large) || 0;
  if (oversize) {
    reasons.push(`Section 8.8 (Space): ${oversize} ${oversize === 1 ? "float is" : "floats are"} taller than the page in the compiled paper;`
      + " a figure and its caption fit on one page");
  }
  // OWNER DECISION 2026-12-04: a paper has no blank space. The compiled pages
  // are measured (document_artifacts/page_blank.js); the last page ends where
  // the paper ends and is not.
  const columns = { left: "its left column", right: "its right column", page: "its text area" };
  for (const blank of Array.isArray(build.blank_space) ? build.blank_space : []) {
    if (!blank || !Number.isInteger(blank.page) || !(blank.blank_fraction > 0)) continue;
    reasons.push(`Section 8.8 (Space): page ${blank.page} of the compiled paper leaves ${Math.round(blank.blank_fraction * 100)}% of`
      + ` ${columns[blank.column] || columns.page} empty; a paper has no blank space before its last page:`
      + " open the PDF at that page and close the gap with what the page holds (a figure that leaves the rest of its page"
      + " empty is recomposed to the height the page gives it; text is never padded to fill space)");
  }
  return reasons;
}

// "Table 2" and "Algorithm 1" cite the table or algorithm of that id or of
// that place in the list (venue_tex.js resolves both).
function citesNumbered(prose, word, id, number) {
  const names = [...new Set([String(id || ""), String(number)].filter(Boolean))]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\b${word}[ \\t]+(?:${names.join("|")})(?![\\w-])`).test(prose);
}

// OWNER DECISION 2026-12-04: the main text carries tables and algorithms.
// MEASURED ON cycle-a-20260919, 2026-12-04: three figures and no
// table or algorithm; the guide's R20 sends a comparison where the systems
// split to a table, and the paper had nowhere to print one. A paper states
// the procedure it introduces or runs as an algorithm, and prints the values
// its text compares in a table built from committed results (main_tables.js).
const MAX_TABLE_ROWS = 25;
function tableAndAlgorithmReasons(paper) {
  if (paper?.document_source !== "lane-authored") return [];
  const tables = asArray(paper?.tables);
  const algorithms = asArray(paper?.algorithms);
  const prose = figureCitationText(paper);
  const reasons = [];
  if (!algorithms.length) {
    reasons.push("Section 4 (Methods): the paper states its procedure only in prose; state the procedure the paper introduces"
      + " or runs - the method, or for an evaluation the protocol that produces its numbers - as Algorithm 1"
      + " (manuscript.algorithms: caption, inputs, outputs, numbered steps with their depth), cited in the Methods");
  }
  if (!tables.length) {
    reasons.push("Section 8.8: the main text has no table; print the values the text compares - every system on the"
      + " headline measures, a comparison where the systems split (R20), or the settings a reader needs to reproduce the"
      + " result - as a table (manuscript.tables: caption, csv written by a generator from committed results, source_artifacts)");
  }
  tables.forEach((table, index) => {
    const name = `Table ${table?.id || index + 1}`;
    if (table?.problem) {
      reasons.push(`Section 8.8: ${name} is not printed because ${table.problem}`);
      return;
    }
    const rows = Array.isArray(table?.rows) ? table.rows : [];
    const width = Math.max(0, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
    const widest = table?.span === "text" ? 12 : 7;
    if (rows.length - 1 > MAX_TABLE_ROWS) {
      reasons.push(`Section 8.8: ${name} has ${rows.length - 1} rows; a main-text table holds the rows the text compares`
        + ` (at most ${MAX_TABLE_ROWS}), and the full listing goes to the supplement`);
    }
    if (width > widest) {
      reasons.push(`Section 8.8: ${name} has ${width} columns, more than ${table?.span === "text" ? "the text width" : "one column"}`
        + ` sets legibly (at most ${widest}${table?.span === "text" ? "" : "; span: text sets it across both columns"})`);
    }
    if (!/^\*\*[^*]+\*\*/.test(String(table?.caption || ""))) {
      reasons.push(`Section 8.8: the caption of ${name} does not open with a bold title phrase stating what the table shows`);
    }
    if (!citesNumbered(prose, "Table", table?.id, index + 1)) {
      reasons.push(`Section 8.8: ${name} is not cited in the text; a table is the subject of the sentence that reads it`);
    }
  });
  algorithms.forEach((algorithm, index) => {
    const name = `Algorithm ${algorithm?.id || index + 1}`;
    const steps = asArray(algorithm?.steps).filter((step) => String(step?.text ?? step ?? "").trim());
    if (steps.length < 3) {
      reasons.push(`Section 4 (Methods): ${name} states ${steps.length} step${steps.length === 1 ? "" : "s"}; an algorithm states`
        + " the procedure a reader would implement, step by step");
    }
    if (!String(algorithm?.caption || "").trim()) reasons.push(`Section 4 (Methods): ${name} has no caption naming the procedure`);
    if (!citesNumbered(prose, "Algorithm", algorithm?.id, index + 1)) {
      reasons.push(`Section 4 (Methods): ${name} is not cited in the text; the Methods cite it where the procedure is described`);
    }
  });
  return reasons;
}

module.exports = {
  tableAndAlgorithmReasons, aiUseStatement, aiUseStatementReasons,
  guideChecks, manuscriptText, proseStatistics, figureCitationChecks, figureCompositionReasons, uncomposedFigures, uncitedFigures, uncitedPanels,
  captionPanelLetters, captionContractProblems, figureTextReasons, pageLimitReasons, RESEARCH_PROCESS,
};
