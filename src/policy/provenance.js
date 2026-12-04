"use strict";

// How a paper this harness wrote says it was written.
//
// OWNER DECISION 2026-12-04: the AI-use statement says that the paper was
// produced by the autoresearchlab harness with minimal human intervention, and
// gives the harness's public repository (writing guide R26; native:
// runtime/codex_prompt.rs AUTHOR_OUTPUT_CONTRACT item 9).
//
// MEASURED ON cycle-a-20260919, 2026-12-04: the paper's statement
// read "Generative AI assisted with editorial work. The authors inspected the
// manuscript" and "assisted with parts of the analysis code. The authors
// inspected and tested the code", on a paper whose hypothesis, experiments,
// code, figures and text were all produced by lanes of this harness. The
// guide's rule asked for exactly that wording.

const HARNESS_NAME = "autoresearchlab";
const HARNESS_REPOSITORY_URL = "https://github.com/TaewiKim/autoresearchlab";

module.exports = { HARNESS_NAME, HARNESS_REPOSITORY_URL };
