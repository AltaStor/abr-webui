// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import {
  CopyPlus,
  DatabaseBackup,
  HardDriveDownload,
  ServerCog,
  Cluster,
  type LucideIcon,
} from "@/lib/icons";
import type {
  AccentKey,
  BackupJob,
  CopyWindowRule,
  FullBackupSchedule,
  JobType,
  ReplicationSettings,
  Retention,
  Schedule,
  Session,
} from "@/types";
import type { RunOutcome } from "@/store/world.types";
import i18n from "@/i18n";
import { WEEK_ORDER } from "@/lib/backup-copy";
import { displayPreferences, formatWallClock, isDisplayZone, scheduleZoneName } from "@/lib/time";
import { scheduleTimeLabel, type ScheduleDays } from "@/lib/schedule";

/**
 * Whether a job has a run in flight: the appliance counts an active session
 * for it, its last run is still going, or one of its sessions is queued or
 * running and not finished. Any one is enough — they arrive on different polls,
 * and the job's own page reads "Last run: Running" from the second.
 *
 * The appliance refuses to delete such a job (409 job_has_active_sessions), so
 * every Delete — row menu, bulk bar, job header and the confirmation itself —
 * is disabled while this holds.
 */
export function jobHasActiveRun(job: BackupJob, sessions: readonly Session[]): boolean {
  return (
    job.state === "running" ||
    job.lastStatus === "running" ||
    sessions.some((s) => s.jobId === job.id && !s.finishedAt && (s.status === "running" || s.status === "queued"))
  );
}

/** Why a job did not start: the server's reason, else what the console knows. */
export function runRefusedReason(job: Pick<BackupJob, "state" | "type">, run: RunOutcome): string {
  if (run.message) return run.message;
  if (job.state === "disabled") return i18n.t("jobs:toast.runRefusedDisabledDesc");
  // A copy job starts a session per VM its sources hold restore points of.
  return i18n.t(job.type === "backup-copy" ? "jobs:toast.copyNothingStarted" : "jobs:toast.runRefusedDesc");
}

/** Why jobs of a selection did not start: each reason once, after the jobs it
 *  is about, and for a long selection the first of them. */
export function runsRefusedReason(refused: { job: Pick<BackupJob, "name" | "state" | "type">; run: RunOutcome }[]): string {
  const shown = refused.slice(0, 5);
  const byReason = new Map<string, string[]>();
  for (const { job, run } of shown) {
    const reason = runRefusedReason(job, run);
    byReason.set(reason, [...(byReason.get(reason) ?? []), job.name]);
  }
  const lines = [...byReason].map(([reason, names]) => `${names.join(", ")}: ${reason}`);
  if (refused.length > shown.length)
    lines.push(i18n.t("jobs:toast.bulkMoreRefused", { count: refused.length - shown.length }));
  return lines.join("\n");
}

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Short day label ("Sun".."Sat"), resolved through i18next. */
function dayShortLabel(day: number): string {
  return i18n.t(`jobs:days.short.${DAY_KEYS[day] ?? "sun"}`);
}

/**
 * A wall-clock schedule's label: "Daily · 22:00", "Weekly · Sat 22:00";
 * "Daily · 22:00 UTC" for a schedule on a zone other than server time. See
 * doc/TimeZones.md.
 */
function zonedLabel(
  key: "jobs:schedule.daily" | "jobs:schedule.weekly" | "jobs:schedule.monthly",
  atTime: string,
  zone: string | undefined,
  days: ScheduleDays,
): string {
  const params = { day: days.daysOfWeek?.map(dayShortLabel).join(", ") ?? days.dayOfMonth, time: scheduleTimeLabel(atTime, zone) };
  return i18n.t(key, params);
}

/** A cron schedule names its zone when that is not server time: the
 *  expression is read on that clock. */
function cronLabel(cron: string, zone: string | undefined): string {
  return i18n.t("jobs:schedule.customCron", { cron: zone && !isDisplayZone(zone) ? `${cron} (${scheduleZoneName(zone)})` : cron });
}

/**
 * Friendly, plain-spoken schedule label.
 * "Daily · 22:00", "Daily · 22:00 UTC" (off server time), "Every 1h",
 * "Weekly · Sun 01:00 Europe/Berlin", "Disabled".
 */
export function scheduleLabel(schedule: Schedule, disabled = false): string {
  if (disabled) return i18n.t("jobs:schedule.disabled");
  switch (schedule.frequency) {
    case "hourly": {
      const n = schedule.everyHours ?? 1;
      return i18n.t("jobs:schedule.hourly", { count: n });
    }
    case "periodic":
      return i18n.t("jobs:schedule.everyMinutes", { count: schedule.everyMinutes ?? 60 });
    case "monthly":
      return zonedLabel("jobs:schedule.monthly", schedule.atTime ?? "00:00", schedule.timezone, {
        dayOfMonth: schedule.dayOfMonth ?? 1,
      });
    case "weekly": {
      const days = [...(schedule.daysOfWeek ?? [])].sort((a, b) => a - b);
      const time = schedule.atTime ?? "01:00";
      // Every day the operator picked, not just the first: the schedule card
      // takes a list now, and showing one of three days back to them would be
      // a summary of a schedule they didn't set.
      return days.length
        ? zonedLabel("jobs:schedule.weekly", time, schedule.timezone, { daysOfWeek: days })
        : i18n.t("jobs:schedule.weeklyNoDay");
    }
    case "custom":
      return schedule.cron ? cronLabel(schedule.cron, schedule.timezone) : i18n.t("jobs:schedule.custom");
    case "daily":
    default:
      return zonedLabel("jobs:schedule.daily", schedule.atTime ?? "22:00", schedule.timezone, {});
  }
}

/**
 * When a job runs, as one label. A backup job's is its schedule's; a backup
 * copy job may also run after another job, by hand only, or after every
 * backup of its sources, and its `schedule` says nothing about those. A
 * replication job runs on its schedule, after its source backup, both, or
 * only when started by hand.
 */
export function jobScheduleLabel(
  job: Pick<BackupJob, "schedule" | "state" | "copy" | "manual" | "configBackup" | "inventoryBackup"> &
    Partial<Pick<BackupJob, "activeFullSchedule" | "syntheticFullSchedule">> & {
    replication?: Pick<ReplicationSettings, "scheduled" | "runAfterSource" | "sourceJob">;
  },
): string {
  const disabled = job.state === "disabled";
  // A backup job without a regular schedule (ABR-596). Its full backups can
  // still have one, and then it does run without being started (ABR-1055).
  if (job.manual && !disabled) {
    const fulls = job.activeFullSchedule?.enabled || job.syntheticFullSchedule?.enabled;
    return i18n.t(fulls ? "jobs:schedule.manualWithFulls" : "jobs:schedule.manual");
  }
  // Monthly and every few minutes are only told by its own settings.
  if (job.configBackup?.schedule && !disabled) return fullSchedulePattern(job.configBackup.schedule);
  if (job.inventoryBackup?.schedule && !disabled) return fullSchedulePattern(job.inventoryBackup.schedule);
  const repl = job.replication;
  if (repl && !disabled) {
    const after = repl.runAfterSource
      ? i18n.t("jobs:repl.when.afterSource", { job: repl.sourceJob?.name ?? i18n.t("jobs:repl.when.sourceJob") })
      : null;
    if (!repl.scheduled) return after ?? i18n.t("jobs:repl.when.manual");
    return after ? `${scheduleLabel(job.schedule)} · ${after}` : scheduleLabel(job.schedule);
  }
  const copy = job.copy;
  if (!copy || disabled) return scheduleLabel(job.schedule, disabled);
  if (copy.mode === "immediate") return i18n.t("jobs:copy.when.immediate");
  const after = copy.runAfterJob ? i18n.t("jobs:copy.when.afterJob", { job: copy.runAfterJob.name }) : null;
  if (!copy.scheduled) return after ?? i18n.t("jobs:copy.when.manual");
  return after ? `${scheduleLabel(job.schedule)} · ${after}` : scheduleLabel(job.schedule);
}

/** "Periodic" / "Immediate". */
export function copyModeLabel(mode: "periodic" | "immediate"): string {
  return i18n.t(`jobs:copy.mode.${mode}`);
}

/** A rule's days, Monday first as the appliance orders them, or "Every day". */
function windowDaysLabel(days: number[]): string {
  if (days.length === 7) return i18n.t("jobs:copy.window.everyDay");
  return WEEK_ORDER.filter((d) => days.includes(d)).map(dayShortLabel).join(", ");
}

/** A copy window's end in the user's time format. An end of 00:00 is the end
 *  of the day it is, so it reads 24:00 on a 24-hour clock. */
export function windowEndLabel(end: string): string {
  return end === "00:00" && displayPreferences().timeFormat === "24h" ? "24:00" : formatWallClock(end);
}

/** "Mon, Tue 22:00–06:00" for one rule, in the user's time format. */
export function copyWindowRuleLabel(rule: CopyWindowRule): string {
  return i18n.t("jobs:copy.window.rule", {
    days: windowDaysLabel(rule.daysOfWeek),
    start: formatWallClock(rule.start),
    end: windowEndLabel(rule.end),
  });
}

/** Every rule of a copy window: "Mon, Tue 22:00–06:00; Sat, Sun 00:00–24:00",
 *  or "Any time"; with the zone they are read in when that is not server
 *  time ("… (Europe/Berlin)"). */
export function copyWindowLabel(rules: CopyWindowRule[]): string {
  if (!rules.length) return i18n.t("jobs:copy.window.anyTime");
  const zones = [...new Set(rules.map((r) => scheduleZoneName(r.timezone)))];
  const list = rules.map(copyWindowRuleLabel).join("; ");
  return zones.length === 1 && rules[0].timezone && !isDisplayZone(rules[0].timezone) ? `${list} (${zones[0]})` : list;
}

/**
 * Label for an active/synthetic full schedule: "Weekly · Sun, Wed 22:00",
 * "Monthly · day 1 02:00", or "Off".
 *
 * A schedule that is switched off reads "Off" and not "<pattern> (suspended)",
 * because every job now stores one whether or not anyone configured it — "off"
 * is one shape on the wire (see `fullScheduleInput`) — and quoting the pattern
 * of a disabled schedule would announce a monthly full backup the operator
 * never picked. What a switched-off schedule would resume with belongs in the
 * editor, where its fields are, and that is where it is shown.
 */
export function fullScheduleLabel(schedule: FullBackupSchedule | null | undefined): string {
  if (!schedule || !schedule.enabled) return i18n.t("jobs:fullSchedule.off");
  return fullSchedulePattern(schedule);
}

function fullSchedulePattern(schedule: FullBackupSchedule): string {
  const time = schedule.atTime ?? "00:00";
  switch (schedule.frequency) {
    case "weekly": {
      const days = [...(schedule.daysOfWeek ?? [])].sort((a, b) => a - b);
      // A weekly schedule with no day is not a schedule the appliance would
      // accept, and printing "Weekly · 03:30" made an unsaveable form read like
      // a finished one.
      return days.length
        ? zonedLabel("jobs:schedule.weekly", time, schedule.timezone, { daysOfWeek: days })
        : i18n.t("jobs:schedule.weeklyNoDay");
    }
    case "monthly":
      return zonedLabel("jobs:schedule.monthly", time, schedule.timezone, { dayOfMonth: schedule.dayOfMonth ?? 1 });
    case "periodic": {
      const minutes = schedule.everyMinutes ?? 60;
      return minutes % 60 === 0
        ? i18n.t("jobs:schedule.hourly", { count: minutes / 60 })
        : i18n.t("jobs:schedule.everyMinutes", { count: minutes });
    }
    case "cron":
      return schedule.cron ? cronLabel(schedule.cron, schedule.timezone) : i18n.t("jobs:schedule.custom");
    case "daily":
    default:
      return zonedLabel("jobs:schedule.daily", time, schedule.timezone, {});
  }
}

/** Friendly retention label: "14 days" (+ GFS tail when present). */
export function retentionLabel(retention: Retention): string {
  const label = daysAndGfsLabel(retention);
  const minFulls = retention.minFulls ?? 0;
  return minFulls > 0 ? i18n.t("jobs:retention.minFulls", { base: label, count: minFulls }) : label;
}

function daysAndGfsLabel(retention: Retention): string {
  const base = i18n.t("jobs:retention.days", { count: retention.keepDays });
  if (!retention.gfs) return base;
  const { weekly, monthly, yearly, enabled } = retention.gfs;
  const parts: string[] = [];
  if (weekly) parts.push(`${weekly}w`);
  if (monthly) parts.push(`${monthly}m`);
  if (yearly) parts.push(`${yearly}y`);
  if (!parts.length) return base;
  // A suspended policy keeps its counts but marks nothing, so quoting the tail
  // unqualified would promise archival copies that aren't being made.
  return enabled === false
    ? i18n.t("jobs:retention.withGfsSuspended", { base, tail: parts.join(" / ") })
    : i18n.t("jobs:retention.withGfs", { base, tail: parts.join(" / ") });
}

/**
 * The compression level a measured throughput figure is assumed to have been
 * produced at — the appliance's own default (DEFAULT_COMPRESSION_LEVEL in
 * vcenter_backup.py). Runs at other levels are scaled relative to this.
 */
export const BASELINE_COMPRESSION_LEVEL = 3;

/**
 * How fast the data mover runs at zstd level `level`, relative to the baseline
 * level above. Compression is CPU-bound and the mover compresses inline, so the
 * level is a real throughput lever: level 0 (store) keeps up with the disk,
 * while level 9 costs several times the CPU per block and throttles the whole
 * pipeline behind it.
 *
 * The curve is the shape of zstd's own published compression-speed table (each
 * step up costs progressively more, steeply so past level 6), normalised so the
 * baseline level is exactly 1.0. It is deliberately a rough model: it exists to
 * make the estimate MOVE in the right direction and by a believable magnitude
 * when the operator drags the slider, not to promise a wall-clock guarantee.
 */
const COMPRESSION_SPEED: readonly number[] = [
  1.75, // 0 — store only, no compression cost
  1.55, // 1
  1.25, // 2
  1.0, // 3 — baseline
  0.85, // 4
  0.7, // 5
  0.55, // 6
  0.4, // 7
  0.28, // 8
  0.2, // 9 — smallest output, several times the CPU per block
];

/** Throughput multiplier for a zstd level, relative to the baseline level. */
export function compressionSpeedFactor(level: number): number {
  const clamped = Math.min(COMPRESSION_SPEED.length - 1, Math.max(0, Math.round(level)));
  return COMPRESSION_SPEED[clamped];
}

/** Map a job accent to its token-backed hsl() string. */
export function accentColor(accent: AccentKey): string {
  switch (accent) {
    case "emerald":
      return "hsl(var(--primary))";
    case "cyan":
      return "hsl(var(--immutable))";
    case "blue":
      return "hsl(var(--info))";
    case "violet":
      return "hsl(var(--chart-5))";
    case "amber":
      return "hsl(var(--warning))";
    default:
      return "hsl(var(--primary))";
  }
}

export interface JobTypeMeta {
  label: string;
  icon: LucideIcon;
}

/** Human label + icon for a job type. */
export function jobTypeMeta(type: JobType): JobTypeMeta {
  switch (type) {
    case "replication":
      return { label: i18n.t("jobs:type.replication"), icon: CopyPlus };
    case "backup-copy":
      return { label: i18n.t("jobs:type.backupCopy"), icon: HardDriveDownload };
    case "config-backup":
      return { label: i18n.t("jobs:type.configBackup"), icon: ServerCog };
    case "inventory-backup":
      return { label: i18n.t("jobs:type.inventoryBackup"), icon: Cluster };
    case "backup":
    default:
      return { label: i18n.t("jobs:type.backup"), icon: DatabaseBackup };
  }
}

/** Cycle accents so created jobs get a varied dot color. */
export const ACCENT_CYCLE: AccentKey[] = ["emerald", "cyan", "blue", "violet", "amber"];

export function pickAccent(seed: number): AccentKey {
  return ACCENT_CYCLE[seed % ACCENT_CYCLE.length];
}

/**
 * First free name in the "New job", "New job 2", "New job 3", … series. The
 * suffix is " 2" rather than " (2)" because parentheses are not allowed in a job name.
 * `taken` is finite, so a free slot always exists within this range.
 */
export function uniqueJobName(base: string, taken: Set<string>): string {
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n <= taken.size + 2; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}
