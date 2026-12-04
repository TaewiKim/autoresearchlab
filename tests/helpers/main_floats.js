"use strict";

// The table and algorithm a finished paper carries in its main text (OWNER
// DECISION 2026-12-04; guide_checks.js tableAndAlgorithmReasons), for the
// fixtures whose subject is something else.

const fs = require("fs");
const path = require("path");

const CITES_MAIN_FLOATS = "Algorithm 1 states the paired reset procedure, and Table 1 compares the paired outcomes of both policies.";

const ALGORITHMS = [{
  id: "1", caption: "**Paired reset.** One matched start under both observation cuts.",
  inputs: ["fit $f$", "start $s$"], outputs: ["paired outcome $(y_0, y_1)$"],
  steps: [
    { text: "reset the simulator to start $s$" },
    { text: "for each cut $k \\in \\{0, 1\\}$" },
    { text: "run fit $f$ under cut $k$ and record $y_k$", depth: 1 },
    { text: "return $(y_0, y_1)$" },
  ],
}];

const TABLE_ROWS = [["Policy", "Success (%)", "Starts"], ["Cut", "91.2", "120"], ["Uncut", "80.1", "120"]];
const TABLE_CAPTION = "**Paired outcomes.** Terminal success of each policy on the matched starts.";

// Set on a paper record directly: the rows as the fold reads them, and the
// sentence that cites both.
const MAIN_FLOATS = {
  body: CITES_MAIN_FLOATS,
  algorithms: ALGORITHMS,
  tables: [{ id: "1", caption: TABLE_CAPTION, rows: TABLE_ROWS }],
};

// Supplied by an author lane: the table names the CSV the lane wrote.
const LANE_FLOATS = {
  algorithms: ALGORITHMS,
  tables: [{ id: "1", caption: TABLE_CAPTION, csv: "tables/main-1.csv" }],
};

function writeLaneFloats(laneDir) {
  fs.mkdirSync(path.join(laneDir, "tables"), { recursive: true });
  fs.writeFileSync(path.join(laneDir, "tables", "main-1.csv"), `${TABLE_ROWS.map((row) => row.join(",")).join("\n")}\n`);
  return laneDir;
}

// The case for the claim at the bar, as a novelty referee scores it
// (presentation standard, section 3.1).
const CASE_AT_THE_BAR = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`A${index + 1}`, 4]));

// The novelty referee's verdict on the result against the venue's bar for
// significance (document_reviews/venue_significance.js): at the bar.
const MEETS_THE_BAR = Object.freeze({ verdict: "meets", basis: "the evaluation has the reach the venue publishes" });

module.exports = { CASE_AT_THE_BAR, MEETS_THE_BAR, CITES_MAIN_FLOATS, MAIN_FLOATS, LANE_FLOATS, writeLaneFloats };
