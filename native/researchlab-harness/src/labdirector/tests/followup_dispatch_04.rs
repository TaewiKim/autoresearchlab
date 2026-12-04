#[test]
fn equivalent_newer_handoff_still_dispatches_fresh_runner() {
    let tmp = TempDir::new().unwrap();
    let paths = build_paths(tmp.path());
    let cycle = "cycle-equivalent-newer-handoff-runner";
    fs::create_dir_all(state_root(&paths)).unwrap();
    fs::create_dir_all(cycle_lanes_root(&paths, cycle)).unwrap();
    fs::create_dir_all(plans_root(&paths)).unwrap();
    write_json(
        &plans_root(&paths).join(format!("{cycle}-cycle-plan.json")),
        &json!({"objective": "Run the latest Analyst handoff exactly once."}),
    )
    .unwrap();
    write_json(
        &state_root(&paths).join(format!("{cycle}-lab-director-hypothesis.json")),
        &json!({
            "statement": "GSE228779 liver-cell injury/interferon decoupling.",
            "dataset_or_accession": "GSE228779"
        }),
    )
    .unwrap();

    let old_analyst_dir = lane_root(&paths, cycle, "followup-analyst-01");
    fs::create_dir_all(&old_analyst_dir).unwrap();
    let old_handoff_path = old_analyst_dir.join("handoff-validation-plan.json");
    write_json(
        &old_analyst_dir.join("run-state.json"),
        &json!({"lane_id": "followup-analyst-01", "role": "analyst", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &old_analyst_dir.join("final-status.json"),
        &json!({"lane_id": "followup-analyst-01", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &old_handoff_path,
        &json!({
            "status": "ready_for_runner",
            "dataset_root": "/tmp/gse228779",
            "column_mapping": {
                "outcome": "Cohort",
                "hypothesis_statement": "GSE228779 liver-cell injury/interferon decoupling",
                "secondary_limitations": ["older note"]
            },
            "handoff_checks": [{"check_id": "primary_direction", "goal": "estimate primary effect", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}],
            "validation_code_blueprints": [{"check_id": "primary_direction", "code": "print('ok')", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}]
        }),
    )
    .unwrap();

    let runner_dir = lane_root(&paths, cycle, "followup-runner-01");
    fs::create_dir_all(&runner_dir).unwrap();
    write_json(
        &runner_dir.join("run-state.json"),
        &json!({"lane_id": "followup-runner-01", "role": "lab-runner", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &runner_dir.join("final-status.json"),
        &json!({
            "lane_id": "followup-runner-01",
            "status": "completed",
            "result_path": runner_dir.join("result.json")
        }),
    )
    .unwrap();
    write_json(
        &runner_dir.join("role-plan.json"),
        &json!({
            "planner_metadata": {
                "analyst_handoff_path": old_handoff_path,
                "analysis_request": {"handoff_path": old_handoff_path}
            }
        }),
    )
    .unwrap();
    write_json(
        &runner_dir.join("result.json"),
        &json!({
            "validation_summary": {"overall_status": "passed", "checks_failed": 0, "blueprints_failed": 0},
            "role_plan": {
                "planner_metadata": {
                    "analyst_handoff_path": old_handoff_path
                }
            }
        }),
    )
    .unwrap();

    std::thread::sleep(std::time::Duration::from_millis(20));
    let new_analyst_dir = lane_root(&paths, cycle, "followup-analyst-02");
    fs::create_dir_all(&new_analyst_dir).unwrap();
    let new_handoff_path = new_analyst_dir.join("handoff-validation-plan.json");
    write_json(
        &new_analyst_dir.join("run-state.json"),
        &json!({"lane_id": "followup-analyst-02", "role": "analyst", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &new_analyst_dir.join("final-status.json"),
        &json!({"lane_id": "followup-analyst-02", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &new_handoff_path,
        &json!({
            "status": "ready_for_runner",
            "dataset_root": "/tmp/gse228779",
            "column_mapping": {
                "outcome": "Cohort",
                "hypothesis_statement": "GSE228779 liver-cell injury/interferon decoupling",
                "secondary_limitations": ["newer patient-aware note"]
            },
            "handoff_checks": [{"check_id": "primary_direction", "goal": "estimate primary effect", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}],
            "validation_code_blueprints": [{"check_id": "primary_direction", "code": "print('ok')", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}]
        }),
    )
    .unwrap();
    // Context refresh can rewrite or copy older handoff artifacts after a
    // newer Analyst lane completes. Dispatch must still use lane recency,
    // not the handoff file mtime, when choosing the executable frontier.
    std::thread::sleep(std::time::Duration::from_millis(20));
    write_json(
        &old_handoff_path,
        &json!({
            "status": "ready_for_runner",
            "dataset_root": "/tmp/gse228779",
            "column_mapping": {
                "outcome": "Cohort",
                "hypothesis_statement": "GSE228779 liver-cell injury/interferon decoupling",
                "secondary_limitations": ["older note refreshed later"]
            },
            "handoff_checks": [{"check_id": "primary_direction", "goal": "estimate primary effect", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}],
            "validation_code_blueprints": [{"check_id": "primary_direction", "code": "print('ok')", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}]
        }),
    )
    .unwrap();

    let created = dispatch_followup_lanes(&paths, cycle, 4).unwrap();
    let runner = created
        .iter()
        .find(|item| item.get("role").and_then(Value::as_str) == Some("lab-runner"))
        .expect("latest equivalent handoff still needs its own LabRunner lane");
    let role_plan = read_json(&PathBuf::from(
        runner
            .get("role_plan_path")
            .and_then(Value::as_str)
            .unwrap(),
    ))
    .unwrap();
    assert_eq!(
        role_plan["planner_metadata"]["analysis_request"]["handoff_path"],
        json!(new_handoff_path.display().to_string())
    );
}

#[test]
fn aborted_direct_handoff_runner_is_retried() {
    let tmp = TempDir::new().unwrap();
    let paths = build_paths(tmp.path());
    let cycle = "cycle-aborted-direct-handoff-runner-retry";
    fs::create_dir_all(plans_root(&paths)).unwrap();
    write_json(
        &plans_root(&paths).join(format!("{cycle}-cycle-plan.json")),
        &json!({"objective": "Retry an Analyst handoff runner if the first direct runner was orphan-aborted."}),
    )
    .unwrap();
    write_stage_gate_search_inputs(&paths, cycle);
    write_stage_gate_kg(&paths, cycle);
    write_json(
        &state_root(&paths).join(format!("{cycle}-lab-director-hypothesis.json")),
        &json!({
            "status": "selected",
            "statement": "GSE228779 liver-cell injury/interferon decoupling.",
            "validation_data_status": "materialized",
            "identification_strategy": {
                "materialized_dataset": {"bundle_path": "/tmp/gse228779"}
            }
        }),
    )
    .unwrap();

    let analyst_dir = lane_root(&paths, cycle, "followup-analyst-01");
    fs::create_dir_all(&analyst_dir).unwrap();
    let handoff_path = analyst_dir.join("handoff-validation-plan.json");
    write_json(
        &analyst_dir.join("run-state.json"),
        &json!({"lane_id": "followup-analyst-01", "role": "analyst", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &analyst_dir.join("final-status.json"),
        &json!({"lane_id": "followup-analyst-01", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &handoff_path,
        &json!({
            "status": "ready_for_runner",
            "dataset_root": "/tmp/gse228779",
            "column_mapping": {
                "outcome": "Cohort",
                "hypothesis_statement": "GSE228779 liver-cell injury/interferon decoupling"
            },
            "handoff_checks": [{"check_id": "primary_direction", "goal": "estimate primary effect", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}],
            "validation_code_blueprints": [{"check_id": "primary_direction", "code": "print('ok')", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}]
        }),
    )
    .unwrap();

    let first_created = dispatch_followup_lanes(&paths, cycle, 4).unwrap();
    let first_runner = first_created
        .iter()
        .find(|item| item.get("role").and_then(Value::as_str) == Some("lab-runner"))
        .expect("initial executable handoff should create a direct LabRunner lane");
    let first_runner_id = first_runner
        .get("lane_id")
        .and_then(Value::as_str)
        .unwrap()
        .to_string();
    write_json(
        &lane_root(&paths, cycle, &first_runner_id).join("run-state.json"),
        &json!({
            "lane_id": first_runner_id,
            "role": "lab-runner",
            "status": "aborted",
            "reason": "orphaned running lane detected during status reconciliation"
        }),
    )
    .unwrap();
    write_json(
        &lane_root(&paths, cycle, &first_runner_id).join("final-status.json"),
        &json!({
            "lane_id": first_runner_id,
            "status": "aborted",
            "reason": "orphaned running lane detected during status reconciliation"
        }),
    )
    .unwrap();

    let retry_created = dispatch_followup_lanes(&paths, cycle, 4).unwrap();
    let retry_runner = retry_created
        .iter()
        .find(|item| item.get("role").and_then(Value::as_str) == Some("lab-runner"))
        .expect("aborted direct handoff runner should be retried");
    assert_ne!(
        retry_runner.get("lane_id").and_then(Value::as_str),
        Some(first_runner_id.as_str())
    );
    let retry_role_plan = read_json(&PathBuf::from(
        retry_runner
            .get("role_plan_path")
            .and_then(Value::as_str)
            .unwrap(),
    ))
    .unwrap();
    assert_eq!(
        retry_role_plan["planner_metadata"]["analysis_request"]["handoff_path"],
        json!(handoff_path.display().to_string())
    );
}

#[test]
fn pre_schedule_dispatch_creates_runner_for_waiting_handoff_with_running_scout() {
    let tmp = TempDir::new().unwrap();
    let paths = build_paths(tmp.path());
    let cycle = "cycle-pre-schedule-handoff-runner";
    fs::create_dir_all(plans_root(&paths)).unwrap();
    write_json(
        &plans_root(&paths).join(format!("{cycle}-cycle-plan.json")),
        &json!({"objective": "Run analyst to runner handoff before slow materialization followups."}),
    )
    .unwrap();
    write_stage_gate_search_inputs(&paths, cycle);
    write_stage_gate_kg(&paths, cycle);
    write_json(
        &state_root(&paths).join(format!("{cycle}-lab-director-hypothesis.json")),
        &json!({
            "status": "selected",
            "statement": "A materialized lead keeps advisory gates out of this test.",
            "validation_data_status": "materialized",
            "identification_strategy": {
                "materialized_dataset": {"bundle_path": "/tmp/materialized"}
            }
        }),
    )
    .unwrap();

    let analyst_lane = "followup-analyst-42";
    let analyst_dir = lane_root(&paths, cycle, analyst_lane);
    fs::create_dir_all(&analyst_dir).unwrap();
    let handoff_path = analyst_dir.join("handoff-validation-plan.json");
    write_json(
        &analyst_dir.join("run-state.json"),
        &json!({"lane_id": analyst_lane, "role": "analyst", "status": "completed"}),
    )
    .unwrap();
    write_json(
        &analyst_dir.join("final-status.json"),
        &json!({"lane_id": analyst_lane, "status": "completed"}),
    )
    .unwrap();
    write_json(
        &handoff_path,
        &json!({
            "status": "ready_for_runner",
            "summary": "Executable handoff awaiting lab-runner execution.",
            "handoff_checks": [{"check_id": "check_latest", "exposures": ["exposure_variable"], "dataset": "materialized-bundle"}],
            "validation_code_blueprints": [{"blueprint_id": "bp_latest", "code": "print('latest')"}]
        }),
    )
    .unwrap();

    let scout_lane = "followup-scout-99";
    let scout_dir = lane_root(&paths, cycle, scout_lane);
    fs::create_dir_all(&scout_dir).unwrap();
    write_json(
        &scout_dir.join("run-state.json"),
        &json!({"lane_id": scout_lane, "role": "scout", "status": "running"}),
    )
    .unwrap();
    write_json(
        &scout_dir.join("role-plan.json"),
        &json!({
            "lane_id": scout_lane,
            "role": "scout",
            "action_type": "data_acquisition_followup",
            "source_brief_id": "slow-materialization"
        }),
    )
    .unwrap();
    create_lane_contract(
        &paths,
        cycle,
        scout_lane,
        "scout",
        "external-driver",
        "run",
        "slow materialization lane",
    )
    .unwrap();

    let created = dispatch_pre_schedule_followups(&paths, cycle, 4, 4).unwrap();
    let runner = created
        .iter()
        .find(|item| item.get("role").and_then(Value::as_str) == Some("lab-runner"))
        .expect("waiting executable handoff should pre-schedule a lab-runner");
    assert_eq!(
        runner.get("source_brief_id").and_then(Value::as_str),
        Some("analyst-handoff")
    );
    let role_plan_path = PathBuf::from(
        runner
            .get("role_plan_path")
            .and_then(Value::as_str)
            .unwrap(),
    );
    let role_plan = read_json(&role_plan_path).unwrap();
    assert_eq!(
        role_plan["planner_metadata"]["analysis_request"]["handoff_path"],
        json!(handoff_path.display().to_string())
    );
}

#[test]
fn changing_paper_counts_do_not_make_a_failed_literature_lineage_unbounded() {
    // MEASURED ON cycle-a-20260919, 2026-10-06. Trigger lanes
    // followup-scout-258, -259, and -260 finished after conclusion across two
    // recovery lineages. Both lineages kept ending
    // adaptive_literature_search_incomplete while paper_count changed, so the
    // volatile outcome key kept scheduling more searches instead of leaving
    // the director's decision-critical Chronicle pivot runnable.
    let tmp = TempDir::new().unwrap();
    let paths = build_paths(tmp.path());
    let cycle = "cycle-bounded-literature-recovery-lineage";
    fs::create_dir_all(cycle_lanes_root(&paths, cycle)).unwrap();

    let attempts = [
        (
            "followup-scout-241",
            "reasoning_literature_scout",
            "hypothesis-gate",
            11,
        ),
        (
            "followup-scout-235",
            "abstract_review_followup",
            "hypothesis-restart",
            0,
        ),
        (
            "followup-scout-249",
            "adaptive_search_followup",
            "followup-scout-235",
            55,
        ),
        (
            "followup-scout-258",
            "adaptive_search_followup",
            "followup-scout-241",
            20,
        ),
        (
            "followup-scout-259",
            "adaptive_search_followup",
            "followup-scout-249",
            65,
        ),
        (
            "followup-scout-260",
            "adaptive_search_followup",
            "followup-scout-258",
            27,
        ),
    ];
    for (index, (lane_id, action_type, source_brief_id, paper_count)) in
        attempts.into_iter().enumerate()
    {
        let lane_dir = lane_root(&paths, cycle, lane_id);
        fs::create_dir_all(&lane_dir).unwrap();
        write_json(
            &lane_dir.join("role-plan.json"),
            &json!({
                "lane_id": lane_id,
                "role": "scout",
                "action_type": action_type,
                "source_brief_id": source_brief_id
            }),
        )
        .unwrap();
        write_json(
            &lane_dir.join("final-status.json"),
            &json!({
                "lane_id": lane_id,
                "status": "failed",
                "completed_at": format!("2026-10-06T03:{index:02}:00Z")
            }),
        )
        .unwrap();
        write_json(
            &lane_dir.join("result.json"),
            &json!({
                "status": "insufficient_corpus",
                "failure_category": "adaptive_literature_search_incomplete",
                "paper_count": paper_count,
                "search_agent_assessment": {
                    "errors": if index < 2 {
                        json!(["search_not_completed", "coverage_gaps_missing"])
                    } else {
                        json!(["search_not_completed", "coverage_gaps_pending"])
                    }
                },
                "recommended_actions": [{
                    "type": "adaptive_search_followup",
                    "description": "resume broad literature acquisition"
                }]
            }),
        )
        .unwrap();
    }

    let mut actions = vec![json!({
        "type": "chronicle_evidence_request_followup",
        "preferred_role": "chronicle",
        "description": "answer the director's bounded exact-hash question"
    })];
    collect_failed_literature_recovery_actions(&paths, cycle, &mut actions).unwrap();

    assert_eq!(actions.len(), 1, "a fourth adaptive resume must not be offered");
    assert_eq!(
        actions[0].get("type").and_then(Value::as_str),
        Some("chronicle_evidence_request_followup"),
        "the targeted pivot must remain available to advance the cycle"
    );
}

#[test]
fn measured_gate_methods_assignment_is_dispatched_after_an_interpretation() {
    // MEASURED ON cycle-a-20260919, 2026-12-04: Analyst 2372
    // completed an interpretation of Runner 869 in place of the gate's seed
    // provenance audit. Its saved dispatch task suppressed the audit while
    // Runners 874–879 waited for an analyst handoff and no analyst was open.
    let temp = TempDir::new().unwrap();
    let paths = build_paths(&temp.path().join(".research-lab"));
    let cycle = "cycle-a-20260919";
    let state = state_root(&paths);
    let health = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../src/orchestrator/pipeline_health.js")
        .canonicalize()
        .unwrap();
    let absent_analyst = || -> Value {
        let output = std::process::Command::new("node")
            .args(["-e", r#"
                const { pipelineHealthFindings } = require(process.argv[1]);
                const findings = pipelineHealthFindings({
                    cwd: process.argv[2], cycleId: process.argv[3],
                    now: Date.parse("2026-12-04T01:48:11.083Z"), env: {},
                });
                process.stdout.write(JSON.stringify(findings.find(
                    (finding) => finding.signature === "pipeline_health:awaited_role_absent:analyst"
                )?.lane_ids ?? []));
            "#])
            .arg(&health)
            .arg(&paths.project_root)
            .arg(cycle)
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let date_contract = |dir: &Path, created_at: u64| {
        fs::File::options()
            .write(true)
            .open(dir.join("lane-contract.json"))
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(created_at))
            .unwrap();
    };
    let script = paths.project_root.join("src/policy/analysis_contract.js");
    fs::create_dir_all(script.parent().unwrap()).unwrap();
    fs::write(&script, include_str!("../../../../../src/policy/analysis_contract.js")).unwrap();
    let bind = |arg: &str| -> Value {
        let output = std::process::Command::new("node")
            .arg(&script)
            .arg(&paths.project_root)
            .arg(cycle)
            .arg(arg)
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        serde_json::from_slice(&output.stdout).unwrap()
    };
    write_json(&state.join(format!("{cycle}-analysis-contract-policy.json")), &json!({
        "enabled": true, "specs": {"paired_observation_cut_intervention": {"comparator": "chunked_bc"}}
    })).unwrap();
    write_json(&state.join(format!("{cycle}-lab-director-hypothesis.json")), &json!({
        "status": "selected", "selected_hypothesis": {
            "primary_family": "paired_observation_cut_intervention", "statement": "The paired yaw cut changes the success gap."
        }
    })).unwrap();
    let contract = bind("--current");
    let measured_by = ["followup-runner-869", "followup-runner-871", "followup-runner-872"];
    let mut lane_statuses = Vec::new();
    for lane in measured_by {
        let dir = lane_root(&paths, cycle, lane);
        write_json(&dir.join("analysis-contract-preflight.json"), &json!({"contract_id": contract["contract_id"]})).unwrap();
        write_json(&dir.join("result.json"), &json!({"analysis_contract_validation": {
            "contract_id": contract["contract_id"], "status": "verified", "evidence_role": "primary"
        }})).unwrap();
        lane_statuses.push(json!({"lane_id": lane, "role": "lab-runner", "status": "completed"}));
    }
    let mut skipped = Vec::new();
    for (number, created_at) in [
        (877, 1_796_210_412),
        (874, 1_796_113_892),
        (875, 1_796_114_071),
        (876, 1_796_114_267),
        (878, 1_796_235_763),
        (879, 1_796_318_724),
    ] {
        let lane = format!("followup-runner-{number}");
        create_lane_contract(&paths, cycle, &lane, "lab-runner", "external-driver", "driver-exec", "wait for a handoff").unwrap();
        date_contract(&lane_root(&paths, cycle, &lane), created_at);
        lane_statuses.push(json!({"lane_id": lane, "role": "lab-runner", "status": "pending"}));
        skipped.push(json!({
            "lane_id": lane, "awaited_role": "analyst",
            "reason": "waiting-for-analyst-handoff no_completed_analyst_handoff=true",
            "clears_when": "an analyst lane completes and emits a handoff"
        }));
    }
    write_json(&plans_root(&paths).join(format!("{cycle}-run-summary.json")), &json!({
        "pass_summaries": [{"skipped": skipped}]
    })).unwrap();
    let run_state = state.join(format!("{cycle}-cycle-run-state.json"));
    write_json(&run_state, &json!({"lane_statuses": lane_statuses})).unwrap();
    write_stage_gate_search_inputs(&paths, cycle);
    write_stage_gate_kg(&paths, cycle);
    let description = "Audit seed generation and qualification. If contemporaneous provenance is unavailable, use a prospectively specified independent fit-seed schedule and regenerate paired rollouts.";
    write_json(&state.join(format!("{cycle}-gate-review.json")), &json!({
        "hypothesis_gate_passed": true, "recommended_followup_actions": [{
            "type": "methods_followup", "preferred_role": "analyst", "target_rubric": "gate_independence",
            "priority": "high", "description": description, "latest_validation_lane_id": "followup-runner-872"
        }]
    })).unwrap();
    let dispatch_audit = || {
        dispatch_followup_lanes(&paths, cycle, 4).unwrap().into_iter()
            .find(|lane| lane["role"] == "analyst" && lane["source_brief_id"] == "gate-review")
    };
    let first = dispatch_audit().expect("the gate requests an analyst audit");
    let first_id = first["lane_id"].as_str().unwrap();
    let first_dir = lane_root(&paths, cycle, first_id);
    let mut first_plan = read_json(&first_dir.join("role-plan.json")).unwrap();
    first_plan["action_type"] = json!("runner_result_interpretation_followup");
    first_plan["source_brief_id"] = json!("followup-runner-869");
    write_json(&first_dir.join("role-plan.json"), &first_plan).unwrap();
    fs::rename(first_dir.join("task.md"), first_dir.join("dispatch-task.md")).unwrap();
    fs::write(first_dir.join("task.md"), "# Canonical analysis assignment\n\nInterpret Runner 869.").unwrap();
    write_json(&first_dir.join("dispatch-binding.json"), &json!({
        "contract_id": contract["contract_id"], "measured_by": measured_by
    })).unwrap();
    write_json(&first_dir.join("final-status.json"), &json!({
        "status": "completed", "completed_at": "2026-12-03T18:48:20Z"
    })).unwrap();
    date_contract(&first_dir, 1_796_319_987);
    lane_statuses.push(json!({"lane_id": first_id, "role": "analyst", "status": "completed"}));
    let latest = "followup-analyst-2379";
    create_lane_contract(&paths, cycle, latest, "analyst", "codex-agent", "read-write-scoped", "interpret Runner 869").unwrap();
    let latest_dir = lane_root(&paths, cycle, latest);
    date_contract(&latest_dir, 1_796_326_361);
    write_json(&latest_dir.join("final-status.json"), &json!({
        "status": "completed", "completed_at": "2026-12-03T19:39:30Z"
    })).unwrap();
    lane_statuses.push(json!({"lane_id": latest, "role": "analyst", "status": "completed"}));
    write_json(&run_state, &json!({"lane_statuses": lane_statuses})).unwrap();
    let waiters: Vec<_> = skipped.iter().map(|item| &item["lane_id"]).collect();
    assert_eq!(absent_analyst(), json!(waiters));

    let retry = dispatch_audit().expect("Runner 869's interpretation did not answer the gate audit");
    let retry_id = retry["lane_id"].as_str().unwrap();
    assert_ne!(first_id, retry_id);
    bind(retry_id);
    let retry_dir = lane_root(&paths, cycle, retry_id);
    date_contract(&retry_dir, 1_796_348_891);
    assert_eq!(absent_analyst(), json!([]));
    let plan = read_json(&retry_dir.join("role-plan.json")).unwrap();
    assert_eq!(plan["action_type"], "methods_followup");
    assert_eq!(plan["source_brief_id"], "gate-review");
    let assigned = plan["followup_description"].as_str().unwrap();
    assert!(assigned.starts_with(description));
    assert!(assigned.contains("runs no further primary execution of this measurement specification"));
    assert!(assigned.contains("analysis_evidence_role=supporting"));

    write_json(&retry_dir.join("final-status.json"), &json!({"status": "completed"})).unwrap();
    assert!(dispatch_audit().is_none(), "an analyst assigned the audit already completed");
}
