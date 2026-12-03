#!/usr/bin/env python3
"""Figure kit: one composite figure on a 3 x 3 grid, with checks that fail the build.

The writing guide's figure protocol (section 8) as code, so that a figure
script holds only what is particular to its figure: the data and the marks.

    from figure_kit import Figure, PALETTE, use_style, venue_canvas_from_paper

    use_style("/path/to/style.json")                          # the paper's style sheet, once
    canvas = venue_canvas_from_paper("/path/to/paper.json")   # the venue's printed widths
    fig = Figure("2", "Does the gap open at the cut?", canvas=canvas, span="text", key_rows=1)
    a = fig.panel("a", rows=(0, 2), cols=(0, 2), shows="success against the cut, every recipe")
    # or, for a panel that holds frames of different content:
    #   drawn, trace = fig.frames("a", rows=(0, 2), cols=(0, 2), shows="...", nrows=1, ncols=2, width_ratios=(3, 2))[0]
    b = fig.panel("b", rows=(0, 1), cols=(2, 3), shows="the gap per fit pair")
    c = fig.panel("c", rows=(1, 2), cols=(2, 3), shows="terminal error per recipe")
    d = fig.panel("d", rows=(2, 3), cols=(0, 3), shows="the reset ladder", band=True)
    ...draw on a, b, c, d with matplotlib as usual...
    fig.key(handles, labels)                       # the one common key, under the panels
    record = fig.finish("figure-2.png", generator=__file__, sources=[table_csv])

What the kit does (guide section, rule):

  style      the kit has no look of its own. use_style() takes the paper's
             style sheet - the type family, the size of each text role, the
             stroke weights, the palette with the meaning of each colour and
             the panel-label format, as the venue and the field fix them -
             and every figure of the paper is drawn with it. It registers
             the installed fonts, refuses the plotting library's default
             typeface and colour cycle, and measures the palette under
             colour-vision deficiency and in greyscale (8.5).
             `python figure_kit.py fonts` lists the installed families.
  canvas     drawn at the printed width and saved without rescaling, so a font
             size in the script is the printed size (8.7 P1).
  grid       every panel spans cells of one 3 x 3 grid; a panel spans at most
             2 x 2 cells, a full-width band only for content that is a row;
             rows are equally tall unless an emphasis is recorded, and no row
             or column is under half the largest; margins and gutters are
             fixed in inches (8.3 L1-L4).
  alignment  every frame takes its rectangle from the grid, so the x axes of
             frames that stand side by side lie on one line and the y axes
             of frames that stand one above the other lie on one line. A
             panel that holds several frames is divided with multiples()
             (the same frame repeated) or frames() (frames of different
             content, with ratios and spans): the divisions share their
             lines. A frame is never placed by hand. drawing(ax) turns a
             frame into a drawing surface in inches (8.3 L3).
  letters    set after layout: letters of a grid column share one x at the
             left end of the leftmost label text, letters of a grid row share
             one baseline (8.4 T1a, T2).
  key        one common key under the panels, at most two rows (R18, T3).
  checks     run after layout and before any file is written; a violation
             raises FigureCheckError and the rejected render goes to
             <name>.rejected.png (8.7).
  proof      proof() writes the render at 100% and in greyscale without
             failing, so that it can be looked at and critiqued before it is
             finished.
  evidence   what each panel shows is counted on the render: the values its
             marks stand for and the numbers printed on it. measure() returns
             the counts and the manifest records them (presentation standard
             F2, F4).
  output     finish() writes the PNG that was checked and the vector PDF the
             paper includes (live text, the same canvas).
  manifest   <name>.manifest.json: style, canvas, grid, panels, check counts
             and the SHA-256 of the image, the PDF, the generator and every
             source (8.8).

Checks: text past the figure edge; text in another panel; text on text (a key
is one block); panel on panel; figure-level text other than the letters and
the common key; a title on a panel; text under the minimum size; a hyphen for
a minus sign; a label or key on a data mark; text outside its box; the common
key past the edge, over a panel or over two rows; axes the kit did not make
(an inset is made with inset(), a colour bar with colorbar()); a mark in the
plotting library's default colours; a plot panel that shows no more than a
sentence carries; fewer than two panels; a frame whose edges are off the
lines of the grid, or a plot that does not fill its cell; frames whose axes
nearly line up and do not.

`python figure_kit.py self-test` builds a clean figure and one violating
figure per check and asserts that each check fires.
`python figure_kit.py canvas --paper PAPER.json` prints the venue's widths.
`python figure_kit.py fonts` lists the type families a style sheet can name.
`python figure_kit.py style STYLE.json` checks a style sheet and prints what it resolves to.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import matplotlib
import numpy as np
from cycler import cycler
from matplotlib import colors as mcolors
from matplotlib import font_manager
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.collections import LineCollection, PathCollection, PolyCollection, QuadMesh
from matplotlib.figure import Figure as MplFigure
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch, Rectangle
from matplotlib.text import Annotation, Text
from matplotlib.transforms import Bbox

KIT_VERSION = 5
GRID = 3
# Alignment (8.3 L3; presentation standard F3: "panels align to shared edges").
#
# OWNER DECISION 2026-12-04: the figures are laid out on the grid, and the x
# and y axes of the panels line up.
#
# MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-225,
# kit version 4): Figure 1 placed six frames with inset() at fractions typed by
# hand - inset(a, [.465 + .295 * j, .15, .21, .69]), inset(c, [x, .19, .429,
# .255]) on a panel whose own axes were hidden - beside a panel divided with
# multiples(), and drew three of them at a fixed aspect that shrank them inside
# those rectangles. No two of the neighbouring x axes lay on one line. Every
# check passed: none read where a frame was.
#
# An edge is on a line of the grid within ALIGN_TOL_IN. Two frames whose edges
# are closer than ALIGN_NEAR_IN and not on one line were meant to line up.
ALIGN_TOL_IN = 0.01
ALIGN_NEAR_IN = 0.20
# The smallest grid row or column, as a share of the largest (L1, L2).
MIN_GRID_RATIO = 0.5
POINTS_PER_INCH = 72.0
TEX_POINTS_PER_INCH = 72.27

# One palette for every figure of a paper (8.5, R16). The saturated accent is
# the method; comparisons take the quieter hues, never grey; grey and ink are
# for axes, text, references and "not run". Marker and hue travel together so
# colour is never the only code.
#
# These values are the kit's fallback, for its own tests. A paper's figures
# take the palette of the paper's style sheet: use_style() rewrites this
# dictionary in place, so a script reads PALETTE["accent"] either way.
PALETTE = {
    "ink": "#1a1a1a",
    "muted": "#5f6b6d",
    "reference": "#9aa3a5",
    "accent": "#c8102e",
    "accent_pale": "#f0b8c0",
    "baselines": ["#4477aa", "#228833", "#aa7733", "#66579d", "#3a9aa8"],
    "baselines_pale": ["#b9cbe2", "#b5d8bb", "#e2cfb3", "#cbc5df", "#b7dade"],
    "markers": ["o", "s", "^", "D", "v", "P"],
}

CHECKS = (
    "text_past_figure_edge", "text_in_another_panel", "text_on_text", "panel_on_panel",
    "figure_level_text", "panel_title", "text_under_minimum", "hyphen_for_minus",
    "label_on_data", "text_outside_box", "key_placement", "key_rows", "unregistered_axes",
    "library_default_colour", "sparse_panel", "panel_count", "axes_off_grid", "axes_misaligned",
)

# What a sentence or a small table carries; a plot panel shows more
# (presentation standard F2, F4 and section 4.2: "a large panel with two
# points", "a mean without its units").
#
# MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-219,
# kit version 3, the top model with the design method): Figure 1c was three
# frames of two points each on 11 square inches, drawn from a table of 1,104
# paired rollouts in 46 fits that the generator had already loaded; 1d was
# three frames of one interval each. The illustrator scored the density of
# both at the bar in its own critique. A count on the render does not depend
# on who is scoring.
MIN_PANEL_VALUES = 12
MIN_FRAME_VALUES = 4

# ---------------------------------------------------------------- the paper's style sheet
#
# OWNER DECISION 2026-12-03: venues and fields differ, so the kit fixes no
# look. MEASURED ON cycle-a-20260919, 2026-12-03
# (followup-illustrator-218, kit version 2): every figure came out in the
# plotting library's own typeface and in the kit's one palette, whatever the
# venue; the owner judged the set far under a selective venue's level.

LIBRARY_DEFAULT_FAMILIES = ("DejaVu Sans", "DejaVu Serif", "DejaVu Sans Mono", "Bitstream Vera Sans")
LIBRARY_DEFAULT_COLOURS = ("#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2",
                           "#7f7f7f", "#bcbd22", "#17becf")
PANEL_LABEL_FORMATS = {"a": "{l}", "A": "{u}", "(a)": "({l})", "(A)": "({u})", "a)": "{l})", "A)": "{u})",
                       "a.": "{l}.", "A.": "{u}."}
SIZE_ROLES = ("panel_label", "axis_label", "tick", "annotation")
STROKE_ROLES = ("axis", "data", "reference")
PALETTE_ROLES = ("accent", "comparison", "ink", "muted", "reference")
# The accent must stay apart from every comparison for a reader with a
# colour-vision deficiency: a CIE76 difference under this is one hue to them.
MIN_CVD_DELTA_E = 12.0

_FALLBACK_PALETTE = json.loads(json.dumps(PALETTE))
_FALLBACK_STYLE = {
    "declared": False, "type_family": "DejaVu Sans", "font_file": None,
    "sizes_pt": {"panel_label": 8.0, "axis_label": 6.5, "tick": 6.0, "annotation": 6.5, "key": 6.0},
    "strokes_pt": {"axis": 0.6, "data": 1.1, "reference": 0.7},
    "marker_pt": 3.6, "panel_label_format": "a", "panel_label_weight": "bold",
    "palette": None, "derived_from": None, "colour_vision": None, "sha256": None,
}
_STYLE = dict(_FALLBACK_STYLE)
_FONT_DIRS = ("/usr/share/texmf/fonts/opentype", "/usr/share/texmf/fonts/truetype",
              "/usr/share/texlive/texmf-dist/fonts/opentype", "/usr/share/texlive/texmf-dist/fonts/truetype",
              "/usr/local/share/fonts")
_fonts_registered = set()


def _register_fonts(directories=None):
    """Make installed fonts known to matplotlib, whatever its font cache holds."""
    key = tuple(directories) if directories else None
    if key in _fonts_registered:
        return
    _fonts_registered.add(key)
    known = {os.path.normcase(font.fname) for font in font_manager.fontManager.ttflist}
    paths = [path for path in (directories or []) if os.path.isdir(path)]
    if directories and not paths:
        return
    for path in font_manager.findSystemFonts(fontpaths=paths or None):
        if os.path.normcase(path) in known:
            continue
        try:
            font_manager.fontManager.addfont(path)
        except Exception:  # an unreadable or unsupported font file is not a family a figure can use
            continue


def available_fonts():
    """The type families a style sheet can name on this machine, the library's defaults left out."""
    _register_fonts()
    _register_fonts(_FONT_DIRS)
    names = {font.name for font in font_manager.fontManager.ttflist}
    # Families, not their weights, scripts or symbol sets.
    weights = (r"\b(ExtLt|Light|Medm|Medium|SmBld|SemiBold|Semibold|Text|Thin|Black|ExtraBold|Extrabold|ExtraLight|"
               r"Heavy|Hairline|Retina|Arabic|Devanagari|Hebrew|Thai|Looped|Var|Display|Initials|Keyboard)\b")
    symbols = r"(cm|STIXSize|STIXNonUni|STIXGeneral$|STIXIntegrals|STIXVariants|Sparks|Last Resort|LM |Wingdings|Webdings|Symbol$)"
    return sorted(name for name in names if name not in LIBRARY_DEFAULT_FAMILIES
                  and not re.match(symbols, name) and not re.search(weights, name))


def _font_file(family):
    for directories in (None, _FONT_DIRS):
        _register_fonts(directories)
        try:
            return font_manager.findfont(font_manager.FontProperties(family=family), fallback_to_default=False)
        except ValueError:
            continue
    return None


def _linear(colour):
    rgb = np.asarray(mcolors.to_rgb(colour), dtype=float)
    return np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)


def _lab(linear_rgb):
    xyz = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750],
                    [0.0193339, 0.1191920, 0.9503041]]) @ np.clip(linear_rgb, 0.0, 1.0)
    ratio = xyz / np.array([0.95047, 1.0, 1.08883])
    f = np.where(ratio > 216 / 24389, np.cbrt(ratio), (24389 / 27 * ratio + 16) / 116)
    return np.array([116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])])


# Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear RGB.
_CVD = {
    "protanopia": np.array([[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]]),
    "deuteranopia": np.array([[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]]),
    "tritanopia": np.array([[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]]),
}


def colour_vision(accent, comparisons):
    """How far the accent stays from each comparison: under each colour-vision deficiency, and in greyscale."""
    report = {"accent": accent, "comparisons": list(comparisons)}
    for name, matrix in _CVD.items():
        seen = _lab(matrix @ _linear(accent))
        report[name] = [round(float(np.linalg.norm(seen - _lab(matrix @ _linear(other)))), 1) for other in comparisons]
    lightness = _lab(_linear(accent))[0]
    report["greyscale_lightness_difference"] = [round(abs(float(lightness - _lab(_linear(other))[0])), 1) for other in comparisons]
    return report


def _pale(colour, share=0.62):
    rgb = np.asarray(mcolors.to_rgb(colour))
    return mcolors.to_hex(rgb + (1.0 - rgb) * share)


def use_style(style):
    """Set the paper's style sheet for every figure this process draws. Returns what it resolved to.

    `style` is the style sheet itself or the path of its JSON file:

        {"type_family": "the venue's family, or a list in order of preference",
         "sizes_pt": {"panel_label": 8, "axis_label": 7, "tick": 6.5, "annotation": 6.5},
         "strokes_pt": {"axis": 0.5, "data": 1.0, "reference": 0.5},
         "palette": [{"role": "accent", "colour": "#rrggbb", "means": "the proposed method", "marker": "o"},
                     {"role": "comparison", "colour": "#rrggbb", "means": "...", "marker": "s"},
                     {"role": "ink", "colour": "#rrggbb"}, {"role": "muted", ...}, {"role": "reference", ...}],
         "panel_label_format": "a",            # one of a, A, (a), (A), a), A), a., A.
         "panel_label_weight": "bold",
         "derived_from": "which venue instruction or field convention fixed each choice"}

    use_style(None) returns to the kit's fallback, which no paper figure may use.
    """
    if style is None:
        PALETTE.clear()
        PALETTE.update(json.loads(json.dumps(_FALLBACK_PALETTE)))
        _STYLE.clear()
        _STYLE.update(_FALLBACK_STYLE)
        return dict(_STYLE)
    source = None
    if not isinstance(style, dict):
        source = str(Path(style).resolve())
        style = json.loads(Path(style).read_text(encoding="utf-8"))
    problems = []
    families = style.get("type_family")
    families = [families] if isinstance(families, str) else list(families or [])
    families = [str(family).strip() for family in families if str(family).strip()]
    family = font_file = None
    if not families:
        problems.append("type_family: name the venue's type family, or the nearest installed one")
    else:
        for candidate in families:
            if candidate in LIBRARY_DEFAULT_FAMILIES:
                continue
            font_file = _font_file(candidate)
            if font_file:
                family = candidate
                break
        if family is None:
            defaults = [name for name in families if name in LIBRARY_DEFAULT_FAMILIES]
            problems.append(
                (f"type_family {defaults}: the plotting library's default typeface is not a choice. " if defaults else
                 f"type_family {families}: not installed. ")
                + f"Installed families (python figure_kit.py fonts): {', '.join(available_fonts()[:80]) or 'none but the library defaults'}")
    sizes = style.get("sizes_pt") or {}
    for role in SIZE_ROLES:
        if not isinstance(sizes.get(role), (int, float)) or not 4.0 <= float(sizes[role]) <= 14.0:
            problems.append(f"sizes_pt.{role}: the printed size of this text role in points")
    strokes = style.get("strokes_pt") or {}
    for role in STROKE_ROLES:
        if not isinstance(strokes.get(role), (int, float)) or not 0.2 <= float(strokes[role]) <= 3.0:
            problems.append(f"strokes_pt.{role}: the stroke weight in points")
    if not problems and float(strokes["data"]) < float(strokes["axis"]):
        problems.append("strokes_pt: the data are drawn heavier than the axes")
    label_format = str(style.get("panel_label_format") or "").strip()
    if label_format not in PANEL_LABEL_FORMATS:
        problems.append(f"panel_label_format: one of {', '.join(PANEL_LABEL_FORMATS)}, as the venue sets its panel labels")
    weight = str(style.get("panel_label_weight") or "bold").strip()
    if weight not in ("bold", "normal"):
        problems.append("panel_label_weight: bold or normal")
    if not str(style.get("derived_from") or "").strip():
        problems.append("derived_from: say which venue instruction or field convention fixed each choice")
    entries, by_role = [], {role: [] for role in PALETTE_ROLES}
    for index, entry in enumerate(style.get("palette") or []):
        role = str((entry or {}).get("role") or "").strip()
        colour = str((entry or {}).get("colour") or (entry or {}).get("color") or "").strip()
        if role not in PALETTE_ROLES or not mcolors.is_color_like(colour) or not colour.startswith("#"):
            problems.append(f"palette[{index}]: a role ({', '.join(PALETTE_ROLES)}) and a colour as #rrggbb")
            continue
        colour = mcolors.to_hex(colour)
        if colour in LIBRARY_DEFAULT_COLOURS:
            problems.append(f"palette[{index}] {colour}: a colour of the plotting library's default cycle")
        if role in ("accent", "comparison") and not str(entry.get("means") or "").strip():
            problems.append(f"palette[{index}]: means - the one thing this colour stands for in every figure")
        record = {"role": role, "colour": colour, "means": str(entry.get("means") or "").strip() or None,
                  "marker": str(entry.get("marker") or "").strip() or None}
        entries.append(record)
        by_role[role].append(record)
    if len(by_role["accent"]) != 1:
        problems.append("palette: exactly one accent, the strongest colour, for what matters most")
    if len({entry["colour"] for entry in entries}) != len(entries):
        problems.append("palette: one meaning per colour - a colour is listed twice")
    vision = None
    if len(by_role["accent"]) == 1:
        accent = by_role["accent"][0]["colour"]
        comparisons = [entry["colour"] for entry in by_role["comparison"]]
        vision = colour_vision(accent, comparisons)
        for name in _CVD:
            for other, distance in zip(comparisons, vision[name]):
                if distance < MIN_CVD_DELTA_E:
                    problems.append(f"palette: under {name} the accent {accent} and the comparison {other} are "
                                    f"{distance} apart (CIE76); at least {MIN_CVD_DELTA_E:g}, so pick another hue or lightness")
    if problems:
        raise ValueError("the style sheet is not usable:\n  " + "\n  ".join(problems))

    ink = (by_role["ink"] or [{"colour": "#1a1a1a"}])[0]["colour"]
    muted = (by_role["muted"] or [{"colour": "#5f6b6d"}])[0]["colour"]
    reference = (by_role["reference"] or [{"colour": "#9aa3a5"}])[0]["colour"]
    comparisons = [entry["colour"] for entry in by_role["comparison"]]
    spare = [marker for marker in ("o", "s", "^", "D", "v", "P", "X", "<", ">") ]
    markers = []
    for entry in [by_role["accent"][0], *by_role["comparison"]]:
        marker = entry["marker"] or next(mark for mark in spare if mark not in markers)
        entry["marker"] = marker
        markers.append(marker)
    PALETTE.clear()
    PALETTE.update({
        "ink": ink, "muted": muted, "reference": reference,
        "accent": by_role["accent"][0]["colour"], "accent_pale": _pale(by_role["accent"][0]["colour"]),
        "baselines": comparisons, "baselines_pale": [_pale(colour) for colour in comparisons],
        "comparisons": comparisons, "comparisons_pale": [_pale(colour) for colour in comparisons],
        "markers": markers,
        "meaning": {entry["colour"]: entry["means"] for entry in entries if entry["means"]},
    })
    resolved = {
        "declared": True, "source": source, "type_family": family, "type_families_asked": families,
        "font_file": os.path.basename(font_file),
        "sizes_pt": {**{role: float(sizes[role]) for role in SIZE_ROLES},
                     "key": float(sizes.get("key", sizes["tick"]))},
        "strokes_pt": {role: float(strokes[role]) for role in STROKE_ROLES},
        "marker_pt": float(style.get("marker_pt") or 3.4 * float(strokes["data"])),
        "panel_label_format": label_format, "panel_label_weight": weight,
        "palette": entries, "derived_from": str(style["derived_from"]).strip(), "colour_vision": vision,
    }
    resolved["sha256"] = hashlib.sha256(json.dumps(resolved, sort_keys=True).encode("utf-8")).hexdigest()
    _STYLE.clear()
    _STYLE.update(resolved)
    return dict(_STYLE)


def _style_rc(dpi):
    sizes, strokes = _STYLE["sizes_pt"], _STYLE["strokes_pt"]
    family = _STYLE["type_family"]
    return {
        "font.family": family, "font.size": sizes["annotation"], "axes.labelsize": sizes["axis_label"],
        "axes.titlesize": sizes["axis_label"], "xtick.labelsize": sizes["tick"], "ytick.labelsize": sizes["tick"],
        "legend.fontsize": sizes["key"],
        "mathtext.fontset": "custom", "mathtext.rm": family, "mathtext.it": f"{family}:italic",
        "mathtext.bf": f"{family}:bold", "mathtext.fallback": "stixsans",
        "axes.linewidth": strokes["axis"], "xtick.major.width": strokes["axis"], "ytick.major.width": strokes["axis"],
        "xtick.minor.width": 0.8 * strokes["axis"], "ytick.minor.width": 0.8 * strokes["axis"],
        "xtick.major.size": 2.5, "ytick.major.size": 2.5, "xtick.minor.size": 1.5, "ytick.minor.size": 1.5,
        "lines.linewidth": strokes["data"], "lines.markersize": _STYLE["marker_pt"],
        "patch.linewidth": strokes["axis"], "hatch.linewidth": 0.8 * strokes["axis"],
        "grid.linewidth": 0.8 * strokes["axis"], "grid.color": PALETTE["reference"],
        "axes.prop_cycle": cycler(color=[PALETTE["accent"], *PALETTE["baselines"]] or [PALETTE["ink"]]),
        "axes.unicode_minus": True, "axes.spines.top": False, "axes.spines.right": False,
        "axes.edgecolor": PALETTE["ink"], "axes.labelcolor": PALETTE["ink"], "text.color": PALETTE["ink"],
        "xtick.color": PALETTE["ink"], "ytick.color": PALETTE["ink"],
        "legend.frameon": False, "pdf.fonttype": 42, "ps.fonttype": 42, "savefig.dpi": dpi,
        "image.interpolation": "nearest",
    }

# Tags (matplotlib gid) a script may put on an artist.
LEADER = "leader"      # a leader line or bracket: not a data mark (8.7)
ON_MARK = "on-mark"    # a number printed inside its own mark, where it fits (8.5 E1)
_LETTER = "kit-letter"
_BOX = "kit-box"


class FigureCheckError(RuntimeError):
    """The figure breaks a rule of the protocol; nothing was written but the rejected render."""

    def __init__(self, violations, rejected_path=None):
        self.violations = violations
        self.rejected_path = rejected_path
        lines = [f"{name}: {message}" for name, messages in violations.items() for message in messages]
        where = f" (rejected render: {rejected_path})" if rejected_path else ""
        super().__init__(f"{len(lines)} figure check violation(s){where}\n  " + "\n  ".join(lines))


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _reembed_fonts(pdf_path):
    """Write the PDF again with its OpenType (CFF) fonts embedded as the font types PDF checkers accept.

    MEASURED 2026-12-03 (matplotlib 3.11.2, TeX Gyre Heros): the PDF backend
    embeds an OpenType-CFF font under a font type that does not match the
    embedded file, which a venue's PDF check can refuse. poppler's pdftocairo
    writes the same page with the fonts embedded as Type 1C; the text stays
    live. Without the tool the file is left as it is.
    """
    tool = shutil.which("pdftocairo")
    if not tool:
        return False
    pdf_path = Path(pdf_path)
    rewritten = pdf_path.with_name(f"{pdf_path.stem}.reembedded.pdf")
    try:
        done = subprocess.run([tool, "-pdf", str(pdf_path), str(rewritten)], capture_output=True, timeout=120)
        if done.returncode == 0 and rewritten.is_file() and rewritten.stat().st_size > 0:
            os.replace(rewritten, pdf_path)
            return True
    except (OSError, subprocess.TimeoutExpired):
        pass
    finally:
        if rewritten.exists():
            rewritten.unlink()
    return False


# ---------------------------------------------------------------- the venue's widths


def venue_canvas(documentclass, template_dir=None, preamble=()):
    """The printed widths of a LaTeX class, measured by compiling a probe.

    Returns {"text_width_in", "column_width_in", "text_height_in", "two_column"}.
    """
    probe = "\\typeout{FIGUREKIT textwidth=\\the\\textwidth; columnwidth=\\the\\columnwidth; textheight=\\the\\textheight;}"
    env = dict(os.environ)
    if template_dir:
        env["TEXINPUTS"] = f"{template_dir}//{os.pathsep}{env.get('TEXINPUTS', '')}"
    last = ""
    # The class decides the widths; a preamble line that needs a file this
    # probe does not have must not hide them, so the class is tried alone too.
    for lines in (list(preamble), []):
        source = "\n".join([documentclass, *lines, "\\begin{document}", probe, "\\end{document}", ""])
        with tempfile.TemporaryDirectory(prefix="figure-kit-canvas-") as work:
            Path(work, "probe.tex").write_text(source, encoding="utf-8")
            try:
                done = subprocess.run(
                    ["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "probe.tex"],
                    cwd=work, env=env, capture_output=True, text=True, errors="replace", timeout=120,
                )
            except (OSError, subprocess.TimeoutExpired) as error:
                raise RuntimeError(f"the venue's widths could not be measured: {error}") from error
            last = done.stdout
            found = re.search(r"FIGUREKIT textwidth=([\d.]+)pt; columnwidth=([\d.]+)pt; textheight=([\d.]+)pt;", last)
            if found:
                text, column, height = (float(value) / TEX_POINTS_PER_INCH for value in found.groups())
                return {
                    "text_width_in": round(text, 3),
                    "column_width_in": round(column, 3),
                    "text_height_in": round(height, 3),
                    "two_column": column < 0.9 * text,
                    "documentclass": documentclass,
                }
    raise RuntimeError(f"the venue's widths could not be measured from {documentclass!r}:\n{last[-600:]}")


def venue_canvas_from_paper(paper_json):
    """The printed widths of the class named in a paper's target_venue.latex_template."""
    paper = json.loads(Path(paper_json).read_text(encoding="utf-8"))
    template = (paper.get("target_venue") or {}).get("latex_template") or {}
    documentclass = str(template.get("documentclass") or "").strip()
    if not documentclass.startswith("\\documentclass"):
        raise RuntimeError(f"{paper_json} names no LaTeX class in target_venue.latex_template.documentclass")
    return venue_canvas(documentclass, template.get("dir") or None, [str(line) for line in template.get("preamble") or []])


# ---------------------------------------------------------------- geometry helpers


def _overlap(first, second, slack=0.75):
    """Two pixel boxes overlap by more than `slack` pixels in both directions."""
    return (min(first.x1, second.x1) - max(first.x0, second.x0) > slack
            and min(first.y1, second.y1) - max(first.y0, second.y0) > slack)


def _densify(vertices, step=2.0):
    """Points every `step` pixels along a polyline, so a label over a segment is found."""
    vertices = np.asarray(vertices, dtype=float)
    vertices = vertices[np.isfinite(vertices).all(axis=1)]
    if len(vertices) < 2:
        return vertices
    pieces = [vertices[:1]]
    for start, end in zip(vertices[:-1], vertices[1:]):
        count = max(1, int(math.ceil(float(np.hypot(*(end - start))) / step)))
        if count > 4000:
            count = 4000
        fractions = np.linspace(0.0, 1.0, count + 1)[1:, None]
        pieces.append(start + (end - start) * fractions)
    return np.vstack(pieces)


def _points_in(points, box, pad):
    if len(points) == 0:
        return False
    x, y = points[:, 0], points[:, 1]
    return bool(np.any((x > box.x0 - pad) & (x < box.x1 + pad) & (y > box.y0 - pad) & (y < box.y1 + pad)))


def _shown(text):
    return text.get_visible() and bool(text.get_text().strip())


def _label(text):
    # ASCII, so that a violation prints under any locale.
    return ascii(text.get_text().strip().replace("\n", " ")[:40])


def _tick_texts(axis):
    low, high = sorted(axis.get_view_interval())
    slack = 1e-9 * max(1.0, abs(high - low))
    texts = []
    for tick in list(axis.get_major_ticks()) + list(axis.get_minor_ticks()):
        if not tick.get_visible() or not (low - slack <= tick.get_loc() <= high + slack):
            continue
        texts.extend(label for label in (tick.label1, tick.label2) if _shown(label))
    return texts


class _Panel:
    def __init__(self, letter, rows, cols, shows, kind, band, rect_in):
        self.letter, self.rows, self.cols = letter, tuple(rows), tuple(cols)
        self.shows, self.kind, self.band, self.rect_in = shows, kind, band, rect_in
        self.axes = []
        self.facets = False


# ---------------------------------------------------------------- the figure


class Figure:
    """One composite figure: a question, and the lettered panels that answer it."""

    def __init__(self, figure_id, question, *, canvas=None, span="text", width_in=None, height_in=None,
                 key_rows=0, margins_in=None, gaps_in=None, row_ratios=(1, 1, 1), emphasis=None,
                 col_ratios=(1, 1, 1), col_reason=None, min_font_pt=6.0, letter_style=None,
                 letter_weight=None, letter_pt=None, dpi=400, supplementary=False, status="measured"):
        if not str(question or "").strip():
            raise ValueError("a figure answers one question: pass it (guide 8.1)")
        if span not in ("text", "column"):
            raise ValueError("span is 'text' (the full text width) or 'column'")
        if width_in is None:
            if not canvas:
                raise ValueError("pass canvas=venue_canvas_from_paper(...) or width_in, the printed width in inches")
            width_in = canvas["text_width_in" if span == "text" else "column_width_in"]
        self.figure_id, self.question, self.span = str(figure_id), str(question).strip(), span
        self.canvas_source = dict(canvas) if canvas else None
        self.width_in = float(width_in)
        # A figure and its caption fit on one page (8.8). The height is the
        # figure's own: what its panels need, no more. The bound leaves room
        # for the caption on the venue's page.
        limit = (1.05 if span == "text" else 2.4) * self.width_in
        if canvas and canvas.get("text_height_in"):
            limit = min(limit, 0.75 * float(canvas["text_height_in"]))
        self.max_height_in = limit
        self.height_in = float(height_in) if height_in else min(limit, (0.58 if span == "text" else 0.9) * self.width_in)
        if self.height_in > limit + 1e-6:
            raise ValueError(f"canvas {self.height_in:.2f} in tall; at most {limit:.2f} in for a {span}-width figure "
                             "(a figure and its caption fit on one page)")
        if key_rows not in (0, 1, 2):
            raise ValueError("the common key takes at most two rows (R18): key_rows is 0, 1 or 2")
        for ratios, reason, name in ((row_ratios, emphasis, "row_ratios needs emphasis="), (col_ratios, col_reason, "col_ratios needs col_reason=")):
            if len(ratios) != GRID or min(ratios) <= 0:
                raise ValueError("ratios are three positive numbers, one per grid line")
            if len(set(ratios)) > 1 and not str(reason or "").strip():
                raise ValueError(f"unequal {name}'why this row or column is larger' (8.3 L2, L4)")
            # A row or column shrunk to a sliver turns the grid into a 2 x 3 or
            # 2 x 2 one, and a panel that spans it into one that spans three.
            if min(ratios) < MIN_GRID_RATIO * max(ratios):
                raise ValueError(f"grid ratios {tuple(ratios)}: a row or column under half the largest is not a line of the "
                                 "3 x 3 grid (8.3 L1); emphasis makes a row larger, it does not remove one - give the "
                                 "panel the cells it needs, at most 2 x 2")
        self.key_rows, self.min_font_pt, self.dpi = key_rows, float(min_font_pt), int(dpi)
        self.row_ratios, self.col_ratios = tuple(row_ratios), tuple(col_ratios)
        self.emphasis, self.col_reason = emphasis, col_reason
        self.style = json.loads(json.dumps(_STYLE))
        self.letter_style = letter_style or self.style["panel_label_format"]
        self.letter_weight = letter_weight or self.style["panel_label_weight"]
        self.letter_pt = float(letter_pt or self.style["sizes_pt"]["panel_label"])
        if self.letter_style not in PANEL_LABEL_FORMATS:
            raise ValueError(f"letter_style is one of {', '.join(PANEL_LABEL_FORMATS)}")
        self.supplementary, self.status = bool(supplementary), status
        self.margins_in = {"left": 0.52, "right": 0.10, "top": 0.22, "bottom": 0.38, **(margins_in or {})}
        self.gaps_in = {"row": 0.55, "col": 0.58, "key_row": 0.19, **(gaps_in or {})}
        self.key_band_in = (self.key_rows * self.gaps_in["key_row"] + 0.10) if self.key_rows else 0.0

        matplotlib.rcParams.update(_style_rc(self.dpi))
        self.fig = MplFigure(figsize=(self.width_in, self.height_in), dpi=self.dpi)
        self.canvas = FigureCanvasAgg(self.fig)
        self.panels = []
        self._used = set()
        self._boxes = []
        self._key = None
        self._letters = []

        inner_w = self.width_in - self.margins_in["left"] - self.margins_in["right"] - (GRID - 1) * self.gaps_in["col"]
        inner_h = (self.height_in - self.margins_in["top"] - self.margins_in["bottom"] - self.key_band_in
                   - (GRID - 1) * self.gaps_in["row"])
        if inner_w <= 0.9 or inner_h <= 0.6:
            raise ValueError("the margins and gutters leave no room for the panels on this canvas")
        self._col_w = [inner_w * ratio / sum(self.col_ratios) for ratio in self.col_ratios]
        self._row_h = [inner_h * ratio / sum(self.row_ratios) for ratio in self.row_ratios]
        # The lines of the grid, in inches from the figure's lower-left corner:
        # the edges of the nine cells, and the edges of every division that
        # multiples(), frames() or colorbar() makes inside a panel.
        self._guides = {"x": set(), "y": set()}
        self._alignment = None
        for index in range(GRID):
            self._guide(self._rect_in((index, index + 1), (index, index + 1)))

    # ------------------------------------------------------------ panels

    def _rect_in(self, rows, cols):
        (r0, r1), (c0, c1) = rows, cols
        x = self.margins_in["left"] + sum(self._col_w[:c0]) + c0 * self.gaps_in["col"]
        width = sum(self._col_w[c0:c1]) + (c1 - c0 - 1) * self.gaps_in["col"]
        top = self.height_in - self.margins_in["top"] - sum(self._row_h[:r0]) - r0 * self.gaps_in["row"]
        height = sum(self._row_h[r0:r1]) + (r1 - r0 - 1) * self.gaps_in["row"]
        return (x, top - height, width, height)

    def _guide(self, rect_in):
        x, y, width, height = rect_in
        self._guides["x"].update((x, x + width))
        self._guides["y"].update((y, y + height))

    def _claim(self, letter, rows, cols, shows, kind, band):
        expected = "abcdefghi"[len(self.panels)] if len(self.panels) < 9 else None
        if letter != expected:
            raise ValueError(f"panels are lettered in order: the next panel is {expected!r}, not {letter!r}")
        if not str(shows or "").strip():
            raise ValueError(f"panel {letter}: say what it shows (shows=...); it goes to the storyboard and the manifest")
        try:
            (r0, r1), (c0, c1) = rows, cols
        except (TypeError, ValueError):
            raise ValueError("rows and cols are half-open cell ranges, e.g. rows=(0, 2), cols=(2, 3)") from None
        if not (0 <= r0 < r1 <= GRID and 0 <= c0 < c1 <= GRID):
            raise ValueError(f"panel {letter}: cells {rows} x {cols} are outside the 3 x 3 grid")
        tall, wide = r1 - r0, c1 - c0
        if band:
            if (tall, wide) != (1, GRID):
                raise ValueError(f"panel {letter}: a band is one row across all three columns (8.3 L1)")
        elif tall > 2 or wide > 2:
            raise ValueError(f"panel {letter}: a panel spans at most 2 x 2 cells; a full-width row is band=True "
                             "and only for content that is itself a row (8.3 L1, R9)")
        cells = {(row, col) for row in range(r0, r1) for col in range(c0, c1)}
        if cells & self._used:
            raise ValueError(f"panel {letter}: cells {sorted(cells & self._used)} already hold a panel")
        self._used |= cells
        panel = _Panel(letter, (r0, r1), (c0, c1), str(shows).strip(), kind, band, self._rect_in((r0, r1), (c0, c1)))
        self.panels.append(panel)
        return panel

    def _axes(self, rect_in):
        x, y, width, height = rect_in
        return self.fig.add_axes([x / self.width_in, y / self.height_in, width / self.width_in, height / self.height_in])

    def panel(self, letter, rows, cols, *, shows, kind="plot", band=False):
        """One panel over the given cells. Returns its matplotlib Axes."""
        panel = self._claim(letter, rows, cols, shows, kind, band)
        panel.axes.append(self._axes(panel.rect_in))
        return panel.axes[0]

    def schematic(self, letter, rows, cols, *, shows, band=False):
        """A drawn panel (the mechanism, a worked instance). Its data units are inches, so shapes keep their form."""
        panel = self._claim(letter, rows, cols, shows, "schematic", band)
        ax = self._axes(panel.rect_in)
        ax.set_xlim(0, panel.rect_in[2])
        ax.set_ylim(0, panel.rect_in[3])
        ax.set_axis_off()
        panel.axes.append(ax)
        return ax

    def multiples(self, letter, rows, cols, *, shows, nrows=1, ncols=2, gap_in=(0.26, 0.12), band=False):
        """Small multiples inside one panel: the same frame once per condition (8.9 F9).

        Returns an nrows x ncols array of Axes with shared limits; name each
        condition with ax.set_title, the one place a title is allowed.
        """
        panel = self._claim(letter, rows, cols, shows, "small_multiples", band)
        panel.facets = True
        x, y, width, height = panel.rect_in
        row_gap, col_gap = gap_in
        cell_w = (width - (ncols - 1) * col_gap) / ncols
        cell_h = (height - (nrows - 1) * row_gap) / nrows
        if cell_w <= 0.3 or cell_h <= 0.25:
            raise ValueError(f"panel {letter}: {nrows} x {ncols} multiples do not fit; give the panel more cells")
        grid = np.empty((nrows, ncols), dtype=object)
        first = None
        for row in range(nrows):
            for col in range(ncols):
                rect = (x + col * (cell_w + col_gap), y + height - (row + 1) * cell_h - row * row_gap, cell_w, cell_h)
                self._guide(rect)
                ax = self._axes(rect)
                if first is None:
                    first = ax
                else:
                    ax.sharex(first)
                    ax.sharey(first)
                if col > 0:
                    ax.tick_params(labelleft=False)
                if row < nrows - 1:
                    ax.tick_params(labelbottom=False)
                grid[row, col] = ax
                panel.axes.append(ax)
        return grid

    def frames(self, letter, rows, cols, *, shows, nrows=1, ncols=2, height_ratios=None, width_ratios=None,
               gap_in=None, spans=None, kind="plot", band=False):
        """Frames of different content inside one panel, on a grid of the panel's own.

        The panel's rectangle is divided into nrows x ncols cells
        (height_ratios and width_ratios give their shares; gap_in is
        (row gap, column gap) in inches, by default the figure's own
        gutters, so that a panel of two rows divided in two meets the rows
        beside it). Every frame's edges lie on lines its neighbours share.

        Returns an nrows x ncols array of Axes, each with its own limits and
        labels. With spans=[((r0, r1), (c0, c1)), ...] - half-open cell
        ranges of the panel's grid - it returns one Axes per span, in order.
        kind="schematic" is a drawn panel; drawing(ax) turns one frame into a
        drawing surface. For the same frame repeated across conditions use
        multiples(), which shares the limits.
        """
        height_ratios = tuple(height_ratios or (1,) * nrows)
        width_ratios = tuple(width_ratios or (1,) * ncols)
        if nrows < 1 or ncols < 1 or len(height_ratios) != nrows or len(width_ratios) != ncols or min(height_ratios + width_ratios) <= 0:
            raise ValueError(f"panel {letter}: one positive ratio per row (height_ratios) and per column (width_ratios)")
        if spans is None:
            cells = [((row, row + 1), (col, col + 1)) for row in range(nrows) for col in range(ncols)]
        else:
            cells, taken = [], set()
            for span in spans:
                try:
                    (r0, r1), (c0, c1) = span
                except (TypeError, ValueError):
                    raise ValueError("spans are half-open cell ranges of the panel's grid, e.g. ((0, 2), (0, 1))") from None
                if not (0 <= r0 < r1 <= nrows and 0 <= c0 < c1 <= ncols):
                    raise ValueError(f"panel {letter}: span {span} is outside its {nrows} x {ncols} grid")
                held = {(row, col) for row in range(r0, r1) for col in range(c0, c1)}
                if held & taken:
                    raise ValueError(f"panel {letter}: span {span} takes cells another frame holds")
                taken |= held
                cells.append(((r0, r1), (c0, c1)))
            if not cells:
                raise ValueError(f"panel {letter}: spans names no frame")
        panel = self._claim(letter, rows, cols, shows, kind, band)
        x, y, width, height = panel.rect_in
        row_gap, col_gap = gap_in if gap_in is not None else (self.gaps_in["row"], self.gaps_in["col"])
        free_w, free_h = width - (ncols - 1) * col_gap, height - (nrows - 1) * row_gap
        widths = [free_w * ratio / sum(width_ratios) for ratio in width_ratios]
        heights = [free_h * ratio / sum(height_ratios) for ratio in height_ratios]
        if min(widths) <= 0.3 or min(heights) <= 0.25:
            raise ValueError(f"panel {letter}: {nrows} x {ncols} frames do not fit; give the panel more cells or smaller gaps")

        def rect(span):
            (r0, r1), (c0, c1) = span
            left = x + sum(widths[:c0]) + c0 * col_gap
            top = y + height - sum(heights[:r0]) - r0 * row_gap
            tall = sum(heights[r0:r1]) + (r1 - r0 - 1) * row_gap
            return (left, top - tall, sum(widths[c0:c1]) + (c1 - c0 - 1) * col_gap, tall)

        for row in range(nrows):
            for col in range(ncols):
                self._guide(rect(((row, row + 1), (col, col + 1))))
        made = []
        for span in cells:
            ax = self._axes(rect(span))
            if kind == "schematic":
                self.drawing(ax)
            panel.axes.append(ax)
            made.append(ax)
        if spans is not None:
            return made
        grid = np.empty((nrows, ncols), dtype=object)
        for index, ax in enumerate(made):
            grid[index // ncols, index % ncols] = ax
        return grid

    def drawing(self, ax):
        """Turn a frame into a drawing surface: its data units are inches from its lower-left corner, and it has no axes."""
        self._panel_of(ax)
        box = ax.get_position(original=True)
        ax.set_xlim(0, box.width * self.width_in)
        ax.set_ylim(0, box.height * self.height_in)
        ax.set_axis_off()
        return ax

    def _panel_of(self, ax):
        for panel in self.panels:
            if any(ax is own for own in panel.axes):
                return panel
        raise ValueError("this Axes is not a panel of the figure")

    def inset(self, ax, bounds):
        """An inset inside a plot: `bounds` is (x, y, width, height) as fractions of the plot's Axes.

        It belongs to its panel, so its text is checked like the panel's own.
        An inset lies in the free space of a plot whose axes are drawn. It is
        not a way to place frames: on an Axes without axes it is a frame like
        any other and must lie on the lines of the grid, which frames() gives.
        """
        panel = self._panel_of(ax)
        x, y, width, height = (float(value) for value in bounds)
        if not (0 <= x and 0 <= y and width > 0 and height > 0 and x + width <= 1 + 1e-9 and y + height <= 1 + 1e-9):
            raise ValueError("an inset lies inside its panel: bounds are fractions of the panel's Axes")
        box = ax.get_position()
        child = self.fig.add_axes([box.x0 + x * box.width, box.y0 + y * box.height, width * box.width, height * box.height])
        child._kit_part = "inset"
        child._kit_parent = ax
        panel.axes.append(child)
        return child

    def colorbar(self, mappable, ax, *, label="", width_in=0.07, pad_in=0.05, labels_in=0.34):
        """A colour bar at the right of a panel, inside the panel's cells. Returns the Colorbar."""
        panel = self._panel_of(ax)
        box = ax.get_position()
        width, pad, labels = (value / self.width_in for value in (width_in, pad_in, labels_in))
        if box.width - width - pad - labels <= 0.3 * box.width:
            raise ValueError("the panel is too narrow for a colour bar; give it more cells")
        ax.set_position([box.x0, box.y0, box.width - width - pad - labels, box.height])
        self._guides["x"].add((box.x0 + box.width - width - pad - labels) * self.width_in)
        bar_axes = self.fig.add_axes([box.x1 - labels - width, box.y0, width, box.height])
        bar_axes._kit_part = "colorbar"
        panel.axes.append(bar_axes)
        bar = self.fig.colorbar(mappable, cax=bar_axes)
        bar.outline.set_linewidth(self.style["strokes_pt"]["axis"])
        if label:
            bar.set_label(label)
        return bar

    # ------------------------------------------------------------ schematic parts

    def box(self, ax, x, y, width, height, text, *, face="#ffffff", edge=None, text_pt=None, weight="normal", color=None):
        """A box with its text; the build fails when the text does not fit the box (8.6 S4)."""
        patch = FancyBboxPatch((x, y), width, height, boxstyle="round,pad=0,rounding_size=0.03",
                               facecolor=face, edgecolor=edge or PALETTE["ink"],
                               linewidth=self.style["strokes_pt"]["axis"])
        patch.set_gid(_BOX)
        ax.add_patch(patch)
        label = ax.text(x + width / 2, y + height / 2, text, ha="center", va="center",
                        fontsize=text_pt or self.style["sizes_pt"]["annotation"],
                        fontweight=weight, color=color or PALETTE["ink"], linespacing=1.15)
        label.set_gid(_BOX)
        self._boxes.append((patch, label))
        return patch

    def arrow(self, ax, start, end, *, gap_in=0.04, color=None, style="-|>", linestyle="-"):
        """A connector that stops a fixed gap short of both ends (8.6 S3). One style, one meaning (S2)."""
        start, end = np.asarray(start, dtype=float), np.asarray(end, dtype=float)
        length = float(np.hypot(*(end - start)))
        if length <= 2 * gap_in:
            raise ValueError("the arrow is shorter than its gaps")
        unit = (end - start) / length
        patch = FancyArrowPatch(tuple(start + unit * gap_in), tuple(end - unit * gap_in), arrowstyle=style,
                                mutation_scale=6, linewidth=self.style["strokes_pt"]["reference"],
                                linestyle=linestyle, color=color or PALETTE["ink"],
                                shrinkA=0, shrinkB=0)
        patch.set_gid(LEADER)
        ax.add_patch(patch)
        return patch

    # ------------------------------------------------------------ the common key

    def key(self, handles, labels, *, ncol=None):
        """The one key for encodings the whole figure shares, under the panels (R18)."""
        if not self.key_rows:
            raise ValueError("reserve the key's rows when the figure is made: Figure(..., key_rows=1)")
        if self._key is not None:
            raise ValueError("a figure has one common key; an encoding one panel uses goes in that panel's own legend")
        if len(handles) != len(labels) or not handles:
            raise ValueError("one label per handle")
        ncol = ncol or int(math.ceil(len(handles) / self.key_rows))
        band_centre = (self.margins_in["bottom"] * 0.0 + self.key_band_in / 2 + 0.03) / self.height_in
        self._key = self.fig.legend(handles, labels, loc="center", bbox_to_anchor=(0.5, band_centre), ncol=ncol,
                                    frameon=False, fontsize=max(self.style["sizes_pt"]["key"], self.min_font_pt),
                                    handlelength=1.6,
                                    columnspacing=1.4, handletextpad=0.5, borderaxespad=0.0, borderpad=0.0)
        self._key_ncol, self._key_count = ncol, len(handles)
        return self._key

    # ------------------------------------------------------------ layout: letters

    def _letter_text(self, letter):
        return PANEL_LABEL_FORMATS[self.letter_style].format(l=letter, u=letter.upper())

    def _place_letters(self, renderer):
        for text in self._letters:
            text.remove()
        self._letters = []
        left, top = {}, {}
        pad = 3.0 * self.dpi / POINTS_PER_INCH
        for panel in self.panels:
            cell_left = panel.rect_in[0] * self.dpi
            cell_top = (panel.rect_in[1] + panel.rect_in[3]) * self.dpi
            x0, y1 = cell_left, cell_top
            for ax in panel.axes:
                box = ax.get_tightbbox(renderer)
                if box is not None and np.isfinite([box.x0, box.y1]).all():
                    x0, y1 = min(x0, box.x0), max(y1, box.y1)
            c0, r0 = panel.cols[0], panel.rows[0]
            left[c0] = min(left.get(c0, x0), x0)
            top[r0] = max(top.get(r0, y1), y1)
        width_px, height_px = self.width_in * self.dpi, self.height_in * self.dpi
        for panel in self.panels:
            text = self.fig.text(max(0.0, left[panel.cols[0]]) / width_px, (top[panel.rows[0]] + pad) / height_px,
                                 self._letter_text(panel.letter), ha="left", va="baseline",
                                 fontsize=self.letter_pt, fontweight=self.letter_weight, color=PALETTE["ink"])
            text.set_gid(_LETTER)
            self._letters.append(text)

    # ------------------------------------------------------------ checks

    def _owned_texts(self, ax, facets):
        texts = []
        if ax.axison:
            for axis in (ax.xaxis, ax.yaxis):
                if axis.get_visible():
                    texts.extend(_tick_texts(axis))
                    texts.extend(text for text in (axis.label, axis.get_offset_text()) if _shown(text))
        titles = [text for text in (ax.title, ax._left_title, ax._right_title) if _shown(text)]
        texts.extend(titles)
        texts.extend(text for text in ax.texts if _shown(text))
        return texts, ([] if facets else titles)

    def _marks(self, ax, renderer):
        """The data marks of one Axes as (points, pad) clouds and pixel boxes."""
        scale = self.dpi / POINTS_PER_INCH
        clip = ax.get_window_extent(renderer)
        clouds, boxes = [], []

        def keep(points, artist):
            points = np.asarray(points, dtype=float).reshape(-1, 2)
            points = points[np.isfinite(points).all(axis=1)]
            if artist.get_clip_on() and len(points):
                inside = (points[:, 0] >= clip.x0 - 1) & (points[:, 0] <= clip.x1 + 1) & (points[:, 1] >= clip.y0 - 1) & (points[:, 1] <= clip.y1 + 1)
                points = points[inside]
            return points

        for line in ax.lines:
            if not line.get_visible() or line.get_gid() == LEADER:
                continue
            vertices = line.get_transform().transform_path(line.get_path()).vertices
            drawn = line.get_linestyle() not in ("None", "", " ", "none")
            marker = line.get_marker() not in (None, "None", "", " ", "none")
            pad = max(line.get_linewidth() / 2 if drawn else 0.0, line.get_markersize() / 2 if marker else 0.0) * scale
            clouds.append((keep(_densify(vertices) if drawn else vertices, line), pad))
        for collection in ax.collections:
            if not collection.get_visible() or collection.get_gid() == LEADER:
                continue
            if isinstance(collection, PathCollection):
                offsets = collection.get_offset_transform().transform(np.ma.filled(collection.get_offsets(), np.nan))
                sizes = collection.get_sizes()
                radius = (math.sqrt(float(np.max(sizes))) / 2 if len(sizes) else 2.0) * scale
                clouds.append((keep(offsets, collection), radius))
            elif isinstance(collection, (LineCollection, PolyCollection)):
                widths = collection.get_linewidths()
                pad = (float(np.max(widths)) / 2 if len(widths) else 0.5) * scale
                for path in collection.get_paths():
                    vertices = collection.get_transform().transform_path(path).vertices
                    if isinstance(collection, PolyCollection) and len(vertices):
                        vertices = np.vstack([vertices, vertices[:1]])
                    clouds.append((keep(_densify(vertices), collection), pad))
        for patch in ax.patches:
            if not patch.get_visible() or patch.get_gid() in (LEADER, _BOX):
                continue
            if isinstance(patch, Rectangle):
                box = patch.get_window_extent(renderer)
                if box.width > 0 and box.height > 0:
                    boxes.append(Bbox.intersection(box, clip) if patch.get_clip_on() else box)
            else:
                vertices = patch.get_transform().transform_path(patch.get_path()).vertices
                clouds.append((keep(_densify(vertices), patch), patch.get_linewidth() / 2 * scale))
        return clouds, [box for box in boxes if box is not None]

    def _evidence(self, panel, renderer):
        """What one panel shows, counted on the render (presentation standard F2, F4).

        values: the distinct places its data marks take - a point, a vertex of
        a curve, a bar, an end of an interval, a drawn shape, a cell of an
        image or a mesh. A rule (axhline, axvline, a span, a straight dashed
        line, anything unmarked in the style's reference colour) and a leader
        are not data, and two marks on one spot are one. printed_numbers and
        printed_words: the numbers and the words written inside the panel,
        its axes apart.
        """
        grain = 0.5 * self.dpi / POINTS_PER_INCH
        reference = mcolors.to_hex(PALETTE["reference"])
        frames, inset_values, printed, words = [], 0, 0, 0

        def is_reference(colours):
            try:
                rows = mcolors.to_rgba_array(colours)
            except (ValueError, TypeError):
                return False
            return len(rows) > 0 and all(mcolors.to_hex(row[:3]) == reference for row in rows)

        for ax in panel.axes:
            part = getattr(ax, "_kit_part", None)
            if part == "colorbar":
                continue
            clip = ax.get_window_extent(renderer)
            places, cells = set(), 0

            def note(points, artist):
                points = np.asarray(points, dtype=float).reshape(-1, 2)
                points = points[np.isfinite(points).all(axis=1)]
                if artist.get_clip_on() and len(points):
                    inside = ((points[:, 0] >= clip.x0 - 1) & (points[:, 0] <= clip.x1 + 1)
                              & (points[:, 1] >= clip.y0 - 1) & (points[:, 1] <= clip.y1 + 1))
                    points = points[inside]
                places.update(map(tuple, np.round(points / grain).astype(int).tolist()))

            for line in ax.lines:
                if not line.get_visible() or line.get_gid() == LEADER:
                    continue
                drawn = line.get_linestyle() not in ("None", "", " ", "none")
                marked = line.get_marker() not in (None, "None", "", " ", "none")
                if not (drawn or marked):
                    continue
                vertices = line.get_transform().transform_path(line.get_path()).vertices
                if not marked:
                    straight = len(vertices) <= 2
                    if is_reference(line.get_color()) or (straight and (line.get_transform() is not ax.transData
                                                                        or line.get_linestyle() not in ("-", "solid"))):
                        continue
                note(vertices, line)
            for collection in ax.collections:
                if not collection.get_visible() or collection.get_gid() == LEADER:
                    continue
                if isinstance(collection, QuadMesh):
                    values = collection.get_array()
                    cells += int(np.size(values)) if values is not None else 0
                    continue
                offsets = np.ma.filled(np.ma.asarray(collection.get_offsets(), dtype=float), np.nan).reshape(-1, 2)
                if isinstance(collection, PathCollection) or len(offsets) > 1:
                    note(collection.get_offset_transform().transform(offsets), collection)
                    continue
                if isinstance(collection, LineCollection) and is_reference(collection.get_edgecolor()):
                    continue
                for path in collection.get_paths():
                    note(collection.get_transform().transform_path(path).vertices, collection)
            for patch in ax.patches:
                if not patch.get_visible() or patch.get_gid() == LEADER or patch.get_data_transform() is not ax.transData:
                    continue
                if isinstance(patch, Rectangle):
                    box = patch.get_window_extent(renderer)
                    if box.width > 0 or box.height > 0:
                        note([[(box.x0 + box.x1) / 2, box.y1], [(box.x0 + box.x1) / 2, box.y0]][:1 if box.height > 0 else 2], patch)
                else:
                    vertices = patch.get_transform().transform_path(patch.get_path()).vertices
                    vertices = vertices[np.isfinite(vertices).all(axis=1)]
                    if len(vertices):
                        note([vertices.mean(axis=0)], patch)
            for image in ax.images:
                if image.get_visible():
                    shape = np.shape(image.get_array())
                    cells += int(shape[0] * shape[1]) if len(shape) >= 2 else 0
            for text in ax.texts:
                if _shown(text):
                    printed += len(re.findall(r"\d[\d,]*(?:\.\d+)?", text.get_text()))
                    words += len(re.findall(r"[^\W\d_]{2,}", text.get_text()))
            if part == "inset":
                inset_values += len(places) + cells
            else:
                frames.append(len(places) + cells)
        shown = {"values": sum(frames) + inset_values, "printed_numbers": printed, "printed_words": words,
                 "area_in2": round(panel.rect_in[2] * panel.rect_in[3], 2)}
        if len(frames) > 1:
            shown["frames"] = frames
        return shown

    def _layout_frames(self):
        """Every Axes that sets a rectangle on the page, with its drawn edges in inches.

        A colour bar belongs to its plot, and an inset that lies inside a
        plot whose axes are drawn is in that plot's free space: neither is a
        frame of the layout. An "inset" on an Axes without axes, or one that
        lies outside the frame it was made on, is.
        """
        slack = ALIGN_TOL_IN / min(self.width_in, self.height_in)
        frames = []
        for panel in self.panels:
            for index, ax in enumerate(panel.axes):
                if getattr(ax, "_kit_part", None) == "colorbar" or not ax.get_visible():
                    continue
                drawn, given = ax.get_position(), ax.get_position(original=True)
                parent = getattr(ax, "_kit_parent", None)
                if parent is not None and parent.axison:
                    host = parent.get_position()
                    if (drawn.x0 >= host.x0 - slack and drawn.x1 <= host.x1 + slack
                            and drawn.y0 >= host.y0 - slack and drawn.y1 <= host.y1 + slack):
                        continue
                size = (drawn.width * self.width_in, drawn.height * self.height_in)
                cell = (given.width * self.width_in, given.height * self.height_in)
                frames.append({
                    "name": f"panel {panel.letter}" if len(panel.axes) == 1 else f"frame {index + 1} of panel {panel.letter}",
                    "edges": {"left": drawn.x0 * self.width_in, "right": drawn.x1 * self.width_in,
                              "bottom": drawn.y0 * self.height_in, "top": drawn.y1 * self.height_in},
                    "given": {"left": given.x0 * self.width_in, "right": given.x1 * self.width_in,
                              "bottom": given.y0 * self.height_in, "top": given.y1 * self.height_in},
                    "size": size, "cell": cell,
                    # Drawn at a fixed aspect, the frame is smaller than the rectangle it was given.
                    "locked": abs(size[0] - cell[0]) > ALIGN_TOL_IN or abs(size[1] - cell[1]) > ALIGN_TOL_IN,
                    # A picture or a drawing has no axes to line up; a plot has.
                    "picture": not ax.axison or ax.name != "rectilinear",
                    "placed": parent is not None,
                })
        return frames

    def _alignment_checks(self, found):
        frames = self._layout_frames()

        def away(side, value):
            lines = self._guides["x" if side in ("left", "right") else "y"]
            return min((abs(value - line) for line in lines), default=math.inf)

        how = ("every frame takes its rectangle from the grid: divide a panel with frames() or multiples(), whose "
               "divisions share their lines, and never place a frame by hand (inset() on an Axes without axes, "
               "set_position, subplots_adjust, tight_layout) (8.3 L3)")
        for frame in frames:
            frame["on"] = {side for side, value in frame["edges"].items() if away(side, value) <= ALIGN_TOL_IN}
            name = frame["name"]
            # The rectangle the frame was given, whatever it then drew in it.
            distance = {side: away(side, value) for side, value in frame["given"].items()}
            off = [side for side in ("left", "right", "bottom", "top") if distance[side] > ALIGN_TOL_IN]
            if off:
                worst = max(off, key=lambda side: distance[side])
                found["axes_off_grid"].append(
                    f"{name}{' (placed with inset())' if frame['placed'] else ''}: its {', '.join(off)} "
                    f"edge{'s lie' if len(off) > 1 else ' lies'} off the lines of the grid "
                    f"(the {worst} edge by {distance[worst]:.2f} in); {how}")
            elif not frame["locked"]:
                continue
            elif not frame["picture"]:
                found["axes_off_grid"].append(
                    f"{name} is drawn at a fixed aspect and takes {frame['size'][0]:.2f} x {frame['size'][1]:.2f} in of its "
                    f"{frame['cell'][0]:.2f} x {frame['cell'][1]:.2f} in cell, so its axes lie on no line another frame shares; "
                    "a plot fills its cell: set_aspect(..., adjustable='datalim') keeps the aspect and widens the limits, "
                    "aspect='auto' fills the cell with an image, or give the cell the shape of the data with "
                    "frames(width_ratios=..., height_ratios=...) (8.3 L3)")
            elif not (frame["on"] & {"left", "right"}) or not (frame["on"] & {"bottom", "top"}):
                found["axes_off_grid"].append(
                    f"{name}: a picture at a fixed aspect floats inside its cell ({frame['size'][0]:.2f} x {frame['size'][1]:.2f} in "
                    f"of {frame['cell'][0]:.2f} x {frame['cell'][1]:.2f} in), with an edge on no line of the grid; give the cell the "
                    "picture's shape with frames(width_ratios=..., height_ratios=...), or anchor the picture to the line its "
                    "neighbours share (ax.set_anchor('NW'), or another corner or side) (8.3 L3)")
        # Frames that stand side by side share the lines of their x axes; frames
        # that stand one above the other share the lines of their y axes.
        for index, first in enumerate(frames):
            for second in frames[index + 1:]:
                a, b = first["edges"], second["edges"]
                beside = min(a["top"], b["top"]) - max(a["bottom"], b["bottom"]) > ALIGN_TOL_IN
                stacked = min(a["right"], b["right"]) - max(a["left"], b["left"]) > ALIGN_TOL_IN
                if beside == stacked:
                    # One holds the other (a panel and the frames placed on it), or they stand apart.
                    continue
                for side in (("bottom", "top") if beside else ("left", "right")):
                    # The free edge of a picture drawn at a fixed aspect follows the picture.
                    if any(frame["locked"] and side not in frame["on"] for frame in (first, second)):
                        continue
                    gap = abs(a[side] - b[side])
                    if ALIGN_TOL_IN < gap < ALIGN_NEAR_IN:
                        axis = {"bottom": "x axes", "top": "top edges", "left": "y axes", "right": "right edges"}[side]
                        found["axes_misaligned"].append(
                            f"{first['name']} and {second['name']} stand {'side by side' if beside else 'one above the other'} "
                            f"with their {axis} {gap:.2f} in apart; frames that nearly line up lie on one line: give the two "
                            "divisions the same gaps and ratios, or make the difference a difference of the grid (8.3 L3)")
        lines = lambda side: sorted({round(frame["edges"][side], 3) for frame in frames})
        self._alignment = {"frames": len(frames), "tolerance_in": ALIGN_TOL_IN,
                           "x_lines_in": sorted(set(lines("left")) | set(lines("right"))),
                           "y_lines_in": sorted(set(lines("bottom")) | set(lines("top")))}

    def measure(self):
        """What each panel shows, as the checks counted it: [{letter, kind, values, printed_numbers, printed_words, area_in2, frames}]."""
        self.check()
        return [{"letter": panel.letter, "kind": panel.kind, **self._shown[panel.letter]} for panel in self.panels]

    def _run_checks(self, renderer):
        found = {name: [] for name in CHECKS}
        self._shown = {panel.letter: self._evidence(panel, renderer) for panel in self.panels}
        width_px, height_px = self.width_in * self.dpi, self.height_in * self.dpi
        page = Bbox.from_extents(-0.5, -0.5, width_px + 0.5, height_px + 0.5)

        def extent(text):
            # An annotation's own extent takes in its arrow; the arrow is a
            # leader, and only the words can sit on a mark or on other words.
            if isinstance(text, Annotation):
                text.update_positions(renderer)
            return Text.get_window_extent(text, renderer)

        # Words that touch read as one word: text needs clear space around it.
        clear = 0.6 * self.dpi / POINTS_PER_INCH

        def spaced(box):
            return Bbox.from_extents(box.x0 - clear, box.y0 - clear, box.x1 + clear, box.y1 + clear)

        blocks = []            # (owner letter or None, label, box, text or None): what must not collide
        every_text = []        # (label, text) for size and minus checks
        registered = {id(ax): panel for panel in self.panels for ax in panel.axes}

        for ax in self.fig.axes:
            if id(ax) not in registered:
                found["unregistered_axes"].append(
                    "the figure holds an Axes the kit did not make (an inset, a twin axis, a colour bar); "
                    "make every panel with panel(), schematic() or multiples()")
        for panel in self.panels:
            for ax in panel.axes:
                texts, titles = self._owned_texts(ax, panel.facets)
                for title in titles:
                    found["panel_title"].append(f"panel {panel.letter} carries the title {_label(title)}; "
                                                "a panel carries its letter alone and the caption names it (8.4 T1)")
                legend = ax.get_legend()
                if legend is not None and legend.get_visible():
                    blocks.append((panel.letter, f"the key of panel {panel.letter}", legend.get_window_extent(renderer), None))
                    every_text.extend((f"key of panel {panel.letter}", text) for text in legend.get_texts() if _shown(text))
                for text in texts:
                    blocks.append((panel.letter, f"{_label(text)} of panel {panel.letter}", extent(text), text))
                    every_text.append((f"panel {panel.letter}", text))
        for text in self.fig.texts:
            if not _shown(text):
                continue
            if text.get_gid() == _LETTER:
                blocks.append((None, f"letter {_label(text)}", extent(text), text))
                every_text.append(("letter", text))
            else:
                found["figure_level_text"].append(
                    f"{_label(text)} is figure-level text; a figure carries only its panel letters and one common key (8.4 T3)")
        key_box = None
        for legend in self.fig.legends:
            if legend is self._key:
                key_box = legend.get_window_extent(renderer)
                blocks.append((None, "the common key", key_box, None))
                every_text.extend(("common key", text) for text in legend.get_texts() if _shown(text))
            else:
                found["figure_level_text"].append("a second figure-level legend; a figure has one common key, made with key() (R18)")

        # Text past the figure edge.
        for owner, label, box, text in blocks:
            if box.x0 < page.x0 or box.y0 < page.y0 or box.x1 > page.x1 or box.y1 > page.y1:
                found["text_past_figure_edge"].append(f"{label} runs past the figure edge")
        # Text in another panel; text on text.
        panel_boxes = [(panel.letter, ax.get_window_extent(renderer)) for panel in self.panels for ax in panel.axes]
        for owner, label, box, text in blocks:
            if owner is None:
                continue
            for letter, area in panel_boxes:
                if letter != owner and _overlap(box, area):
                    found["text_in_another_panel"].append(f"{label} reaches into panel {letter}")
        for index, (owner, label, box, text) in enumerate(blocks):
            for other_owner, other_label, other_box, other_text in blocks[index + 1:]:
                if _overlap(spaced(box), spaced(other_box)):
                    found["text_on_text"].append(f"{label} overlaps or touches {other_label}")
        # Panel on panel: everything a panel draws, against every other panel.
        tight = []
        for panel in self.panels:
            parts = [box for box in (ax.get_tightbbox(renderer) for ax in panel.axes) if box is not None]
            if parts:
                tight.append((panel.letter, Bbox.union(parts)))
        for index, (letter, box) in enumerate(tight):
            for other_letter, other_box in tight[index + 1:]:
                if _overlap(box, other_box):
                    found["panel_on_panel"].append(f"panel {letter} overlaps panel {other_letter}")
        # Size and minus signs.
        for where, text in every_text:
            if text.get_fontsize() < self.min_font_pt - 1e-6:
                found["text_under_minimum"].append(f"{_label(text)} ({where}) is {text.get_fontsize():.1f} pt; "
                                                   f"the minimum at printed size is {self.min_font_pt:g} pt (8.7 P2)")
            if re.search(r"(?<![\w)\]}])-(?=\.?\d)", text.get_text()):
                found["hyphen_for_minus"].append(f"{_label(text)} ({where}) writes a minus as a hyphen; use U+2212 (8.7 P3)")
        # A label or key on a data mark.
        for panel in self.panels:
            for ax in panel.axes:
                clouds, boxes = self._marks(ax, renderer)
                labels = [(f"{_label(text)} of panel {panel.letter}", extent(text)) for text in ax.texts
                          if _shown(text) and text.get_gid() not in (ON_MARK, _BOX)]
                legend = ax.get_legend()
                if legend is not None and legend.get_visible():
                    labels.append((f"the key of panel {panel.letter}", legend.get_window_extent(renderer)))
                for label, box in labels:
                    if any(_points_in(points, box, pad) for points, pad in clouds) or any(_overlap(box, mark, 0.75) for mark in boxes):
                        found["label_on_data"].append(f"{label} sits on a data mark; move it to free space, or tag a leader "
                                                      "line with gid 'leader' and a number printed inside its own mark with gid 'on-mark' (8.5 E3)")
        # Text outside its box.
        for patch, text in self._boxes:
            outer, inner = patch.get_window_extent(renderer), extent(text)
            if inner.x0 < outer.x0 or inner.x1 > outer.x1 or inner.y0 < outer.y0 or inner.y1 > outer.y1:
                found["text_outside_box"].append(f"{_label(text)} does not fit its box; widen the box or break the text (8.6 S4)")
        # The common key.
        if key_box is not None:
            if key_box.x0 < 0 or key_box.x1 > width_px or key_box.y0 < 0 or key_box.y1 > height_px:
                found["key_placement"].append("the common key runs past the figure edge; remove marks or use both rows (R18)")
            for letter, box in tight:
                if _overlap(key_box, box):
                    found["key_placement"].append(f"the common key overlaps panel {letter}")
            rows = int(math.ceil(self._key_count / self._key_ncol))
            if rows > 2 or rows > self.key_rows:
                found["key_rows"].append(f"the common key takes {rows} row(s) and {self.key_rows} were reserved; "
                                         "at most two, and remove marks rather than lengthen it (R18)")
        elif self.key_rows:
            found["key_rows"].append("rows were reserved for a common key and none was drawn; call key() or set key_rows=0")
        for panel in self.panels:
            used = sorted(self._library_colours(panel))
            if used:
                found["library_default_colour"].append(
                    f"panel {panel.letter} draws in {', '.join(used)}, the plotting library's default colour cycle; "
                    "every mark takes a colour of the paper's style sheet, one meaning per colour (8.5)")
        for panel in self.panels:
            # A drawn panel is judged by eye (F8); a supplementary figure may be one diagnostic.
            if panel.kind == "schematic" or self.supplementary:
                continue
            shown = self._shown[panel.letter]
            frames = shown.get("frames") if panel.facets else None
            remedy = ("show the units behind each summary (every fit, seed, trial or rollout the sources hold) or the "
                      "evidence itself (trajectories, traces, images), join it to the panel that shares its axes, or state "
                      "the values in the text and give the area to evidence (presentation standard F2, F4)")
            if shown["values"] < MIN_PANEL_VALUES:
                found["sparse_panel"].append(
                    f"panel {panel.letter} shows {shown['values']} value(s) on {shown['area_in2']:g} square inches, "
                    f"which a sentence or a small table carries; a plot panel shows at least {MIN_PANEL_VALUES}: {remedy}")
            elif frames and min(frames) < MIN_FRAME_VALUES:
                found["sparse_panel"].append(
                    f"panel {panel.letter} repeats its frame {len(frames)} times with as few as {min(frames)} value(s) "
                    f"in a frame; a frame shows at least {MIN_FRAME_VALUES}: put the conditions on one axis, or {remedy}")
        self._alignment_checks(found)
        if len(self.panels) < 2 and not self.supplementary:
            found["panel_count"].append("a main figure is a composite: one question answered by several lettered panels "
                                        "(8, 8.3 L1); a result that would stand alone is a panel of the figure whose question it answers")
        return {name: messages for name, messages in found.items() if messages}

    def _library_colours(self, panel):
        """Colours of the plotting library's default cycle on the marks of a panel."""
        allowed = set(self.style_colours())
        seen = set()

        def note(values):
            try:
                rgba = mcolors.to_rgba_array(values)
            except (ValueError, TypeError):
                return
            for row in rgba[:64]:
                if row[3] > 0:
                    seen.add(mcolors.to_hex(row[:3]))

        for ax in panel.axes:
            for line in ax.lines:
                if line.get_visible():
                    note(line.get_color())
                    if line.get_marker() not in (None, "None", "", " ", "none"):
                        note(line.get_markerfacecolor())
            for collection in ax.collections:
                if collection.get_visible() and collection.get_array() is None:
                    note(collection.get_facecolor())
                    note(collection.get_edgecolor())
            for patch in ax.patches:
                if patch.get_visible():
                    note(patch.get_facecolor())
                    note(patch.get_edgecolor())
        return {colour for colour in seen if colour in LIBRARY_DEFAULT_COLOURS and colour not in allowed}

    def style_colours(self):
        """Every colour of the paper's palette, pale forms included."""
        values = [PALETTE["ink"], PALETTE["muted"], PALETTE["reference"], PALETTE["accent"], PALETTE["accent_pale"],
                  *PALETTE["baselines"], *PALETTE["baselines_pale"]]
        return [mcolors.to_hex(value) for value in values]

    # ------------------------------------------------------------ build

    def proof(self, path):
        """Write the render as it stands, at 100% and in greyscale, and return the violations.

        A proof is for looking at: it is written whether or not a check
        fires, and it is not a figure of the paper. `path` is the PNG;
        <name>.grey.png is written beside it. measure() gives what each
        panel shows, counted on the same render.
        """
        from PIL import Image

        path = Path(path)
        violations = self.check()
        path.parent.mkdir(parents=True, exist_ok=True)
        pixels = np.asarray(self.canvas.buffer_rgba())[..., :3]
        Image.fromarray(pixels).save(path, dpi=(self.dpi, self.dpi))
        grey = (pixels.astype(float) @ np.array([0.2126, 0.7152, 0.0722])).round().astype(np.uint8)
        Image.fromarray(grey).save(path.with_name(f"{path.stem}.grey.png"), dpi=(self.dpi, self.dpi))
        return violations

    def check(self):
        """Lay out, letter and check without writing. Returns {check: [violations]}."""
        self.canvas.draw()
        self._place_letters(self.canvas.get_renderer())
        self.canvas.draw()
        return self._run_checks(self.canvas.get_renderer())

    def finish(self, path, *, generator, sources=(), claim=None):
        """Check, then write the PNG, the PDF and the manifest. Returns the figure's record.

        `generator` is the script that draws the figure (pass __file__); `sources`
        are the frozen tables every mark comes from.
        """
        path = Path(path)
        if path.suffix.lower() != ".png":
            raise ValueError("finish() takes the .png path; the PDF and the manifest are written beside it")
        violations = self.check()
        stem = path.with_suffix("")
        rejected = Path(f"{stem}.rejected.png")
        manifest_path = Path(f"{stem}.manifest.json")
        if violations:
            path.parent.mkdir(parents=True, exist_ok=True)
            self.fig.savefig(rejected, dpi=min(self.dpi, 200))
            for stale in (path, path.with_suffix(".pdf"), manifest_path):
                # An output of an earlier build must not stand for this one (8.8).
                if stale.exists():
                    stale.unlink()
            raise FigureCheckError(violations, rejected)
        sources = [Path(source) for source in sources]
        missing = [str(source) for source in [*sources, Path(generator)] if not Path(source).is_file()]
        if missing:
            raise FileNotFoundError(f"every panel traces to a file on disk (8.8 manifest); missing: {missing}")
        path.parent.mkdir(parents=True, exist_ok=True)
        if rejected.exists():
            rejected.unlink()
        self.fig.savefig(path, dpi=self.dpi)
        # The paper includes the vector file: live text and strokes at any zoom.
        self.fig.savefig(path.with_suffix(".pdf"), dpi=600)
        normalised = _reembed_fonts(path.with_suffix(".pdf")) if str(self.style.get("font_file") or "").lower().endswith(".otf") else False
        sizes = [text.get_fontsize() for text in self.fig.findobj(Text) if _shown(text)]
        panels = []
        for panel in self.panels:
            first = panel.axes[0]
            entry = {"letter": panel.letter, "rows": list(panel.rows), "cols": list(panel.cols), "shows": panel.shows,
                     "kind": panel.kind}
            if panel.band:
                entry["band"] = True
            if panel.facets:
                entry["facets"] = len(panel.axes)
            if first.axison:
                labels = [ax for ax in panel.axes]
                x_label = next((ax.get_xlabel() for ax in labels if ax.get_xlabel()), "")
                y_label = next((ax.get_ylabel() for ax in labels if ax.get_ylabel()), "")
                entry["axes"] = {"x": x_label, "y": y_label}
            entry["evidence"] = self._shown[panel.letter]
            panels.append(entry)
        manifest = {
            "kit": "figure_kit", "kit_version": KIT_VERSION,
            "figure_id": self.figure_id, "question": self.question, "claim": claim, "status": self.status,
            "span": self.span, "supplementary": self.supplementary,
            "style": self.style,
            "canvas": {"width_in": round(self.width_in, 4), "height_in": round(self.height_in, 4), "dpi": self.dpi,
                       "venue": self.canvas_source},
            "grid": {"rows": GRID, "cols": GRID, "margins_in": self.margins_in, "gaps_in": self.gaps_in,
                     "row_ratios": list(self.row_ratios), "emphasis": self.emphasis,
                     "col_ratios": list(self.col_ratios), "col_reason": self.col_reason},
            # The lines the frames lie on, as the alignment checks measured them.
            "alignment": self._alignment,
            "panels": panels,
            "key": {"entries": self._key_count, "rows": int(math.ceil(self._key_count / self._key_ncol))} if self._key else None,
            "checks": {name: 0 for name in CHECKS},
            "min_font_pt": round(min(sizes), 2) if sizes else None,
            "min_font_required_pt": self.min_font_pt,
            "image": {"path": str(path.resolve()), "sha256": _sha256(path)},
            "pdf": {"path": str(path.with_suffix(".pdf").resolve()), "sha256": _sha256(path.with_suffix(".pdf")),
                    "fonts_reembedded": normalised},
            "generator": {"path": str(Path(generator).resolve()), "sha256": _sha256(generator)},
            "sources": [{"path": str(source.resolve()), "sha256": _sha256(source)} for source in sources],
        }
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        return self.record(path, manifest_path, generator, sources)

    def record(self, path, manifest_path, generator, sources):
        """The fields of this figure's entry in the illustrator's reply; add id-independent ones (caption, claim) yourself."""
        return {
            "id": self.figure_id,
            "question": self.question,
            "span": self.span,
            "path": str(Path(path).resolve()),
            "manifest": str(Path(manifest_path).resolve()),
            "generator": str(Path(generator).resolve()),
            "source_tables": [str(Path(source).resolve()) for source in sources],
            "panels": [{"letter": panel.letter, "shows": panel.shows, "kind": panel.kind} for panel in self.panels],
            "layout_check": {
                "text_overlaps": 0, "text_over_data_overlaps": 0, "clipped_artists": 0,
                "min_font_pt": min((text.get_fontsize() for text in self.fig.findobj(Text) if _shown(text)), default=None),
                "measured_with": f"drivers/figures/figure_kit.py v{KIT_VERSION}: build-failing checks on the Agg render at {self.dpi} dpi",
            },
        }


# ---------------------------------------------------------------- self-test


def _clean_figure(tmp, **overrides):
    rng = np.random.default_rng(7)
    fig = Figure("t", "Does the kit lay out a composite?", width_in=7.0, key_rows=1, **overrides)
    a = fig.panel("a", rows=(0, 2), cols=(0, 2), shows="two series against a condition")
    x = np.arange(6)
    first, = a.plot(x, 0.4 + 0.08 * x, marker="o", color=PALETTE["accent"])
    second, = a.plot(x, 0.42 + 0.01 * x, marker="s", color=PALETTE["baselines"][0])
    a.set_xlabel("condition (rad)")
    a.set_ylabel("success (fraction)")
    b = fig.panel("b", rows=(0, 1), cols=(2, 3), shows="paired differences")
    b.scatter(rng.normal(0.2, 0.05, 20), rng.uniform(0, 1, 20), s=8, color=PALETTE["accent"])
    b.axvline(0, color=PALETTE["reference"], linestyle="--", linewidth=0.7)
    b.set_xlabel("difference (points)")
    b.set_ylabel("pair")
    c = fig.panel("c", rows=(1, 2), cols=(2, 3), shows="a count per unit")
    c.barh(["one", "two", "three"], [3, 5, 2], color=PALETTE["baselines_pale"][0])
    c.scatter([2.7, 2.9, 3.1, 3.3, 4.6, 4.9, 5.1, 5.4, 1.7, 1.9, 2.1, 2.3], ["one"] * 4 + ["two"] * 4 + ["three"] * 4,
              s=5, color=PALETTE["ink"], zorder=3)
    c.set_xlabel("count")
    d = fig.multiples("d", rows=(2, 3), cols=(0, 2), shows="the frame per condition", ncols=3)
    for index, ax in enumerate(d[0]):
        ax.plot(x, 0.5 + 0.02 * index * x, color=PALETTE["accent"])
        ax.set_title(f"condition {index + 1}")
        ax.set_xlabel("step")
    d[0, 0].set_ylabel("rate")
    e = fig.schematic("e", rows=(2, 3), cols=(2, 3), shows="the construction")
    fig.box(e, 0.05, 0.25, 0.7, 0.3, "input")
    fig.box(e, 1.0, 0.25, 0.7, 0.3, "method")
    fig.arrow(e, (0.75, 0.4), (1.0, 0.4))
    fig.key([first, second], ["method", "comparison"])
    return fig, {"a": a, "b": b, "c": c, "d": d, "e": e}


def _test_style(**overrides):
    return {
        "type_family": ["Liberation Sans", "Arial", "Helvetica", "TeX Gyre Heros", "Inter", "Open Sans", "Roboto"],
        "sizes_pt": {"panel_label": 9, "axis_label": 7, "tick": 6.5, "annotation": 6.5},
        "strokes_pt": {"axis": 0.5, "data": 1.0, "reference": 0.5},
        "palette": [
            {"role": "accent", "colour": "#d1495b", "means": "the method", "marker": "o"},
            {"role": "comparison", "colour": "#00798c", "means": "the first comparison", "marker": "s"},
            {"role": "comparison", "colour": "#edae49", "means": "the second comparison"},
            {"role": "ink", "colour": "#222222"},
        ],
        "panel_label_format": "A", "panel_label_weight": "bold",
        "derived_from": "the kit's own test",
        **overrides,
    }


def self_test():
    use_style(None)
    tmp = Path(tempfile.mkdtemp(prefix="figure-kit-self-test-"))
    generator = Path(__file__)
    source = tmp / "table.csv"
    source.write_text("x,y\n1,2\n", encoding="utf-8")
    failures = []

    def expect(name, build):
        fig, axes = _clean_figure(tmp)
        build(fig, axes)
        found = fig.check()
        if name not in found:
            failures.append(f"{name}: the check did not fire (found {sorted(found)})")
        return found

    def raises(label, action, text):
        try:
            action()
        except ValueError as error:
            if text not in str(error):
                failures.append(f"{label}: wrong message: {error}")
        else:
            failures.append(f"{label}: no error")

    try:
        fig, _ = _clean_figure(tmp)
        clean = fig.check()
        if clean:
            failures.append(f"the clean figure fails: {clean}")
        record = fig.finish(tmp / "clean.png", generator=generator, sources=[source])
        manifest = json.loads((tmp / "clean.manifest.json").read_text(encoding="utf-8"))
        if manifest["image"]["sha256"] != _sha256(tmp / "clean.png") or len(manifest["panels"]) != 5:
            failures.append("the manifest does not describe the image it was written with")
        counted = {panel["letter"]: panel["evidence"] for panel in manifest["panels"]}
        if not (counted["a"]["values"] == 12 and counted["b"]["values"] == 20 and counted["c"]["values"] == 15
                and counted["d"]["frames"] == [6, 6, 6] and counted["a"]["printed_numbers"] == 0
                and [entry["values"] for entry in fig.measure()] == [entry["values"] for entry in counted.values()]):
            failures.append(f"the manifest does not count what each panel shows: {counted}")
        if [panel["letter"] for panel in record["panels"]] != list("abcde") or record["span"] != "text":
            failures.append("the record does not list the panels")
        if not (tmp / "clean.pdf").is_file():
            failures.append("no PDF beside the PNG")
        # Seven frames (a, b, c, three of d, e) on the lines of the grid.
        aligned = manifest.get("alignment") or {}
        if not (aligned.get("frames") == 7 and aligned.get("tolerance_in") == ALIGN_TOL_IN
                and len(aligned.get("y_lines_in", [])) == 6 and len(aligned.get("x_lines_in", [])) == 8):
            failures.append(f"the manifest does not record the lines the frames lie on: {aligned}")
        # Letters of a grid column share one x; letters of a grid row share one baseline (T2).
        spots = {text.get_text(): text.get_position() for text in fig._letters}
        if not (abs(spots["a"][0] - spots["d"][0]) < 1e-9 and abs(spots["b"][0] - spots["c"][0]) < 1e-9
                and abs(spots["b"][0] - spots["e"][0]) < 1e-9 and abs(spots["a"][1] - spots["b"][1]) < 1e-9
                and abs(spots["d"][1] - spots["e"][1]) < 1e-9):
            failures.append(f"panel letters are not aligned: {spots}")

        expect("text_past_figure_edge", lambda fig, ax: ax["c"].set_xlabel("a label far too long for its panel " * 3))
        expect("text_in_another_panel", lambda fig, ax: ax["b"].set_ylabel("a y label\nthat is\nfar\ntoo\nwide\nfor\nits gutter", rotation=0, labelpad=40))
        expect("text_on_text", lambda fig, ax: (ax["a"].text(2, 0.5, "first note"), ax["a"].text(2.1, 0.5, "second note")))
        # Labels that touch read as one label.
        def touching(fig, ax):
            first = ax["a"].text(1.0, 0.7, "+0.05", ha="right", va="center")
            ax["a"].text(1.0, 0.7, "−0.05", ha="left", va="center")
        expect("text_on_text", touching)
        expect("panel_on_panel", lambda fig, ax: (ax["a"].set_xlim(0, 5), ax["a"].plot([0, 9], [0.5, 0.5], clip_on=False)))
        expect("figure_level_text", lambda fig, ax: fig.fig.suptitle("A title on the figure"))
        expect("panel_title", lambda fig, ax: ax["b"].set_title("Paired differences"))
        expect("text_under_minimum", lambda fig, ax: ax["a"].text(4, 0.45, "tiny", fontsize=4))
        expect("hyphen_for_minus", lambda fig, ax: ax["a"].text(4, 0.45, "-0.05 rad"))
        expect("label_on_data", lambda fig, ax: ax["a"].text(2, 0.56, "on the line", ha="center", va="center"))
        expect("label_on_data", lambda fig, ax: ax["c"].text(1.5, 1, "on the bar", ha="center", va="center"))
        expect("text_outside_box", lambda fig, ax: fig.box(ax["e"], 0.1, 0.02, 0.3, 0.12, "text that cannot fit this box"))
        expect("unregistered_axes", lambda fig, ax: ax["a"].twinx())
        expect("unregistered_axes", lambda fig, ax: fig.fig.add_axes([0.4, 0.4, 0.1, 0.1]))

        # Alignment: a frame moved by hand, a plot at a fixed aspect that does
        # not fill its cell, and frames placed with inset() on a hidden panel.
        def nudged(fig, ax):
            box = ax["b"].get_position()
            ax["b"].set_position([box.x0, box.y0 + 0.02, box.width, box.height - 0.02])
        off = expect("axes_off_grid", nudged).get("axes_off_grid", [""])
        if not off[0].startswith("panel b: its bottom edge lies off the lines of the grid (the bottom edge by 0.0"):
            failures.append(f"axes_off_grid: wrong message: {off}")
        # The frames of d stand beside e: an x axis lifted off their line.
        def lifted(fig, ax):
            box = ax["e"].get_position()
            ax["e"].set_position([box.x0, box.y0 + 0.02, box.width, box.height - 0.02])
        apart = expect("axes_misaligned", lifted).get("axes_misaligned", [""])
        if not apart[0].startswith("frame 1 of panel d and panel e stand side by side with their x axes 0.0"):
            failures.append(f"axes_misaligned: wrong message: {apart}")
        locked = expect("axes_off_grid", lambda fig, ax: ax["b"].set_aspect("equal", adjustable="box")).get("axes_off_grid", [""])
        if "is drawn at a fixed aspect" not in locked[0]:
            failures.append(f"axes_off_grid: a plot at a fixed aspect: wrong message: {locked}")
        def by_hand(fig, ax):
            for index in range(2):
                placed = fig.inset(ax["e"], (0.03 + 0.5 * index, 0.12, 0.42, 0.7))
                placed.plot([0, 1, 2], [0, 1, 0.5], color=PALETTE["accent"])
                placed.tick_params(labelbottom=False, labelleft=False)
        placed = expect("axes_off_grid", by_hand).get("axes_off_grid", [""])
        if not placed[0].startswith("frame 2 of panel e (placed with inset()): its left, right, bottom, top edges lie off"):
            failures.append(f"axes_off_grid: frames placed with inset(): {placed}")
        # A plot shrunk by hand with a second frame set beside it as its "inset".
        def beside(fig, ax):
            box = ax["b"].get_position()
            side = fig.inset(ax["b"], (0.7, 0, 0.3, 1))
            side.plot([0, 1, 2], [0, 1, 0.5], color=PALETTE["accent"])
            side.tick_params(labelbottom=False, labelleft=False)
            ax["b"].set_position([box.x0, box.y0, 0.6 * box.width, box.height])
        shrunk = expect("axes_off_grid", beside).get("axes_off_grid", [])
        if not (len(shrunk) == 2 and shrunk[0].startswith("frame 1 of panel b: its right edge lies off")
                and shrunk[1].startswith("frame 2 of panel b (placed with inset()): its left edge lies off")):
            failures.append(f"axes_off_grid: a plot shrunk beside its inset: {shrunk}")
        # The same aspect with the limits widened fills the cell and passes.
        fig, axes = _clean_figure(tmp)
        axes["b"].set_aspect("equal", adjustable="datalim")
        if fig.check():
            failures.append(f"a plot at a fixed aspect that fills its cell fails: {fig.check()}")

        # frames(): frames of different content on the panel's own grid, with a
        # span, a drawing and a picture anchored to a line its neighbours share.
        def framed(**options):
            fig = Figure("f", "Do frames share their lines?", width_in=7.0)
            drawn, trace, wide = fig.frames("a", rows=(0, 2), cols=(0, 2), shows="an instance and its traces", nrows=2, ncols=2,
                                            width_ratios=(3, 2), spans=[((0, 1), (0, 1)), ((0, 1), (1, 2)), ((1, 2), (0, 2))],
                                            **options)
            fig.drawing(drawn)
            fig.box(drawn, 0.1, 0.2, 0.7, 0.3, "state")
            trace.plot(np.arange(14), np.sin(np.arange(14) / 2.0), color=PALETTE["accent"])
            wide.plot(np.arange(14), np.cos(np.arange(14) / 2.0), color=PALETTE["accent"])
            b = fig.panel("b", rows=(0, 1), cols=(2, 3), shows="a field")
            c = fig.panel("c", rows=(1, 2), cols=(2, 3), shows="a line")
            c.plot(np.arange(14), np.arange(14) ** 0.5, color=PALETTE["accent"])
            return fig, b
        fig, b = framed()
        b.plot(np.arange(14), np.arange(14) ** 0.5, color=PALETTE["accent"])
        if fig.check():
            failures.append(f"frames on the panel's grid fail: {fig.check()}")
        if fig._alignment["frames"] != 5:
            failures.append(f"the frames of a divided panel are not counted: {fig._alignment}")
        # A square picture in a wide cell: centred it floats, anchored it does not.
        fig, b = framed()
        b.imshow(np.arange(16.0).reshape(4, 4), cmap="viridis")
        b.set_axis_off()
        floating = fig.check().get("axes_off_grid", [""])
        if "a picture at a fixed aspect floats inside its cell" not in floating[0]:
            failures.append(f"axes_off_grid: a floating picture: {floating}")
        b.set_anchor("NW")
        if fig.check():
            failures.append(f"an anchored picture fails: {fig.check()}")
        # Two divisions with different gaps: the inner x axes nearly line up.
        fig, b = framed(gap_in=(0.45, 0.58))
        b.plot(np.arange(14), np.arange(14) ** 0.5, color=PALETTE["accent"])
        near = fig.check().get("axes_misaligned", [])
        if not (near and "stand side by side with their" in near[0] and "0.05 in apart" in near[0]):
            failures.append(f"axes_misaligned: divisions with different gaps: {near}")
        fig = Figure("f", "Frame rules?", width_in=7.0)
        raises("frame ratios", lambda: fig.frames("a", rows=(0, 1), cols=(0, 2), shows="x", ncols=2, width_ratios=(1, 2, 3)), "one positive ratio")
        raises("frame span", lambda: fig.frames("a", rows=(0, 1), cols=(0, 2), shows="x", spans=[((0, 2), (0, 1))]), "outside its 1 x 2 grid")
        raises("frame overlap", lambda: fig.frames("a", rows=(0, 1), cols=(0, 2), shows="x", spans=[((0, 1), (0, 2)), ((0, 1), (1, 2))]), "another frame holds")

        # A number printed inside its own mark and a leader line are not violations when tagged.
        fig, axes = _clean_figure(tmp)
        axes["c"].text(1.5, 1, "5", ha="center", va="center", gid=ON_MARK)
        axes["a"].plot([1, 2], [0.7, 0.75], color=PALETTE["muted"], linewidth=0.5, gid=LEADER)
        axes["a"].text(2.05, 0.75, "note", va="center")
        # The arrow of an annotation is a leader: it may cross the data, its words may not.
        axes["a"].annotate("gain", xy=(4, 0.72), xytext=(0.6, 0.62), arrowprops={"arrowstyle": "-", "linewidth": 0.5})
        tagged = fig.check()
        if tagged:
            failures.append(f"tagged marks are flagged: {tagged}")

        # A key that outgrows its band, and a key reserved and never drawn.
        fig = Figure("k", "Does the key fit?", width_in=7.0, key_rows=1)
        ax = fig.panel("a", rows=(0, 2), cols=(0, 2), shows="lines")
        fig.panel("b", rows=(0, 1), cols=(2, 3), shows="more")
        handles = [ax.plot([0, 1], [index, index])[0] for index in range(9)]
        fig.key(handles, [f"a rather long configuration name {index}" for index in range(9)])
        if "key_placement" not in fig.check():
            failures.append("key_placement: the check did not fire")
        fig = Figure("k", "Does the key fit?", width_in=7.0, key_rows=1)
        ax = fig.panel("a", rows=(0, 2), cols=(0, 2), shows="lines")
        fig.panel("b", rows=(0, 1), cols=(2, 3), shows="more")
        fig.key([ax.plot([0, 1], [index, index])[0] for index in range(4)], list("wxyz"), ncol=1)
        if "key_rows" not in fig.check():
            failures.append("key_rows: the check did not fire")
        fig = Figure("k", "Is a reserved key drawn?", width_in=7.0, key_rows=1)
        fig.panel("a", rows=(0, 2), cols=(0, 2), shows="lines")
        fig.panel("b", rows=(0, 1), cols=(2, 3), shows="more")
        if "key_rows" not in fig.check():
            failures.append("key_rows: a reserved key that is not drawn passes")

        # One panel is not a composite; a supplementary figure may be one panel.
        fig = Figure("s", "One panel?", width_in=7.0)
        fig.panel("a", rows=(0, 2), cols=(0, 2), shows="alone")
        if "panel_count" not in fig.check():
            failures.append("panel_count: the check did not fire")
        fig = Figure("s", "One panel?", width_in=3.4, span="column", supplementary=True)
        fig.panel("a", rows=(0, 2), cols=(0, 2), shows="alone").plot([0, 1], [0, 1])
        if fig.check():
            failures.append(f"a supplementary single panel fails: {fig.check()}")

        # A violating figure writes the rejected render and no output.
        fig, axes = _clean_figure(tmp)
        axes["b"].set_title("A title")
        (tmp / "bad.png").write_bytes(b"stale")
        try:
            fig.finish(tmp / "bad.png", generator=generator, sources=[source])
            failures.append("finish() wrote a figure that fails its checks")
        except FigureCheckError as error:
            if not Path(error.rejected_path).is_file() or (tmp / "bad.png").exists() or "panel_title" not in error.violations:
                failures.append("a rejected build left an output or no rejected render")

        # The grid's own rules fail when the panel is asked for.
        fig = Figure("g", "Grid rules?", width_in=7.0)
        raises("span", lambda: fig.panel("a", rows=(0, 3), cols=(0, 2), shows="x"), "at most 2 x 2")
        raises("band", lambda: fig.panel("a", rows=(0, 1), cols=(0, 2), shows="x", band=True), "a band is one row")
        fig.panel("a", rows=(0, 2), cols=(0, 2), shows="x")
        raises("letter order", lambda: fig.panel("c", rows=(2, 3), cols=(0, 1), shows="x"), "next panel is 'b'")
        raises("cell reuse", lambda: fig.panel("b", rows=(1, 2), cols=(1, 3), shows="x"), "already hold a panel")
        raises("shows", lambda: fig.panel("b", rows=(2, 3), cols=(0, 1), shows=" "), "say what it shows")
        raises("tall canvas", lambda: Figure("h", "Too tall?", width_in=7.0, height_in=7.6), "at most")
        Figure("h", "A tall composite?", width_in=7.0, height_in=6.0)
        raises("emphasis", lambda: Figure("h", "Rows?", width_in=7.0, row_ratios=(2, 1, 1)), "emphasis=")
        raises("thin row", lambda: Figure("h", "Rows?", width_in=7.0, row_ratios=(1.1, 0.9, 0.1), emphasis="two rows"), "under half the largest")
        raises("thin column", lambda: Figure("h", "Columns?", width_in=7.0, col_ratios=(0.8, 0.8, 2.2), col_reason="wide frame"), "under half the largest")
        Figure("h", "Emphasis?", width_in=7.0, row_ratios=(1.4, 1, 1), emphasis="headline row", col_ratios=(1, 1, 2), col_reason="wide frame")
        raises("question", lambda: Figure("h", " ", width_in=7.0), "one question")
        raises("width", lambda: Figure("h", "Width?"), "printed width")
        fig = Figure("h", "From the venue?", canvas={"text_width_in": 7.16, "column_width_in": 3.5, "text_height_in": 9.6}, span="column")
        if abs(fig.width_in - 3.5) > 1e-9:
            failures.append("the column span does not take the venue's column width")

        # A registered inset and colour bar pass; the fallback style is recorded as undeclared.
        if manifest["style"]["declared"] is not False or not manifest["pdf"]["sha256"]:
            failures.append("the manifest does not record the fallback style or the PDF")
        fig, axes = _clean_figure(tmp)
        inset = fig.inset(axes["a"], (0.62, 0.08, 0.34, 0.3))
        inset.plot([0, 1], [0, 1], color=PALETTE["accent"])
        inset.tick_params(labelbottom=False, labelleft=False)
        if fig.check():
            failures.append(f"a registered inset fails: {fig.check()}")
        fig = Figure("c", "Does a colour bar fit?", width_in=7.0)
        ax = fig.panel("a", rows=(0, 2), cols=(0, 2), shows="a field")
        image = ax.imshow(np.arange(12.0).reshape(3, 4), cmap="viridis", aspect="auto")
        fig.colorbar(image, ax, label="value (unit)")
        fig.panel("b", rows=(0, 2), cols=(2, 3), shows="a line").plot(np.arange(12), np.arange(12) ** 0.5)
        if fig.check():
            failures.append(f"a registered colour bar fails: {fig.check()}")
        if fig.measure()[0]["values"] != 12:
            failures.append(f"a colour bar is counted as evidence: {fig.measure()[0]}")

        # A panel that shows what a sentence carries: two points, an interval, a frame of two.
        fig = Figure("e", "Does each panel earn its area?", width_in=7.0)
        a = fig.panel("a", rows=(0, 1), cols=(0, 1), shows="two pooled rates")
        a.plot([0, 100], [0, 100], linestyle="--", color=PALETTE["muted"], linewidth=0.7)
        a.axhline(50, color=PALETTE["reference"], linewidth=0.5)
        a.plot([100], [100], marker="o", color=PALETTE["accent"])
        a.plot([100], [68], marker="s", color=PALETTE["baselines"][0])
        a.text(40, 20, "757/1,104")
        b = fig.panel("b", rows=(0, 1), cols=(1, 2), shows="one interval")
        b.errorbar([31.4], [0.5], xerr=[[25.4], [25.4]], fmt="o", color=PALETTE["ink"], capsize=2)
        c = fig.panel("c", rows=(0, 1), cols=(2, 3), shows="the 46 units behind the interval")
        c.scatter(np.linspace(-20, 80, 46), np.linspace(0.1, 0.9, 46), s=6, color=PALETTE["accent"])
        c.errorbar([31.4], [0.5], xerr=[[25.4], [25.4]], fmt="o", color=PALETTE["ink"], capsize=2)
        d = fig.multiples("d", rows=(1, 2), cols=(0, 2), shows="three points per condition", ncols=4)
        for ax in d[0]:
            ax.plot([0, 1, 2], [1, 2, 1.5], marker="o", color=PALETTE["accent"])
        e = fig.schematic("e", rows=(1, 2), cols=(2, 3), shows="the construction")
        fig.box(e, 0.05, 0.25, 0.7, 0.3, "input")
        sparse = fig.check().get("sparse_panel", [])
        counts = {entry["letter"]: entry for entry in fig.measure()}
        if not (len(sparse) == 3 and sparse[0].startswith("panel a shows 2 value(s)") and sparse[1].startswith("panel b shows 3 value(s)")
                and sparse[2].startswith("panel d repeats its frame 4 times with as few as 3 value(s)")):
            failures.append(f"sparse_panel: expected panels a, b and d, found {sparse}")
        a.text(40, 8, "pooled over the 46 fits")
        counts["a"] = fig.measure()[0]
        if not (counts["a"]["printed_numbers"] == 3 and counts["a"]["printed_words"] == 4 and counts["c"]["values"] == 49
                and counts["d"]["frames"] == [3, 3, 3, 3]):
            failures.append(f"the count of a panel is wrong: {counts}")
        expect("library_default_colour", lambda fig, ax: ax["a"].plot([0, 5], [0.5, 0.6], color="tab:blue"))
        expect("library_default_colour", lambda fig, ax: ax["c"].barh(["four"], [1], color="tab:orange"))

        # The paper's style sheet: its type, sizes, strokes, palette and label format reach the figure.
        if not available_fonts():
            failures.append("no type family but the plotting library's defaults is installed; a paper figure cannot be drawn")
        else:
            style = use_style(_test_style())
            fig, axes = _clean_figure(tmp)
            if fig.check():
                failures.append(f"the styled clean figure fails: {fig.check()}")
            fig.finish(tmp / "styled.png", generator=generator, sources=[source])
            styled = json.loads((tmp / "styled.manifest.json").read_text(encoding="utf-8"))["style"]
            line = axes["a"].lines[0]
            label = axes["a"].xaxis.label
            if not (styled["declared"] and styled["type_family"] == style["type_family"] and styled["sha256"] == style["sha256"]):
                failures.append("the manifest does not carry the declared style")
            if label.get_fontname() != style["type_family"] or abs(label.get_fontsize() - 7.0) > 1e-9:
                failures.append(f"axis labels are not in the style's type: {label.get_fontname()} {label.get_fontsize()}")
            if mcolors.to_hex(line.get_color()) != "#d1495b" or abs(line.get_linewidth() - 1.0) > 1e-9:
                failures.append("the accent or the data stroke of the style did not reach the figure")
            if [text.get_text() for text in fig._letters] != list("ABCDE") or abs(fig._letters[0].get_fontsize() - 9.0) > 1e-9:
                failures.append("panel labels do not follow the style's format and size")
            if PALETTE["markers"][:3] != ["o", "s", "^"] or PALETTE["meaning"]["#00798c"] != "the first comparison":
                failures.append(f"the palette's markers and meanings are not the style's: {PALETTE['markers']}")
            fig, _ = _clean_figure(tmp)
            fig.proof(tmp / "proof.png")
            if not ((tmp / "proof.png").is_file() and (tmp / "proof.grey.png").is_file()):
                failures.append("proof() did not write the render and its greyscale")
            raises("default typeface", lambda: use_style(_test_style(type_family="DejaVu Sans")), "default typeface is not a choice")
            raises("missing typeface", lambda: use_style(_test_style(type_family="No Such Family 9")), "not installed")
            raises("default colour", lambda: use_style(_test_style(palette=[
                {"role": "accent", "colour": "#1f77b4", "means": "the method"}])), "default cycle")
            raises("two accents", lambda: use_style(_test_style(palette=[
                {"role": "accent", "colour": "#d1495b", "means": "x"}, {"role": "accent", "colour": "#00798c", "means": "y"}])), "exactly one accent")
            raises("colour vision", lambda: use_style(_test_style(palette=[
                {"role": "accent", "colour": "#e07b39", "means": "the method"},
                {"role": "comparison", "colour": "#8cae3c", "means": "a comparison"}])), "apart (CIE76)")
            raises("meaning", lambda: use_style(_test_style(palette=[{"role": "accent", "colour": "#d1495b"}])), "means")
            raises("sizes", lambda: use_style(_test_style(sizes_pt={"panel_label": 8})), "sizes_pt.axis_label")
            raises("strokes", lambda: use_style(_test_style(strokes_pt={"axis": 1.0, "data": 0.5, "reference": 0.5})), "heavier than the axes")
            raises("label format", lambda: use_style(_test_style(panel_label_format="Fig. a")), "panel_label_format")
            raises("derivation", lambda: use_style(_test_style(derived_from="")), "derived_from")
            if not _STYLE["declared"]:
                failures.append("a refused style sheet replaced the one in use")
    finally:
        use_style(None)
        shutil.rmtree(tmp, ignore_errors=True)
    return failures


def main(argv):
    if argv[:1] == ["self-test"]:
        failures = self_test()
        for failure in failures:
            print(f"FAIL {failure}")
        print(json.dumps({"kit_version": KIT_VERSION, "matplotlib": matplotlib.__version__, "failures": len(failures)}))
        return 1 if failures else 0
    if argv[:1] == ["canvas"] and len(argv) == 3 and argv[1] == "--paper":
        print(json.dumps(venue_canvas_from_paper(argv[2]), indent=2))
        return 0
    if argv == ["fonts"]:
        print(json.dumps({"families": available_fonts(), "not_a_choice": list(LIBRARY_DEFAULT_FAMILIES)}, indent=2))
        return 0
    if argv[:1] == ["style"] and len(argv) == 2:
        try:
            print(json.dumps(use_style(argv[1]), indent=2))
        except ValueError as error:
            print(error)
            return 1
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
