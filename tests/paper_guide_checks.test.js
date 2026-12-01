"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");

const { guideChecks, uncitedFigures } = require("../src/reporting/document_reviews/guide_checks");

// OWNER DECISION 2026-12-01: the paper gate checks the writing guide v15.
const item = (checks, name) => checks.items.find((entry) => entry.name === name);
const prose = (n) => Array.from({ length: n }, (_, k) =>
  `To test whether the recoded observation changes the policy gap, the comparison held the checkpoints and physical starts fixed for block ${k} and measured terminal success on every eligible start.`).join(" ");

test("research-process wording fails R10 and names what it found", () => {
  const checks = guideChecks({ results: [`${prose(20)} The analysis was pre-registered, and the failed runs were rerun after a bug fix.`] });
  const r10 = item(checks, "no_research_process");
  assert.ok(r10.score < 80);
  assert.ok(r10.reasons.some((reason) => /pre-registration/.test(reason)));
  assert.ok(r10.reasons.some((reason) => /rerun/.test(reason)));
  assert.equal(item(guideChecks({ results: [prose(20)] }), "no_research_process").score, 100);
});

test("a limitations section and hedges fail section 7; novelty words fail R28; negatives fail R19", () => {
  const checks = guideChecks({
    results: [`${prose(20)} This novel method is the first to do so, which demonstrates the effect. It falls short of the baseline and is worse than retrieval. The result is hypothesis-generating.`],
    limitations: ["single-source"],
  });
  assert.ok(item(checks, "strong_results_only").reasons.some((reason) => /limitations section/.test(reason)));
  assert.ok(item(checks, "strong_results_only").reasons.some((reason) => /hypothesis-generating|caveat/.test(reason)));
  assert.ok(item(checks, "one_story_dry_results").score < 80);
  assert.ok(item(checks, "positive_comparatives").reasons.length >= 2);
});

test("R27 counts are taken on the body and stage-setting is flagged", () => {
  const choppy = `${prose(10)} ${"Gated calls; out of scope: yes - no. ".repeat(40)} Put differently, notably, the key question is this.`;
  const register = item(guideChecks({ results: [choppy] }), "prose_register");
  assert.ok(register.reasons.some((reason) => /semicolons/.test(reason)));
  assert.ok(register.reasons.some((reason) => /stage-setting|signposting/.test(reason)));
  assert.equal(item(guideChecks({ results: [prose(20)] }), "prose_register").reasons.length, 0);
});

test("every figure must be the subject of a sentence", () => {
  const paper = { figure_panels: [{}, {}, {}], results: ["Figure 1 shows the gap. As shown in Fig. 3, it holds."] };
  assert.deepEqual(uncitedFigures(paper), [2]);
});

test("a limitations section the venue requires is not a breach of section 7", () => {
  const venue = { format: { section_structure: "The author page requires ... a Limitations section." } };
  const checks = guideChecks({ results: [prose(20)], limitations: ["scope of the panel"], target_venue: venue });
  assert.ok(!item(checks, "strong_results_only").reasons.some((reason) => /limitations section/.test(reason)));
});

