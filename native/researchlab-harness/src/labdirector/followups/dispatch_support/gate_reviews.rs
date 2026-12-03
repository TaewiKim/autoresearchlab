#![allow(unused_imports)]
use super::*;

/// Whether a lane of this role and action finished after the review asking for
/// the action began reading the lanes, so the review has not read it.
///
/// A document review's action stays in the review file until a refresh rewrites
/// it, and the refresh that reads a finished lane ends a minute or more after
/// the lane does. A retry ordered in between repeats work the review is about
/// to count.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: gatekeepers 2399, 2400
/// and 2405 (the two referees and the meta-reviewer of one render) finished,
/// and 24 to 100 s later, before a refresh had read them, 2402, 2403 and 2407
/// were opened for the same render: 16 minutes of review that the gate, which
/// keeps the first review of a render, did not use.
pub(crate) fn lane_of_action_finished_since(
    paths: &AppPaths,
    cycle_id: &str,
    role: &str,
    action_type: &str,
    since_ms: Option<u64>,
) -> Result<bool> {
    let Some(since_ms) = since_ms else {
        return Ok(false);
    };
    let prefix = format!("followup-{role}-");
    for (lane_id, lane_dir) in lane_dirs_from_contract_index(paths, cycle_id)? {
        if !lane_id.starts_with(&prefix) {
            continue;
        }
        let finished_ms = fs::metadata(lane_dir.join("final-status.json"))
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64);
        if !finished_ms.is_some_and(|finished| finished >= since_ms) {
            continue;
        }
        let Ok(role_plan) = read_json(&lane_dir.join("role-plan.json")) else {
            continue;
        };
        if role_plan.get("action_type").and_then(Value::as_str) == Some(action_type) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The lanes whose results the paper review reads: the writers and the reviewers.
const PAPER_REVIEW_LANE_ROLES: [&str; 3] = ["author", "illustrator", "gatekeeper"];

/// How often the dispatcher asks for a refresh on account of the same finished
/// lane. A refresh that cannot read it is not asked a third time.
const PAPER_REVIEW_REFRESH_ATTEMPTS: u8 = 2;

static PAPER_REVIEW_REFRESHES: std::sync::Mutex<std::collections::BTreeMap<String, u8>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// The newest writer or reviewer lane that finished after the paper review
/// began reading the lanes, with its finish time. None when the review has read
/// every such lane, or the cycle has no paper review yet. A review that does
/// not say when it read the lanes has read none of them.
pub(crate) fn lane_unread_by_paper_review(paths: &AppPaths, cycle_id: &str) -> Result<Option<(String, u64)>> {
    let review_path = state_root(paths).join(format!("{cycle_id}-paper-review.json"));
    if !review_path.exists() {
        return Ok(None);
    }
    let Ok(review) = read_json(&review_path) else {
        return Ok(None);
    };
    let read_at_ms = review.get("lanes_read_at_ms").and_then(Value::as_u64).unwrap_or(0);
    let mut newest: Option<(String, u64)> = None;
    for (lane_id, lane_dir) in lane_dirs_from_contract_index(paths, cycle_id)? {
        if !PAPER_REVIEW_LANE_ROLES.iter().any(|role| lane_id.starts_with(&format!("followup-{role}-"))) {
            continue;
        }
        let finished_ms = fs::metadata(lane_dir.join("final-status.json"))
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64);
        let Some(finished_ms) = finished_ms.filter(|finished| *finished >= read_at_ms) else {
            continue;
        };
        if newest.as_ref().map_or(true, |(_, newest_ms)| finished_ms > *newest_ms) {
            newest = Some((lane_id, finished_ms));
        }
    }
    Ok(newest)
}

/// Before the dispatcher acts on the paper review, have the review read the
/// lanes that finished after it was written.
///
/// The paper review is rebuilt by a cycle refresh, and only by one that finds
/// no lane running. The refresh a lane starts on its way out finds the next
/// lane already launched, rebuilds the gate review and leaves the paper review
/// as it was; a lane that ends while that refresh runs starts none at all.
///
/// MEASURED ON cycle-a-20260919, 2026-12-03: author 336 finished at
/// 10:55, illustrator 217 at 11:03 and gatekeeper 2408, which verified Figure 3,
/// at 11:05. Five refreshes ran to completion after them and the paper review
/// still read 10:50 at 11:17, because a queued lane was running each time. At
/// 11:08 the dispatcher read that review, found Figure 3 still listed as
/// unverified and opened gatekeeper 2409 on the same image; the round's revised
/// text was reviewed by nobody for 27 minutes.
///
/// Nothing runs while the dispatcher decides, so a refresh started here
/// rebuilds the paper review. One already running is waited for first: it may
/// be the one that reads the lane.
pub(crate) fn read_finished_lanes_into_paper_review(paths: &AppPaths, cycle_id: &str) -> Result<Option<Value>> {
    read_finished_lanes_into_paper_review_with(paths, cycle_id, crate::runtime::refresh_cycle_outputs_now)
}

pub(crate) fn read_finished_lanes_into_paper_review_with(
    paths: &AppPaths,
    cycle_id: &str,
    refresh: impl FnOnce(&AppPaths, &str) -> bool,
) -> Result<Option<Value>> {
    if lane_unread_by_paper_review(paths, cycle_id)?.is_none() {
        return Ok(None);
    }
    // Beside a running lane the refresh would leave the paper review alone.
    if running_lane_count(paths, cycle_id)? > 0 {
        return Ok(None);
    }
    let started = std::time::Instant::now();
    crate::runtime::wait_for_running_cycle_refresh(paths, cycle_id);
    let Some((lane_id, finished_ms)) = lane_unread_by_paper_review(paths, cycle_id)? else {
        return Ok(None);
    };
    let attempt = format!("{}|{cycle_id}|{lane_id}|{finished_ms}", paths.runtime_root.display());
    {
        let mut attempts = PAPER_REVIEW_REFRESHES.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let made = attempts.entry(attempt).or_insert(0);
        if *made >= PAPER_REVIEW_REFRESH_ATTEMPTS {
            return Ok(None);
        }
        *made += 1;
    }
    let refresh_completed = refresh(paths, cycle_id);
    let still_unread = lane_unread_by_paper_review(paths, cycle_id)?.map(|(lane_id, _)| lane_id);
    let record = json!({
        "cycle_id": cycle_id,
        "unread_lane_id": lane_id,
        "refresh_completed": refresh_completed,
        "still_unread_lane_id": still_unread,
        "waited_seconds": started.elapsed().as_secs(),
        "reason": "the paper review was written before this lane finished; the dispatcher reads the review after a refresh has read the lane",
    });
    append_event(
        &events_root(paths).join(format!("{cycle_id}-cycle-events.jsonl")),
        "paper_review_refreshed_before_dispatch",
        record.clone(),
    )?;
    Ok(Some(record))
}

pub(crate) fn open_independent_gate_review_for_rubric(
    paths: &AppPaths,
    cycle_id: &str,
    target_rubric: &str,
) -> Result<bool> {
    let target_rubric = target_rubric.trim();
    if target_rubric.is_empty() {
        return Ok(false);
    }
    let mut lane_ids = Vec::new();
    if let Some(lane_statuses) = cached_large_cycle_lane_statuses(paths, cycle_id)? {
        lane_ids.extend(lane_statuses.into_iter().filter_map(|lane| {
            let status = lane.get("status").and_then(Value::as_str).unwrap_or("");
            if matches!(
                status,
                "completed" | "failed" | "failed_blocking" | "failed_non_blocking" | "aborted"
            ) {
                return None;
            }
            lane.get("lane_id")
                .and_then(Value::as_str)
                .filter(|lane_id| lane_id.starts_with("followup-gatekeeper-"))
                .map(ToString::to_string)
        }));
    } else if let Ok(entries) = fs::read_dir(cycle_lanes_root(paths, cycle_id)) {
        for entry in entries.flatten() {
            let lane_id = entry.file_name().to_string_lossy().to_string();
            if !lane_id.starts_with("followup-gatekeeper-") {
                continue;
            }
            let lane_dir = entry.path();
            if lane_dir.join("final-status.json").exists() {
                continue;
            }
            lane_ids.push(lane_id);
        }
    }

    for lane_id in lane_ids {
        let role_plan_path = lane_role_plan_path(paths, cycle_id, &lane_id);
        let Some(role_plan) = read_role_plan_if_compact(&role_plan_path)? else {
            continue;
        };
        let action_type = role_plan
            .get("action_type")
            .and_then(Value::as_str)
            .unwrap_or("");
        if action_type != "independent_gate_review_followup" {
            continue;
        }
        let rubric = role_plan
            .get("planner_metadata")
            .and_then(|item| item.get("target_rubric"))
            .or_else(|| role_plan.get("target_rubric"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if rubric == target_rubric {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(crate) fn inject_gate_reject_followup_actions(
    paths: &AppPaths,
    cycle_id: &str,
    ranked_actions: &mut Vec<Value>,
) -> Result<()> {
    if !explicit_hypothesis_gate_failed(paths, cycle_id)? {
        return Ok(());
    }
    let completed_chronicle_gate_deliberation =
        completed_chronicle_gate_deliberation_exists(paths, cycle_id);
    if let Some(handoff_signal) = latest_analyst_handoff_signal(paths, cycle_id)? {
        let handoff_path = handoff_signal
            .get("path")
            .and_then(Value::as_str)
            .unwrap_or("latest analyst handoff")
            .to_string();
        let handoff_payload = handoff_signal
            .get("payload")
            .cloned()
            .unwrap_or(Value::Null);
        if analyst_handoff_is_executable(&handoff_payload) {
            push_analyst_handoff_followup_action(
                paths,
                cycle_id,
                ranked_actions,
                "analyst-handoff",
                "latest-executable-analyst-handoff",
                handoff_path,
                handoff_payload,
                285,
                "latest executable analyst handoff has not been converted into a lab-runner validation pass",
            )?;
        }
    }
    if !completed_chronicle_gate_deliberation
        && !ranked_actions.iter().any(|action| {
            action.get("type").and_then(Value::as_str)
                == Some("chronicle_gate_deliberation_followup")
        })
    {
        ranked_actions.push(json!({
            "brief_id": "hypothesis-gate-chronicle-deliberation",
            "type": "chronicle_gate_deliberation_followup",
            "preferred_role": "chronicle",
            "target_rubric": "hypothesis_strategy",
            "priority": "critical",
            "priority_score": 240,
            "description": "Hypothesis gate failed. Before LabDirector chooses a new plan, conduct a deep Chronicle deliberation over the Gatekeeper review: reconstruct the criticism, debate at least three mechanism-level hypothesis families, identify the same-dataset baseline and missing evidence, and produce decision-ready options for LabDirector rather than a direct validation patch.",
            "candidate_hypotheses": [],
            "recovery_reason": "hypothesis_gate_failed_chronicle_deliberation_required",
        }));
    }
    if completed_chronicle_gate_deliberation
        && !ranked_actions.iter().any(|action| {
            action.get("brief_id").and_then(Value::as_str)
                == Some("hypothesis-gate-labdirector-requery")
        })
    {
        ranked_actions.push(json!({
            "brief_id": "hypothesis-gate-labdirector-requery",
            "type": "gate_restart_followup",
            "preferred_role": "lab-director",
            "target_rubric": "hypothesis_strategy",
            "priority": "high",
            "priority_score": 230,
            "description": "Hypothesis gate failed. After reading Chronicle's gate-deliberation memo, make the research-wide decision: rerank at least three mechanism-level hypothesis families, state keep/replace/restart, and bind the selected family to baseline, variables, confounders, comparators, and transportability plan.",
            "candidate_hypotheses": [],
            "recovery_reason": "hypothesis_gate_failed_labdirector_requery_required",
            "requires_completed_chronicle_gate_deliberation": true,
        }));
    }
    Ok(())
}

// OWNER DECISION 2026-07-10/11 ("change the pivot condition", option D): the JS gate
// followups already honour the hypothesis-progress ledger's supersession
// decision, but the RUST-side dispatchers (the synthesized hypothesis-gate
// restart action and the strategy-pivot requery) still created "restart from
// scratch" director lanes without consulting it. Measured on cycle-g-v56: 60
// restart lanes were created AFTER the JS gating shipped, churning the lead
// (H-VDB -> H-BBRV -> H-CUTE) until the gatekeeper followup budget hit its
// 192 exempt ceiling and independent review stopped. Returns Some(reason)
// when the NEWEST supersession decision in the append-only ledger is a DENY
// (the protected lead is still improving, or inside its strong-validation
// commit window). A missing/unreadable ledger returns None — a fresh cycle
// has no ledger yet and must be able to restart freely.
