"use strict";

const { referenceQuality } = require("../reference_policy");

const HIGH_IMPACT_THRESHOLD = 90;
let paperFigureDeckQuality = () => ({ complete: false, reasons: [] });

function configureDocumentReviewComments(options = {}) {
  if (typeof options.paperFigureDeckQuality === "function") {
    paperFigureDeckQuality = options.paperFigureDeckQuality;
  }
}

function asArray(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function severityForScore(score) {
  const numeric = Number(score || 0);
  if (numeric < 70) return "major";
  if (numeric < 90) return "substantive";
  if (numeric < 97) return "minor";
  return "commendation";
}

function sectionComment({
  prefix,
  index,
  section,
  rubricItem,
  summary,
  evidenceObserved = [],
  strengths = [],
  concerns = [],
  requiredRevisions = [],
  suggestedRevisions = [],
  suggestedAdditionalAnalysis = [],
  severityOverride = null,
}) {
  return {
    comment_id: `${prefix}-${String(index + 1).padStart(2, "0")}-${String(section || "section").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`,
    section,
    rubric_item: rubricItem?.name || null,
    score: Number(rubricItem?.score || 0),
    severity: severityOverride || severityForScore(rubricItem?.score),
    summary,
    evidence_observed: asArray(evidenceObserved),
    strengths: asArray(strengths),
    concerns: asArray(concerns),
    required_revisions: asArray(requiredRevisions),
    suggested_revisions: asArray(suggestedRevisions),
    suggested_additional_analysis: asArray(suggestedAdditionalAnalysis),
    author_response_expected: true,
  };
}

function rubricByName(rubric) {
  const out = new Map();
  for (const item of asArray(rubric)) out.set(item.name, item);
  return out;
}

function buildReportReviewComments(report, rubric) {
  if (!report) {
    return [
      sectionComment({
        prefix: "report-review",
        index: 0,
        section: "artifact",
        rubricItem: asArray(rubric)[0],
        summary: "No report artifact was available for high-impact review.",
        concerns: ["The report gate cannot assess claim framing, evidence traceability, or limitations without a JSON report artifact."],
        requiredRevisions: ["Generate the research report artifact before requesting report-gate approval."],
      }),
    ];
  }
  const byName = rubricByName(rubric);
  return [
    sectionComment({
      prefix: "report-review",
      index: 0,
      section: "executive_summary",
      rubricItem: byName.get("executive_decision_value"),
      summary: "The executive summary is reviewed for decision value rather than narrative polish.",
      evidenceObserved: [String(report.executive_summary || "").slice(0, 280)],
      strengths: ["The summary foregrounds the promoted claim and its scoped decision use."],
      concerns: asArray(byName.get("executive_decision_value")?.reasons),
      requiredRevisions: asArray(byName.get("executive_decision_value")?.reasons).map((reason) => `Resolve: ${reason}`),
      suggestedRevisions: ["Keep the opening paragraph focused on what the evidence changes, not the full study history."],
    }),
    sectionComment({
      prefix: "report-review",
      index: 1,
      section: "evidence_traceability",
      rubricItem: byName.get("evidence_traceability"),
      summary: "Evidence traceability is reviewed against direct artifact links and quantitative auditability.",
      evidenceObserved: Object.values(report.evidence_artifacts || {}).filter(Boolean),
      strengths: ["The report links the claim to generated evidence artifacts rather than unsupported prose."],
      concerns: asArray(byName.get("evidence_traceability")?.reasons),
      requiredRevisions: asArray(byName.get("evidence_traceability")?.reasons).map((reason) => `Resolve: ${reason}`),
      suggestedRevisions: ["Keep source table paths near the corresponding quantitative claims."],
    }),
    sectionComment({
      prefix: "report-review",
      index: 2,
      section: "limitations",
      rubricItem: byName.get("bias_and_limitations"),
      summary: "Limitations are reviewed for explicit bias, validity, and overclaim control.",
      evidenceObserved: asArray(report.limitations).slice(0, 6),
      strengths: ["The report states single-source and normalization threats explicitly."],
      concerns: asArray(byName.get("bias_and_limitations")?.reasons),
      requiredRevisions: asArray(byName.get("bias_and_limitations")?.reasons).map((reason) => `Resolve: ${reason}`),
      suggestedRevisions: ["Maintain a clear distinction between dataset-internal reproducibility and population-level validation."],
    }),
  ];
}

function buildEditorialRiskComment(paper, editorialRisk, index) {
  const warnings = asArray(editorialRisk?.warnings);
  if (!paper || warnings.length === 0) return null;
  const suggestedAdditionalAnalysis = [];
  if (editorialRisk?.completed_external_validation !== true) {
    suggestedAdditionalAnalysis.push(
      "Add an independent public dataset, orthogonal validation slice, stricter sensitivity check, or a clearly documented failed search showing why external validation is not available.",
    );
  }
  if (/model-based|design metadata|additional model/i.test(warnings.join(" "))) {
    suggestedAdditionalAnalysis.push(
      "Recover the required design metadata or add a formal model-feasibility appendix with exact missing fields and source-file evidence.",
    );
  }
  return sectionComment({
    prefix: "paper-review",
    index,
    section: "editorial_readiness",
    rubricItem: { name: "editorial_risk_cap", score: Number(editorialRisk?.score_cap || 0) },
    summary: "The manuscript may pass papergate mechanics while still carrying high-impact editorial risks that should limit the final paper score.",
    evidenceObserved: warnings,
    strengths: ["The paper is scoped as a narrow, internally reproducible secondary-analysis manuscript rather than an overclaimed mechanism paper."],
    concerns: warnings,
    requiredRevisions: Number(editorialRisk?.score_cap || 0) < HIGH_IMPACT_THRESHOLD
      ? warnings.map((reason) => `Resolve before gate approval: ${reason}`)
      : [],
    suggestedRevisions: [
      "Keep the submission class explicit as a brief report or research letter unless independent validation is added.",
      "Do not let a clean checklist score erase sample-size, single-source, source-ethics, or deferred count-model limitations.",
    ],
    suggestedAdditionalAnalysis,
    severityOverride: Number(editorialRisk?.score_cap || 0) < HIGH_IMPACT_THRESHOLD ? "major" : "substantive",
  });
}

function buildPaperReviewComments(paper, rubric, editorialRisk = null) {
  if (!paper) {
    return [
      sectionComment({
        prefix: "paper-review",
        index: 0,
        section: "artifact",
        rubricItem: asArray(rubric)[0],
        summary: "No manuscript artifact was available for high-impact journal review.",
        concerns: ["The paper gate cannot review abstract, methods, results, figures, or availability without a manuscript JSON artifact."],
        requiredRevisions: ["Generate the manuscript JSON/Markdown/TeX artifacts before requesting papergate approval."],
      }),
    ];
  }
  // OWNER DECISION 2026-12-01: one comment per rubric item, in the words of the
  // writing guide v15 check that produced it (document_reviews/guide_checks.js).
  // The comments this replaces carried fixed advice from a biomedical template --
  // build a PPTX figure deck, keep the claim "dataset-internal", run a Fisher
  // test, state the limitations -- and reached author lanes as required
  // revisions that the guide forbids. Each comment now asks only for what its
  // check found, and names the guide's rule.
  const SECTIONS = {
    title_abstract_framing: ["title_abstract", "The title and abstract follow the venue's form and the abstract reports the strongest measured result with its number (writing guide R1, section 2)."],
    no_research_process: ["research_process", "The paper, its captions and its supplement describe the final method under the final protocol and nothing about how the work got there (R10, section 10 step 0)."],
    strong_results_only: ["claim_strength", "Only strong results that agree with the claim are reported, at the strength their evidence supports; no sentence shrinks or excuses the result, there is no limitations section, and the limits of the work take one or two sentences of the Discussion, which does not end on them (R6, R11, section 7)."],
    positive_comparatives: ["comparatives", "Results about the method are stated in positive or neutral form, with both compared values printed (R19)."],
    one_story_dry_results: ["one_story", "The abstract, introduction and discussion tell one problem, bottleneck and solution; no novelty words, and no interpretation is added to a number (R28)."],
    prose_register: ["prose", "Sentences are written the way the field writes them, with connectives instead of semicolons, colons and dashes, no conversational frames and no stage-setting (R17, R27)."],
    core_result: ["statistical_results", "The paper reports a core quantitative result bound to committed artifacts."],
    references_verified: ["references", "Every reference resolves and is verified against its publisher or index record and against what it is cited for (R24)."],
    figures_cited_and_reproducible: ["figures_tables", "Every figure is drawn from a committed artifact by a generator on disk, and is the subject of a sentence in the text (section 8.8, R27 g)."],
    figure_set_composition: ["figures_tables", "Every main figure is a composite that answers one question in several lettered panels (writing guide section 8, L1)."],
    figure_build_checks: ["figures_tables", "Every main figure is built on the figure kit, whose layout checks fail the build (writing guide section 8.7)."],
    figure_design_process: ["figures_tables", "Every figure is designed from a brief against alternatives, drawn with the paper's one style sheet and critiqued at printed size before it is finished (presentation standard, sections 1 and 4.1)."],
    figure_captions_and_panel_citations: ["figures_tables", "Every panel is cited in the text at the sentence it supports, and every caption opens with a bold title phrase and describes each panel by its letter (writing guide section 8.8)."],
    venue_page_limit: ["venue_format", "The body of the compiled paper ends within the venue's page limit, and every figure fits a page with its caption (writing guide section 8.8, section 10 step 3)."],
    tables_and_algorithms: ["figures_tables", "The main text states its procedure as an algorithm and prints the values it compares in tables built from committed results, each cited in the text (OWNER DECISION 2026-12-04; writing guide R20, section 8.8)."],
    data_code_availability: ["data_code_availability", "Data and code availability is stated with stable identifiers."],
    writing_guide_text: ["writing_guide", "An independent reviewer read the rendered paper against the owner's writing guide v15 (docs/writing-guide/author.md); each item names its rule and where it is."],
    writing_guide_figures: ["figures_tables", "An independent reviewer read every figure against the writing guide's figure protocol (section 8, docs/writing-guide/illustrator.md); each item names its rule and figure."],
    referee_review_text: ["referee_review", "Independent referees read the rendered paper for novelty and significance and for experiments and statistics, as reviewers of its venue would, and a meta-reviewer checked each required change against source and data (writing guide R13, R14, section 10); each item names where it is, the evidence and the fix."],
    referee_review_figures: ["figures_tables", "The referees' required changes to the figures, checked by the meta-reviewer (writing guide R13, R14, section 10); each item names the figure, the evidence and the fix."],
  };
  const comments = asArray(rubric).map((item, index) => {
    const [section, summary] = SECTIONS[item?.name] || [String(item?.name || "section"), `Rubric item ${item?.name}.`];
    const reasons = asArray(item?.reasons);
    return sectionComment({
      prefix: "paper-review",
      index,
      section,
      rubricItem: item,
      summary,
      concerns: reasons,
      requiredRevisions: reasons.map((reason) => `Resolve: ${reason}`),
    });
  });
  const riskComment = buildEditorialRiskComment(paper, editorialRisk, comments.length);
  return riskComment ? comments.concat(riskComment) : comments;
}

module.exports = {
  configureDocumentReviewComments,
  severityForScore,
  sectionComment,
  rubricByName,
  buildReportReviewComments,
  buildEditorialRiskComment,
  buildPaperReviewComments,
};
