"use strict";

// How many reviews a gate is meant to take, and what a review is counted as.
//
// MEASURED ON cycle-a-20260919, 2026-09-19 to 2026-12-04: the research
// gate's review was rebuilt 2,613 times and 2,106 rubric reviewers ran before a
// lead passed; the paper's review was rebuilt 241 times, 85 of them a new
// writing-guide review of a new render. 1,147 of the rubric reviews judged a
// lead, rubric and validation that the same rubric had already judged, 908 were
// rulings on a director's objection with no new measurement behind it, and one
// writing rule (R27) was held open for seventeen renders in a row.
//
// OWNER DECISION 2026-12-04: the research gate is to be passed within about a
// hundred reviews and the paper gate within about twenty. These are targets a
// cycle is built to meet, not limits it is cut off at: a review is asked for
// only when there is something new to judge, a review rules on what the last
// one left open before it adds anything, and what the writers were handed twice
// comes back as the exact change. A cycle past its target keeps running and
// says so.
//
// One review is one judgement of one submission: for the research gate, the
// rubric reviewers' reading of one lead on one measurement; for the paper, the
// reviewers' reading of one render.
const REVIEW_ROUND_TARGETS = Object.freeze({ research_gate: 100, paper_gate: 20 });

function reviewPace(gate, used) {
  const target = REVIEW_ROUND_TARGETS[gate];
  const count = Math.max(0, Number(used) || 0);
  return {
    gate,
    target,
    used: count,
    remaining: Math.max(0, target - count),
    over_target: count > target,
  };
}

module.exports = { REVIEW_ROUND_TARGETS, reviewPace };
