"use strict";

// The few fields of each lane's role plan that a refresh sorts lanes by, kept
// in one file so the refresh does not parse every plan again to find them.
//
// MEASURED ON cycle-a-20260919, 2026-12-03: the cycle had 11,447
// lanes and a role plan is about 200 KB. The external-validation scan parsed
// all of them on every refresh to read four short strings each: 14.6 of the 45
// seconds a refresh took with the files already in memory. Beside a starting
// lane the files were not in memory, the refresh read 110 MB/s from disk for
// over a minute, and the 180 s limit on a lane-end refresh killed it before
// the paper review was written.
//
// A plan is read again when its size or modification time changes: the
// dispatcher rewrites it before launch. The index is an optimisation; the
// lanes are the record, and a missing or unreadable index is rebuilt.

const fs = require("fs");
const path = require("path");

const INDEX_VERSION = 1;
// A plan over this size is not parsed here. The scans that use the index did
// not parse them either: some recovery plans carry hundreds of MB of context.
const MAX_PLAN_BYTES = 5 * 1024 * 1024;

function indexPath(root, cycleId) {
  return path.join(root, "state", `${cycleId}-lane-plan-index.json`);
}

function readIndex(file) {
  try {
    const index = JSON.parse(fs.readFileSync(file, "utf8"));
    return index?.version === INDEX_VERSION && index.lanes && typeof index.lanes === "object" ? index.lanes : {};
  } catch {
    return {};
  }
}

function planEntry(planPath, stat) {
  const entry = { mtime_ms: stat.mtimeMs, size: stat.size };
  if (stat.size > MAX_PLAN_BYTES) return { ...entry, oversize: true };
  let plan = null;
  try {
    plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  } catch {
    plan = null;
  }
  if (!plan || typeof plan !== "object") return { ...entry, unreadable: true };
  const metadata = plan.planner_metadata && typeof plan.planner_metadata === "object" ? plan.planner_metadata : {};
  const reviewAction = metadata.review_action && typeof metadata.review_action === "object" ? metadata.review_action : {};
  const kept = {
    role: plan.role,
    action_type: plan.action_type,
    requested_action_type: plan.requested_action_type,
    task_type: plan.task_type,
    target_rubric: plan.target_rubric,
    planner_target_rubric: metadata.target_rubric,
    review_action_type: reviewAction.type,
  };
  for (const [key, value] of Object.entries(kept)) {
    if (value !== undefined) entry[key] = value;
  }
  return entry;
}

// Every lane directory of the cycle, in directory order, with its entry: null
// where the lane has no role plan yet, `unreadable` where the plan does not
// parse, `oversize` where it was too large to parse.
function lanePlanIndex({ root, cycleId }) {
  const lanesDir = path.join(root, "lanes", cycleId);
  const lanes = new Map();
  let names = [];
  try {
    names = fs.readdirSync(lanesDir);
  } catch {
    return lanes;
  }
  const file = indexPath(root, cycleId);
  const cached = readIndex(file);
  const next = {};
  let changed = false;
  for (const name of names) {
    const planPath = path.join(lanesDir, name, "role-plan.json");
    let stat = null;
    try {
      stat = fs.statSync(planPath);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      lanes.set(name, null);
      continue;
    }
    const known = cached[name];
    if (known && known.mtime_ms === stat.mtimeMs && known.size === stat.size) {
      next[name] = known;
    } else {
      next[name] = planEntry(planPath, stat);
      changed = true;
    }
    lanes.set(name, next[name]);
  }
  if (changed || Object.keys(next).length !== Object.keys(cached).length) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const partial = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(partial, JSON.stringify({ cycle_id: cycleId, version: INDEX_VERSION, lanes: next }));
      fs.renameSync(partial, file);
    } catch {
      // The index is an optimisation; the lanes are the record.
    }
  }
  return lanes;
}

module.exports = { MAX_PLAN_BYTES, lanePlanIndex };
