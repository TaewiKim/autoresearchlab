# Presentation standard for a high-impact paper

This standard defines the quality of a paper that is not its science: how well the
writing tells the result and how well the figures show it. The research gate and
the referees judge whether the result is true and new. This standard judges
whether an editor, an area chair or a referee who gives the paper its first five
minutes will see that result, understand it, and want to read on. A paper that
fails that first reading is declined or scored down before its science is
weighed.

The reference class is the papers the most selective journals and conferences of
the paper's field publish, and the general science journals above them (Nature,
Science, Cell). The question asked of every figure and every page is the same:
placed in an issue of the target venue beside its best papers, would this look
out of place?

## 0. What this standard is and is not

1. **It is a bar and a method, not a look.** Nothing here fixes a typeface, a
   palette, a layout or a figure type. Venues and fields differ: a figure that is
   exemplary in a robotics proceedings is wrong in a cell-biology journal. Every
   paper derives its look from its own venue and field (section 1). No example
   paper, template or house style is supplied, and none may be substituted for
   that work.
2. **Order of authority.** The venue's instructions are hard constraints. The
   owner's writing guide, where one is present, gives the rules of content and
   construction. This standard gives the level of craft those rules are carried
   out at, and the tests that show whether it was reached.
3. **It is judged on the page.** Every test below is run on the compiled PDF at
   100% zoom and on the figure files at printed size, never on intentions, plans
   or the manuscript's source fields.

## 1. Calibrate to the venue and the field first

Before a word of the final text or a mark of the final figures:

**Venue profile.** Read the venue's author and artwork instructions and record
what they fix: page and length limits, abstract form, section requirements,
figure widths, type family and size range, panel-label format, colour mode,
minimum line weight, file formats, caption conventions. Where the venue is
silent, record that it is silent.

**Field idiom.** A trained reader of the venue expects certain kinds of evidence
in certain forms. Find out what they are for this kind of result: open several
recent papers of the venue (or of the field's best venues) that report the same
kind of claim, and record, for each, the conventions a reader would miss if they
were absent - what opens the paper, which primary evidence is shown as itself
(photographs or renders of the system and task, image sequences, micrographs,
structures, maps, raw traces), how comparisons and uncertainty are drawn, how
dense a figure is, how a caption is built. Record conventions, never layouts:
the purpose is to know the reader's expectations, not to copy a figure. Name the
papers consulted by identifier. If none can be reached from where you work, say
so and name what you relied on instead.

**Paper style sheet.** From the profile and the idiom, fix once, for this paper,
the type family and the size of each text role, the stroke weights, the palette
with the meaning of each colour, the panel-label format and the spacing unit.
Every figure of the paper uses it. Two papers for different venues or fields end
with different style sheets; two figures of one paper never do.

## 2. The first reading

A paper passes the first reading when a fresh reader, given only what each test
names, can do what the test asks. Run each with a reader who has not seen the
work (a fresh-context reviewer); an author cannot run them on their own paper.

| Test | The reader sees | The reader can |
|---|---|---|
| **G1 Ten seconds** | Title and Figure 1 | Say what is new and why it matters to the field |
| **G2 Skim** | Title, abstract, the figures in order with the bold caption titles, the section headings and each section's first sentence | Reconstruct the problem, the gap, the approach, the headline result with its number, and the scope |
| **G3 Figures only** | The figures and captions | State each claim with numbers read off the figure, and name no undefined mark |
| **G4 Neighbouring field** | The abstract and introduction | Explain the problem and the result to a colleague, without a term left undefined |
| **G5 Print** | Each page at 100% and each figure at its printed size, once in greyscale | Read every label, tell every series apart, and find nothing clipped, overlapping or blurred |
| **G6 The editor's question** | The whole paper, for five minutes | Answer "what do I learn here that I did not know, and where is it shown?" by pointing at a figure |

## 3. Writing

Each dimension is scored 1 to 5. **4 is the bar**: the level of the venue's best
papers. 3 is publishable but ordinary; 2 is correct and hard to read; 1 fails
the reader. A score under 4 names the passage and the change that would raise
it.

| | Dimension | At the bar | Signs it is under the bar |
|---|---|---|---|
| **W1** | Title | Names the object or the finding specifically enough that the field could find and cite it; no filler | A topic label; a pun; a list of methods; "towards", "a study of" |
| **W2** | Abstract | In the venue's form, in order: the problem in the field's terms, the gap, what was done, the strongest result with its number, what it changes; each in about a sentence | Background for half its length; a result without a number; a method list; claims the body does not show |
| **W3** | Opening | The first paragraph states the problem as the reader meets it; the gap is explicit by the third; the contribution is stated once, precisely, with what was measured | A history of the field; the contribution in the fourth page; "in recent years" |
| **W4** | Line of argument | Each section and paragraph does one job, and the first sentences read in order give the paper's outline; every paragraph follows from the one before | Paragraphs that could be reordered; a result introduced before its question; sections that restate each other |
| **W5** | Results as findings | Each result paragraph gives the question, what was done, the panel that shows it, the number with its unit, interval and denominator, and what it means for the claim | "Figure 3 shows the results"; numbers without denominators; a panel the text never uses |
| **W6** | Sentences | A concrete subject and an active verb; one idea per sentence; terms defined at first use and never renamed; exact quantities in place of adjectives | Noun stacks; "significantly" without a test; three names for one configuration; hedges stacked on a measured number |
| **W7** | Economy | Nothing said twice; length fits the venue and the weight of each part; the methods can be reproduced and are no longer than that needs | Padding to length; a discussion that repeats the results; a body far short of the venue's limit while verified results go unused |
| **W8** | Finish | Consistent notation, units, tense and reference format; no placeholder, internal identifier, path or typesetting fault on any page; floats near their first citation | A figure three pages from its citation; an overfull line; "TODO"; a file path in a caption |

## 4. Figures

A figure is designed, not plotted. Each main figure and the set are scored 1 to
5 on every dimension below; **4 is the bar**. The levels:

- **5** A figure the venue would choose to represent the issue: the result is
  seen before it is read, and every mark has been considered.
- **4** Would not look out of place among the venue's best papers.
- **3** A clean, correct plot of the kind any solid paper carries; nothing wrong
  and nothing designed.
- **2** A competent lab plot: plotting-library defaults, sparse panels, the
  result carried by printed text more than by marks.
- **1** Unclear, misleading or unfinished.

| | Dimension | At the bar | Signs it is under the bar |
|---|---|---|---|
| **F1** | Message | The figure has one message that can be said in a sentence, and the eye lands first on the evidence for it; a reader gets it in five seconds | A collection of plots; the headline is a printed sentence or a number box; no visual entry point |
| **F2** | Form | The visual form is the one that fits the question and the kind of data, chosen against alternatives; the data are shown (units, distributions, paired differences), not only their summary; the field's primary evidence is shown as itself where it exists | Bars for everything; a mean without its units; a system described but never pictured; a form the field would not use for this claim |
| **F3** | Composition | Reading order is the order of the argument; the area of a panel follows its importance; panels align to shared edges; space separates groups and nothing else | Equal panels for unequal results; ragged edges; a strip of plots with no hierarchy; a panel placed where it happened to fit |
| **F4** | Density | Every panel earns its area: it holds enough evidence to be worth its size, and nothing that is not evidence | A large panel with two points; a wide panel that is mostly empty; a quantity that a sentence would carry; decoration |
| **F5** | Encoding and colour | One meaning per colour, shape and line style across the paper; a restrained palette with the strongest colour kept for what matters most; ordered data on perceptually ordered scales; readable in greyscale and under colour-vision deficiency | Library default colour cycle; colour as the only code; a rainbow scale; the same entity in two colours |
| **F6** | Type and labelling | The venue's type family and sizes at printed size; marks labelled directly where that is clearer than a key; units on every axis; consistent number formats; no text that must be read sideways without need | Default font; a boxed legend far from its marks; unlabeled units; labels that restate the caption; annotation paragraphs inside a panel |
| **F7** | Line work and finish | Consistent stroke weights with data heavier than axes; shared quantities on shared axes and limits; even gutters; vector output with live text; nothing of the plotting library's default appearance | Heavy frames; default tick styles; uneven spacing; raster text; a panel whose axis ranges differ from its neighbour's for no reason |
| **F8** | Schematics and illustrations | Drawn as designed objects with one geometry, stroke and icon vocabulary; true to the implementation and to real proportions; the mechanism is shown on a real instance; little text | Boxes and arrows standing for a physical system; clip-art; a diagram that restates the method list; a picture that could not be checked against the code |
| **F9** | Honesty and self-sufficiency | Axes start where meaning starts; uncertainty is drawn and defined; n is visible; with its caption the figure can be read without the text | A cropped baseline; intervals of unstated type; an axis inverted or scaled without reason; a mark defined only in the body |
| **F10** | The set | The figures in order tell the paper; no two answer one question; one style throughout; Figure 1 lets a newcomer in | A set that needs the text to be ordered; a repeated result; styles that changed between figures |

### 4.1 How each figure is made

For each figure, before any plotting code is written, write its **design brief**:

1. **Message.** The one sentence the reader should leave with.
2. **Evidence.** Everything the work holds that could carry it: result tables,
   per-unit data, raw trajectories or traces, images, renders, recordings,
   logs. A figure built from the summary table alone when the units behind it
   exist is under the bar on F2.
3. **The reader's questions,** in the order they arise when the message is
   doubted ("compared with what?", "on how many?", "is that one case
   typical?"). Each becomes a panel or is answered inside one.
4. **Candidate designs.** At least three different ways to show it (different
   forms or compositions, not three colourings of one), each in a line, with
   what it makes easy to see and what it hides. Choose one and say why.
5. **Composition.** The hero panel and why it is the largest; the reading path;
   what aligns with what; where the key goes; the width the venue prints it at.
6. **Encodings,** taken from the paper style sheet.

Then draw it at its printed size, and **critique it as an art editor would**:
look at the render at 100%, then at enlarged crops of the densest regions, then
in greyscale; run the tests of section 2 that apply; score F1 to F9; list every
defect with the change that removes it. Revise and critique again. A figure is
finished after at least two critique rounds and when no dimension is under 4, or
when what holds it under 4 is recorded with the reason (for example, evidence
the work does not hold).

A figure is never finished because its build succeeded. Checks for overlap,
clipping and type size find faults; they do not find a figure that is correct
and says nothing.

One part of density is counted, because whoever drew a figure scores it kindly.
The figure kit counts on the render the values each panel's marks show (a
point, a vertex of a curve, a bar, an end of an interval, a cell of an image)
and the numbers printed on it, and refuses a plot panel that shows fewer than
twelve values, or fewer than four in a repeated frame: a sentence or a small
table carries that. The remedy is never padding. Show the units behind the
summary or the evidence itself, join the panel to one that shares its axes, or
leave the values to the text. The count is a floor and not a score: a panel can
pass it and still be a 2.

### 4.2 What a first reader takes for carelessness

Any one of these places a figure at 2, whatever else it does well: the plotting
library's default typeface, colours or frame; a panel that is mostly empty; the
result stated in a sentence printed on the figure; a physical system shown only
as rectangles and arrows; raster text or visible pixels at 100%; text that
overlaps, is clipped or is under the venue's minimum; inconsistent type sizes
for the same role; a key that the reader must travel to; different styles in
different figures.

## 5. Review at the gate

An independent reviewer with a fresh context, given this standard, the compiled
PDF and every figure file, and never the writers' reasoning:

1. Runs the first-reading tests G1 to G6 and records, for each, what they were
   able to say - in their own words, before reading the body.
2. Scores W1 to W8 on the text and F1 to F9 on each main figure, and F10 on the
   set, with the passage, panel or mark that fixed each score under 4 and the
   change that would raise it.
3. Checks the figures against the paper's own venue profile and style sheet:
   widths, type, label format, colour mode.
4. Returns a verdict. The paper passes the presentation gate when every test of
   section 2 is passed and no dimension is under 4. Anything under 4 is a
   required change, owned by the author (text, captions) or the illustrator
   (figures), and goes back to them as written.

A reviewer who gives every figure the bar without naming what was looked at has
not reviewed. Two reviewers of one render should name the same required changes;
a finding that depends on taste rather than on a dimension above is a
suggestion, and is marked as one.
