"use strict";

// An AI-use statement as the writing guide's R26 asks for it (owner decision
// 2026-12-04): the harness that produced the paper, named, with its repository.
const { HARNESS_REPOSITORY_URL } = require("../../src/policy/provenance");

const AI_USE_DISCLOSURE = Object.freeze({
  writing: "The study was carried out and the paper written by AI agents running in the autoresearchlab harness"
    + ` (${HARNESS_REPOSITORY_URL}) with minimal human intervention: a person set the research direction and the review standards.`,
  code: "Every number comes from the logged runs and recomputes from the reproduction archive, and every reference was verified against its indexed record.",
});

module.exports = { AI_USE_DISCLOSURE };
