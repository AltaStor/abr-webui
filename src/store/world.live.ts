// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The "live" world driver — the console as a client of the AltaStor appliance.
 *
 * Hydrates the full world over REST on every SSE (re)connect — the stream is
 * stateless, so a reconnect refetches whatever was missed — then keeps it
 * fresh from the event stream: per-entity fetches are coalesced per
 * (event type + id) so a burst collapses into one request per entity,
 * revision bumps are throttled to once per second so query invalidation
 * doesn't storm, and `session.log` lines stream straight into `liveLogs`
 * with no fetch at all. Mutations go through the HTTP API with optimistic
 * local patches wherever the sim driver was instant; SSE reconciles.
 */
import * as api from "@/services/api.http";
import type { ApplianceEventMessage } from "@/services/api.http";
import type { BackupJob, LogLine, Repository, RepositoryValidationResult, Session, VM } from "@/types";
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
} from "@/store/world.types";
import { retentionRefused } from "@/store/world.types";
import { applyReadState, persistAllAlertsRead, persistAlertRead } from "@/store/notifications.persist";
import { isVm } from "@/lib/vm-ref";
import { segmentChainPoints } from "@/lib/restore-points";
import { restoreRunName } from "@/lib/format";
import { can, usePermissionsStore } from "@/store/permissions";

/** Debounce window for per-(event, id) fetch coalescing. */
const COALESCE_MS = 300;
/** Minimum spacing between SSE-driven revision bumps (query invalidation). */
const REVISION_THROTTLE_MS = 1000;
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
/** Wire shape of a log line (`getSessionLog` and `session.log` events). */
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

function isRawLogLine(v: unknown): v is RawLogLine {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    typeof l.id === "string" &&
    typeof l.ts === "string" &&
    typeof l.level === "string" &&
    typeof l.message === "string" &&
    (l.vmName === undefined || typeof l.vmName === "string")
  );
}

/** Read a string id field off an event payload without trusting the wire. */
function eventId(ev: ApplianceEventMessage, key: string): string | null {
  const v = ev[key];
  return typeof v === "string" ? v : null;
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

/**
 * Fold a freshly-fetched page into the history already held.
 *
 * Hydrate fetches only the newest page, so a plain replace would drop every
 * older page a screen had asked for. Incoming rows win on id (they are the
 * fresher copy — progress, status, throughput), anything else is kept, and the
 * result stays newest-first.
 */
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

/** `fetch()` when the signed-in user's role allows `functionId`, `empty`
 *  otherwise — a read the role does not allow is never sent, so it can neither
 *  fail the hydrate nor fill the appliance's audit log with denials. */
function ifAllowed<T>(functionId: string, fetch: () => Promise<T>, empty: T): Promise<T> {
  return can(functionId) ? fetch() : Promise.resolve(empty);
}

const NO_SESSIONS: api.SessionPage = { items: [], total: 0, hasNext: false, page: 1, pages: 0 };

/** Refresh what the signed-in user's role allows from the appliance, so a
 *  role an Administrator just changed shows on the next poll. Keeps the last
 *  answer when this one fails: the hydrate's own requests report that. */
async function refreshGrants(): Promise<void> {
  try {
    const me = await api.whoami();
    usePermissionsStore
      .getState()
      .setGrants(me ? me.permissions : null, me ? (me.role ?? null) : null);
  } catch {
    /* unreachable or signed out — the hydrate below says which */
  }
}

/* -------------------------------- driver -------------------------------- */
export function createLiveDriver(handle: WorldHandle): WorldDriver {
  let stopped = false;
  let unsubscribe: (() => void) | null = null;
  const coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let revisionTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRevisionAt = 0;
  let failureStreak = 0;
  let hydrateInFlight: Promise<void> | null = null;
  let repositoriesInFlight: Promise<void> | null = null;
  /** The last read of the repositories failed, whatever the other lists did. */
  let repositoriesFailed = false;

  /**
   * The appliance only ever reports cumulative bytes transferred (see
   * mapSession's processed_bytes/transferred_bytes comment) — never a rate —
   * so live MB/s is derived here from consecutive samples as each session is
   * refetched (subscribeEvents is a poll, see api.http.ts, so this fires on
   * that cadence). First sample for a session has no prior point to diff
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

  /* --------------------------- bump plumbing ---------------------------- */
  const bumpTick = (): void => {
    handle.set((s) => ({ tickCount: s.tickCount + 1 }));
  };

  /** Throttled structural bump: at most one per REVISION_THROTTLE_MS. */
  const bumpRevision = (): void => {
    if (revisionTimer !== null) return; // a bump is already pending
    const wait = Math.max(0, lastRevisionAt + REVISION_THROTTLE_MS - Date.now());
    if (wait === 0) {
      lastRevisionAt = Date.now();
      handle.set((s) => ({ revision: s.revision + 1 }));
      return;
    }
    revisionTimer = setTimeout(() => {
      revisionTimer = null;
      lastRevisionAt = Date.now();
      handle.set((s) => ({ revision: s.revision + 1 }));
    }, wait);
  };

  /* ------------------------ connectivity tracking ----------------------- */
  const noteFetchOk = (): void => {
    failureStreak = 0;
  };

  /**
   * Network-level refresh failure. A single miss is retried on the next
   * event; two in a row mean the appliance is genuinely unreachable —
   * `onOpen`'s rehydrate flips `connected` back once SSE reconnects.
   */
  const noteFetchFailure = (): void => {
    failureStreak += 1;
    if (failureStreak >= 2 && !stopped) handle.set({ connected: false });
  };

  /** An ApiError means the appliance answered — connectivity is fine. */
  const fetchFailed = (err: unknown): void => {
    if (err instanceof api.ApiError) {
      noteFetchOk();
      return;
    }
    noteFetchFailure();
  };

  /* ----------------------------- coalescing ----------------------------- */
  const coalesce = (key: string, run: () => void): void => {
    const pending = coalesceTimers.get(key);
    if (pending !== undefined) clearTimeout(pending);
    coalesceTimers.set(
      key,
      setTimeout(() => {
        coalesceTimers.delete(key);
        run();
      }, COALESCE_MS),
    );
  };

  /* ------------------------------ hydrate ------------------------------- */
  const setRepositories = (repositories: Repository[]): void => {
    const recovered = repositoriesFailed;
    repositoriesFailed = false;
    // Usage ticks are high-frequency and the list is 4 rows — no invalidation,
    // but for the first time: what was computed without them is computed again.
    handle.set((s) => ({
      repositories,
      repositoriesReady: true,
      connected: recovered || s.connected,
      tickCount: s.tickCount + 1,
      revision: s.repositoriesReady ? s.revision : s.revision + 1,
    }));
  };

  const readRepositories = async (): Promise<void> => {
    try {
      const repositories = await ifAllowed("repository.view", api.listRepositories, []);
      if (!stopped) setRepositories(repositories);
    } catch {
      if (stopped) return;
      repositoriesFailed = true;
      handle.set({ connected: false });
    }
  };

  /**
   * The repositories load beside the hydrate, not in it. The appliance looks at
   * each one's storage before it answers, so one SMB share that does not
   * respond held this list for 20 s, and with it every job, run and restore
   * point on the console (ABR-1018). One read at a time; it never rejects.
   */
  const loadRepositories = (): Promise<void> => {
    repositoriesInFlight ??= readRepositories().finally(() => {
      repositoriesInFlight = null;
    });
    return repositoriesInFlight;
  };

  const hydrate = async (): Promise<void> => {
    await refreshGrants();
    void loadRepositories();
    const [
      environments,
      hosts,
      vms,
      jobs,
      sessionPage,
      restorePoints,
      alerts,
      threats,
      auditEvents,
      metricsHistory,
      replicas,
    ] = await Promise.all([
      ifAllowed("inventory.view", api.listEnvironments, []),
      ifAllowed("inventory.view", api.listHosts, []),
      ifAllowed("inventory.view", api.listVms, []),
      ifAllowed("job.view", api.listJobs, []),
      ifAllowed("session.view", () => api.listSessionsPage(), NO_SESSIONS),
      ifAllowed("backup.view", () => api.listRestorePoints(), []),
      ifAllowed("dashboard.view", api.listAlerts, []),
      api.listThreats(),
      api.listAuditEvents({ limit: 500 }).catch(() => []),
      api.getMetricsHistory(90).catch(() => []),
      api.listReplicas().catch(() => []),
    ]);
    /* The newest page only. Anything older that a screen has already asked for
     * (see `loadOlderSessions`) is kept by the merge below, so a poll can't
     * quietly undo a "load older" the operator just did. */
    const namedSessions = sessionPage.items.map((s) => withThroughput(withJobKind(withRestoreVmName(s, vms, jobs), jobs)));
    // Job run strips are computed from the merged history inside `set` below,
    // where the previously-held sessions are in hand.
    // Logs only for sessions still running — finished ones lazy-load on demand.
    const running = namedSessions.filter((s) => s.status === "running");
    const logs = await Promise.all(
      running.map(async (s) => {
        const lines = await api
          .getSessionLog(s.id)
          .then((r) => r.lines.map(toLogLine))
          .catch(() => [] as LogLine[]); // one missing log must not fail hydrate
        return [s.id, lines] as const;
      }),
    );
    if (stopped) return;
    failureStreak = 0;
    handle.set((s) => {
      // Merge, don't replace: session.log events stream on the same connection
      // while hydrate is in flight — lines that landed after each snapshot was
      // fetched must survive, and finished sessions keep their buffered logs.
      const liveLogs: Record<string, LogLine[]> = { ...s.liveLogs };
      for (const [sessionId, lines] of logs) {
        const fetched = new Set(lines.map((l) => l.id));
        const streamed = (s.liveLogs[sessionId] ?? []).filter((l) => !fetched.has(l.id));
        liveLogs[sessionId] = [...lines, ...streamed].slice(-LOG_CAP);
      }
      const sessions = mergeSessions(s.sessions, namedSessions);
      return {
      environments,
      hosts,
      vms,
      // api.listJobs no longer fetches the session list itself (it used to,
      // which meant every poll pulled the whole history twice) — attach each
      // job's run history from the history this store already holds.
      jobs: api.withJobRunStats(jobs, sessions),
      sessions,
      sessionsTotal: sessionPage.total,
      // What the store still lacks — not whether the fetched page had a
      // successor. After a few "load older" rounds the store can hold every
      // session while page 1 quite correctly still reports `hasNext`.
      sessionsHasMore: sessions.length < sessionPage.total,
      restorePoints,
      alerts: applyReadState(alerts),
      threats,
        auditEvents,
        metricsHistory,
        replicas,
        liveLogs,
        mode: "live" as const,
        connected: !repositoriesFailed,
        ready: true,
        revision: s.revision + 1,
      };
    });
  };

  /** Concurrent hydrate requests (start + first onOpen) share one flight.
   *  The poll's are `background`: they must not keep an idle session alive. */
  const runHydrate = (background = false): Promise<void> => {
    hydrateInFlight ??= (background ? api.inBackground(hydrate) : hydrate()).finally(() => {
      hydrateInFlight = null;
    });
    return hydrateInFlight;
  };

  /* ----------------------------- refreshers ----------------------------- */
  const refreshSession = async (sessionId: string): Promise<void> => {
    try {
      if (!can("session.view")) return;
      const rawSession = await api.getSession(sessionId);
      noteFetchOk();
      if (stopped) return;
      let prepended = false;
      handle.set((s) => {
        const session = withThroughput(withJobKind(withRestoreVmName(rawSession, s.vms, s.jobs), s.jobs));
        const idx = s.sessions.findIndex((x) => x.id === sessionId);
        if (idx === -1) {
          prepended = true; // a run started server-side — structural
          return { sessions: [session, ...s.sessions] };
        }
        const sessions = [...s.sessions];
        sessions[idx] = session;
        return { sessions };
      });
      if (prepended) bumpRevision();
      else bumpTick(); // progress on a known session is high-frequency
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshJob = async (jobId: string): Promise<void> => {
    try {
      if (!can("job.view")) return;
      const job = await api.getJob(jobId);
      noteFetchOk();
      if (stopped) return;
      handle.set((s) => {
        const idx = s.jobs.findIndex((j) => j.id === jobId);
        if (idx === -1) return { jobs: [job, ...s.jobs] };
        const jobs = [...s.jobs];
        jobs[idx] = job;
        return { jobs };
      });
      bumpRevision();
    } catch (err) {
      if (err instanceof api.ApiError && err.status === 404) {
        // Deleted server-side — the 404 is the deletion signal.
        noteFetchOk();
        if (stopped) return;
        handle.set((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
        bumpRevision();
        return;
      }
      fetchFailed(err);
    }
  };

  const refreshVm = async (vmId: string): Promise<void> => {
    try {
      if (!can("inventory.view")) return;
      const vm = await api.getVM(vmId);
      noteFetchOk();
      if (stopped) return;
      handle.set((s) => {
        const idx = s.vms.findIndex((v) => v.id === vmId);
        if (idx === -1) return { vms: [...s.vms, vm] }; // e.g. a restore clone
        const vms = [...s.vms];
        vms[idx] = vm;
        return { vms };
      });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  /** Replace one VM's restore points; every other VM's stay untouched. */
  const refreshVmRestorePoints = async (vmId: string): Promise<void> => {
    try {
      if (!can("backup.view")) return;
      const points = await api.listRestorePoints(vmId);
      noteFetchOk();
      if (stopped) return;
      handle.set((s) => ({
        restorePoints: [...points, ...s.restorePoints.filter((p) => p.vmId !== vmId)],
      }));
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshRepositories = async (): Promise<void> => {
    try {
      if (!can("repository.view")) return;
      const repositories = await api.listRepositories();
      noteFetchOk();
      if (stopped) return;
      setRepositories(repositories);
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshAlerts = async (): Promise<void> => {
    try {
      if (!can("dashboard.view")) return;
      const alerts = await api.listAlerts();
      noteFetchOk();
      if (stopped) return;
      handle.set({ alerts: applyReadState(alerts) });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshThreats = async (): Promise<void> => {
    try {
      const threats = await api.listThreats();
      noteFetchOk();
      if (stopped) return;
      handle.set({ threats });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshAudit = async (): Promise<void> => {
    try {
      const auditEvents = await api.listAuditEvents({ limit: 500 });
      noteFetchOk();
      if (stopped) return;
      handle.set({ auditEvents });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshReplicas = async (): Promise<void> => {
    try {
      const replicas = await api.listReplicas();
      noteFetchOk();
      if (stopped) return;
      // Replica sync state polls are high-frequency — no query invalidation, just a tick.
      handle.set((s) => ({ replicas, tickCount: s.tickCount + 1 }));
    } catch (err) {
      fetchFailed(err);
    }
  };

  const refreshEnvironments = async (): Promise<void> => {
    try {
      if (!can("inventory.view")) return;
      const [environments, hosts] = await Promise.all([api.listEnvironments(), api.listHosts()]);
      noteFetchOk();
      if (stopped) return;
      handle.set({ environments, hosts });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  /** Refresh everything derived from inventory: environments, hosts, and VMs. */
  const refreshInventory = async (): Promise<void> => {
    try {
      if (!can("inventory.view")) return;
      const [environments, hosts, vms] = await Promise.all([
        api.listEnvironments(),
        api.listHosts(),
        api.listVms(),
      ]);
      noteFetchOk();
      if (stopped) return;
      handle.set({ environments, hosts, vms });
      bumpRevision();
    } catch (err) {
      fetchFailed(err);
    }
  };

  /* --------------------------- event dispatch --------------------------- */
  const onEvent = (ev: ApplianceEventMessage): void => {
    if (stopped) return;
    switch (ev.type) {
      case "session.log": {
        const sessionId = eventId(ev, "sessionId");
        const line: unknown = ev.line;
        if (sessionId === null || !isRawLogLine(line)) return;
        const logLine = toLogLine(line);
        handle.set((s) => ({
          liveLogs: {
            ...s.liveLogs,
            [sessionId]: [...(s.liveLogs[sessionId] ?? []), logLine].slice(-LOG_CAP),
          },
          tickCount: s.tickCount + 1,
        }));
        return;
      }
      case "session.updated": {
        const id = eventId(ev, "sessionId");
        if (id !== null) coalesce(`session:${id}`, () => void refreshSession(id));
        return;
      }
      case "job.updated": {
        const id = eventId(ev, "jobId");
        if (id !== null) coalesce(`job:${id}`, () => void refreshJob(id));
        return;
      }
      case "vm.updated": {
        const id = eventId(ev, "vmId");
        if (id !== null) coalesce(`vm:${id}`, () => void refreshVm(id));
        return;
      }
      case "restore-point.created":
      case "restore-point.updated": {
        const vmId = eventId(ev, "vmId");
        if (vmId !== null) coalesce(`rp:${vmId}`, () => void refreshVmRestorePoints(vmId));
        return;
      }
      case "restore-point.deleted": {
        const id = eventId(ev, "restorePointId");
        if (id === null) return;
        handle.set((s) => ({ restorePoints: s.restorePoints.filter((p) => p.id !== id) }));
        bumpRevision();
        return;
      }
      case "repository.updated": {
        coalesce("repositories", () => void refreshRepositories());
        return;
      }
      case "repository.deleted": {
        const id = eventId(ev, "repositoryId");
        if (id === null) return;
        handle.set((s) => ({ repositories: s.repositories.filter((r) => r.id !== id) }));
        bumpRevision();
        return;
      }
      case "audit.created": {
        coalesce("audit", () => void refreshAudit());
        return;
      }
      case "replica.updated": {
        coalesce("replicas", () => void refreshReplicas());
        return;
      }
      case "alert.created": {
        coalesce("alerts", () => void refreshAlerts());
        return;
      }
      case "threat.updated": {
        coalesce("threats", () => void refreshThreats());
        return;
      }
      case "environment.updated": {
        coalesce("environments", () => void refreshEnvironments());
        return;
      }
      default:
        // restore.updated / storage.* / tiering.move / provisioning.updated — no UI yet.
        return;
    }
  };

  /* ------------------------------ lifecycle ----------------------------- */
  const stop = (): void => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = null;
    for (const t of coalesceTimers.values()) clearTimeout(t);
    coalesceTimers.clear();
    if (revisionTimer !== null) {
      clearTimeout(revisionTimer);
      revisionTimer = null;
    }
  };

  const start = async (): Promise<void> => {
    stopped = false;

    /* Signed out there is nothing this driver is allowed to fetch: every
     * endpoint but /auth/* is behind `require_session`, so a hydrate is twelve
     * parallel requests that all come back 401. Running that on the poll's
     * cadence is what filled the network log with GET /sessions while the
     * operator sat on the sign-in form doing nothing.
     *
     * The poll keeps ticking — it is how the driver notices a session appearing
     * — it just does not fetch until there is one. (Sign-in also forces an
     * immediate re-activation, see store/auth.ts, so it is never the poll the
     * operator waits on.) */
    const hydrateIfAuthenticated = (): void => {
      if (!api.hasAuthSession()) return;
      runHydrate(true).catch(() => {
        if (!stopped) handle.set({ connected: false });
      });
    };

    unsubscribe ??= api.subscribeEvents(
      onEvent,
      () => {
        // Every (re)connect rehydrates in full: the stream is stateless, so
        // this is how missed events are recovered and `connected` flips back.
        hydrateIfAuthenticated();
      },
      () => {
        // Stream dropped (appliance down / network). EventSource retries on
        // its own; surface the outage now — a silent stream means no fetches,
        // so nothing else would ever flip `connected` off.
        if (!stopped && handle.get().connected) handle.set({ connected: false });
      },
    );
    try {
      if (!api.hasAuthSession()) {
        // No session, so no world to load — but reachability still has to be
        // settled, because an unreachable appliance is what makes the facade
        // fall back to the demo simulation, and the demo world is the only one
        // whose sign-in form can be answered without an appliance. One request,
        // not a hydrate, and not repeated: the poll above stays quiet until a
        // session exists.
        await api.probeAppliance();
        if (!stopped) handle.set({ ready: true, connected: true });
        return;
      }
      // Don't wait for onOpen — if the appliance is down, EventSource retries
      // silently forever; this direct hydrate is the reject-fast path.
      await runHydrate();
    } catch (err) {
      if (api.isVersionMismatchError(err)) {
        // Incompatible major API version — this can surface with any HTTP
        // status (whichever response happened to win the one-shot check),
        // so it must be tested before the 401 branch below or it risks being
        // mistaken for an ordinary "please sign in" case and shown no error.
        stop();
        throw err;
      }
      if (err instanceof api.ApiError && err.status === 401) {
        // The appliance answered — it just doesn't recognize this session
        // (no/expired token). That's not "unreachable": don't fall back to
        // the demo simulation and mask a real console behind fake data.
        // AppShell's auth gate sends the visitor to /login; the poller above
        // keeps retrying on its own cadence and will populate real data the
        // moment a session exists (login() also forces an immediate refresh
        // — see store/auth.ts — so this doesn't have to be fast).
        if (!stopped) handle.set({ ready: true, connected: true });
        return;
      }
      stop(); // facade falls back to sim
      throw err;
    }
  };

  /* ------------------------------- actions ------------------------------ */
  const actions: WorldActions = {
    runJob: async (jobId, _triggeredBy, forceFull) => {
      try {
        const { sessionId } = await api.runJob(jobId, { forceFull });
        // The sim and server worlds share entity ids — a continuation landing
        // after a mode switch would corrupt the successor world. A start that
        // created no session (a copy job with nothing to copy yet) ran nothing.
        if (stopped || !sessionId) return sessionId || null;
        handle.set((s) => ({
          jobs: s.jobs.map((j) =>
            j.id === jobId ? { ...j, state: "running" as const, lastStatus: "running" as const } : j,
          ),
          revision: s.revision + 1,
        }));
        return sessionId;
      } catch (err) {
        // Whatever the reason — 409 already-running, 404 unknown, 5xx, or a
        // dead network — the run did NOT start, and null is the call sites'
        // contract for that. Rethrowing would only produce unhandled
        // rejections in handlers that (correctly) don't expect network errors.
        console.warn("[world.live] runJob failed:", err);
        return null;
      }
    },

    stopSession: async (sessionId) => {
      try {
        await api.stopSession(sessionId);
        if (stopped) return true;
        // The appliance only *flags* the run; the engine unwinds at its next
        // checkpoint and the poll/SSE brings the real state along a beat later.
        // Marking it here is what keeps the button from springing back to
        // "Cancel run" for the second in between.
        handle.set((s) => ({
          sessions: s.sessions.map((x) =>
            x.id === sessionId && x.status === "running" ? { ...x, stopping: true } : x,
          ),
          revision: s.revision + 1,
        }));
        return true;
      } catch (err) {
        // A 404 (session aged out) or a dead network both mean the same thing
        // to the caller: the run was NOT asked to stop.
        console.warn("[world.live] stopSession failed:", err);
        return false;
      }
    },

    createJob: async (input) => {
      // payload = input verbatim (incl. runNow); a manual job sends no schedule.
      const job = await api.createJob(input.manual ? { ...input, schedule: undefined } : input);
      if (stopped) return job;
      handle.set((s) => ({
        jobs: [job, ...s.jobs.filter((j) => j.id !== job.id)],
        revision: s.revision + 1,
      }));
      return job;
    },

    updateJob: async (jobId, patch, opened) => {
      const job = await api.updateJob(jobId, toJobPatchPayload(patch), opened);
      if (stopped) return;
      handle.set((s) => ({
        jobs: s.jobs.map((j) => (j.id === jobId ? job : j)),
        revision: s.revision + 1,
      }));
    },

    createConfigBackupJob: async (input) => {
      const job = await api.createConfigBackupJob(input);
      if (stopped) return job;
      handle.set((s) => ({
        jobs: [job, ...s.jobs.filter((j) => j.id !== job.id)],
        revision: s.revision + 1,
      }));
      return job;
    },

    updateConfigBackupJob: async (jobId, patch) => {
      const job = await api.updateConfigBackupJob(jobId, patch);
      if (stopped) return;
      handle.set((s) => ({
        jobs: s.jobs.map((j) => (j.id === jobId ? job : j)),
        revision: s.revision + 1,
      }));
    },

    createInventoryBackupJob: async (input) => {
      const saved = await api.createInventoryBackupJob(input);
      if (stopped) return saved;
      handle.set((s) => ({
        jobs: [saved.job, ...s.jobs.filter((j) => j.id !== saved.job.id)],
        revision: s.revision + 1,
      }));
      return saved;
    },

    updateInventoryBackupJob: async (jobId, patch) => {
      const saved = await api.updateInventoryBackupJob(jobId, patch);
      if (stopped) return saved;
      handle.set((s) => ({
        jobs: s.jobs.map((j) => (j.id === jobId ? saved.job : j)),
        revision: s.revision + 1,
      }));
      return saved;
    },

    setJobEnabled: async (jobId, enabled) => {
      const current = handle.get().jobs.find((j) => j.id === jobId);
      if (!current) return;
      // Optimistic flip; the server recomputes nextRunAt and job.updated
      // delivers it — until then a re-enabled job keeps its stale value.
      handle.set((s) => ({
        jobs: s.jobs.map((j) =>
          j.id === jobId
            ? {
                ...j,
                state: enabled ? ("idle" as const) : ("disabled" as const),
                nextRunAt: enabled ? j.nextRunAt : null,
              }
            : j,
        ),
        revision: s.revision + 1,
      }));
      try {
        await api.setJobEnabled(jobId, enabled);
      } catch (err) {
        if (!stopped) await refreshJob(jobId); // revert to server truth
        throw err;
      }
    },

    deleteJob: async (jobId, opts) => {
      const outcome = await api.deleteJob(jobId, opts);
      if (stopped) return outcome;
      // Job only — sessions and restore points stay (console promise).
      handle.set((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId), revision: s.revision + 1 }));
      return outcome;
    },

    markAllAlertsRead: async () => {
      persistAllAlertsRead(handle.get().alerts);
      handle.set((s) => ({ alerts: s.alerts.map((a) => ({ ...a, read: true })) }));
      try {
        await api.markAllAlertsRead();
      } catch {
        /* cosmetic — next alert refresh reconciles */
      }
    },

    markAlertRead: async (id) => {
      persistAlertRead(id);
      handle.set((s) => ({ alerts: s.alerts.map((a) => (a.id === id ? { ...a, read: true } : a)) }));
      try {
        await api.markAlertRead(id);
      } catch {
        /* cosmetic — next alert refresh reconciles */
      }
    },

    dismissThreat: async (id) => {
      handle.set((s) => ({
        threats: s.threats.map((t) => (t.id === id ? { ...t, status: "dismissed" as const } : t)),
        revision: s.revision + 1,
      }));
      try {
        await api.setThreatStatus(id, "dismissed");
      } catch {
        void refreshThreats(); // revert to server truth
      }
    },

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
      if (stopped) return env;
      handle.set((s) => ({
        environments: [...s.environments.filter((e) => e.id !== env.id), env],
        revision: s.revision + 1,
      }));
      return env;
    },

    reloadEnvironments: () => refreshEnvironments(),

    editEnvironment: async (id, patch) => {
      try {
        const env = await api.patchEnvironment(id, patch);
        if (stopped) return;
        handle.set((s) => ({
          environments: s.environments.map((e) => (e.id === id ? env : e)),
          revision: s.revision + 1,
        }));
      } catch (err) {
        if (!stopped) await refreshInventory(); // revert to server truth
        throw err;
      }
    },

    deleteEnvironment: async (id) => {
      try {
        const warnings = await api.deleteEnvironment(id);
        if (!stopped) {
          handle.set((s) => ({
            environments: s.environments.filter((e) => e.id !== id),
            hosts: s.hosts.filter((h) => h.environmentId !== id),
            vms: s.vms.filter((v) => v.environmentId !== id),
            revision: s.revision + 1,
          }));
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
        if (!stopped) await refreshInventory();
        return { ok: true, vmCount: res.total };
      } catch (err) {
        if (!stopped) await refreshInventory();
        console.warn("[world.live] rescanEnvironment failed:", err);
        return { ok: false, reason: api.rescanFailureReason(err) };
      }
    },

    getRecycleBinDays: () => api.getRecycleBinDays(),

    /* Older history, on request. The poll deliberately fetches only the newest
     * page, so this is how a screen reaches past it: one page further back,
     * merged in and then kept there by every later hydrate. Offsets shift when
     * a run starts mid-walk, which the id-keyed merge absorbs. */
    getHistorySettings: () => api.getHistorySettings(),
    updateHistorySettings: (patch, opts) => api.updateHistorySettings(patch, opts?.dryRun ?? false),

    loadOlderSessions: async () => {
      const { sessions, sessionsHasMore, sessionsLoadingMore } = handle.get();
      if (!sessionsHasMore || sessionsLoadingMore) return;
      handle.set(() => ({ sessionsLoadingMore: true }));
      try {
        const page = await api.listSessionsPage({ offset: sessions.length });
        noteFetchOk();
        if (stopped) return;
        handle.set((s) => {
          const named = page.items.map((x) => withThroughput(withJobKind(withRestoreVmName(x, s.vms, s.jobs), s.jobs)));
          const merged = mergeSessions(s.sessions, named);
          return {
            sessions: merged,
            jobs: api.withJobRunStats(s.jobs, merged),
            sessionsTotal: page.total,
            // A page that added nothing new (every row already held, or the
            // appliance ignoring `offset`) ends the walk rather than looping.
            sessionsHasMore: merged.length > s.sessions.length && merged.length < page.total,
          };
        });
        bumpRevision();
      } catch (err) {
        fetchFailed(err);
      } finally {
        if (!stopped) handle.set(() => ({ sessionsLoadingMore: false }));
      }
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
      // Pull the session + its opening log lines right away so Activity
      // shows the restore immediately; SSE keeps it moving from there.
      try {
        const [session, log] = await Promise.all([
          api.getSession(sessionId),
          api.getSessionLog(sessionId),
        ]);
        if (!stopped) {
          handle.set((s) => {
            const fetched = log.lines.map(toLogLine);
            const seen = new Set(fetched.map((l) => l.id));
            // Keep any lines a racing session.log event already appended.
            const extra = (s.liveLogs[sessionId] ?? []).filter((l) => !seen.has(l.id));
            // We already know the source VM name from the request itself —
            // no need to wait on a vms lookup for the session we just started.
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
              liveLogs: { ...s.liveLogs, [sessionId]: [...fetched, ...extra].slice(-LOG_CAP) },
              revision: s.revision + 1,
            };
          });
        }
      } catch {
        /* session.updated / session.log events will fill it in */
      }
      return sessionId;
    },

    getRestorePlacementOptions: async (restorePointId) => {
      try {
        return await api.getRestorePlacementOptions(restorePointId);
      } catch (err) {
        console.warn("[world.live] getRestorePlacementOptions failed:", err);
        return {
          sourceNics: [],
          sourceDisks: [],
          datastores: [],
          networks: [],
          existingVms: [],
          hosts: [],
          originalDatastore: null,
          originalHost: null,
          defaultHostId: null,
          defaultDatastoreId: null,
          defaultEnvironmentId: null,
          defaultDatastoreMappings: [],
        };
      }
    },

    /* --------------------- repository lifecycle --------------------- */
    editRepository: async (id, patch) => {
      try {
        const { repository, immutabilityEffect } = await api.patchRepository(id, patch);
        if (!stopped) {
          handle.set((s) => ({
            repositories: s.repositories.map((r) => (r.id === id ? repository : r)),
            revision: s.revision + 1,
          }));
        }
        return { ok: true, repository, immutabilityEffect };
      } catch (err) {
        if (!stopped) await refreshRepositories(); // revert to server truth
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
          await refreshVmRestorePoints(vmId);
        } else if (!stopped) {
          handle.set((s) => {
            if (segmentId === undefined) {
              return {
                restorePoints: s.restorePoints.filter((p) => p.chainId !== chainId || held.has(p.id)),
                revision: s.revision + 1,
              };
            }
            const chainPoints = s.restorePoints.filter((p) => p.chainId === chainId);
            const segment = segmentChainPoints(chainPoints).find((seg) => seg.id === segmentId);
            const removeIds = new Set((segment?.points ?? []).map((p) => p.id).filter((id) => !held.has(id)));
            return {
              restorePoints: s.restorePoints.filter((p) => !removeIds.has(p.id)),
              revision: s.revision + 1,
            };
          });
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
        // The runs are already in flight; pull them into the feed now rather
        // than waiting for the next poll so the row can reflect them at once.
        if (!stopped) await Promise.all(sessionIds.map((id) => refreshSession(id)));
        return { ok: true, sessionIds };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    runRetention: async (jobId, dryRun) => {
      try {
        const result = await api.runJobRetention(jobId, dryRun);
        // A real pass removes restore points, which the session feed never
        // carries: re-read the affected VMs' points so the Backups views stop
        // offering what is gone.
        if (!dryRun && !stopped && result.summary.removed > 0) {
          const vmIds = [...new Set(result.chains.filter((c) => c.removed.length > 0).map((c) => c.vmId))];
          await Promise.all(vmIds.map((vmId) => refreshVmRestorePoints(vmId)));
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
        // Pull the new runs into the feed now: the merge is already underway,
        // and waiting for the next poll would leave the dialog watching for a
        // session the store hasn't heard of yet.
        await Promise.all(sessionIds.map((id) => refreshSession(id)));
        const sessionId =
          handle.get().sessions.find((x) => sessionIds.includes(x.id) && x.vmResults.some((r) => r.vmId === vmId))
            ?.id ??
          sessionIds[0] ??
          null;
        // A synthetic full ends in a new restore point, and the point catalog
        // is not part of the session feed — mark the job running the same way
        // runJob does so the Jobs list agrees with the dialog immediately.
        handle.set((s) => ({
          jobs: s.jobs.map((j) =>
            j.id === jobId ? { ...j, state: "running" as const, lastStatus: "running" as const } : j,
          ),
          revision: s.revision + 1,
        }));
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
        if (!stopped) {
          // A repository.updated event during the create (an S3 bucket's
          // checks take a while) may have listed it already: replace it, never
          // add it twice (ABR-839).
          handle.set((s) => ({
            repositories: [...s.repositories.filter((r) => r.id !== repository.id), repository],
            revision: s.revision + 1,
          }));
        }
        return { ok: true, repository, immutabilityEffect, shareError, foundSessions, foundServer };
      } catch (err) {
        return repositoryWriteFailure(err);
      }
    },

    setDefaultRepository: async (id) => {
      try {
        await api.setDefaultRepository(id);
        // The appliance moved the mark off the previous default too.
        if (!stopped) await refreshRepositories();
        return { ok: true };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    takeRepositoryDisk: async (id) => {
      const taken = await configBackupOutcome(() => api.takeRepositoryDisk(id));
      if (!stopped) {
        await refreshRepositories();
        // The restore points that are not on the disk are marked missing now.
        if (taken.ok) void runHydrate(true).catch(() => undefined);
      }
      return taken.ok ? { ok: true, warnings: taken.value } : { ok: false, message: taken.message };
    },

    setRepositoryShared: async (id, shared) => {
      try {
        const repository = await api.setRepositoryShared(id, shared);
        if (!stopped) {
          handle.set((s) => ({
            repositories: s.repositories.map((r) => (r.id === id ? repository : r)),
            revision: s.revision + 1,
          }));
        }
        return { ok: true, repository, immutabilityEffect: null };
      } catch (err) {
        if (!stopped) await refreshRepositories();
        return repositoryWriteFailure(err);
      }
    },

    setRepositoryShareProtected: async (id, protectedShare) => {
      try {
        const { repository, message, warnings } = await api.setRepositoryShareProtected(id, protectedShare);
        if (!stopped) {
          handle.set((s) => ({
            repositories: s.repositories.map((r) => (r.id === id ? repository : r)),
            revision: s.revision + 1,
          }));
        }
        return { ok: true, repository, message, warnings };
      } catch (err) {
        // A failed protect puts the share back as it was; read that back.
        if (!stopped) await refreshRepositories();
        return { ok: false, message: apiFailureMessage(err), checks: api.apiErrorChecks(err) };
      }
    },

    deleteRepository: async (id) => {
      try {
        await api.deleteRepository(id);
        if (!stopped) {
          handle.set((s) => ({
            repositories: s.repositories.filter((r) => r.id !== id),
            revision: s.revision + 1,
          }));
        }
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
        try {
          const repo = await api.getRepository(id);
          if (!stopped)
            handle.set((s) => ({
              repositories: s.repositories.map((r) => (r.id === id ? repo : r)),
              revision: s.revision + 1,
            }));
        } catch {
          if (!stopped) await refreshRepositories();
        }
        if (scan.ok && scan.value.manifests?.saved && !stopped) void runHydrate(true).catch(() => undefined);
      }
      return scan.ok ? { ok: true, report: scan.value } : { ok: false, message: scan.message };
    },

    listConfigBackups: (id) => configBackupOutcome(() => api.listConfigBackups(id)),

    storeConfigBackup: (id, password) => configBackupOutcome(() => api.storeConfigBackup(id, password)),

    listInventoryBackups: (filter) => configBackupOutcome(() => api.listInventoryBackups(filter)),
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
      // A read already under way may have got them before they did.
      if (outcome.ok && !stopped) {
        await Promise.allSettled([hydrateInFlight, repositoriesInFlight]);
        await runHydrate().catch(() => undefined);
        await repositoriesInFlight;
      }
      return outcome;
    },

    rebuildRepository: async (id, input) => {
      try {
        const report = await api.rebuildRepository(id, input);
        // Jobs, inventories and restore points may all have come back
        if (!input.dryRun && !stopped) {
          await runHydrate();
          await repositoriesInFlight;
        }
        return { ok: true, report };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    addBackupKeys: async (backupId, keys) => {
      try {
        const report = await api.addBackupKeys(backupId, keys);
        if (report.keyed > 0 && !stopped) await runHydrate();
        return { ok: true, report };
      } catch (err) {
        return { ok: false, message: apiFailureMessage(err) };
      }
    },

    setRepositoryMaintenance: async (id, maintenance) => {
      try {
        const repo = await api.setRepositoryMaintenance(id, maintenance);
        if (stopped) return;
        handle.set((s) => ({
          repositories: s.repositories.map((r) => (r.id === id ? repo : r)),
          revision: s.revision + 1,
        }));
      } catch (err) {
        if (!stopped) await refreshRepositories();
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
        if (!stopped) await refreshRepositories();
        // Manifests it stored are no longer pending on their restore points.
        if (result.manifests?.saved && !stopped) void runHydrate(true).catch(() => undefined);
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
      try {
        await api.failoverReplica(id, input.planned, input.pointId);
      } finally {
        if (!stopped) await refreshReplicas();
      }
    },
    failbackReplica: async (id) => {
      try {
        await api.failbackReplica(id);
      } finally {
        if (!stopped) await refreshReplicas();
      }
    },
    undoFailover: async (id) => {
      try {
        await api.undoFailover(id);
      } finally {
        if (!stopped) await refreshReplicas();
      }
    },
  };

  return { mode: "live", actions, start, stop };
}
