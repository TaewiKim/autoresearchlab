"use strict";

const path = require("path");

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

module.exports = { figureSourceTables };
