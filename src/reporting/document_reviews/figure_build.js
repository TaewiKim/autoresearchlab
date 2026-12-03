"use strict";

// What the figure kit measured when it built a figure.
//
// The writing guide's figure protocol (section 8.3 to 8.7) asks for a 3 x 3
// grid, aligned panel letters and checks that fail the build. The harness
// ships them as drivers/figures/figure_kit.py; its finish() writes
// <image>.manifest.json beside the image only when no check fires, with the
// canvas, the panels and the SHA-256 of the image it checked.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-216):
// the lane wrote its own 13 KB layout helper in a 19-minute lane, drew every
// figure at one column's width and reported its own layout_check as zeros; two
// of its four figures were a single panel. Nothing the harness read was
// measured by anything but the lane that drew the figure.
//
// The paper review therefore reads the manifest, and holds a figure that has
// none or whose image is no longer the one that was checked.

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const KIT = "figure_kit";
const KIT_PATH = "drivers/figures/figure_kit.py";

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

const digests = new Map();
function sha256Of(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  const key = `${filePath}|${stat.size}|${stat.mtimeMs}`;
  if (!digests.has(key)) {
    if (digests.size > 256) digests.clear();
    digests.set(key, createHash("sha256").update(fs.readFileSync(filePath)).digest("hex"));
  }
  return digests.get(key);
}

function manifestPathOf(figure) {
  if (typeof figure?.manifest === "string" && figure.manifest.trim()) return path.resolve(figure.manifest.trim());
  const image = path.resolve(String(figure.path));
  return path.join(path.dirname(image), `${path.basename(image, path.extname(image))}.manifest.json`);
}

// { manifest } when the kit built this very image; otherwise { problem }.
function figureBuild(figure) {
  if (!figure?.path) return { problem: "no image" };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPathOf(figure), "utf8"));
  } catch {
    return { problem: "no manifest" };
  }
  if (manifest?.kit !== KIT || !manifest?.image?.sha256) return { problem: "no manifest" };
  const digest = sha256Of(path.resolve(String(figure.path)));
  if (!digest) return { problem: "no image" };
  if (digest !== manifest.image.sha256) return { problem: "image changed after its checks ran" };
  if (manifest.supplementary) return { problem: "built as a supplementary figure" };
  if (thinGridLine(manifest)) return { problem: "a grid row or column under half the largest" };
  // OWNER DECISION 2026-12-03: venues and fields differ, so the kit has no
  // look of its own; a figure is drawn with the paper's style sheet (its type
  // family, sizes, strokes and palette, as the venue and field fix them).
  // MEASURED ON cycle-a-20260919, 2026-12-03
  // (followup-illustrator-218, kit version 2): three composites in the
  // plotting library's own typeface and the kit's one palette passed every
  // check here; the owner judged them far under a selective venue's level.
  if (manifest.style?.declared !== true) return { problem: "drawn without the paper's style sheet" };
  const sparse = sparsePanels(manifest);
  if (sparse) return { problem: sparse };
  // OWNER DECISION 2026-12-04: the figures are laid out on the grid, and the
  // x and y axes of the panels line up. MEASURED ON
  // cycle-a-20260919, 2026-12-03 (followup-illustrator-225, kit
  // version 4): Figure 1 placed six frames with inset() at fractions typed by
  // hand and Figure 3 shrank two frames with set_position; no two neighbouring
  // x axes of Figure 1 lay on one line, and every check passed. Kit version 5
  // refuses a frame off the lines of the grid and records the lines the
  // frames lie on; a figure an earlier kit built records none and is built
  // again.
  if (!(Number(manifest.alignment?.frames) >= 1)) return { problem: UNALIGNED };
  return { manifest };
}
const UNALIGNED = "built before the kit held every frame to the lines of the grid (kit version 5)";

// Presentation standard F2 and F4: a plot panel shows more than a sentence or
// a small table carries. MEASURED ON cycle-a-20260919, 2026-12-03
// (followup-illustrator-219, kit version 3, the top model with the design
// method): five of ten panels showed 4 to 9 values each (pooled rates, one
// interval, counts) from tables of 1,104 paired rollouts in 46 fits, and the
// lane scored their density at the bar in its own critique. Kit version 4
// counts the values a panel's marks show on the render, refuses such a panel
// and records the counts; a figure an earlier kit built carries none and is
// built again.
const MIN_PANEL_VALUES = 12;
const MIN_FRAME_VALUES = 4;
function sparsePanels(manifest) {
  const panels = asArray(manifest?.panels);
  if (!panels.length || !panels.every((panel) => Number.isFinite(Number(panel?.evidence?.values)) && panel.evidence.values !== null)) {
    return "built before the kit counted what each panel shows";
  }
  const sparse = panels
    .filter((panel) => panel.kind !== "schematic")
    .map((panel) => {
      const values = Number(panel.evidence.values);
      const frames = panel.facets ? asArray(panel.evidence.frames).map(Number).filter(Number.isFinite) : [];
      if (values < MIN_PANEL_VALUES) return `${panel.letter} shows ${values}`;
      if (frames.length && Math.min(...frames) < MIN_FRAME_VALUES) return `${panel.letter} shows ${Math.min(...frames)} in a frame`;
      return null;
    })
    .filter(Boolean);
  return sparse.length
    ? `panel ${sparse.join(", panel ")}: a plot panel shows at least ${MIN_PANEL_VALUES} values, ${MIN_FRAME_VALUES} in each repeated frame`
    : null;
}

// What the kit counted in each panel of a built figure, for the review of the
// paper's presentation: [{ letter, kind, shows, values, printed_numbers, printed_words, area_in2, frames }].
function panelEvidence(figure) {
  const { manifest } = figureBuild(figure);
  if (!manifest) return null;
  return asArray(manifest.panels).map((panel) => ({
    letter: panel.letter, kind: panel.kind, shows: panel.shows, ...panel.evidence,
  }));
}

// The vector file the kit wrote with the image it checked: the paper includes
// it (live text and strokes at any zoom) in place of the raster.
function kitVector(imagePath, imageDigest) {
  const image = path.resolve(String(imagePath));
  const stem = path.join(path.dirname(image), path.basename(image, path.extname(image)));
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(`${stem}.manifest.json`, "utf8"));
  } catch {
    return null;
  }
  if (manifest?.kit !== KIT || manifest?.image?.sha256 !== imageDigest || !manifest?.pdf?.sha256) return null;
  const vector = `${stem}.pdf`;
  return sha256Of(vector) === manifest.pdf.sha256 ? { path: vector, sha256: manifest.pdf.sha256 } : null;
}

// What a style sheet says, apart from where its file lies. The kit's own
// digest covered the path of the file, so that the same sheet read from two
// directories was two sheets; manifests written then are still read here.
//
// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-222):
// a revision redrew Figures 1 and 3 from a byte-identical copy of the paper's
// style.json in its own directory and kept Figure 2. The review held the set
// for "2 different style sheets (1, 3 | 2)" and asked for every figure again.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function styleContent(style) {
  if (!style?.sha256) return null;
  const { source, sha256, ...said } = style;
  return createHash("sha256").update(JSON.stringify(canonical(said))).digest("hex");
}

// One style sheet per paper (presentation standard, section 1 and F10): the
// figures of a set whose builds record different style sheets.
function mixedStyleReasons(paper) {
  const styles = new Map();
  asArray(paper?.figures).forEach((figure, index) => {
    if (!figure?.path) return;
    const digest = styleContent(figureBuild(figure).manifest?.style);
    if (!digest) return;
    styles.set(digest, [...(styles.get(digest) || []), figure.id || `figure-${index + 1}`]);
  });
  if (styles.size < 2) return [];
  return [`Presentation standard, section 1: the figures were built with ${styles.size} different style sheets (${
    [...styles.values()].map((ids) => ids.join(", ")).join(" | ")
  }); one paper has one style sheet, and every figure is rebuilt with it`];
}

// Section 8.3, L1: one 3 x 3 grid, and no panel spans more than two rows or
// two columns. MEASURED ON cycle-a-20260919, 2026-12-03
// (followup-illustrator-218, kit version 1): two of three figures gave the
// third row a ratio of 0.11 and 0.15 against 1.1, so that a panel spanning
// "two rows" ran the full height. Kit version 2 refuses such a grid; a figure
// an earlier kit built is read here.
const MIN_GRID_RATIO = 0.5;
function thinGridLine(manifest) {
  return [manifest?.grid?.row_ratios, manifest?.grid?.col_ratios].some((ratios) => {
    const values = asArray(ratios).map(Number).filter((value) => Number.isFinite(value) && value > 0);
    return values.length > 1 && Math.min(...values) < MIN_GRID_RATIO * Math.max(...values) - 1e-9;
  });
}

// The panels the kit laid out, when it built the figure; null otherwise.
function builtPanelCount(figure) {
  const { manifest } = figureBuild(figure);
  return manifest ? asArray(manifest.panels).length : null;
}

// One reason names every figure whose build is unverified (as
// guide_checks.js figureCompositionReasons does for composition).
function unbuiltFigures(paper) {
  return asArray(paper?.figures)
    .map((figure, index) => ({ figure, id: figure?.id || `figure-${index + 1}` }))
    .filter(({ figure }) => figure?.path)
    .map(({ figure, id }) => ({ id, problem: figureBuild(figure).problem }))
    .filter(({ problem }) => problem);
}

function figureBuildReasons(paper) {
  const figures = unbuiltFigures(paper);
  if (!figures.length) return [];
  const named = figures.map(({ id, problem }) => `${id} (${problem})`).join(", ");
  return [`Section 8.7: ${figures.length === 1 ? `figure ${named} is not a checked build` : `figures ${named} are not checked builds`}`
    + ` of the figure kit; draw each with ${KIT_PATH} after use_style() has set the paper's style sheet (the type`
    + " family, sizes, strokes and palette the venue and the field fix); its finish() runs the guide's layout checks and writes the"
    + " manifest beside the image only when none fires, and return the record it gives (path, manifest, panels,"
    + " layout_check); every row and column of its 3 x 3 grid is at least half the largest, and a panel spans at most"
    + ` 2 x 2 of them; a plot panel shows at least ${MIN_PANEL_VALUES} values - the units behind a summary (every fit, seed,`
    + " trial or rollout the sources hold) or the evidence itself, not the summary alone (presentation standard F2, F4) -"
    + " and what a sentence carries is stated in the text; every frame takes its rectangle from the grid, so that the"
    + " x axes of frames side by side and the y axes of frames one above the other lie on one line - a panel of several"
    + " frames is divided with frames() or multiples(), and no frame is placed with inset(), set_position or a fixed"
    + " aspect that leaves its cell part empty (presentation standard F3)"];
}

module.exports = {
  KIT_PATH, figureBuild, builtPanelCount, unbuiltFigures, figureBuildReasons, kitVector, mixedStyleReasons, panelEvidence,
  MIN_PANEL_VALUES,
};
