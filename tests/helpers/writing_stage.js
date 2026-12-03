"use strict";
const fs = require("fs");
const path = require("path");
const { FULL_DRAFT_ACTION, STAGE_ATTEMPTS, fullDraftKey } = require("../../src/reporting/document_reviews/writing_rounds");

// Put a fixture past the whole-paper stages (src/reporting/document_reviews/
// writing_rounds.js), for a test about the review loop that follows them: the
// full-draft stage was attempted its full number of times and given up, so the
// paper review issues its repairs as it did before the stages existed. Call it
// after the lead is in place; the stage is keyed to the lead.
function pastWritingStages(root, cycleId, atMs = Date.parse("2026-01-01T00:00:00Z")) {
  const key = fullDraftKey({ root, cycleId });
  for (let attempt = 1; attempt <= STAGE_ATTEMPTS; attempt += 1) {
    const dir = path.join(root, "lanes", cycleId, `followup-author-90${attempt}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "role-plan.json"), JSON.stringify({
      action_type: FULL_DRAFT_ACTION, source_brief_id: "paper-review",
      // As the dispatcher writes it: the review's action under the queued one.
      planner_metadata: { review_action: { brief_id: "paper-review", type: FULL_DRAFT_ACTION,
        review_action: { type: FULL_DRAFT_ACTION, writing_stage: { draft_key: key } } } },
    }));
    fs.writeFileSync(path.join(dir, "lane-contract.json"), "{}");
    const at = new Date(atMs + attempt * 60_000);
    fs.utimesSync(path.join(dir, "lane-contract.json"), at, at);
    fs.writeFileSync(path.join(dir, "final-status.json"), JSON.stringify({ status: "failed" }));
  }
}

module.exports = { pastWritingStages };
