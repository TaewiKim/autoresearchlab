"use strict";

const path = require("path");
const { writeFileAtomic } = require("../shared/json");
const { fileSha256 } = require("./document_reviews/guide_review");
const { KIT_PATH, figureBuild } = require("./document_reviews/figure_build");

// The figure kit is the harness's program, not a figure's data. A manifest
// names it as a drawing input by its bytes, and a fix to the kit changes them.
// Which kit a figure was built with is the manifest's kit_version, and the
// review decides by that version whether a figure is drawn again.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 17:31 UTC: a four-line
// change to the kit (fa6b2e04) made the review report for each of Figures 1 to
// 3 that its "source artifact is missing or differs from the figure build
// input (/work/researchlab/drivers/figures/figure_kit.py)".
const KIT_FILE = path.resolve(__dirname, "..", "..", KIT_PATH);

function figureSourceTables(figure) {
  // MEASURED ON cycle-a-20260919, 2026-12-01: drawing lanes used
  // two real CSVs for one image. Packaging split the legacy string, while
  // paper review tried to stat it as one path. Carry one path per array entry
  // through projection, verification and packaging.
  if (figure?.source_tables != null) {
    const sources = figure.source_tables;
    return Array.isArray(sources) && sources.every((item) => typeof item === "string" && item.trim())
      ? sources.map((item) => item.trim()) : [];
  }
  const legacy = figure?.source_artifact || figure?.source_table;
  if (typeof legacy !== "string" || !legacy.trim()) return [];
  const sources = legacy.trim().split(/\s*;\s*|\s*,\s*(?=\/)/);
  if (sources.some((source) => !source)) return [];
  const directory = path.dirname(sources[0]);
  // Older figure inventories also listed sibling CSVs by basename.
  return sources.map((source, index) => index > 0 && /^[^/\\]+$/.test(source)
    ? path.join(directory, source) : source);
}

function figureInputPath(root, cycleId, file, digest) {
  return path.join(root, "figures", "verification-inputs", cycleId, digest, path.basename(file));
}

function snapshotFigureInput(root, cycleId, { file, bytes, sha256 }) {
  const snapshot = figureInputPath(root, cycleId, file, sha256);
  if (fileSha256(snapshot) !== sha256) writeFileAtomic(snapshot, bytes);
  return { path: snapshot, sha256 };
}

function figureSourceInputs(figure, { root, cycleId } = {}) {
  const sources = figureSourceTables(figure);
  if (!root || !cycleId) return sources.map((file) => ({ file, original: file }));
  const { manifest } = figureBuild(figure);
  const digests = new Map((Array.isArray(manifest?.sources) ? manifest.sources : [])
    .map((source) => [source?.path, source?.sha256]));
  return sources.map((original) => {
    if (path.resolve(original) === KIT_FILE) return { file: original, original };
    const sha256 = digests.get(path.resolve(original));
    const name = path.basename(original);
    const prefix = `${cycleId}-paper-`;
    // MEASURED ON cycle-a-20260919, 2026-12-03: illustrator 221's
    // three manifests pinned v0215 as a drawing input. Publishing the new
    // figures replaced v0215, so the audit and package pointed at other bytes.
    const isPublishedPaper = path.dirname(path.resolve(original)) === path.resolve(root, "papers")
      && name.startsWith(prefix) && /^v\d+\.json$/.test(name.slice(prefix.length));
    if (isPublishedPaper && /^[0-9a-f]{64}$/.test(sha256)) {
      const snapshot = figureInputPath(root, cycleId, original, sha256);
      if (fileSha256(snapshot) === sha256 || fileSha256(original) !== sha256) {
        return { file: snapshot, original, sha256 };
      }
    }
    return { file: original, original, sha256 };
  });
}

module.exports = { figureSourceTables, figureSourceInputs, snapshotFigureInput };
