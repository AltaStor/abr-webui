// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The demo world's configuration backups (ABR-786): a config-backup job with a
 * run that one of its repositories refused, and the backups the repositories
 * hold, some of them of a second server (ABR-958). A backup is an entry in
 * memory; "restoring" one changes nothing.
 */
import { nextFullBackupRun } from "@/lib/schedule";
import { CONFIG_BACKUP_KEEP, configBackupScopeSummary } from "@/lib/config-backup";
import { displayTimeZone } from "@/lib/time";
import type {
  BackupJob,
  CatalogImportResult,
  ConfigBackupChoice,
  ConfigBackupCopy,
  ConfigBackupJobInput,
  ConfigBackupResult,
  ConfigBackupServer,
  ConfigBackupSettings,
  FullBackupSchedule,
  Repository,
  RepositoryConfigBackups,
  Schedule,
  Session,
  StoredConfigBackup,
} from "@/types";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const DEMO_SERVER_ID = "7c1f6a52-0d1e-4f0b-9a37-5b8e2c94d610";
const DEMO_SERVER = { serverId: DEMO_SERVER_ID, serverName: "abr-main" };
/** Uses two of the demo's repositories too. */
const OTHER_SERVER = { serverId: "e09b4d17-3c58-4a6e-8f21-91d7c0a35b42", serverName: "abr-branch" };
const DEMO_VERSION = "26.12";
const DEMO_SIZE = 412_640;

const LOCKED_REPOSITORY = "repo-objlock";
const REFUSING_REPOSITORY = "repo-nas";
/** Only the second server keeps its configuration here. */
const OTHERS_REPOSITORY = "repo-ssd";
const CONFIG_JOB = { id: "job-config-daily", name: "Server Configuration" };
const REFUSAL =
  "Repository Primary NAS (NFS): The configuration backup could not be stored in repository Primary NAS (NFS): No space left on device";

/** The demo world has no user list: an export of it holds its one account. */
export const DEMO_USERS = 1;

/** Records by table, as an export of the demo world counts them. */
export interface DemoCounts {
  jobs: number;
  backups: number;
  repositories: number;
  hypervisors: number;
  users: number;
}

/** The plain schedule the calendar and filters read; the settings keep the
 *  real one, which may be monthly or every 15 minutes. */
function plainSchedule(schedule: FullBackupSchedule | null): Schedule {
  switch (schedule?.frequency) {
    case "weekly":
      return { frequency: "weekly", atTime: schedule.atTime, daysOfWeek: schedule.daysOfWeek, timezone: schedule.timezone };
    case "periodic":
      return { frequency: "hourly", everyHours: Math.max(1, Math.round((schedule.everyMinutes ?? 60) / 60)) };
    case "monthly":
    case "cron":
      return { frequency: "custom", atTime: schedule.atTime, cron: schedule.cron, timezone: schedule.timezone };
    default:
      return { frequency: "daily", atTime: schedule?.atTime ?? "00:00", timezone: schedule?.timezone };
  }
}

const nextRun = (schedule: FullBackupSchedule | null, enabled: boolean) =>
  schedule && enabled
    ? (nextFullBackupRun(
        { ...schedule, enabled, timezone: schedule.timezone || displayTimeZone() },
        new Date(),
      )?.toISOString() ?? null)
    : null;

/** The job's record with these settings, as the appliance answers it. */
export function demoConfigJob(
  base: Pick<BackupJob, "id" | "name" | "description" | "createdAt"> & Partial<BackupJob>,
  settings: ConfigBackupSettings,
  enabled: boolean,
): BackupJob {
  return {
    vmIds: [],
    retention: { keepDays: 0 },
    options: { appAware: false, encryption: true, compression: 0, dedup: false },
    lastStatus: null,
    lastRunAt: null,
    successRate: null,
    recentRuns: [],
    accent: "emerald",
    ...base,
    type: "config-backup",
    scopeSummary: configBackupScopeSummary(settings),
    repositoryId: settings.repositories[0]?.id ?? "",
    schedule: plainSchedule(settings.schedule),
    manual: settings.schedule ? undefined : true,
    nextRunAt: nextRun(settings.schedule, enabled),
    state: enabled ? (base.state === "running" ? "running" : "idle") : "disabled",
    configBackup: settings,
  };
}

/** Takes a form's input into a job's settings, as a PATCH does: what it leaves
 *  out stays. */
export function demoConfigSettings(
  input: Partial<ConfigBackupJobInput>,
  repositories: readonly Repository[],
  previous?: ConfigBackupSettings,
): ConfigBackupSettings {
  return {
    repositories:
      input.repositoryIds?.map((id) => ({ id, name: repositories.find((r) => r.id === id)?.name ?? null })) ??
      previous?.repositories ??
      [],
    passwordSet: Boolean(input.password) || Boolean(previous?.passwordSet),
    keep: input.keep ?? previous?.keep ?? CONFIG_BACKUP_KEEP.default,
    schedule: input.schedule === undefined ? (previous?.schedule ?? null) : input.schedule,
    lastResults: previous?.lastResults ?? [],
  };
}

/** "config-20261222T020000Z-job-<id>", as the appliance names one. */
const backupName = (at: string, jobId: string | null) =>
  `config-${at.replace(/[-:]|\.\d+/g, "")}${jobId ? `-job-${jobId}` : ""}`;

/** The seeded job: the locked S3 repository takes every copy, the NAS refused
 *  the last one. */
export function seedConfigJob(): BackupJob {
  const at = ago(7);
  return demoConfigJob(
    {
      ...CONFIG_JOB,
      description: "Encrypted copy of the catalog, kept off this backup server.",
      createdAt: ago(40 * 24),
      lastStatus: "warning",
      lastRunAt: at,
      successRate: 90,
      recentRuns: ["success", "success", "success", "success", "success", "success", "success", "warning"],
    },
    {
      repositories: [
        { id: LOCKED_REPOSITORY, name: "S3 (Wasabi)" },
        { id: REFUSING_REPOSITORY, name: "Primary NAS (NFS)" },
      ],
      passwordSet: true,
      keep: CONFIG_BACKUP_KEEP.default,
      schedule: { frequency: "daily", atTime: "03:00", enabled: true },
      lastResults: [
        {
          repositoryId: LOCKED_REPOSITORY,
          repositoryName: "S3 (Wasabi)",
          ok: true,
          message: null,
          name: backupName(at, CONFIG_JOB.id),
          location: `s3://altastor-eu/.abr-catalog/${DEMO_SERVER_ID}/${backupName(at, CONFIG_JOB.id)}`,
          removed: [],
          held: [backupName(ago(7 + 14 * 24), CONFIG_JOB.id)],
          heldUntil: new Date(Date.now() + 30 * 24 * HOUR).toISOString(),
          sizeBytes: DEMO_SIZE,
          createdAt: at,
          at,
        },
        {
          repositoryId: REFUSING_REPOSITORY,
          repositoryName: "Primary NAS (NFS)",
          ok: false,
          message: REFUSAL,
          name: null,
          location: null,
          removed: [],
          held: [],
          heldUntil: null,
          sizeBytes: 0,
          createdAt: null,
          at,
        },
      ],
    },
    true,
  );
}

/** The seeded job's history, newest first. */
export function seedConfigSessions(job: BackupJob): Session[] {
  return job.recentRuns.map((_, index) => {
    const refused = index === 0;
    const startedAt = ago(7 + index * 24);
    return {
      id: `sess-config-${index + 1}`,
      jobId: job.id,
      jobName: job.name,
      type: "config-backup",
      status: refused ? "warning" : "success",
      backupType: "full",
      typeUnknown: true,
      startedAt,
      finishedAt: new Date(new Date(startedAt).getTime() + 9_000).toISOString(),
      durationSec: 9,
      progress: 100,
      processedGB: 0,
      transferredGB: 0,
      noByteCounters: true,
      throughputMBps: 0,
      vmCount: 0,
      vmResults: [],
      ...(refused ? { message: REFUSAL } : {}),
      outcome: `Configuration backup stored in ${refused ? 1 : 2} of 2 repositories: ${
        refused ? "S3 (Wasabi)" : "S3 (Wasabi), Primary NAS (NFS)"
      }`,
      triggeredBy: "schedule",
    };
  });
}

/** The backups each repository holds, and what changes them. */
export function createSimConfigBackups() {
  const backup = (
    server: typeof DEMO_SERVER,
    createdAt: string,
    counts: DemoCounts,
    job: { id: string; name: string } | null,
  ): ConfigBackupCopy => ({
    name: backupName(createdAt, job?.id ?? null),
    copy: null,
    error: null,
    createdAt,
    ...server,
    thisServer: server.serverId === DEMO_SERVER_ID,
    jobId: job?.id ?? null,
    jobName: job?.name ?? null,
    productVersion: DEMO_VERSION,
    counts: { ...counts },
    sizeBytes: DEMO_SIZE,
  });
  const seedCounts: DemoCounts = { jobs: 10, backups: 1204, repositories: 5, hypervisors: 4, users: DEMO_USERS };
  const otherCounts: DemoCounts = { jobs: 3, backups: 86, repositories: 2, hypervisors: 1, users: 2 };
  const otherJob = { id: "job-branch-config", name: "Branch configuration" };
  /** Daily backups of the job, the newest `first` hours old. */
  const daily = (first: number, count: number) =>
    Array.from({ length: count }, (_, day) =>
      backup(DEMO_SERVER, ago(first + day * 24), { ...seedCounts, backups: seedCounts.backups - day * 17 }, CONFIG_JOB),
    );
  const ofOther = (first: number, count: number) =>
    Array.from({ length: count }, (_, day) =>
      backup(OTHER_SERVER, ago(first + day * 24), { ...otherCounts, backups: otherCounts.backups - day * 3 }, otherJob),
    );
  const damaged: ConfigBackupCopy = {
    ...backup(OTHER_SERVER, ago(100), otherCounts, null),
    error: "The backup's checksum does not match",
    productVersion: null,
    counts: {},
    sizeBytes: 0,
  };
  const held = new Map<string, ConfigBackupCopy[]>([
    // One more than the job keeps: Object Lock still holds it.
    [LOCKED_REPOSITORY, [...daily(7, 15), backup(DEMO_SERVER, ago(52), seedCounts, null), ...ofOther(4, 4), damaged]],
    [REFUSING_REPOSITORY, daily(31, 13)],
    [OTHERS_REPOSITORY, ofOther(5, 3)],
  ]);

  const byTime = (a: ConfigBackupCopy, b: ConfigBackupCopy) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "");

  /* This server holds restore points, so without a name it takes only its own. */
  const list = (repositoryId: string): RepositoryConfigBackups => {
    const all = [...(held.get(repositoryId) ?? [])].sort(byTime);
    const own = all.filter((c) => c.thisServer).map((c, i) => ({ ...c, copy: (["current", "previous"] as const)[i] ?? null }));
    const copies = [...own, ...all.filter((c) => !c.thisServer)];
    const servers = new Map<string, ConfigBackupServer>();
    for (const c of copies) {
      const known = servers.get(c.serverId);
      if (known) known.count += 1;
      else
        servers.set(c.serverId, {
          serverId: c.serverId,
          serverName: c.serverName,
          thisServer: c.thisServer,
          count: 1,
          newestAt: c.createdAt,
        });
    }
    return { repositoryId, servers: [...servers.values()], copies };
  };

  const find = (repositoryId: string, choice: ConfigBackupChoice | null | undefined): ConfigBackupCopy | undefined => {
    const { copies } = list(repositoryId);
    return choice
      ? copies.find((c) => c.name === choice.name && c.serverId === choice.serverId)
      : copies.find((c) => c.copy === "current");
  };

  const store = (repository: Repository, counts: DemoCounts, job: BackupJob | null = null): StoredConfigBackup => {
    const made = backup(DEMO_SERVER, new Date().toISOString(), counts, job && { id: job.id, name: job.name });
    const lock = repository.immutability && repository.immutability.mode !== "none" ? repository.immutability : null;
    const before = held.get(repository.id) ?? [];
    const keep = job?.configBackup?.keep ?? CONFIG_BACKUP_KEEP.default;
    const old = before
      .filter((c) => c.thisServer && c.jobId === made.jobId)
      .sort(byTime)
      .slice(keep - 1)
      .map((c) => c.name);
    const removed = lock ? [] : old;
    const left = before.filter((c) => !c.thisServer || !removed.includes(c.name));
    held.set(repository.id, [made, ...left]);
    return {
      repositoryId: repository.id,
      repositoryName: repository.name,
      name: made.name,
      location: `${repository.path}/.abr-catalog/${DEMO_SERVER_ID}/${made.name}`,
      earlierKept: left.filter((c) => c.thisServer).length,
      removed,
      held: lock ? old : [],
      createdAt: made.createdAt,
      sizeBytes: made.sizeBytes,
      objectLock: lock
        ? {
            mode: lock.mode,
            retentionDays: lock.retentionDays,
            heldUntil: new Date(Date.now() + lock.retentionDays * 24 * HOUR).toISOString(),
          }
        : null,
      counts: { ...counts },
    };
  };

  return {
    list,
    find,
    store,
    /** What a verify says of the other servers that wrote here in the last two days. */
    sharedWarnings: (repositoryId: string): string[] =>
      list(repositoryId)
        .servers.filter((s) => !s.thisServer && Date.now() - new Date(s.newestAt ?? 0).getTime() < 48 * HOUR)
        .map(
          (s) =>
            `Server ${s.serverName} (${s.serverId}) uses this repository too: it last wrote into it at ${s.newestAt}. Each server keeps its own backups there; a server that is gone is named for two days after its last write`,
        ),
    /** What an import of the backup would bring back; null when there is none. */
    restore: (repositoryId: string, choice: ConfigBackupChoice | null): CatalogImportResult | null => {
      const found = find(repositoryId, choice);
      if (!found || found.error) return null;
      return {
        restored: { ...found.counts },
        replacedUsers: [],
        configuration: {},
        exportedAt: found.createdAt,
        productVersion: found.productVersion,
        readThroughReplacedBy: null,
      };
    },
    /** One run of a config-backup job: a backup into each of its repositories. */
    run: (job: BackupJob, repositories: readonly Repository[], counts: DemoCounts): ConfigBackupResult[] =>
      (job.configBackup?.repositories ?? []).map(({ id, name }) => {
        const repository = repositories.find((r) => r.id === id);
        const at = new Date().toISOString();
        if (!repository) {
          const message = `Repository ${id} is no longer in the catalog`;
          return { repositoryId: id, repositoryName: name, ok: false, message, name: null, location: null, removed: [], held: [], heldUntil: null, sizeBytes: 0, createdAt: null, at };
        }
        const stored = store(repository, counts, job);
        return {
          repositoryId: id,
          repositoryName: repository.name,
          ok: true,
          message: null,
          name: stored.name,
          location: stored.location,
          removed: stored.removed,
          held: stored.held,
          heldUntil: stored.objectLock?.heldUntil ?? null,
          sizeBytes: stored.sizeBytes,
          createdAt: stored.createdAt,
          at,
        };
      }),
  };
}
