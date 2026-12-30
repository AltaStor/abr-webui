// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The "live" world driver — the console as a client of a backup server.
 *
 * It reads the server's lists over REST on a timer and puts them into the store
 * (see "reading" below), and sends what the user does. An action shows its
 * result at once and has the lists it changed read again.
 */
import * as api from "@/services/api.http";
import type {
  BackupJob,
  Environment,
  LogLine,
  RebuildResult,
  Repository,
  RepositoryValidationResult,
  Session,
  VM,
} from "@/types";
import type {
  BlockingJobRef,
  ConfigBackupOutcome,
  EnvDeleteResult,
  JobPatch,
  RepoDeleteResult,
  RepositoryWriteResult,
  WorldActions,
  WorldDriver,
  WorldHandle,
  WorldList,
  WorldState,
} from "@/store/world.types";
import { retentionRefused } from "@/store/world.types";
import { applyReadState, persistAllAlertsRead, persistAlertRead } from "@/store/notifications.persist";
import { isVm } from "@/lib/vm-ref";
import { isOpen } from "@/lib/job-runs";
import { keepSame, type ListEntry } from "@/lib/keepSame";
import { segmentChainPoints } from "@/lib/restore-points";
import { restoreRunName } from "@/lib/format";
import { can, usePermissionsStore } from "@/store/permissions";

/** How often the lists are read while a run is going, and otherwise. */
const ACTIVE_POLL_MS = 2_500;
const IDLE_POLL_MS = 8_000;
/** The inventory and the backups are the largest answers, so they are read when
 *  something changed them (a run ended, an environment was scanned) and else
 *  this often. While runs go on ending, at most every `CATALOG_BUSY_MS`. */
const CATALOG_IDLE_MS = 60_000;
const CATALOG_BUSY_MS = 15_000;
/** Per-session live-log cap — matches the sim driver and the appliance. */
const LOG_CAP = 400;

/** Extracts the blocking-job list from a 409 `{error:{details:{jobs}}}` body
 *  (see remove_inventory_record / remove_repository_record in abr_v41.py). */
function blockingJobsFromApiError(body: unknown): BlockingJobRef[] {
  const details = (body as { error?: { details?: { jobs?: unknown } } } | null)?.error?.details;
  const rawJobs = details?.jobs;
  if (!Array.isArray(rawJobs)) return [];
  return rawJobs
    .filter((job): job is Record<string, unknown> => !!job && typeof job === "object")
    .map((job) => ({ id: String(job.id ?? ""), name: String(job.name ?? "") || "Job" }));
}

/** One message for anything that came back from a failed request, whatever
 *  shape it arrived in. Prefers the appliance's own text over a status code —
 *  "S3 bucket 'x' does not support compliance immutability" beats "422". */
function apiFailureMessage(err: unknown): string {
  if (err instanceof api.ApiError) {
    return api.apiErrorMessage(err) ?? `Request failed (${err.status})`;
  }
  return "Backup server unreachable";
}

/** A configuration backup request, with the appliance's refusal as a value. */
async function configBackupOutcome<T>(send: () => Promise<T>): Promise<ConfigBackupOutcome<T>> {
  try {
    return { ok: true, value: await send() };
  } catch (err) {
    return { ok: false, message: apiFailureMessage(err), code: err instanceof api.ApiError ? api.apiErrorCode(err) : null };
  }
}

/** A rejected repository create/edit, with the probes the appliance blamed. */
function repositoryWriteFailure(err: unknown): RepositoryWriteResult {
  const code = err instanceof api.ApiError ? (api.apiErrorCode(err) ?? undefined) : undefined;
  return { ok: false, message: repositoryFailureMessage(err), checks: api.apiErrorChecks(err), code };
}

/** The appliance's refusal, with the repository it names in its details when
 *  its sentence does not: "overlaps with an existing repository's storage
 *  root" left the operator to guess which one (ABR-691). */
function repositoryFailureMessage(err: unknown): string {
  const message = apiFailureMessage(err);
  if (!(err instanceof api.ApiError) || api.apiErrorCode(err) !== "repository_path_overlaps") return message;
  const details = (err.body as { error?: { details?: { conflicting_repository?: unknown } } } | null)?.error?.details;
  const conflict = typeof details?.conflicting_repository === "string" ? details.conflicting_repository.trim() : "";
  return conflict && !message.includes(conflict) ? `${message}: ${conflict}` : message;
}

/** A validation request that never got an answer. Reported as a failed result
 *  rather than thrown: the panel has one place to render a verdict, and a
 *  request that didn't land IS a verdict the operator needs to see. */
function repositoryValidationFailure(err: unknown): RepositoryValidationResult {
  return { ok: false, message: apiFailureMessage(err), checks: api.apiErrorChecks(err) };
}

/* ------------------------------ log lines ------------------------------- */
/** Wire shape of a log line. */
interface RawLogLine {
  id: string;
  ts: string;
  level: string;
  message: string;
  vmName?: string;
}

const LOG_LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error", "success"]);

function toLogLine(raw: RawLogLine): LogLine {
  return {
    id: raw.id,
    ts: raw.ts,
    level: LOG_LEVELS.has(raw.level) ? (raw.level as LogLine["level"]) : "info",
    message: raw.message,
    vmName: raw.vmName,
  };
}

/**
 * Fallback naming for restore sessions the orchestrator couldn't name itself.
 *
 * A restore carries no job, so mapSession names it from the task's own
 * `vm_name`/`source_vm_name` (see _session_vm_names in abr_v41.py). Sessions
 * recorded before those fields existed have neither, and fall back to the
 * bare "Restore" label — for those, resolve the VM name from the hydrated
 * inventory here, where both the session and the vms list are in hand.
 *
 * Sessions the orchestrator DID name are left untouched: overwriting a real
 * target VM name ("testVM-restore") with the source VM's inventory name would
 * undo the correct naming mapSession already applied.
 */
function withRestoreVmName(session: Session, vms: VM[], jobs: BackupJob[]): Session {
  if (session.type !== "restore") return session;
  const result = session.vmResults[0];
  if (result?.vmName && result.vmName !== result.vmId) return session;
  const environmentId = jobs.find((j) => j.id === session.jobId)?.environmentId;
  const named = vms.filter((v) => result && isVm(v, result.vmId, environmentId));
  // Two environments can hold a VM of this ID: better the ID than a wrong name.
  const vmName = named.length === 1 ? named[0].name : undefined;
  if (!vmName) return session;
  return {
    ...session,
    jobName: restoreRunName(vmName),
    vmResults: session.vmResults.map((r) => (r === result ? { ...r, vmName } : r)),
  };
}

/**
 * A backup copy job's runs are backup sessions on the wire (`task_type`
 * "backup"); the job is what makes them copies. Typed here, where the jobs
 * are in hand, so every screen that names a run kind says "Backup copy".
 */
function withJobKind(session: Session, jobs: BackupJob[]): Session {
  if (session.type !== "backup") return session;
  return jobs.some((j) => j.id === session.jobId && j.type === "backup-copy")
    ? { ...session, type: "backup-copy" }
    : session;
}

/**
 * Hard ceiling on retained run history.
 *
 * The merge below keeps sessions the console has already loaded, which is what
 * makes "load older" survive the next poll. On an appliance that starts runs
 * continuously that set would otherwise grow for as long as the tab is open, so
 * it is trimmed to the newest `SESSION_RETAIN_MAX` — far more than any screen
 * renders, and bounded.
 */
const SESSION_RETAIN_MAX = 2000;

/** Adds sessions just read to those held, newest first. The one just read
 *  replaces the one held. */
function mergeSessions(held: Session[], incoming: Session[]): Session[] {
  const fresh = new Map(incoming.map((s) => [s.id, s]));
  const merged = [...incoming, ...held.filter((s) => !fresh.has(s.id))];
  merged.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  return merged.length > SESSION_RETAIN_MAX ? merged.slice(0, SESSION_RETAIN_MAX) : merged;
}

/** Only the CreateJobInput-shaped fields of a job patch go over the wire. */
function toJobPatchPayload(patch: JobPatch): Partial<api.CreateJobPayload> {
  const out: Partial<api.CreateJobPayload> = {};
  if (patch.name !== undefined) out.name = patch.name;
  if (patch.type !== undefined) out.type = patch.type;
  if (patch.description !== undefined) out.description = patch.description;
  if (patch.vmIds !== undefined) out.vmIds = patch.vmIds;
  if (patch.environmentId !== undefined) out.environmentId = patch.environmentId;
  if (patch.scopeSummary !== undefined) out.scopeSummary = patch.scopeSummary;
  if (patch.repositoryId !== undefined) out.repositoryId = patch.repositoryId;
  // `manual: true` takes the regular schedule away (schedule: null); a job
  // that stays manual sends neither.
  if (patch.manual === true) out.schedule = null;
  else if (patch.schedule !== undefined) out.schedule = patch.schedule;
  if (patch.activeFullSchedule !== undefined) out.activeFullSchedule = patch.activeFullSchedule;
  if (patch.syntheticFullSchedule !== undefined) out.syntheticFullSchedule = patch.syntheticFullSchedule;
  if (patch.retention !== undefined) out.retention = patch.retention;
  if (patch.options !== undefined) out.options = patch.options;
  if (patch.accent !== undefined) out.accent = patch.accent;
  if (patch.replication !== undefined) out.replication = patch.replication;
  if (patch.copy !== undefined) out.copy = patch.copy;
  return out;
}

/* -------------------------------- reading ------------------------------- */
/** Nobody asked for the poll's reads (see `ReadOptions`). */
const BACKGROUND: api.ReadOptions = { background: true };

/** One read of a list. Without a `value` it failed: `message` is the server's
 *  reason, or null when it gave no answer at all. */
interface ListRead<T> {
  list: WorldList;
  value?: T;
  message: string | null;
  answered: boolean;
}

/** Reads a list when the role allows `functionId`; otherwise it is `empty` and
 *  not asked for, as every refusal goes into the audit log. Never rejects. */
async function readList<T>(list: WorldList, functionId: string, read: () => Promise<T>, empty: T): Promise<ListRead<T>> {
  try {
    return { list, value: can(functionId) ? await read() : empty, message: null, answered: true };
  } catch (err) {
    const answered = err instanceof api.ApiError;
    return { list, message: answered ? apiFailureMessage(err) : null, answered };
  }
}

interface Reader {
  /** Reads the lists, or joins the read in progress. */
  run(opts?: api.ReadOptions): Promise<void>;
  /** After a change on the server: a read in progress may hold what was there
   *  before it, so that one is dropped and the lists are read anew. */
  again(opts?: api.ReadOptions): Promise<void>;
}

/** Lists that are read together, one read at a time. `read` never rejects and
 *  answers how to show what it got. */
function reader(read: (opts: api.ReadOptions) => Promise<() => void>, stopped: () => boolean): Reader {
  let changes = 0;
  let running: Promise<void> | null = null;
  const untilCurrent = async (opts: api.ReadOptions): Promise<void> => {
    try {
      for (;;) {
        const begunAt = changes;
        const show = await read(opts);
        if (stopped()) return;
        if (begunAt === changes) return show();
      }
    } finally {
      running = null;
    }
  };
  const run = (opts: api.ReadOptions = BACKGROUND): Promise<void> => (running ??= untilCurrent(opts));
  return {
    run,
    again: (opts) => {
      changes += 1;
      return run(opts);
    },
  };
}

const LISTS = [
  "environments",
  "hosts",
  "vms",
  "jobs",
  "sessions",
  "restorePoints",
  "repositories",
  "alerts",
] as const satisfies readonly (keyof WorldState)[];

/** What a poll read of the sessions. */
interface SessionsRead {
  /** The newest ones, without a gap. */
  page: api.SessionPage;
  /** Those of the runs still going that are older than the page. */
  older: Session[];
  /** Sessions the console showed as still going, that the server has no more. */
  gone: ReadonlySet<string>;
}
const NO_SESSIONS: SessionsRead = { page: { items: [], total: 0 }, older: [], gone: new Set() };
/** With more runs than this to be read one by one, a longer page is read. */
const RUN_READS_MAX = 5;

/* -------------------------------- driver -------------------------------- */
export function createLiveDriver(handle: WorldHandle): WorldDriver {
  let stopped = false;

  /** Puts lists into the store. What did not change stays the same object (see
   *  `keepSame`), and `revision` goes up only when something did. */
  const show = (change: (s: WorldState) => Partial<WorldState>): void =>
    handle.set((s) => {
      const next = { ...change(s) };
      for (const list of LISTS) {
        if (!next[list]) continue;
        const kept = keepSame<ListEntry>(s[list], next[list]);
        if (kept !== s[list]) next.revision = s.revision + 1;
        Object.assign(next, { [list]: kept });
      }
      return next;
    });

  /**
   * The appliance only ever reports cumulative bytes transferred (see
   * mapSession's processed_bytes/transferred_bytes comment) — never a rate —
   * so live MB/s is derived here from consecutive samples as each session is
   * read again. First sample for a session has no prior point to diff
   * against and stays at mapSession's 0, matching the "no rate yet" state
   * ActiveRunPanel already renders as "preparing". Once a session finishes,
   * the instantaneous rate is replaced by the whole run's average — the same
   * transferredGB/durationSec math world.sim.ts uses at completion — so
   * LastRunSummary's "avg" figure and CreateJobPage's ETA estimate (both read
   * throughputMBps off finished sessions) get a real number instead of 0.
   *
   * The appliance updates `transferred_bytes` in bursts, not continuously —
   * `vcenter_backup.py` only recomputes it once a whole disk finishes writing,
   * which for a single large disk can be the entire run. Diffing consecutive
   * polls naively would show 0 MB/s for every poll in between and only a
   * single spike at the instant a disk completes, which reads as "stuck at
   * 0". Instead the sample anchor only advances when a real delta is seen, so
   * the eventual jump is averaged over the full time since the last one
   * (still an honest rate), and the computed rate is *held* — not reset to
   * mapSession's 0 — on ticks where no new bytes have landed yet.
   */
  interface RateSample {
    gb: number;
    at: number;
    mbps: number;
  }

  /**
   * One counter's running rate. The anchor in `samples` only advances when the
   * counter actually moves, so a jump is averaged over the whole time since it
   * last did (still an honest rate) and the previous rate is HELD on ticks
   * where nothing new landed. A first sample has nothing to diff and reads 0.
   */
  const advanceRate = (samples: Map<string, RateSample>, key: string, gb: number, now: number): number => {
    const prev = samples.get(key);
    if (!prev) {
      samples.set(key, { gb, at: now, mbps: 0 });
      return 0;
    }
    const deltaGB = gb - prev.gb;
    if (deltaGB <= 0) return prev.mbps;
    const dtSec = (now - prev.at) / 1000;
    const mbps = dtSec > 0 ? Math.round((deltaGB * 1024) / dtSec) : prev.mbps;
    samples.set(key, { gb, at: now, mbps });
    return mbps;
  };

  // Two independent counters, two independent rates — they measure different
  // stages and are NOT interchangeable: processedGB is guest bytes READ off the
  // source, transferredGB is what actually landed in the repository (smaller,
  // after compression + dedup). Labelling one with the other's number is how
  // "Guest read rate" ended up reporting the repo write rate.
  const throughputSamples = new Map<string, RateSample>();
  const guestReadSamples = new Map<string, RateSample>();
  const withThroughput = (session: Session): Session => {
    if (session.status !== "running") {
      throughputSamples.delete(session.id);
      guestReadSamples.delete(session.id);
      const finished: Session = { ...session };
      if (session.durationSec > 0) {
        if (session.transferredGB > 0) {
          finished.throughputMBps = Math.round((session.transferredGB * 1024) / session.durationSec);
        }
        if (session.processedGB > 0) {
          finished.guestReadMBps = Math.round((session.processedGB * 1024) / session.durationSec);
        }
      }
      return finished;
    }
    const now = Date.now();
    return {
      ...session,
      throughputMBps: advanceRate(throughputSamples, session.id, session.transferredGB, now),
      guestReadMBps: advanceRate(guestReadSamples, session.id, session.processedGB, now),
    };
  };

  /* ------------------------- what could be read ------------------------- */
  const failed = new Map<WorldList, string | null>();
  const everRead = new Set<WorldList>();

  /** Keeps account of what could not be read, for the pages to say so. What was
   *  read before stays on the screen. */
  const note = (...reads: ListRead<unknown>[]): void => {
    for (const { list, value, message } of reads) {
      if (value === undefined) failed.set(list, message);
      else {
        failed.delete(list);
        everRead.add(list);
      }
    }
    showFailed();
  };
  const showFailed = (): void => {
    const failedReads = [...failed].map(([list, message]) => ({ list, message, neverRead: !everRead.has(list) }));
    if (JSON.stringify(failedReads) !== JSON.stringify(handle.get().failedReads)) handle.set({ failedReads });
  };

  /** The server answers, or it does not. Only that is a lost connection: an
   *  error of one list is `note`d. */
  const setAnswering = (answering: boolean): void => {
    const { connected, unanswered } = handle.get();
    if (connected === answering && unanswered === !answering) return;
    handle.set({ connected: answering, unanswered: !answering });
    if (!answering) return;
    // What got no answer during the outage is asked for again right away.
    for (const [list, message] of failed) if (message === null && everRead.has(list)) failed.delete(list);
    showFailed();
    catalogWanted = true;
  };

  /* -------------------- jobs, runs, environments, alerts ------------------ */
  const nameSession = (session: Session, vms: VM[], jobs: BackupJob[]): Session =>
    withThroughput(withJobKind(withRestoreVmName(session, vms, jobs), jobs));

  /** The runs still going whose sessions are not all in `page`, and the single
   *  sessions without a run. The server makes a session for each VM of a run,
   *  so a page can end in the middle of one. */
  const notIn = (page: Session[], jobs: BackupJob[]): { runs: Set<string>; single: Session[]; open: Session[] } => {
    const read = new Set(page.map((session) => session.id));
    const held = new Map(handle.get().sessions.map((session) => [session.id, session]));
    const open = [...held.values()].filter((session) => isOpen(session) && !read.has(session.id));
    const runs = new Set(open.flatMap((session) => session.runId ?? []));
    for (const { lastRun } of jobs) {
      if (lastRun?.result !== "running") continue;
      const missing = lastRun.vms
        .flatMap((vm) => vm.sessionIds)
        .some((id) => !read.has(id) && (!held.has(id) || isOpen(held.get(id)!)));
      if (missing) runs.add(lastRun.id);
    }
    return { runs, single: open.filter((session) => !session.runId), open };
  };

  const readSessions = async (jobs: Promise<ListRead<BackupJob[]>>, opts: api.ReadOptions): Promise<SessionsRead> => {
    let page = await api.listSessionsPage(opts);
    const allJobs = (await jobs).value ?? handle.get().jobs;
    let rest = notIn(page.items, allJobs);
    if (page.items.length < page.total && (!reachesHeld(page.items) || rest.runs.size + rest.single.length > RUN_READS_MAX)) {
      page = await api.listSessionsPage({ ...opts, limit: api.SESSION_PAGE_MAX });
      rest = notIn(page.items, allJobs);
    }
    const older = (
      await Promise.all([
        ...[...rest.runs].map((id) => api.listRunSessions(id, opts)),
        ...rest.single.map(({ id }) =>
          api.getSession(id, opts).then(
            (session) => [session],
            (err) => {
              if (err instanceof api.ApiError && err.status === 404) return [];
              throw err;
            },
          ),
        ),
      ])
    ).flat();
    const found = new Set(older.map((session) => session.id));
    return { page, older, gone: new Set(rest.open.map(({ id }) => id).filter((id) => !found.has(id))) };
  };

  /** Whether the sessions go back to one the console has. If not, some between
   *  them were never read. */
  const reachesHeld = (sessions: Session[]): boolean => {
    const held = new Set(handle.get().sessions.map((session) => session.id));
    return held.size === 0 || sessions.some((session) => held.has(session.id));
  };

  /** The console has every session from this time on. Of the older ones only
   *  some: those of runs still going. */
  let readBackTo = Infinity;
  const noteReadBackTo = (page: Session[]): void => {
    for (const session of page) readBackTo = Math.min(readBackTo, Date.parse(session.startedAt));
  };
  const readWithoutGap = (sessions: Session[]): number =>
    sessions.filter((session) => Date.parse(session.startedAt) >= readBackTo).length;

  const lists = reader(async (opts) => {
    const jobsRead = readList("jobs", "job.view", () => api.listJobs(opts), []);
    const [environments, jobs, sessions, alerts] = await Promise.all([
      readList("environments", "inventory.view", () => api.listEnvironments(opts), []),
      jobsRead,
      readList("sessions", "session.view", () => readSessions(jobsRead, opts), NO_SESSIONS),
      readList("alerts", "dashboard.view", () => api.listAlerts(opts), []),
    ]);
    return () => {
      const reads = [environments, jobs, sessions, alerts];
      if (!reads.some((read) => read.answered)) return setAnswering(false);
      setAnswering(true);
      note(...reads);
      const before = handle.get();
      show((s) => {
        const allJobs = jobs.value ?? s.jobs;
        let merged = s.sessions;
        if (sessions.value) {
          const { page, older, gone } = sessions.value;
          // What a screen has loaded of older runs stays, unless there is a gap
          // now between it and the page: "Load older" goes on from the page.
          const reaches = reachesHeld(page.items);
          if (!reaches) readBackTo = Infinity;
          noteReadBackTo(page.items);
          const held = reaches ? s.sessions.filter((x) => !gone.has(x.id)) : [];
          const read = new Map([...page.items, ...older].map((x) => [x.id, x]));
          merged = mergeSessions(held, [...read.values()].map((x) => nameSession(x, s.vms, allJobs)));
        }
        const total = sessions.value?.page.total ?? s.sessionsTotal;
        const alertedAt = new Map(s.alerts.map((alert) => [alert.id, alert.createdAt]));
        return {
          environments: environments.value ?? s.environments,
          jobs: api.withLastStatus(allJobs, merged),
          sessions: merged,
          sessionsTotal: total,
          sessionsHasMore: readWithoutGap(merged) < total,
          // The server keeps no time for them: they are as old as when the
          // console first saw them.
          alerts: alerts.value
            ? applyReadState(alerts.value.map((alert) => ({ ...alert, createdAt: alertedAt.get(alert.id) ?? alert.createdAt })))
            : s.alerts,
        };
      });
      if (changesCatalog(before, handle.get())) catalogWanted = true;
    };
  }, () => stopped);

  /** Whether a run ended or an environment changed since the lists before. */
  const changesCatalog = (before: WorldState, now: WorldState): boolean => {
    const wasOpen = new Map(before.sessions.map((session) => [session.id, isOpen(session)]));
    return (
      now.sessions.some((session) => !isOpen(session) && wasOpen.get(session.id) !== false) ||
      now.environments !== before.environments
    );
  };

  /* -------------- hosts, VMs, their backups and their protection ---------- */
  let catalogWanted = true;
  let catalogReadAt = 0;
  /** The VMs as the inventory lists them, without their protection. */
  let inventoryVms: VM[] = [];

  const catalog = reader(async (opts) => {
    catalogWanted = false;
    catalogReadAt = Date.now();
    const [inventory, backups] = await Promise.all([
      readList("inventory", "inventory.view", () => api.readInventory(opts), { hosts: [], vms: [] }),
      readList("backups", "backup.view", () => api.listRestorePoints(opts), []),
    ]);
    return () => {
      note(inventory, backups);
      if (inventory.value) inventoryVms = inventory.value.vms;
      const known = can("backup.view") && everRead.has("backups");
      show((s) => {
        const restorePoints = backups.value ?? s.restorePoints;
        return {
          hosts: inventory.value?.hosts ?? s.hosts,
          vms: api.applyProtection(inventoryVms, known ? restorePoints : null),
          restorePoints,
        };
      });
    };
  }, () => stopped);

  const catalogDue = (): boolean => {
    const age = Date.now() - catalogReadAt;
    if (failed.has("inventory") || failed.has("backups")) return true;
    if (!catalogWanted) return age >= CATALOG_IDLE_MS;
    return age >= CATALOG_BUSY_MS || !handle.get().sessions.some(isOpen);
  };

  /* ----------------------------- repositories ----------------------------- */
  /** Read on their own: the server looks at the storage of each one before it
   *  answers, so a share that does not respond would hold up everything else. */
  const repositories = reader(async (opts) => {
    const read = await readList("repositories", "repository.view", () => api.listRepositories(opts), []);
    return () => {
      note(read);
      if (read.value) show(() => ({ repositories: read.value, repositoriesReady: true }));
    };
  }, () => stopped);

  /* ----------------------------- the log shown ---------------------------- */
  /** The runs whose log is on the screen. Only the last one opened is read. */
  const logsShown: string[] = [];
  /** Those read since they ended: nothing more comes. */
  const logsComplete = new Set<string>();

  const log = reader(async (opts) => {
    const id = logsShown.at(-1);
    if (!id || !can("session.view")) return () => undefined;
    // One the lists do not hold is an older run, and over.
    const over = !handle.get().sessions.some((x) => x.id === id && isOpen(x));
    if (over && logsComplete.has(id)) return () => undefined;
    const lines = await api.getSessionLog(id, opts).then(
      (answer) => answer.lines.map(toLogLine),
      () => null, // the next poll asks again
    );
    return () => {
      if (!lines || !logsShown.includes(id)) return;
      // The server ends a run together with its last lines, so a log read
      // after the end is whole, and is shown from its first line.
      if (over) logsComplete.add(id);
      else logsComplete.delete(id);
      const shown = over ? lines : lines.slice(-LOG_CAP);
      handle.set((s) => ({ liveLogs: { ...s.liveLogs, [id]: keepSame(s.liveLogs[id] ?? [], shown) } }));
    };
  }, () => stopped);

  const watchLog = (sessionId: string): (() => void) => {
    logsShown.push(sessionId);
    void log.again({});
    return () => {
      const at = logsShown.lastIndexOf(sessionId);
      if (at !== -1) logsShown.splice(at, 1);
      if (stopped || logsShown.includes(sessionId)) return;
      logsComplete.delete(sessionId);
      handle.set((s) => {
        const { [sessionId]: _closed, ...liveLogs } = s.liveLogs;
        return { liveLogs };
      });
    };
  };

  /* -------------------------------- the poll ------------------------------ */
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling: Promise<void> | null = null;

  /** Asks who is signed in and what the role allows now: an Administrator may
   *  have changed it. False when there is nothing more to ask for. */
  const askWho = async (opts: api.ReadOptions): Promise<boolean> => {
    try {
      if (!api.hasAuthSession()) {
        // Every endpoint but /auth/* wants a session. Until the server has been
        // there once, only that is asked; signing in starts the driver anew.
        if (!handle.get().ready) await api.probeAppliance();
        if (!stopped) handle.set({ ready: true, connected: true, unanswered: false });
        return false;
      }
      const me = await api.whoami(opts);
      if (stopped) return false;
      usePermissionsStore.getState().setGrants(me ? me.permissions : null, me ? (me.role ?? null) : null);
      setAnswering(true);
      return true;
    } catch (err) {
      if (stopped) return false;
      if (api.isVersionMismatchError(err)) {
        // Nothing can be read until one side is updated: a standing condition,
        // shown by the banner in providers.tsx.
        stop();
        handle.set({
          apiVersionError: api.apiErrorMessage(err) ?? "The console and server API versions are incompatible.",
        });
        return false;
      }
      if (!(err instanceof api.ApiError)) {
        setAnswering(false);
        return false;
      }
      if (err.status === 401) {
        // The session is over; AppShell leads to /login.
        handle.set({ ready: true, connected: true, unanswered: false });
        return false;
      }
      return true; // with what the role allowed last time
    }
  };

  const readAll = async (opts: api.ReadOptions): Promise<void> => {
    if (!(await askWho(opts))) return;
    void repositories.run(opts);
    await lists.run(opts);
    if (stopped || !handle.get().connected) return;
    void log.run(opts);
    if (!catalogDue()) return;
    const read = catalog.run(opts);
    if (handle.get().ready) return;
    await read;
    if (!stopped) handle.set({ ready: true });
  };

  /** One turn of the poll; the next one follows when it is over. */
  const poll = (opts = BACKGROUND): Promise<void> => {
    clearTimeout(timer);
    polling ??= readAll(opts).finally(() => {
      polling = null;
      // Nobody looks at a hidden tab: `onVisibility` polls when it is shown.
      if (stopped || document.hidden) return;
      const { sessions, unanswered } = handle.get();
      timer = setTimeout(() => void poll(), unanswered || sessions.some(isOpen) ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    });
    return polling;
  };

  const onVisibility = (): void => {
    if (document.hidden) clearTimeout(timer);
    else void poll();
  };

  /* What an action changed shows at once, and is read back from the server. A
   * read in progress began before the change, and would undo it on the screen. */
  const showJobs = (change: (jobs: BackupJob[]) => BackupJob[]): void => {
    if (stopped) return;
    show((s) => ({ jobs: change(s.jobs) }));
    void lists.again();
  };
  const addJob = (job: BackupJob): void => showJobs((jobs) => [job, ...jobs.filter((j) => j.id !== job.id)]);
  const replaceJob = (job: BackupJob): void => showJobs((jobs) => jobs.map((j) => (j.id === job.id ? job : j)));
  const markJobRunning = (jobId: string): void =>
    showJobs((jobs) => jobs.map((j) => (j.id === jobId ? { ...j, state: "running", lastStatus: "running" } : j)));
  const showRepositories = (change: (repositories: Repository[]) => Repository[]): void => {
    if (stopped) return;
    show((s) => ({ repositories: change(s.repositories) }));
    void repositories.again();
  };
  const replaceRepository = (repository: Repository): void =>
    showRepositories((all) => all.map((r) => (r.id === repository.id ? repository : r)));
  const showEnvironments = (change: (environments: Environment[]) => Environment[]): void => {
    if (stopped) return;
    show((s) => ({ environments: change(s.environments) }));
    void lists.again();
  };

  /** How a rebuild on the server ended. It is answered at once, and what it
   *  brought back, jobs, inventories and restore points, is read after that. */
  const rebuildOutcome = async (sessionId: string): Promise<RebuildResult> => {
    try {
      return { ok: true, report: await api.followRebuild(sessionId) };
    } catch (err) {
      const lost = err instanceof api.ConnectionLostError;
      return { ok: false, message: apiFailureMessage(err), sessionId, ...(lost ? { lostSessionId: sessionId } : {}) };
    } finally {
      if (!stopped) void readAllAgain();
    }
  };

  /** After an action that may have changed anything. */
  const readAllAgain = async (): Promise<void> => {
    await Promise.all([lists.again({}), catalog.again({}), repositories.again({})]);
  };

  const stop = (): void => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };

  /** Resolves when the first data is there, or could not be read. */
  const start = (): Promise<void> => {
    document.addEventListener("visibilitychange", onVisibility);
    return poll({});
  };

  /* ------------------------------- actions ------------------------------ */
  const actions: Omit<WorldActions, "watchLog"> = {
    runJob: async (jobId, _triggeredBy, forceFull) => {
      try {
        const { sessionId } = await api.runJob(jobId, { forceFull });
        // A start that created no session (a copy job with nothing to copy yet)
        // ran nothing.
        if (!sessionId) return { sessionId: null, message: null };
        markJobRunning(jobId);
        return { sessionId, message: null };
      } catch (err) {
        console.warn("[world.live] runJob failed:", err);
        return { sessionId: null, message: api.apiErrorMessage(err) };
      }
    },

    stopSession: async (sessionId) => {
      try {
        await api.stopSession(sessionId);
        if (stopped) return true;
        // The appliance only *flags* the run; the engine unwinds at its next
        // checkpoint and a poll brings the real state along a beat later.
        // Marking it here is what keeps the button from springing back to
        // "Cancel run" for the second in between.
        show((s) => ({
          sessions: s.sessions.map((x) =>
            x.id === sessionId && x.status === "running" ? { ...x, stopping: true } : x,
          ),
        }));
        void lists.again();
        return true;
      } catch (err) {
        // A 404 (session aged out) or a dead network both mean the same thing
        // to the caller: the run was NOT asked to stop.
        console.warn("[world.live] stopSession failed:", err);
        return false;
      }
    },

    createJob: async (input) => {
      // A manual job sends no schedule.
      const job = await api.createJob(input.manual ? { ...input, schedule: undefined } : input);
      addJob(job);
      return job;
    },

    updateJob: async (jobId, patch, opened) => {
      replaceJob(await api.updateJob(jobId, toJobPatchPayload(patch), opened));
    },

    createConfigBackupJob: async (input) => {
      const job = await api.createConfigBackupJob(input);
      addJob(job);
      return job;
    },

    updateConfigBackupJob: async (jobId, patch) => {
      replaceJob(await api.updateConfigBackupJob(jobId, patch));
    },

    createInventoryBackupJob: async (input) => {
      const saved = await api.createInventoryBackupJob(input);
      addJob(saved.job);
      return saved;
    },

    updateInventoryBackupJob: async (jobId, patch) => {
      const saved = await api.updateInventoryBackupJob(jobId, patch);
      replaceJob(saved.job);
      return saved;
    },

    setJobEnabled: async (jobId, enabled) => {
      replaceJob(await api.setJobEnabled(jobId, enabled));
    },

    deleteJob: async (jobId, opts) => {
      const outcome = await api.deleteJob(jobId, opts);
      // Job only — sessions and restore points stay (console promise).
      showJobs((jobs) => jobs.filter((j) => j.id !== jobId));
      return outcome;
    },

    // The server keeps no read marks: they are this browser's.
    markAllAlertsRead: async () => {
      persistAllAlertsRead(handle.get().alerts);
      handle.set((s) => ({ alerts: s.alerts.map((a) => ({ ...a, read: true })) }));
    },

    markAlertRead: async (id) => {
      persistAlertRead(id);
      handle.set((s) => ({ alerts: s.alerts.map((a) => (a.id === id ? { ...a, read: true } : a)) }));
    },

    // The server reports no threats.
    dismissThreat: async () => undefined,

    /* --------------- hypervisor environment lifecycle --------------- */
    createEnvironment: async (input) => {
      // Resolves as soon as POST /inventories returns — the environment record
      // exists at that point per the REST contract, and the discovery scan that
      // follows is a SEPARATE call (`rescanEnvironment`) the caller runs next.
      //
      // It used to await that scan too, which meant an unresponsive vCenter
      // held this promise open for as long as the appliance's own timeout, with
      // the caller's dialog wedged shut on a record that had already been
      // created. Discovery failing is not registration failing: the appliance
      // persists the reason on the record (rescan_inventory's last_scan_error →
      // `statusError`), so it stays visible on the environment afterwards.
      const env = await api.createEnvironment(input);
      showEnvironments((all) => [...all.filter((e) => e.id !== env.id), env]);
      return env;
    },

    reloadEnvironments: () => lists.again(),

    editEnvironment: async (id, patch) => {
      try {
        const env = await api.patchEnvironment(id, patch);
        showEnvironments((all) => all.map((e) => (e.id === id ? env : e)));
      } catch (err) {
        if (!stopped) await lists.again(); // it may have been saved in part
        throw err;
      }
    },

    deleteEnvironment: async (id) => {
      try {
        const warnings = await api.deleteEnvironment(id);
        if (!stopped) {
          showEnvironments((all) => all.filter((e) => e.id !== id));
          show((s) => ({
            hosts: s.hosts.filter((h) => h.environmentId !== id),
            vms: s.vms.filter((v) => v.environmentId !== id),
          }));
          void catalog.again();
        }
        return { ok: true, warnings } as EnvDeleteResult;
      } catch (err) {
        if (err instanceof api.ApiError) {
          if (err.status === 409) {
            const sessions = (err.body as { error?: { details?: { sessions?: unknown } } } | null)?.error?.details
              ?.sessions;
            return {
              ok: false,
              reason: "jobs",
              jobs: blockingJobsFromApiError(err.body),
              sessions: Array.isArray(sessions) ? sessions.length : 0,
            };
          }
          return { ok: false, reason: "error", message: api.apiErrorMessage(err) ?? `Request failed (${err.status})` };
        }
        return { ok: false, reason: "error", message: "Backup server unreachable" };
      }
    },

    rescanEnvironment: async (id) => {
      try {
        const res = await api.refreshEnvironment(id);
        if (!stopped) await Promise.all([lists.again(), catalog.again()]);
        return { ok: true, vmCount: res.total };
      } catch (err) {
        if (!stopped) await Promise.all([lists.again(), catalog.again()]);
        console.warn("[world.live] rescanEnvironment failed:", err);
        return { ok: false, reason: api.rescanFailureReason(err) };
      }
    },

    getRecycleBinDays: () => api.getRecycleBinDays(),

    /* Older history, on request. The poll deliberately fetches only the newest
     * page, so this is how a screen reaches past it: one page further back,
     * merged in and then kept there by every later poll. Offsets shift when
     * a run starts mid-walk, which the id-keyed merge absorbs. */
    getHistorySettings: () => api.getHistorySettings(),
    updateHistorySettings: (patch, opts) => api.updateHistorySettings(patch, opts?.dryRun ?? false),

    loadOlderSessions: async () => {
      const { sessions, sessionsHasMore, sessionsLoadingMore } = handle.get();
      if (!sessionsHasMore || sessionsLoadingMore) return;
      handle.set(() => ({ sessionsLoadingMore: true }));
      try {
        const page = await api.listSessionsPage({ offset: readWithoutGap(sessions) });
        if (stopped) return;
        const before = readWithoutGap(sessions);
        noteReadBackTo(page.items);
        show((s) => {
          const merged = mergeSessions(s.sessions, page.items.map((x) => nameSession(x, s.vms, s.jobs)));
          return {
            sessions: merged,
            sessionsTotal: page.total,
            // A page that added nothing new (every row already held, or the
            // appliance ignoring `offset`) ends the walk rather than looping.
            sessionsHasMore: readWithoutGap(merged) > before && readWithoutGap(merged) < page.total,
          };
        });
      } catch (err) {
        console.warn("[world.live] loadOlderSessions failed:", err);
      } finally {
        if (!stopped) handle.set(() => ({ sessionsLoadingMore: false }));
      }
    },

    readJobHistory: async (jobId) => {
      const job = handle.get().jobs.find((j) => j.id === jobId);
      if (!job) return { sessions: [], complete: true };
      const page = await api.listSessionsPage({ job: job.name, limit: api.SESSION_PAGE_MAX });
      const complete = page.items.length >= page.total;
      let items = page.items.filter((session) => session.jobId === jobId);
      const oldest = items.at(-1)?.runId;
      if (!complete && oldest) {
        // The page can end in the middle of a run. That one is left out, or
        // read whole when the job has no other.
        const whole = items.filter((session) => session.runId !== oldest);
        items = whole.length > 0 ? whole : await api.listRunSessions(oldest);
      }
      const { vms, jobs } = handle.get();
      const sessions = items.map((session) => nameSession(session, vms, jobs));
      // The poll follows the ones still going from now on.
      const open = sessions.filter(isOpen);
      if (!stopped && open.length > 0) show((s) => ({ sessions: mergeSessions(s.sessions, open) }));
      return { sessions, complete };
    },

    startRestore: async (input) => {
      // ApiErrors (400/404/409 target_vm_exists/etc.) are left to propagate
      // with their body intact — RestorePage reads apiErrorMessage/apiErrorCode
      // off them to show the appliance's actual reason instead of a canned toast.
      const { sessionId } = await api.startRestore({
        vmId: input.vmId,
        restorePointId: input.restorePointId,
        target: {
          mode: input.destination === "original" ? "original" : "new",
          newName: input.newName?.trim() || undefined,
        },
        targetEnvironmentId:
          input.destination === "new-location" ? input.targetEnvId : undefined,
        targetHostId: input.destination === "new-location" ? input.targetHostId : undefined,
        datastore: input.destination === "new-location" ? input.datastore : undefined,
        networkMappings: input.destination === "new-location" ? input.networkMappings : undefined,
        datastoreMappings:
          input.destination === "new-location" ? input.datastoreMappings : undefined,
        powerOn: input.destination === "new-location" ? input.powerOn : undefined,
        preserveMacAddresses: input.destination === "new-location" ? input.preserveMacAddresses : undefined,
        connectNics: input.destination === "new-location" ? input.connectNics : undefined,
        force: input.destination === "original" ? input.force : undefined,
        encryptionKey: input.encryptionKey,
      });
      // Read the run right away, so that Activity has it.
      try {
        const session = await api.getSession(sessionId);
        if (!stopped) {
          show((s) => {
            // The request knows the VM's name, also where the session does not.
            const named: Session =
              session.type === "restore" && !session.vmResults.some((r) => r.vmName)
                ? {
                    ...session,
                    jobName: restoreRunName(input.vmName),
                    vmResults: session.vmResults.map((r) => ({ ...r, vmName: input.vmName })),
                  }
                : session;
            return {
              sessions: [named, ...s.sessions.filter((x) => x.id !== sessionId)],
            };
          });
        }
      } catch {
        /* the poll brings it */
      }
      void lists.again();
      return sessionId;
    },

    getRestorePlacementOptions: (restorePointId) => api.getRestorePlacementOptions(restorePointId),

    /* --------------------- repository lifecycle --------------------- */
    editRepository: async (id, patch) => {
      try {
        const { repository, immutabilityEffect } = await api.patchRepository(id, patch);
        replaceRepository(repository);
        return { ok: true, repository, immutabilityEffect };
      } catch (err) {
        if (!stopped) await repositories.again(); // it may have been saved in part
        return repositoryWriteFailure(err);
      }
    },

    deleteRestorePoint: async (chainId, segmentId, force) => {
      try {
        const report = await api.deleteRestorePoint(chainId, segmentId, force);
        // Points the storage kept under Object Lock are still there: only the
        // rest leave the lists.
        const held = new Set(report.heldPointIds);
        const vmId = handle.get().restorePoints.find((p) => p.chainId === chainId)?.vmId;
        if (report.recycleBin && vmId) {
          // Not gone either: the appliance lists them on, as deleted.
          await catalog.again();
        } else if (!stopped) {
          show((s) => {
            if (segmentId === undefined) {
              return {
                restorePoints: s.restorePoints.filter((p) => p.chainId !== chainId || held.has(p.id)),
              };
            }
            const chainPoints = s.restorePoints.filter((p) => p.chainId === chainId);
            const segment = segmentChainPoints(chainPoints).find((seg) => seg.id === segmentId);
            const removeIds = new Set((segment?.points ?? []).map((p) => p.id).filter((id) => !held.has(id)));
            return {
              restorePoints: s.restorePoints.filter((p) => !removeIds.has(p.id)),
            };
          });
          void catalog.again();
        }
        if (!report.deleted && held.size > 0) {
          return { ok: true, held: { pointIds: report.heldPointIds, until: report.heldUntil } };
        }
        // "Deleted" is only the catalog's word here: the data is still there (ABR-988).
        if (report.dataKept && report.message) {
          return { ok: true, kept: { message: report.message, recycleBin: report.recycleBin } };
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof api.ApiError) {
          if (err.status === 404) return { ok: false, reason: "not-found" };
          if (api.apiErrorCode(err) === "gfs_protected_backup") return { ok: false, reason: "gfs-protected" };
          const message = api.apiErrorMessage(err) ?? `Request failed (${err.status})`;
          // The same code refuses a folder that is there but cannot be read;
          // its data can be reached again, so the appliance does not point to
          // --force then, and the console does not offer it either.
          if (api.apiErrorCode(err) === "repository_disk_not_mounted" && message.includes("--force")) {
            return { ok: false, reason: "disk-away", message };
          }
          return { ok: false, reason: "error", message };
        }
        return { ok: false, reason: "error", message: "Backup server unreachable" };
      }
    },

    verifyBackups: async (chainIds, opts) => {
      try {
        // One request per chain — the endpoint verifies a single chain, and a
        // VM's points under one job span two only when the job's repository
        // changed mid-history. Sequential rather than parallel: each one starts
        // a real read of every artifact in the chain, and firing them all at
        // once would have the appliance thrash the same storage.
        const sessionIds: string[] = [];
        for (const chainId of chainIds) {
          const { sessionId } = await api.verifyBackupChain(chainId, opts?.quick);
          if (sessionId) sessionIds.push(sessionId);
        }
        // The runs are already in flight; the row that started them follows them.
        if (!stopped) await lists.again();
        return { ok: true, sessionIds };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    runRetention: async (jobId, dryRun) => {
      try {
        const result = await api.runJobRetention(jobId, dryRun);
        // A real pass removes restore points, which the session feed never
        // carries: read them again so the Backups views stop
        // offering what is gone.
        if (!dryRun && !stopped && result.summary.removed > 0) {
          await catalog.again();
        }
        return result;
      } catch (err) {
        return retentionRefused(jobId, dryRun, apiFailureMessage(err));
      }
    },

    runSyntheticFull: async ({ jobId, vmId, targetRepositoryId }) => {
      try {
        // The appliance has no per-VM start: `force_synthetic` on the JOB
        // resolves every VM the job covers to a SyntheticFull execution and
        // creates a session for each (start_job_record in abr_v41.py). The
        // dialog says so; here we keep every id, and single out this VM's so
        // the caller can follow the run it actually opened.
        const { sessionIds } = await api.runJobSessions(jobId, {
          forceSynthetic: true,
          targetRepositoryId,
        });
        if (stopped) return { ok: true, sessionId: sessionIds[0] ?? null, sessionIds };
        // The dialog follows the run: the store has to have it by now. The new
        // restore point comes when it ends.
        markJobRunning(jobId);
        await lists.again();
        const sessionId =
          handle.get().sessions.find((x) => sessionIds.includes(x.id) && x.vmResults.some((r) => r.vmId === vmId))
            ?.id ??
          sessionIds[0] ??
          null;
        return { ok: true, sessionId, sessionIds };
      } catch (err) {
        // 422s carry the real reason ("Repository 'X' cannot merge a backup
        // chain", "a run is either an active full or a synthetic full") — the
        // dialog shows them verbatim rather than inventing its own.
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    createRepository: async (input) => {
      try {
        const { repository, immutabilityEffect, shareError, foundSessions, foundServer } = await api.createRepository(input);
        showRepositories((all) => [...all.filter((r) => r.id !== repository.id), repository]);
        return { ok: true, repository, immutabilityEffect, shareError, foundSessions, foundServer };
      } catch (err) {
        return repositoryWriteFailure(err);
      }
    },

    setDefaultRepository: async (id) => {
      try {
        await api.setDefaultRepository(id);
        // The appliance moved the mark off the previous default too.
        if (!stopped) await repositories.again();
        return { ok: true };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    takeRepositoryDisk: async (id) => {
      const taken = await configBackupOutcome(() => api.takeRepositoryDisk(id));
      if (!stopped) {
        await repositories.again();
        // The restore points that are not on the disk are marked missing now.
        if (taken.ok) void catalog.again();
      }
      return taken.ok ? { ok: true, warnings: taken.value } : { ok: false, message: taken.message };
    },

    setRepositoryShared: async (id, shared) => {
      try {
        const repository = await api.setRepositoryShared(id, shared);
        replaceRepository(repository);
        return { ok: true, repository, immutabilityEffect: null };
      } catch (err) {
        if (!stopped) await repositories.again();
        return repositoryWriteFailure(err);
      }
    },

    setRepositoryShareProtected: async (id, protectedShare) => {
      try {
        const { repository, message, warnings } = await api.setRepositoryShareProtected(id, protectedShare);
        replaceRepository(repository);
        return { ok: true, repository, message, warnings };
      } catch (err) {
        // A failed protect puts the share back as it was; read that back.
        if (!stopped) await repositories.again();
        return { ok: false, message: apiFailureMessage(err), checks: api.apiErrorChecks(err) };
      }
    },

    deleteRepository: async (id) => {
      try {
        await api.deleteRepository(id);
        showRepositories((all) => all.filter((r) => r.id !== id));
        return { ok: true } as RepoDeleteResult;
      } catch (err) {
        if (err instanceof api.ApiError) {
          if (err.status === 409 && api.apiErrorCode(err) === "repository_has_backups") {
            const details = (err.body as { error?: { details?: { restore_point_count?: unknown } } } | null)?.error
              ?.details;
            return { ok: false, reason: "backups", restorePointCount: Number(details?.restore_point_count) || 0 };
          }
          if (err.status === 409) {
            return { ok: false, reason: "jobs", jobs: blockingJobsFromApiError(err.body) };
          }
          return { ok: false, reason: "error", message: apiFailureMessage(err) };
        }
        return { ok: false, reason: "error", message: "Backup server unreachable" };
      }
    },

    rescanRepository: async (id) => {
      // The answer comes when the scan is over, with what it found; the scan
      // also updates the repository's record and, where it stored manifests,
      // its restore points'.
      const scan = await configBackupOutcome(() => api.rescanRepository(id));
      if (!stopped) {
        await repositories.again();
        if (scan.ok && scan.value.manifests?.saved) void catalog.again();
      }
      return scan.ok ? { ok: true, report: scan.value } : { ok: false, message: scan.message };
    },

    listConfigBackups: (id, read) => configBackupOutcome(() => api.listConfigBackups(id, read)),

    storeConfigBackup: (id, password) => configBackupOutcome(() => api.storeConfigBackup(id, password)),

    listInventoryBackups: (filter, read) => configBackupOutcome(() => api.listInventoryBackups(filter, read)),
    verifyInventoryBackup: (ref, password) => configBackupOutcome(() => api.verifyInventoryBackup(ref, password)),
    listInventoryBackupFiles: (ref, password) => configBackupOutcome(() => api.listInventoryBackupFiles(ref, password)),
    extractInventoryBackup: (ref, password, paths) =>
      configBackupOutcome(() => api.extractInventoryBackup(ref, password, paths)),
    diffInventoryBackup: (ref, password, other, paths) =>
      configBackupOutcome(() => api.diffInventoryBackup(ref, password, other, paths)),
    inventoryBackupGuide: (ref, password, ask) => configBackupOutcome(() => api.inventoryBackupGuide(ref, password, ask)),

    restoreConfigBackup: async (id, password, choice) => {
      const outcome = await configBackupOutcome(() => api.restoreConfigBackup(id, password, choice));
      // Every record the archive holds may have changed, the repository it was
      // read from included: its restored record can take the place of this one.
      if (outcome.ok && !stopped) await readAllAgain();
      return outcome;
    },

    rebuildRepository: async (id, input) => {
      try {
        if (input.dryRun) return { ok: true, report: await api.checkRebuild(id, input) };
        return await rebuildOutcome(await api.startRebuild(id, input));
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    followRebuild: (sessionId) => rebuildOutcome(sessionId),

    addBackupKeys: async (backupId, keys) => {
      try {
        const report = await api.addBackupKeys(backupId, keys);
        if (report.keyed > 0 && !stopped) void catalog.again();
        return { ok: true, report };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    setRepositoryMaintenance: async (id, maintenance) => {
      try {
        replaceRepository(await api.setRepositoryMaintenance(id, maintenance));
      } catch (err) {
        if (!stopped) await repositories.again();
        throw err;
      }
    },

    testS3Connection: async (config) => {
      try {
        const connection = await api.testS3RepositoryConnection(config);
        // Reachable-and-writable and locks-what-it-writes are different
        // questions, and an operator who asked for Object Lock needs both
        // answered before committing to the bucket. Only worth asking the
        // second once the first says yes.
        if (!connection.ok || !config.immutability || config.immutability.mode === "none") {
          return connection;
        }
        const lock = await api.testS3RepositoryImmutability(config);
        // Both endpoints re-run the same bucket/region/endpoint format checks;
        // showing each twice would read as two different probes.
        const seen = new Set(connection.checks.map((c) => c.name));
        return {
          ok: lock.ok,
          message: lock.message,
          checks: [...connection.checks, ...lock.checks.filter((c) => !seen.has(c.name))],
        };
      } catch (err) {
        return {
          ok: false,
          message: api.apiErrorMessage(err) ?? "Backup server unreachable",
          checks: [],
        };
      }
    },

    testSmbConnection: async (input) => {
      try {
        return await api.testSmbRepositoryConnection(input);
      } catch (err) {
        // A share or account the appliance refuses outright is a 422 with the
        // reason (and the probes behind it, when there were any).
        return { ok: false, message: apiFailureMessage(err), checks: api.apiErrorChecks(err) };
      }
    },

    /* ------------------- repository validation / Object Lock ------------- */
    verifyRepository: async (id) => {
      try {
        const result = await api.verifyRepository(id);
        // Verification is also a scan: it re-reads the repository and the
        // appliance updates the record's status from what it found, so pull the
        // list back before the panel renders a verdict next to a stale badge.
        if (!stopped) await repositories.again();
        // Manifests it stored are no longer pending on their restore points.
        if (result.manifests?.saved && !stopped) void catalog.again();
        return result;
      } catch (err) {
        return repositoryValidationFailure(err);
      }
    },

    verifyRepositoryImmutability: async (id) => {
      try {
        return await api.verifyRepositoryImmutability(id);
      } catch (err) {
        return repositoryValidationFailure(err);
      }
    },

    applyRepositoryImmutability: async (id) => {
      try {
        return await api.applyRepositoryImmutability(id);
      } catch (err) {
        return {
          ok: false,
          message: apiFailureMessage(err),
          immutability: { mode: "none" as const, retentionDays: 0 },
          restorePointCount: 0,
          updatedRestorePoints: 0,
          failedRestorePoints: 0,
          actualRetentionDays: [],
        };
      }
    },

    /* --------------------------- replication --------------------------- */
    failoverReplica: async (id, input) => {
      await api.failoverReplica(id, input.planned, input.pointId);
    },
    failbackReplica: async (id) => {
      await api.failbackReplica(id);
    },
    undoFailover: async (id) => {
      await api.undoFailover(id);
    },
  };

  return { mode: "live", actions: { ...actions, watchLog }, start, stop };
}
