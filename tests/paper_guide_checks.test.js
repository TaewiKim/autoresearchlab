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

// OWNER DECISION 2026-12-04: the Discussion states the limits of the work in
// one or two sentences; nowhere else, never a third, and never as its last word.
test("the Discussion states the limits of the work in one or two sentences, and does not end on them", () => {
  const limits = [
    "This work does not establish the effect outside simulated planar pushing.",
    "A second task with its own reset distribution was not tested.",
    "The claim is limited to the two recipes compared.",
  ];
  const paper = (discussion, results = "", close = closing) => ({ sections: [
    { heading: "Results", text: `${prose(20)} ${results}` },
    { heading: "Discussion", text: `The paired comparison measures how much the convention changes the gap. ${discussion} ${close}` },
  ] });
  const closing = "A benchmark that reports both conventions lets its reader compare policies across papers.";
  const strong = (value) => item(guideChecks(value), "strong_results_only");
  // One or two sentences of limits in the Discussion are the paper's limits, not retractions.
  assert.deepEqual(strong(paper(limits.slice(0, 2).join(" "))).reasons, []);
  assert.equal(strong(paper(limits[0])).score, 100);
  // The same two sentences as the Discussion's last word are held.
  const ending = strong(paper(limits.slice(0, 2).join(" "), "", ""));
  assert.deepEqual(ending.reasons.map((reason) => reason.replace(/ \("[^"]*"\);/, ";")), [
    "Section 7 (owner decision 2026-12-04): the Discussion ends on a limit of the work; the one or two sentences of limits sit before its close,"
      + " and its last sentence states what the result establishes or what its reader does with it",
  ]);
  assert.ok(ending.score < 100);
  // A third is one too many.
  const three = strong(paper(limits.join(" ")));
  assert.ok(three.reasons.some((reason) => /^Section 7 \(owner decision 2026-12-04\): the Discussion states limits of the work in 3 sentences; one or two/.test(reason)));
  assert.ok(three.score < 100);
  // The same sentence in the results is still a sentence that shrinks the result.
  assert.ok(strong(paper("", limits[0])).reasons.some((reason) => /^R6\/R11: .*limitation or caveat framing/.test(reason)));
  // And a limitations section is still not a way to say it.
  assert.ok(strong({ ...paper(limits[0]), limitations: ["single task"] }).reasons.some((reason) => /limitations section/.test(reason)));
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

