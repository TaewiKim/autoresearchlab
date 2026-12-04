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

// The byline is the owner's. OWNER DECISION 2026-12-04: names, affiliations
// and author order are entered by the owner at submission; the harness prints
// this line in a venue that reviews with names, and no lane writes names.
// MEASURED ON cycle-a-20260919, 2026-12-04: the writing-guide review
// of the SMC render asked for the empty byline to be filled (W8), and author
// 354 returned its revision as a draft because "owner-approved submitting
// names, affiliations and author order are required".
const BYLINE_PLACEHOLDER = "Author names and affiliations are entered at submission";

module.exports = { BYLINE_PLACEHOLDER, HARNESS_NAME, HARNESS_REPOSITORY_URL };
