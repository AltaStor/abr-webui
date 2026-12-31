// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the job form holds: how a job is read into it, and what a save of it
 * sends. Kept apart from the page so that tests can open a job and save it. */
import { COPY_RETRY_DEFAULTS } from "@/lib/backup-copy";
import { displayTimeZone } from "@/lib/time";
import { vmFinder, type VmRef } from "@/lib/vm-ref";
import { fullScheduleKey } from "@/services/api.http";
import type { CreateJobInput, JobPatch } from "@/store/world.types";
import type {
  BackupCopySettings,
  BackupJob,
  CopyMode,
  CopyWindowRule,
  FullBackupSchedule,
  JobOptions,
  QuiesceFailureAction,
  ReplicationInput,
  Retention,
  Schedule,
  VM,
} from "@/types";
import {
  FULL_BACKUP_DEFAULT_DAY,
  fullScheduleForm,
  toFullSchedule,
  type FullScheduleDefaults,
  type FullScheduleForm,
} from "./components/FullScheduleFields";

/** "manual": a backup job with no regular schedule, which runs only when
 *  started (and on its full schedules), ABR-596. "stored": the schedule the job
 *  came with, when it is none of the others (every 15 minutes, monthly, cron),
 *  kept as it is. */
export type Preset = "hourly" | "every4h" | "daily" | "weekly" | "manual" | "stored";
export type JobTypeChoice = "backup" | "replication" | "backup-copy";
export interface FormState {
  name: string;
  preset: Preset;
  atTime: string;
  /** The zone `atTime` is read in: the job's own, or the viewer's for a new
   *  job. New full schedules take it too. */
  timezone: string;
  /** Weekly preset: the days the job runs on. A list, not a single day — the
   *  appliance stores weekdays as a list and the Full backups block below has
   *  always offered several, so offering exactly one here made the same
   *  question look like two different questions on one page. */
  daysOfWeek: number[];
  keepDays: number;
  minFulls: number;
  /** Backup jobs only: full backups on their own schedules, next to `preset`. */
  activeFull: FullScheduleForm;
  syntheticFull: FullScheduleForm;
  repositoryId: string;
  options: JobOptions;
  gfsWeekly: number;
  gfsMonthly: number;
  gfsYearly: number;
  /** GFS archiving on/off, independent of the counts above — suspending it
   *  keeps the weekly/monthly/yearly figures so they can be resumed unchanged. */
  gfsEnabled: boolean;
  /** Replication jobs only, from here on: the backup job the replica is
   *  built from, and the restore point its first run uses ("" = the newest). */
  sourceJobId: string;
  startPointId: string;
  targetEnvironmentId: string;
  /** Host and datastore: an id once picked. A job being edited starts from
   *  what the appliance reports — a name — matched against the options. */
  targetHostId: string;
  targetDatastoreId: string;
  /** "" until typed: the form proposes one from the source VM's name. */
  replicaName: string;
  /** Source network → target network name; "" or absent keeps a network of
   *  the same name. */
  networkMap: Record<string, string>;
  runAfterSource: boolean;
  /** Whether `preset` applies, besides (or instead of) the source backup. */
  replScheduled: boolean;
  /** Backup copy jobs only, from here on. */
  copyMode: CopyMode;
  /** Periodic copies: whether `preset` applies, or the job runs only when
   *  started by hand or after `runAfterJobId`. */
  copyScheduled: boolean;
  sourceJobIds: string[];
  sourceRepositoryIds: string[];
  /** "" for none. */
  runAfterJobId: string;
  /** Every VM of the sources; otherwise the ones in `selected`. */
  copyAllVms: boolean;
  /** The window switch is separate from the rules so that switching it off
   *  and on again keeps them, as the GFS switch keeps its counts. */
  copyWindowOn: boolean;
  copyWindow: CopyWindowRule[];
  retryCount: number;
  retryIntervalMinutes: number;
}

export function presetToSchedule(form: FormState, stored: Schedule | undefined): Schedule {
  switch (form.preset) {
    case "stored":
      return { ...stored, frequency: stored?.frequency ?? "daily", timezone: form.timezone };
    case "hourly":
      return { frequency: "hourly", everyHours: 1, timezone: form.timezone };
    case "every4h":
      return { frequency: "hourly", everyHours: 4, timezone: form.timezone };
    case "weekly":
      return {
        frequency: "weekly",
        atTime: form.atTime,
        daysOfWeek: [...form.daysOfWeek].sort((a, b) => a - b),
        timezone: form.timezone,
      };
    case "daily":
    default:
      return { frequency: "daily", atTime: form.atTime, timezone: form.timezone };
  }
}

export function scheduleToPreset(schedule: Schedule): Preset {
  if (schedule.frequency === "daily" || schedule.frequency === "weekly") return schedule.frequency;
  if (schedule.frequency === "hourly" && schedule.everyHours === 1) return "hourly";
  if (schedule.frequency === "hourly" && schedule.everyHours === 4) return "every4h";
  return "stored";
}

export type ScopeVm = VmRef & { name: string };

/** The VMs of a backup job, each with its environment and name, also the ones
 *  the inventory no longer has. */
export function jobScope(job: BackupJob, vms: VM[]): ScopeVm[] {
  const vmOf = vmFinder(vms);
  return job.vmIds.map((id, index) => {
    const vm = vmOf(id, job.environmentId);
    return {
      id,
      environmentId: vm?.environmentId ?? job.environmentId ?? "",
      name: vm?.name ?? job.vmNames?.[index] ?? id,
    };
  });
}

/** The schedule a job has of its own. A copy job without one has none to read a
 *  time or a zone from: the appliance reports null, which reads as daily at
 *  00:00. */
export function ownScheduleOf(job: BackupJob | undefined): Schedule | undefined {
  if (!job || job.copy?.scheduled === false || job.replication?.scheduled === false) return undefined;
  return job.schedule;
}

/** The zone a job keeps: its own (the appliance reports its own for one saved
 *  without); for a copy job without a schedule the one its copy window or full
 *  backups are on. A new job has none: it is on server time. */
export function storedZoneOf(job: BackupJob | undefined): string | undefined {
  return (
    ownScheduleOf(job)?.timezone ||
    job?.copy?.window[0]?.timezone ||
    job?.syntheticFullSchedule?.timezone ||
    job?.activeFullSchedule?.timezone ||
    undefined
  );
}

/** The form as it opens: filled in from the job, or with the defaults of a new
 *  one. */
export function formOf(job: BackupJob | undefined, defaultRepositoryId = ""): FormState {
  const storedCopy = job?.copy;
  const storedRepl = job?.replication;
  // Full backups default to the job's own run time. A full that falls due
  // together with the regular backup replaces that run instead of adding one.
  const atTime = ownScheduleOf(job)?.atTime ?? "22:00";
  const timezone = storedZoneOf(job) || displayTimeZone();
  const copyMode: CopyMode = storedCopy?.mode ?? "periodic";
  const copyFields = {
    copyMode,
    copyScheduled: storedCopy ? storedCopy.scheduled : true,
    sourceJobIds: storedCopy?.sourceJobs.map((j) => j.id) ?? [],
    sourceRepositoryIds: storedCopy?.sourceRepositories.map((r) => r.id) ?? [],
    runAfterJobId: storedCopy?.runAfterJob?.id ?? "",
    copyAllVms: !job?.vmIds.length,
    copyWindowOn: !!storedCopy?.window.length,
    copyWindow: storedCopy?.window ?? [],
    retryCount: storedCopy?.retry.count ?? COPY_RETRY_DEFAULTS[copyMode].count,
    retryIntervalMinutes: storedCopy?.retry.intervalMinutes ?? COPY_RETRY_DEFAULTS[copyMode].intervalMinutes,
  };
  /* A new replication job follows its source backup and has no schedule of
   * its own: the replica is then as fresh as the newest backup, without a
   * second timetable to keep in step with the first. */
  const replicationFields = {
    sourceJobId: storedRepl?.sourceJob?.id ?? "",
    startPointId: storedRepl?.startPointId ?? "",
    targetEnvironmentId: storedRepl?.targetEnvironment?.id ?? "",
    targetHostId: storedRepl?.targetHost ?? "",
    targetDatastoreId: storedRepl?.targetDatastore ?? "",
    replicaName: storedRepl?.replicaName ?? "",
    networkMap: Object.fromEntries((storedRepl?.networkMap ?? []).map((m) => [m.source, m.target])),
    runAfterSource: storedRepl ? storedRepl.runAfterSource : true,
    replScheduled: storedRepl ? storedRepl.scheduled : false,
  };
  // A new job starts with a weekly synthetic full. It is the cheaper kind,
  // and a job with retention needs at least one full schedule. A job being
  // edited starts from what it has, so no schedule is switched on for it.
  //
  // Both weekly defaults land on Saturday (DAY_KEYS index 6): a full backup
  // is the heaviest run a job does, and the weekend is when it has the estate
  // to itself. The active full is monthly out of the box, so its day only
  // takes effect once the operator switches it to weekly — it is kept in step
  // with the synthetic one so neither picker opens on a different day.
  const activeDefaults: FullScheduleDefaults = {
    on: false,
    frequency: "monthly",
    atTime,
    daysOfWeek: [FULL_BACKUP_DEFAULT_DAY],
    dayOfMonth: 1,
    timezone,
  };
  const syntheticDefaults: FullScheduleDefaults = {
    on: !job,
    frequency: "weekly",
    atTime,
    daysOfWeek: [FULL_BACKUP_DEFAULT_DAY],
    dayOfMonth: 1,
    timezone,
  };
  if (job) {
    return {
      name: job.name,
      preset: job.manual ? "manual" : scheduleToPreset(job.schedule),
      atTime,
      timezone,
      daysOfWeek: job.schedule.daysOfWeek?.length ? [...job.schedule.daysOfWeek] : [0],
      keepDays: job.retention.keepDays,
      minFulls: job.retention.minFulls ?? 0,
      activeFull: fullScheduleForm(job.activeFullSchedule, activeDefaults),
      syntheticFull: fullScheduleForm(job.syntheticFullSchedule, syntheticDefaults),
      repositoryId: job.repositoryId,
      options: { ...job.options },
      gfsWeekly: job.retention.gfs?.weekly ?? 0,
      gfsMonthly: job.retention.gfs?.monthly ?? 0,
      gfsYearly: job.retention.gfs?.yearly ?? 0,
      gfsEnabled: job.retention.gfs?.enabled ?? true,
      ...replicationFields,
      ...copyFields,
    };
  }
  return {
    // Left blank — create mode shows the default name (see `autoName` below)
    // until the user types one of their own.
    name: "",
    preset: "daily",
    atTime,
    timezone,
    daysOfWeek: [0],
    keepDays: 14,
    minFulls: 0,
    activeFull: activeDefaults,
    syntheticFull: syntheticDefaults,
    // A copy job's destination is picked, never assumed: it has to differ
    // from every source, and none are picked yet. A backup job starts on
    // the default repository ("Set as default" on the Repositories page).
    repositoryId: defaultRepositoryId,
    options: { appAware: true, encryption: false, compression: 3, dedup: true, onQuiesceFailure: "fail" },
    gfsWeekly: 0,
    gfsMonthly: 0,
    gfsYearly: 0,
    // On, like the appliance's own default: a job that later gets GFS counts
    // should start archiving, not sit silently suspended.
    gfsEnabled: true,
    ...replicationFields,
    ...copyFields,
  };
}

/** The GFS counts to send; none set is no GFS policy. */
export function gfsOf(form: FormState): Retention["gfs"] {
  return form.gfsWeekly || form.gfsMonthly || form.gfsYearly
    ? { weekly: form.gfsWeekly, monthly: form.gfsMonthly, yearly: form.gfsYearly, enabled: form.gfsEnabled }
    : undefined;
}

/**
 * What to send for one full schedule. undefined leaves the job's schedule as
 * it is.
 *
 * "Off" has one spelling, on create and on edit alike: the schedule as the
 * form holds it, with `enabled: false`, so the job keeps the settings behind
 * the switch. On edit, only a schedule that changed is sent, since the
 * appliance recalculates the next run of every schedule it receives; one the
 * job never had stays absent.
 */
function fullScheduleInput(f: FullScheduleForm, stored: FullBackupSchedule | null | undefined, edit: boolean) {
  const desired = toFullSchedule(f, f.on);
  if (!edit) return desired;
  if (!f.on && !stored) return undefined;
  return fullScheduleKey(desired) === fullScheduleKey(stored) ? undefined : desired;
}

/** What a save sends besides the form's own fields. */
export interface FormExtras {
  kind: JobTypeChoice;
  /** The job being edited, as the form opened with it. */
  job?: BackupJob;
  name: string;
  /** Backup jobs: the VMs selected. */
  scope: ScopeVm[];
  /** Copy jobs: the VMs picked, by ID. */
  copiedVmIds: string[];
  /** Absent until somebody picks one: the server's default follows the
   *  platform of the VMs. */
  quiesceFailure?: QuiesceFailureAction;
  /** Absent unless the operator entered one: a job's stored key then stays. */
  encryptionKey?: string;
  /** Whether Proxmox VE VMs are in scope. Their policy goes only with them, so
   *  one set and then left behind by a change of scope never reaches another
   *  platform's job. */
  proxmox: boolean;
  copy?: BackupCopySettings;
  replication?: ReplicationInput;
  replicationRepositoryId?: string;
}

type JobSettings = Pick<
  CreateJobInput,
  | "name"
  | "vmIds"
  | "environmentId"
  | "repositoryId"
  | "activeFullSchedule"
  | "syntheticFullSchedule"
  | "retention"
  | "options"
  | "copy"
  | "replication"
>;

/** The settings of the job the form describes, but for its regular schedule. */
export function jobSettings(form: FormState, extras: FormExtras): JobSettings {
  const { kind, job, scope } = extras;
  const environmentIds = new Set(scope.map((vm) => vm.environmentId));
  const settings: JobSettings = {
    name: extras.name,
    // A copy job that copies every VM of its sources names none; a replication
    // job's VM is its source job's.
    vmIds:
      kind === "backup"
        ? scope.map((vm) => vm.id)
        : kind === "backup-copy"
          ? form.copyAllVms
            ? []
            : extras.copiedVmIds
          : extras.replication?.sourceVmId
            ? [extras.replication.sourceVmId]
            : [],
    // A replication job reads the repository its source point is in; the
    // appliance reports that one as the job's.
    repositoryId: kind === "replication" ? (extras.replicationRepositoryId ?? "") : form.repositoryId,
    // A replication job keeps no backups of its own, so no full backups and no
    // long-term ones.
    retention:
      kind === "replication"
        ? { keepDays: form.keepDays }
        : { keepDays: form.keepDays, gfs: gfsOf(form), minFulls: form.minFulls },
    options: {
      ...form.options,
      onQuiesceFailure: extras.quiesceFailure,
      ...(extras.encryptionKey ? { encryptionKey: extras.encryptionKey } : {}),
      ...(extras.proxmox ? {} : { pveUnchangedStoppedVm: undefined, pveBandwidthLimit: undefined }),
    },
  };
  if (kind === "backup" && environmentIds.size === 1) settings.environmentId = [...environmentIds][0];
  if (kind === "backup-copy") settings.copy = extras.copy;
  if (kind === "replication") settings.replication = extras.replication;
  if (kind !== "replication") {
    // Absent rather than undefined when unchanged: the demo world spreads the
    // patch over the job.
    const active = fullScheduleInput(form.activeFull, job?.activeFullSchedule, !!job);
    const synthetic = fullScheduleInput(form.syntheticFull, job?.syntheticFullSchedule, !!job);
    if (active !== undefined) settings.activeFullSchedule = active;
    if (synthetic !== undefined) settings.syntheticFullSchedule = synthetic;
  }
  return settings;
}

/**
 * What saving an edited job sends to the store, which sends the server only
 * what differs from `extras.job`. A backup job without a regular schedule has
 * `manual` for it: one that stays so sends none, one made so loses its
 * schedule, and one that gets a schedule back sends it (ABR-596).
 */
export function jobPatch(form: FormState, extras: FormExtras & { job: BackupJob }): JobPatch {
  const { kind, job } = extras;
  const schedule = presetToSchedule(form, job.schedule);
  const manual = kind === "backup" && form.preset === "manual";
  return {
    ...jobSettings(form, extras),
    ...(manual ? (job.manual ? {} : { manual: true }) : job.manual ? { schedule, manual: false } : { schedule }),
  };
}

/** A copy job's settings as the job will hold them. Names ride along for the
 *  summary and the demo world; the appliance takes the ids. */
export function copySettingsOf(
  form: FormState,
  jobs: readonly BackupJob[],
  repositories: readonly { id: string; name: string }[],
): BackupCopySettings {
  const named = (list: readonly { id: string; name: string }[], id: string) => ({
    id,
    name: list.find((item) => item.id === id)?.name ?? id,
  });
  const periodic = form.copyMode === "periodic";
  const follows = periodic && jobs.some((j) => j.id === form.runAfterJobId);
  return {
    mode: form.copyMode,
    sourceJobs: form.sourceJobIds.map((id) => named(jobs, id)),
    sourceRepositories: form.sourceRepositoryIds.map((id) => named(repositories, id)),
    runAfterJob: follows ? named(jobs, form.runAfterJobId) : null,
    retry: { count: form.retryCount, intervalMinutes: form.retryIntervalMinutes },
    window: form.copyWindowOn ? form.copyWindow : [],
    scheduled: periodic && form.copyScheduled,
  };
}
