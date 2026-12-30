// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The server makes a session for each VM of a run. What a job's page says about
 * a run is about all of them. */
import { backupTypeLabel } from "@/lib/run-type";
import type { BackupJob, JobHistory, JobLastRun, Session, SessionStatus, VmRunResult } from "@/types";

/** One run of a job, drawn like a session: its VMs in `vmResults`, its bytes and
 *  its time those of all its sessions. */
export interface JobRun extends Session {
  sessions: Session[];
}

/** Which result a run has when its VMs have different ones. */
const WORST_FIRST: readonly SessionStatus[] = ["running", "queued", "failed", "stopped", "warning", "unknown", "success"];
const VM_WORST_FIRST: readonly VmRunResult["status"][] = [
  "running",
  "pending",
  "failed",
  "stopped",
  "warning",
  "unknown",
  "success",
];

const worst = <T>(order: readonly T[], results: T[]): T =>
  results.reduce((a, b) => (order.indexOf(b) < order.indexOf(a) ? b : a));

function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

export const isOpen = (session: Session): boolean => session.status === "running" || session.status === "queued";

const startOf = (session: Session): number => Date.parse(session.startedAt);
/** Of a session still going: when it was last read. */
const endOf = (session: Session): number =>
  session.finishedAt ? Date.parse(session.finishedAt) : startOf(session) + session.durationSec * 1000;

const sum = (sessions: Session[], of: (session: Session) => number): number =>
  sessions.reduce((total, session) => total + of(session), 0);

const vmOf = (session: Session): string => session.vmResults[0]?.vmId ?? session.id;

/** A VM whose backup failed and was tried again counts with the later try. */
function withoutRetried(sessions: Session[]): Session[] {
  return sessions.filter(
    (session) =>
      session.status !== "failed" ||
      !sessions.some((x) => x.triggeredBy === "retry" && vmOf(x) === vmOf(session) && startOf(x) > startOf(session)),
  );
}

/** A VM has several sessions in a run when a copy brings several restore points. */
function vmResultsOf(sessions: Session[]): VmRunResult[] {
  const all = sessions.flatMap(({ type, vmResults, outcome }) =>
    // What a copy or a replication did is said for each VM.
    vmResults.map((vm) => ({ ...vm, message: vm.message ?? (type === "backup" ? undefined : outcome) })),
  );
  return [...groupBy(all, (vm) => vm.vmId).values()].map((results) => {
    if (results.length === 1) return results[0];
    const status = worst(VM_WORST_FIRST, results.map((r) => r.status));
    return {
      ...results[0],
      status,
      processedGB: results.reduce((total, r) => total + r.processedGB, 0),
      transferredGB: results.reduce((total, r) => total + r.transferredGB, 0),
      durationSec: results.reduce((total, r) => total + r.durationSec, 0),
      message: results.find((r) => r.status === status && r.message)?.message,
    };
  });
}

function asRun(id: string, all: Session[]): JobRun {
  const sessions = [...all].sort((a, b) => startOf(a) - startOf(b));
  const counted = withoutRetried(sessions);
  const first = sessions[0];
  if (sessions.length === 1) return { ...first, id, sessions };

  const statuses = counted.map((s) => s.status);
  const open = counted.filter(isOpen);
  // A run whose first VMs are done is under way, also while the next one waits.
  const status = open.length > 0 && open.length < counted.length ? "running" : worst(WORST_FIRST, statuses);
  const vmResults = vmResultsOf(counted);
  const problem = counted.find((s) => s.status === status && s.message);
  const running = counted.find((s) => s.status === "running");
  const named = (session: Session | undefined, text: string | undefined) =>
    text && vmResults.length > 1 ? `${session?.vmResults[0]?.vmName}: ${text}` : text;
  const durationSec = Math.round((Math.max(...counted.map(endOf)) - startOf(first)) / 1000);
  const transferredGB = sum(counted, (s) => s.transferredGB);
  const processedGB = sum(counted, (s) => s.processedGB);
  const rate = (gb: number, live: (session: Session) => number) =>
    open.length > 0 ? sum(open, live) : durationSec > 0 ? Math.round((gb * 1024) / durationSec) : 0;
  return {
    ...first,
    id,
    sessions,
    status,
    backupType: counted.every((s) => s.backupType === "full") ? "full" : "incremental",
    typeUnknown: counted.every((s) => s.typeUnknown),
    synthetic: counted.every((s) => s.synthetic),
    finishedAt: open.length > 0 ? null : new Date(Math.max(...counted.map(endOf))).toISOString(),
    durationSec,
    progress: sum(counted, (s) => (isOpen(s) || s.status === "failed" || s.status === "stopped" ? s.progress : 100)) / counted.length,
    processedGB,
    transferredGB,
    throughputMBps: rate(transferredGB, (s) => s.throughputMBps),
    guestReadMBps: rate(processedGB, (s) => s.guestReadMBps ?? 0),
    noByteCounters: counted.every((s) => s.noByteCounters),
    vmCount: vmResults.length,
    vmResults,
    message: named(problem, problem?.message),
    stageMessage: named(running, running?.stageMessage),
    outcome: undefined,
    stopping: open.length > 0 && open.every((s) => s.stopping),
    diskAccess: counted.every((s) => JSON.stringify(s.diskAccess) === JSON.stringify(first.diskAccess))
      ? first.diskAccess
      : undefined,
  };
}

/** The runs of a job, newest first. `lastRun` is the server's own account of the
 *  last one: it also knows of VMs whose sessions are not in `sessions`, and of a
 *  backup that failed and will be tried again. */
export function jobRuns(sessions: Session[], lastRun?: JobLastRun | null): JobRun[] {
  return [...groupBy(sessions, (session) => session.runId ?? session.id)]
    .map(([id, all]) => {
      const run = asRun(id, all);
      if (id !== lastRun?.id || run.status === "queued") return run;
      const status = worst(WORST_FIRST, [run.status, lastRun.result]);
      if (status === "running" || !lastRun.finishedAt) return { ...run, status, finishedAt: null };
      const durationSec = Math.round((Date.parse(lastRun.finishedAt) - startOf(run)) / 1000);
      return { ...run, status, finishedAt: lastRun.finishedAt, durationSec };
    })
    .sort((a, b) => startOf(b) - startOf(a));
}

/** The runs of each job, newest first; those of no job, like a restore, under "". */
export function runsByJob(sessions: Session[], jobs: BackupJob[]): Map<string, JobRun[]> {
  const lastRuns = new Map(jobs.map((job) => [job.id, job.lastRun]));
  return new Map([...groupBy(sessions, (session) => session.jobId)].map(([id, all]) => [id, jobRuns(all, lastRuns.get(id))]));
}

/** The session of a run whose log is of interest: the one at work, else the one
 *  that ended last. */
export function sessionAtWork(run: JobRun): Session {
  const ended = run.sessions.filter((session) => session.finishedAt);
  return (
    run.sessions.find((session) => session.status === "running") ??
    (ended.length > 0 ? ended.reduce((a, b) => (endOf(b) >= endOf(a) ? b : a)) : run.sessions[0])
  );
}

/** A job's sessions: its own history, read once, with what the poll has read
 *  since. What the poll holds from before the history begins is left out, or
 *  the oldest runs would be there in part. */
export function withHistory(history: JobHistory | undefined, polled: Session[]): Session[] {
  if (!history?.sessions.length) return polled;
  const from = history.complete ? -Infinity : Math.min(...history.sessions.map(startOf));
  const byId = new Map(history.sessions.map((session) => [session.id, session]));
  for (const session of polled) if (startOf(session) >= from) byId.set(session.id, session);
  return [...byId.values()];
}

/** How many runs the success rate looks back. */
export const RATED_RUNS = 30;

/** How many of the newest runs that ended by themselves were successful, in
 *  percent. A stopped run says nothing about whether the job works, so like a
 *  running one it is left out; without any other there is no rate. */
export function successRateOf(runs: JobRun[]): { rate: number | null; runs: number } {
  const rated = runs
    .filter((run) => run.status === "success" || run.status === "warning" || run.status === "failed")
    .slice(0, RATED_RUNS);
  const good = rated.filter((run) => run.status === "success").length;
  return { rate: rated.length ? Math.round((good / rated.length) * 100) : null, runs: rated.length };
}

/** "Incremental", or "Full, Incremental" when the run's VMs differ. */
export function runTypeLabel(run: JobRun): string | null {
  const known = run.sessions.filter((session) => !session.typeUnknown);
  const labels = (known.length > 0 ? known : run.sessions).map(backupTypeLabel).filter((label) => label !== null);
  return labels.length ? [...new Set(labels)].join(", ") : null;
}
