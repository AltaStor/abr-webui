// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A schedule with a frequency of its own (a full backup's, a config-backup
 * job's) as a form holds it. */
import type { FullBackupSchedule } from "@/types";

export const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Saturday, as an index into DAY_KEYS — the default day for both full backup
 *  schedules on a new job. */
export const FULL_BACKUP_DEFAULT_DAY = 6;

/**
 * The wizard's copy of one full backup schedule. `on` is the toggle. The other
 * fields are kept while it is off, so switching it back on restores them.
 */
export interface FullScheduleForm {
  on: boolean;
  frequency: FullBackupSchedule["frequency"];
  atTime: string;
  daysOfWeek: number[];
  dayOfMonth: number;
  /** Periodic/cron settings the job came with (CLI only), carried through. */
  everyMinutes?: number;
  cron?: string;
  timezone?: string;
}

export type FullScheduleDefaults = Pick<FullScheduleForm, "on" | "frequency" | "atTime" | "daysOfWeek" | "dayOfMonth" | "timezone">;

/** Seed the form from the job's stored schedule, or from `defaults` when it has none. */
export function fullScheduleForm(
  stored: FullBackupSchedule | null | undefined,
  defaults: FullScheduleDefaults,
): FullScheduleForm {
  if (!stored) return { ...defaults };
  return {
    on: stored.enabled,
    frequency: stored.frequency,
    atTime: stored.atTime ?? defaults.atTime,
    daysOfWeek: stored.daysOfWeek?.length ? stored.daysOfWeek : defaults.daysOfWeek,
    dayOfMonth: stored.dayOfMonth ?? defaults.dayOfMonth,
    everyMinutes: stored.everyMinutes,
    cron: stored.cron,
    timezone: stored.timezone,
  };
}

/** The schedule a form describes. Only the fields its frequency uses are kept,
 *  since the appliance refuses, for example, weekdays on a monthly schedule. */
export function toFullSchedule(f: FullScheduleForm, enabled: boolean): FullBackupSchedule {
  const base = { frequency: f.frequency, enabled, timezone: f.timezone };
  switch (f.frequency) {
    case "weekly":
      return {
        ...base,
        atTime: f.atTime,
        /* An empty day list survives only while the schedule is SWITCHED OFF —
         * switching it on blocks the save until a day is picked — and the
         * appliance refuses a weekly schedule with no weekday whatever its
         * `enabled` flag says. So the fallback applies to the disabled schedule
         * that goes on the wire, and never to the enabled one: substituting a
         * day there would print a day the operator never chose back at them in
         * the summary, which is precisely the thing the summary must not do. */
        daysOfWeek: f.daysOfWeek.length
          ? [...f.daysOfWeek].sort((a, b) => a - b)
          : enabled
            ? []
            : [FULL_BACKUP_DEFAULT_DAY],
      };
    case "monthly":
      return { ...base, atTime: f.atTime, dayOfMonth: f.dayOfMonth };
    case "periodic":
      return { ...base, everyMinutes: f.everyMinutes };
    case "cron":
      return { ...base, cron: f.cron };
    case "daily":
    default:
      return { ...base, atTime: f.atTime };
  }
}
