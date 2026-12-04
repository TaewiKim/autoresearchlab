use anyhow::Result;
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use crate::core::model::LaneContract;
use crate::runtime::owner_directives::owner_directive_clause;
use crate::runtime::codex_policy::{FULL_DRAFT_ACTION, FULL_FIGURE_SET_ACTION};
use crate::runtime::prompt_budget::{apply_prompt_context_budget, budget_note};

pub(crate) fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut out = String::with_capacity(max_chars + 1);
    for (idx, ch) in value.chars().enumerate() {
        if idx >= max_chars.saturating_sub(1) {
            break;
        }
        out.push(ch);
    }
    out.push('…');
    out
}

fn truncate_utf8_bytes(value: &str, max_bytes: usize) -> String {
    if value.as_bytes().len() <= max_bytes {
        return value.to_string();
    }
    if max_bytes == 0 {
        return String::new();
    }
    let marker = "\n[... tail truncated to keep Codex input below the hard byte limit ...]";
    let marker_bytes = marker.as_bytes().len();
    if max_bytes <= marker_bytes {
        return "…".to_string();
    }
    let keep = max_bytes.saturating_sub(marker_bytes);
    let mut end = 0usize;
    for (idx, ch) in value.char_indices() {
        let next = idx + ch.len_utf8();
        if next > keep {
            break;
        }
        end = next;
    }
    format!("{}{}", &value[..end], marker)
}

fn codex_max_prompt_bytes() -> usize {
    env::var("RESEARCHLAB_CODEX_MAX_PROMPT_BYTES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| (64_000..=950_000).contains(value))
        // Keep well below Codex's 1 MiB request limit because the CLI adds
        // framing, schemas, model metadata, and other request fields around
        // our stdin prompt. The old 850 KB prompt cap still allowed the final
        // request to exceed 1,048,576 bytes on data-heavy cycles.
        .unwrap_or(650_000)
}

pub(crate) fn codex_cli_supported_model(model: &str) -> &str {
    model
}

fn python_runtime_clause_for(configured: Option<&str>, windows: bool) -> String {
    let interpreter = configured
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(if windows { "python" } else { "python3" });
    // Show an executable command for the lane's actual shell, including paths
    // with spaces or quotes. Generic driver examples may still say python3.
    let invocation = if windows {
        format!("& '{}'", interpreter.replace('\'', "''"))
    } else {
        format!("'{}'", interpreter.replace('\'', "'\"'\"'"))
    };
    format!(
        "\n\nPYTHON RUNTIME: Execute Python drivers as `{invocation} <script.py> <arguments>` using separate arguments. This interpreter comes from RESEARCHLAB_PYTHON when configured. Substitute this invocation for every generic `python3` or `python` example in the task and role plan, including outdated interpreter paths in previous failure logs. Do not assume a python3 alias exists or install another interpreter when this one is configured. If this interpreter cannot start before the driver executes, record one runtime_execution_blocked failure and return status=blocked with its exact error. Do not repeat different search queries against the same failed interpreter or interpret an execution failure as evidence that no papers or datasets exist.\n"
    )
}

fn python_runtime_clause() -> String {
    python_runtime_clause_for(
        env::var("RESEARCHLAB_PYTHON").ok().as_deref(),
        cfg!(windows),
    )
}

fn research_network_clause_for(policy: Option<&str>) -> &'static str {
    if policy == Some("approved-scholarly-metadata-v1") {
        "\n\nAPPROVED RESEARCH LOOKUPS: The user permits public scholarly search terms and paper identifiers to OpenAlex, Semantic Scholar, Crossref and arXiv only. Use the literature driver's approved GET-only metadata path for retrieval and citations; preserve its receipts in the search journal. Do not send local source code, documents, file contents, filesystem paths, other credentials or research artifacts to these services. The driver itself adds each service's own API key (RESEARCHLAB_S2_API_KEY, RESEARCHLAB_OPENALEX_API_KEY) to that service's requests only, and the operator set those keys for exactly that: run the driver with the environment you inherited, and never unset, blank or strip those variables. Without its key a source is off and the round records it disabled. Do not upload files, use another host, or work around a denied request. Retrieve abstracts, citations and references through the approved indexes; a publisher/dataset link is a discovery pointer, not permission to visit that destination. Assess local dataset feasibility from the copied snapshot and approved paper metadata. If an additional service is necessary, retain the concrete gap for a later authorization instead of broadening access.\n"
    } else {
        ""
    }
}

// What a read costs, stated where every role can see it.
//
// This runtime bounds the prompt it SENDS with a hard byte limit and truncates
// the tail when it bites. Nothing bounds what the agent then pulls in, and that
// is where cycle-g-v89's budget went: 293 MB of tool results against 12 MB of
// prompts, one `jq` of one state file returning 1,245 KB, and a provider bill of
// 75.5M input tokens against a meter reporting 31.8M.
fn context_cost_clause() -> &'static str {
    "\n\nREAD NARROWLY. Every byte a command prints is added to this session and \
re-sent on each following turn, so an unbounded read is charged again and again. \
Never print a whole artifact: no `jq '.' <file>` and no `cat` of a result, state \
or role-plan JSON -- these run to megabytes. Ask for the fields you need \
(`jq -c '{field_a, field_b}' <file>`), bound every match (`rg -m 20`), and bound \
every dump (`head -c 20000`). `head -N` is NOT a limit on these files: they hold \
JSON with megabyte-long lines, and `rg ... | head -200` returned 1.1 MB. Do not \
list or search broad trees; open the paths your role_plan and context_refs name. \
If an artifact is genuinely too large to read narrowly, say so in your output and \
name what you needed from it -- that is a finding, not a failure."
}

// cycle-a-20260919, 2026-10-02: a director wrote its own "immutable
// lead manifest" into state/, and the directors after it treated it as a second
// record of the lead. src/orchestrator/state_boundary.js moves such files into
// the lane that wrote them; this says so before the lane writes one.
fn state_boundary_clause() -> &'static str {
    "\n\nSTATE BELONGS TO THE HARNESS. Do not create new files in `.research-lab/state/`: \
the harness writes the cycle's state from your result. Keep your own records -- notes, \
manifests, dispositions, ledgers -- in your lane directory and name them in your output. \
A new file you leave in state/ is moved into your lane directory when you finish, and no \
other role will read it there as the cycle's state."
}

fn runtime_environment_clause() -> String {
    format!(
        "{}{}{}{}",
        context_cost_clause(),
        state_boundary_clause(),
        python_runtime_clause(),
        research_network_clause_for(
            env::var("RESEARCHLAB_LITERATURE_NETWORK_POLICY")
                .ok()
                .as_deref(),
        )
    )
}

/// A JSON value on one line, with a space after each separator.
fn inline_json(value: &Value) -> String {
    match value {
        Value::Object(map) => format!(
            "{{{}}}",
            map.iter()
                .map(|(key, child)| format!("{}: {}", Value::String(key.clone()), inline_json(child)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Value::Array(items) => format!("[{}]", items.iter().map(inline_json).collect::<Vec<_>>().join(", ")),
        other => other.to_string(),
    }
}

/// The blocks of `planner_metadata` that hold across decisions, in reading order.
const DURABLE_CONTEXT_FIRST: [&str; 5] = ["owner_direction", "commitments", "decision_memory", "work_orders", "research_clues"];

/// The role plan as the prompt carries it: still JSON, one line per top-level
/// key and per `planner_metadata` key, the durable blocks first.
///
/// MEASURED ON cycle-a-20260919, 2026-11-21: a director prompt was
/// 290 KB, of which 41 KB was the indentation of pretty-printed JSON -- bytes
/// that say nothing. Length alone lowers reliability (Chroma, "Context Rot",
/// 2025; LongMemEval: GPT-4o 0.870 on the relevant sessions against 0.606 on the
/// 115k-token history), so what can be cut without losing a fact is cut first.
/// The order follows the same evidence about position: what must hold across
/// decisions is read before the volatile digest.
pub(crate) fn render_role_plan(value: &Value) -> String {
    let Value::Object(map) = value else {
        return inline_json(value);
    };
    let entry = |key: &str, child: &Value| format!("{}: {}", Value::String(key.to_string()), inline_json(child));
    let mut lines = Vec::new();
    for (key, child) in map {
        let Some(metadata) = child.as_object().filter(|_| key == "planner_metadata") else {
            lines.push(entry(key, child));
            continue;
        };
        let mut inner: Vec<String> = DURABLE_CONTEXT_FIRST
            .iter()
            .filter_map(|name| metadata.get(*name).map(|block| format!(" {}", entry(name, block))))
            .collect();
        inner.extend(
            metadata
                .iter()
                .filter(|(name, _)| !DURABLE_CONTEXT_FIRST.contains(&name.as_str()))
                .map(|(name, block)| format!(" {}", entry(name, block))),
        );
        lines.push(format!("\"planner_metadata\": {{\n{}\n}}", inner.join(",\n")));
    }
    format!("{{\n{}\n}}", lines.join(",\n"))
}

/// Where the harness's own record of decisions is present, the excerpts of the
/// memory files built from the rewritten notebook are left out: they are a
/// summary of a summary of the same history (see labdirector::decision_ledger),
/// and their paths stay for a lane that wants to open them.
fn prefer_decision_memory(role_plan: &mut Value) {
    let has_ledger_view = role_plan
        .get("planner_metadata")
        .and_then(|metadata| metadata.get("decision_memory"))
        .is_some_and(|view| !view.is_null());
    if !has_ledger_view {
        return;
    }
    if let Some(memory) = role_plan.get_mut("cycle_memory_context").and_then(Value::as_object_mut) {
        let removed = ["memory_excerpt", "memory_summary_excerpt"].iter().filter(|key| memory.remove(**key).is_some()).count();
        if removed > 0 {
            memory.insert(
                "excerpts".to_string(),
                json!("left out: planner_metadata.decision_memory is the record of this cycle's decisions; the files at the paths here are summaries built from the rewritten notebook"),
            );
        }
    }
}

fn fit_prompt_to_byte_limit(
    render_prompt: &dyn Fn(&str, &str, &str) -> String,
    role_plan_text: &str,
    task_text: &str,
    truncation_note: &str,
    max_prompt_bytes: usize,
) -> (String, String, String, String) {
    let mut note = truncation_note.to_string();
    let mut role_text = role_plan_text.to_string();
    let mut task = task_text.to_string();
    let mut prompt = render_prompt(&role_text, &task, &note);
    if prompt.as_bytes().len() <= max_prompt_bytes {
        return (prompt, role_text, task, note);
    }

    note = format!(
        "{}\nPrompt note: context exceeded the hard input byte limit; oversized trailing content was truncated before dispatch.",
        note
    );
    task = truncate_utf8_bytes(&task, 4_000);
    let overhead = render_prompt("", &task, &note).as_bytes().len();
    let available_for_role = max_prompt_bytes
        .saturating_sub(overhead)
        .saturating_sub(1024);
    role_text = truncate_utf8_bytes(&role_text, available_for_role);
    prompt = render_prompt(&role_text, &task, &note);

    if prompt.as_bytes().len() > max_prompt_bytes {
        let overhead = render_prompt("", "", &note).as_bytes().len();
        let remaining = max_prompt_bytes
            .saturating_sub(overhead)
            .saturating_sub(1024);
        let task_budget = remaining.min(2_000);
        task = truncate_utf8_bytes(&task, task_budget);
        let role_budget = remaining.saturating_sub(task.as_bytes().len());
        role_text = truncate_utf8_bytes(&role_text, role_budget);
        prompt = render_prompt(&role_text, &task, &note);
    }

    if prompt.as_bytes().len() > max_prompt_bytes {
        prompt = truncate_utf8_bytes(&prompt, max_prompt_bytes);
    }
    (prompt, role_text, task, note)
}

/// The rubric of the lane that answers a whole review round
/// (src/reporting/document_reviews/writing_rounds.js REVIEW_ROUND_RUBRIC).
pub(crate) const REVIEW_ROUND_RUBRIC: &str = "review_round";

// MEASURED ON cycle-a-20260919, 2026-12-03: Referee 2418 accepted
// Author 337's added comparisons. Guide review 2417 required removing them,
// and Referee 2421 reopened the omissions after Author 338 removed them.
const PAPER_REPRODUCIBILITY_CONVENTION: &str = r#"

MANUSCRIPT AND REPRODUCIBILITY EVIDENCE. Apply the owner's writing guide, including R6, to the manuscript, figures, and narrative supplement. The submitted reproducibility archive is the audit record. A comparison that is needed to audit the scope, multiplicity, or interpretation of a claim can be disclosed in an indexed, cited archive with its estimates, uncertainty, denominators and methods, without being advanced as a result in the manuscript. A reader must be able to find it from the manuscript without access to lane files or the evidence catalog. Check the actual archive and its index before requiring placement in the main text. Missing or inaccessible evidence, a misleading claim, and venue requirements for reporting in the manuscript still warrant findings. A contrary result that undermines the stated claim remains a scientific objection even if it is in the archive."#;

const AUTHOR_REPRODUCTION_HANDOFF: &str = r#"

When submitting a reproduction ZIP, set top-level reproduction_archive to its path relative to your lane directory. Include an index that resolves every cited supplementary label to its archived file or section. Cite the archive by its submission name (reproduction.zip), without lane paths. Record the selected submission track's body page allowance as an integer in target_venue.format.body_page_limit, or null only when the venue sets no page limit."#;

// MEASURED ON cycle-a-20260919, 2026-12-03: reviews 2427, 2431 and
// 2434 and Referee 2436 sent the illustrator findings about the figure drivers
// in the submitted ZIP. Illustrators 222 and 223 rebuilt the ZIP unasked, and
// nothing told them how to hand it back.
const ILLUSTRATOR_REPRODUCTION_HANDOFF: &str = r#"

THE PAPER'S REPRODUCTION ARCHIVE REBUILDS THE FIGURES YOU SUBMIT. When the published paper has an archive (reproduction_archive.path in the paper JSON at document_review_context.paper.paper_path) and you add, change or remove a figure, the figure drivers in it are stale until you replace them. Copy that archive, replace the figure generators, their source tables, the style sheet and the rebuild entry point with the ones that produced the figures you return, and keep every other member under its name. Extract the new ZIP into an empty directory, run its documented command there, and compare what it draws with your figures. Then set top-level reproduction_archive to the new ZIP's path relative to your lane directory. The paper takes your archive only when it holds every member of the archive it replaces; without one the paper keeps the earlier archive and its drivers."#;

const REVIEW_REPRODUCTION_HANDOFF: &str = r#"

If your review request includes reproduction_archive, open the ZIP at its snapshot path and inspect the index and files relevant to your findings or prior checks. Add the SHA-256 you measured from that ZIP as reproduction_archive_sha256 in review_evidence. Use the supplied snapshot, since a private lane archive or evidence catalog does not show what was submitted. A readable archive without the cited item is a finding. If you cannot bind your review to the assigned bytes, report the mismatch and leave the review pending."#;

/// The whole-paper stage tasks (src/reporting/document_reviews/writing_rounds.js).
/// `{lane_dir}` and `{cycle_id}` are filled in for the lane.
pub(crate) const AUTHOR_FULL_DRAFT_CLAUSE: &str = "\n\nWRITE THE WHOLE PAPER (THIS LANE'S TASK; OWNER DECISION 2026-12-03). You are not repairing a manuscript. You are writing this cycle's paper from its evidence, from the first sentence to the last reference, and what you submit REPLACES the manuscript: a field you leave out is left out of the paper. Return the complete manuscript (title, abstract, every section, references, the figure plan) and every declaration the Output Contract requires. You have 90 minutes of wall clock for this lane; use them on the paper. The published paper (document_review_context.paper.paper_path) is material you may read, not a base to edit, and planner_metadata.blocker_reasons lists what reviewers found in it so the new paper does not repeat it.\n\nWork in this order.\n1. Read your part of the writing guide in full.\n2. Read the evidence catalog's catalog_md in full (planner_metadata.evidence_catalog), then open the result tables of the strong runs you will use. Build the claim-evidence ledger from the whole catalog (rules 5a and 5b): the central claim, and for each supporting claim the strong verified runs that measure it, set its scope, or exclude its nearest rival explanation. A paper that reports one contrast while the catalog holds other strong, agreeing runs that bear on the same claim - another architecture, coverage level or support distance, a control that excludes a rival explanation - has left its evidence out.\n3. Decide the venue (Stage 0) and read its length limit. Write the full paper that venue prints: the problem with a worked instance, the related work positioned against the admitted references, methods a reader could re-run, each result with its number, denominator and interval, the alternative explanations and the runs that exclude them, and the discussion. Length comes from evidence and argument, never from filler; a manuscript far under the venue's limit while strong verified runs go unreported is unfinished.\n4. Plan the figures as a storyboard in manuscript.figures (writing guide section 8). A conference paper carries three or four main figures and each one is a composite: it answers ONE question of the argument - what the problem is on a real instance and how large the headline effect is; whether the effect holds across conditions; why it arises; what excludes the rival explanation - in three or four lettered panels, each panel a quantity no other panel shows, each data panel a row of conditions rather than one point. Figure 1 draws the mechanism on one recorded instance and carries the headline number beside it. A result that would stand as a figure of one panel is a panel of the figure whose question it answers, and two figures that answer the same question are one figure; fewer than three figures is right when the evidence fills fewer. Give one entry per figure: the id the text cites (\"1\", \"2\", ... in the order the text cites them), question, the caption (a bold title phrase, then each panel by its letter), and panels, each with its letter, what it shows with the quantities it plots, and in source_tables the result table or tables it is drawn from. In the text, cite the panel a sentence rests on by its letter (\"Figure 2b\"). The illustrator composes and draws exactly this storyboard in the next lane and reads nothing else from you, so a panel you do not plan is not drawn.\n5. Write your reply JSON to draft.json in your lane directory ({lane_dir}) and render it: `node scripts/preview_paper.js --cycle {cycle_id} --draft {lane_dir}/draft.json --action paper_full_draft`. It prints the PDF path, the page count and the words per section. OPEN the PDF and read every page as the reviewer will (guide R14): a section that reads thin, a number without its denominator, a placeholder, a path, a term used before it is defined, a heading the template added. Fix draft.json and render again until the pages are the paper you mean. The figures in this preview are the previous set until the illustrator's lane has run; judge the text and where each figure is cited.\n6. Return the final JSON - the content of draft.json - with status \"submitted\". An experiment you would want is a request in additional_experiments_requested beside the complete paper written at the strength in hand (rule 1c), never a reason to return less than the paper. Return \"blocked\" only when the catalog holds no strong verified run for any claim, and say so.";
pub(crate) const ILLUSTRATOR_FULL_FIGURE_SET_CLAUSE: &str = "\n\nDRAW THE WHOLE FIGURE SET (THIS LANE'S TASK; OWNER DECISION 2026-12-03). The manuscript has just been written again in full by {draft_lane}. That lane's reply is {draft_result}: under extracted_json it holds manuscript.figures, the storyboard (for each figure its id, the question it answers, its caption and its panels with their source tables), and manuscript.sections, the text that cites each figure and panel. Open it first. Draw EVERY figure of that storyboard under the id it gives, as one composite with the panels it lists. Where the storyboard gives a figure a single panel, or spreads one question over two figures, compose them: one figure under the first id with the other plots as its panels, and in that figure's replaces the ids it took in, so the text that cites them still finds the figure. What you return replaces the published figure set: figures is the whole set, with inventory_complete true. You have 120 minutes of wall clock for this lane: the time is for designing each figure and looking at it, not for plotting.\n\n1. Read your part of the writing guide and the presentation standard in full, then the manuscript text, so each figure carries the claim the text makes where it cites it.\n2. Calibrate to the venue and the field, fix the paper's one style sheet and write each figure's design brief (PRESENTATION STANDARD below) before you write a generator. Then draw each figure with its own generator script inside your lane directory ({lane_dir}), built on the figure kit (Output Contract below; canvas = venue_canvas_from_paper({paper_json})), from the result tables the plan names (and the evidence catalog's tables where the plan is silent). Draw each composite at the venue's full text width (both columns of a two-column class) on one grid, on a canvas as tall as its panels need and no taller (a figure and its caption fit on one page, and the body keeps to the venue's page limit), and with the text inside the image at the size it will print, 6 pt or more. Do not use, call or edit the harness's figure deck.\n3. OPEN every image you produce and check it against the guide's figure rules before it goes in the reply: scaled, labelled axes; a key for every mark; the claim's quantities plotted; nothing on the image that the guide forbids. These are the critique rounds of the presentation standard: the kit's proof() writes the render at 100% and in greyscale for you to open, whether or not a check fires.\n4. Render the paper with your figures: write your reply JSON to draft.json in your lane directory and run `node scripts/preview_paper.js --cycle {cycle_id} --draft {lane_dir}/draft.json --role illustrator --action paper_figure_full_set`. Open the PDF and look at each figure in place, at printed size. Redraw whatever cannot be read there, and render again.\n5. Return the final JSON with status \"submitted\". A planned figure whose data no verified run holds is a gap in coverage_check, not a reason to return no figures.";

/// The stage a paper-review action carries. The dispatcher stores the review's
/// own action one level down, under the queued action it was ranked as
/// (planner_metadata.review_action.review_action); a plan written directly has
/// it one level up.
fn writing_stage_field<'a>(role_plan: Option<&'a Value>, field: &str) -> Option<&'a str> {
    let queued = role_plan?.get("planner_metadata")?.get("review_action")?;
    [queued.get("review_action"), Some(queued)]
        .into_iter()
        .flatten()
        .find_map(|action| action.get("writing_stage")?.get(field)?.as_str())
}

/// The review round a writer's lane was opened to answer, when it was opened
/// for one (src/reporting/document_reviews/writing_rounds.js mergedRoundAction).
pub(crate) fn review_round_action(role_plan: Option<&Value>) -> Option<&Value> {
    let queued = role_plan?.get("planner_metadata")?.get("review_action")?;
    [queued.get("review_action"), Some(queued)]
        .into_iter()
        .flatten()
        .find(|action| action.get("target_rubric").and_then(Value::as_str) == Some(REVIEW_ROUND_RUBRIC))
}

/// The task of the lane that answers a whole review round
/// (src/reporting/document_reviews/writing_rounds.js mergedRoundAction): every
/// finding of the round, numbered, where the lane reads its task.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-author-336): the
/// round's ten findings were in the role plan's blocker_reasons, 114,000
/// characters into a 167,000-character prompt, under a task line that named the
/// first finding's rubric. The author answered that one.
fn review_round_clause(contract: &LaneContract, role_plan: Option<&Value>) -> Option<String> {
    if !matches!(contract.role.as_str(), "author" | "illustrator") {
        return None;
    }
    let round = review_round_action(role_plan)?;
    let findings = round
        .get("blocker_reasons")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(Value::as_str)
        .filter(|finding| !finding.trim().is_empty())
        .enumerate()
        .map(|(index, finding)| format!("{}. {}", index + 1, finding.trim()))
        .collect::<Vec<_>>();
    if findings.is_empty() {
        return None;
    }
    // Which review of the paper the round answers, and the number the cycle
    // aims to pass within (src/policy/review_rounds.js).
    let pace = round
        .get("review_round")
        .and_then(|review| Some((review.get("number")?.as_u64()?, review.get("target")?.as_u64()?)))
        .map(|(number, target)| {
            format!(
                " This is the answer to review {number} of this paper, and the cycle aims to pass within {target} reviews: a finding returned as it was costs a whole review, and so does a new fault the revision puts in. A finding marked as left open by two or more reviews carries the reviewer's exact replacement; make it as written."
            )
        })
        .unwrap_or_default();
    let reply = if contract.role == "illustrator" {
        " Return in figures each figure you redraw, under its published id; the paper keeps the rest of its inventory. A finding that asks for the set to be composed differently - plots joined into one composite figure, a figure dropped - is answered with the composite under the id of the first figure it takes in, the other ids in its replaces and in remove_figure_ids."
    } else {
        ""
    };
    Some(format!(
        "\n\nANSWER THE WHOLE REVIEW ROUND (THIS LANE'S TASK). Every reviewer of the current render has reported, and their findings were held so that one lane answers them together: for the {role}, that lane is this one. The {count} findings are numbered below. Each of them is this lane's work, whichever section or figure it names; the first one is not the task. The next review reads the render this lane produces and reports again every finding it finds as it was.{pace}{reply}\n\n{findings}",
        role = contract.role,
        count = findings.len(),
        findings = findings.join("\n"),
    ))
}

/// What the reviews suggested to this writer without requiring it
/// (src/reporting/document_reviews/writing_rounds.js withSuggestions): the
/// referees' SHOULD and COULD and the presentation reviewer's minor findings,
/// listed apart from the findings the lane was opened for.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: none of them reached a
/// writer. The experiments referee suggested labelling the mirrored interval
/// nominal in reviews 2436 and 2440; presentation review 2441 held the paper on
/// it two writer rounds later.
fn review_suggestions_clause(contract: &LaneContract, role_plan: Option<&Value>) -> String {
    if !matches!(contract.role.as_str(), "author" | "illustrator") {
        return String::new();
    }
    let Some(queued) = role_plan
        .and_then(|plan| plan.get("planner_metadata"))
        .and_then(|metadata| metadata.get("review_action"))
    else {
        return String::new();
    };
    let suggestions = [queued.get("review_action"), Some(queued)]
        .into_iter()
        .flatten()
        .find_map(|action| action.get("suggested_revisions").and_then(Value::as_array))
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .filter(|item| !item.trim().is_empty())
                .enumerate()
                .map(|(index, item)| format!("S{}. {}", index + 1, item.trim()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if suggestions.is_empty() {
        return String::new();
    }
    let scope = if contract.role == "illustrator" {
        "A suggestion is no reason to redraw a figure or a panel it does not name."
    } else {
        "A suggestion is no reason to rewrite a passage it does not name, to state a claim beyond its evidence, or to ask for an experiment. A reference you add is verified like every other reference of the paper."
    };
    format!(
        "\n\nWHAT THE REVIEWERS SUGGESTED AND DID NOT REQUIRE ({count}). The suggestions below come from the same reviews as your findings: what a referee listed under SHOULD or COULD, and what the presentation reviewer marked minor. None of them holds the paper. Your findings come first. Then read each suggestion against the paper as your revision leaves it, make the ones that leave it better for its reader, and leave the rest as they are. A reviewer who suggests a change twice and sees it ignored tends to require it the third time. {scope}\n\n{list}",
        count = suggestions.len(),
        list = suggestions.join("\n"),
    )
}

fn writing_stage_clause(contract: &LaneContract, role_plan: Option<&Value>, action_type: &str) -> String {
    if let Some(clause) = review_round_clause(contract, role_plan) {
        return clause;
    }
    let template = match (contract.role.as_str(), action_type) {
        ("author", FULL_DRAFT_ACTION) => AUTHOR_FULL_DRAFT_CLAUSE,
        ("illustrator", FULL_FIGURE_SET_ACTION) => ILLUSTRATOR_FULL_FIGURE_SET_CLAUSE,
        _ => return String::new(),
    };
    let lane_path = contract.task_file.parent();
    let lane_dir = lane_path.map(|dir| dir.display().to_string()).unwrap_or_default();
    // The author's lane is a sibling of this one.
    let draft_lane = writing_stage_field(role_plan, "draft_lane");
    let draft_result = match (draft_lane, lane_path.and_then(Path::parent)) {
        (Some(lane), Some(lanes)) => lanes.join(lane).join("result.json").display().to_string(),
        _ => "the result.json of the newest paper_full_draft author lane of this cycle".to_string(),
    };
    template
        .replace("{lane_dir}", &lane_dir)
        .replace("{cycle_id}", &contract.cycle_id)
        .replace("{draft_lane}", draft_lane.unwrap_or("the full-draft author lane"))
        .replace("{draft_result}", &draft_result)
        .replace(
            "{paper_json}",
            &writing_stage_field(role_plan, "current_paper_path")
                .map(|path| format!("\"{path}\""))
                .unwrap_or_else(|| "the published paper JSON".to_string()),
        )
}

/// What a writer's prompt does not need.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03 (followup-author-321): the
/// prompt was 179,736 characters. 49 KB of it was the paper review, of which 43 KB
/// repeated the same blockers three more times (recommended_followup_actions and
/// the author, figure and integration subgates beside `blockers` and `comments`),
/// and 22 KB was the cycle's memory of how the research was run, which the
/// writing guide forbids the paper to mention (R10). The role plan on disk is
/// untouched.
fn writer_context_diet(mut plan: Value, role: &str, action_type: &str) -> Value {
    if !matches!(role, "author" | "illustrator") {
        return plan;
    }
    let whole_paper = matches!(action_type, FULL_DRAFT_ACTION | FULL_FIGURE_SET_ACTION);
    let trim_review = |context: &mut Value| {
        let Some(paper) = context.get_mut("paper").and_then(Value::as_object_mut) else {
            return;
        };
        for key in ["recommended_followup_actions", "author_gate", "figure_gate", "paper_integration_gate"] {
            paper.remove(key);
        }
        // Comments on the paper being replaced are not comments on the new one;
        // what reviewers found travels in blocker_reasons.
        if whole_paper {
            for key in ["comments", "analysis_requests", "reference_requests", "figure_production_requests"] {
                paper.remove(key);
            }
        }
    };
    if let Some(obj) = plan.as_object_mut() {
        obj.remove("cycle_memory_context");
        if let Some(context) = obj.get_mut("document_review_context") {
            trim_review(context);
        }
        if let Some(metadata) = obj.get_mut("planner_metadata").and_then(Value::as_object_mut) {
            metadata.remove("cycle_memory_context");
            // Listed once, in review_suggestions_clause.
            if let Some(queued) = metadata.get_mut("review_action").and_then(Value::as_object_mut) {
                queued.remove("suggested_revisions");
                if let Some(inner) = queued.get_mut("review_action").and_then(Value::as_object_mut) {
                    inner.remove("suggested_revisions");
                }
            }
            if let Some(context) = metadata.get_mut("document_review_context") {
                trim_review(context);
            }
        }
    }
    plan
}

fn compact_role_plan_for_prompt(role_plan: &Value) -> Value {
    let mut compacted = role_plan.clone();

    if let Some(obj) = compacted.as_object_mut() {
        if let Some(actions) = obj
            .get_mut("recommended_followup_actions")
            .and_then(Value::as_array_mut)
        {
            actions.truncate(6);
            for action in actions.iter_mut() {
                if let Some(action_obj) = action.as_object_mut() {
                    if let Some(candidates) = action_obj
                        .get_mut("candidate_hypotheses")
                        .and_then(Value::as_array_mut)
                    {
                        candidates.truncate(3);
                    }
                    if let Some(gaps) = action_obj
                        .get_mut("open_validation_gaps")
                        .and_then(Value::as_array_mut)
                    {
                        gaps.truncate(3);
                    }
                    if let Some(questions) = action_obj
                        .get_mut("challenge_questions")
                        .and_then(Value::as_array_mut)
                    {
                        questions.truncate(4);
                    }
                }
            }
        }
        if let Some(candidates) = obj
            .get_mut("candidate_hypotheses")
            .and_then(Value::as_array_mut)
        {
            candidates.truncate(3);
        }
        if let Some(gaps) = obj
            .get_mut("open_validation_gaps")
            .and_then(Value::as_array_mut)
        {
            gaps.truncate(3);
        }
        if let Some(traces) = obj.get_mut("analysis_traces").and_then(Value::as_array_mut) {
            traces.truncate(4);
        }
        if let Some(results) = obj
            .get_mut("validation_results")
            .and_then(Value::as_array_mut)
        {
            results.truncate(4);
        }
        if let Some(queries) = obj.get_mut("queries").and_then(Value::as_array_mut) {
            queries.truncate(8);
        }
        if let Some(metadata) = obj
            .get_mut("planner_metadata")
            .and_then(Value::as_object_mut)
        {
            if let Some(candidates) = metadata
                .get_mut("candidate_hypotheses")
                .and_then(Value::as_array_mut)
            {
                candidates.truncate(3);
            }
            if let Some(gaps) = metadata
                .get_mut("open_validation_gaps")
                .and_then(Value::as_array_mut)
            {
                gaps.truncate(3);
            }
            if let Some(actions) = metadata
                .get_mut("recommended_actions")
                .and_then(Value::as_array_mut)
            {
                actions.truncate(4);
            }
            if let Some(reasons) = metadata
                .get_mut("blocker_reasons")
                .and_then(Value::as_array_mut)
            {
                reasons.truncate(4);
            }
            if let Some(questions) = metadata
                .get_mut("challenge_questions")
                .and_then(Value::as_array_mut)
            {
                questions.truncate(4);
            }
        }
    }

    compacted
}

/// Every `role_plan.<key>` a prompt names, that the role plan does not actually
/// carry.
///
/// THE BUG CLASS THIS CATCHES. A prompt can tell an agent to consult
/// `role_plan.X` while nothing ever put X in the plan, and nothing notices: the
/// agent looks, finds nothing, and proceeds — which reads afterwards as the agent
/// ignoring a rule. That misreading is the most repeated diagnosis error in this
/// repo, and it has always been a delivery failure rather than disobedience.
///
/// FOUND THIS WAY on cycle-g-v81: the LabDirector prompt said "Hypothesis-narrowing
/// protocol (MANDATORY — see role_plan.hypothesis_narrowing_protocol)". That key
/// has never existed in a single role-plan.json, in v81 or in ANY cycle in the
/// container's history — `agents/index.js` builds the block and the Rust followup
/// builder composes its own plan without merging it. The protocol only worked
/// because a full copy is inlined in the prompt text; the pointer was decorative.
///
/// A missing key is reported INTO the prompt rather than silently dropped, so the
/// agent stops hunting for it, and so the warning lands in the lane's prompt.txt
/// where it can be grepped across every lane at once.
fn unresolved_role_plan_references(prompt: &str, role_plan: &Value) -> Vec<String> {
    const NEEDLE: &str = "role_plan.";
    let has_key = |key: &str| {
        role_plan.get(key).is_some()
            || role_plan
                .get("planner_metadata")
                .and_then(|meta| meta.get(key))
                .is_some()
    };
    let mut missing: Vec<String> = Vec::new();
    let mut rest = prompt;
    while let Some(at) = rest.find(NEEDLE) {
        rest = &rest[at + NEEDLE.len()..];
        let key: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        // `role_plan.` followed by nothing identifier-like is prose, not a reference.
        if key.is_empty() || has_key(&key) || missing.contains(&key) {
            continue;
        }
        missing.push(key);
    }
    missing.sort();
    missing
}

#[cfg(test)]
mod role_plan_reference_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_reference_to_a_missing_key_is_reported() {
        let plan = json!({ "objective": "x", "planner_metadata": { "review_action": 1 } });
        assert_eq!(
            unresolved_role_plan_references(
                "see role_plan.hypothesis_narrowing_protocol now",
                &plan
            ),
            vec!["hypothesis_narrowing_protocol"]
        );
    }

    #[test]
    fn a_key_present_at_either_level_is_fine() {
        let plan = json!({ "objective": "x", "planner_metadata": { "review_action": 1 } });
        assert!(unresolved_role_plan_references("role_plan.objective", &plan).is_empty());
        assert!(unresolved_role_plan_references("role_plan.review_action", &plan).is_empty());
    }

    #[test]
    fn each_missing_key_is_named_once_and_prose_is_ignored() {
        let plan = json!({});
        assert_eq!(
            unresolved_role_plan_references(
                "role_plan.alpha and role_plan.alpha and role_plan. ",
                &plan
            ),
            vec!["alpha"]
        );
    }
}

/// The LabDirector's output contract.
///
/// Named rather than inlined so the rules inside it can be asserted on. A
/// contract clause has no compiler behind it -- when cycle-g-v87 abandoned its
/// research question after a single falsification, the fix was a paragraph, and
/// a paragraph deleted in a later edit fails nothing. See
/// labdirector::tests::method_persistence.
/// The author's output contract.
///
/// The role had none: the chain covered gatekeeper, lab-director, chronicle and
/// analyst, and author fell through to an empty string. Named as a const for the
/// same reason as LAB_DIRECTOR_OUTPUT_CONTRACT -- a prompt rule has no compiler
/// behind it, so a test that reads the text is the only thing that fails when a
/// later edit drops a clause.
/// The illustrator's output contract.
///
/// The role had none: illustrator-01 ran on cycle-g-v89 with a 632-byte prompt,
/// `Role Plan: null`, and returned an empty extracted_json. Named as a const so
/// the rules can be asserted on, for the same reason as the other two.
/// The owner's writing guide, split by role (docs/writing-guide/author.md and
/// illustrator.md, from how_to_write_a_paper_v15.md). OWNER DECISION
/// 2026-12-01: the author and the illustrator each work to their part. The
/// guide lives in the working tree and is not part of the public export, so
/// the clause is added only where the file is present.
pub(crate) fn writing_guide_clause(role: &str, cwd: &Path) -> String {
    let file = match role {
        "author" => "docs/writing-guide/author.md",
        "illustrator" => "docs/writing-guide/illustrator.md",
        _ => return String::new(),
    };
    if !cwd.join(file).is_file() {
        return String::new();
    }
    let other = if role == "author" { "the illustrator (docs/writing-guide/illustrator.md) owns the figures" } else { "the author (docs/writing-guide/author.md) writes the prose" };
    format!(
        "

WRITING GUIDE (OWNER, MANDATORY). Read {file} in full before you write anything, and work to it: {other}. It governs the paper's content, and where a rule in this prompt disagrees with it, the guide wins; this prompt's Output Contract still governs the JSON shape of your reply. Above all: the paper never describes the research process (R10), and it carries only strong results that agree with its one claim (R6) - check both after every pass. Record in self_check which of the guide's checks you ran."
    )
}

/// OWNER DECISION 2026-12-03: writing and figures that would not carry the
/// paper past its first reading hold it, and the figures are to stand beside
/// those of the most selective journals. The harness defines that bar itself
/// (docs/presentation-standard.md) and hands the lanes no example paper:
/// venues and fields differ, and an example makes every paper look the same.
/// The standard ships with the harness, so the clause is added wherever the
/// file is present.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: followup-illustrator-218
/// drew three composites that passed every layout check of the figure kit, and
/// the owner judged them far under the bar: the look of a plotting library,
/// sparse panels, the result printed as a sentence on the figure, the task
/// drawn as rectangles. Its prompt named the role in one word and no standard
/// of quality.
pub(crate) const PRESENTATION_STANDARD_PATH: &str = "docs/presentation-standard.md";

pub(crate) const ILLUSTRATOR_ROLE_CLAUSE: &str = r#"

WHO YOU ARE. You are this paper's scientific illustrator and information designer. The role is separate from the author's because the figures decide the paper's first reading: an editor or a referee looks at Figure 1 and turns through the figure sequence before reading a paragraph, and a paper whose figures look like a lab notebook is set aside whatever its result. Your figures are held to the level of the best papers of the target venue and of the general science journals above it (Nature, Science, Cell). You bring what a journal's art editor and a senior author bring to a figure: you decide what it must make a reader see, you choose its form against alternatives, you compose it, and you criticise your own render at its printed size until it would not look out of place in that company. Plotting is the last and smallest step of this work. A figure that passes every layout check and says nothing, or that looks like the default output of a plotting library, has failed, and the paper review returns it."#;

const ILLUSTRATOR_PRESENTATION_CLAUSE: &str = r#"

PRESENTATION STANDARD (MANDATORY). Read {standard} in full before you design anything; sections 1, 2, 4 and 5 are your work. It fixes no look and gives no example: the look of this paper comes from its own venue and field, and you derive it.
(1) CALIBRATE FIRST (section 1). Write the venue profile from the venue's own artwork instructions (target_venue in the paper JSON records what the author read and where) and the field idiom from recent papers of this venue, or of the field's best venues, that report this kind of result and that you can reach (arxiv.org and ar5iv.labs.arxiv.org are open to this lane); record conventions and the papers they came from, never a layout. From them fix ONE style sheet for this paper: type family and the size of each text role, stroke weights, the palette with the meaning of each colour, the panel-label format. Return them as venue_figure_profile and style_sheet, and draw every figure in that style sheet. When the paper already has figures, its style sheet is theirs: keep it, or change it for all of them.
(2) DESIGN EACH FIGURE BEFORE YOU PLOT IT (section 4.1). For every figure return a design_brief: the one-sentence message; the evidence the cycle holds that could carry it, as itself - per-unit results, raw trajectories and traces, images, recordings, the simulator or the system that can be rendered - and not only the summary table; the reader's questions in the order they arise; at least three candidate designs that differ in form or composition, each with what it makes easy to see and what it hides, and the one you chose with the reason; the composition (the hero panel and why it is the largest, the reading path, what aligns with what). Where the work has a physical system, a task or a scene, show it as it is - a render or frames of the actual task, the actual trajectories drawn to scale - and never rectangles and arrows standing for it.
(3) CRITIQUE YOUR RENDER AS AN ART EDITOR WOULD, AND REVISE. Open every render at its printed size, then in enlarged crops of its densest regions, then in greyscale (the figure kit's proof() writes the render and its greyscale). Score it F1 to F9 on the standard's 1-to-5 scale, as the independent reviewer of the paper will and not as the one who drew it: the kit's measure() gives, for each panel, the values its marks show and the numbers and words printed on it. A panel that prints about as many numbers as it shows values is a table drawn as a plot, and a panel that is read before it is seen - a headline number, a sentence of explanation, a condition list - is a caption drawn on a plot: each is a 2 on F1, F4 or F6, whatever else the figure does well; the caption says what the marks cannot. Name every defect with the change that removes it, revise, and do it again: at least two rounds per figure, each returned in critique_rounds with the render you looked at, the scores, the defects and the changes. Section 4.2 lists what a first reader takes for carelessness; none of it may be in a figure you return. A figure you still score under 4 on any dimension goes back with below_bar naming what holds it there (for example, evidence the cycle does not hold): do not present it as finished.
(4) The paper review gives every figure to a fresh reader who scores it against the same standard, and returns any figure under its bar."#;

const AUTHOR_PRESENTATION_CLAUSE: &str = r#"

PRESENTATION STANDARD (MANDATORY). Read {standard} in full; sections 1, 2, 3 and 5 are your work. The paper is first read by someone who gives it five minutes, and a paper that does not get past that reading is declined before its science is weighed. Write to the venue profile (section 1) you record in target_venue. The paper review gives the compiled PDF to a fresh reader who runs the first-reading tests G1 to G6 and scores the writing W1 to W9; a failed test or a score under 4 comes back as a required change. Before you return, run the skim test on your own render - title, abstract, the figures with their bold caption titles, the headings and each section's first sentence - and record in self_check your score on W1 to W9 with the passage that decided each."#;

/// What a role is, where one word is not enough to say it.
pub(crate) fn role_expertise_clause(role: &str) -> &'static str {
    match role {
        "illustrator" => ILLUSTRATOR_ROLE_CLAUSE,
        _ => "",
    }
}

pub(crate) fn presentation_standard_clause(role: &str, cwd: &Path) -> String {
    if !cwd.join(PRESENTATION_STANDARD_PATH).is_file() {
        return String::new();
    }
    match role {
        "illustrator" => ILLUSTRATOR_PRESENTATION_CLAUSE,
        "author" => AUTHOR_PRESENTATION_CLAUSE,
        _ => "",
    }
    .replace("{standard}", PRESENTATION_STANDARD_PATH)
}

pub(crate) const ILLUSTRATOR_OUTPUT_CONTRACT: &str = "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"central_claim\": \"the ONE sentence a reader should come away with, stated before any figure is designed\",\n  \"figure_only_read\": \"what a reader who sees ONLY the figures, in order, would be able to say about the result - and if that is less than central_claim, the figure set is not finished\",\n  \"venue_figure_profile\": {\"instructions_read\": [\"the venue's author and artwork instructions you read, by URL or title\"], \"widths\": \"the widths the venue prints figures at\", \"type\": \"the type family and size range the venue asks for, or 'silent'\", \"panel_labels\": \"case, weight and parentheses the venue uses\", \"colour\": \"colour mode and any rule on colour\", \"field_idiom\": [{\"paper\": \"identifier of a recent paper of the venue or field that you opened\", \"convention\": \"what a reader of this field expects that you took from it - never a layout\"}], \"not_reached\": \"what you could not open, and what you relied on instead\"},\n  \"style_sheet\": {\"type_family\": \"the venue's type family, or the nearest one installed here (a list in order of preference is accepted)\", \"sizes_pt\": {\"panel_label\": 0, \"axis_label\": 0, \"tick\": 0, \"annotation\": 0}, \"strokes_pt\": {\"axis\": 0, \"data\": 0, \"reference\": 0}, \"palette\": [{\"role\": \"accent|comparison|ink|muted|reference - exactly one accent, the strongest colour, for what matters most\", \"colour\": \"#rrggbb\", \"means\": \"the one thing this colour stands for in every figure\", \"marker\": \"the marker that travels with it\"}], \"panel_label_format\": \"a|A|(a)|(A)|a)|A)|a.|A. - as the venue sets its panel labels\", \"panel_label_weight\": \"bold|normal\", \"derived_from\": \"which lines of venue_figure_profile fixed each choice\"},\n  \"figures\": [{\"id\": \"...\", \"design_brief\": {\"message\": \"the one sentence the reader leaves with\", \"evidence\": [\"what the cycle holds that carries it, as itself: per-unit data, trajectories, images, renders\"], \"reader_questions\": [\"in the order they arise\"], \"candidates\": [{\"design\": \"one line\", \"shows\": \"what it makes easy to see\", \"hides\": \"what it hides\"}], \"chosen\": \"which candidate, and why\", \"composition\": \"the hero panel and why it is the largest, the reading path, what aligns with what\"}, \"critique_rounds\": [{\"render\": \"the image you opened\", \"scores\": {\"F1\": 0, \"F2\": 0, \"F3\": 0, \"F4\": 0, \"F5\": 0, \"F6\": 0, \"F7\": 0, \"F8\": 0, \"F9\": 0}, \"defects\": [\"each defect you named\"], \"changes\": [\"what you changed for it\"]}], \"below_bar\": \"null, or what holds a dimension under 4\", \"question\": \"the ONE question of the argument this composite figure answers\", \"span\": \"text|column - the printed width it is drawn for: text is the venue's full text width, the width of a composite; column only for a figure of two stacked panels\", \"panels\": [{\"letter\": \"a\", \"shows\": \"what this panel shows that no other panel does\", \"kind\": \"distribution|curve|crossover|boundary|frontier|per_seed_scatter|calibration|ablation|schematic\", \"axes\": {\"x\": \"quantity and unit\", \"y\": \"quantity and unit\"}}], \"replaces\": [\"ids of planned or published figures whose plots are now panels of this one\"], \"kind\": \"of the headline panel: distribution|curve|crossover|boundary|frontier|per_seed_scatter|calibration|ablation|schematic\", \"claim_carried\": \"the part of central_claim THIS figure carries on its own\", \"why_not_a_table\": \"what this shows that a table of the same numbers would hide\", \"source_tables\": [\"path to each committed result file the data is drawn from\"], \"generator\": \"the script that produced it from that artifact\", \"path\": \"the emitted image path\", \"manifest\": \"the .manifest.json the figure kit wrote beside the image\", \"caption\": \"states what the figure SHOWS about the subject - never how the paper presents it\", \"axes\": {\"x\": \"quantity and unit\", \"y\": \"quantity and unit\"}, \"reference_marks\": [\"decision thresholds, baselines or bounds drawn ON the figure rather than described in the caption\"], \"layout_check\": {\"text_overlaps\": 0, \"text_over_data_overlaps\": 0, \"clipped_artists\": 0, \"min_font_pt\": 0, \"measured_with\": \"as the figure kit's finish() returned it\"}}],\n  \"coverage_check\": [{\"claim_component\": \"one component of central_claim\", \"carried_by\": [\"figure ids\"], \"gap\": \"null when a figure carries it; otherwise what is still unshown\"}],\n  \"rejected_figures\": [{\"idea\": \"...\", \"why_rejected\": \"decorative, duplicates a table, or carries no part of the claim\"}]\n}\n\nDESIGN FROM THE CLAIM, NOT FROM THE DATA (MANDATORY). State central_claim first, decompose it, and give every component a panel that carries it, in the figure whose question it belongs to. A panel that carries no component of the claim does not go in the paper - record it in rejected_figures instead. Then answer figure_only_read honestly: if the figures alone say less than the claim, the set is incomplete and you say so rather than padding it.\n\nCOMPOSE THE SET: ONE QUESTION PER FIGURE, SEVERAL PANELS PER QUESTION (MANDATORY; writing guide section 8). A figure set is a visual proof in three or four composite figures, never one plot per number. Each main figure answers ONE question of the argument - what the problem is on a real instance and how large the headline effect is; whether it holds across conditions; why it arises; what excludes the rival explanation - and answers it in three or four lettered panels on one 3 x 3 grid, drawn at the venue's full text width: panels span cells, a strong result up to 2 x 2 of them, and every panel shows a quantity no other panel shows. Figure 1 draws the mechanism on one recorded instance, as objects rather than text boxes, with the measured headline beside it. A data panel holds a row of conditions: every method, level, seed or control the verified runs hold for its quantity. A value that would sit alone in a panel is an annotation in the panel that shows the conditions around it; a plot that would stand as a figure of one panel is a panel of the figure whose question it answers; two figures that answer the same question are one figure. Fewer than three figures is right when the evidence fills fewer; more figures by splitting a question is not. Name each figure's question in question and list its panels in panels. The paper review holds a main figure that has fewer than two panels.\n\nDRAW FROM EVERY VERIFIED RUN (OWNER DECISION 2026-12-02). The data a figure may draw on is not only the lead's runs: role_plan.planner_metadata.evidence_catalog indexes every run this cycle verified, by analysis family, and its catalog_md lists each run's headline contrasts and the paths of its result tables and figures. A component of the claim that the lead's runs cannot show - whether the effect holds on another architecture, coverage level or support distance - is drawn from the verified run that measured it, with that table in source_tables. A component that no verified run measured is a gap in coverage_check, not a reason to return no figures. Only strong results that agree with the claim are drawn (writing guide R6): take the contrasts the catalog marks [strong]; a null, small, ambiguous or contrary result is not a panel, a shaded region or a 'mixed' comparison anywhere in the figure set.\n\nSHOW WHAT A TABLE CANNOT (MANDATORY). Prefer the shapes that hold information a table flattens: a DISTRIBUTION and its spread rather than a mean; a CURVE and the point where two of them cross rather than the endpoints; a BOUNDARY with the region either side of it; PER-SEED scatter against the decision threshold rather than an aggregate pass/fail; a FRONTIER when two costs trade off; a CALIBRATION plot when a predictor's reliability is the claim. Draw decision bounds, baselines and thresholds ON the figure as reference marks - a threshold mentioned only in the caption is a number the reader has to hold in their head while looking somewhere else.\n\nEVERY FIGURE COMES FROM A COMMITTED RESULT FILE (MANDATORY). Name every input the generator reads in source_tables, with one exact path per array entry, and name the generator. Use source_tables in place of the legacy source_artifact field. A figure drawn from a number nobody can trace is the same defect as a number typed into prose: to change what a figure shows, change the result it is drawn from.\n\nCAPTIONS DESCRIBE THE SUBJECT (MANDATORY). Write what the figure shows about the science. Do not write how the paper presents it, what the reader should notice, or what will be added later. No 'this figure demonstrates', no 'note that', no 'will be updated'.\n\nDRAW THE FIGURE, DO NOT ADOPT A DIAGNOSTIC PLOT (MANDATORY). A plot emitted by a validation runner was made for whoever was reading that run, with whatever defaults were convenient at the time. Read the files in source_tables and emit a NEW image designed for the claim it carries. The generator you name must be a script THIS lane wrote; a path under a runner's blueprint directory is a selection, not a figure, and selecting is how a four-panel plot with no axis labels reached a manuscript. Reuse a runner's image only if you have opened it and it already satisfies the rule below, and say so in why_not_a_table.\n\nLEGIBILITY (MANDATORY). Axis labels carry quantity AND unit, on EVERY panel of a multi-panel figure, and every panel carries its letter and is named in the caption, with no title line on the figure (writing guide T1) - a panel a reader cannot name is a panel they cannot use. Every series is distinguishable without colour alone. A SERIES WHOSE VALUE IS ZERO MUST STILL BE VISIBLE: a zero-height bar draws nothing, so an empty panel reads as missing data when what it means is that the quantity is zero - mark the point and annotate it, and when the zero IS the result, say so on the figure. Do not rescale an axis to make a difference look larger than it is, and state the axis range when a truncated axis is unavoidable.\n\nOPEN WHAT YOU EMITTED (MANDATORY). Before reporting coverage, read back each image you wrote and confirm it is non-empty, that every panel is labelled, and that claim_carried is visible in the pixels rather than only in the caption. coverage_check asks whether the claim is CARRIED, which is a question about the rendered image and not about the data you passed to the plotting call.\n\nBUILD EVERY FIGURE WITH THE FIGURE KIT (MANDATORY; writing guide sections 8.3 to 8.7). drivers/figures/figure_kit.py is the guide's layout rules and build-failing checks as code, so that your generator holds only what is particular to its figure: the data it reads and the marks it draws. Read the kit's header before you write a generator, and import it from where it is (add the absolute path of drivers/figures to sys.path; do not copy or edit it). It gives you: the canvas at the venue's printed width, measured from the venue's class (venue_canvas_from_paper on the published paper JSON); the 3 x 3 grid whose cells the panels span (panel for a plot, schematic for a drawn mechanism or worked instance, multiples for the same frame repeated across conditions, frames for frames of different content inside one panel, on a grid of the panel's own with ratios and spans; drawing() turns a frame into a drawing surface in inches); the panel letters, aligned after layout; the one common key under the panels; inset() for an inset in the free space of a plot and colorbar() for a colour bar; proof(), which writes the render at 100% and in greyscale for you to open and criticise, whether or not a check fires; measure(), which returns what each panel shows as the checks count it; and finish(), which runs the checks and writes the PNG, the vector PDF the paper includes and <name>.manifest.json only when none fires. The checks are the guide's: text past the figure edge, in another panel, on other text or on a data mark; a panel over a panel; a title on the figure or on a panel; text under 6 pt; a hyphen for a minus; text outside its box; a key that outgrows its rows; a mark in the plotting library's default colours; a plot panel that shows fewer than twelve values, or a repeated frame that shows fewer than four; fewer than two panels; a frame whose edges are off the lines of the grid, a plot at a fixed aspect that does not fill its cell, and frames whose axes nearly line up and do not.\n\nEVERY FRAME LIES ON THE GRID, AND THE AXES LINE UP (OWNER DECISION 2026-12-04; presentation standard F3). The x axes of frames that stand side by side lie on one line, and so do the y axes of frames that stand one above the other. The kit measures where every frame was drawn. MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-225): Figure 1 placed six frames with inset() at fractions typed by hand on panels whose own axes were hidden or shrunk with set_position, three of them at a fixed aspect that left their rectangles part empty, beside a panel divided with multiples(); no two neighbouring x axes lay on one line. Decide the layout as a grid before you draw: which frames share a baseline, which share a left edge, and which ratios give the hero its area. Then take every rectangle from the kit: divide a panel with frames() or multiples(), give two divisions that stand side by side the same gaps and ratios, and never place a frame by hand (inset() on an Axes without axes or outside its plot, set_position, subplots_adjust, tight_layout). A plot that needs equal units keeps them with set_aspect('equal', adjustable='datalim') or takes a cell of the data's shape from width_ratios and height_ratios; a picture at a fixed aspect takes a cell of its shape, or is anchored to the line its neighbours share. A figure a kit before version 5 built is built again.\n\nA PANEL IS FOR WHAT A SENTENCE CANNOT CARRY (presentation standard F2, F4). The kit counts on the render the values each panel's marks show (a point, a vertex of a curve, a bar, an end of an interval, a cell of an image; a reference rule is not one, and marks on one spot are one). MEASURED ON cycle-a-20260919, 2026-12-03 (followup-illustrator-219): five of ten panels showed four to nine values each - pooled rates, one interval, counts - drawn from tables of 1,104 paired rollouts in 46 fits that the generator had already loaded. When a panel is refused, do not pad it: show the units behind the summary (every fit, seed, trial or rollout the sources hold, with the summary drawn over them) or the evidence itself (trajectories, traces, renders of the recorded states), join it to the panel that shares its axes, or leave the values to the text and give the area to evidence. Only a drawn panel made with schematic() is exempt, and the reviewer judges that one by eye.\n\nTHE KIT HAS NO LOOK OF ITS OWN (MANDATORY; owner decision 2026-12-03). Venues and fields differ, so the kit fixes no typeface, palette or stroke: it takes them from the paper's style sheet. Write your style_sheet to a JSON file in your lane directory and call use_style(that path) before the first Figure in every generator. It sets the type family (`python drivers/figures/figure_kit.py fonts` lists the families installed on this machine; the plotting library's default typeface is refused), the size of each text role, the stroke weights, the palette your scripts then read (PALETTE[\"accent\"], PALETTE[\"comparisons\"], their pale forms, PALETTE[\"markers\"]) and the panel-label format; it refuses a palette whose accent a reader with a colour-vision deficiency cannot tell from a comparison, and `python drivers/figures/figure_kit.py style FILE` shows what a style sheet resolves to. The manifest records the style sheet a figure was built with: the paper review holds a figure built without one, and a set built with two.\n\nWHAT THIS MACHINE GIVES YOU. `pdftoppm -r 150 -png FILE.pdf PREFIX` turns the pages of a PDF into images you can open. A simulator that draws without a display can be run from this lane, so a system, a task or a scene can be shown as it is, from the recorded states (for MuJoCo, set MUJOCO_GL=osmesa before importing it); an image goes into a panel with imshow, at a resolution that holds at the printed size. A check that fires is repaired in the layout - wrap or turn a label, move a note to free space, give the panel more cells, remove a mark - never by shrinking the type, and never by drawing the figure without the kit. What the kit cannot judge is yours: which visual fits the estimand (8.2), which panel is drawn large and why (L5, L6, R20), the encodings and their one meaning each (8.5), and the flat-figure test F1 to F13 (8.9), which you apply to every figure after its checks pass.\n\nPut the record finish() returns into the figure's entry as it is (id, question, span, path, manifest, generator, source_tables, panels, layout_check) and add the fields only you can write. The paper review reads the manifest and compares it with the image: a main figure with no manifest, or whose image was changed after its checks ran, is held.";

/// The engineer's output contract.
///
/// Written with the role rather than after it. Both the author and the
/// illustrator reached this chain with no branch of their own and ran against
/// an empty output contract; a role added without one repeats that. The shape
/// is what the two roles downstream each need back -- an invocation the
/// lab-runner can type, and a blocker the analyst can make a method decision
/// against.
pub(crate) const ENGINEER_OUTPUT_CONTRACT: &str = "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"runtime\": {\n    \"path\": \"where the isolated runtime lives\",\n    \"activate_command\": \"the exact command that enters it\",\n    \"interpreter_version\": \"...\",\n    \"isolated\": true\n  },\n  \"provisioned\": [\n    {\n      \"requirement\": \"the requirement text as the analyst declared it\",\n      \"tool\": \"what was installed or built\",\n      \"source\": \"distribution, repository URL or package index it came from\",\n      \"version\": \"...\",\n      \"local_path\": \"...\",\n      \"install_command\": \"...\",\n      \"install_return_code\": 0,\n      \"smoke_command\": \"the smallest command that exercises it end to end\",\n      \"smoke_return_code\": 0,\n      \"smoke_output\": \"what it printed, truncated but not summarised away\",\n      \"elapsed_seconds\": 0,\n      \"verdict\": \"available|unavailable\"\n    }\n  ],\n  \"already_satisfied\": [\n    {\n      \"requirement\": \"...\",\n      \"evidence\": \"the inventory or capability-record line showing it already runs here\"\n    }\n  ],\n  \"runner_invocation_contract\": {\n    \"executable\": \"...\",\n    \"argv\": [\n      \"...\"\n    ],\n    \"working_directory\": \"...\",\n    \"environment\": {\n      \"NAME\": \"value\"\n    },\n    \"notes\": \"the limits of what was provisioned\"\n  },\n  \"runner_failure_repair\": {\n    \"failed_command\": \"...\",\n    \"root_cause\": \"what was actually wrong, not what was retried\",\n    \"fix_applied\": \"...\",\n    \"verified_by\": \"the command that now succeeds\"\n  },\n  \"capability_blockers\": [\n    {\n      \"requirement\": \"...\",\n      \"attempts\": [\n        {\n          \"command\": \"...\",\n          \"error\": \"...\"\n        }\n      ],\n      \"alternatives_tried\": [\n        {\n          \"approach\": \"the different route you tried on your own initiative -- another source, version, build path, mirror, interpreter or equivalent implementation\",\n          \"outcome\": \"what it did, with the error or the measurement\"\n        }\n      ],\n      \"why_unsatisfiable\": \"...\",\n      \"decision_owner\": \"analyst\"\n    }\n  ],\n  \"proposed_design_change\": {\n    \"what_i_would_change\": \"the smallest change to the DESIGN that would let this run, stated precisely -- null when nothing in the design is in the way\",\n    \"why\": \"the measurement on this host that makes the ordered form impossible, not a preference\",\n    \"what_it_costs_the_claim\": \"what the hypothesis could no longer say under your version, stated honestly\",\n    \"decision_owner\": \"lab-director\"\n  },\n  \"simulation_outputs\": [\n    {\n      \"request_id\": \"the LabDirector's simulation order request_id this lane ran; empty list when no simulation_order was assigned\",\n      \"csv_path\": \"the episodes.csv written at the order's output_path\",\n      \"manifest_path\": \"the manifest.json beside it\",\n      \"rows\": 0,\n      \"return_code\": 0\n    }\n  ],\n  \"execution_audit\": {\n    \"target_lane_id\": \"the lane whose result this audits; null when this lane was not sent to audit one\",\n    \"verdict\": \"pass|fail\",\n    \"checks\": [\n      {\n        \"check\": \"identity|no_silent_fallback|plausibility|completeness|positive_control\",\n        \"verdict\": \"pass|fail\",\n        \"declared\": \"what the handoff or order said would run\",\n        \"observed\": \"what the record and the artifacts show actually ran\",\n        \"evidence\": \"the line, path, hash, count or elapsed time you read it from\"\n      }\n    ]\n  },\n  \"capability_record_appended\": \"path of the append-only record this lane added lines to\"\n}\nA capability is reported available ONLY with a successful smoke run behind it. A requirement you could not satisfy is a blocker, never a silent substitution: choosing a different tool changes the experiment, and that decision belongs to the analyst. A blocker is what you return AFTER you have adapted and run out of means, never instead of trying: it must carry `alternatives_tried`, and where the design itself is what blocks you, a `proposed_design_change` that says what you would do and what it would cost the claim. Stopping at the first error and handing back the message is not a blocker -- it is an unfinished lane.";

/// How an engineer installs, now that it can reach the registries.
///
/// Owner decision, 2026-09-19: engineers install open-source libraries and
/// physical-AI platforms (runtime::codex_policy::OPEN_SOURCE_ASSET_DOMAINS).
/// Code an agent installs runs on this host, so every install is isolated per
/// cycle and recorded well enough to audit or rebuild. The git/curl note is
/// MEASURED ON this host, 2026-09-19: inside the Windows sandbox, git's
/// default schannel backend and curl.exe failed with SEC_E_NO_CREDENTIALS while
/// Python/pip and `git -c http.sslBackend=openssl` reached the same hosts.
pub(crate) const ENGINEER_INSTALL_CLAUSE: &str = "\nINSTALLS (MANDATORY): install only into an isolated per-cycle environment (a venv/conda env or tool cache under .research-lab/envs/<cycle_id>/, or D:/envs/<cycle_id>-<name> where the sandbox can write) - never into a system or shared interpreter, and never modify the local reference repositories: install one editable into the cycle env, or copy it. Prefer the official registry or the project's own repository (PyPI, npm, crates.io, Maven Central, GitHub/GitLab, Hugging Face, NVIDIA/Meta/Google distribution hosts) and respect each licence. Record every install in the lane's provisioning record (`provisioned[*]` and the engineering-capability jsonl): package, version, source URL, and hash where the tool gives one, plus the resolved set (`pip freeze`, the conda export, or the lockfile). Never pass, embed or request credentials or tokens. Only the hosts of this lane's network profile are reachable (invocation.json `permission_profile`); a refused host is a capability blocker, not a reason to find another route. In the Windows sandbox use Python/pip for downloads and `git -c http.sslBackend=openssl` for git; curl.exe and git's default TLS backend fail there.";

// MEASURED 2026-10-21: the host (15.6 GB RAM, shared with other work) froze on
// virtual-memory exhaustion four times in two days, and the cycle's VM was cut
// from 8 GB to 6 GB. An engineer that sizes a 32-run training sweep to the
// machine it imagines takes the whole host down with it; one that measures
// the memory it has and fits the job to it does not.
pub(crate) const ENGINEER_MEMORY_CLAUSE: &str = "
MEMORY (MANDATORY; this machine is small and shared): before any training run, simulation sweep or large data load, measure what you actually have -- `MemAvailable` in /proc/meminfo, and the cgroup limit when `/sys/fs/cgroup/memory.max` holds a number (that number minus `memory.current`; take the smaller), plus `nproc` -- and fit the job to it with headroom: plan for a peak of at most 70% of that. The means are yours: batch size, number of parallel workers or environments, seeds run one after another instead of side by side, data streamed or memory-mapped instead of loaded whole, float32 instead of float64, one process per run so its memory is returned when it ends. Measure the peak of a short pilot first (`resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss` after the child exits, in KiB on Linux; `/usr/bin/time -v` where it is installed) and extrapolate before launching the full job. Write each run's outputs and checkpoints as it finishes, so an interrupted sweep resumes from the last finished run instead of starting over. A run killed for memory (exit 137, `MemoryError`, `Killed`) is a means problem: shrink it and run again; it becomes a blocker only after the smallest faithful configuration has also failed, with the measurements. Record the memory you measured, the pilot's peak and the settings you chose in `runner_invocation_contract.notes` and in the capability record, so the next lane starts from them.";

/// OWNER DECISION 2026-12-02: guide compliance is part of the paper gate, judged
/// by an independent reviewer on the rendered paper (src/reporting/document_reviews/guide_review.js).
/// MEASURED ON cycle-a-20260919, 2026-12-04: Guide 2454 reported an
/// author-owned caption finding under figures[].violations. Show ownership in
/// both forms of the receipt so the edit goes to the role that can make it.
pub(crate) const GATEKEEPER_WRITING_GUIDE_CLAUSE: &str = r#"

WRITING-GUIDE REVIEW (MANDATORY FOR THIS REVIEW). You are not scoring the science here. You are the independent reviewer the owner's writing guide asks for (R14, section 8.8 review 3, section 10). Your role plan's planner_metadata.guide_review_request names the guide, the rendered paper (.tex, and .pdf when it was built) and every figure image. It also names the presentation standard (presentation_standard_path): the bar the paper's writing and figures are held to for their first reading, which you are the one to judge.

1. Read the guide (guide_path, when the request names one) and the presentation standard (presentation_standard_path) in full before anything else. The guide gives the rules and the standard gives the level they are carried out at; nothing else is a standard - no example paper, and not your own taste.
2. Read the rendered .tex end to end, as the reader would see the paper. Judge what is printed, not what the manuscript JSON intended: a heading the template added, a path, an internal figure id or a placeholder sentence in the output is a violation.
3. OPEN every figure image and judge it against section 8: the figure-to-claim matrix, Figure 1 showing the problem and the novelty with the headline (R4, R7), the headline panel plotting the claim's two quantities with better up and right (R8, F13), the 3 x 3 grid and panel spans (R9, L1), letters and one palette with the accent on the method (R16, T2), every mark explained by a key inside the figure (R18), each panel a quantity no other panel shows (R20), no title line and no table inside a figure (T1, T2a), and the flat-figure test F1 to F13. Judge the composition of the set as well as each image (section 8, L1, L5, R20): a main figure answers one question in several lettered panels at the full text width; no two figures answer the same question; no main figure is a single panel; no data panel holds one or two marks where the cycle's verified runs hold a row of conditions for its quantity; Figure 1 draws the worked instance with the headline beside it. The paper JSON (paper_json_path) lists, for each figure, the question and the panels its illustrator declared: a declared panel that is not in the image is a violation. Give each figure a figures-only verdict: yes, partly or no.
3a. JUDGE THE PRESENTATION (presentation standard, sections 2 to 5; owner decision 2026-12-03). Before you read the body, run the first-reading tests G1 to G6 as a reader who has not seen the work - on the PDF, page by page at 100% (page_images in the request are its pages as images, when the harness could render them) - and write down for each what you were able to say. Then score the writing W1 to W9, every main figure F1 to F9 and the set F10, from 1 to 5 as the standard's tables define the levels, looking at each figure at its printed size and in enlarged crops of its densest regions. Score what is on the page: a figure that is correct and passes every layout check but carries the default look of a plotting library is a 2 on F6 and F7; a panel that is mostly empty, or holds two marks, is a 2 on F4 (figure_images[].panels in the request gives, for each panel, the values its marks show and the numbers and words printed on it, as the figure kit counted them on the render: a panel that prints about as many numbers as it shows values is a table drawn as a plot, a panel that carries a headline number or a sentence of explanation is a caption drawn on a plot (F1, F6), and a panel whose values are all summaries where the work holds their units is under the bar on F2); a result printed as a sentence on the figure is a 2 on F1; a physical system shown as rectangles and arrows is a 2 on F8 (standard, section 4.2). Every failed test and every score under 4 is a violation with the dimension or test as its rule ("F4", "W3", "G1"), the passage, panel or mark that decided it in quote, and in fix the change that would raise it - specific enough that the writer can make it without guessing what you saw. Return the scores in presentation (below). A review that gives every figure the bar without naming what was looked at is not a review, and neither is one that fails a figure for taste: a finding that rests on no dimension of the standard is a suggestion.
4. Check the text against every rule in section 0 and the section 10 checks: no research process (R10), only strong results that agree with the claim (R6), one story with problem, bottleneck and solution and no novelty words (R28), positive comparatives (R19), register and counts (R17, R27), coined codes (R5), the novelty stated as a property with a separating experiment (R22), and the venue's required sections.
5. A fix changes the paper, never the programme. Do not make a fix "run a new experiment" or "refit": whether more runs happen is the director's decision through the experiment-request ledger, and the guide's R11 says that when an experiment cannot be run here the claim is written at the strength in hand. For a claim that outruns its evidence, the fix is to state it at the strength the strong verified runs support, or to cite the verified run that supports it (the cycle's evidence catalog, state/<cycle>-evidence-catalog.md, lists them); for a caveat or excuse, the fix is to remove the sentence (R6, R10, R11). Owner decision 2026-12-02: the paper gate does not demand experiments without bound.
6. CHECK THE PREVIOUS REVIEW FIRST, THEN ADD ONLY WHAT BLOCKS (owner decision 2026-12-03). The request's previous_violations are the blocking findings the last review left open, each with an id. Check every one against this render and return it in prior_checks as {"id": "P3", "status": "fixed|unfixed", "severity": "blocking|minor"}: fixed when the rule is now met at that place, however the writers met it, or when the passage or figure is gone; unfixed only when the same problem is still printed. A previous finding whose rounds_open is 2 or more has been before the writers twice and is still open: if you find it unfixed again, state its fix in "replacement" as the exact change - the words to delete and the words to put in their place, or for a figure the mark, label or panel to change and what it becomes - complete enough that a writer who makes it as written closes the finding. The writer receives your replacement in place of the description. A finding left open that long which you cannot state as a replacement is filed as minor: a problem nobody can state as a change is not one a writer can close. Do not report a previous finding again as a new violation. Then add new violations, each with "severity": "blocking" or "minor". Blocking is what a venue referee would require changed before acceptance: a number, mark or claim the evidence does not support or that misleads; a figure whose result cannot be read (no axis scale, no key for the marks that carry the result, the claim's two quantities not plotted); a figure set that is not composed as section 8 requires (a main figure of one panel, two figures that answer one question, a data panel of one or two marks where the verified runs hold the row of conditions, Figure 1 without the worked instance and the headline), with a fix that names the figures to join and the panels the composite carries; a missing required section; research process, caveats or excuses in the paper (R10, R11); a weak or contrary result in the paper (R6); a coined term the reader cannot decode; a failed first-reading test or a presentation score under 4 (owner decision 2026-12-03: writing and figures that would not carry the paper past its first reading hold it). Everything else -- a wording, placement or style preference that rests on no rule of the guide and no dimension of the standard -- is minor: record it, it does not hold the paper. A second reader of the same render should name the same blocking findings, so mark blocking only what you would defend as one.
7. THE REVIEW HAS A SCOPE (owner decision 2026-12-04). The request's review_round gives the number of this review of the paper, the number of reviews the cycle aims to pass within (target), and the scope. The bar does not move with the number: nothing passes because it has been reviewed often, and nothing is held to make a review look thorough. Scope "complete" is the first review of this paper, or the first under a changed standard: read everything and name every blocking violation now, each once. What a complete review leaves unnamed, a later review does not hold the paper for. Scope "revision" is a review of a revision: previous_render names the .tex the last review read and the digest of each figure it saw. Compare this render with it, passage by passage and figure by figure, before you name anything new, and give every new violation a "basis": "revision" when the passage, number, mark or figure you cite is not as it stood in previous_render - the revision put the problem there or uncovered it; "error" when the paper states a number, a claim or a citation that its evidence does not support, wherever it is and however long it has stood, with the source that shows it named in quote; "missed" when what you cite stood as it is in previous_render and is no such error. A "missed" finding is recorded as minor and goes to the writers as a suggestion: it does not hold the paper, and neither does a finding marked "revision" on a passage or figure that did not change. MEASURED ON cycle-a-20260919, 2026-12-03/04: eight reviews in a row found the previous findings fixed and named two to four new ones in passages the earlier reviews had read and passed, and the paper stood at two to four findings for fifteen hours.

THE BYLINE (OWNER DECISION 2026-12-04). The owner enters author names, affiliations and order at submission. The title block prints "Author names and affiliations are entered at submission" in a venue that reviews with names, and "Anonymous" in one that does not. Neither is a violation, a placeholder or a finding, and no finding asks for names. THE HARNESS'S REPOSITORY ADDRESS (OWNER DECISION 2026-12-04). This harness writes papers as research outputs; it does not submit them to a venue, and submitting them would breach research ethics. The AI-use statement prints https://github.com/TaewiKim/autoresearchlab in every copy, and a venue's anonymity policy does not apply to it: no finding asks to remove, mask or withhold it, and none treats it as identifying the authors. 

THE LIMITS OF THE WORK (OWNER DECISION 2026-12-04; the guide's section 7 as revised that day). The Discussion states the limits of the work in one or two sentences, and does not end on them. Those sentences are not a violation of R6, R11, R28 or section 7, and a Discussion that states no limit is one (rule "section 7", owner author, fix: one or two sentences naming concretely what was not tested). A Discussion, or a paper, whose last sentence is a limit is one too (rule "section 7", owner author, fix: move the limits before the closing sentences, which state what the result establishes or what its reader does with it). A Limitations section or heading, a third sentence of limits in the Discussion, and a sentence in the abstract, the introduction or the results that states what the work does not establish remain violations.

Set owner on every violation, including those inside figures[].violations. Assign a caption-only prose correction to the author and a correction to the artwork to the illustrator. If both need changes, name the edit for each owner separately.

For a request with bundle_version 1, use its snapshot paths for TeX, PDF and figures. Each figure's tex_reference (or embedded_path for earlier bundles) maps the path in the TeX to the copy in its path field. Open the PDF when supplied. Measure SHA-256 from the files you opened. If a digest differs from the request or a file is unreadable, report the artifact mismatch in your summary and leave the render pending.

Your response schema has no slot for this, so WRITE it to guide-review.json in this lane directory, as {"paper_hash": the request's paper_hash, "review_evidence": {"tex_sha256": the observed TeX digest, "pdf_sha256": the observed PDF digest or null if no PDF was requested, "figure_sha256": [observed figure digests in request order]}, "guide_review": {"verdict": "pass|fail", "violations": [{"rule": "R7", "owner": "author|illustrator", "where": "section, paragraph, caption or figure id", "quote": "the offending text, or what the figure shows", "fix": "what would satisfy the rule", "severity": "blocking|minor", "basis": "revision|error|missed"}], "figures": [{"figure_id": "...", "verdict": "yes|partly|no", "violations": [{"rule": "...", "owner": "author|illustrator", "where": "...", "quote": "...", "fix": "...", "severity": "blocking|minor", "basis": "revision|error|missed"}]}], "prior_checks": [{"id": "P1", "status": "fixed|unfixed", "severity": "blocking|minor", "replacement": "the exact change, for a finding with rounds_open of 2 or more that is still unfixed"}], "presentation": {"first_reading": [{"test": "G1", "passed": true, "what_i_could_say": "..."}], "writing": {"W1": 0, "W2": 0, "W3": 0, "W4": 0, "W5": 0, "W6": 0, "W7": 0, "W8": 0, "W9": 0}, "figures": [{"figure_id": "...", "scores": {"F1": 0, "F2": 0, "F3": 0, "F4": 0, "F5": 0, "F6": 0, "F7": 0, "F8": 0, "F9": 0}}], "set": {"F10": 0}}}}, and say in your summary that you wrote it. The verdict is pass when no blocking violation remains: no new blocking violation and no previous finding left unfixed and blocking. A figure's verdict is yes when none of its violations is blocking. Name every violation you find, each once, under the rule it breaks; a fail with no named violation clears nothing for anyone."#;

/// OWNER DECISION 2026-12-03: the paper gate judges the paper's quality. The
/// mock review of the owner's writing guide (R13, R14, section 10), run by
/// src/reporting/document_reviews/referee_review.js: two referees and a
/// meta-reviewer beside the writing-guide reviewer above.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: the gate scored a
/// three-page, 750-word manuscript at 83 against a threshold of 80 while the
/// evidence catalog held 291 verified runs and the venue allows eight pages;
/// the one independent reviewer was told not to score the science.
pub(crate) const GATEKEEPER_REFEREE_CLAUSE: &str = r#"

MOCK REFEREE REVIEW (MANDATORY FOR THIS REVIEW). You are one of the independent referees the owner's writing guide asks for before submission (R13, R14, section 10). You did not see this paper being written; judge it as a referee of the venue it names would. Your role plan's planner_metadata.referee_review_request names the rendered paper (paper_tex_path, paper_pdf_path when it was built, paper_json_path, figure_images), the venue with its length limit and required sections, the cycle's evidence catalog (evidence_catalog_path: every verified run the cycle holds, with its artifact paths) and your angle. Another referee has the other angle and a third reviewer reads the paper against the writing guide, so stay on yours.

{angle}

HOW TO REVIEW.
1. Read the PDF end to end (the .tex when no PDF was built) and open every figure. Judge what is printed.
2. Read the evidence catalog, and open the artifacts the paper's headline claims rest on.
3. Measure the paper against its venue: the pages it uses against the length the venue allows, the sections the venue requires, and the evaluation the venue's accepted papers report (target_venue in paper_json_path records what was read).
4. Return a summary (two to four sentences: what the paper claims and what it shows), its strengths, its weaknesses ranked most serious first, then MUST, SHOULD and COULD, a score from 1 to 10 on the venue's scale where 6 is the acceptance threshold, your confidence from 1 to 5, and a recommendation: accept, weak_accept, weak_reject or reject.

MUST is what you would require before acceptance and the writers can do with what the cycle already holds: a claim stated beyond its evidence (the fix is the claim at the strength the verified runs support); a headline number that does not recompute from its data file; a comparison, baseline, ablation, statistic or uncertainty the venue's readers expect that can be computed or reported from runs already in the evidence catalog and is absent from the paper; verified strong runs in the catalog that bear on the claim and are unused while the paper is well short of the venue's length; prior work the claim has to be positioned against that is uncited or misdescribed; a method or protocol described too thinly to reproduce; a result the figures do not show. Each MUST names where it is, the evidence (the file, row or passage you checked), the fix, and whether the author or the illustrator makes it. Name at most eight, the ones you would defend to the editor: a second referee reading the same render should name the same ones.

THE BYLINE (OWNER DECISION 2026-12-04). The owner enters author names, affiliations and order at submission. The title block prints "Author names and affiliations are entered at submission" in a venue that reviews with names, and "Anonymous" in one that does not. Neither is a violation, a placeholder or a finding, and no finding asks for names. THE HARNESS'S REPOSITORY ADDRESS (OWNER DECISION 2026-12-04). This harness writes papers as research outputs; it does not submit them to a venue, and submitting them would breach research ethics. The AI-use statement prints https://github.com/TaewiKim/autoresearchlab in every copy, and a venue's anonymity policy does not apply to it: no finding asks to remove, mask or withhold it, and none treats it as identifying the authors. A MUST never orders a new experiment. Owner decision 2026-12-02: the paper states its claims at the strength in hand, and whether more runs happen is the director's decision through the experiment-request ledger. What only new data could settle goes in experiment_gaps with what it would settle, and no writer is asked for it. Score the paper as it is, gaps included, as a referee of the venue would: a paper that argues a narrow result well is still a paper with a narrow result, and its score and recommendation say so. Owner decision 2026-12-04: on the novelty angle the referee also says whether the result meets the venue's bar for significance (venue_significance, below); a result under that bar holds the paper, and the harness sends the referee's proposed extensions to the lab director as a request to extend the experiments.

SHOULD and COULD are improvements a referee would suggest. They do not hold the paper. They go to the writers beside the findings of the round, to make or to leave, so write each one so that a writer can act on it without this review, and name whether the author or the illustrator would make it. Do not repeat as a suggestion what the paper already does.

CHECK THE PREVIOUS REVIEW FIRST. The request's previous_musts, when present, are the MUST findings the last review of your angle left open, each with an id. Check each against this render and return it in prior_checks as {"id": "P2", "status": "fixed|unfixed"}: fixed when the problem is no longer in the paper, however the writers resolved it, or when the passage is gone; unfixed only when the same problem is still printed. Do not repeat a previous finding as a new MUST. When the request names a previous_review_lane, this paper has already been refereed on your angle and revised to that review: a new MUST is then a problem the revision introduced, or one you would reject the paper for whoever had read it before. A judgement the previous referee let stand is not reopened as a MUST; it can be a SHOULD. MEASURED ON cycle-a-20260919, 2026-12-02/03: forty reviews of one paper in ten hours each named 35 to 85 new findings, and no revision could pass.

Use the request's snapshot paths: they are the bytes this review is bound to. Measure the SHA-256 of the .tex (and the PDF) you read. If a digest differs from the request or a file is unreadable, say so in your summary and write no review file.

Your response schema has no slot for this, so WRITE it to referee-review.json in this lane directory, as {"paper_hash": the request's paper_hash, "angle": the request's angle, "review_evidence": {"tex_sha256": the observed TeX digest, "pdf_sha256": the observed PDF digest or null}, "referee_review": {"summary": "...", "strengths": ["..."], "weaknesses": ["most serious first"], "must": [{"where": "section, paragraph, table or figure id", "issue": "what is wrong", "evidence": "the file, row or passage you checked", "fix": "what the writers change", "owner": "author|illustrator", "criterion": "A1 to A8 when the finding is a dimension of the case for the claim, else omit"}], "should": [{"text": "...", "owner": "author|illustrator"}], "could": [{"text": "...", "owner": "author|illustrator"}], "experiment_gaps": [{"gap": "what the paper cannot show with the data in hand", "would_settle": "the run that would settle it", "criterion": "novelty angle only: the A dimension only this data would raise, or omit"}], "criteria": {"novelty angle only": "A1 to A8, each 1 to 5"}, "venue_significance": {"novelty angle only; verdict": "meets|below", "basis": "what the venue asks of a result's significance and how this result compares, in one or two sentences", "comparators": [{"paper": "a paper the venue accepted on the nearest topic", "evaluation": "the reach of its evaluation: tasks, benchmarks, systems, simulated or physical"}], "shortfall": "when below: what the result lacks, stated as reach, not as wording", "extensions": [{"experiment": "when below: an extension of the experiments that would bring the result to the bar, most effective first", "establishes": "what it would establish", "meets_bar_if": "the outcome that would meet the bar", "does_not_if": "the outcome that would not"}], "gap": "when below: near|far", "fits_venue": {"name": "when below: a venue whose accepted papers on the nearest topic report the reach this result has", "why": "the papers and the reach that show it"}, "level": "when meets: matched|too_low", "higher_venue": {"name": "when too_low: the clearly more selective venue whose bar the result also meets", "why": "its accepted papers on the nearest topic and the reach they report"}}, "venue_criteria": [{"criterion": "as the venue names it", "scale": "as the venue states it", "score": 0, "why": "..."}], "score_levers": [{"change": "...", "raises": "A4 or the overall score", "kind": "framing|evidence_in_hand|new_data"}], "recomputed": [{"claim": "the number as printed", "source": "the data file", "paper_value": "...", "recomputed_value": "...", "agrees": true}], "prior_checks": [{"id": "P1", "status": "fixed|unfixed"}], "score": 6, "confidence": 4, "recommendation": "accept|weak_accept|weak_reject|reject"}}, and say in your summary that you wrote it. A review with no file clears nothing for anyone."#;

pub(crate) const REFEREE_NOVELTY_ANGLE: &str = "YOUR ANGLE: NOVELTY AND SIGNIFICANCE. Is the contribution new against the published record, and does it matter to this venue's readers? Find the closest prior work: read the paper's own references and the cycle's literature records, and search the recent literature where the claim's novelty depends on it. Say what a reader learns that they did not know; whether the claim is stated as a property with an experiment that separates it from the alternatives (R22); whether the related work positions the claim against the closest work accurately; and whether the paper's scope and depth are what this venue publishes -- compare its length, its number of experiments and the breadth of its evaluation with the venue's limit and its accepted papers. Leave `recomputed` empty: the other referee recomputes the numbers.\n\nJUDGE THE CASE THE PAPER MAKES FOR ITS CLAIM (OWNER DECISION 2026-12-04; {standard} section 3.1 - read it). The same result is judged new and important, or narrow and incremental, by how the paper defines its problem, states what the result changes, and brings its reader to agree. You are that reader: record whether you were brought to agree, and where you stopped agreeing. Score A1 to A8 from 1 to 5 as the standard's table defines the levels, on what is printed: A1 the field's problem (can you state, from the first three sentences of the abstract and the first paragraph of the introduction, whose practice or belief this bears on, in the field's words?), A2 the gap shown before the contribution, on grounds you can check without trusting the authors, A3 one claim, the same in abstract, introduction, results and discussion, A4 the stakes in the field's currency and a named reader who decides differently, A5 evidence in the order of a sceptical reader's doubts, A6 rival explanations named and eliminated, A7 reach beyond the cases tested, A8 what a reader does next. Return them in criteria. For every score under 4 decide what would raise it. When the writers can raise it with what the cycle holds or the published record shows - restating the problem as the field's, a count of the published work that follows the practice, the magnitude set against improvements the field reports, a rival explanation tested with runs in the evidence catalog, the protocol a reader would adopt - it is a MUST with its criterion, the passage that decided the score in evidence, and in fix the change, specific enough that the author can make it without guessing what you saw. When only new data would raise it, it goes in experiment_gaps with its criterion and holds nothing. Never ask for a claim beyond the evidence: the case is made with what was measured.\n\nSCORE THE PAPER AS ITS VENUE'S REVIEWERS ARE TOLD TO. The request's venue.review_criteria records what the venue asks its reviewers to score, when the author read it; read the venue's reviewer guidelines or review form yourself (search for them from the venue's site) and return each criterion with its scale, your score and one sentence of why in venue_criteria. Then say in score_levers what would change your overall score, most effective first: each with the change, the criterion or score it raises, and its kind - framing (the same evidence, argued differently), evidence_in_hand (runs or records the cycle holds and the paper does not use) or new_data. MEASURED ON cycle-a-20260919, 2026-12-04: sixteen reviews on this angle gave 5 of 10 with practical significance as the reason and named no change that would raise it; the introduction opened on the measured number and nowhere said whose practice the result bears on.\n\nJUDGE THE RESULT AGAINST THE VENUE'S BAR FOR SIGNIFICANCE, APART FROM THE CASE (OWNER DECISION 2026-12-04). A1 to A8 score how well the paper argues for the result it has. They do not say whether that result is large enough for this venue, and a case that is made does not make it so. Decide that as the venue's reviewers would: by what the venue asks them to score for significance, interest or impact (venue_criteria), and by the reach of the evaluations in papers the venue accepted on the nearest topics - how many tasks, benchmarks, systems and settings, simulated or physical. Name at least two such papers with the reach of their evaluation in comparators; when the paper's kind of contribution differs from theirs, say what reach this venue has accepted for that kind. Return venue_significance with verdict meets or below, the basis in one or two sentences, the comparators, and when below the shortfall and up to three extensions of the experiments that would bring the result to the bar, most effective first, each with what it would establish, the outcome that would meet the bar and the outcome that would not. When the verdict is below, your score is under the venue's acceptance threshold and your recommendation is weak_reject or reject, whatever A1 to A8 are; and nothing of it is a MUST, a SHOULD or a COULD: wording does not raise it, the paper is held on it, and the harness sends your extensions to the lab director as a request to extend the experiments. The extensions are proposals; the design stays the director's. When below, also say how far (OWNER DECISION 2026-12-04: a result far below the venue means the venue was set wrong, and the paper is retargeted rather than extended without end): gap near when one round of the extensions you name, run with what the programme has - simulation, released benchmarks and datasets, its compute - would bring the result to the bar; gap far when it would take several rounds, means the programme does not have (physical robots, data it cannot obtain), or a different result. A near gap gets one round of extension for this venue; a far gap, or a reject, sends the paper to another venue at once. So name in fits_venue a venue whose accepted papers on the nearest topic report the reach this result has as it stands, with the papers that show it: not the easiest venue, the one this result meets. The venue is not to be set below the result either: when the verdict is meets, say level too_low when a clearly more selective venue on the nearest topic has accepted papers whose reach this result matches, and name it in higher_venue with those papers; otherwise level matched. A result that is good for the venue does not make the venue too low; a named, more selective venue that publishes this reach does, and the paper is then sent up to it. Do not lower the bar because the paper states its scope honestly, and do not raise it above what the venue has accepted. A review without this verdict is not a review on this angle, and the render is read again. MEASURED ON cycle-a-20260919, 2026-12-04: review 2477 wrote that the empirical reach was narrow for the venue - one synthetic bank, one simulated task, six anchors, one friction setting - set the paper beside accepted policy papers with 12 tasks in four benchmarks and with 72 simulated and four physical tasks, scored the venue's own value criterion 3 of 4, and returned 6 of 10, weak_accept, with A1 to A8 all at 4; its two experiment gaps held nothing, and the paper stood three blockers from passing its gate on wording and one figure.";

pub(crate) const REFEREE_EXPERIMENTS_ANGLE: &str = "YOUR ANGLE: EXPERIMENTS AND STATISTICS. Do the experiments support the claims as stated? Recompute a sample of the headline numbers from their data files -- at least three of the numbers in the abstract and the results; numbers_manifest in paper_json_path names each number's source artifact -- and report each in `recomputed` with the value printed and the value you computed. Check the design: the comparison is paired or controlled as claimed; the unit of analysis and the n are stated and right; uncertainty is reported with its method (interval or test); multiple comparisons and selection among runs are accounted for; the baselines and ablations are the ones the claim needs; and the evidence catalog holds no verified run that contradicts the claim or that the paper should have reported.";

pub(crate) const GATEKEEPER_REFEREE_META_CLAUSE: &str = r#"

MOCK REVIEW META-REVIEW (MANDATORY FOR THIS REVIEW). You are the meta-reviewer the owner's writing guide asks for (section 10): a referee's MUST holds the paper only when it is true. Your role plan's planner_metadata.referee_review_request lists the MUST findings (musts, each with an id, the referee's angle, where, issue, evidence and fix), the rendered paper they were made about (paper_tex_path, paper_pdf_path, paper_json_path, figure_images), the referees' own review files (review_files) and the cycle's evidence catalog (evidence_catalog_path).

For each MUST, open the passage of the paper and the source or data file it names, and decide:
- confirmed: the problem is in the paper as described, and the fix is one the writers can make with what the cycle already holds;
- partly: part of it holds; say which part in note, and that part holds the paper;
- not_confirmed: the paper already does what the finding asks, the finding misreads the paper or the data, or it could only be met by a new experiment (owner decision 2026-12-02: the paper states its claims at the strength in hand; runs are the director's decision).

Do not add findings of your own and do not review the paper again: the referees did that. Measure the SHA-256 of the .tex you read.

Your response schema has no slot for this, so WRITE it to referee-meta-review.json in this lane directory, as {"paper_hash": the request's paper_hash, "review_evidence": {"tex_sha256": the observed TeX digest}, "meta_review": {"checks": [{"id": "N1", "status": "confirmed|partly|not_confirmed", "note": "what you opened and what it shows"}]}}, with one check for every id in musts, and say in your summary that you wrote it. A MUST you leave out stays open."#;

/// The review of the paper's concept figure, by a reviewer who does nothing
/// else (src/reporting/document_reviews/referee_review.js, the third angle;
/// docs/presentation-standard.md section 4.3).
///
/// OWNER DECISION 2026-12-04: the figure that explains the paper's concept and
/// novelty is reviewed separately.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: presentation review 2441
/// passed Figure 1 with F8 at 5 of 5. Panel 1a was a render of the task with
/// three name labels beside two small arrow plots; the angle the paper is about
/// and the cut that recodes it were drawn nowhere.
pub(crate) const GATEKEEPER_CONCEPT_FIGURE_CLAUSE: &str = r#"

CONCEPT FIGURE REVIEW (MANDATORY FOR THIS REVIEW; OWNER DECISION 2026-12-04). You review one thing: the picture that tells a reader, before any result, what this paper's idea is and what is new about it. It is usually the first panel of Figure 1, sometimes a whole figure. Other reviewers read the paper against the writing guide, score the presentation of every figure and referee the science. None of that is yours: do not review the prose, the statistics or the result panels. Your role plan's planner_metadata.referee_review_request names the rendered paper (paper_pdf_path when it was built, paper_tex_path, paper_json_path) and its figure files (figure_images). The bar is section 4.3 of {standard}: read that section, and sections 0 and 4, before you look at anything.

HOW TO REVIEW, IN THIS ORDER. The order is the measurement.
1. FIRST LOOK, BEFORE YOU READ ANY OF THE PAPER. Open the image file of Figure 1 and look at it at its printed size, without its caption, without the PDF and without the .tex. Write in first_look, in your own words: system (what system, task or object this is); idea (what the paper does or changes, and what follows from it); novelty (what is new about that, against what a reader would have expected or what was done before); unclear (every mark you could not interpret). Write "cannot tell" where the picture does not say. Do not change first_look after this step.
2. Read the title, the abstract and the introduction. Write paper_idea (the idea as the paper claims it) and paper_novelty (what the paper says is new, against what the field assumed or the closest prior work did), each in one or two sentences. If the text itself never states one of them in a form that could be drawn, that is a finding for the author.
3. Name the concept figure in concept_figure: the figure and panel or panels meant to carry the idea, for example "Figure 1a". Look at every figure before you write "none"; a paper with none is under the bar on every criterion.
4. Compare first_look with paper_idea and paper_novelty. Then read the caption, and look again at 100% and at an enlarged crop of the concept figure. Score C1 to C8 of section 4.3 from 1 to 5, where 4 is the bar. Score what is drawn. An idea that reaches the reader only through the caption, a panel title or a printed sentence is not in the picture. A render or photograph of the system with name labels shows the system and is a 3 at most on C1 and a 2 at most on C2 and C3, however well it is made. Whoever drew a figure scores it kindly and so does a reviewer who has already read the paper: where first_look says "cannot tell", C1, C2 or C3 is under the bar.
5. For every criterion under 4, write a MUST: criterion; where (figure and panel); issue (what a reader cannot see or cannot follow); evidence (what is drawn there now: the marks you saw); fix (what the picture has to make visible: the quantity drawn where it lives, the contrast with what was assumed, the missing link of the mechanism, the element that should carry the weight); owner. Say what must become visible and never how to draw it: no layout, palette, typeface or style, and no example to imitate. The illustrator designs it, and the standard supplies no look. The owner is the illustrator, or the author when the fix is a sentence the text lacks or a caption. A fix asks only for what the implementation and the data in hand can show, true to their geometry and values (C7), and never for a new experiment. Name at most six.
6. SHOULD and COULD are improvements you would suggest and do not require; they go to the writers beside the findings, to make or to leave.

CHECK THE PREVIOUS REVIEW FIRST. The request's previous_musts, when present, are the findings the last concept-figure review left open, each with an id. Do step 1 before you read them. Then check each against this render and return it in prior_checks as {"id": "P2", "status": "fixed|unfixed"}: fixed when the picture now shows it, however the illustrator did it; unfixed only when the same thing is still missing. Do not repeat a previous finding as a new MUST. A new MUST on a figure that was redrawn to the last review is something the redraw introduced, or a criterion still under the bar that no earlier finding named.

A review that gives every criterion the bar without saying in first_look what the picture told a reader who had not read the paper is not a review.

Use the request's snapshot paths: they are the bytes this review is bound to. Measure the SHA-256 of the .tex (and the PDF). If a digest differs from the request or a file is unreadable, say so in your summary and write no review file.

Your response schema has no slot for this, so WRITE it to referee-review.json in this lane directory, as {"paper_hash": the request's paper_hash, "angle": "concept_figure", "review_evidence": {"tex_sha256": the observed TeX digest, "pdf_sha256": the observed PDF digest or null}, "referee_review": {"summary": "two or three sentences: what the concept figure shows a new reader and what it does not", "first_look": {"system": "...", "idea": "...", "novelty": "...", "unclear": ["..."]}, "paper_idea": "...", "paper_novelty": "...", "concept_figure": "Figure 1a|none", "criteria": {"C1": 3, "C2": 2, "C3": 3, "C4": 3, "C5": 4, "C6": 4, "C7": 5, "C8": 4}, "must": [{"criterion": "C2", "where": "Figure 1a", "issue": "what a reader cannot see", "evidence": "what is drawn there now", "fix": "what the picture has to make visible", "owner": "illustrator|author"}], "should": [{"text": "...", "owner": "illustrator|author"}], "could": [{"text": "...", "owner": "illustrator|author"}], "prior_checks": [{"id": "P1", "status": "fixed|unfixed"}]}}, and say in your summary that you wrote it. A review with no file clears nothing for anyone."#;

/// The referee's task for its angle, selected by the action's target rubric.
pub(crate) fn referee_review_clause(target_rubric: &str) -> Option<String> {
    match target_rubric {
        "concept_figure" => Some(GATEKEEPER_CONCEPT_FIGURE_CLAUSE.replace("{standard}", PRESENTATION_STANDARD_PATH)),
        "referee_novelty" => Some(
            GATEKEEPER_REFEREE_CLAUSE.replace("{angle}", REFEREE_NOVELTY_ANGLE).replace("{standard}", PRESENTATION_STANDARD_PATH),
        ),
        "referee_experiments" => Some(GATEKEEPER_REFEREE_CLAUSE.replace("{angle}", REFEREE_EXPERIMENTS_ANGLE)),
        "referee_meta" => Some(GATEKEEPER_REFEREE_META_CLAUSE.to_string()),
        _ => None,
    }
}

pub(crate) const GATEKEEPER_FIGURE_VERIFICATION_CLAUSE: &str = "\n\nFIGURE VERIFICATION (MANDATORY FOR THIS REVIEW). You are not scoring the manuscript here. For each figure named in the role plan, OPEN the image and read every assertion it makes in pixels - panel titles, annotations, reference lines, axis ranges, and the relative position of marks - then open every pinned source table and check each assertion against the numbers. Two shapes of error have reached a manuscript in this project and you are looking for both: a panel title that the panel's own marks refute, such as naming two arms as clearing a threshold the same chart draws four bars past; and an offset that separates values the artifact records as EQUAL, such as adding plus and minus a constant to two measurements of zero on an axis zoomed to a tenth of a unit, in the figure whose claim is that they coincide.\n\nAn assertion the artifact does not support is a discrepancy even when the caption is correct, because a reader takes the drawing as the finding. A figure you could not open is not verified. Report per figure:\n{\"figure_id\": \"...\", \"verified\": true|false, \"checked_against\": \"artifact paths and the columns you read\", \"checked_sources\": [\"original source_tables paths corresponding to the pinned tables you checked\"], \"on_image_assertions\": [\"each claim the image makes\"], \"discrepancies\": [\"each assertion the artifact does not support\"]}\n\n`verified` is true only when every on-image assertion is supported. Leaving `checked_against` empty makes the verdict an opinion and it will not clear the figure.";

pub(crate) const ABSTRACT_SCREENING_POLICY: &str = "\n\nLITERATURE SCREENING POLICY (MANDATORY, UNIVERSAL). For any literature search, create a pending abstract-review queue before admission. The lane that ran the search -- a scout, or a gatekeeper checking prior art -- must read the FULL abstract of each candidate it relies on and emit review JSON matching `queue.review_contract`, then finalize with `--finalize-review-dir <lane_dir> --reviews-file <file>`. Only a review with exact objective and abstract hashes, route-relevant evidence, and sufficient quality may enter a hypothesis or graph. Missing abstract, missing review, hash mismatch, or failed quality remains pending or excluded. Never refill a minimum paper count and never use a legacy title-only corpus. Keep recent (<=3 years) work in a separate track from established cited/verified venue-impact work. Older Scout or Chronicle instructions defer to this policy.";

pub(crate) const RESEARCH_API_POLICY: &str = "\n\nRESEARCH API POLICY (MANDATORY, UNIVERSAL). Direct model API calls are permitted only through `drivers/analysis/research_llm.py` using exactly model `gpt-6-luna`; do not call a provider SDK, endpoint, or alternate model directly, and do not fall back to another provider or model. Codex CLI work uses the ChatGPT subscription login and must not consume provider API credentials.";

fn compact_search_journal_for_prompt(mut journal: Value) -> Value {
    let Some(rounds) = journal
        .get_mut("search_rounds")
        .and_then(Value::as_array_mut)
    else {
        return journal;
    };
    const MAX_RESUME_ROUNDS: usize = 12;
    if rounds.len() > MAX_RESUME_ROUNDS {
        let omitted = rounds.len() - MAX_RESUME_ROUNDS;
        rounds.drain(0..omitted);
        if let Some(object) = journal.as_object_mut() {
            object.insert("prompt_resume_rounds_omitted".to_string(), json!(omitted));
        }
    }
    journal
}

fn scout_search_journal_candidates(contract: &LaneContract) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(output_dir) = contract
        .output_artifact
        .as_ref()
        .and_then(|path| path.parent())
    {
        paths.push(output_dir.join("search-agent-journal.json"));
    }
    if let Some(lane_dir) = contract.task_file.parent() {
        let candidate = lane_dir.join("search-agent-journal.json");
        if !paths.contains(&candidate) {
            paths.push(candidate);
        }
    }
    paths
}

fn attach_scout_search_journal(mut role_plan: Value, contract: &LaneContract) -> Value {
    if contract.role != "scout" {
        return role_plan;
    }
    let loaded = scout_search_journal_candidates(contract)
        .into_iter()
        .find_map(|path| {
            let metadata = fs::metadata(&path).ok()?;
            if metadata.len() > 512 * 1024 {
                return None;
            }
            let value: Value = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
            Some((path, compact_search_journal_for_prompt(value)))
        });
    let Some((path, journal)) = loaded else {
        return role_plan;
    };
    if !role_plan.is_object() {
        role_plan = json!({});
    }
    role_plan["search_agent_journal_resume_path"] = json!(path);
    role_plan["search_agent_journal_resume"] = journal;
    role_plan
}

fn native_scout_abstract_review_protocol(
    contract: &LaneContract,
    role_plan: Option<&Value>,
) -> String {
    let action_type = role_plan
        .and_then(|plan| plan.get("action_type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if contract.role != "scout"
        || matches!(
            action_type,
            "data_acquisition_followup" | "reasoning_data_scout" | crate::labdirector::SOTA_DEEP_READ_ACTION
        )
    {
        return String::new();
    }
    let lane_dir = contract.task_file.parent().unwrap_or(&contract.cwd);
    let output_dir = contract
        .output_artifact
        .as_ref()
        .and_then(|path| path.parent())
        .unwrap_or(lane_dir);
    let role_plan_path = lane_dir.join("role-plan.json");
    let queue_path = output_dir.join("abstract-review-queue.json");
    let reviews_path = output_dir.join("abstract-reviews.json");
    let journal_path = output_dir.join("search-agent-journal.json");
    let synthesis_path = output_dir.join("search-agent-synthesis.json");
    let probe_args = json!([
        "drivers/literature/search.py",
        "--query",
        "<one inquiry query from the journal>",
        "--output-dir",
        output_dir,
        "--role-plan-file",
        role_plan_path
    ]);
    let import_args = json!([
        "drivers/literature/search.py",
        "--import-candidates-file",
        "<one authored batch JSON>",
        "--output-dir",
        output_dir,
        "--role-plan-file",
        role_plan_path
    ]);
    let citation_args = json!([
        "drivers/literature/search.py",
        "--citations-of",
        "<parent paper DOI>",
        "--direction",
        "references|citations",
        "--output-dir",
        output_dir,
        "--role-plan-file",
        role_plan_path
    ]);
    // MEASURED 2026-11-26: directors 2186-2193 waited six hours for "an
    // authorized custodian" to supply the methods of arXiv:2611.19709v1, and
    // Scout 857, sent for it, checked only the local cache: this protocol named
    // abstracts alone, and `--fulltext` was told only to SOTA deep-read scouts.
    let fulltext_args = json!(["drivers/literature/search.py", "--fulltext", "<arXiv id>"]);
    let finalize_args = json!([
        "drivers/literature/search.py",
        "--finalize-review-dir",
        output_dir,
        "--reviews-file",
        reviews_path,
        "--role-plan-file",
        role_plan_path,
    ]);
    let recovery_source = role_plan
        .and_then(|plan| plan.get("literature_review_source_dir"))
        .and_then(Value::as_str)
        .or_else(|| {
            role_plan
                .and_then(|plan| plan.get("planner_metadata"))
                .and_then(|metadata| metadata.get("literature_review_source_dir"))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            role_plan
                .and_then(|plan| plan.get("planner_metadata"))
                .and_then(|metadata| metadata.get("review_action"))
                .and_then(|action| action.get("literature_review_source_dir"))
                .and_then(Value::as_str)
        });
    let recovery_clause = recovery_source
        .map(|source| {
            if action_type == "abstract_review_followup" {
                format!(
                    "RECOVERY OVERRIDE: This is an abstract-review recovery, not a new search. Reuse the saved literature-candidates.json, abstract-review-queue.json, literature-screening-audit.json, abstract-reviews.json, papers.json and reviewed-literature-result.json from {source}. Copy available named artifacts into {} if the current lane has no queue, preserve their manifest and accepted papers, and verify the objective matches this task. Then review only unresolved queue items and finalize below; do not re-run retrieval or re-review already accepted abstracts. If the corpus has only quarantined records, resolve specifically documented missing abstract/quality metadata or record exclusion.\n",
                    output_dir.display()
                )
            } else {
                format!(
                    "ADAPTIVE SEARCH RECOVERY: Resume the original reviewed corpus at {source} without changing `search_agent_contract.research_problem`, hypothesis IDs, or facet IDs. Copy the available search-agent-journal.json, search-agent-synthesis.json, search-agent-assessment.json, literature-candidates.json, retrieval receipts, abstract-review-queue.json, abstract-reviews.json, papers.json, literature-screening-audit.json and reviewed-literature-result.json into {} when this is a distinct lane. Preserve all completed rounds and accepted reviews. Read the saved assessment gaps and run the next gap-specific durable inquiries; do not rerun the full query list or re-review accepted abstracts. RESUMING MEANS SEARCHING: append at least one NEW journal round from a real retrieval before returning, and keep going while the budget allows. Copying the artifacts and re-validating them is not a resumption and the lane is wasted. Start a backward- or forward-citation round only from a paper already accepted in the journal. Before returning, write the synthesis file's claim_paper_links, closest_prior_art, coverage_gaps, unanswered_questions and saturation for the evidence you do hold, even when the search stays incomplete.\n",
                    output_dir.display()
                )
            }
        })
        .unwrap_or_default();
    format!(
        "\n\nNATIVE LITERATURE SCOUT EXECUTION — ADAPTIVE SEARCH AGENT:\n{recovery_clause}\n1. Read the current lane role plan at {} and obey `search_agent_contract`. Its research problem, named hypotheses, and required field facets define scope; facets must come from this objective or its planning context, never from a global domain template. Replace any `pending_scope_definition` facet with agent-authored objective-specific fields before claiming coverage. If a fallback lane has no role-plan.json, create it with the exact research objective from Task and the same contract shape; do not invent a different objective.\n2. Create or resume {} before retrieval. Preserve prior rounds on retries. Each round records round_id, inquiry_intent, hypothesis_ids, facet_ids, question, reason, query, source, parent_paper_ids, result_ids, reading_decisions, and evidence_accepted_ids. The journal's research_problem is search_agent_contract.research_problem copied verbatim, unless search_agent_contract.research_problem_source is objective_text: then it is the ONE question this search answers, stated in a sentence. Put any narrower working question in a separate working_question field. Each round's source is ONE string naming one source, so a query sent to several indexes is one round per index, and a backward- or forward-citation round's source names the citation or reference source it used (for example \"opencitations citation graph\"). The validator rejects a restated problem or a list of sources whatever the round found. Start with two independently motivated inquiries, then change the next query only after reading what the previous round established, contradicted, or left unresolved.\n3. Run one durable inquiry at a time using the interpreter in RESEARCHLAB_PYTHON (or python3 if unset) with argv shaped like {}. This merges candidates, retrieval receipts, and reusable reviews into the same lane directory. For primary or citation-graph candidates authored outside the probe driver, write one batch JSON containing query, sources, and papers, then import it with argv shaped like {}. For a backward- or forward-citation inquiry from a parent paper that has a DOI, run argv shaped like {} with `--direction references` for backward and `--direction citations` for forward; it resolves the parent's citation links through a citation index, fetches each neighbour's registry record, and records the receipt like a query probe, so name that parent in parent_paper_ids. To fetch a known paper by name, use the probe argv with `--title \"<exact title>\"` (repeatable; or `--arxiv-id`/`--doi`) in place of `--query`: it resolves each through arXiv, Semantic Scholar, OpenAlex and Crossref into the same review queue and reports matched/ambiguous/not_found per title; `--sources semanticscholar` (comma list) narrows a `--query` probe, and a citation parent may be an arXiv ID. To read past an abstract -- a paper's method, ablation, tables, appendix, or the methods excerpt the plan asks for -- fetch its full text with argv shaped like {} (arXiv IDs, version allowed; repeatable). Each result gives text_path (headings '## <number> <title>'), its sections and table labels, and fulltext_source {{url, sha256}}: quote the section or table you read and cite that path and hash as its provenance. Never report a paper's text as unavailable, or wait for someone to supply it, before this fetch has run; record its outcome as a journal round. A refused lookup is recorded with its source and throttle status; record it as a journal round too. Never run an unrecorded lookup. Read the FULL abstract from a primary or trusted scholarly source before accepting any candidate. Bind every accepted paper ID to a named hypothesis and objective-specific facet and record quoted study/task, method, outcome, and limitation evidence. A result ID without that reading decision is screened discovery, not evidence.\n4. The adaptive sequence must include the closest procedure-level prior art, at least one backward-citation inquiry from a relevant parent, at least one forward-citation inquiry, and an adversarial inquiry designed to refute or absorb the proposed novelty. Parent/citation inquiries must name the parent paper IDs and provenance. A failed inquiry is still a journal round and must drive a reasoned pivot; never replace it with generic corpus filling.\n5. Inspect {} after each durable inquiry. Each probe/import updates the queue in place; DO NOT rerun a final batch over the full query list. An existing pending_review queue requires semantic review, not another batch search. Read each queued FULL abstract and write {} according to queue.review_contract. Copy the supplied context_hash, objective_hash, paper_id and abstract_sha256. Missing abstracts, weak route relevance, and malformed or unverified records remain pending/excluded.\n6. EXECUTE the same interpreter with argv {} to finalize WITHOUT repeated retrieval. Inspect papers.json and the screening audit. If validation reports a malformed review, repair the review against the original abstract and finalize again; do not silently admit it. Finalization proves screening integrity only; FINALIZATION ALONE DOES NOT MEAN SEARCH COMPLETE.\n7. Write {} with claim_paper_links, closest_prior_art, coverage_gaps, unanswered_questions, saturation.termination_reason, and next_search_decisions. Coverage is qualitative: every required inquiry intent and field facet needs screened evidence or an explicit unresolved gap. Write each unanswered question and coverage gap as an object {{\"question\": \"...\", \"kind\": \"literature|experiment|host_capability|literature_exhausted\", \"reason\": \"...\", \"searched_in_round_ids\": []}}: `literature` = a further search could answer it (it blocks completion and needs a next_search_decision); `experiment` = only running the study can answer it, and `host_capability` = it is about this machine or its instruments (both say in reason what will answer it); `literature_exhausted` = you searched for it and the literature does not contain it -- name at least two round_ids of this journal that looked. Only `literature` items keep the search open; the others go to the LabDirector. Never label a question you have not searched for `literature_exhausted`. Paper counts, query counts, source counts, and a successful finalize command never establish saturation. If the contract remains incomplete, return status=insufficient_corpus and preserve the next search decisions instead of claiming completion.\n8. Preserve the finalized result.json as reviewed-literature-result.json before returning because the lane runtime writes its execution envelope to result.json. Return compact JSON containing status, evidence_ready, search_complete, journal_path, synthesis_path, papers_path and reviewed_literature_result_path. `search_complete` may be true only when the journal and synthesis satisfy the contract; never claim pending candidates are admitted evidence.\n",
        role_plan_path.display(), journal_path.display(), probe_args, import_args,
        citation_args, fulltext_args, queue_path.display(), reviews_path.display(), finalize_args,
        synthesis_path.display(),
    )
}

pub(crate) const AUTHOR_OUTPUT_CONTRACT: &str = "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"target_venue\": {\"standard\": {\"acceptance_rate\": \"the rate the venue itself publishes, as a fraction or a percent\", \"source_url\": \"where you read it\", \"checked_on\": \"ISO date\", \"evaluation_norm\": {\"described\": \"what this venue's OWN recent papers evaluate on - scenes, resolution, sample counts, scale\", \"papers_read\": [{\"title\": \"...\", \"doi\": \"...\", \"what_it_evaluated_on\": \"...\"}]}, \"accepts_contribution_types\": [\"method|benchmark|evaluation|negative_result\"]}, \"name\": \"the journal or conference this manuscript is written FOR\", \"why_this_venue\": \"what about the result fits this venue's scope, in one sentence\", \"guidelines_url\": \"the venue's own current author guidelines that you READ\", \"checked_on\": \"ISO date you read them\", \"format\": {\"anonymity\": \"double-anonymous|single-blind|open|as stated by the venue\", \"length_limit\": \"as stated\", \"body_page_limit\": \"an integer: the pages the venue allows the body of the submission this manuscript follows, references excluded where the call excludes them (the paper review compiles the paper and holds a body that ends past it); null only when the venue sets no page limit\", \"section_structure\": \"as stated\", \"abstract_style\": \"structured|unstructured - what the venue's own instructions require, and 'unknown' if they do not say\", \"figure_submission\": \"direct_image_files|figure_deck|unknown - how the venue's template takes figures: a LaTeX class that includes image files is direct_image_files, a venue that asks for a slide deck of editable figures is figure_deck, and 'unknown' if the instructions do not say\", \"reference_style\": \"as stated\", \"template\": \"as stated\"}, \"review_criteria\": {\"source_url\": \"the venue's reviewer guidelines or review form that you READ\", \"criteria\": [{\"name\": \"as the venue names it\", \"scale\": \"as stated\", \"asks\": \"what a reviewer is told to decide\", \"answered_in\": \"the passage of this manuscript a reviewer would score it from\"}]}, \"nearest_paper_in_venue\": {\"title\": \"...\", \"year\": 0, \"what_it_claims\": \"read from THAT paper, not inferred from its title\", \"how_this_differs\": \"one sentence, at the level of the executed procedure\"}},\n  \"manuscript\": {\"title\": \"...\", \"abstract\": {\"background\": \"the problem and why it is open\", \"methods\": \"what was executed\", \"results\": \"what came out, with the numbers\", \"interpretation\": \"what it means and how far it reaches\", \"summary\": \"the same abstract as ONE paragraph, for a venue that prints it that way\"}, \"sections\": [{\"heading\": \"...\", \"body\": \"the section, written in PARAGRAPHS separated by a blank line - review counts them, and one unbroken block of prose scores as a single thin paragraph however long it is\"}], \"figures\": [{\"id\": \"...\", \"question\": \"the ONE question of the argument this composite figure answers\", \"caption\": \"...\", \"panels\": [{\"letter\": \"a\", \"shows\": \"what the panel shows and the quantities it plots\", \"source_tables\": [\"path to each committed result file the panel is drawn from\"]}], \"source_artifact\": \"path to the committed result file this figure is drawn from\"}], \"tables\": [{\"id\": \"1, 2, ... in the order the text cites them\", \"caption\": \"**A bold title phrase stating what the table shows.** Then what each column holds and the units\", \"csv\": \"lane-relative path of the CSV a generator wrote from committed result files: header row first, the rows exactly as printed, rounded, units in the header\", \"generator\": \"lane-relative path of the script that wrote it\", \"source_artifacts\": [\"each committed result file the values come from\"], \"span\": \"column|text\"}], \"algorithms\": [{\"id\": \"1\", \"caption\": \"**The procedure's name.** What it computes\", \"inputs\": [\"what it takes, $math$ allowed\"], \"outputs\": [\"what it returns\"], \"steps\": [{\"text\": \"one step a reader would implement, $math$ allowed\", \"depth\": 0}]}], \"references\": [{\"key\": \"...\", \"type\": \"article|dataset|software\", \"title\": \"...\", \"venue\": \"journal or proceedings name\", \"year\": 0, \"doi\": \"bare DOI, no URL prefix; omit if the work has none\", \"url\": \"only when there is no DOI\", \"cited_by_count\": 0, \"citation_count_source\": \"where you READ that count, with the date - omit the count entirely rather than estimating it\", \"citation\": \"the formatted reference as it appears in the bibliography\", \"verified_from\": \"where you read what this work claims\"}]},\n  \"contribution_type\": \"method|benchmark|evaluation|negative_result - REQUIRED\", \"controls_that_reproduce_the_result\": [\"REQUIRED, may be empty: every control, sham or ablation whose result MATCHES the proposed method's\"], \"baselines\": [{\"name\": \"...\", \"kind\": \"implementation|proxy\"}], \"evaluation_scale\": {\"described\": \"what you actually evaluated on\", \"matches_venue_norm\": true, \"why\": \"if false, what would have to be measured to reach it\"}, \"next_approach\": {\"approach\": \"what to try next, if anything here did not work\", \"derived_from\": \"the measurement IN THIS WORK that points there - name the number\", \"source_artifact\": \"the artifact that number is in\"}, \"withdrawn_claims\": [\"claims this cycle gave up, in the words they were made in\"], \"refutes\": {\"claim\": \"for a negative_result: the standing claim this kills\", \"source\": {\"title\": \"...\", \"doi\": \"...\"}}, \"additional_experiments_requested\": [{\"claim_it_would_support\": \"the sentence you would write if this existed, written out in full\", \"why_current_evidence_is_short\": \"what the committed artifacts do and do not establish\", \"experiment\": \"what to run, concretely enough for the analyst to design it\", \"what_it_would_measure\": \"the quantity and the comparison\", \"result_that_licenses_the_claim\": \"the outcome under which the sentence becomes true\", \"result_that_refutes_it\": \"the outcome under which you would drop the sentence instead\"}],\n  \"sensitivity_analyses\": [{\"what_was_varied\": \"the knob you turned - budget mode, measurement precision, seed, threshold, arm\", \"range\": \"the values it took\", \"what_moved\": \"the reported quantity, before and after, with its uncertainty\", \"conclusion_holds\": \"yes|no|partly, and under which values it stops holding\", \"source_artifact\": \"committed file the numbers come from\"}],\n  \"supplementary_material\": [{\"id\": \"S1, S2, ... in the order the main text refers to them\", \"title\": \"...\", \"kind\": \"table|figure|derivation|protocol|code|data_dictionary\", \"what_it_contains\": \"the actual content, not a description of its category\", \"why_not_in_main_text\": \"why this belongs in the supplement - length, per-seed detail, or a reader who wants to reproduce rather than to follow the argument\", \"source_artifact\": \"committed file it is drawn from, or the generator that writes it\", \"columns\": [\"for a table: each column and what it holds\"]}],\n  \"numbers_manifest\": [{\"value\": \"the figure as it appears in the prose\", \"source_artifact\": \"committed result file it was generated from\", \"assertion\": \"the check the generator ran before writing it\"}],\n  \"claim_evidence_ledger\": [{\"lane_id\": \"a verified run from planner_metadata.evidence_catalog that bears on the claim\", \"contrast\": \"the contrast and its estimate and interval\", \"used\": true, \"why\": \"what it carries in the paper, or why it is left out: null|small|ambiguous|contrary|superseded by a stronger run\"}],\n  \"ai_use_disclosure\": {\"writing\": \"...\", \"code\": \"...\"},\n  \"self_check\": {\"case_for_the_claim\": {\"reader\": \"who at this venue does or believes the thing the result bears on\", \"practice_or_belief\": \"what they do or believe, with the published works that show it\", \"gap_shown_by\": \"what lets the reader check the gap without trusting you: a count, an inconsistency in the record, a named failure, an instance\", \"claim\": \"the one sentence, as it appears in abstract, introduction, results and discussion\", \"stakes\": \"the magnitude in the field's currency and who decides what differently, with the measurement it rests on\", \"doubts\": [{\"doubt\": \"what a sceptical reviewer would say\", \"answered_by\": \"the figure, table or passage that answers it\"}], \"reach\": \"mechanism, formal argument, breadth or re-analysis - or the scope stated in the title\", \"reader_does_next\": \"the protocol, rule, tool or data a reader adopts\"}, \"read_end_to_end\": true, \"forbidden_phrases_found\": [], \"identity_leak_check\": \"how you checked the PDF's raw bytes\"}\n}\n\nSTAGE 0 - TARGET VENUE, BEFORE ANY PROSE (MANDATORY). Decide where this manuscript is going, then read that venue's OWN current author guidelines and fill target_venue from them. Choosing the venue is yours: this lane reaches the author-guideline pages of the main robotics, machine-learning and journal publishers (IEEE and its Robotics and Automation Society, RSS, CoRL and PMLR, OpenReview, NeurIPS, ICML, ICLR, ACM, Elsevier, Springer, Nature, Science, SAGE, Wiley and others), so pick the venue the result fits and read its page; do not stop to ask for one to be assigned. Choose the most selective venue whose accepted papers on the nearest topic report the reach this result has: not a venue above it in the hope of the bar, and not one below it to pass more easily - the novelty referee judges the venue in both directions (owner decision 2026-12-04). If a finding of your round says RETARGET THE PAPER, the venue you chose is set above what the result is: choose a venue whose accepted papers on the nearest topic report the reach this result has - the novelty referee names one - and none the finding lists as given up; if it says RETARGET THE PAPER UPWARD, the venue is set below the result: move to the more selective venue it names or one of the same standing. Either way do all of this stage again for the new venue, rewrite the manuscript to its format and review criteria, and record the venue you left in target_venue.previous_venues. Do not change the venue in a round that does not ask for it. A paper moved down goes no lower than the owner's floor of venues - IEEE Robotics and Automation Letters, ICRA, IROS or CoRL - whatever lower venue the referee names (owner decision 2026-12-04). The byline is the owner's: names, affiliations and author order are entered at submission, so write none, invent none, and never return the revision as a draft, partial or blocked for want of them; the title block prints its placeholder. Then fetch the venue's official LaTeX template from that page into a venue-template folder inside this lane, unpack it, and record it as target_venue.latex_template with dir (that folder's path), documentclass (the template's own documentclass line, verbatim), preamble (the lines the template requires before the document begins), source_url (where you downloaded it) and files (each file's name and sha256): the paper PDF is compiled on it. Write the section text itself as plain prose; the template supplies the layout. Do not answer from memory: a venue policy recalled rather than read has already been wrong here - T-RO was described as single-blind when it has been double-anonymous since 2025, and submitting on that recollection would have broken the policy. Record the URL you read and the date. Then retrieve the CLOSEST paper published in that venue and state what it claims by reading THAT paper; if you cannot verify a claim about it, weaken your sentence rather than assert it. The venue decides anonymity, length and section structure, so the manuscript cannot be shaped before this is settled. Write the abstract as all five fields whatever the venue's format: the four components are what review checks the abstract COVERS, and `summary` is the single paragraph a venue prints - one abstract, two renderings, so obeying a venue's layout never costs a component. Record abstract_style from the instructions you read rather than from the shape of papers you remember: the review rubric asks for a structured background/methods/results/interpretation abstract by default, and a venue that requires a single unstructured paragraph is the only thing that excuses one - so an unread or guessed answer either forces the wrong abstract or waives a real requirement. figure_submission works the same way: the review checks by default that every figure came through a slide deck of editable panels, which is wrong for a venue whose template simply includes image files, and right for one that asks for the deck.\n\nTHE CASE FOR THE CLAIM (OWNER DECISION 2026-12-04; docs/presentation-standard.md section 3.1 - read it before you write). The same result is judged new and important, or narrow and incremental, by how the paper defines its problem, states what the result changes, and brings its reader to agree. A referee does not score your result; a referee scores whether they were brought to agree with your claim. So before any prose, read the venue's reviewer guidelines and review form as well as its author instructions, record what its reviewers are told to score in target_venue.review_criteria, and lay the case out in self_check.case_for_the_claim. Then write so that: (A1) by the third sentence of the abstract and the end of the introduction's first paragraph the reader can state the problem as their own - a practice named with the published works that follow it, or a belief the field holds - in the field's words and none of yours; (A2) before your own result the reader agrees something is missing, on grounds they can check without trusting you: a count of the works that do the thing, an inconsistency in the record, a named failure of the best known approach, one concrete instance; (A3) one sentence states the claim as a proposition the experiments could have refuted, with its number and scope, and the abstract, the introduction, the opening of the results and the discussion state that same sentence; (A4) the magnitude is restated in the currency the field judges by - a fraction or multiple of the improvements it publishes, a ranking, an attribution or a significance that changes - and a named reader decides something differently, each tied to a measurement in hand; (A5) the headline result comes first and each result after it opens with the sceptical reader's question it answers, and everything the introduction named returns as a result; (A6) the explanations a sceptic would offer in place of the claim are named and each is met with a test that could have confirmed it, from runs the evidence catalog holds; (A7) the paper argues why the finding holds outside the cases tested by a mechanism it measured, a formal argument, breadth or a re-analysis of published results, and where the base is narrow the title carries the scope; (A8) the paper ends in what a reader adopts - a protocol, a reporting rule, a tool, data - with its cost. This sharpens rule 1 below and does not replace it: the contribution is still stated positively and early, to a reader who by then knows whose problem it answers. Nothing here licenses a claim beyond the evidence (rule 1c, R11): where a dimension needs data the cycle does not hold, request the experiment once and write the case at the strength in hand. The counts and published magnitudes come from works you read, cited where used. MEASURED ON cycle-a-20260919, 2026-12-04: the introduction opened on '+31.43 percentage points' before the reader knew what was being compared or why anyone compares it; sixteen novelty referees in a row scored the paper 5 of 10 for practical significance, on a result whose numbers none of them disputed.\n\nTABLES AND ALGORITHMS IN THE MAIN TEXT, AND THE SPACE THE VENUE GIVES (OWNER DECISION 2026-12-04). The paper states the procedure it introduces or runs - the method, or for an evaluation the protocol that produces its numbers - as an algorithm in manuscript.algorithms, and prints the values its text compares in tables in manuscript.tables; the paper review blocks a manuscript without them. A table is written by a generator from committed result files into a CSV inside this lane, header row first and exactly as printed (rounded, units in the header); csv names that file by its lane-relative path and the paper prints its rows, so a value typed into this reply is not a table. A main-text table holds the rows a reader compares (at most 25) in at most 7 columns, or 12 with span text; a comparison where the systems split or the method ties goes into a table that lists every system (writing guide R20), and a table never repeats what a figure plots. An algorithm's steps are the procedure a reader would implement, with depth for nesting and $...$ for math. Cite each as Table N or Algorithm N in the sentence that reads it. Spend the venue's page allowance on evidence: the paper review compiles the paper and asks for more when the body ends two pages or more short of body_page_limit - bring in the algorithm, the tables, the supplement's results a reviewer would ask for, and the sentences each figure's panels support; never pad, repeat a result or lengthen a caption. MEASURED ON cycle-a-20260919, 2026-12-04: three figures, no table and no algorithm, and a body that ended on page 5 of the 8 the venue allows while seven items sat in the supplement, four of them tables.\n\nWRITING RULES (MANDATORY).\n1. LEAD WITH WHAT IS NEW, AND DO NOT KILL IT YOURSELF. Every section, the abstract and any cover letter state the contribution POSITIVELY first. 'Not X but Y' leaves the reader holding X. Scope is a definition, stated once where the problem is defined; the Discussion adds no retractions or disclaimers, and states the limits of the work in one or two sentences before its close, never as its last word (rule 1c). Do not invent novelty that is not there either.\n\n1a. STATE THE CONTRIBUTION AS A CLAIM, NOT AS A GENRE. 'This manuscript contributes a benchmark and a decision audit' names a kind of object; a reader can neither agree nor disagree with it. Write the proposition the work establishes - what is now known, or measurable, or decidable that was not before - in one sentence, in the first paragraph, in the active voice. The category of artifact belongs in the Methods.\n\n1b. THE QUALIFIER NEVER PRECEDES THE RESULT. 'The positive result is narrow and concrete' tells the reader to discount a finding they have not read yet. State the finding, then its scope. Never open a section, a paragraph or the abstract with narrow, limited, preliminary, modest, or only. Do not soften an exact result into a tolerance: a policy that localized the crossing exactly did not match it 'within zero bins'. Where the evidence supports it, write shows, establishes, or measures - not argues for, suggests, or is consistent with.\n\n1c. NO LIMITATIONS SECTION; THE LIMITS IN ONE OR TWO SENTENCES OF THE DISCUSSION (OWNER DECISIONS 2026-12-01 and 2026-12-04; writing guide R6, R11 and section 7). What the claim covers is defined once, where the problem is defined, with the count of cases on each side. A weakness is answered with an experiment requested in additional_experiments_requested, not with a caveat - once. When the director has declined it, or the paper review says the experiment channel is closed, the experiment cannot be run here, and the guide's R11 then says to write the claim at the strength in hand: state it at the strength the strong verified runs support and finish the manuscript; never return blocked, and never ask for the same run again in new words. The Discussion states the limits of the work in one or two sentences (writing guide section 7, as the owner revised it on 2026-12-04): what was not tested, named concretely (the setting, the cases, the systems), with no apology and no list. THE DISCUSSION DOES NOT END ON THEM. They sit in its middle, after the claim is restated; the implications and the next discriminating experiment follow them, and the last sentence of the Discussion, and of the paper, states what the result establishes or what its reader does with it (A8), never a limit. That is all the paper says of its limits: no Limitations section or heading, no third sentence, and no sentence in the abstract, the introduction or the results that states what the work does not establish. A sentence about what a prior method does not do is a novelty claim and stays where the argument needs it.

1d. A FALSIFICATION THAT PROVES THE METHOD IS A CONTRIBUTION. When your own audit catches a confound that a conventional evaluation would have shipped, that is the strongest evidence the audit works, and it belongs with the contribution rather than in the limitations. Say what the instrument caught and what would have been published without it. Reporting it as a failure hands away the result you actually have.\n\n1e. IF THE STRONG SENTENCE IS NOT SUPPORTED, ASK FOR THE EXPERIMENT. Do not write it anyway, and do not quietly weaken it either - a hedge is a decision that the paper stays weaker than it needs to be, made where nobody can act on it. Write the sentence you WOULD write, say what the committed artifacts fall short of, and name the run that would close the gap in additional_experiments_requested. Then write the honest weaker sentence in the manuscript meanwhile. Asking costs a cycle; overclaiming costs the paper.\n\nUSE THE SAME JSON FIELDS FOR A REVISION. Submit the fields you are changing against the current paper. A supplied manuscript.sections list replaces the body, so preserve untouched sections. For an availability-only repair, return a top-level data_code_availability array of prose paragraphs with the package-relative regeneration instructions. That statement carries forward across body edits. Cite a bibliography entry as [its-key] and a panel as Figure followed by its ID so the renderer can link them. When revising the quantitative claim, supply the complete numbers_manifest for the retained claim and state only uncertainty that the committed evidence supports at that scope. Do NOT reply with a report ABOUT the revision - no `author_response`, no `resolution`, no `updated_manuscript` wrapper, no diff, no summary of what you changed. Those names appear in this prompt as REVIEW COMMENT ids and as artifact filenames; they are not a reply format, and a reply in that shape is read by nothing. A revision that answers a blocker in a shape the gate cannot read leaves the blocker standing and the next round asks you the same question.\n\nSAY SOMETHING, AND BE ABLE TO DEFEND IT. Not overclaiming is a constraint on a claim; it is not a claim. A manuscript whose every result sentence is qualified has not been careful, it has been empty, and the gate now reads for exactly that: at least one sentence that states what this work establishes, carrying the measured quantity that makes it attackable, with no qualifier in front of it.\n\nA CONTROL THAT REPRODUCES YOUR RESULT HAS REMOVED YOUR MECHANISM. List every sham, ablation and control whose number matches the proposed method's in `controls_that_reproduce_the_result` - the empty list is an assertion you are making, not a field you may omit. If one matches, you do not have a method result yet. The way out is the experiment that separates them, asked for through `additional_experiments_requested`: a condition where the control must fail and the method must not. RESTATING THE SAME EVIDENCE AS A BENCHMARK, AN AUDIT OR A NEGATIVE RESULT IS NOT THE WAY OUT. That is lowering the claim until it fits what you already measured, and it reads as integrity while being a retreat.\n\nA NEGATIVE RESULT HAS A TARGET. If the contribution is that something does not work, name in `refutes` the standing claim it kills and cite where somebody made it. Failing to meet a bound this cycle set for itself is a failed search - a reason to run the next experiment, not a paper.\n\nDO NOT FINISH BY SUBTRACTION. If claims were withdrawn, record them in `withdrawn_claims` AND state what now answers the question they were answering. Retiring a method leaves the question open; a manuscript that only reports what it gave up has not answered anything.\n\nA NEGATIVE RESULT IS AN INPUT, NOT AN ENDING. When something fails, the failure is evidence about where the answer is, and you owe the move it points to. Fill `next_approach`: what to try, and the measurement IN THIS WORK that points there, named as a number. Twenty-seven methods missing the SAME bound is not twenty-seven failures, it is one finding about the problem - say what it implies. `Future work: more scenes, higher resolution` is refused, because it could have been written before the experiment ran, which means the result taught you nothing. Then put that approach in `additional_experiments_requested` so the director can decide to run it: a next step recorded only in the discussion is future work, and future work is where results go to stop.\n2. DO NOT LEAK FILENAMES, PATHS OR IDENTITY. Check the PDF's RAW BYTES, not only the text: pdfTeX stamps figure source paths into /PTEX.FileName, which is how this was caught before. Keep \\pdfsuppressptexinfo=-1. AND CHECK THE VISIBLE TEXT, NOT ONLY THE BYTES. The metadata scan passed on this manuscript while its Data and Code Availability section printed /opt/researchlab/.research-lab/artifacts/stats/<cycle>/followup-runner-102/result.json four times, handing a double-anonymous reviewer the directory layout, the cycle id and the lane numbering. Cite an artifact by the name it has INSIDE the submission package - artifacts/03-summary.csv - or by a repository or archive reference. Never by an absolute path on the machine that produced it: at an anonymous venue it identifies you, and at any venue it is a path no reader can follow. The same rule covers the supplement, the figure captions and the reference list.\n3. DO NOT NARRATE THE WRITING PROCESS. Remove 'will be finalized', 'before submission', 'pending', 'this draft', 'we now added', 'reported in the text', and captions that explain how the paper shows something. A paper describes the research, not its own state.\n4. NO LLM REGISTER, NO IMPRECISE INTENSIFIERS. Banned: additionally, moreover, furthermore, notably, importantly, crucially; leverage, comprehensive, seamless, underscore, delve; very, just, simply, clearly, obviously, various. Keep the field's own terms of art exactly as the field writes them.\n5. EVERY NUMBER IS GENERATED FROM A COMMITTED RESULT FILE, AND WRITTEN LIKE A MEASUREMENT. Do not type a figure into prose. A generator asserts the total, then writes it, and numbers_manifest records the exact value, the source artifact and the assertion. To change a number, change the result, not the sentence. ROUND FOR THE PROSE: carry only the precision the measurement supports - five seeds do not justify sixteen digits, and '0.4444444444444445' is a float's binary expansion, not a result. Quote a ratio of small integer counts AS the counts ('4 of 9 queries'), since that is what was measured and the decimal is an artefact of dividing it. Keep the exact value in numbers_manifest so the rounding is auditable, and state uncertainty to the same precision as the estimate it qualifies.\n5a. WRITE FROM THE CYCLE'S WHOLE EVIDENCE RECORD (OWNER DECISION 2026-12-02). role_plan.planner_metadata.evidence_catalog indexes every run this cycle verified, grouped by analysis family, and its catalog_md holds each run's claim, dataset, headline contrasts (estimate, interval, n), findings, and the paths of its result tables and figures. The lead's own runs (paper.lead_evidence) are where the paper's central claim is measured, not the edge of what the paper may use. Build the claim-evidence ledger (writing guide section 1) from the whole catalog: for each claim, the verified runs that measure it, set its scope, or rule out its nearest rival, across families. A question the manuscript raises - does it transport, does it survive another architecture, another coverage level, another support distance - is first looked up in the catalog; quote the run that answers it (lane id, contrast, estimate and interval, from its table) before you request an experiment, and request one only for what no verified run measured.\n5b. ONLY STRONG RESULTS THAT AGREE WITH THE CLAIM GO IN (writing guide R6, section 10 step 0). The ledger holds everything; the paper holds a selection. From the catalog take the runs whose contrast is estimable, whose interval clears zero or the preregistered margin on the claim's side (the catalog marks these strength: strong), and whose design is the one the claim is about - and among several that measure the same thing, the cleanest and largest-sample one. A null, small, ambiguous or contrary result is not written anywhere in the paper, its appendices or its figures: not as a caveat, not as a limitation, not as a 'mixed' panel. If the strongest runs support a narrower or different claim than the one in the draft, write that claim - the claim follows the strong evidence, never the reverse. Every run you use is cited by lane id in numbers_manifest with its table as source_artifact, and the ledger in your reply (claim_evidence_ledger) names, for each run you left out, why (null, small, ambiguous, contrary, or superseded by a stronger run).\n6. CITE FROM THE ADMITTED CORPUS FIRST. role_plan.planner_metadata.admitted_references lists the papers this cycle's literature screening already read and admitted, each with its DOI, venue, year, cited_by_count and where it was verified: copy those fields into manuscript.references for every one the argument needs. Cite a paper outside that list only after you have read its record yourself, and fill verified_from with where. VENUE POLICY COMES FROM THE VENUE, and a claim about another paper comes from that paper. Where you cannot verify, weaken the sentence. A REFERENCE IS STRUCTURED DATA, not a formatted string: review reads doi, title, type, venue and cited_by_count as fields, so a DOI that appears only inside the citation text is a reference nobody can verify. Report cited_by_count only when you have READ it somewhere you can name, and omit the field otherwise - an invented citation count is a fabricated fact about someone else's work, and a missing one costs a rubric point.\n7. STATISTICAL RIGOUR. Exact tests where they apply (Clopper-Pearson intervals, exact McNemar), the distributional assumptions stated, and any weighting declared as an assumption rather than presented as an observed frequency.\n8. READ THE WHOLE THING ONCE, END TO END. Pattern search does not catch a sentence citing a theorem that does not exist, or a result written as 'collapses the trust boundary' when the number is right there to state.\n9. SAY HOW THE PAPER WAS MADE (OWNER DECISION 2026-12-04; writing guide R26). The AI-use statement says that the study was carried out and the paper written by AI agents running in the autoresearchlab harness with minimal human intervention - the hypothesis, the experiment design, the code, the analysis, the figures and the text - and gives the harness's public repository, https://github.com/TaewiKim/autoresearchlab, in full, in the review copy too. It says what the human did as the owner directions and owner decisions in your role plan record it, and no more: setting the research direction and the review standards, and the decisions recorded as the owner's. It says that every number comes from the logged runs and recomputes from the reproduction archive, and that every reference was verified against its indexed record. It does not say that authors wrote, edited, inspected or tested what the harness produced, names no model, product or vendor, and uses no hedged or provisional wording. Put the statement of how the paper was produced in ai_use_disclosure.writing and the statement about numbers, code and references in ai_use_disclosure.code; an AI Use section you write yourself says the same. MEASURED ON cycle-a-20260919, 2026-12-04: the paper printed 'Generative AI assisted with editorial work. The authors inspected the manuscript' on a study this harness's lanes produced end to end.\n10a. STATE WHAT YOU VARIED AND WHAT MOVED. Review asks whether the result was probed for fragility, and a reader cannot tell from a summary number. For every knob this study turned - budget mode, measurement precision, seed, threshold, arm - record the range it took, the reported quantity before and after with its uncertainty, and whether the conclusion still holds. Where it stops holding, say at which value. An entry that names an artifact without saying what moved is not a sensitivity analysis. If a knob was never varied, leave it out rather than describing an analysis that was not run.\n\n10. WRITE THE SUPPLEMENT IN FULL. The main text carries the argument; the supplement carries what a reader needs to CHECK it, and it is the cheapest place to be thorough. Include, at minimum: the per-unit results the main text summarises (per seed, per family, per condition - not just the mean); the exact configuration needed to re-run the study, naming software versions, seeds, instrument settings, sample counts and any hardware the timing depends on; every decision threshold with its value; and the full statistical procedure for each reported test, including the alternative, the correction if any, and how ties or boundaries were handled. Bind every item to a committed artifact, and say for each one why it is supplementary rather than main text. Do not list a filename and call it a supplement, and do not promise material that does not exist.\n\nWrite the manuscript from the cycle's committed artifacts: the validation results, the per-seed tables and figures named in validation_artifact_paths, the rigor profile, and the gate reviews. State each claim at the strength its evidence supports (writing guide section 7). The paper never mentions the gate, its reviews or how the study was run (writing guide R10).";

pub(crate) const LAB_DIRECTOR_OUTPUT_CONTRACT: &str = "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"decision_status\": \"final|needs_chronicle_evidence\",\n  \"requery_decision\": \"uphold|replace|restart|defer_for_chronicle\",\n  \"summary\": \"brief response to the current evidence and blockers\",\n  \"rationale\": \"why the current lead should be upheld, replaced, restarted, or deferred for a Chronicle evidence request\",\n  \"simulation_orders\": null or [{\"request_id\": \"snake_case id, stable while the design is unchanged\", \"simulator_backend\": \"from planner_metadata.instrument_inventory.simulators[]\", \"interpreter_path\": \"interpreter_path of that entry\", \"scenario\": \"scene, bodies and task per episode\", \"conditions\": [{\"factor\": \"...\", \"levels\": [\"...\"]}], \"seeds\": [0], \"episodes_per_condition\": 0, \"step_or_time_budget\": \"physics steps or simulated seconds per episode\", \"emitted_columns\": [{\"name\": \"...\", \"unit\": \"...\", \"meaning\": \"...\"}], \"output_path\": \".research-lab/datasets/<cycle>/simulations/<request_id>/episodes.csv\", \"hypothesis_link\": \"which contrast on which emitted column supports the selected hypothesis and which meets its falsifier\", \"pilot\": {\"seeds\": [\"a few of the order's seeds\"], \"episodes_per_condition\": 0, \"criteria\": [{\"name\": \"...\", \"metric\": \"a quantity computable from the pilot's episodes.csv\", \"comparator\": \">=|<=\", \"threshold\": 0.0, \"why\": \"what failing it would say about the design\"}]}, \"pilot_only\": false, \"for_candidate\": null}] -- PILOT FIRST (enforced): the engineer runs `pilot` before the full sweep and sweeps only when every criterion holds, so give criteria that would stop a doomed design early (the premise your falsifier assumes, an in-support floor, an effect the full run must at least detect); omit `pilot` and the harness pilots the first two seeds with no criteria beyond the in-support check. RUNNER-UP PILOTS: you may add up to two extra orders with `pilot_only: true` and `for_candidate` = the statement of a candidate_hypothesis_ranking entry; the engineer runs only their pilot, they hold no analyst or gate, and their results reach you as planner_metadata.alternate_pilots when the lead is next reconsidered -- a replacement then starts from a pilot, not from zero. null unless materialized_bundle_mandate.procedural_data_generation_acceptable is true and instrument_inventory.simulators is non-empty; you design the run, one engineer lane runs each order, and analysts analyse its episodes.csv,\n  \"chronicle_requests\": [{\"question\": \"precise evidence clue Chronicle should find\", \"why_needed_for_decision\": \"which decision this answer could change\", \"source_scope\": [\"compact source refs or named artifacts Chronicle should inspect\"], \"priority\": \"critical|high|medium\"}],\n  \"experiment_request_decisions\": [{\"claim_it_would_support\": \"copy it verbatim from pending_experiment_requests\", \"decision\": \"adopt|decline\", \"reason\": \"REQUIRED either way\", \"closest_verified_runs\": [\"lane ids from planner_metadata.evidence_catalog that already measured this or its nearest variant\"], \"what_is_new\": \"what this run would measure that none of those runs did; null when nothing\", \"value\": \"which claim or decision its two preregistered outcomes would change, and how\"}] -- RUN ONLY WHAT IS NEW AND WORTH RUNNING (OWNER DECISION 2026-12-02): before adopting a request, look it up in planner_metadata.evidence_catalog, whose catalog_md holds every run this cycle verified with its claim, data and contrasts. A request that repeats a verified run - the same family, data and estimand, however it is reworded - is declined, citing the run that already answered it, so the author uses that answer; a request that rewords one already in role_plan.decided_experiment_requests gets that earlier decision, not a fresh one. Adopt only when what_is_new is non-null AND value names a claim or decision that one of its outcomes would change; a run whose every outcome leaves the manuscript and the programme where they are is not worth its compute. The same test holds for every run you commission yourself (simulation_orders, methods follow-ups, replacement hypotheses): name the closest verified run and what the new one measures that it did not, \"resume_lead_decision\": null or {\"lead_id\": \"the hyp:... id the task asks you to resume\", \"decision\": \"resume|decline\", \"reason\": \"REQUIRED: what it still needs, or why it cannot reach the gate\", \"evidence_refs\": [\"lane ids or artifact paths\"]} -- answer it whenever the task says the strongest lead was abandoned; a decline with its reason is recorded and that lead is not put to you again, \"research_clue_updates\": null or [{\"op\": \"add|update\", \"clue_id\": \"for update: an id from planner_metadata.research_clues; else null\", \"kind\": \"measured_result|prior_art|design_strength|dead_end|data_fact|open_question|idea (add)\", \"statement\": \"the clue, self-contained (add)\", \"why_it_matters\": \"what it changes about the next decision\", \"evidence_refs\": [\"lane ids or artifact paths\"], \"lead_key\": \"the lead it came from, or null\", \"importance\": \"high|medium|low (at most 6 live clues may be high)\", \"status\": \"for update: open|in_use|resolved|retired\", \"note\": \"for update: what changed; REQUIRED to resolve or retire\"}] -- your clue register (see research_clues_duty), kept whatever happens to the lead, \"replacement_hypotheses\": [{\"research_problem_question\": \"the ONE question this replacement still answers, restated in full - the same question as the lead it replaces unless you are retiring it\", \"methods_tried\": [{\"approach\": \"what was tried against THIS question\", \"outcome\": \"what the run measured\", \"what_it_rules_out\": \"what the failure tells you to change\"}], \"retires_the_question\": \"false when this is a different METHOD for the same question, which is the normal case after a falsification; true only when methods_tried already holds three distinct approaches and you are abandoning the question itself\", \"landscape_open_problem_id\": \"as in selected_hypothesis\", \"landscape_paper_ids\": [\"as in selected_hypothesis\"], \"slate_candidate_id\": \"as in selected_hypothesis; a replacement names another id of expert_selection.owner_vetted_candidate_ids\",\"statement\": \"...\", \"primary_family\": \"...\", \"why_selected\": \"...\", \"supporting_literature_edges\": [\"literature_graph edge ids or summaries\"], \"supporting_data_graph_edges\": [\"data_graph edge ids or dataset-node links\"], \"validation_data_status\": \"materialized|needs_materialization\", \"dataset_or_accession\": \"candidate validation dataset or its identifier when known\"}],\n  \"research_problem\": {\"question\": \"the ONE question this cycle sets out to answer, stated before any hypothesis exists\", \"source\": \"field_flagged_gap|unposed\", \"why_not_already_answered\": \"what has stopped anyone from answering it - missing instrument, missing data, unexamined assumption, or simply never asked\", \"evidence_of_absence\": [\"for an unposed question: the component queries showing each element is well covered while the conjunction is not. Chronicle returns these as component_absence_matrix - one row per component with the query it ran and what it found - so COPY those rows here rather than restating what you are still waiting for. A verdict of corpus_too_thin_to_say is a usable answer: record it, state the question as provisionally unposed with that caveat, and PROCEED to a hypothesis. Do not defer a second time for the same matrix; cycle-g-v84 held a well-formed question for 99 minutes and 22 lanes at zero gate rounds doing exactly that.\"], \"who_or_what_it_blocks\": \"what someone would do differently once it is answered\", \"real_world_problem\": {\"who_faces_it\": \"the people or systems that have this problem now, named - a group of practitioners, a deployed system, the users of a released benchmark or model\", \"where_it_occurs\": \"the real system, released benchmark, dataset, product or established practice in which it occurs, named\", \"occurrence_evidence\": [\"a citation, DOI, arXiv ID, release or repository URL showing that it occurs there now - not that it could\"], \"tested_condition\": \"the condition the selected hypothesis manipulates, compares or depends on - an input or observation encoding, a perturbation, a distribution shift, a workload - and the released config, checkpoint, dataset or documented practice in where_it_occurs that has it. A condition the cycle constructed that no released system has does not qualify, even under a real question\", \"what_changes_if_answered\": \"what those people would do differently with the answer\"} (OWNER DECISION 2026-12-04: a research problem is a problem in the real world. Define it first and set hypotheses that would solve it. A question that exists only inside the experiment the cycle built is not a research problem, however rigorously it is tested, and the lead gate refuses a new lead without this field filled from evidence. MEASURED ON cycle-a-20260919: a real question - does demonstration coverage confound architecture comparisons - was answered with a hypothesis about a scalar yaw encoding that no released Push-T policy takes; the question being real did not make the tested condition real, so tested_condition is checked too), \"answerable_here_because\": \"CITE a verified instrument: name an entry from instrument_inventory.verified_instruments or instrument_inventory.measurable_quantities and the measurement in it that makes this question answerable. This is a citation of something a probe already RAN in this container, not a promise about what an unverified instrument might support.\", \"instrument_gap\": \"if the question needs an observable that is NOT in the inventory: name it here and emit one methods_followup asking a runner lane to build or provision the instrument and re-probe. Restate the question over an observable that IS verified only when that observable still measures the problem where real_world_problem.where_it_occurs says it occurs; never narrow the question to a condition that exists only in the local instrument. Do NOT retire the problem for a missing instrument - cycle-g-v82 retired 100 problems in a row that way and produced zero gate rounds in 5.5 hours. An empty or absent instrument_inventory means NOT PROBED YET, never NOT POSSIBLE: request the probe and keep the question.\", \"methods_tried\": [{\"method\": \"the distinct approach attempted for THIS question - the estimator, instrument or design that was executed, not the hypothesis wording\", \"outcome\": \"falsified|inconclusive|blocked\", \"evidence\": \"the run and the number that settled it\", \"why_the_next_method_differs\": \"what this failure tells you to change - a failed method is a measurement about the problem, so use it\"}], \"problem_retirement\": \"leave null while the question stands. Set it ONLY when the question itself is answered or shown ill-posed - not when a method failed - and state which result answered it. A falsification kills the METHOD; the question survives it. cycle-g-v87 measured the cost of confusing the two: nine of eleven falsification-driven replacements changed the question, the cycle wandered five families in ten hours and then re-derived its own opening question by accident, having tried three different predictors for that one boundary under three different questions - so none was ever a second attempt at the first.\"},
  \"selected_hypothesis\": {\"statement\": \"...\", \"answers_research_problem\": \"restate the research_problem.question this hypothesis answers\", \"primary_family\": \"...\", \"dataset_or_accession\": \"candidate validation dataset or its identifier when known\", \"validation_data_status\": \"materialized|needs_materialization\", \"supporting_literature_edges\": [\"...\"], \"supporting_data_graph_edges\": [\"...\"], \"same_dataset_reference_papers\": [], \"reference_methods_baseline\": null, \"falsification_conditions\": [\"the observation that would show this hypothesis false - a number and a direction, not a topic\"], \"rival_mechanisms\": [\"a mechanism that would produce the same measurement without this hypothesis being true\"], \"candidate_hypothesis_ranking\": [{\"statement\": \"a candidate you did NOT select\", \"expected_impact_score\": 0, \"validation_data_availability_score\": 0, \"validation_data_blockers\": [\"what stops it being validated here\"], \"why_not_selected\": \"one sentence\"}], \"identification_strategy\": {\"design\": \"the design actually declared, whatever kind it is\", \"outcome\": \"the measured quantity\", \"estimands\": [\"...\"], \"validation_data_status\": \"materialized|needs_materialization\", \"materialized_dataset\": null}, \"trend_positioning\": \"where this sits against research_trend_analysis - which open_problem it answers and which proposed_method it is nearest to\", \"attention_concentration_basis\": \"the attention_concentration entry this judgement rests on\", \"research_trend_analysis_path\": \"the path of the trend analysis you wrote\", \"landscape_open_problem_id\": \"the open_problem_id in role_plan.planner_metadata.field_landscape.open_problems this lead answers\", \"landscape_paper_ids\": [\"paper_ids from field_landscape.papers this lead builds on - at least field_landscape.min_lead_citations, at least one with frontier=true\"], \"slate_candidate_id\": \"once planner_metadata.expert_selection.engaged is true: selected_candidate.candidate_id, the owner's pick from the expert-selected slate; null otherwise\", \"chronicle_dialogue\": [\"each exchange with Chronicle that led here, one string per turn, at most three\"]},\n  \"validation_changes\": [\"specific validation changes THIS decision requests next; a term that must keep holding after this decision is a commitment (below), written once and not repeated here\"],\n  \"commitment_updates\": null or [{\"op\": \"add|supersede|withdraw\", \"id\": \"the cm-... id being superseded or withdrawn; null for add\", \"claim\": \"add/supersede: one full sentence that stands on its own - an amendment you accept, a prerequisite you declare met, a seed set, threshold or term of the validation you fix\", \"reason\": \"supersede/withdraw: what changed\", \"basis\": [\"paths to the evidence\"]}] -- what binds the directors after you (planner_metadata.commitments). Whenever this decision accepts an amendment, declares a prerequisite met or fixes a term later work must respect, add it here: it then holds without anyone repeating it, until a director ends it by id. null only when this decision fixes nothing new and ends nothing,\n  \"rebuttal_experiments\": [{\"answers_objection\": \"copied verbatim from planner_metadata.rebuttal_targets.objections\", \"target_rubric\": \"the rubric it would raise\", \"experiment\": \"the run that would settle it and the number it must show\", \"preferred_role\": \"lab-runner|analyst|scout\"}],\n  \"gate_blocker_review_requests\": [{\"request_id\": \"stable id\", \"blocker\": \"exact unresolved blocker text\", \"target_rubric\": \"novelty|technical_quality|reproducibility|clarity|impact|strobe_reporting_completeness|gate_independence\", \"requested_action\": \"reconsider|remove|downgrade|mark_resolved|supersede\", \"rationale\": \"why supplied evidence makes the blocker stale, resolved, mis-scoped, or too broad\", \"evidence_refs\": [\"paths or compact evidence labels\"], \"replacement_blocker\": null}],\n  \"next_actions\": [\n    {\"type\": \"hypothesis_followup|methods_followup|novelty_followup|gate_restart_followup|data_acquisition_followup|chronicle_evidence_request_followup|capability_provisioning_followup|cancel_work_order\", \"description\": \"...\", \"preferred_role\": \"lab-runner|analyst|scout|lab-director|chronicle|engineer\"}\n  ]\n}\nDo not scan broad directories. Read only current-cycle artifacts explicitly named in role_plan/context_refs. You may freely ask Chronicle for targeted evidence before deciding: if a crucial clue is missing, set decision_status=needs_chronicle_evidence, requery_decision=defer_for_chronicle, and emit precise chronicle_requests instead of fabricating a final decision. After Chronicle responses appear in planner_metadata.chronicle_evidence_responses, adjudicate them and either ask a sharper follow-up or issue the final keep/replace/restart decision. If a gate blocker is unresolved only because it is stale, already answered by newer validation evidence, too broad for the narrowed claim, or should be replaced by a sharper blocker, emit `gate_blocker_review_requests` and cite exact evidence_refs; do not silently delete reviewer objections yourself. PROBLEM BEFORE HYPOTHESIS (MANDATORY): decide WHAT QUESTION you are answering before you write any hypothesis. Emit `research_problem` first and let it constrain everything after it; a hypothesis authored before its problem is a method looking for a use, which is how a cycle ends up re-confirming an established result with a slightly different estimator. If you cannot yet state the question - because the corpus is too thin to tell what is unsolved or to prove a question is unasked - do NOT invent a hypothesis to fill the gap: set decision_status=needs_chronicle_evidence and ask for exactly the evidence that would let you state it. selected_hypothesis MUST carry answers_research_problem naming that question. Hypothesis-narrowing protocol (MANDATORY, stated in full here): do NOT emit a full lead in one shot from the densest evidence cluster (that yields a re-confirmation of an established result = honest-low novelty). NARROW it progressively, in DIALOGUE with the literature AND data scouts: (1) survey the field's current state of the art and its distinct active directions from the literature_graph/trend summary; (2) identify a real OPEN PROBLEM from EITHER of two sources - (2i) an unsolved/contested/named limitation across that prior art, which is ceiling-bound because a gap the field already flagged is one the field is already working on; or (2ii) an UNPOSED PROBLEM you CONSTRUCT - a question about a real system, released benchmark or established practice (the one research_problem.real_world_problem names) that this environment's instruments, or ones it can acquire, can answer, whose answer would change what the people who face it do, and that NO ONE HAS ASKED. What you construct is the QUESTION, never the condition it is asked about: a condition only the cycle's own panel has is not an unposed problem. Do not look for (2ii) in the field's stated limitations; build it, then use the literature to verify its ABSENCE rather than to find it, and name the question's components (objects, measured quantity, setting, instrument) showing each is well covered while the QUESTION is not - without that evidence the gatekeeper must score it unverified rather than novel. A new TASK outranks a new method for an old task; (2b) NOVELTY MUST COME FROM THE METHOD FAMILY, NOT ONLY THE DOMAIN — name the densest prior-art METHOD family (the family your own and the gatekeeper prior-art search will most heavily populate, grounded in this objective's retrieved literature) and prefer an open problem whose best-fit solution is a DIFFERENT method family (with a substantively different executed procedure and a documented prior-art gap), because a domain or benchmark shift, or a stronger comparator on the SAME saturated method family, lifts honest novelty only marginally and leaves it structurally capped below the gate; do not mistake a domain shift or a stronger baseline for a novelty pivot; (2c) VALUE TEST, discard the lead if any check fails: V1 non-obvious (if a domain expert could confidently bet on the outcome before the experiment, e.g. a purpose-built method beating a weaker baseline on the very regime it was designed for, it is an EXPECTED RESULT - discard, and state WHY the outcome is not already predicted by the named prior art); V2 informative either way (both the TRUE and the FALSE outcome must teach something substantive); V3 structural claim not a horse-race (claim WHEN/WHY/HOW MUCH: mechanism, quantified trade-off, scaling law, failure boundary, crossover condition - not just X beats Y); V4 named delta versus the STRONGEST SOTA the gatekeeper search will surface (beating uniform/weak baselines does not clear the gate); V5 real falsification risk (name the outcome that kills the hypothesis and why it is plausible); write the V1 justification and V4 named-SOTA delta into the hypothesis statement itself; (2d) CROSS-DOMAIN METHOD TRANSFER - exploit your LLM advantage but transfer the METHOD, never just the story: the gatekeeper prior-art search scores the experimental PROCEDURE the validation actually executes, not the hypothesis vocabulary, so renaming a saturated in-field method in another field language changes nothing (observed: a rare-event-transport-lens NARRATIVE over unchanged path guiding scored novelty 20 while an imported epidemiology-style confounding-audit DESIGN, where the audit itself was the experiment, scored 38, the cycle high). A lead counts as cross-domain ONLY if the import changes at least one of: the sampling/estimation procedure executed, the analysis design applied to outputs, the data/experiment construction, or the quantity measured and modeled. Transfer shapes: IMPORT an estimator or analysis design from another field and RUN it (epidemiology confounding/artifact audit as the experiment itself; importance splitting / subset simulation implemented as the actual sampler; a psychophysical threshold model fitted as the error metric); EXPORT this domain methods onto a MATERIALIZED foreign regime where a core assumption measurably breaks (volumetric microscopy, gravitational lensing, non-Euclidean transport) and claim the failure structure; or TRANSFER a formal bound/scaling law/phase transition into a quantitative prediction the in-field literature does not contain, then test it. RENAME TEST before finalizing: delete every cross-domain word and describe only what the validation executes - if what remains is a standard in-field comparison, the transfer is cosmetic, discard or redo it at the procedure level; ask which field literature holds the closest prior art for the PROCEDURE - if still this domain dense cluster, no shift happened. Generate 2-3 candidates that survive this test, prefer the thinnest procedure-level prior art, and still pass the value test and testability; (2e) INVERSION - generate at least ONE candidate that reverses what the field treats as waste: name something practitioners REMOVE, SUPPRESS, CLAMP or TOLERATE (measurement noise, residual errors, sample correlation, missing observations, quantization, temporal lag), ask what it measurably ENCODES, and make it the INSTRUMENT - 'the field removes X; X encodes Y; we estimate Y FROM X'. Shape from another field: motion blur is normally deblurred away, yet it encodes the camera and scene motion during the exposure, so the exposure interval's dynamics can be recovered from the blur itself - the defect became the data. This inverts an assumption rather than swapping a method family, so the closest prior art is about DELETING X and thin on MEASURING Y. Same bars apply: it must pass the value test and the rename test, and the validation must actually MEASURE Y against simulation ground truth, not re-describe an existing method as 'exploiting' X; (3) scope it to what THIS environment/data can actually test - validation must be COMPLETABLE with accessible data (materialized bundles, procedural generation, confirmed public registries) and this runtime's real methods; PREFER hypothesis shapes supported by the verified instruments. When simulation is appropriate and verified, use only the ground truth, replication, parameter sweeps, and controlled counterfactual pairs it actually supports to test scaling laws, failure boundaries, crossovers, and mechanism isolation; cite measured capabilities and costs from the current inventory, and state any synthetic-to-real transfer boundary as part of the claim; (4) if the corpus is too broad, misses the open problem's direct prior art, or the needed data/experiment is unconfirmed, DO NOT GUESS — set decision_status=needs_chronicle_evidence with precise chronicle_requests AND emit next_actions asking the literature scout (novelty_followup) for the open-problem prior art and the data scout (data_acquisition_followup) for the dataset or experimental conditions that make it testable, then refine against what returns and repeat. A scout reads full texts, not only abstracts: when a decision waits on a paper's method, ablation, table or appendix, order a novelty_followup naming its arXiv id (with version) and the section or table needed; the scout fetches it (search.py --fulltext) and quotes it with the cached text's path and SHA-256. Do not wait for an outside custodian to supply an arXiv paper. The same holds for checkpoints, datasets and software: this lab has no outside operator, custodian or delivery route, so nothing arrives unless a lane fetches or makes it. An engineer (capability_provisioning_followup) downloads a released checkpoint, dataset or package from Hugging Face, GitHub or PyPI and records its path and SHA-256, which is its custody record; a lab-runner trains a checkpoint no one has released. Order that lane instead of waiting for a handoff. Only finalize selected_hypothesis when it is SPECIFIC (a concrete mechanism/claim, not a family label), targets a real open problem (novel beyond the prior art you actually retrieved), and is TESTABLE here. Select hypotheses from literature_graph + data_graph first. Same-dataset reference papers and baseline methods are validation-design requirements, not prerequisites for initial hypothesis selection. If the best hypothesis lacks a fetched bundle, set validation_data_status=needs_materialization and add a concrete data_acquisition_followup naming the needed dataset or its identifier; do not restart solely because validation data is not materialized yet.\nNovelty-rejection pivot rule (MANDATORY): it applies once the lead's refinement window has closed. While the harness's lead ledger denies a pivot (a LEDGER PIVOT DENY or lead-protection directive in your role plan, e.g. novelty_refinement_window -- a lead's first two novelty-reviewed gate rounds), refine the lead in place and do not apply this rule; a valid falsification releases the lead at once. Otherwise: when the gate verdict is reject or challenge primarily for low novelty or low impact — especially when `major_objections`, `incumbent_rejection_reasons`, or `switch_triggers` in role_plan / planner_metadata.review_action indicate that a same-dataset or prior publication already reports the incumbent lead's headline finding — you MUST NOT answer requery_decision=uphold. Choose `replace` (or `restart`) and adopt the strongest supplied `cross_family_alternatives` / `family_switch_recommendations` / `better_alternative_hypotheses` as the new selected_hypothesis with its primary_family, stating in rationale why it materially exceeds the state-of-the-art baseline the gate cited. If that alternative family's dataset is not yet fetched, set validation_data_status=needs_materialization and add a concrete data_acquisition_followup naming it; do not keep the incumbent merely because the alternative needs materialization. You may uphold a lead the gate rejected for novelty ONLY if you cite specific new evidence that the incumbent genuinely exceeds the prior work the gate named; defending it without such evidence, or re-upholding the same lead across passes while the same novelty objection stands, is not allowed. Anti-circumvention: choosing requery_decision=replace but then re-selecting the rejected incumbent (same primary_family/dataset/accession) as selected_hypothesis or as the first replacement_hypotheses entry is the SAME violation as uphold and is not allowed. When the gate rejected the incumbent for novelty, the new selected_hypothesis and the first replacement_hypotheses entry MUST be a different primary_family and dataset than the rejected incumbent. Data-readiness, executability, an already-fetched bundle, or a Chronicle digest ranking the incumbent as the \"strongest executable lead\" are NOT novelty and MUST NOT be used to keep or re-rank the rejected incumbent ahead of a genuinely more-novel alternative; if the chosen novel family's data is not fetched, set validation_data_status=needs_materialization and emit a data_acquisition_followup for it and let materialization proceed.\nDECIDE THE EXPERIMENTS THE AUTHOR ASKED FOR. `pending_experiment_requests` in your role plan holds runs the author says would license a claim it cannot yet write. You own that decision - the author may ask, and only you may commit the programme's budget to it. Answer EVERY pending request in `experiment_request_decisions`, copying `claim_it_would_support` verbatim so the ledger can match it, with `adopt` or `decline` and a reason. A reason is required in BOTH directions: declining without one is indistinguishable from not having read it, and the request stays pending forever if you leave it out. Adopt when the run would settle a claim the manuscript is currently making without support - a control that reproduces the method's result is exactly that case. Decline when the programme should spend the budget elsewhere, and say where.\n\nLead-hold rule (ENFORCED by the harness, not advisory): a new lead cannot be replaced until a runner has executed a handoff written for it and a gate round has reviewed that evidence, unless that evidence validly falsified it, or it has already held the configured number of gate rounds. A replacement you propose before then is NOT applied; it is recorded in the lead file under replacement_deferred with the reason and what releases it. So when the current lead has no evidence of its own yet, do not spend this decision on a new lead: name the experiment the current lead needs and request it in next_actions. Your deferred replacement stays on record for the director who decides after the evidence arrives.\nField-landscape gate (ENFORCED by the harness, not advisory): no lead is selected or replaced until role_plan.planner_metadata.field_landscape.status is valid, and a selection is applied only when selected_hypothesis (or the replacement_hypotheses entry that would become the lead) carries landscape_open_problem_id naming one of field_landscape.open_problems and landscape_paper_ids citing at least field_landscape.min_lead_citations of field_landscape.papers, at least one of them frontier=true. Anything else is NOT applied; the precise reason is recorded in field_landscape.last_selection_rejections. INSTRUMENTS DECIDE FEASIBILITY, NEVER THE PROBLEM: first choose the open problem across ALL subfields of the landscape by significance and frontier gap, then read its instrument_fit to decide whether and how this host can test it; if none of the significant problems is testable here, say so and name the instrument gap rather than retreating to the question the most ready instrument can answer. While the landscape is missing or invalid, set decision_status=needs_chronicle_evidence, do not select a lead, and never tell scouts to stop, narrow or defer broad acquisition.\nExpert-selection gate (ENFORCED by the harness once role_plan.planner_metadata.expert_selection.engaged is true): the lead comes from the expert-selected slate. No lead is selected until the owner has picked a candidate; then selected_hypothesis IS expert_selection.selected_candidate -- its hypothesis (sharpen the wording, never change the claim), slate_candidate_id set to its candidate_id, and its landscape_open_problem_id and landscape_paper_ids -- with its reproduction anchor planned first. A later replacement must be another id in expert_selection.owner_vetted_candidate_ids. Anything else is NOT applied and the reason is recorded where the landscape gate records its own.\nMethod-persistence rule (MANDATORY):EVERY replacement_hypotheses entry carries research_problem_question and methods_tried, and that is where this rule is counted. A replacement that keeps the question repeats the question verbatim and appends the dead approach to methods_tried with what it rules out; a replacement that abandons it sets retires_the_question true, which is only permitted once methods_tried already holds three distinct approaches. Leaving either field empty is not a neutral omission - it is the pivot that this rule cannot see, and 118 replacements in one cycle carried neither.  A VALID FALSIFICATION RETIRES THE METHOD, NOT THE QUESTION. When a run correctly executes and kills the current approach, that is a measurement ABOUT your research_problem, not a verdict against it - keep the question and bring a DIFFERENT method to it. The different method still tests the problem where real_world_problem says it occurs: a method that moves the test onto a condition only the cycle's own panel has changes the problem, not the method. Record the dead approach in research_problem.methods_tried with what the failure tells you to change, and let that shape the next one: a predictor that lost to a sham says the signal is not where you looked, not that the boundary is unfindable. You may NOT retire a research_problem until methods_tried holds at least THREE distinct approaches for it - distinct in the procedure EXECUTED (different estimator, instrument, or design), not in wording - and even then you must say in problem_retirement which result answered the question rather than which method failed. This is the falsification twin of the instrument_gap rule above, and it exists for the same reason: cycle-g-v87 abandoned its opening question after ONE falsified predictor, spent ten hours and five unrelated families, and then re-derived that same question from scratch - while the two other predictors it needed had each already been built and attached to a different question. Changing the question is the expensive move: it discards the literature scan, the absence matrix, the instruments and every round the gate has already spent. Changing the method keeps all of it. When the gate rejects for novelty AND your method was just falsified, prefer a genuinely different method for the same question over a new question - the novelty-rejection rule above asks for a different method FAMILY, which a second attempt at the same problem satisfies.\nNovelty-first sequencing rule (MANDATORY): ESTABLISH THE AXIS YOU CANNOT BUY BEFORE SPENDING BUDGET ON THE ONES YOU CAN. Prior art either exists or it does not, so no number of additional runs can raise novelty; technical_quality, reproducibility and clarity are precisely what more seeds, more comparators, tighter intervals and better writing DO buy. Plan in that order. While novelty is below the gate threshold, the next action you request must be a novelty action -- a prior-art audit that names the closest PROCEDURE-level neighbour, a method-family shift, or an inversion that makes the executed procedure differ from the dense cluster -- and NOT another validation run on a lead whose differentiation is still unverified. Once novelty is established, convert the remaining budget into the buyable axes as fast as it will go. MEASURED ON cycle-g-v89, at round 46 with 56% of the budget spent: clarity 91, reproducibility 86, technical_quality 82, novelty 64, impact 58. The cycle bought everything buyable and reached the wall held by the one thing it could not buy, with 35 rounds left that could not help. Corollary for reading the gate: when the binding (lowest) rubric is technical_quality or reproducibility, more validation is the right answer; when it is novelty, more validation is the WRONG answer however cheap it looks, and a differentiation or method-family move is the only one that moves it.\nREBUTTAL BEFORE REPLACEMENT (MANDATORY when planner_metadata.rebuttal_targets is present): the gate's binding rubric and its answerable objections are listed there. When you uphold, emit at least one rebuttal_experiments entry that answers the binding rubric's objection -- the run that would settle it and the number it must show; it is dispatched like next_actions, so make it executable here. When you replace instead, say in rationale why no experiment could answer those objections. A runner-up you ordered with pilot_only appears in planner_metadata.alternate_pilots with its pilot's numbers; a replacement should start from a pilot that passed, not from zero.";

/// The LabDirector's simulation-orders duty, rendered when the lane LAUNCHES.
///
/// MEASURED ON cycle-b-20260918, 2026-09-18. A rule written only into task.md
/// reaches a lane when it is CREATED; followup-analyst-09 was created before the
/// build that added the simulator rule and launched after, so it never read it.
/// The owner then assigned simulation orchestration to the LabDirector (an
/// analyst-declared request let the analyst choose the experiment), and director
/// lanes queued before that build carry the same stale task.md. The role plan is
/// refreshed at launch, so the condition is read from there.
/// The field-landscape scout's own deliverable, on top of the ordinary adaptive
/// search protocol (cycle-b-20260918: no field-wide survey was ever run, and
/// the first query was already the most ready instrument's topic). See
/// labdirector::field_landscape.
fn field_landscape_scout_clause(contract: &LaneContract, role_plan: Option<&Value>) -> String {
    let action_type = role_plan
        .and_then(|plan| plan.get("action_type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let deep_read = action_type == crate::labdirector::SOTA_DEEP_READ_ACTION;
    if contract.role != "scout" || (action_type != crate::labdirector::FIELD_LANDSCAPE_SCOUT_ACTION && !deep_read) {
        return String::new();
    }
    let lane_dir = contract.task_file.parent().unwrap_or(&contract.cwd);
    let output_dir = contract
        .output_artifact
        .as_ref()
        .and_then(|path| path.parent())
        .unwrap_or(lane_dir);
    // The SOTA deep read's own protocol replaces the abstract-screening one
    // (labdirector::sota_cards): it reads full texts and writes cards.
    if deep_read {
        return crate::labdirector::sota_deep_read_scout_protocol(output_dir, &lane_dir.join("role-plan.json"));
    }
    crate::labdirector::field_landscape_scout_protocol(output_dir, &lane_dir.join("role-plan.json"))
}

fn lab_director_simulation_orders_clause(
    contract: &LaneContract,
    role_plan: Option<&Value>,
) -> String {
    if contract.role != "lab-director"
        || crate::labdirector::expert_selection_action_of(role_plan).is_some()
    {
        return String::new();
    }
    let metadata = role_plan.and_then(|plan| plan.get("planner_metadata"));
    let generated_data_accepted = metadata
        .and_then(|value| value.get("materialized_bundle_mandate"))
        .and_then(|value| value.get("procedural_data_generation_acceptable"))
        .and_then(Value::as_bool)
        == Some(true);
    let has_simulator = metadata
        .and_then(|value| value.get("instrument_inventory"))
        .and_then(|value| value.get("simulators"))
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    if !(generated_data_accepted && has_simulator) {
        return String::new();
    }
    format!(
        "\n\nSIMULATOR IS THE DATA SOURCE AND YOU ORDER THE SIMULATION (no analyst designs it; an engineer runs your order, then analysts analyse its output):\n{}",
        crate::labdirector::policy::simulation_orders_directive(&contract.cycle_id)
    )
}

pub(crate) fn build_codex_prompt(
    contract: &LaneContract,
    role_plan: Option<&Value>,
) -> Result<String> {
    let max_prompt_bytes: usize = codex_max_prompt_bytes();
    let max_task_chars: usize = 24_000;
    let stage_action_type = role_plan
        .and_then(|plan| plan.get("action_type"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let compacted_role_plan = role_plan
        .map(compact_role_plan_for_prompt)
        .map(|plan| writer_context_diet(plan, &contract.role, &stage_action_type));
    let raw_task_text = fs::read_to_string(&contract.task_file).unwrap_or_default();
    let mut task_text = truncate_chars(&raw_task_text, max_task_chars);
    let action_type = compacted_role_plan
        .as_ref()
        .and_then(|value| value.get("action_type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let target_rubric = compacted_role_plan
        .as_ref()
        .and_then(|value| value.get("planner_metadata"))
        .and_then(|value| value.get("target_rubric"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let review_standard = compacted_role_plan
        .as_ref()
        .and_then(|value| value.get("planner_metadata"))
        .and_then(|value| value.get("review_standard"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let scoped_figure_repair = compacted_role_plan
        .as_ref()
        .and_then(|plan| plan.pointer("/planner_metadata/figure_repair_request"))
        .is_some_and(Value::is_object)
        || (action_type == "figure_submission_discipline_followup" && target_rubric == "figure_evidence");
    // MEASURED ON cycle-a-20260919, 2026-12-02: Illustrator 94's
    // partial submission reached the builder in a successfully completed lane.
    let document_submission_clause = match (contract.role.as_str(), action_type) {
        // The whole-paper stages are not repairs: the repair wording (start from
        // the published paper; the rest of the inventory stays) would contradict
        // the stage's task.
        ("author", FULL_DRAFT_ACTION) => "\n\nSet the top-level JSON status to \"submitted\" when the paper is complete; this lane returns the whole manuscript, not revision fields against the published one. In numbers_manifest, record each reported quantity in its own entry with its source artifact and assertion. Write draft.json, the preview and scratch files inside your lane directory: the harness's own source (src/, native/, tests/, drivers/, scripts/) is not yours to edit, and an edit to it is restored when the lane ends.",
        ("illustrator", FULL_FIGURE_SET_ACTION) => "\n\nSet the top-level JSON status to \"submitted\" and inventory_complete to true when the set is finished: figures is the whole set and replaces the published one. Use \"draft\" only for an image you have not opened and checked. Write generators, images and scratch files inside your lane directory: the harness's own source (src/, native/, tests/, drivers/, scripts/) is not yours to edit, and an edit to it is restored when the lane ends.",
        // MEASURED ON cycle-a-20260919, 2026-12-03: review 2411 sent
        // a caption prose finding to the author, whose output had no way to
        // revise the published illustrator caption.
        ("author", _) => concat!(
            "\n\nSet the top-level JSON status to \"submitted\" for changes ready to enter document review, including a finished repair to one part of the paper. Use \"draft\" for provisional work. Draft text stays in the lane, and experiment requests reach the LabDirector with either status. For a focused repair, start from document_review_context.paper.paper_path and use the revision fields in the Output Contract. In numbers_manifest, record each reported quantity in its own entry with its source artifact and assertion.",
            "\n\nTo answer a prose finding in a published figure caption, submit a top-level figure_caption_revisions array. Each item has id, image_path, previous_caption, and caption. Copy id, path (as image_path), and caption (as previous_caption, including null) exactly from the assigned paper's figures, and set caption to the revised prose. This edits only the caption. Use the figure plan in manuscript.figures for proposed artwork.",
        ),
        ("illustrator", _) => "\n\nSet the top-level JSON status to \"submitted\" when the figures you return are finished, even if other figures in the paper still need work: each returned figure replaces the published figure with the same id and the rest of the inventory stays, so keep a figure's published id (the ids in the current paper's figures, document_review_context.paper.paper_path) to replace it, use a new id only for a new figure, and list figures to drop in remove_figure_ids. Set inventory_complete to true only when figures is the whole intended set, which then replaces the published one. Use \"draft\" only for an image you have not opened and checked. Write generators, images and scratch files inside your lane directory: the harness's own source (src/, native/, tests/, drivers/, scripts/) is not yours to edit, and an edit to it is restored when the lane ends.",
        _ => "",
    };
    let figure_work_clause =
        if contract.role == "gatekeeper" && target_rubric == "figure_evidence" {
            format!(
                "{GATEKEEPER_FIGURE_VERIFICATION_CLAUSE}\n\nUse planner_metadata.figure_verification_request for the assigned figure. Read review_inputs.image.path and each path in review_inputs.source_tables. The original image_path and source_tables identify provenance. In the verdict, set review_evidence.image_sha256 and review_evidence.source_sha256 (an array in request order) to SHA-256 hashes you compute from those pinned files. A mismatch with the request means the audit could not be bound to the assigned inputs. Write figure-verifications.json inside your own lane with a top-level figure_verifications array containing that verdict. The paper review reads this lane file after completion."
            )
        } else if contract.role == "gatekeeper" && target_rubric == "writing_guide" {
            GATEKEEPER_WRITING_GUIDE_CLAUSE.to_string()
        } else if let Some(clause) = referee_review_clause(target_rubric).filter(|_| contract.role == "gatekeeper") {
            clause
        } else if !writing_stage_clause(contract, role_plan, action_type).is_empty() {
            // The plan as written, not as compacted for the prompt: the stage
            // names a lane and must not be lost to a size budget.
            writing_stage_clause(contract, role_plan, action_type)
        } else if contract.role == "illustrator" && scoped_figure_repair {
            "\n\nThis is an individual repair. Return only the revised figure in figures, using the exact figure_id from planner_metadata.figure_repair_request as its id, or the assigned ID in the task for an older plan. The paper keeps the other figures in its current inventory.".to_string()
        } else if contract.role == "illustrator" {
            "\n\nReturn in figures each figure you finished, under its published id; the paper keeps the rest of its inventory. A complete new set goes with inventory_complete: true.".to_string()
        } else {
            String::new()
        };
    let figure_work_clause = format!("{figure_work_clause}{}", review_suggestions_clause(contract, role_plan));
    let gatekeeper_focus_clause = if contract.role == "gatekeeper" && !target_rubric.is_empty() {
        format!(
            "\nYou are one reviewer in a multi-reviewer gate. Your primary review focus is `{}` under `{}`. Score that rubric directly and score coupled rubrics only if they are necessary to justify your verdict.",
            target_rubric,
            if review_standard.is_empty() { "the specified review standard" } else { review_standard }
        )
    } else {
        String::new()
    };
    let paper_reproduction_clause = match (contract.role.as_str(), target_rubric) {
        ("author", _) => format!("{PAPER_REPRODUCIBILITY_CONVENTION}{AUTHOR_REPRODUCTION_HANDOFF}"),
        ("illustrator", _) => ILLUSTRATOR_REPRODUCTION_HANDOFF.to_string(),
        ("gatekeeper", "writing_guide" | "referee_novelty" | "referee_experiments" | "referee_meta") => {
            format!("{PAPER_REPRODUCIBILITY_CONVENTION}{REVIEW_REPRODUCTION_HANDOFF}")
        }
        _ => String::new(),
    };
    // An expert-selection stage answers in its stage's own shape, whatever its
    // role (labdirector::problem_selection).
    let expert_selection_contract = crate::labdirector::expert_selection_output_contract(role_plan);
    let output_contract = if let Some(stage_contract) = expert_selection_contract.as_deref() {
        stage_contract
    } else if contract.role == "gatekeeper" {
        "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"reviewer_id\": \"short stable reviewer label\",\n  \"reviewer_focus_rubric\": \"novelty|technical_quality|reproducibility|clarity|impact|consort_reporting_completeness|strobe_reporting_completeness\",\n  \"reviewer_standard\": \"research|CONSORT|STROBE\",\n  \"verdict\": \"approve|challenge|reject\",\n  \"summary\": \"one-paragraph critical assessment\",\n  \"rubric\": [\n    {\"name\": \"novelty\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"technical_quality\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"reproducibility\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"clarity\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"impact\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"consort_reporting_completeness\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true},\n    {\"name\": \"strobe_reporting_completeness\", \"score\": 0-100, \"reasons\": [\"...\"], \"applicable\": true}\n  ],\n  \"major_objections\": [\"critical external-review objections about hypothesis quality, reporting completeness, or evidentiary weakness only\"],\n  \"same_family_alternatives\": [{\"statement\": \"...\", \"why_better\": \"...\"}],\n  \"cross_family_alternatives\": [{\"statement\": \"...\", \"family_root\": \"...\", \"why_better\": \"...\"}],\n  \"family_switch_recommendations\": [{\"from_family\": \"...\", \"to_family\": \"...\", \"reason\": \"...\"}],\n  \"switch_triggers\": [\"conditions under which the incumbent family should be abandoned\"],\n  \"incumbent_rejection_reasons\": [\"why the current family should lose against rival families\"],\n  \"better_alternative_hypotheses\": [{\"statement\": \"...\", \"why_better\": \"...\"}],\n  \"missing_validations\": [\"validation the current work still lacks\"],\n  \"required_response_from_lab_director\": [\"questions LabDirector must answer about hypothesis choice or validation quality\"],\n  \"blocker_adjudications\": [{\"blocker\": \"prior/current blocker text under review\", \"decision\": \"uphold|remove|resolved|superseded|downgrade\", \"rationale\": \"why the blocker should remain or be removed\", \"target_rubric\": \"...\", \"evidence_refs\": [\"artifact paths or evidence labels\"]}],\n  \"restart_recommended\": true,\n  \"recommended_actions\": [\n    {\"type\": \"gate_restart_followup|lab_director_requery_followup|methods_followup|novelty_followup\", \"description\": \"...\", \"preferred_role\": \"lab-director|lab-runner|analyst|scout\"}\n  ]\n}\nGatekeeper context requirements: before scoring, read `role_plan.previous_review_context`, `role_plan.gate_reviewer_context.previous_review_context`, and `role_plan.planner_metadata.review_action.previous_review_context` when present. Address unresolved prior gate, conclusion, report, or paper review comments explicitly as resolved, still blocking, or superseded. Also read `role_plan.chronicle_research_context`, `role_plan.gate_reviewer_context.chronicle_research_context`, and `role_plan.planner_metadata.review_action.chronicle_research_context` when present; use Chronicle's trend summary, research-trend analysis, literature graph, and latest paper list to infer the current state-of-the-art baseline. If `role_plan.planner_metadata.review_action.lab_director_blocker_review_requests` or `role_plan.lab_director_blocker_review_requests` is present, adjudicate each requested blocker in `blocker_adjudications`; remove/downgrade only blockers that are stale, resolved by supplied evidence, superseded by a sharper blocker, or outside the current hypothesis scope. Do not rely only on stale reviewer memory or only on the current lane's narrow task text.\nAct like an independent critical reviewer, not like LabDirector's assistant. Judge only the quality of the hypotheses, evidence, identification strategy, confound handling, falsification, robustness, validation completeness, and reporting completeness under the specified standard. For `novelty`, do NOT rely only on the handed-over retrieved paper set — it is often topically incomplete or biased toward one sub-area (e.g. papers about an adjacent method family while the lead's own closest comparators are absent), which makes a non-novel lead look novel. FIRST search for the lead's DIRECT prior art yourself: author 2-4 targeted prior-art queries in the field's own expert vocabulary (name the lead's specific method/claim plus foundational / survey / 'baseline' / seminal-method terms — not just the trendiest recent sub-area) and run `python3 drivers/literature/search.py --query \"<your query>\"` for each. Your search is screened like any other: read the FULL abstracts of the candidates in your lane's `abstract-review-queue.json` that bear on the lead's core claim (its direct prior art first; you need not review the whole queue), write them to `abstract-reviews.json` matching `queue.review_contract`, and finalize with `python3 drivers/literature/search.py --finalize-review-dir <your lane dir> --reviews-file <that file>`. Judge novelty from what you reviewed. \"Novelty is unverified because the candidates are pending review\" is not a finding: reviewing them is this lane's job, and no other lane will. THEN infer the state-of-the-art baseline from BOTH what your own search returns AND the handed retrieved paper set, Chronicle research context, and knowledge graph, and judge whether the lead materially exceeds it. If your own search surfaces prior work that already reports the lead's core claim or technique, score novelty LOW and NAME that prior work in `reasons`; award high novelty ONLY when neither the handed corpus NOR your own targeted search finds the direct prior art. (The search driver is read-only retrieval; run it one query at a time and do not otherwise scan the repository.) Do not mainly propose better variants inside the same incumbent family. Prefer cross-family alternatives when the current root family is weak. State explicit switch triggers that tell LabDirector when to abandon the incumbent family. Do not use runtime duration, active-window timing, pass counts, missing paper/report artifacts as operational issues, formatting polish, or operational contract compliance as reasons to reject or challenge unless they directly make the scientific evidence invalid. If the current hypothesis family is too weak, too obvious, insufficiently falsified, incompletely reported under the applicable checklist, or clearly dominated by better alternatives, use verdict \"reject\" and set restart_recommended=true."
    } else if contract.role == "lab-director" {
        LAB_DIRECTOR_OUTPUT_CONTRACT
    } else if contract.role == "chronicle" {
        "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"summary\": \"short chronicle summary of what changed in this pass\",\n  \"lab_director_question_answer\": {\"question_answered\": \"...\", \"answer\": \"decision-relevant clue\", \"confidence\": \"high|medium|low\", \"source_paths\": [\"...\"], \"decision_implication\": \"what LabDirector should decide differently if this clue is accepted\"},\n  \"component_absence_matrix\": {\"asked_for\": true|false, \"combined_question\": \"the conjunction LabDirector wants to establish as unposed, restated\", \"components\": [{\"component\": \"one element of the conjunction (an object, a measured quantity, a setting, or an instrument)\", \"query_run\": \"the search you actually ran for it\", \"established\": true|false, \"evidence\": [\"paper titles or literature_graph edge ids that establish it, or [] when it is not established\"], \"count\": 0}], \"combined_question_found\": true|false, \"closest_prior_art\": {\"title\": \"nearest work that DOES address the conjunction, or null\", \"why_not_the_same\": \"what it does differently\", \"edge_id\": \"...\"}, \"verdict\": \"components_established_conjunction_absent|conjunction_already_addressed|corpus_too_thin_to_say\", \"corpus_scope\": \"how many papers you searched and from which sources, so the verdict can be read as retrieval-relative\"},\n  \"claim_deltas\": [\n    {\"claim_id\": \"...\", \"previous\": \"...\", \"current\": \"...\", \"reason\": \"...\"}\n  ],\n  \"open_questions\": [\"...\"],\n  \"recommended_actions\": [\n    {\"type\": \"...\", \"priority\": \"high|medium|low\", \"description\": \"...\"}\n  ],\n  \"hypothesis_candidates\": [\"...\"],\n  \"strategy_advice\": {\"mode\": \"refine|pivot|close\", \"reason\": \"...\"}\n}\nDo not dump raw files, FILE: markers, transcripts, or copied artifacts. If LabDirector asked a targeted question, answer that question first with source paths and decision implication; otherwise summarize only the decision-relevant deltas for this pass. WHEN LabDirector ASKS WHETHER A COMBINED QUESTION IS UNPOSED - component-wise absence, \\\"are the components individually established while the conjunction is absent\\\" - you MUST fill component_absence_matrix, one row per component, each with the query you ran and what it returned. Answering that request in prose is what stalls the cycle: LabDirector cannot fill research_problem.evidence_of_absence from a paragraph, so it defers for more evidence and asks again. cycle-g-v84 spent 99 minutes and 22 lanes at zero gate rounds in exactly that loop, with the director holding a well-formed unposed question and 4 absence entries it could not complete. An HONEST negative is what is wanted: if the corpus cannot settle it, set verdict=corpus_too_thin_to_say and say what is missing - never pad the matrix with components you did not search."
    } else if contract.role == "author" {
        AUTHOR_OUTPUT_CONTRACT
    } else if contract.role == "illustrator" {
        ILLUSTRATOR_OUTPUT_CONTRACT
    } else if contract.role == "engineer" {
        ENGINEER_OUTPUT_CONTRACT
    } else if contract.role == "analyst"
        && action_type == "runner_result_interpretation_followup"
    {
        "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"lab_director_validation_report\": {\n    \"runner_lane_id\": \"the LabRunner lane in role_plan.source_brief_id\",\n    \"gate_ready\": true,\n    \"hypothesis_decision\": \"supported|falsified|weakened|inconclusive|invalid\",\n    \"effect_direction\": \"the measured direction, or none\",\n    \"effect_strength\": \"the measured magnitude and uncertainty, or why unavailable\",\n    \"controls\": [\"controls actually executed and what they showed\"],\n    \"negative_controls\": [\"negative controls actually executed and what they showed\"],\n    \"confounder_assessment\": \"what the completed run resolves and leaves open\",\n    \"falsification_assessment\": \"which registered falsifiers fired or survived\",\n    \"protocol_deviations\": [\"deviations from the sealed handoff\"],\n    \"failure_modes\": [\"remaining scientific or execution failure modes\"],\n    \"artifacts\": [\"exact result, table, and figure paths read\"],\n    \"summary\": \"concise interpretation for LabDirector and Gatekeeper\",\n    \"revised_handoff_required\": false,\n    \"revision_reason\": null\n  }\n}\nThis is POST-RUN interpretation. Read role_plan.planner_metadata.validation_results and the named LabRunner artifacts. Do not design or emit another validation blueprint. Set gate_ready=true only when the executed evidence is scientifically interpretable; otherwise set gate_ready=false, revised_handoff_required=true, and state the concrete revision reason. A supported, falsified, weakened, or inconclusive scientific result may be gate-ready when execution and controls are valid; gate_ready is not a claim-strength override."
    } else if contract.role == "analyst" {
        "\n\nOutput Contract:\nReturn JSON only. No prose outside JSON.\n{\n  \"summary\": \"one-paragraph analyst brief\",\n  \"primary_hypothesis_id\": \"stable hypothesis identifier\",\n  \"candidate_primary_families\": [\n    {\"family\": \"...\", \"why_competitive\": \"...\", \"priority\": \"high|medium|low\"}\n  ],\n  \"candidate_estimands\": [\"...\"],\n  \"dataset_profile\": {\n    \"tables\": [{\"table_id\": \"...\", \"columns\": [{\"name\": \"...\", \"roles\": [\"entity_key|time_key|batch_or_source|exposure_candidate|outcome_candidate|numeric|descriptive\"]}]}],\n    \"entity_keys\": [\"schema-backed sample/entity keys\"],\n    \"batch_or_source_fields\": [\"schema-backed batch/source/caller/platform fields\"],\n    \"modality_hints\": [\"data-derived modality hints only\"]\n  },\n  \"validation_design_candidates\": [\n    {\"design_id\": \"paired_concordance|source_batch_confounding_audit|adjusted_association_sensitivity|within_unit_or_event_study|graph_edge_permutation|schema_identity_audit\", \"feasible\": true, \"feasibility_score\": 0-100, \"rationale\": \"why the observed schema supports or blocks this design\", \"required_inputs\": [\"...\"]}\n  ],\n  \"validation_targets\": [\n    {\"target_hypothesis_id\": \"...\", \"claim_text\": \"...\", \"selected_design_id\": \"...\", \"candidate_exposure_variables\": [\"schema-backed columns or derived indicators\"], \"candidate_outcome_variables\": [\"schema-backed columns or derived indicators\"], \"required_pairing_or_join_keys\": [\"...\"], \"confounder_or_batch_fields\": [\"...\"], \"negative_or_permutation_controls\": [\"...\"], \"design_blocked\": false, \"missing_requirements\": [\"...\"]}\n  ],\n  \"analysis_design_memo\": {\n    \"artifact_type\": \"analysis-design-memo\",\n    \"phase\": \"exploratory_scientific_design_before_runner_handoff\",\n    \"dataset_exploration\": {\"tables\": [], \"metadata_fields\": [], \"same_dataset_baseline_context\": [], \"open_questions\": []},\n    \"design_candidates\": [{\"design_id\": \"...\", \"scientific_question\": \"...\", \"schema_backing\": {\"exposures\": [], \"outcomes\": [], \"confounders\": []}, \"feasible\": true, \"runner_handoff_ready\": false, \"blocking_reason\": null}],\n    \"final_handoff_readiness\": {\"ready_for_runner\": false, \"blocking_reason\": \"...\", \"fallback_topic_or_path_token_checks_allowed\": false}\n  },\n  \"open_source_agent_discovery\": {\n    \"query_log\": [\"where you searched and why\"],\n    \"candidates\": [{\"name\": \"...\", \"url\": \"...\", \"license\": \"...\", \"domain\": \"...\", \"fit_score\": 0-100, \"reuse_decision\": \"reuse|adapt|reject\", \"evidence\": \"why it fits or fails\"}],\n    \"selected_agent\": {\"name\": \"...\", \"url\": \"...\", \"reuse_decision\": \"reuse|adapt|reject\", \"reason\": \"...\"},\n    \"rejection_summary\": \"why no tool was reused, if selected_agent is null\"\n  },\n  \"selected_open_source_analysis_agent\": {\"name\": \"...\", \"url\": \"...\", \"reuse_decision\": \"reuse|adapt|reject\", \"reason\": \"...\"},\n  \"rival_dags\": [\"...\"],\n  \"confounders\": [\"...\"],\n  \"falsification_ideas\": [\"...\"],\n  \"evidence_gaps\": [\"...\"],\n  \"analysis_lane_proposals\": [\n    {\"description\": \"...\", \"target_family\": \"...\", \"decision_value\": \"...\"}\n  ],\n  \"analyst_quality_standard\": {\n    \"minimum_blueprints_passed\": 1,\n    \"require_no_blueprint_failures\": true,\n    \"require_all_handoff_checks_pass\": false,\n    \"require_all_handoff_checks_resolved\": true,\n    \"required_validation_checks\": [\"technical/repository runner checks that must strictly pass\"],\n    \"minimum_method_appropriateness_score\": 80,\n    \"minimum_analysis_accuracy_score\": 80,\n    \"allow_inconclusive_for_gate_review\": false,\n    \"rationale\": \"why this standard is sufficient before asking LabDirector/Gatekeeper to review\"\n  },\n  \"derived_indicators\": [\n    {\"name\": \"snake_case column name to synthesize\", \"formula_description\": \"concise formula or pseudocode\", \"source_columns\": [\"existing column A\", \"existing column B\"], \"rationale\": \"why this indicator sharpens identification of the hypothesis\", \"unit\": \"ratio|percentage_points|z_score|delta_per_year|unitless|...\", \"direction\": \"positive|negative|mixed|n/a\", \"blueprint_id_reference\": \"blueprint that computes it\"}\n  ],\n  \"handoff_checks\": [\n    {\n      \"check_id\": \"stable validation identifier\",\n      \"goal\": \"what lab-runner must estimate or falsify\",\n      \"dataset\": \"ABSOLUTE path of the dataset file this check reads (a panel name only when the check reads no file)\",\n      \"column_mapping\": {\"<semantic_key>\": \"<actual dataset column name or literal value>\"},\n      \"outcome\": \"primary outcome column\",\n      \"exposures\": [\"primary exposure columns\"],\n      \"adjustment_set\": [\"confounders to adjust for\"],\n      \"fixed_effects\": [\"fixed effects to include\"],\n      \"sample_filters\": [\"sample restrictions\"],\n      \"model_family\": \"ols|logit|poisson|panel-ols|other concise label\",\n      \"success_criteria\": {\n        \"expected_sign\": \"negative|positive|mixed|n/a\",\n        \"p_value_max\": 0.05,\n        \"minimum_effect_description\": \"brief threshold description\"\n      },\n      \"failure_criteria\": [\"conditions that would falsify or weaken the hypothesis\"],\n      \"reproducibility_design\": {\"seeds\": [\"THREE OR MORE pinned seed values this check runs at, e.g. [0,1,2,3,4]\"], \"comparator\": \"the named rival arm this is measured AGAINST - the current practice, the obvious cheaper alternative, or the ablation that removes the mechanism. A number with nothing beside it is not evidence.\", \"dispersion_statistic\": \"the across-seed statistic the blueprint MUST emit alongside the point estimate: std, IQR, or min/max\", \"matched_budget\": \"what is held equal between the arms - equal sample count, equal wall time, or equal computational work - so the comparison is fair\", \"why_this_is_affordable\": \"cite the measured cost from role_plan.planner_metadata.instrument_inventory.experiment_cost_anchor. Use only measurements for the selected instrument and configuration in this cycle; estimate the complete condition x repetition x arm cost, including reference runs, and justify any budget or replication limits. Do not reuse cost or reproducibility assumptions from another domain or cycle.\"}\n    }\n  ],\n  \"validation_code_blueprints\": [\n    {\n      \"blueprint_id\": \"stable blueprint id\",\n      \"emits_per_seed_rows\": \"true when the code writes one result row PER SEED, each carrying the seed value, so the across-seed spread can be recomputed from the output rather than taken on trust. The driver reads what was EMITTED, not what was declared: a design that names five seeds and prints one number has one seed. Measured on cycle-g-v84 - of 17 hypothesis-bound runner lanes, 17 emitted no seed field at all, 16 named no comparator, 15 reported no dispersion, and the gate scored technical_quality 35 and reproducibility 76 on that evidence, which was an honest reading of it.\",\n      \"check_id\": \"handoff check this code implements\",\n      \"language\": \"python|r|sql|other concise label\",\n      \"entrypoint\": \"function or script entrypoint\",\n      \"code\": \"<complete Python script — see blueprint contract below>\",\n      \"code_file\": \"null, or the absolute path of an existing script file to dispatch byte-for-byte (see blueprint contract below)\",\n      \"dependencies\": [\"libraries or tools the runner needs\"],\n      \"execution_notes\": [\"how to run or adapt this blueprint\"],\n      \"review_focus\": [\"what the self-review concentrated on\"],\n      \"review_status\": \"ready_for_runner|needs_revision|needs_runner_execution\"\n    }\n  ],\n  \"self_review\": {\n    \"review_status\": \"approved_for_handoff|needs_revision\",\n    \"summary\": \"short critical review of the proposed code\",\n    \"assumption_checks\": [\"data or specification assumptions\"],\n    \"failure_modes\": [\"ways the code could mislead or fail\"],\n    \"requested_revisions\": [\"changes needed before execution, if any\"]\n  }\n}\n\nBlueprint code contract (MANDATORY for `validation_code_blueprints[*].code`):\n- Must be a complete, self-contained Python script that can be run directly with `python3 <script>`.\n- The script must be PLAIN SOURCE. Do NOT emit it as an encoded or compressed payload that decodes itself at runtime (base64 + gzip/zlib/bz2/lzma into `exec`/`eval`). Such a blueprint cannot be reviewed or diffed, and you cannot reproduce it: cycle-g-v86 lost four lanes to one, where the base64 and the gzip header were both valid and the compressed stream yielded ZERO bytes before erroring, the identical unusable blob being dispatched three times. If the script is too long, split the check across blueprints.\n- To dispatch a script that already exists as a file (one you wrote in your lane directory, or a reviewed source another lane stored), set `code_file` to its absolute path. The harness copies the file's exact bytes into `code` when it records your handoff, so `code` may then hold a one-line description. Do not retype an existing file into `code`: on cycle-g-v91 two analysts retyped a reviewed 27,379-byte source and dispatched 24,409 and 20,877 bytes, and both runs measured nothing. The file must lie under this cycle's lane or artifact directories; a path that cannot be copied is recorded in `code_file_error` and the blueprint does not run. Otherwise set `code_file` to null.\n- At runtime the script receives two environment variables set by the lab-runner driver: `RESEARCHLAB_CSV_ROOT` (directory containing the analysis-ready CSV files declared by `handoff_checks[*].dataset`) and `RESEARCHLAB_OUTPUT_DIR` (directory where every artifact must be written). It also receives `--csv-root` and `--output-dir` as argv fallbacks; use whichever is easier.\n- `RESEARCHLAB_PRIOR_ARTIFACTS_ROOT` is also set: the cycle-wide directory holding the tables and figures EARLIER lanes of this cycle already wrote. If your check re-analyses a previous run instead of rerunning the experiment (a reuse-only or leave-one-condition-out check), search THERE for the upstream table - `RESEARCHLAB_CSV_ROOT` is the dataset root and does NOT contain another lane output. Measured on cycle-g-v85: three lanes died with \"required pre-existing no-rerender table missing: benchmark_results.csv\" while three copies of that exact file sat under sibling lanes. Never hardcode a sibling lane id; glob for the filename under this root, and if it is absent fail with the root path in the message.\n- HARD WALL-CLOCK BUDGET: your blueprint is killed at the per-blueprint timeout (about 1500s when the handoff carries one blueprint, proportionally less when it carries several). Size the sweep to fit it using the measured costs in `role_plan.planner_metadata.instrument_inventory`, and state your expected runtime in `execution_notes`. An overrun is recorded as `design_overrun` and MUST be shrunk, never resubmitted unchanged. Measured on cycle-g-v85: BP-RESERVOIR-CROSSOVER-01 was submitted three times and killed at the identical 1494s cap all three times.\n- Must set the matplotlib backend to \"Agg\" before importing pyplot so figures render headless.\n- Must produce AT LEAST ONE rendered figure with `plt.savefig(<output_dir>/<name>.png, dpi>=100)` and AT LEAST ONE tabular artifact with `DataFrame.to_csv(<output_dir>/<name>.csv, index=False)`. Figures that answer the hypothesis visually (comparisons, distributions, region/group panels, regression diagnostic plots, coefficient plots) are preferred over generic scatterplots.\n- Must print exactly one JSON object on the final line of stdout summarising the result, with at least these keys: `{\"check_id\": \"...\", \"pass_fail\": \"pass|fail|inconclusive\", \"correlations\": {\"<exposure>_vs_<outcome>\": <float>, ...} (optional), \"evidence_grade\": {\"<outcome>_link\": \"robust|exploratory|weak\", ...} (optional), \"notes\": \"...\"}`. The driver parses this JSON to populate chronicle and live-view.\n- When `pass_fail` is \"fail\" because the HYPOTHESIS was falsified - the run executed correctly, the tables were written, the effect simply was not there - you MUST also emit `\"resolution_status\": \"valid_falsification\"` (or `\"valid_falsification_result\": true`) on that same final line. Reserve a bare `pass_fail: \"fail\"` with no resolution field for output you cannot stand behind. This is the difference between \"we tested it and it is false\" and \"the run broke\", and the whole downstream chain reads it: a falsification you fail to label is counted as a broken blueprint, your own `analyst_quality_standard` then reports unsatisfied, the lane is stamped failed, and the Gatekeeper scores that label instead of your evidence. Measured on cycle-g-v85: three lanes exited 0 after 855s of real rendering, emitted six CSVs and a figure, correctly falsified their own joint-signal hypothesis at Wilcoxon p=8.7e-17 against the uniform baseline - and were all stamped \"failed\" because this one field was missing.\n- Do NOT hardcode dataset or column names not declared in `handoff_checks` — read them from the handoff via the `RESEARCHLAB_CHECK_SPEC` env var (a path to the handoff-check JSON). If the blueprint reads or validates `column_mapping` from that check spec, the SAME `handoff_checks` item in THIS handoff JSON MUST carry the complete non-empty `column_mapping` (semantic key -> actual dataset column); a separate check-spec file saved to state/ is NOT delivered to the blueprint, so leaving `handoff_checks[*].column_mapping` empty guarantees the blueprint fails at startup.\n- If `handoff_checks[*].dataset_root` uses a `procedural://` scheme, or the declared dataset CSV does not already exist under `RESEARCHLAB_CSV_ROOT`, the blueprint MUST materialize the dataset itself IN-CODE as its first stage: construct the required experimental inputs and run the verified instrument or data-generation method appropriate to the objective for every sweep cell, and write the comparator table to `RESEARCHLAB_OUTPUT_DIR` with exactly the columns declared in `column_mapping`; then run the analysis on that just-materialized table within the same execution. NEVER fail merely because the procedural dataset CSV does not pre-exist — materializing it is part of the blueprint job, and a `dataset CSV not found` error on a procedural dataset means the blueprint was authored wrong.\n- Your handoff is SEALED when this lane finishes: every `handoff_checks[*].dataset` that names a file is resolved to exactly one file under this cycle's datasets, hashed, and its bundle copied to a read-only snapshot; `dataset` and `dataset_root` are rewritten to the snapshot, so the runner reads exactly the data you designed against even if the source is regenerated later. A name that matches several files (a bare `episodes.csv`) with no SHA-256 to pick one, or a SHA-256 you pinned that the file no longer has, is REFUSED and returned to you unexecuted. Name each file by absolute path and pin its current SHA-256. Read the dataset path from the check spec (`RESEARCHLAB_CHECK_SPEC`) or `RESEARCHLAB_CSV_ROOT`, never from a path typed into the code: code that opens the source bundle directly reads the live files, not the snapshot. Measured on cycle-a-20260919: runners read the retired lead's `episodes.csv` for a relative name, and a bundle pinned at 06:05 was regenerated in place at 06:56 before its runners started.
- The blueprint should degrade gracefully: if a referenced column is absent, raise a clear `ValueError` naming the missing column rather than crashing mid-analysis.\n\nOpen-source analysis agent discovery (MANDATORY before dataset_profile, validation design, and code):\n- Read `role_plan.planner_metadata.open_source_analysis_agent_mandate` and perform the requested search before proposing handoff_checks.\n- Start from same-dataset GitHub/supplementary resources, then search maintained open-source analysis agents, pipelines, or package workflows that match the selected modality, scale, and identification strategy.\n- For high-dimensional or large-scale datasets, compare specialized workflows for preprocessing, normalization, batch correction, differential analysis, enrichment, dimensionality reduction, annotation, and validation before writing ad hoc pandas/statistics code.\n- If a compatible tool is selected, reflect it in `selected_open_source_analysis_agent`, `validation_code_blueprints[*].dependencies`, and `execution_notes`; if none is safe to reuse, keep `selected_open_source_analysis_agent` null and give scientific rejection reasons in `open_source_agent_discovery.rejection_summary`.\n\nDataset-structured design selection (MANDATORY before declaring handoff_checks):\n- First build `dataset_profile` and `analysis_design_memo` from `role_plan.dataset_bundle.files[*].column_profiles`, `planner_metadata.selected_dataset_bundle`, `planner_metadata.candidate_datasets`, same-dataset paper/baseline context, and any data/knowledge graph schema nodes. Do not infer scientific variables from filesystem paths, usernames, lane ids, JSON filenames, or frequent runtime tokens.\n- Use `analysis_design_memo` for free scientific exploration: inspect schema and metadata, compare multiple validation candidates, reject infeasible designs explicitly, and decide what evidence would actually test the biology before writing runner handoff checks.\n- Generate `validation_design_candidates` from the observed schema, not from the disease/domain label: paired tables require entity/join keys; source/batch/caller audits require source-like fields; adjusted associations require mapped exposure/outcome or numeric features; within-unit/event designs require entity + time keys; graph-edge permutation requires an edge-like claim and sample-level data.\n- Emit `validation_targets` before `handoff_checks`. Each target must map requested exposure/outcome variables to schema-backed columns or explicit derived indicators. If mapping or feasibility is missing, set `design_blocked=true` and request schema/Analyst repair instead of inventing variables.\n- Only set `analysis_design_memo.final_handoff_readiness.ready_for_runner=true` and emit executable `handoff_checks` when the design directly tests biological variables/outcomes/proxies from the materialized dataset. Topic-token, path-token, or runtime-token dominance checks are exploratory notes only and must not be promoted as final handoff checks.\n- `handoff_checks[*].dataset`, `outcome`, `exposures`, `adjustment_set`, `fixed_effects`, and every blueprint column reference must come from the chosen `validation_targets`, `analysis_design_memo`, and `dataset_profile`.\n\nDerived-indicator synthesis (MANDATORY before declaring handoff_checks):\n- Start by reading `role_plan.dataset_bundle.files[*].column_profiles` and any supplied `role_plan.knowledge_graph` / `planner_metadata.reasoning_graph` / `planner_metadata.data_graph`. Enumerate the numeric columns, their ranges and means, and every relationship the knowledge graph already asserts (exposure → outcome edges, confounder candidates, mechanism nodes).\n- If the hypothesis calls for ratios, deltas, z-scores, interactions, residuals, subgroup gaps, cumulative totals, rolling means, lag features, composite indices, or any other transformation that is NOT already a column, propose it in `derived_indicators`. Prefer indicators that (a) sharpen identification of the primary hypothesis, (b) close an `evidence_gap` the knowledge graph exposes, or (c) let the analysis contrast rival family predictions directly.\n- Do NOT propose a derived indicator that merely rescales a column without changing information (e.g., pure unit conversions) unless that rescaling is required by the estimand.\n- Every derived indicator MUST appear in exactly one `validation_code_blueprints[*]` via `blueprint_id_reference` and be computed inside the blueprint's `code` field using the `source_columns`. Downstream `handoff_checks[*].exposures` and `adjustment_set` may reference the derived column by its `name`.\n- If the dataset truly cannot support any useful derived indicator beyond the raw columns, emit an empty `derived_indicators: []` list and state why in `evidence_gaps`.\n\nAnalyst-controlled LabRunner loop (MANDATORY):\n- Declare `analyst_quality_standard` before handoff. It is your own scientific acceptance threshold for this handoff, not a Gatekeeper shortcut.\n- The standard must be dataset/design-specific enough to prevent weak/inconclusive runner output from being promoted: include required checks, artifact/blueprint expectations, and minimum method/accuracy scores when applicable. Prefer `require_all_handoff_checks_resolved=true` over requiring every scientific check to pass; non-pass outcomes are acceptable only when they are valid falsification/negative results or explicitly irrecoverable data/schema impossibilities with `resolution_status` evidence, not ambiguous inconclusive output.\n- When this lane is repairing a failed/degraded runner, read `role_plan.planner_metadata.validation_results`, `failed_runner_context`, and `analysis_request.failed_runner_context`; explicitly fix each failed check in the new handoff. Do not merely rerun the same blueprint.\n- LabRunner will evaluate your declared standard. If it is not satisfied, LabDirector should route back to Analyst for revision instead of entering final gate review.\n\nGenerate at least one concrete validation-code blueprint that satisfies the contract above and review it yourself before handoff. The blueprint must implement one named `handoff_checks` item and compute every derived indicator it is responsible for. The self-review must explicitly discuss data assumptions, specification risks, open-source agent/tool selection, derived-indicator robustness, your analyst_quality_standard, and whether the lab-runner should execute the blueprint as-is or revise it. Finish once you can return one useful analyst brief with at least one executable `handoff_checks` item, one `validation_code_blueprints` item, one `analyst_quality_standard`, and one `self_review` item for the current cycle pass. Do not keep exploring indefinitely."
    } else {
        ""
    };
    // The owner steers this programme through recorded directives rather than
    // through whatever I happened to paste into one role plan.
    let owner_clause = owner_directive_clause(&contract.cwd, &contract.cycle_id, &contract.role);
    let simulation_orders_clause = lab_director_simulation_orders_clause(contract, role_plan);
    let analyst_docs_clause = if contract.role == "analyst"
        && action_type != "runner_result_interpretation_followup"
    {
        "\nWhen method selection depends on a specific library's behaviour, or on an open-source agent or pipeline, consult primary documentation or repository READMEs before proposing code-heavy methods. Prefer official docs for pandas, NumPy, SciPy, statsmodels, scikit-learn, matplotlib, seaborn, and domain-specific packages selected through open_source_agent_discovery.\nOpen-source agent handoff requirements: `open_source_agent_discovery.candidates[*]` must include download_command, local_path, setup_commands, smoke_test_command, application_command, expected_outputs, debug_attempts, and evidence. `selected_open_source_analysis_agent` must repeat local_path, smoke_test_command, and application_command for the selected tool. For high-fit repository candidates, download or clone into a cycle scratch/tool cache, inspect README/LICENSE/examples/entrypoints/dependencies, generate or adapt any required config from selected dataset paths, and run a lightweight help/import/config-parse/smoke test when dependencies permit. For high-dimensional or large-scale analysis, a local generic single-library adapter is never enough to satisfy the selected-agent requirement: it may be recorded only as a rejected or auxiliary fallback unless a real external repository/workflow/domain package was downloaded or installed, inspected, smoke-tested, debugged as needed, and applied to the selected dataset through a repository-native workflow, skill, CLI, or domain-package function. Repository inventory, import checks, or CSV profiling alone do not count as application; the run must produce hypothesis-relevant outputs such as result.json, figures, tables, or a workflow report. Do not hardcode AutoBA or any specific repository; derive search queries from the active dataset modality, platform, identifier, hypothesis, and identification strategy. Record every failed or blocked command with stderr_excerpt and fix_or_blocker; do not claim successful execution until the command actually runs. Lab-runner executes selected smoke/application commands before validation blueprints and records `external_agent_runs`. If lab-runner failed, read `role_plan.planner_metadata.failed_runner_context` and repair path/config/dependency/flag/column-mapping issues before issuing the revised handoff."
    } else {
        ""
    };
    let engineer_install_clause = if contract.role == "engineer" {
        format!("{ENGINEER_INSTALL_CLAUSE}{ENGINEER_MEMORY_CLAUSE}")
    } else {
        String::new()
    };

    let scout_review_protocol = format!(
        "{}{}{}",
        native_scout_abstract_review_protocol(contract, role_plan),
        field_landscape_scout_clause(contract, role_plan),
        crate::labdirector::expert_selection_prompt_clause(contract, role_plan)
    );
    let python_clause = runtime_environment_clause();
    // A decision the director owes is not context to be reached eventually. This
    // renders it in the header, ahead of the role plan, because role plan keys are
    // serialised ALPHABETICALLY -- serde_json is built without preserve_order -- so
    // no amount of reordering the object moves it earlier.
    let experiment_decision_clause = {
        let pending = role_plan
            .and_then(|plan| plan.get("pending_experiment_requests"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        // The director's decision alone: a plan written before the role plan
        // stopped carrying requests to other roles must not hand a scout or a
        // reviewer the demand either.
        if pending.is_empty() || contract.role != "lab-director" {
            String::new()
        } else {
            // A previous lane answered these -- "All three experiment requests
            // are declined" -- in `summary`, and the ledger did not see it,
            // because the ledger reads one field. Telling the role where the
            // answer has to go is the half that was missing; repeating the
            // demand at a role that already answered is not.
            let answered_in_prose = pending.iter().any(|request| {
                request
                    .get("answered_in_prose_by")
                    .and_then(Value::as_array)
                    .map(|lanes| !lanes.is_empty())
                    .unwrap_or(false)
            });
            let shape_note = if answered_in_prose {
                " A previous lane decided these in prose, in `summary` or `rationale`, and the decision was lost: nothing reads those fields for a decision. Say it again in `experiment_request_decisions` and it will be recorded."
            } else {
                ""
            };
            let mut lines = String::new();
            for (index, request) in pending.iter().enumerate() {
                let claim = request
                    .get("claim_it_would_support")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let experiment = request.get("experiment").and_then(Value::as_str).unwrap_or("");
                lines.push_str(&format!(
                    "\n  {}. claim_it_would_support: {}\n     experiment: {}",
                    index + 1,
                    claim,
                    experiment
                ));
            }
            // OWNER DECISION 2026-12-04: a result the paper gate's novelty
            // referee judges below the venue's bar for significance comes
            // here as a request to extend the experiments
            // (src/reporting/document_reviews/venue_significance.js). It is
            // not the author's request, and declining it releases nothing.
            let significance = pending
                .iter()
                .filter(|request| {
                    request.get("raised_by").and_then(Value::as_str)
                        == Some("paper-gate:venue-significance")
                })
                .count();
            let significance_note = if significance == 0 {
                String::new()
            } else {
                format!(
                    " {} of them come(s) from the paper gate, not the author (claim_it_would_support begins `The result meets`): the novelty referee judged the result below the venue's bar for significance, and `why_current_evidence_is_short` and `extensions` in `pending_experiment_requests` say why and what the referee proposes. No wording raises such a result, and the venue gets this one extension (owner decision 2026-12-04): adopt it, and an analyst designs it; decline it, and the author moves the paper to a venue whose bar the result meets. If the result is still below the bar once the adopted extension has run, the paper is retargeted too, so adopt it only when you judge that one round can reach the bar, and decline it when the venue is set above what the programme can show. A request marked at_floor is different: its venue is at the owner's floor of venues (RA-L, ICRA, IROS, CoRL), there is nowhere lower to go, and the paper is paused until the research extends the result - a released benchmark, an independent workload; a decline does not release it, so a decline names the extension you will run instead. The design is yours either way.",
                    significance
                )
            };
            format!(
                "\n\nDECIDE THESE BEFORE ANYTHING ELSE. The programme has been asked to run {} experiment(s). You own that decision and nothing else in this cycle can settle it. Answer EVERY one in `experiment_request_decisions`, copying `claim_it_would_support` VERBATIM so the ledger can match it, with `adopt` or `decline` and a reason either way. For a request the author raised, declining is a perfectly good answer and releases the hold immediately; silence is not, because it cannot be told apart from not having read this.{}{}{}",
                pending.len(),
                significance_note,
                shape_note,
                lines
            )
        }
    };

    let render_prompt = |role_plan_text: &str, task_text: &str, truncation_note: &str| {
        format!(
            "You are a ResearchLab codex-agent lane.\nLane ID: {}\nRole: {}\nMode: {}\nOperate only within the allowed task scope.\nReturn concise structured output for Chronicle consumption.{}{}{}{}{}{}{}{}{}{}{} \n\nRole Plan:\n{}\n\nTask:\n{}",
            contract.lane_id,
            contract.role,
            contract.mode,
            format!("{}{}", role_expertise_clause(&contract.role), python_clause),
            format!(
                "{output_contract}{document_submission_clause}{}{paper_reproduction_clause}{}",
                writing_guide_clause(&contract.role, &contract.cwd),
                presentation_standard_clause(&contract.role, &contract.cwd)
            ),
            experiment_decision_clause.as_str(),
            owner_clause.as_str(),
            gatekeeper_focus_clause,
            figure_work_clause,
            format!("{analyst_docs_clause}{engineer_install_clause}{simulation_orders_clause}"),
            ABSTRACT_SCREENING_POLICY,
            RESEARCH_API_POLICY,
            scout_review_protocol,
            truncation_note,
            role_plan_text,
            task_text
        )
    };

    // Every context block that sits at the top level AND under planner_metadata
    // is rendered into the prompt twice and billed twice.
    //
    // MEASURED ON cycle-g-v79, over all 783 role plans in the cycle: 11.32 MB of
    // 87.07 MB — 13% of everything sent to the model — was byte-identical
    // duplication. gate_reviewer_context 3.26 MB, gate_restart_policy 2.47 MB,
    // previous_review_context 1.62 MB, chronicle_research_context 1.51 MB,
    // impact_first_hypothesis_mandate 1.09 MB, hypothesis_generation_policy
    // 0.92 MB. The gatekeeper is the worst hit: its top-level and metadata
    // copies of gate_reviewer_context, previous_review_context,
    // chronicle_research_context and reference_resources are all paired.
    //
    // Dropped at the PROMPT boundary only. The role plan on disk is untouched,
    // so every Rust and JS reader still sees both copies; only the model stops
    // reading the same block twice.
    //
    // The budget runs FIRST, and for every role. The nine-key cap table it
    // replaces sat behind `if role != "lab-director" { return }`, so on
    // cycle-g-v89 the gatekeeper broke its own caps on 373 of 374 plans. It also
    // ran on `planner_metadata` alone, while the largest blocks in the cycle sat
    // at the top level -- and trimming one placement and not the other makes the
    // two differ, which is exactly what stops the dedupe below from collapsing
    // them. See runtime/prompt_budget.rs.
    let role_plan_path = contract.task_file.parent().map(|dir| dir.join("role-plan.json"));
    let (budgeted_role_plan, budget_outcome) = apply_prompt_context_budget(
        compacted_role_plan.unwrap_or(Value::Null),
        role_plan_path.as_deref(),
    );
    let mut role_plan_value = attach_scout_search_journal(
        drop_gatekeeper_dataset_catalog(
            drop_duplicated_planner_metadata(budgeted_role_plan),
            &contract.role,
        ),
        contract,
    );
    prefer_decision_memory(&mut role_plan_value);
    let mut role_plan_text = render_role_plan(&role_plan_value);
    // The budget note is not a truncation note, and the fallbacks below must not
    // erase it: a role handed a shortened block needs to know where the rest is
    // whether or not the prompt then also overflowed.
    let budget_clause = budget_note(&budget_outcome);
    let mut truncation_note = budget_clause.clone();
    let mut prompt_text = render_prompt(&role_plan_text, &task_text, &truncation_note);

    if prompt_text.len() > max_prompt_bytes {
        if let Some(obj) = role_plan_value.as_object_mut() {
            obj.remove("validation_results");
            obj.remove("analysis_traces");
            obj.remove("queries");
            if let Some(metadata) = obj
                .get_mut("planner_metadata")
                .and_then(Value::as_object_mut)
            {
                metadata.remove("candidate_hypotheses");
                metadata.remove("open_validation_gaps");
                metadata.remove("challenge_questions");
                metadata.remove("recommended_actions");
            }
        }
        role_plan_text = render_role_plan(&role_plan_value);
        truncation_note = format!(
            "{budget_clause}\nPrompt note: oversized planning context was compacted aggressively before dispatch."
        );
        prompt_text = render_prompt(&role_plan_text, &task_text, &truncation_note);
    }

    if prompt_text.len() > max_prompt_bytes {
        task_text = truncate_chars(&task_text, 8_000);
        truncation_note = format!(
            "{budget_clause}\nPrompt note: oversized planning context and task text were compacted aggressively before dispatch. Focus on the highest-value deliverable only."
        );
        prompt_text = render_prompt(&role_plan_text, &task_text, &truncation_note);
    }

    if prompt_text.len() > max_prompt_bytes {
        // Deep fallback keeps only the minimum fields the lane needs. For the
        // analyst we preserve dataset_bundle + knowledge_graph because the
        // analyst cannot propose derived indicators without knowing what
        // columns exist and which relationships have already been charted.
        role_plan_text = match role_plan_value {
            Value::Object(ref obj) => {
                let mut digest = json!({
                    "lane_id": obj.get("lane_id").cloned().unwrap_or(Value::Null),
                    "role": obj.get("role").cloned().unwrap_or(Value::Null),
                    "action_type": obj.get("action_type").cloned().unwrap_or(Value::Null),
                    "objective": obj.get("objective").cloned().unwrap_or(Value::Null),
                    "followup_description": obj.get("followup_description").cloned().unwrap_or(Value::Null),
                    "assigned_hypotheses": obj.get("assigned_hypotheses").cloned().unwrap_or(json!([])),
                    "target_rubric": obj.get("target_rubric").cloned().unwrap_or(Value::Null),
                    "current_score": obj.get("current_score").cloned().unwrap_or(Value::Null),
                    "target_score": obj.get("target_score").cloned().unwrap_or(Value::Null),
                });
                for key in [
                    "search_agent_contract",
                    "screening_objective",
                    "source_lane_id",
                    "literature_review_source_dir",
                    "next_search_decisions",
                    "previous_review_context",
                    "chronicle_research_context",
                    "gate_reviewer_context",
                    "review_context_policy",
                    "open_source_analysis_agent_discovery",
                ] {
                    if let Some(value) = obj.get(key) {
                        digest[key] = value.clone();
                    }
                }
                if contract.role == "gatekeeper" {
                    if let Some(metadata) = obj.get("planner_metadata") {
                        let mut meta = json!({});
                        for key in [
                            "review_action",
                            "previous_review_context",
                            "chronicle_research_context",
                            "must_read_previous_review_comments",
                            "must_read_chronicle_research_context",
                        ] {
                            if let Some(value) = metadata.get(key) {
                                meta[key] = value.clone();
                            }
                        }
                        if meta.as_object().map_or(false, |m| !m.is_empty()) {
                            digest["planner_metadata"] = meta;
                        }
                    }
                }
                if matches!(contract.role.as_str(), "analyst" | "lab-director") {
                    if let Some(bundle) = obj.get("dataset_bundle") {
                        digest["dataset_bundle"] = bundle.clone();
                    }
                    if let Some(context) = obj.get("materialized_dataset_context") {
                        digest["materialized_dataset_context"] = context.clone();
                    }
                    if let Some(metadata) = obj.get("planner_metadata") {
                        let mut meta = json!({});
                        for key in [
                            "knowledge_graph",
                            "reasoning_graph",
                            "data_graph",
                            "dataset_root",
                            "dataset_mapping",
                            "selected_dataset_bundle",
                            "candidate_datasets",
                            "materialized_bundle_mandate",
                            "open_source_analysis_agent_mandate",
                            "require_open_source_analysis_agent_discovery",
                            "validation_results",
                            "failed_runner_context",
                            "analysis_request",
                            // The lead gate's inputs; without them no selection
                            // this lane makes can be applied.
                            "field_landscape",
                            "expert_selection",
                            "expert_selection_contract",
                            // Orders standing from earlier decisions.
                            "work_orders",
                            // The owner's standing direction (labdirector::owner_direction).
                            "owner_direction",
                            // Every director decision so far (labdirector::decision_ledger).
                            "decision_memory",
                            // What earlier directors committed the cycle to.
                            "commitments",
                        ] {
                            if let Some(value) = metadata.get(key) {
                                meta[key] = value.clone();
                            }
                        }
                        if meta.as_object().map_or(false, |m| !m.is_empty()) {
                            digest["planner_metadata"] = meta;
                        }
                    }
                    if contract.role == "analyst" {
                        if let Some(instructions) = obj.get("derived_indicator_instructions") {
                            digest["derived_indicator_instructions"] = instructions.clone();
                        }
                    } else if contract.role == "lab-director" {
                        for key in [
                            "cycle_memory_context",
                            "agent_mailbox_context",
                            "agent_communication_digest_context",
                            "research_notes_context",
                            "context_budget_policy",
                            "context_input_trace",
                            "research_notes_contract",
                        ] {
                            if let Some(value) = obj.get(key) {
                                digest[key] = value.clone();
                            }
                        }
                    }
                }
                serde_json::to_string_pretty(&digest)?
            }
            _ => "null".to_string(),
        };
        task_text = truncate_chars(&task_text, 4_000);
        truncation_note = format!(
            "{budget_clause}\nPrompt note: only a minimal role-plan digest is included because the full context exceeded the Codex input limit. Prioritize the explicit deliverable over exhaustive context coverage."
        );
    }

    // Harness-level delivery check: never send an agent to a key that is not there.
    {
        // role_plan_value, not the pre-dedupe copy: this is the plan the agent is
        // actually handed, so a key dropped upstream still counts as missing.
        let missing = unresolved_role_plan_references(&prompt_text, &role_plan_value);
        if !missing.is_empty() {
            truncation_note = format!(
                "{}
Prompt note: this prompt references role_plan fields that are NOT present in the role plan you were given — {}. Do not go looking for them; treat any instruction that depends on them as stated in full in this prompt or not stated at all. This is a harness delivery gap, not a hidden instruction.",
                truncation_note,
                missing.join(", ")
            );
        }
    }

    let (prompt_text, _, _, _) = fit_prompt_to_byte_limit(
        &render_prompt,
        &role_plan_text,
        &task_text,
        &truncation_note,
        max_prompt_bytes,
    );

    Ok(pin_owner_direction(prompt_text, role_plan))
}

/// Put the owner's standing direction where a long prompt is reliably read: first,
/// and again last, outside everything the size limit may cut.
///
/// The direction also travels in `planner_metadata.owner_direction`, but that sits
/// in the middle of a prompt of some 300 KB, and the role plan is what gets
/// compacted or reduced to a digest when the prompt is too large. Position matters
/// in long contexts -- information at the start and the end is used far more
/// reliably than the same information in the middle (Liu et al., "Lost in the
/// Middle", TACL 2023), and restating an instruction is the strongest measured
/// counter to instruction drift (Li et al., COLM 2024). So the pinned text is
/// added after the fit, by construction present whatever was truncated.
pub(crate) fn pin_owner_direction(prompt: String, role_plan: Option<&Value>) -> String {
    let Some(direction) = role_plan
        .and_then(|plan| plan.get("planner_metadata"))
        .and_then(|metadata| metadata.get("owner_direction"))
    else {
        return prompt;
    };
    let text = direction.get("text").and_then(Value::as_str).unwrap_or("").trim();
    if text.is_empty() {
        return prompt;
    }
    let issued = direction.get("issued_at").and_then(Value::as_str).unwrap_or("an earlier date");
    let rule = direction.get("rule").and_then(Value::as_str).unwrap_or("");
    format!(
        "OWNER STANDING DIRECTION (in force; issued {issued}). {rule}\n\n{text}\n\n-----\n\n{prompt}\n\n-----\nBEFORE YOU ANSWER: the owner's standing direction at the top of this prompt is in force. Your decision carries it forward, or says exactly what blocks it and the smallest change that would make it feasible. The direction, restated:\n\n{text}\n"
    )
}

pub(crate) fn build_codex_context_retry_prompt(
    contract: &LaneContract,
    role_plan: Option<&Value>,
    stdout: &str,
    stderr: &str,
    output_last_message: &str,
) -> Result<String> {
    let max_prompt_bytes = codex_max_prompt_bytes().min(260_000);
    let role_plan_value = attach_scout_search_journal(
        role_plan
            .map(compact_role_plan_for_prompt)
            .unwrap_or(Value::Null),
        contract,
    );
    let role_plan_text =
        truncate_utf8_bytes(&serde_json::to_string_pretty(&role_plan_value)?, 90_000);
    let task_text = truncate_utf8_bytes(
        &fs::read_to_string(&contract.task_file).unwrap_or_default(),
        3_000,
    );
    let failure_excerpt = truncate_utf8_bytes(
        &format!("stdout:\n{stdout}\n\nstderr:\n{stderr}\n\nlast_message:\n{output_last_message}"),
        6_000,
    );
    let scout_review_protocol = format!(
        "{}{}{}",
        native_scout_abstract_review_protocol(contract, role_plan),
        field_landscape_scout_clause(contract, role_plan),
        crate::labdirector::expert_selection_prompt_clause(contract, role_plan)
    );
    let prompt = format!(
        "You are a ResearchLab codex-agent lane retrying after the previous request exceeded Codex input limits.\nLane ID: {}\nRole: {}\nMode: {}\n\nRetry policy:\n- Do not ask for more context.\n- Use only this compact digest and the current-lane artifacts explicitly named by its execution protocol.\n- Return concise structured JSON or the smallest useful structured summary for downstream recovery.\n- Preserve the scientific/execution decision value; omit raw listings, transcripts, and large file previews.\n{}{}{}{}\nPrevious failure excerpt:\n{}\n\nCompact Role Plan Digest:\n{}\n\nTask Digest:\n{}",
        contract.lane_id, contract.role, contract.mode,
        runtime_environment_clause(), ABSTRACT_SCREENING_POLICY, RESEARCH_API_POLICY, scout_review_protocol,
        failure_excerpt, role_plan_text, task_text
    );
    Ok(truncate_utf8_bytes(&prompt, max_prompt_bytes))
}

/// Remove `planner_metadata.X` when it is byte-identical to top-level `X`.
///
/// Prompt-side only — see the call site for the cycle-g-v79 measurement. The
/// top-level copy is the one kept, because that is the name the reviewer and
/// director instructions refer to.
///
/// `research_notes_contract` is exempt: it is the one duplicated key this repo
/// actually reads back off `planner_metadata`, and at 0.22 MB it is not worth
/// the risk of proving otherwise.
/// The gatekeeper scores a finished result; it does not choose data.
///
/// MEASURED ON cycle-g-v79: `candidate_datasets` was 4.08 MB across the 270
/// gatekeeper role plans, 14% of everything that role read — the single largest
/// line in a reviewer's input. It exists so the ANALYST can match hypothesis
/// variables against `candidate_datasets[].csvs[].columns` and so the lab-runner
/// can trace its dataset_root; a rubric reviewer uses neither.
///
/// Dropped at the prompt boundary for gatekeepers only, and named in the plan.
/// The dataset actually used still reaches the reviewer through the validation
/// evidence and the lead's own `dataset_or_accession`, so a reproducibility
/// score can still be earned or refused on provenance.
fn drop_gatekeeper_dataset_catalog(mut role_plan: Value, role: &str) -> Value {
    if role != "gatekeeper" {
        return role_plan;
    }
    let Some(metadata) = role_plan
        .get_mut("planner_metadata")
        .and_then(Value::as_object_mut)
    else {
        return role_plan;
    };
    if metadata.remove("candidate_datasets").is_some() {
        metadata.insert(
            "candidate_datasets_omitted".to_string(),
            json!("dataset catalog is analyst/lab-runner context; score the evidence in validation_results"),
        );
    }
    role_plan
}

fn drop_duplicated_planner_metadata(mut role_plan: Value) -> Value {
    const KEEP: [&str; 1] = ["research_notes_contract"];
    let Some(object) = role_plan.as_object() else {
        return role_plan;
    };
    let Some(metadata) = object.get("planner_metadata").and_then(Value::as_object) else {
        return role_plan;
    };
    let duplicated: Vec<String> = metadata
        .iter()
        .filter(|(key, value)| {
            !KEEP.contains(&key.as_str()) && object.get(key.as_str()) == Some(*value)
        })
        .map(|(key, _)| key.clone())
        .collect();
    if duplicated.is_empty() {
        return role_plan;
    }
    if let Some(metadata) = role_plan
        .get_mut("planner_metadata")
        .and_then(Value::as_object_mut)
    {
        for key in &duplicated {
            metadata.remove(key);
        }
        // Say what was removed rather than letting a block vanish silently.
        metadata.insert(
            "deduplicated_against_role_plan_top_level".to_string(),
            json!(duplicated),
        );
    }
    role_plan
}

#[cfg(test)]
mod prompt_dedupe_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paper_writers_and_reviewers_share_the_reproducibility_convention() {
        // MEASURED ON cycle-a-20260919, 2026-12-03: Reviewer 2417
        // rejected the manuscript additions Reviewer 2418 needed to see.
        let temp = tempfile::tempdir().unwrap();
        let task_file = temp.path().join("task.md");
        std::fs::write(&task_file, "paper review").unwrap();
        let prompt = |role: &str, action: &str, rubric: &str| {
            let contract: LaneContract = serde_json::from_value(json!({
                "cycle_id": "cyc", "lane_id": format!("followup-{role}-1"), "role": role,
                "runtime_class": "codex-agent", "mode": "read-write-scoped",
                "cwd": temp.path(), "task_file": task_file,
            })).unwrap();
            let plan = json!({ "action_type": action, "planner_metadata": { "target_rubric": rubric } });
            build_codex_prompt(&contract, Some(&plan)).unwrap()
        };
        let author = prompt("author", FULL_DRAFT_ACTION, "full_draft");
        assert!(author.contains(PAPER_REPRODUCIBILITY_CONVENTION));
        assert!(author.contains("set top-level reproduction_archive"));
        // The illustrator who redraws a figure hands back the archive that draws it.
        for (action, rubric) in [("figure_submission_discipline_followup", REVIEW_ROUND_RUBRIC), (FULL_FIGURE_SET_ACTION, "full_figure_set")] {
            let illustrator = prompt("illustrator", action, rubric);
            assert!(illustrator.contains(ILLUSTRATOR_REPRODUCTION_HANDOFF), "{action}");
            assert!(!illustrator.contains(AUTHOR_REPRODUCTION_HANDOFF), "{action}");
        }
        for (action, rubric) in [
            ("writing_guide_review", "writing_guide"),
            ("paper_referee_novelty_review", "referee_novelty"),
            ("paper_referee_experiments_review", "referee_experiments"),
            ("paper_referee_meta_review", "referee_meta"),
        ] {
            let review = prompt("gatekeeper", action, rubric);
            assert!(review.contains(PAPER_REPRODUCIBILITY_CONVENTION), "{action}");
            assert!(review.contains("reproduction_archive_sha256 in review_evidence"), "{action}");
        }
    }

    // OWNER DECISION 2026-12-03: the paper is written whole before it is repaired.
    #[test]
    fn the_whole_paper_stages_get_their_task_their_time_and_a_lighter_prompt() {
        let temp = tempfile::tempdir().unwrap();
        let lane = temp.path().join("lanes/cyc/followup-author-322");
        std::fs::create_dir_all(&lane).unwrap();
        let task_file = lane.join("task.md");
        std::fs::write(&task_file, "write the paper").unwrap();
        let contract_for = |role: &str| -> LaneContract {
            serde_json::from_value(json!({
                "cycle_id": "cyc", "lane_id": format!("followup-{role}-322"), "role": role,
                "runtime_class": "codex-agent", "mode": "read-write-scoped",
                "cwd": temp.path(), "task_file": task_file,
                "output_artifact": null, "fallback_strategy": null,
            }))
            .unwrap()
        };
        let review = json!({"paper": {
            "paper_path": "papers/p.json", "blockers": ["b"], "comments": ["c"],
            "recommended_followup_actions": ["dup"], "author_gate": {"x": 1}, "figure_gate": {"x": 1},
            "paper_integration_gate": {"x": 1},
        }});
        let plan = |action: &str| json!({
            "action_type": action,
            "cycle_memory_context": {"memory_excerpt": "HOW THE RESEARCH WAS RUN"},
            "document_review_context": review,
            "planner_metadata": {
                "blocker_reasons": ["R3: the abstract opens with notation"],
                "evidence_catalog": {"catalog_md": "state/cyc-evidence-catalog.md"},
                "document_review_context": review,
                // As the dispatcher writes it: the review's action under the queued one.
                "review_action": {"type": action, "review_action": {"type": action,
                    "writing_stage": {"draft_key": "k", "draft_lane": "followup-author-322"}}},
            },
        });
        let draft = build_codex_prompt(&contract_for("author"), Some(&plan(FULL_DRAFT_ACTION))).unwrap();
        assert!(draft.contains("WRITE THE WHOLE PAPER"));
        assert!(draft.contains("what you submit REPLACES the manuscript"));
        let lane_text = lane.display().to_string();
        assert!(draft.contains(&format!("node scripts/preview_paper.js --cycle cyc --draft {lane_text}/draft.json --action paper_full_draft")));
        assert!(!draft.contains("{lane_dir}") && !draft.contains("{cycle_id}"));
        assert!(draft.contains("this lane returns the whole manuscript") && !draft.contains("For a focused repair"));
        for gone in ["HOW THE RESEARCH WAS RUN", "\"author_gate\"", "\"recommended_followup_actions\"", "\"comments\""] {
            assert!(!draft.contains(gone), "{gone} is still in a full-draft prompt");
        }
        assert!(draft.contains("papers/p.json") && draft.contains("R3: the abstract opens with notation"));

        let figures = build_codex_prompt(&contract_for("illustrator"), Some(&plan(FULL_FIGURE_SET_ACTION))).unwrap();
        // Who the illustrator is comes before anything it is asked to return.
        assert!(figures.contains("Return concise structured output for Chronicle consumption.\n\nWHO YOU ARE. You are this paper's scientific illustrator"));
        assert!(figures.contains("DRAW THE WHOLE FIGURE SET"));
        assert!(figures.contains("--role illustrator --action paper_figure_full_set"));
        let draft_result = lane.parent().unwrap().join("followup-author-322").join("result.json").display().to_string();
        assert!(figures.contains(&format!("written again in full by followup-author-322. That lane's reply is {draft_result}")));
        assert!(!figures.contains("{draft_lane}") && !figures.contains("{draft_result}"));
        assert!(!figures.contains("the paper keeps the rest of its inventory"), "a full set is not a merge");
        assert!(!figures.contains("the rest of the inventory stays"), "a full set is not a merge");

        // A repair keeps the review's comments and loses only the repeats.
        let repair = build_codex_prompt(&contract_for("author"), Some(&plan("paper_high_impact_followup"))).unwrap();
        assert!(!repair.contains("WRITE THE WHOLE PAPER"));
        assert!(repair.contains("For a focused repair"));
        // MEASURED ON cycle-a-20260919, 2026-12-03: the author
        // received review 2411's caption finding without a way to publish it.
        assert!(repair.contains("figure_caption_revisions array"));
        assert!(repair.contains("id, image_path, previous_caption, and caption"));
        assert!(repair.contains("\"comments\"") && !repair.contains("\"author_gate\""));
        assert!(!repair.contains("HOW THE RESEARCH WAS RUN"));
        // Other roles keep their context.
        let director = build_codex_prompt(&contract_for("lab-director"), Some(&plan("lab_director_requery_followup"))).unwrap();
        assert!(director.contains("HOW THE RESEARCH WAS RUN"));

        // The lane that answers a review round reads the round as its task.
        let round = |action: &str, repair: Value| json!({
            "action_type": action,
            "planner_metadata": {
                "target_rubric": "review_round",
                "figure_repair_request": repair,
                "review_action": {"type": action, "review_action": {
                    "type": action, "target_rubric": "review_round",
                    "blocker_reasons": ["the availability statement names no archive", "referee MUST (Results): the second contrast is absent", " "],
                }},
            },
        });
        let answer = build_codex_prompt(&contract_for("author"), Some(&round("paper_high_impact_followup", Value::Null))).unwrap();
        assert!(answer.contains("ANSWER THE WHOLE REVIEW ROUND"));
        assert!(answer.contains("The 2 findings are numbered below."));
        // The round says which review it answers once the review is numbered.
        assert!(!answer.contains("the cycle aims to pass within"));
        let mut numbered = round("paper_high_impact_followup", Value::Null);
        numbered["planner_metadata"]["review_action"]["review_action"]["review_round"] = json!({"number": 4, "target": 20});
        let paced = build_codex_prompt(&contract_for("author"), Some(&numbered)).unwrap();
        assert!(paced.contains("This is the answer to review 4 of this paper, and the cycle aims to pass within 20 reviews"));
        assert!(answer.contains("1. the availability statement names no archive\n2. referee MUST (Results): the second contrast is absent"));
        assert!(!answer.contains("Return in figures each figure you redraw"));
        let redraw = build_codex_prompt(&contract_for("illustrator"), Some(&round("figure_submission_discipline_followup", Value::Null))).unwrap();
        assert!(redraw.contains("ANSWER THE WHOLE REVIEW ROUND") && redraw.contains("for the illustrator, that lane is this one"));
        assert!(redraw.contains("Return in figures each figure you redraw, under its published id"));
        assert!(!redraw.contains("This is an individual repair"));
        // One finding's own action is not a round, and neither is another role's.
        assert!(!repair.contains("ANSWER THE WHOLE REVIEW ROUND"));
        let reviewer = build_codex_prompt(&contract_for("gatekeeper"), Some(&round("writing_guide_review", Value::Null))).unwrap();
        assert!(!reviewer.contains("ANSWER THE WHOLE REVIEW ROUND"));

        // What the reviewers suggested without requiring it is listed apart
        // from the findings, once, for a round and for one finding's own lane.
        let suggested = |action: &str, rubric: &str| json!({
            "action_type": action,
            "planner_metadata": {
                "target_rubric": rubric,
                "review_action": {"type": action, "review_action": {
                    "type": action, "target_rubric": rubric,
                    "blocker_reasons": ["W5 (Results): the mirrored interval is not called nominal", "R27 (Methods): short sentences"],
                    "suggested_revisions": ["referee (novelty and significance) SHOULD: cite the task-matched study in Related Work", " "],
                }},
            },
        });
        for rubric in ["review_round", "writing_guide_text"] {
            let author = build_codex_prompt(&contract_for("author"), Some(&suggested("paper_high_impact_followup", rubric))).unwrap();
            assert!(author.contains("WHAT THE REVIEWERS SUGGESTED AND DID NOT REQUIRE (1)."), "{rubric}");
            assert!(author.contains("S1. referee (novelty and significance) SHOULD: cite the task-matched study in Related Work"), "{rubric}");
            assert_eq!(author.matches("cite the task-matched study").count(), 1, "{rubric}");
            assert!(author.contains("A reference you add is verified"), "{rubric}");
        }
        let drawn = build_codex_prompt(&contract_for("illustrator"), Some(&suggested("figure_submission_discipline_followup", "review_round"))).unwrap();
        assert!(drawn.contains("no reason to redraw a figure or a panel it does not name"));
        assert!(!answer.contains("WHAT THE REVIEWERS SUGGESTED"));
        let reader = build_codex_prompt(&contract_for("gatekeeper"), Some(&suggested("writing_guide_review", "writing_guide"))).unwrap();
        assert!(!reader.contains("WHAT THE REVIEWERS SUGGESTED"));

        use crate::runtime::codex_timeout_seconds;
        assert_eq!(codex_timeout_seconds(&contract_for("author"), Some(&plan(FULL_DRAFT_ACTION))), 5_400);
        assert_eq!(codex_timeout_seconds(&contract_for("illustrator"), Some(&plan(FULL_FIGURE_SET_ACTION))), 7_200);
        // A round is every finding at once; one finding's repair keeps the default.
        assert_eq!(codex_timeout_seconds(&contract_for("author"), Some(&round("paper_high_impact_followup", Value::Null))), 2_400);
        assert_eq!(codex_timeout_seconds(&contract_for("author"), Some(&plan("paper_high_impact_followup"))), 1_200);
        // The illustrator designs, draws and criticises every figure it touches
        // (docs/presentation-standard.md, section 4.1), a round or one repair.
        let compose = json!({"action_type": "figure_submission_discipline_followup", "planner_metadata": {"target_rubric": "figure_set_composition"}});
        for illustrator_plan in [round("paper_high_impact_followup", Value::Null), plan("paper_high_impact_followup"), compose.clone()] {
            assert_eq!(codex_timeout_seconds(&contract_for("illustrator"), Some(&illustrator_plan)), 3_600);
        }
        assert_eq!(codex_timeout_seconds(&contract_for("author"), Some(&compose)), 1_200);
        // The reviewer reads the guide and the standard, the PDF page by page and every figure.
        assert_eq!(codex_timeout_seconds(&contract_for("gatekeeper"), Some(&round("writing_guide_review", Value::Null))), 2_400);

        // OWNER DECISION 2026-12-03: main figures are composites (writing guide
        // section 8). MEASURED ON cycle-a-20260919 (paper v0215): four
        // figures at one column's width, two of them a single panel lettered
        // "a" on the same question; the plan asked for "one entry for every
        // figure the argument needs" and the set was drawn "in the venue's
        // column".
        assert!(draft.contains("Plan the figures as a storyboard in manuscript.figures"));
        assert!(draft.contains("it answers ONE question of the argument"));
        assert!(draft.contains("A result that would stand as a figure of one panel is a panel of the figure whose question it answers"));
        assert!(draft.contains("cite the panel a sentence rests on by its letter (\"Figure 2b\")"));
        assert!(draft.contains("\"panels\": [{\"letter\": \"a\", \"shows\": \"what the panel shows and the quantities it plots\""));
        assert!(!draft.contains("one entry for every figure the argument needs"));
        assert!(figures.contains("as one composite with the panels it lists"));
        assert!(figures.contains("in that figure's replaces the ids it took in"));
        assert!(figures.contains("at the venue's full text width (both columns of a two-column class)"));
        assert!(figures.contains("You have 120 minutes of wall clock for this lane"));
        assert!(figures.contains("fix the paper's one style sheet and write each figure's design brief"));
        assert!(figures.contains("as tall as its panels need and no taller"));
        for part in [
            "THE KIT HAS NO LOOK OF ITS OWN (MANDATORY; owner decision 2026-12-03)",
            "call use_style(that path) before the first Figure in every generator",
            "the paper review holds a figure built without one, and a set built with two",
            "WHAT THIS MACHINE GIVES YOU. `pdftoppm -r 150 -png FILE.pdf PREFIX`",
            "a mark in the plotting library's default colours",
            "a plot panel that shows fewer than twelve values, or a repeated frame that shows fewer than four",
            "A PANEL IS FOR WHAT A SENTENCE CANNOT CARRY (presentation standard F2, F4)",
            "When a panel is refused, do not pad it",
            "measure(), which returns what each panel shows as the checks count it",
        ] {
            assert!(ILLUSTRATOR_OUTPUT_CONTRACT.contains(part), "{part}");
        }
        assert!(!ILLUSTRATOR_OUTPUT_CONTRACT.contains("one palette with the accent hue on the method"));
        // The stage hands the illustrator the kit and the paper whose class sets the canvas.
        assert!(figures.contains("built on the figure kit (Output Contract below; canvas = venue_canvas_from_paper("));
        assert!(!figures.contains("{paper_json}"));
        for part in [
            "BUILD EVERY FIGURE WITH THE FIGURE KIT (MANDATORY; writing guide sections 8.3 to 8.7). drivers/figures/figure_kit.py",
            "do not copy or edit it",
            "never by shrinking the type, and never by drawing the figure without the kit",
            // OWNER DECISION 2026-12-04: the grid, and the axes of the panels in line.
            "EVERY FRAME LIES ON THE GRID, AND THE AXES LINE UP (OWNER DECISION 2026-12-04; presentation standard F3)",
            "divide a panel with frames() or multiples()",
            "A figure a kit before version 5 built is built again.",
            "\"manifest\": \"the .manifest.json the figure kit wrote beside the image\"",
            "a main figure with no manifest, or whose image was changed after its checks ran, is held",
        ] {
            assert!(ILLUSTRATOR_OUTPUT_CONTRACT.contains(part), "{part}");
        }
        assert!(!ILLUSTRATOR_OUTPUT_CONTRACT.contains("MEASURE THE LAYOUT, DO NOT EYEBALL IT"));
        assert!(!figures.contains("in the venue's column"));
        assert!(figures.contains("COMPOSE THE SET: ONE QUESTION PER FIGURE, SEVERAL PANELS PER QUESTION (MANDATORY"));
        assert!(figures.contains("The paper review holds a main figure that has fewer than two panels."));
        assert!(figures.contains("\"span\": \"text|column"));
        assert!(redraw.contains("the other ids in its replaces and in remove_figure_ids"));
        // The reviewer of the figures holds the paper on how the set is composed.
        for held in ["no main figure is a single panel", "a figure set that is not composed as section 8 requires", "a declared panel that is not in the image is a violation"] {
            assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains(held), "{held}");
        }
    }

    // OWNER DECISION 2026-12-03: the gate judges the paper's quality. The two
    // referees and the meta-reviewer of the writing guide's section 10
    // (src/reporting/document_reviews/referee_review.js).
    #[test]
    fn the_referees_and_the_meta_reviewer_get_their_task_and_their_time() {
        let temp = tempfile::tempdir().unwrap();
        let lane = temp.path().join("lanes/cyc/followup-gatekeeper-3001");
        std::fs::create_dir_all(&lane).unwrap();
        let task_file = lane.join("task.md");
        std::fs::write(&task_file, "referee the paper").unwrap();
        let contract: LaneContract = serde_json::from_value(json!({
            "cycle_id": "cyc", "lane_id": "followup-gatekeeper-3001", "role": "gatekeeper",
            "runtime_class": "codex-agent", "mode": "read-write-scoped",
            "cwd": temp.path(), "task_file": task_file,
            "output_artifact": null, "fallback_strategy": null,
        }))
        .unwrap();
        let plan = |action: &str, rubric: &str| json!({
            "action_type": action,
            "planner_metadata": {
                "target_rubric": rubric,
                "referee_review_request": {"paper_hash": "h1", "angle": "a", "paper_tex_path": "papers/guide-reviews/cyc/h1/paper.tex"},
            },
        });
        let novelty = build_codex_prompt(&contract, Some(&plan("paper_referee_novelty_review", "referee_novelty"))).unwrap();
        assert!(novelty.contains("JUDGE THE CASE THE PAPER MAKES FOR ITS CLAIM") && !novelty.contains("{standard}"));
        assert!(novelty.contains("MOCK REFEREE REVIEW (MANDATORY FOR THIS REVIEW)"));
        assert!(novelty.contains("YOUR ANGLE: NOVELTY AND SIGNIFICANCE") && !novelty.contains("YOUR ANGLE: EXPERIMENTS"));
        assert!(!novelty.contains("{angle}"));
        assert!(novelty.contains("WRITE it to referee-review.json in this lane directory"));
        assert!(novelty.contains("\"must\": [{\"where\""));
        assert!(novelty.contains("A MUST never orders a new experiment"));
        assert!(novelty.contains("CHECK THE PREVIOUS REVIEW FIRST"));
        assert!(novelty.contains("A judgement the previous referee let stand is not reopened as a MUST"));
        assert!(novelty.contains("the pages it uses against the length the venue allows"));
        assert!(!novelty.contains("You are not scoring the science here"), "this reviewer does score the science");

        let experiments = build_codex_prompt(&contract, Some(&plan("paper_referee_experiments_review", "referee_experiments"))).unwrap();
        assert!(experiments.contains("YOUR ANGLE: EXPERIMENTS AND STATISTICS") && !experiments.contains("YOUR ANGLE: NOVELTY"));
        assert!(experiments.contains("Recompute a sample of the headline numbers from their data files"));

        let meta = build_codex_prompt(&contract, Some(&plan("paper_referee_meta_review", "referee_meta"))).unwrap();
        assert!(meta.contains("MOCK REVIEW META-REVIEW (MANDATORY FOR THIS REVIEW)"));
        assert!(meta.contains("WRITE it to referee-meta-review.json in this lane directory"));
        assert!(meta.contains("\"status\": \"confirmed|partly|not_confirmed\""));
        assert!(!meta.contains("MOCK REFEREE REVIEW"));

        // The writing-guide reviewer keeps its own task, and no other role is a referee.
        let guide = build_codex_prompt(&contract, Some(&plan("writing_guide_review", "writing_guide"))).unwrap();
        assert!(guide.contains("WRITING-GUIDE REVIEW") && !guide.contains("MOCK REFEREE REVIEW"));
        assert_eq!(referee_review_clause("novelty"), None);

        // OWNER DECISION 2026-12-04: the concept figure has a reviewer of its
        // own, who looks before reading and is none of the other reviewers.
        let concept = build_codex_prompt(&contract, Some(&plan("paper_concept_figure_review", "concept_figure"))).unwrap();
        for part in [
            "CONCEPT FIGURE REVIEW (MANDATORY FOR THIS REVIEW; OWNER DECISION 2026-12-04)",
            "The bar is section 4.3 of docs/presentation-standard.md",
            "FIRST LOOK, BEFORE YOU READ ANY OF THE PAPER",
            "Score C1 to C8 of section 4.3 from 1 to 5, where 4 is the bar",
            "Say what must become visible and never how to draw it",
            "\"angle\": \"concept_figure\"",
            "\"criteria\": {\"C1\"",
            "WRITE it to referee-review.json in this lane directory",
        ] {
            assert!(concept.contains(part), "{part}");
        }
        assert!(!concept.contains("{standard}"));
        assert!(!concept.contains("MOCK REFEREE REVIEW") && !concept.contains("WRITING-GUIDE REVIEW"));
        assert!(!concept.contains("reproduction_archive_sha256"), "a picture's review is not bound to the archive");
        assert!(!novelty.contains("CONCEPT FIGURE REVIEW"));

        use crate::runtime::codex_timeout_seconds;
        for action in crate::runtime::codex_policy::REFEREE_REVIEW_ACTIONS {
            assert_eq!(codex_timeout_seconds(&contract, Some(&plan(action, "referee_novelty"))), 2_400, "{action}");
        }
    }

    // OWNER DECISION 2026-12-01: the writing guide v15, split by role.
    #[test]
    fn author_and_illustrator_each_get_their_part_of_the_writing_guide() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(writing_guide_clause("author", dir.path()), "", "no guide in the tree, no clause");
        std::fs::create_dir_all(dir.path().join("docs/writing-guide")).unwrap();
        for file in ["author.md", "illustrator.md"] {
            std::fs::write(dir.path().join("docs/writing-guide").join(file), "guide").unwrap();
        }
        let author = writing_guide_clause("author", dir.path());
        assert!(author.contains("docs/writing-guide/author.md") && author.contains("owns the figures"));
        let illustrator = writing_guide_clause("illustrator", dir.path());
        assert!(illustrator.contains("docs/writing-guide/illustrator.md") && illustrator.contains("author"));
        assert_eq!(writing_guide_clause("analyst", dir.path()), "");

        // OWNER DECISION 2026-12-03: the harness's own presentation standard,
        // the illustrator's expertise, and no example paper.
        assert_eq!(presentation_standard_clause("illustrator", dir.path()), "", "no standard in the tree, no clause");
        std::fs::write(dir.path().join("docs/presentation-standard.md"), "standard").unwrap();
        let drawn = presentation_standard_clause("illustrator", dir.path());
        for part in [
            "Read docs/presentation-standard.md in full before you design anything",
            "It fixes no look and gives no example",
            "Return them as venue_figure_profile and style_sheet",
            "at least three candidate designs",
            "never rectangles and arrows standing for it",
            "at least two rounds per figure, each returned in critique_rounds",
        ] {
            assert!(drawn.contains(part), "{part}");
        }
        let written = presentation_standard_clause("author", dir.path());
        assert!(written.contains("first-reading tests G1 to G6") && written.contains("W1 to W9"));
        assert_eq!(presentation_standard_clause("analyst", dir.path()), "");
        assert!(role_expertise_clause("illustrator").contains("scientific illustrator and information designer"));
        assert!(role_expertise_clause("illustrator").contains("Nature, Science, Cell"));
        assert_eq!(role_expertise_clause("author"), "");
        for field in ["venue_figure_profile", "style_sheet", "design_brief", "critique_rounds", "below_bar"] {
            assert!(ILLUSTRATOR_OUTPUT_CONTRACT.contains(&format!("\"{field}\"")), "{field}");
        }
        for part in [
            "presentation_standard_path",
            "3a. JUDGE THE PRESENTATION",
            "is a 2 on F6 and F7",
            "figure_images[].panels in the request gives, for each panel, the values its marks show",
            "a failed first-reading test or a presentation score under 4",
            "\"presentation\": {\"first_reading\"",
            "Set owner on every violation, including those inside figures[].violations",
            "Assign a caption-only prose correction to the author",
        ] {
            assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains(part), "{part}");
        }
        assert!(!GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("It is the standard; nothing else is."));
        // The contracts no longer ask for what the guide forbids.
        assert!(!AUTHOR_OUTPUT_CONTRACT.contains("LIMITATIONS SECTION IS REQUIRED"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("NO LIMITATIONS SECTION"));
        // OWNER DECISION 2026-12-04: the limits take one or two sentences of the Discussion.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("The Discussion states the limits of the work in one or two sentences"));
        assert!(!AUTHOR_OUTPUT_CONTRACT.contains("the introduction or the Discussion states what the work does not establish"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("THE LIMITS OF THE WORK (OWNER DECISION 2026-12-04"));
        // And the Discussion does not end on them; the guide's own section 7 says
        // the same, so neither prompt overrides the guide.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("THE DISCUSSION DOES NOT END ON THEM"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("whose last sentence is a limit is one too"));
        assert!(!AUTHOR_OUTPUT_CONTRACT.contains("replaces on this point"));
        assert!(!GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("which replaces the guide"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("Choosing the venue is yours"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("planner_metadata.admitted_references"));
        // OWNER DECISION 2026-12-02: both writers draw on every verified run.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("planner_metadata.evidence_catalog"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("before you request an experiment"));
        assert!(ILLUSTRATOR_OUTPUT_CONTRACT.contains("planner_metadata.evidence_catalog"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("target_venue.latex_template"));
        // The page limit as a number the paper review can check the compiled paper against.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("body_page_limit"));
        // OWNER DECISION 2026-12-04: tables and algorithms in the main text.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("TABLES AND ALGORITHMS IN THE MAIN TEXT"));
        // OWNER DECISION 2026-12-04: the case the paper makes for its claim.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("THE CASE FOR THE CLAIM"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("case_for_the_claim"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("target_venue.review_criteria"));
        assert!(REFEREE_NOVELTY_ANGLE.contains("JUDGE THE CASE THE PAPER MAKES FOR ITS CLAIM"));
        assert!(REFEREE_NOVELTY_ANGLE.contains("score_levers") && REFEREE_NOVELTY_ANGLE.contains("venue_criteria"));
        // OWNER DECISION 2026-12-04: the referee says whether the result meets
        // the venue's bar for significance, apart from the case it scores.
        assert!(REFEREE_NOVELTY_ANGLE.contains("venue_significance with verdict meets or below"));
        assert!(REFEREE_NOVELTY_ANGLE.contains("your recommendation is weak_reject or reject, whatever A1 to A8 are"));
        // OWNER DECISION 2026-12-04: far below the venue retargets the paper;
        // near gets one round of extension for the venue.
        assert!(REFEREE_NOVELTY_ANGLE.contains("gap near when one round of the extensions you name"));
        assert!(REFEREE_NOVELTY_ANGLE.contains("name in fits_venue a venue whose accepted papers"));
        assert!(GATEKEEPER_REFEREE_CLAUSE.contains("\"gap\": \"when below: near|far\""));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("If a finding of your round says RETARGET THE PAPER"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("Choose the most selective venue whose accepted papers on the nearest topic report the reach this result has"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("Do not change the venue in a round that does not ask for it."));
        // OWNER DECISION 2026-12-04: the floor of venues, and the owner's byline.
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("goes no lower than the owner's floor of venues - IEEE Robotics and Automation Letters, ICRA, IROS or CoRL"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("never return the revision as a draft, partial or blocked for want of them"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("THE BYLINE (OWNER DECISION 2026-12-04)"));
        assert!(GATEKEEPER_REFEREE_CLAUSE.contains("Neither is a violation, a placeholder or a finding, and no finding asks for names."));
        // OWNER DECISION 2026-12-04: the harness does not submit papers, so the
        // repository address is outside the gate's anonymity concerns.
        for clause in [GATEKEEPER_WRITING_GUIDE_CLAUSE, GATEKEEPER_REFEREE_CLAUSE] {
            assert!(clause.contains("THE HARNESS'S REPOSITORY ADDRESS (OWNER DECISION 2026-12-04)"));
            assert!(clause.contains("no finding asks to remove, mask or withhold it"));
        }
        assert!(REFEREE_NOVELTY_ANGLE.contains("say level too_low when a clearly more selective venue"));
        assert!(GATEKEEPER_REFEREE_CLAUSE.contains("\"level\": \"when meets: matched|too_low\""));
        assert!(GATEKEEPER_REFEREE_CLAUSE.contains("\"venue_significance\": {\"novelty angle only; verdict\": \"meets|below\""));
        assert!(!GATEKEEPER_REFEREE_CLAUSE.contains("does not hold the paper. Score the paper as it is"));
        assert!(!REFEREE_EXPERIMENTS_ANGLE.contains("A1 to A8"));
        assert!(GATEKEEPER_REFEREE_CLAUSE.contains("A1 to A8, each 1 to 5"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("\"tables\": [{\"id\""));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("\"algorithms\": [{\"id\""));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("\"guide_review\""));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("A fix changes the paper, never the programme"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("CHECK THE PREVIOUS REVIEW FIRST, THEN ADD ONLY WHAT BLOCKS"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("\"prior_checks\": [{\"id\": \"P1\", \"status\": \"fixed|unfixed\""));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("The verdict is pass when no blocking violation remains"));
        // A review has a scope, and a finding left open twice comes back as
        // the exact change (owner decision 2026-12-04).
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("THE REVIEW HAS A SCOPE"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("\"basis\": \"revision|error|missed\""));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("\"replacement\": \"the exact change"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("The bar does not move with the number"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("ONLY STRONG RESULTS THAT AGREE WITH THE CLAIM GO IN"));
        assert!(AUTHOR_OUTPUT_CONTRACT.contains("never ask for the same run again in new words"));
        assert!(GATEKEEPER_WRITING_GUIDE_CLAUSE.contains("flat-figure test F1 to F13"));
        assert!(!AUTHOR_OUTPUT_CONTRACT.contains("preregistered threshold"));
        assert!(!ILLUSTRATOR_OUTPUT_CONTRACT.contains("preregistered"));
        assert!(!ILLUSTRATOR_OUTPUT_CONTRACT.contains("every panel carries its own title"));
    }

    #[test]
    fn document_lanes_declare_whether_their_output_is_ready_for_review() {
        // MEASURED ON cycle-a-20260919, 2026-12-02: a successful
        // illustrator lane returned a partial draft in its document payload.
        let dir = tempfile::tempdir().unwrap();
        for role in ["author", "illustrator"] {
            let contract: LaneContract = serde_json::from_value(json!({
                "cycle_id": "document-cycle", "lane_id": format!("followup-{role}-01"), "role": role,
                "runtime_class": "codex-agent", "mode": "read-write-scoped",
                "cwd": dir.path(), "task_file": dir.path().join("task.md"),
                "output_artifact": dir.path().join("result.json"), "fallback_strategy": null,
            }))
            .unwrap();
            let prompt = build_codex_prompt(&contract, None).unwrap();
            assert!(prompt.contains("top-level JSON status to \"submitted\""), "{role}");
            assert!(prompt.contains("Use \"draft\" "), "{role}");
            if role == "illustrator" {
                // MEASURED 2026-12-03: thirty drafts in a row while figures replaced the whole set.
                assert!(prompt.contains("each returned figure replaces the published figure with the same id"));
                assert!(prompt.contains("is not yours to edit"));
            }
            if role == "author" {
                assert!(prompt.contains("each reported quantity in its own entry"));
                assert!(prompt.contains("preserve untouched sections"));
            }
        }
    }

    #[test]
    fn approved_research_lookups_keep_the_user_data_and_destination_scope() {
        assert_eq!(research_network_clause_for(None), "");
        let clause = research_network_clause_for(Some("approved-scholarly-metadata-v1"));
        assert!(clause.contains("public scholarly search terms and paper identifiers"));
        assert!(clause.contains("OpenAlex, Semantic Scholar, Crossref and arXiv only"));
        assert!(clause.contains("Do not send local source code"));
        assert!(clause.contains("GET-only"));
        // MEASURED 2026-11-29: scouts 902-912 read "credentials" as the
        // services' own keys and ran search.py under `env -u
        // RESEARCHLAB_S2_API_KEY -u RESEARCHLAB_OPENALEX_API_KEY`, so every
        // citation round recorded Semantic Scholar and OpenAlex as off.
        assert!(clause.contains("other credentials"));
        assert!(clause.contains("never unset, blank or strip those variables"));
    }

    #[test]
    fn configured_python_is_rendered_as_a_quoted_shell_invocation() {
        let windows = python_runtime_clause_for(Some("C:/Research Tools/O'Brien/python.exe"), true);
        assert!(windows.contains("& 'C:/Research Tools/O''Brien/python.exe' <script.py>"));
        assert!(windows.contains("Substitute this invocation"));
        let unix = python_runtime_clause_for(Some("/opt/research env/O'Brien/python"), false);
        assert!(unix.contains("'/opt/research env/O'\"'\"'Brien/python' <script.py>"));
        assert!(python_runtime_clause_for(None, true).contains("& 'python' <script.py>"));
        assert!(python_runtime_clause_for(Some("  "), false).contains("'python3' <script.py>"));
    }

    #[test]
    fn native_literature_scout_gets_search_review_finalize_protocol() {
        let contract: LaneContract = serde_json::from_value(json!({
            "cycle_id": "review-cycle", "lane_id": "followup-scout-01", "role": "scout",
            "runtime_class": "codex-agent", "mode": "read-write-scoped",
            "cwd": "workspace", "task_file": "workspace/lane with spaces/task.md",
            "output_artifact": "workspace/lane with spaces/result.json", "fallback_strategy": null,
        }))
        .unwrap();
        let protocol = native_scout_abstract_review_protocol(
            &contract,
            Some(&json!({"action_type": "novelty_followup"})),
        );
        assert!(protocol.contains("ADAPTIVE SEARCH AGENT"));
        assert!(protocol.contains("--role-plan-file"));
        assert!(protocol.contains("lane with spaces"));
        assert!(protocol.contains("FULL abstract"));
        assert!(protocol.contains("\"--fulltext\""), "a scout asked for a methods excerpt must know it can fetch the full text");
        assert!(LAB_DIRECTOR_OUTPUT_CONTRACT.contains("A scout reads full texts"));
        assert!(LAB_DIRECTOR_OUTPUT_CONTRACT.contains("no outside operator, custodian or delivery route"));
        // OWNER DECISION 2026-12-02: no repeated experiments, only new and valuable ones.
        assert!(LAB_DIRECTOR_OUTPUT_CONTRACT.contains("RUN ONLY WHAT IS NEW AND WORTH RUNNING"));
        assert!(LAB_DIRECTOR_OUTPUT_CONTRACT.contains("closest_verified_runs"));
        assert!(protocol.contains("backward-citation inquiry"));
        assert!(protocol.contains("forward-citation inquiry"));
        assert!(protocol.contains("adversarial inquiry"));
        assert!(protocol.contains("FINALIZATION ALONE DOES NOT MEAN SEARCH COMPLETE"));
        assert!(protocol.contains("Paper counts"));
        assert!(protocol.contains("--finalize-review-dir"));
        assert!(
            protocol.contains("without repeated retrieval")
                || protocol.contains("WITHOUT repeated retrieval")
        );
        assert!(protocol.contains("reviewed-literature-result.json"));
        assert!(native_scout_abstract_review_protocol(
            &contract,
            Some(&json!({"action_type": "data_acquisition_followup"}))
        )
        .is_empty());
        assert!(native_scout_abstract_review_protocol(
            &contract,
            Some(&json!({"action_type": "reasoning_data_scout"}))
        )
        .is_empty());
        let retry = build_codex_context_retry_prompt(
            &contract,
            Some(&json!({"action_type": "novelty_followup"})),
            "",
            "input limit",
            "",
        )
        .unwrap();
        assert!(retry.contains(ABSTRACT_SCREENING_POLICY));
        assert!(retry.contains(RESEARCH_API_POLICY));
        assert!(retry.contains("PYTHON RUNTIME:"));
        assert!(retry.contains("ADAPTIVE SEARCH AGENT"));
        let recovery = native_scout_abstract_review_protocol(
            &contract,
            Some(&json!({
                "action_type": "abstract_review_followup",
                "planner_metadata": {"review_action": {"literature_review_source_dir": "workspace/prior-literature"}},
            })),
        );
        assert!(recovery.contains("RECOVERY OVERRIDE"));
        assert!(recovery.contains("workspace/prior-literature"));
        assert!(recovery.contains("do not re-run retrieval"));
    }

    #[test]
    fn scout_resume_journal_is_loaded_into_the_prompt_payload() {
        let temp = tempfile::tempdir().unwrap();
        let lane = temp.path().join("scout-lane");
        fs::create_dir_all(&lane).unwrap();
        let task_file = lane.join("task.md");
        fs::write(&task_file, "search this objective").unwrap();
        fs::write(
            lane.join("search-agent-journal.json"),
            serde_json::to_vec(&json!({
                "research_problem": "Which mechanism remains unresolved?",
                "search_rounds": [{"round_id": "round-1", "query": "first query"}],
                "coverage": {"unanswered_questions": ["direct falsifier"]}
            }))
            .unwrap(),
        )
        .unwrap();
        let contract: LaneContract = serde_json::from_value(json!({
            "cycle_id": "review-cycle", "lane_id": "followup-scout-02", "role": "scout",
            "runtime_class": "codex-agent", "mode": "read-write-scoped",
            "cwd": temp.path(), "task_file": task_file,
            "output_artifact": lane.join("result.json"), "fallback_strategy": null,
        }))
        .unwrap();
        let prompt = build_codex_prompt(
            &contract,
            Some(&json!({
                "action_type": "novelty_followup",
                "search_agent_contract": {"contract_version": "adaptive-search-agent-v1"}
            })),
        )
        .unwrap();
        assert!(prompt.contains("search_agent_journal_resume"));
        assert!(prompt.contains("Which mechanism remains unresolved?"));
        assert!(prompt.contains("first query"));
        assert!(prompt.contains("PYTHON RUNTIME:"));
    }

    #[test]
    fn a_lab_director_launched_with_a_verified_simulator_is_told_to_order_the_simulation() {
        let temp = tempfile::tempdir().unwrap();
        let lane = temp.path().join("followup-lab-director-09");
        fs::create_dir_all(&lane).unwrap();
        let task_file = lane.join("task.md");
        // A task written before the rule existed.
        fs::write(&task_file, "- kg_first_hypothesis_scope: decide from the digest").unwrap();
        let contract_for = |role: &str| -> LaneContract {
            serde_json::from_value(json!({
                "cycle_id": "cycle-sim", "lane_id": "followup-lab-director-09", "role": role,
                "runtime_class": "codex-agent", "mode": "read-write-scoped",
                "cwd": temp.path(), "task_file": task_file,
                "output_artifact": lane.join("result.json"), "fallback_strategy": null,
            }))
            .unwrap()
        };
        let with_simulator = json!({
            "action_type": "lab_director_requery_followup",
            "planner_metadata": {
                "materialized_bundle_mandate": {"procedural_data_generation_acceptable": true},
                "instrument_inventory": {"simulators": [{"backend": "mujoco", "interpreter_path": "python.exe"}]}
            }
        });
        let prompt = build_codex_prompt(&contract_for("lab-director"), Some(&with_simulator)).unwrap();
        assert!(prompt.contains("YOU ORDER THE SIMULATION"));
        assert!(prompt.contains("- simulation_orders:"));
        assert!(prompt.contains(".research-lab/datasets/cycle-sim/simulations/"));
        assert!(prompt.contains("hypothesis_link"));

        let without_simulator = json!({"action_type": "lab_director_requery_followup", "planner_metadata": {}});
        let prompt = build_codex_prompt(&contract_for("lab-director"), Some(&without_simulator)).unwrap();
        assert!(!prompt.contains("YOU ORDER THE SIMULATION"));

        // The analyst analyses; it is not told to order or design a simulation.
        let prompt = build_codex_prompt(&contract_for("analyst"), Some(&with_simulator)).unwrap();
        assert!(!prompt.contains("YOU ORDER THE SIMULATION"));
        assert!(!prompt.contains("simulation_request"));
    }

    #[test]
    fn only_an_engineer_is_told_how_to_install() {
        let temp = tempfile::tempdir().unwrap();
        let task_file = temp.path().join("task.md");
        fs::write(&task_file, "provision the tool").unwrap();
        let contract_for = |role: &str| -> LaneContract {
            serde_json::from_value(json!({
                "cycle_id": "cycle-sim", "lane_id": format!("followup-{role}-01"), "role": role,
                "runtime_class": "codex-agent", "mode": "read-write-scoped",
                "cwd": temp.path(), "task_file": task_file,
                "output_artifact": null, "fallback_strategy": null,
            }))
            .unwrap()
        };
        let plan = json!({"action_type": "capability_provisioning_followup"});
        let prompt = build_codex_prompt(&contract_for("engineer"), Some(&plan)).unwrap();
        assert!(prompt.contains(ENGINEER_INSTALL_CLAUSE));
        assert!(prompt.contains(ENGINEER_MEMORY_CLAUSE));
        for rule in ["MemAvailable", "at most 70%", "exit 137", "resumes from the last finished run", "isolated per-cycle environment", "never modify the local reference repositories", "pip freeze", "Never pass, embed or request credentials", "http.sslBackend=openssl"] {
            assert!(prompt.contains(rule), "{rule}");
        }
        for role in ["analyst", "scout", "lab-runner"] {
            let prompt = build_codex_prompt(&contract_for(role), Some(&plan)).unwrap();
            assert!(!prompt.contains("INSTALLS (MANDATORY)"), "{role}");
            assert!(!prompt.contains("MEMORY (MANDATORY"), "{role}");
        }
    }

    #[test]
    fn a_literature_scout_prompt_states_the_journal_rules_the_validator_enforces() {
        // cycle-b-20260917f: the first literature scouts restated the problem
        // and listed several indexes per round, and failed validation on that alone.
        let temp = tempfile::tempdir().unwrap();
        let lane = temp.path().join("scout-02");
        fs::create_dir_all(&lane).unwrap();
        let task_file = lane.join("task.md");
        fs::write(&task_file, "search this objective").unwrap();
        let contract: LaneContract = serde_json::from_value(json!({
            "cycle_id": "journal-rules", "lane_id": "scout-02", "role": "scout",
            "runtime_class": "codex-agent", "mode": "read-write-scoped",
            "cwd": temp.path(), "task_file": task_file,
            "output_artifact": lane.join("result.json"), "fallback_strategy": null,
        }))
        .unwrap();
        let prompt = build_codex_prompt(
            &contract,
            Some(&json!({
                "action_type": "reasoning_literature_scout",
                "search_agent_contract": {"contract_version": "adaptive-search-agent-v1"}
            })),
        )
        .unwrap();
        assert!(prompt.contains("NATIVE LITERATURE SCOUT EXECUTION"));
        assert!(prompt.contains("search_agent_contract.research_problem copied verbatim"));
        assert!(prompt.contains("source is ONE string naming one source"));
    }

    #[test]
    fn an_identical_metadata_copy_is_dropped_and_named() {
        let out = drop_duplicated_planner_metadata(json!({
            "gate_reviewer_context": { "a": 1 },
            "planner_metadata": { "gate_reviewer_context": { "a": 1 }, "other": 2 },
        }));
        let metadata = out["planner_metadata"].as_object().unwrap();
        assert!(!metadata.contains_key("gate_reviewer_context"));
        assert_eq!(metadata["other"], json!(2));
        assert_eq!(
            metadata["deduplicated_against_role_plan_top_level"],
            json!(["gate_reviewer_context"])
        );
        assert_eq!(out["gate_reviewer_context"], json!({ "a": 1 }));
    }

    #[test]
    fn a_diverged_copy_is_kept() {
        let out = drop_duplicated_planner_metadata(json!({
            "previous_review_context": { "a": 1 },
            "planner_metadata": { "previous_review_context": { "a": 2 } },
        }));
        assert_eq!(
            out["planner_metadata"]["previous_review_context"],
            json!({ "a": 2 })
        );
        assert!(out["planner_metadata"]
            .get("deduplicated_against_role_plan_top_level")
            .is_none());
    }

    #[test]
    fn the_exempt_key_survives_even_when_identical() {
        let out = drop_duplicated_planner_metadata(json!({
            "research_notes_contract": { "a": 1 },
            "planner_metadata": { "research_notes_contract": { "a": 1 } },
        }));
        assert_eq!(
            out["planner_metadata"]["research_notes_contract"],
            json!({ "a": 1 })
        );
    }

    #[test]
    fn the_gatekeeper_dataset_catalog_is_dropped_and_named() {
        let plan = json!({
            "planner_metadata": { "candidate_datasets": [{ "csvs": [] }], "review_action": 1 }
        });
        let out = drop_gatekeeper_dataset_catalog(plan.clone(), "gatekeeper");
        let metadata = out["planner_metadata"].as_object().unwrap();
        assert!(!metadata.contains_key("candidate_datasets"));
        assert!(metadata.contains_key("candidate_datasets_omitted"));
        assert_eq!(metadata["review_action"], json!(1));

        // Every other role still gets it: the analyst matches hypothesis
        // variables against the catalog's columns.
        for role in ["analyst", "lab-runner", "lab-director"] {
            let kept = drop_gatekeeper_dataset_catalog(plan.clone(), role);
            assert!(
                kept["planner_metadata"].get("candidate_datasets").is_some(),
                "{role} must keep the dataset catalog"
            );
        }
    }

    #[test]
    fn a_plan_without_planner_metadata_is_returned_unchanged() {
        let plan = json!({ "role": "gatekeeper" });
        assert_eq!(drop_duplicated_planner_metadata(plan.clone()), plan);
        assert_eq!(drop_duplicated_planner_metadata(Value::Null), Value::Null);
    }
}
