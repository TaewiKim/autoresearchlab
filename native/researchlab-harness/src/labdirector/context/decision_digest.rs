#![allow(unused_imports)]
use super::*;

/// FIX-AE: deterministic data-availability fail-closed signal for the active
/// lab-director lead. Reuses the same detectors FIX-AD uses to write the pivot
/// strategy-decision: an active lead whose dataset is being substituted by a
/// mismatched override across runner lanes, or a scout discovery that never
/// materialized. Returns the richer of the two signals when present.
pub(crate) fn lead_dataset_failclosed_signal(paths: &AppPaths, cycle_id: &str) -> Option<Value> {
    if crate::labdirector::active_lead_dataset_materialized_on_disk(paths, cycle_id) {
        return None;
    }
    let override_threshold = std::env::var("RESEARCHLAB_LEAD_OVERRIDE_MISMATCH_THRESHOLD")
        .ok()
        .and_then(|raw| raw.parse::<usize>().ok())
        .unwrap_or(2);
    let scout_rounds = std::env::var("RESEARCHLAB_SCOUT_MATERIALIZATION_FAILCLOSED_ROUNDS")
        .ok()
        .and_then(|raw| raw.parse::<usize>().ok())
        .unwrap_or(6);
    crate::labdirector::active_lead_dataset_override_mismatch(paths, cycle_id, override_threshold)
        .or_else(|| {
            crate::labdirector::latest_scout_discovery_without_materialization_summary(
                paths,
                cycle_id,
                scout_rounds,
            )
        })
}

/// FIX-AE: inject the fail-closed disqualification of a confirmed-unobtainable
/// lead directly into the chronicle decision digest the lab-director reads as
/// its decision basis. Prompt-level directives (role_plan) were reasoned around
/// by the director ("materialization is a validation-stage blocker, not a
/// hypothesis-stage prerequisite"); the director defers to Chronicle's digest
/// when it upholds, so placing the disqualification here turns its own
/// deference into a pivot. Additive only; never forces the gate verdict.
pub(crate) fn attach_data_availability_failclosed(
    digest: &mut Value,
    paths: &AppPaths,
    cycle_id: &str,
) {
    let Some(signal) = lead_dataset_failclosed_signal(paths, cycle_id) else {
        return;
    };
    let disqualified = signal
        .get("lead_accession")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let fact = json!({
        "status": "CONFIRMED_UNOBTAINABLE",
        "disqualified_dataset_or_accession": disqualified,
        "evidence": signal,
        "hypothesis_stage_ruling": "This dataset has repeatedly failed materialization and runners are validating on a mismatched override substitute instead of the lead's own data. Per the data-availability fail-closed rule it is DISQUALIFIED as a hypothesis-stage lead. Do NOT select, uphold, or revive any hypothesis bound to it. Materialization is normally a validation-stage concern, but a CONFIRMED-UNOBTAINABLE dataset is a hypothesis-stage disqualifier.",
        "required_action": "Replace the lead with a structurally distinct hypothesis family whose dataset is ALREADY materialized (a fetched bundle). 'uphold' of the disqualified lead is NOT a valid decision and will not unblock validation.",
    });
    if let Some(object) = digest.as_object_mut() {
        object.insert("data_availability_failclosed".to_string(), fact);
    } else {
        let original = digest.take();
        *digest = json!({
            "chronicle_digest": original,
            "data_availability_failclosed": fact,
        });
    }
}

/// FIX-INFORM: surface the system's OWN validation/promotion ranking into the lab-director's decision
/// digest as a NEUTRAL decision input. The lab-director owns the pivot/continue decision; the harness
/// never chooses or rewrites the lead. This only ensures the director can SEE which hypotheses are most
/// strongly validated (promotion readiness) when deciding whether to keep the current lead or pivot,
/// so the decision is informed rather than blind. Pairs with the fail-closed disqualification above,
/// which only FORBIDS unobtainable datasets (a constraint) without making the choice.
pub(crate) fn attach_validation_promotion_ranking(
    digest: &mut Value,
    paths: &AppPaths,
    cycle_id: &str,
) {
    let ledger_path = state_root(paths).join(format!("{cycle_id}-hypothesis-ledger.json"));
    let Ok(ledger) = read_json_cached(&ledger_path) else {
        return;
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut ranked: Vec<&Value> = Vec::new();
    for key in ["focus_hypotheses", "hypotheses"] {
        let Some(items) = ledger.get(key).and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let id = item
                .get("hypothesis_id")
                .and_then(Value::as_str)
                .or_else(|| item.get("statement").and_then(Value::as_str))
                .unwrap_or("");
            if id.is_empty() || !seen.insert(id.to_string()) {
                continue;
            }
            let state = item
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let readiness = item
                .get("promotion_readiness_score")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if state == "promoted" || state == "provisionally_promoted" || readiness >= 65.0 {
                ranked.push(item);
            }
        }
    }
    if ranked.is_empty() {
        return;
    }
    ranked.sort_by(|a, b| {
        let ra = a
            .get("promotion_readiness_score")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let rb = b
            .get("promotion_readiness_score")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        rb.partial_cmp(&ra).unwrap_or(std::cmp::Ordering::Equal)
    });
    let entries: Vec<Value> = ranked
        .iter()
        .take(6)
        .map(|item| {
            json!({
                "hypothesis_id": item.get("hypothesis_id").cloned().unwrap_or(Value::Null),
                "statement": item.get("statement").and_then(Value::as_str).map(|text| truncate_string(text, 220)),
                "family_root": item.get("family_root").or_else(|| item.get("family")).cloned().unwrap_or(Value::Null),
                "promotion_readiness_score": item.get("promotion_readiness_score").cloned().unwrap_or(Value::Null),
                "state": item.get("state").cloned().unwrap_or(Value::Null),
                "promotion_blockers": item.get("promotion_blockers").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    let ranking = json!({
        "note": "Validation/promotion ranking of this cycle's hypotheses, strongest-validated first. DECISION INPUT ONLY: you (LabDirector) decide whether to CONTINUE the current lead or PIVOT to a stronger one — the harness does not choose the lead for you; it only surfaces this ranking and enforces fail-closed data-availability constraints. Weigh validated strength together with novelty and impact.",
        "ranked_by": "promotion_readiness_score",
        "hypotheses": entries,
    });
    if let Some(object) = digest.as_object_mut() {
        object.insert("validation_promotion_ranking".to_string(), ranking);
    }
}

/// INFORM (not forcing): distill, for the hypotheses already at promotion_readiness >= 65 that are
/// NOT yet promoted, (1) how many distinct families they span and (2) the most common remaining
/// promotion blocker. Surfaces the actual gap to the LabDirector as a neutral decision input so it
/// can choose to close a near-promotion blocker, broaden family diversity, or pivot — the harness
/// never chooses for it. Mirrors `attach_validation_promotion_ranking`'s governance.
pub(crate) fn attach_promotion_gap_summary(digest: &mut Value, paths: &AppPaths, cycle_id: &str) {
    let ledger_path = state_root(paths).join(format!("{cycle_id}-hypothesis-ledger.json"));
    let Ok(ledger) = read_json_cached(&ledger_path) else {
        return;
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut near: Vec<&Value> = Vec::new();
    for key in ["focus_hypotheses", "hypotheses"] {
        let Some(items) = ledger.get(key).and_then(Value::as_array) else {
            continue;
        };
        for item in items {
            let id = item
                .get("hypothesis_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            if id.is_empty() || !seen.insert(id.to_string()) {
                continue;
            }
            let readiness = item
                .get("promotion_readiness_score")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let state = item
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            if readiness >= 65.0 && state != "promoted" {
                near.push(item);
            }
        }
    }
    if near.is_empty() {
        return;
    }
    let mut families: HashSet<String> = HashSet::new();
    let mut blocker_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for item in &near {
        if let Some(f) = item.get("family_root").and_then(Value::as_str) {
            families.insert(f.to_string());
        }
        if let Some(bs) = item.get("promotion_blockers").and_then(Value::as_array) {
            for b in bs {
                if let Some(bn) = b.as_str() {
                    *blocker_counts.entry(bn.to_string()).or_insert(0) += 1;
                }
            }
        }
    }
    near.sort_by(|a, b| {
        let ra = a
            .get("promotion_readiness_score")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let rb = b
            .get("promotion_readiness_score")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        rb.partial_cmp(&ra).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut blockers_sorted: Vec<(String, usize)> = blocker_counts.into_iter().collect();
    blockers_sorted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let dominant = blockers_sorted.first().map(|(k, _)| k.clone());
    let strongest = near.first().map(|item| {
        json!({
            "hypothesis_id": item.get("hypothesis_id").cloned().unwrap_or(Value::Null),
            "family_root": item.get("family_root").cloned().unwrap_or(Value::Null),
            "promotion_readiness_score": item.get("promotion_readiness_score").cloned().unwrap_or(Value::Null),
            "structural_novelty": item.get("structural_novelty").cloned().unwrap_or(Value::Null),
            "promotion_blockers": item.get("promotion_blockers").cloned().unwrap_or(Value::Null),
        })
    });
    let mut families_list: Vec<String> = families.iter().cloned().collect();
    families_list.sort();
    let summary = json!({
        "note": "Promotion-gap summary: hypotheses already at promotion_readiness>=65 that are NOT YET promoted, with the distinct families they span and the most common remaining blocker. DECISION INPUT ONLY: you (LabDirector) decide whether to (a) close the remaining blocker on a near-promotion hypothesis, (b) broaden family diversity, or (c) pivot — the harness surfaces this, it does not choose for you. Promotion needs claim specificity, cross-source/rival-family diversity, and role diversity together.",
        "near_promotion_count": near.len(),
        "distinct_family_count": families_list.len(),
        "families": families_list,
        "dominant_remaining_blocker": dominant,
        "blocker_frequency": blockers_sorted.iter().map(|(k, v)| json!({"blocker": k, "count": v})).collect::<Vec<_>>(),
        "strongest_near_promotion": strongest,
    });
    if let Some(object) = digest.as_object_mut() {
        object.insert("promotion_gap_summary".to_string(), summary);
    }
}

pub(crate) fn compact_chronicle_decision_digest(paths: &AppPaths, cycle_id: &str) -> Value {
    let state = state_root(paths);
    let digest_path = state.join(format!("{cycle_id}-chronicle-decision-digest.json"));
    if digest_path.exists() {
        if let Ok(content) = read_json(&digest_path) {
            let mut digest = compact_json_context(&content, 12_000);
            // Attached AFTER compaction, and on this branch as well as the
            // fallback below. The first version of this attached the corpus only
            // where the digest file is absent -- which is the branch that stops
            // running the moment the file exists. Chronicle wrote the file at
            // 07:57 on cycle-g-v91 and the very next director role plan, 08:10,
            // carried a digest with no `citable_corpus` at all.
            //
            // That is the primary-map-plus-fallback trap this repository keeps
            // walking into: a fix lands on one of two branches and the live path
            // is the other one. It is also why this runs after
            // `compact_json_context` rather than before -- the compactor is free
            // to drop fields to meet its budget, and the ids are the one thing
            // in here the trend directive cannot do without.
            attach_citable_corpus(&mut digest, paths, cycle_id);
            attach_data_availability_failclosed(&mut digest, paths, cycle_id);
            attach_validation_promotion_ranking(&mut digest, paths, cycle_id);
            attach_promotion_gap_summary(&mut digest, paths, cycle_id);
            attach_outstanding_analysis_proposals(&mut digest, paths, cycle_id);
            return digest;
        }
    }
    let literature_path = state.join(format!("{cycle_id}-literature-graph.json"));
    let data_path = state.join(format!("{cycle_id}-data-graph.json"));
    let trend_path = state.join(format!("{cycle_id}-trend-summary.json"));
    let literature = read_json(&literature_path).unwrap_or(Value::Null);
    let data = read_json(&data_path).unwrap_or(Value::Null);
    let trend = read_json(&trend_path).unwrap_or(Value::Null);
    let literature_edges = literature
        .get("edges")
        .and_then(Value::as_array)
        .map(|items| {
            Value::Array(
                items
                    .iter()
                    .take(8)
                    .map(compact_node_or_edge_for_director)
                    .collect(),
            )
        })
        .unwrap_or_else(|| json!([]));
    let candidate_datasets = data
        .get("nodes")
        .and_then(Value::as_array)
        .map(|items| {
            Value::Array(
                items
                    .iter()
                    .filter(|node| node.get("type").and_then(Value::as_str) == Some("dataset"))
                    .filter(|node| {
                        !node
                            .get("metadata")
                            .and_then(|metadata| metadata.get("forbidden_reuse"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                    })
                    .take(8)
                    .map(compact_node_or_edge_for_director)
                    .collect(),
            )
        })
        .unwrap_or_else(|| json!([]));
    let mut digest = json!({
        "format": "chronicle_decision_digest_compact",
        "generated_by": "labdirector_context_guard",
        "preferred_source_path": digest_path.display().to_string(),
        "source_refs": {
            "literature_graph": literature_path.display().to_string(),
            "data_graph": data_path.display().to_string(),
            "trend_summary": trend_path.display().to_string(),
        },
        "content_policy": "Decision digest only. Do not inline or read the full KG/lane tree for LabDirector; ask Chronicle for a refreshed digest or open one named source_ref only when a specific decision requires it.",
        "artifact_counts": {
            "literature_nodes": graph_count(&literature, "nodes"),
            "literature_edges": graph_count(&literature, "edges"),
            "data_nodes": graph_count(&data, "nodes"),
            "data_edges": graph_count(&data, "edges"),
        },
        "top_literature_edges": literature_edges,
        "candidate_datasets": candidate_datasets,
        "trend_digest": compact_json_context(&trend, 3_500),
    });
    attach_citable_corpus(&mut digest, paths, cycle_id);
    attach_data_availability_failclosed(&mut digest, paths, cycle_id);
    attach_validation_promotion_ranking(&mut digest, paths, cycle_id);
    attach_promotion_gap_summary(&mut digest, paths, cycle_id);
    attach_outstanding_analysis_proposals(&mut digest, paths, cycle_id);
    digest
}

/// What the analysts have asked for and nobody has read.
///
/// MEASURED on cycle-a-20260919, 2026-09-23: 109 analyst lanes had
/// emitted 349 `analysis_lane_proposals`, and `analysis_lane_proposals` appears
/// nowhere in this repository except the output schema and the line that copies
/// it into the result. It is a write-only field. The analyst's answer to "what
/// should run next" has been a dead letter for the whole cycle.
///
/// It is not a cosmetic loss. Every analyst gate standard since 2026-09-22 has
/// required an official Diffusion Policy Push-T reproduction receipt before
/// promotion, each one proposed it as a `same_benchmark_reproduction_anchor`
/// lane, and no such lane has ever been dispatched -- while
/// chronicle_evidence_request ran 108 times, lab_director_requery 137 times and
/// adaptive_search 89 times, one of them reporting "attempt 95" on a question
/// whose answer stays "no" until that anchor exists.
///
/// This SURFACES them; it does not dispatch them. Which lane runs next is the
/// LabDirector's decision, exactly as `attach_validation_promotion_ranking`
/// leaves the lead to the director -- the harness owes it the information, not
/// the choice. Newest proposal per target_family, so a family proposed
/// seventy-five times takes one row and the director sees the breadth of what
/// is outstanding rather than the loudest repetition.
/// The analysts' outstanding proposals: the newest one per target_family,
/// newest first, and how many proposals were seen in all.
///
/// One function, two readers -- the LabDirector's digest and the decision
/// action in plan::task_graph -- so what the director is shown and what the
/// director is asked to decide cannot drift apart.
pub(crate) struct OutstandingAnalysisProposals {
    pub(crate) rows: Vec<(std::time::SystemTime, String, Value)>,
    pub(crate) proposals_seen: usize,
}

pub(crate) fn outstanding_analysis_proposals(
    paths: &AppPaths,
    cycle_id: &str,
) -> OutstandingAnalysisProposals {
    let mut newest_by_family: HashMap<String, (std::time::SystemTime, String, Value)> =
        HashMap::new();
    let mut proposals_seen = 0usize;
    let lane_dirs =
        crate::labdirector::lane_state::lane_dirs_from_contract_index(paths, cycle_id)
            .unwrap_or_default();
    for (lane_id, lane_dir) in lane_dirs {
        if !lane_id.contains("analyst") {
            continue;
        }
        let result_path = lane_dir.join("result.json");
        if !result_path.is_file() {
            continue;
        }
        let Ok(metadata) = fs::metadata(&result_path) else {
            continue;
        };
        let modified = metadata.modified().unwrap_or(std::time::UNIX_EPOCH);
        let Ok(fields) = lane_result_fields(&result_path, &["extracted_json"]) else {
            continue;
        };
        let Some(proposals) = fields
            .pointer("/extracted_json/analysis_lane_proposals")
            .and_then(Value::as_array)
        else {
            continue;
        };
        for proposal in proposals {
            let Some(family) = proposal.get("target_family").and_then(Value::as_str) else {
                continue;
            };
            proposals_seen += 1;
            let replace = newest_by_family
                .get(family)
                .map(|(seen, _, _)| modified > *seen)
                .unwrap_or(true);
            if replace {
                newest_by_family.insert(
                    family.to_string(),
                    (modified, lane_id.clone(), proposal.clone()),
                );
            }
        }
    }
    let mut rows: Vec<(std::time::SystemTime, String, Value)> =
        newest_by_family.into_values().collect();
    rows.sort_by(|a, b| b.0.cmp(&a.0));
    OutstandingAnalysisProposals { rows, proposals_seen }
}

fn attach_outstanding_analysis_proposals(digest: &mut Value, paths: &AppPaths, cycle_id: &str) {
    let OutstandingAnalysisProposals { rows, proposals_seen: proposal_count } =
        outstanding_analysis_proposals(paths, cycle_id);
    if rows.is_empty() {
        return;
    }
    let families_outstanding = rows.len();
    let entries: Vec<Value> = rows
        .iter()
        .take(8)
        .map(|(_, lane_id, proposal)| {
            json!({
                "proposed_by_lane": lane_id,
                "target_family": proposal.get("target_family").cloned().unwrap_or(Value::Null),
                "description": proposal.get("description").and_then(Value::as_str)
                    .map(|text| truncate_string(text, 260)),
                "decision_value": proposal.get("decision_value").and_then(Value::as_str)
                    .map(|text| truncate_string(text, 260)),
            })
        })
        .collect();
    if let Some(object) = digest.as_object_mut() {
        object.insert(
            "outstanding_analysis_proposals".to_string(),
            json!({
                "note": "Lanes the analysts asked for and the plan has not run. DECISION INPUT ONLY: you (LabDirector) decide which of these to issue, in what order, or none -- the harness surfaces them and does not dispatch them. A proposal here has been made and not acted on; if a gate standard names one of these as a prerequisite, no amount of review-class work will satisfy that gate until it runs.",
                "families_outstanding": families_outstanding,
                "proposals_seen": proposal_count,
                "newest_per_family": entries,
            }),
        );
    }
}

/// The papers the LabDirector is allowed to cite, with their ids.
///
/// The trend survey directive requires `open_problems[]` and
/// `proposed_methods[]` where every entry carries at least one `paper_id` from
/// the admitted corpus, and says plainly that an entry which cannot be
/// attributed is an impression and belongs in `unattributed_impressions[]`
/// instead. The director is also told -- correctly -- not to read the full
/// graphs or the state tree, and to work from this digest.
///
/// The digest carried eight literature EDGES and a topic-level trend summary.
/// Neither contains a paper id. So the director was required to attribute and
/// given nothing attributable, and the only honest output available to it was
/// an empty survey with the shortfall recorded.
///
/// MEASURED ON cycle-g-v91: `open_problems: []`, `proposed_methods: []`, and
/// `survey_coverage_gaps` saying "no policy-compliant paper_id is therefore
/// available ... padding those arrays would fabricate evidence". That is the
/// contract working and the input failing it.
///
/// Both evidence tracks are carried, and separately, because they answer
/// different questions: recency shows what the field is doing now, and
/// citation-backed standing is what a novelty baseline is measured against.
/// The id the screening gate itself validated for this paper.
///
/// An admitted paper carries no top-level `paper_id`; the identity is computed
/// by `paper_identity()` in the screening driver -- doi, then pmid, openalex_id,
/// arxiv_id, url, and a title hash last -- and the accepted review is checked
/// against it before admission. So the id already exists, already agrees with
/// the gate, and is stamped at `literature_screening.review.paper_id` on every
/// admitted paper (41 of 41 on cycle-g-v91).
///
/// Reading it is the point. Recomputing that precedence here would put a second
/// implementation of one identity rule in a second language, and the whole
/// class of failure this cycle has been fixing is two copies of a rule where
/// only one runs. A director citing an id the gate does not recognise would be
/// worse than citing none.
fn citable_paper_id(paper: &Value) -> Value {
    paper
        .pointer("/literature_screening/review/paper_id")
        .cloned()
        .or_else(|| paper.get("paper_id").cloned())
        .unwrap_or(Value::Null)
}

fn attach_citable_corpus(digest: &mut Value, paths: &AppPaths, cycle_id: &str) {
    let summary_path = state_root(paths).join(format!("{cycle_id}-literature-summary.json"));
    let Ok(summary) = read_json_cached(&summary_path) else {
        return;
    };
    let mut carried = json!({});
    let mut total = 0usize;
    for track in ["recent_frontier_papers", "established_impact_papers"] {
        let papers = summary
            .get(track)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .take(40)
                    .map(|paper| {
                        json!({
                            "paper_id": citable_paper_id(paper),
                            "title": paper.get("title").cloned().unwrap_or(Value::Null),
                            "year": paper.get("year").cloned().unwrap_or(Value::Null),
                            "doi": paper.get("doi").cloned().unwrap_or(Value::Null),
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        total += papers.len();
        carried[track] = Value::Array(papers);
    }
    if let Some(object) = digest.as_object_mut() {
        carried["note"] = json!(
            "The admitted corpus, with ids. Every open_problems[] and proposed_methods[] entry must cite at least one paper_id from here; anything you cannot attribute to one belongs in unattributed_impressions[]."
        );
        carried["admitted_paper_count"] = json!(total);
        object.insert("citable_corpus".to_string(), carried);
    }
}

/// The cycle's admitted papers as structured references an author can cite.
///
/// MEASURED ON cycle-a-20260919, 2026-12-01: the yaw-cut manuscript
/// cited one reference and the paper gate held it on R24 ("at least 5 article
/// references ... 4 verified ... 2 well-cited"), while the cycle's literature
/// gate had already screened and admitted 79 papers with DOIs, citation counts
/// and the hash of the abstract read. author-05 tried to rebuild a reference
/// list through a fresh search and stopped at an unfinalized review queue.
/// These entries carry the fields the reference check reads, and say where each
/// was verified: the screening review that admitted it.
pub(crate) fn admitted_references_for_author(paths: &AppPaths, cycle_id: &str) -> Value {
    let summary_path = state_root(paths).join(format!("{cycle_id}-literature-summary.json"));
    let Ok(summary) = read_json_cached(&summary_path) else {
        return json!([]);
    };
    let checked_on = summary.get("generated_at").cloned().unwrap_or(Value::Null);
    let mut seen = std::collections::HashSet::new();
    let mut references = Vec::new();
    // Bounded for the prompt: the best-cited established work and the newest
    // frontier work, as the summary already orders them.
    for (track, limit) in [("established_impact_papers", 25usize), ("recent_frontier_papers", 15usize)] {
        for paper in summary.get(track).and_then(Value::as_array).into_iter().flatten().take(limit) {
            let doi = paper.get("doi").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let title = paper.get("title").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let key = if doi.is_empty() { title.to_lowercase() } else { doi.to_lowercase() };
            if key.is_empty() || !seen.insert(key) {
                continue;
            }
            let review = paper.pointer("/literature_screening/review");
            references.push(json!({
                "paper_id": citable_paper_id(paper),
                "type": "article",
                "title": title,
                "authors": paper.get("authors").and_then(Value::as_str).map(|names| {
                    let mut parts: Vec<&str> = names.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
                    let more = parts.len() > 3;
                    parts.truncate(3);
                    json!(if more { format!("{} et al.", parts.join(", ")) } else { parts.join(", ") })
                }).unwrap_or(Value::Null),
                "venue": paper.get("journal").or_else(|| paper.get("venue")).cloned().unwrap_or(Value::Null),
                "year": paper.get("year").cloned().unwrap_or(Value::Null),
                "doi": if doi.is_empty() { Value::Null } else { json!(doi) },
                "cited_by_count": paper.get("cited_by_count").cloned().unwrap_or(Value::Null),
                "citation_count_source": json!(format!(
                    "the cycle's literature screening record ({})",
                    paper.get("source").and_then(Value::as_str).unwrap_or("scholarly index")
                )),
                "citation_count_checked_on": checked_on.clone(),
                "verified_from": json!(format!(
                    "admitted by the cycle's literature screening ({}), abstract sha256 {}",
                    review.and_then(|r| r.get("decision")).and_then(Value::as_str).unwrap_or("admitted"),
                    review.and_then(|r| r.get("abstract_sha256")).and_then(Value::as_str).unwrap_or("unrecorded")
                )),
                "track": track,
            }));
        }
    }
    Value::Array(references)
}

/// Where the cycle's verified runs are, and what they are about, for the writers.
///
/// OWNER DECISION 2026-12-02: the paper is written from the cycle's whole body
/// of evidence. MEASURED ON cycle-a-20260919, 2026-12-02: 291 runs
/// were verified, in some 40 analysis families (matched-state discordance 47,
/// cross-architecture support-distance curves 15, loss-family factorials 19,
/// coverage-diversity factorials 7, ...), and the author and illustrator were
/// handed the five yaw-cut runs bound to the lead's contract. Both then held
/// the manuscript for a refit the director had declined. The catalog itself is
/// built with the paper (src/reporting/evidence_catalog.js); this is its index,
/// bounded for the plan, with the path to the full entries.
pub(crate) fn evidence_catalog_for_writers(paths: &AppPaths, cycle_id: &str) -> Value {
    let json_path = state_root(paths).join(format!("{cycle_id}-evidence-catalog.json"));
    let md_path = state_root(paths).join(format!("{cycle_id}-evidence-catalog.md"));
    let Ok(catalog) = read_json_cached(&json_path) else {
        return Value::Null;
    };
    let families: Vec<Value> = catalog
        .get("families")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(40)
        .map(|family| {
            json!({
                "family": family.get("family").cloned().unwrap_or(Value::Null),
                "runs": family.get("runs").cloned().unwrap_or(Value::Null),
                // Runs with an estimable contrast whose interval excludes zero:
                // the writing guide's R6 shortlist (evidence_catalog.js).
                "strong_runs": family.get("strong_runs").cloned().unwrap_or(Value::Null),
                "strong_lanes": family.get("strong_lanes").and_then(Value::as_array)
                    .map(|lanes| lanes.iter().rev().take(6).cloned().collect::<Vec<_>>())
                    .unwrap_or_default(),
                "recent_lanes": family.get("lanes").and_then(Value::as_array)
                    .map(|lanes| lanes.iter().rev().take(4).cloned().collect::<Vec<_>>())
                    .unwrap_or_default(),
                "example_claim": family.get("example_claim").and_then(Value::as_str)
                    .map(|claim| claim.chars().take(240).collect::<String>()),
            })
        })
        .collect();
    json!({
        "catalog_md": md_path.display().to_string(),
        "catalog_json": json_path.display().to_string(),
        "generated_at": catalog.get("generated_at").cloned().unwrap_or(Value::Null),
        "verified_run_count": catalog.get("run_count").cloned().unwrap_or(Value::Null),
        "how_to_read": "catalog_md opens with '## Strong results', one line per estimable contrast whose interval excludes zero (lane, family, estimate, interval, n, table); then one section per family with every run's claim, data, contrasts marked [strong|weak|unresolved], findings and artifact paths. grep it by family, lane id or contrast name rather than reading it whole.",
        "families": families,
    })
}

pub(crate) fn write_chronicle_decision_digest(paths: &AppPaths, cycle_id: &str) -> Result<PathBuf> {
    let digest_path = state_root(paths).join(format!("{cycle_id}-chronicle-decision-digest.json"));
    let mut digest = compact_chronicle_decision_digest(paths, cycle_id);
    if let Some(object) = digest.as_object_mut() {
        object.insert("generated_by".to_string(), json!("chronicle"));
        object.insert("updated_at".to_string(), json!(now_iso()));
    }
    write_json(&digest_path, &digest)?;
    Ok(digest_path)
}

#[cfg(test)]
mod admitted_references_tests {
    use super::*;

    // MEASURED 2026-12-01: the manuscript cited 1 reference while 79 were admitted.
    #[test]
    fn an_author_gets_the_admitted_papers_as_citable_references() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths {
            project_root: dir.path().to_path_buf(),
            runtime_root: dir.path().join(".research-lab"),
            data_root: dir.path().join("data"),
            stats_driver_script: std::path::PathBuf::from("unused"),
            literature_driver_script: std::path::PathBuf::from("unused"),
        };
        std::fs::create_dir_all(state_root(&paths)).unwrap();
        let paper = |doi: &str, title: &str| json!({"doi": doi, "title": title, "journal": "RSS", "year": 2023,
            "cited_by_count": 4211, "authors": "A One, B Two, C Three, D Four", "source": "openalex",
            "literature_screening": {"review": {"paper_id": format!("doi:{doi}"), "decision": "directly_relevant", "abstract_sha256": "abc"}}});
        write_json(&state_root(&paths).join("c-literature-summary.json"), &json!({
            "generated_at": "2026-12-01T00:00:00Z",
            "established_impact_papers": [paper("10.1/a", "Diffusion Policy")],
            "recent_frontier_papers": [paper("10.1/a", "Diffusion Policy"), paper("10.1/b", "Frontier")],
        })).unwrap();
        let refs = admitted_references_for_author(&paths, "c");
        let refs = refs.as_array().unwrap();
        assert_eq!(refs.len(), 2, "the same DOI is listed once");
        assert_eq!(refs[0]["doi"], json!("10.1/a"));
        assert_eq!(refs[0]["cited_by_count"], json!(4211));
        assert_eq!(refs[0]["authors"], json!("A One, B Two, C Three et al."));
        assert!(refs[0]["verified_from"].as_str().unwrap().contains("abstract sha256 abc"));
    }

    // MEASURED 2026-12-02: 291 verified runs, five handed to the writers.
    #[test]
    fn the_writers_get_the_index_of_every_verified_run() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths {
            project_root: dir.path().to_path_buf(),
            runtime_root: dir.path().join(".research-lab"),
            data_root: dir.path().join("data"),
            stats_driver_script: std::path::PathBuf::from("unused"),
            literature_driver_script: std::path::PathBuf::from("unused"),
        };
        assert_eq!(evidence_catalog_for_writers(&paths, "c"), Value::Null, "no catalog yet, nothing claimed");
        std::fs::create_dir_all(state_root(&paths)).unwrap();
        write_json(&state_root(&paths).join("c-evidence-catalog.json"), &json!({
            "generated_at": "2026-12-02T00:00:00Z",
            "run_count": 3,
            "families": [
                {"family": "matched_state_discordance_audit", "runs": 2, "lanes": ["r-1", "r-2"], "example_claim": "x"},
                {"family": "paired_observation_cut_intervention", "runs": 1, "lanes": ["r-3"], "example_claim": "y"},
            ],
            "entries": [],
        })).unwrap();
        let index = evidence_catalog_for_writers(&paths, "c");
        assert_eq!(index["verified_run_count"], json!(3));
        assert_eq!(index["families"].as_array().unwrap().len(), 2);
        assert_eq!(index["families"][0]["recent_lanes"], json!(["r-2", "r-1"]));
        assert!(index["catalog_md"].as_str().unwrap().ends_with("c-evidence-catalog.md"));
    }
}

