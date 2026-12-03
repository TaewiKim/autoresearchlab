"use strict";

// Whether each figure of the paper went through the design method of the
// presentation standard (docs/presentation-standard.md, sections 1 and 4.1).
//
// OWNER DECISION 2026-12-03: how each figure shows its result matters as much
// as what it shows; the illustrator is a role of its own for that reason.
// MEASURED ON cycle-a-20260919, 2026-12-03
// (followup-illustrator-218): a lane of fourteen minutes drew three composites
// straight from the result tables. Nothing it returned said what each figure
// was for, which other designs were weighed, or what it saw when it looked at
// its render; every layout check passed and the owner judged the set far
// under the level of a selective venue.
//
// What a design is worth is the independent review's to score (the
// presentation part of guide_review.js). Read here is only that the work was
// done: the venue and the field were looked up, one style sheet was fixed for
// the paper, and each figure has a brief with alternatives and at least two
// rounds of critique on its render.

const MIN_CANDIDATES = 3;
const MIN_CRITIQUE_ROUNDS = 2;
const BAR = 4;

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function scored(round) {
  const scores = round && typeof round.scores === "object" && round.scores ? round.scores : {};
  return Object.entries(scores)
    .map(([dimension, score]) => [String(dimension).toUpperCase(), Number(score)])
    .filter(([dimension, score]) => /^F\d+$/.test(dimension) && Number.isFinite(score) && score >= 1 && score <= 5);
}

function designProblems(figure) {
  const problems = [];
  const brief = figure?.design_brief && typeof figure.design_brief === "object" ? figure.design_brief : {};
  if (!text(brief.message)) problems.push("no message");
  const candidates = asArray(brief.candidates).filter((candidate) => text(candidate?.design));
  if (candidates.length < MIN_CANDIDATES) {
    problems.push(`${candidates.length} candidate design${candidates.length === 1 ? "" : "s"}`);
  }
  if (!text(brief.chosen)) problems.push("no chosen design");
  const rounds = asArray(figure?.critique_rounds).filter((round) => scored(round).length > 0);
  if (rounds.length < MIN_CRITIQUE_ROUNDS) {
    problems.push(`${rounds.length} critique round${rounds.length === 1 ? "" : "s"}`);
  } else {
    // The illustrator's own last look: a dimension it left under the bar is
    // either raised or recorded with what holds it there.
    const under = scored(rounds[rounds.length - 1]).filter(([, score]) => score < BAR).map(([dimension]) => dimension);
    if (under.length && !text(figure?.below_bar)) problems.push(`${under.join(", ")} left under ${BAR} with no reason`);
  }
  return problems;
}

function figureDesignReasons(paper) {
  const figures = asArray(paper?.figures)
    .map((figure, index) => ({ figure, id: figure?.id || `figure-${index + 1}` }))
    .filter(({ figure }) => figure?.path);
  if (!figures.length) return [];
  const reasons = [];
  const profile = paper?.venue_figure_profile && typeof paper.venue_figure_profile === "object" ? paper.venue_figure_profile : null;
  const sheet = paper?.figure_style_sheet && typeof paper.figure_style_sheet === "object" ? paper.figure_style_sheet : null;
  const calibration = [];
  if (!profile || !(asArray(profile.instructions_read).length || text(profile.not_reached))) {
    calibration.push("no venue figure profile (the venue's author and artwork instructions: widths, type, panel labels, colour)");
  } else if (!(asArray(profile.field_idiom).length || text(profile.not_reached))) {
    calibration.push("no field idiom (what a reader of the venue expects to see for this kind of result)");
  }
  if (!sheet || !asArray(sheet.type_family).length || !asArray(sheet.palette).length || !text(sheet.derived_from)) {
    calibration.push("no paper style sheet (type family, sizes, strokes, palette with the meaning of each colour, panel-label format)");
  }
  if (calibration.length) {
    reasons.push(`Presentation standard, section 1: the figure set has ${calibration.join(" and ")};`
      + " calibrate to the venue and the field first, fix one style sheet for the paper and return both"
      + " (venue_figure_profile, style_sheet)");
  }
  const undesigned = figures
    .map(({ figure, id }) => ({ id, problems: designProblems(figure) }))
    .filter(({ problems }) => problems.length);
  if (undesigned.length) {
    reasons.push(`Presentation standard, section 4.1: ${undesigned.length === 1 ? "figure" : "figures"} ${
      undesigned.map(({ id, problems }) => `${id} (${problems.join("; ")})`).join(", ")
    } ${undesigned.length === 1 ? "was" : "were"} not designed and critiqued; each figure has a design brief (its message,`
      + ` the evidence, the reader's questions, at least ${MIN_CANDIDATES} candidate designs and the one chosen) written before it is`
      + ` plotted, and at least ${MIN_CRITIQUE_ROUNDS} critique rounds on its render at printed size, each scored F1 to F9`);
  }
  return reasons;
}

module.exports = { figureDesignReasons, designProblems, MIN_CANDIDATES, MIN_CRITIQUE_ROUNDS };
