"use strict";

// Every verified experiment the cycle ran, in one place the writers can read.
//
// OWNER DECISION 2026-12-02: the author writes the paper from the cycle's whole
// body of evidence, not from the current lead's runs alone. MEASURED ON
// cycle-a-20260919, 2026-12-02: the cycle had 881 runner lanes, 238 of
// them verified or passed, mostly on coverage, support distance and architecture
// (support 590, coverage 440, diffusion 366 keyword hits), while the manuscript
// was given the five yaw-cut runs bound to the lead's analysis contract. Its
// author and illustrator then stopped, asking for a refit the director had
// declined four times, with the rest of the evidence never in front of them.
//
// One entry per verified run: what it claimed (its analysis contract), on what
// data, what it measured (the contrasts it reports, with estimate, interval and
// sample size), how it was checked, and where its artifacts are. Entries are
// reused while a run's result file is unchanged, so a refresh reads only new runs.

const fs = require("fs");
const path = require("path");

const RUNNER_LANE = /(^|-)runner-\d+$/;
const MAX_CONTRASTS = 6;
const CATALOG_SCHEMA = 3;

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function text(value, limit = 400) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, limit);
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// Contrasts a run reports: any object carrying an estimate, with its interval
// and sample size when present. Searched in the places runners write them.
function reportedContrasts(result) {
  const found = [];
  const visit = (value, depth) => {
    if (found.length >= MAX_CONTRASTS || depth > 6 || value == null) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    const estimate = finite(value.estimate ?? value.point_estimate ?? value.effect);
    if (estimate != null) {
      const lower = finite(value.ci_lower ?? value.lower ?? value.simultaneous_lower ?? value.lower_bound ?? value.ci_low);
      const upper = finite(value.ci_upper ?? value.upper ?? value.simultaneous_upper ?? value.upper_bound ?? value.ci_high);
      found.push({
        contrast: text(value.contrast_id || value.name || value.label || value.contrast || "", 120) || null,
        estimate,
        interval: lower != null && upper != null ? [lower, upper] : null,
        n: finite(value.n_analyzed ?? value.n ?? value.n_eligible ?? value.sample_size),
        status: text(value.status || value.decision || value.estimability || "", 60) || null,
      });
      return;
    }
    for (const key of Object.keys(value)) visit(value[key], depth + 1);
  };
  for (const execution of asArray(result?.blueprint_executions)) visit(execution?.metrics, 0);
  if (found.length < MAX_CONTRASTS) visit(result?.primary_scientist_result, 0);
  if (found.length < MAX_CONTRASTS) visit(result?.hypothesis_results, 0);
  return found.slice(0, MAX_CONTRASTS);
}

// One CSV line, with double-quoted fields.
function csvCells(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cell); cell = ""; } else cell += ch;
  }
  cells.push(cell);
  return cells.map((item) => item.trim());
}

// MEASURED 2026-12-02: the runners put their measured contrasts in blueprint
// tables, not in result.json -- Runner 872's positive-yaw gap change (+0.314,
// simultaneous interval 0.061 to 0.568, 46 seeds) is a row of
// primary_contrasts.csv, while its result.json metrics carry only seed counts.
// A table whose header names an estimate is read as rows of contrasts.
function tableContrasts(tablePaths) {
  const found = [];
  const pick = (row, names) => {
    for (const name of names) if (row[name] != null && row[name] !== "") return row[name];
    return null;
  };
  // Headline tables first: a run also writes per-look, per-seed and resampling
  // tables, whose rows are steps toward the result, not the result.
  const rank = (tablePath) => {
    const name = path.basename(tablePath).toLowerCase();
    if (/look|sequence|seed|boot|perm|cluster|trace|gate|draw|iter|fold|leave_one/.test(name)) return 2;
    if (/primary|headline|contrast|estimate|effect|result|summary|inference|interval/.test(name)) return 0;
    return 1;
  };
  const ordered = [...tablePaths].sort((a, b) => rank(a) - rank(b));
  for (const tablePath of ordered) {
    if (rank(tablePath) === 2 && found.length) break;
    if (found.length >= MAX_CONTRASTS ||!/\.csv$/i.test(tablePath)) continue;
    let lines;
    try {
      if (fs.statSync(tablePath).size > 4 * 1024 * 1024) continue;
      lines = fs.readFileSync(tablePath, "utf8").split(/\r?\n/).filter(Boolean);
    } catch {
      continue;
    }
    const header = csvCells(lines[0] || "");
    const estimateColumn = header.find((name) => /^(estimate|point_estimate|effect|mean_difference|difference)$/i.test(name));
    if (!estimateColumn) continue;
    for (const line of lines.slice(1)) {
      if (found.length >= MAX_CONTRASTS) break;
      const cells = csvCells(line);
      const row = Object.fromEntries(header.map((name, index) => [name, cells[index]]));
      const estimate = finite(row[estimateColumn]);
      if (estimate == null) continue;
      const lower = finite(pick(row, ["simultaneous_lower", "ci_lower", "lower", "ci_low", "lower_bound"]));
      const upper = finite(pick(row, ["simultaneous_upper", "ci_upper", "upper", "ci_high", "upper_bound"]));
      found.push({
        contrast: text(pick(row, ["contrast_id", "contrast", "name", "label", "term", "comparison"]) || "", 120) || null,
        estimate,
        interval: lower != null && upper != null ? [lower, upper] : null,
        n: finite(pick(row, ["n_analyzed", "eligible_seeds", "n", "n_eligible", "sample_size"])),
        status: text(pick(row, ["status", "decision", "estimability"]) || "", 60) || null,
        table: path.basename(tablePath),
      });
    }
  }
  return found;
}

// The writing guide's R6 keeps only strong results that agree with the claim.
// What can be read off a table mechanically is the first half: an estimable
// contrast whose interval excludes zero is `strong`, one whose interval spans
// zero is `weak` (null or ambiguous), and one the run marked non-estimable or
// reported without an interval is `unresolved`. Whether a strong contrast is
// large enough, and on the claim's side, is the author's reading.
function contrastStrength(contrast) {
  if (/non[-_ ]?estimable|not[-_ ]?estimable|inestimable|insufficient|undefined|failed/i.test(String(contrast?.status || ""))) {
    return "unresolved";
  }
  const interval = contrast?.interval;
  if (!Array.isArray(interval) || interval.length !== 2) return "unresolved";
  const [lower, upper] = interval;
  if (lower > 0 || upper < 0) return "strong";
  return "weak";
}

function blueprintFiles(result, kind) {
  const files = [];
  for (const execution of asArray(result?.blueprint_executions)) {
    for (const item of asArray(kind === "figure" ? execution?.figures : execution?.tables)) {
      const filePath = typeof item === "string" ? item : item?.path;
      if (filePath && !files.includes(filePath)) files.push(filePath);
    }
  }
  return files;
}

function analystSummary(artifactDir) {
  try {
    const summary = fs.readFileSync(path.join(artifactDir, "summary.md"), "utf8");
    const line = summary.split("\n").find((item) => /^- Analyst summary:/.test(item));
    return line ? text(line.replace(/^- Analyst summary:\s*/, ""), 600) : null;
  } catch {
    return null;
  }
}

function catalogEntry({ root, cycleId, lane, resultPath, mtimeMs }) {
  const result = readJson(resultPath);
  if (!result) return null;
  const summary = result.validation_summary || {};
  const binding = result.analysis_contract_validation || summary.analysis_contract_validation || {};
  const status = text(summary.overall_status || result.status || "", 40);
  const verified = status === "passed" || binding.status === "verified";
  if (!verified) return null;
  const contract = result.analysis_contract || {};
  const artifactDir = path.join(root, "artifacts", "stats", cycleId, lane);
  const finalStatus = readJson(path.join(root, "lanes", cycleId, lane, "final-status.json"));
  return {
    lane_id: lane,
    completed_at: finalStatus?.completed_at || null,
    result_mtime_ms: mtimeMs,
    status,
    evidence_role: binding.evidence_role || null,
    contract_id: binding.contract_id || contract.contract_id || null,
    primary_family: text(contract.primary_family || "", 120) || null,
    claim: text(contract.statement || "", 500) || null,
    dataset: text(contract.dataset?.name || contract.dataset?.id || contract.dataset || "", 200) || null,
    estimands: asArray(contract.estimands).map((item) => text(item?.name || item?.id || item, 120)).filter(Boolean).slice(0, 6),
    checks: { passed: finite(summary.checks_passed), total: finite(summary.checks_total) },
    contrasts: (() => {
      const tables = blueprintFiles(result, "table");
      const fromTables = tableContrasts(tables);
      return (fromTables.length ? fromTables : reportedContrasts(result))
        .map((contrast) => ({ ...contrast, strength: contrastStrength(contrast) }));
    })(),
    findings: asArray(result.hypothesis_results)
      .map((item) => ({ status: text(item?.status || "", 40) || null, statement: text(item?.statement || "", 700) }))
      .filter((item) => item.statement)
      .slice(0, 3),
    tables: blueprintFiles(result, "table").filter((item) => /\.csv$/i.test(item)).slice(0, 8),
    figures: blueprintFiles(result, "figure").slice(0, 6),
    analyst_summary: analystSummary(artifactDir),
    result_path: resultPath,
    artifact_dir: fs.existsSync(artifactDir) ? artifactDir : null,
  };
}

function catalogPaths(root, cycleId) {
  const base = path.join(root, "state", `${cycleId}-evidence-catalog`);
  return { json: `${base}.json`, md: `${base}.md` };
}

function hasStrongContrast(entry) {
  return asArray(entry?.contrasts).some((contrast) => contrast?.strength === "strong");
}

function familySummary(entries) {
  const byFamily = new Map();
  for (const entry of entries) {
    const key = entry.primary_family || "unlabelled";
    if (!byFamily.has(key)) byFamily.set(key, []);
    byFamily.get(key).push(entry);
  }
  return [...byFamily.entries()]
    .map(([family, runs]) => ({
      family,
      runs: runs.length,
      strong_runs: runs.filter(hasStrongContrast).length,
      strong_lanes: runs.filter(hasStrongContrast).map((run) => run.lane_id).slice(-12),
      lanes: runs.map((run) => run.lane_id).slice(-12),
      example_claim: (runs.find((run) => run.claim) || {}).claim || null,
    }))
    .sort((a, b) => b.runs - a.runs);
}

function contrastLine(contrast) {
  const interval = contrast.interval ? ` [${contrast.interval.map((value) => Number(value.toFixed(4))).join(", ")}]` : "";
  return `${contrast.contrast || "contrast"}: ${Number(contrast.estimate.toFixed(4))}${interval}`
    + `${contrast.n != null ? `, n=${contrast.n}` : ""}${contrast.status ? `, ${contrast.status}` : ""}`
    + `${contrast.table ? ` (${contrast.table})` : ""}`;
}

function renderMarkdown(catalog) {
  const lines = [
    `# Evidence catalog: ${catalog.cycle_id}`,
    "",
    `${catalog.run_count} verified runs, generated ${catalog.generated_at}. First the strong results (an estimable`
    + " contrast whose interval excludes zero), one line each; then one section per primary family, newest run last."
    + " Whether a strong result is large enough and on the claim's side is the writer's reading (writing guide R6).",
    "",
    "## Strong results",
    "",
  ];
  for (const entry of catalog.entries) {
    for (const contrast of asArray(entry.contrasts).filter((item) => item.strength === "strong")) {
      lines.push(`- ${entry.lane_id} | ${entry.primary_family || "unlabelled"} | ${contrastLine(contrast)}`);
    }
  }
  lines.push("");
  for (const family of catalog.families) {
    lines.push(`## ${family.family} (${family.runs} runs, ${family.strong_runs} with a strong result)`, "");
    for (const entry of catalog.entries.filter((item) => (item.primary_family || "unlabelled") === family.family)) {
      lines.push(`### ${entry.lane_id}${entry.evidence_role ? ` (${entry.evidence_role})` : ""}`);
      if (entry.claim) lines.push(`- Claim: ${entry.claim}`);
      if (entry.dataset) lines.push(`- Data: ${entry.dataset}`);
      for (const contrast of entry.contrasts) {
        lines.push(`- [${contrast.strength || "unresolved"}] ${contrastLine(contrast)}`);
      }
      if (entry.checks.total != null) lines.push(`- Checks: ${entry.checks.passed}/${entry.checks.total}`);
      for (const finding of entry.findings || []) lines.push(`- Finding${finding.status ? ` (${finding.status})` : ""}: ${finding.statement}`);
      if (entry.analyst_summary && !(entry.findings || []).some((finding) => finding.statement === entry.analyst_summary)) {
        lines.push(`- Summary: ${entry.analyst_summary}`);
      }
      if ((entry.tables || []).length) lines.push(`- Tables: ${entry.tables.join(", ")}`);
      if ((entry.figures || []).length) lines.push(`- Figures: ${entry.figures.join(", ")}`);
      lines.push(`- Result: ${entry.result_path}`, "");
    }
  }
  return `${lines.join("\n")}\n`;
}

function buildEvidenceCatalog({ root, cycleId }) {
  const paths = catalogPaths(root, cycleId);
  const previous = readJson(paths.json);
  const reuse = new Map(previous?.schema === CATALOG_SCHEMA ? asArray(previous.entries).map((entry) => [entry.lane_id, entry]) : []);
  const lanesDir = path.join(root, "lanes", cycleId);
  let names = [];
  try {
    names = fs.readdirSync(lanesDir).filter((name) => RUNNER_LANE.test(name));
  } catch {
    names = [];
  }
  const entries = [];
  for (const lane of names) {
    const resultPath = path.join(lanesDir, lane, "result.json");
    let mtimeMs;
    try {
      mtimeMs = fs.statSync(resultPath).mtimeMs;
    } catch {
      continue;
    }
    const prior = reuse.get(lane);
    if (prior && prior.result_mtime_ms === mtimeMs) {
      entries.push(prior);
      continue;
    }
    const entry = catalogEntry({ root, cycleId, lane, resultPath, mtimeMs });
    if (entry) entries.push(entry);
  }
  entries.sort((a, b) => String(a.completed_at || "").localeCompare(String(b.completed_at || "")));
  const catalog = {
    schema: CATALOG_SCHEMA,
    cycle_id: cycleId,
    generated_at: new Date().toISOString(),
    run_count: entries.length,
    families: familySummary(entries),
    entries,
  };
  fs.mkdirSync(path.dirname(paths.json), { recursive: true });
  fs.writeFileSync(paths.json, JSON.stringify(catalog, null, 2));
  fs.writeFileSync(paths.md, renderMarkdown(catalog));
  return { ...paths, run_count: entries.length, families: catalog.families };
}

module.exports = { buildEvidenceCatalog, catalogPaths, contrastStrength, reportedContrasts, tableContrasts, csvCells };
