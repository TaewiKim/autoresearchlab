//! A research lane does not edit the harness it runs in.
//!
//! MEASURED ON cycle-a-20260919, 2026-12-02/03: followup-illustrator-97
//! (14:48 UTC) rewrote src/reporting/figure_deck.js in the live tree, hard-coding
//! this cycle's yaw-cut figures -- Runner 872's table paths, captions, an
//! uppercase panel letter and a cut key bound to the wrong condition -- into the
//! figure-deck builder. From then on the paper's figures were drawn by that code.
//! Every writing-guide review for the next fourteen hours (Gatekeepers 2344 to
//! 2382) flagged the same figure defects, and no illustrator could reach them:
//! the defects lived in the harness, not in any figure an illustrator returned.
//! The edit also blocked the maintainer, which refuses a fix touching a path with
//! local changes in the main tree.
//!
//! Lanes run with the project root as their working directory, so the sandbox
//! cannot tell the harness's source from the lane's own files. The main tree
//! changes only by fast-forward to a committed fix (the maintainer works in its
//! own worktree, orchestrator/maintainer.js), so an uncommitted change to a
//! tracked harness file when a lane finishes is the lane's. It is restored, and
//! the lane's events and a file in its directory say which paths and why.

use anyhow::Result;
use serde_json::json;
use std::path::Path;
use std::process::Command;

use crate::core::model::AppPaths;
use crate::core::support::now_iso;

/// The harness's own source, relative to the project root.
const HARNESS_SOURCE: [&str; 6] = ["src", "native", "tests", "drivers", "scripts", "docker"];

fn modified_tracked_source(project_root: &Path) -> Vec<String> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(project_root)
        .args(["diff", "--name-only", "--relative", "HEAD", "--"])
        .args(HARNESS_SOURCE);
    let Ok(output) = command.output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// Restore tracked harness files a lane changed; returns the restored paths.
pub(crate) fn restore_harness_source_after_lane(
    paths: &AppPaths,
    lane_dir: &Path,
    lane_id: &str,
) -> Result<Vec<String>> {
    if std::env::var("RESEARCHLAB_SOURCE_GUARD").is_ok_and(|value| value == "0") {
        return Ok(Vec::new());
    }
    // Only what changed while this lane existed: an edit already present when
    // the lane was created is not the lane's (a developer's working copy, say).
    let since = std::fs::metadata(lane_dir.join("lane-contract.json"))
        .and_then(|meta| meta.modified())
        .ok();
    let changed: Vec<String> = modified_tracked_source(&paths.project_root)
        .into_iter()
        .filter(|relative| {
            let Some(since) = since else { return true };
            std::fs::metadata(paths.project_root.join(relative))
                .and_then(|meta| meta.modified())
                .map(|modified| modified >= since)
                .unwrap_or(false)
        })
        .collect();
    if changed.is_empty() {
        return Ok(changed);
    }
    let status = Command::new("git")
        .arg("-C")
        .arg(&paths.project_root)
        .args(["checkout", "HEAD", "--"])
        .args(&changed)
        .status();
    let restored = status.map(|status| status.success()).unwrap_or(false);
    crate::core::support::write_json(
        &lane_dir.join("harness-source-restored.json"),
        &json!({
            "lane_id": lane_id,
            "restored_at": now_iso(),
            "restored": restored,
            "paths": changed,
            "why": "a lane does not edit the harness it runs in; write generators and scratch files inside the lane directory",
        }),
    )?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").arg("-C").arg(dir).args(args).status().unwrap().success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn a_lane_edit_to_harness_source_is_restored_and_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]);
        git(root, &["config", "user.email", "t@example.invalid"]);
        git(root, &["config", "user.name", "t"]);
        std::fs::create_dir_all(root.join("src/reporting")).unwrap();
        std::fs::write(root.join("src/reporting/figure_deck.js"), "original\n").unwrap();
        std::fs::create_dir_all(root.join("notes")).unwrap();
        std::fs::write(root.join("notes/n.md"), "x\n").unwrap();
        git(root, &["add", "."]);
        git(root, &["commit", "-q", "-m", "init"]);
        std::fs::write(root.join("src/reporting/figure_deck.js"), "hard-coded figures\n").unwrap();
        std::fs::write(root.join("notes/n.md"), "edited outside the harness source\n").unwrap();
        let paths = AppPaths {
            project_root: root.to_path_buf(),
            runtime_root: root.join(".research-lab"),
            data_root: root.join("data"),
            stats_driver_script: std::path::PathBuf::from("unused"),
            literature_driver_script: std::path::PathBuf::from("unused"),
        };
        let lane_dir = root.join("lane");
        std::fs::create_dir_all(&lane_dir).unwrap();
        // The lane exists before it edits.
        std::fs::write(lane_dir.join("lane-contract.json"), "{}").unwrap();
        let earlier = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        std::fs::File::options().write(true).open(lane_dir.join("lane-contract.json")).unwrap().set_modified(earlier).unwrap();
        let restored = restore_harness_source_after_lane(&paths, &lane_dir, "followup-illustrator-97").unwrap();
        assert_eq!(restored, vec!["src/reporting/figure_deck.js".to_string()]);
        // A checkout may write CRLF on a Windows host (core.autocrlf).
        assert_eq!(std::fs::read_to_string(root.join("src/reporting/figure_deck.js")).unwrap().replace("\r\n", "\n"), "original\n");
        assert_eq!(std::fs::read_to_string(root.join("notes/n.md")).unwrap(), "edited outside the harness source\n");
        let record: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(lane_dir.join("harness-source-restored.json")).unwrap()).unwrap();
        assert_eq!(record["restored"], json!(true));
        assert!(restore_harness_source_after_lane(&paths, &lane_dir, "x").unwrap().is_empty(), "a clean tree restores nothing");
    }
}
