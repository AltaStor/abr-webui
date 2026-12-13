// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The demo world's configuration backups (ABR-786): a config-backup job with a
 * run that one of its repositories refused, and the copies two repositories
 * hold. A copy is an entry in memory; "restoring" one changes nothing.
 */
import { nextFullBackupRun } from "@/lib/schedule";
import { configBackupScopeSummary } from "@/lib/config-backup";
import { displayTimeZone } from "@/lib/time";
import type {
  BackupJob,
  CatalogImportResult,
  ConfigBackupCopy,
  ConfigBackupJobInput,
  ConfigBackupResult,
  ConfigBackupSettings,
  ConfigBackupWhich,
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
const DEMO_VERSION = "26.12";
const DEMO_SIZE = 412_640;

const LOCKED_REPOSITORY = "repo-objlock";
const REFUSING_REPOSITORY = "repo-nas";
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
    schedule: input.schedule === undefined ? (previous?.schedule ?? null) : input.schedule,
    lastResults: previous?.lastResults ?? [],
  };
}

/** The seeded job: the locked S3 repository takes every copy, the NAS refused
 *  the last one. */
export function seedConfigJob(): BackupJob {
  const at = ago(7);
  return demoConfigJob(
    {
      id: "job-config-daily",
      name: "Appliance Configuration",
      description: "Encrypted copy of the catalog, kept off this appliance.",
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
      schedule: { frequency: "daily", atTime: "03:00", enabled: true },
      lastResults: [
        {
          repositoryId: LOCKED_REPOSITORY,
          repositoryName: "S3 (Wasabi)",
          ok: true,
          message: null,
          location: "s3://altastor-eu/abr-config-backup.abrm",
          previousKept: true,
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
          location: null,
          previousKept: false,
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

/** The copies each repository holds, and what changes them. */
export function createSimConfigBackups() {
  const copy = (which: ConfigBackupWhich, hours: number, counts: DemoCounts): ConfigBackupCopy => ({
    which,
    error: null,
    createdAt: ago(hours),
    serverId: DEMO_SERVER_ID,
    productVersion: DEMO_VERSION,
    counts: { ...counts },
    sizeBytes: DEMO_SIZE,
  });
  const seedCounts: DemoCounts = { jobs: 10, backups: 1204, repositories: 5, hypervisors: 4, users: DEMO_USERS };
  const held = new Map<string, Partial<Record<ConfigBackupWhich, ConfigBackupCopy>>>([
    [
      LOCKED_REPOSITORY,
      { current: copy("current", 7, seedCounts), previous: copy("previous", 31, { ...seedCounts, backups: 1187 }) },
    ],
    [REFUSING_REPOSITORY, { current: copy("current", 31, { ...seedCounts, backups: 1187 }) }],
  ]);

  const list = (repositoryId: string): RepositoryConfigBackups => {
    const copies = held.get(repositoryId) ?? {};
    const order: ConfigBackupWhich[] = ["current", "previous"];
    return {
      repositoryId,
      copies: order.flatMap((which) => copies[which] ?? []),
      missing: order.filter((which) => !copies[which]),
    };
  };

  const store = (repository: Repository, counts: DemoCounts): StoredConfigBackup => {
    const before = held.get(repository.id)?.current;
    const current = copy("current", 0, counts);
    held.set(repository.id, { current, ...(before ? { previous: { ...before, which: "previous" } } : {}) });
    const lock = repository.immutability?.mode !== "none" ? repository.immutability : null;
    return {
      repositoryId: repository.id,
      repositoryName: repository.name,
      location: `${repository.path}/abr-config-backup.abrm`,
      previousKept: Boolean(before),
      createdAt: current.createdAt,
      sizeBytes: current.sizeBytes,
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
    store,
    /** What an import of the copy would bring back; null when there is none. */
    restore: (repositoryId: string, which: ConfigBackupWhich): CatalogImportResult | null => {
      const found = held.get(repositoryId)?.[which];
      if (!found) return null;
      return {
        restored: { ...found.counts },
        replacedUsers: [],
        configuration: {},
        exportedAt: found.createdAt,
        productVersion: found.productVersion,
        readThroughReplacedBy: null,
      };
    },
    /** One run of a config-backup job: a copy into each of its repositories. */
    run: (job: BackupJob, repositories: readonly Repository[], counts: DemoCounts): ConfigBackupResult[] =>
      (job.configBackup?.repositories ?? []).map(({ id, name }) => {
        const repository = repositories.find((r) => r.id === id);
        const at = new Date().toISOString();
        if (!repository) {
          const message = `Repository ${id} is no longer in the catalog`;
          return { repositoryId: id, repositoryName: name, ok: false, message, location: null, previousKept: false, heldUntil: null, sizeBytes: 0, createdAt: null, at };
        }
        const stored = store(repository, counts);
        return {
          repositoryId: id,
          repositoryName: repository.name,
          ok: true,
          message: null,
          location: stored.location,
          previousKept: stored.previousKept,
          heldUntil: stored.objectLock?.heldUntil ?? null,
          sizeBytes: stored.sizeBytes,
          createdAt: stored.createdAt,
          at,
        };
      }),
  };
}
