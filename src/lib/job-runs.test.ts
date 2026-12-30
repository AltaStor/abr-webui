// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { jobRuns, runTypeLabel, successRateOf, withHistory } from "@/lib/job-runs";
import type { JobLastRun, Session, SessionStatus } from "@/types";

const START = Date.parse("2026-12-30T10:00:00Z");
const at = (minute: number) => new Date(START + minute * 60_000).toISOString();

/** The backup of a VM in a run, from one minute to another. */
function backup(run: string, vm: string, status: SessionStatus, from: number, to: number, more: Partial<Session> = {}): Session {
  const open = status === "running" || status === "queued";
  const vmStatus = status === "queued" ? "pending" : status;
  const durationSec = (to - from) * 60;
  return {
    id: `${run}-${vm}-${from}`,
    jobId: "job",
    jobName: "Nightly",
    runId: run,
    type: "backup",
    status,
    backupType: "incremental",
    startedAt: at(from),
    finishedAt: open ? null : at(to),
    durationSec,
    progress: open ? 50 : 100,
    processedGB: 10,
    transferredGB: 2,
    throughputMBps: 100,
    vmCount: 1,
    vmResults: [{ vmId: vm, vmName: `VM ${vm}`, status: vmStatus, processedGB: 10, transferredGB: 2, durationSec, message: more.message }],
    triggeredBy: "schedule",
    ...more,
  };
}

describe("a run of several VMs", () => {
  test("has the time, the bytes and the worst result of all of them", () => {
    const [run, ...others] = jobRuns([
      backup("r", "a", "success", 0, 10),
      backup("r", "b", "failed", 0, 5, { message: "no space left" }),
      backup("r", "c", "warning", 0, 20, { message: "not quiesced" }),
    ]);
    assert.deepEqual(others, []);
    assert.equal(run.status, "failed");
    assert.equal(run.message, "VM b: no space left");
    assert.deepEqual([run.startedAt, run.finishedAt, run.durationSec], [at(0), at(20), 1200]);
    assert.deepEqual([run.vmCount, run.processedGB, run.transferredGB], [3, 30, 6]);
    assert.deepEqual(run.vmResults.map((vm) => vm.status), ["success", "failed", "warning"]);
  });

  test("is running until the last VM is done, also between two of them", () => {
    const [run] = jobRuns([backup("r", "a", "success", 0, 10), backup("r", "b", "queued", 0, 10)]);
    assert.equal(run.status, "running");
    assert.equal(run.finishedAt, null);
    assert.equal(run.progress, 75);
    const [waiting] = jobRuns([backup("r", "a", "queued", 0, 1), backup("r", "b", "queued", 0, 1)]);
    assert.equal(waiting.status, "queued");
  });

  test("counts a VM that was tried again with its last try", () => {
    const failed = backup("r", "a", "failed", 0, 5, { message: "timeout" });
    const retry = backup("r", "a", "success", 10, 15, { triggeredBy: "retry" });
    const [run] = jobRuns([failed, retry, backup("r", "b", "success", 0, 5)]);
    assert.equal(run.status, "success");
    assert.equal(run.vmCount, 2);
    assert.equal(run.message, undefined);
    assert.equal(run.finishedAt, at(15));
  });

  test("names the types of the backups when they differ", () => {
    const [run] = jobRuns([backup("r", "a", "success", 0, 1), backup("r", "b", "success", 0, 1, { backupType: "full" })]);
    assert.equal(runTypeLabel(run)?.split(", ").length, 2);
  });
});

test("the server's account of the last run goes before the sessions at hand", () => {
  const sessions = [backup("r", "a", "success", 0, 5)];
  const account: JobLastRun = {
    id: "r", startedAt: at(0), finishedAt: at(30), result: "failed",
    vmCount: 2, succeeded: 1, warning: 0, failed: 1, stopped: 0, running: 0, vms: [],
  };
  const [cut] = jobRuns(sessions, account);
  assert.deepEqual([cut.status, cut.finishedAt, cut.durationSec], ["failed", at(30), 1800]);
  // A failed backup that will be tried again.
  const [pending] = jobRuns([backup("r", "a", "failed", 0, 5)], { ...account, result: "running", finishedAt: null });
  assert.deepEqual([pending.status, pending.finishedAt], ["running", null]);
});

test("the success rate counts runs, not VMs, and none that was stopped", () => {
  const vms = ["a", "b", "c", "d"];
  const runs = jobRuns([
    ...vms.map((vm) => backup("one", vm, vm === "a" ? "failed" : "success", 0, 5)),
    ...vms.map((vm) => backup("two", vm, "success", 10, 15)),
    ...vms.map((vm) => backup("three", vm, "stopped", 20, 25)),
  ]);
  assert.deepEqual(successRateOf(runs), { rate: 50, runs: 2 });
  assert.deepEqual(successRateOf([]), { rate: null, runs: 0 });
});

test("a job's figures do not depend on what else the console has loaded", () => {
  const cut = backup("old", "a", "failed", -60, -55);
  const own = [backup("one", "a", "success", 0, 5), backup("two", "a", "running", 10, 11)];
  const ended = backup("two", "a", "success", 10, 15);
  const runs = jobRuns(withHistory({ sessions: own, complete: false }, [cut, ended]));
  assert.deepEqual(runs.map((run) => [run.id, run.status]), [["two", "success"], ["one", "success"]]);
});
