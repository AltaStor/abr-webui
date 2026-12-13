// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A schedule with a frequency of its own (a full backup's, a config-backup
 * job's) as a form holds it, and the fields that edit it. */
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "@/lib/icons";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TimeField } from "@/components/ui/time-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isDisplayZone, scheduleZoneName } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { FullBackupSchedule } from "@/types";
import { fullScheduleLabel } from "../lib";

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

const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, i) => i + 1);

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

/**
 * One full backup schedule: a switch, and while it is on, the pattern it runs
 * on. Daily, weekly and monthly can be edited. A periodic or cron schedule the
 * job already has (set from the CLI) is offered as its own choice, so saving
 * the job keeps it.
 */
export function FullScheduleEditor({
  id,
  title,
  hint,
  value,
  stored,
  onChange,
  note,
}: {
  id: string;
  title: string;
  hint: string;
  value: FullScheduleForm;
  /** The job's saved schedule, in edit mode. */
  stored?: FullBackupSchedule | null;
  onChange: (next: FullScheduleForm) => void;
  /** A warning shown under the editor while the schedule is on. */
  note?: string;
}) {
  const { t } = useTranslation("jobs");
  const update = (patch: Partial<FullScheduleForm>) => onChange({ ...value, ...patch });

  const custom =
    stored && (stored.frequency === "periodic" || stored.frequency === "cron") ? stored : undefined;
  const frequencies: { key: FullScheduleForm["frequency"]; label: string }[] = [
    { key: "daily", label: t("create.preset.daily") },
    { key: "weekly", label: t("create.preset.weekly") },
    { key: "monthly", label: t("create.full.monthly") },
    ...(custom ? [{ key: custom.frequency, label: fullScheduleLabel({ ...custom, enabled: true }) }] : []),
  ];
  const isCustom = value.frequency === "periodic" || value.frequency === "cron";

  // Off, with settings the job keeps: say that they are kept, and what they are.
  const offHint =
    !value.on && stored ? t("create.full.keptWhenOff", { schedule: fullScheduleLabel(toFullSchedule(value, true)) }) : hint;

  return (
    <div className="border border-border bg-muted/20">
      <label className="flex cursor-pointer items-start justify-between gap-3 p-3">
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          <span className="mt-0.5 block text-[11px] text-muted-foreground">{value.on ? hint : offHint}</span>
        </span>
        <Switch checked={value.on} onCheckedChange={(on) => update({ on })} aria-label={title} />
      </label>
      {value.on && (
        <div className="space-y-3 border-t border-border p-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={title}>
            {frequencies.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() =>
                  // Picking the custom choice again restores what the job came with.
                  update(
                    f.key === "periodic" || f.key === "cron"
                      ? { frequency: f.key, everyMinutes: custom?.everyMinutes, cron: custom?.cron }
                      : { frequency: f.key },
                  )
                }
                className={cn(
                  "border px-3 py-1 text-sm font-medium transition-colors",
                  value.frequency === f.key
                    ? "border-primary/40 bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
                aria-pressed={value.frequency === f.key}
              >
                {f.label}
              </button>
            ))}
          </div>

          {isCustom ? (
            <p className="text-[11px] text-muted-foreground">{t("create.full.customNote")}</p>
          ) : (
            <ScheduleWhenFields id={id} value={value} onChange={update} />
          )}

          {note && (
            <p className="flex items-start gap-1.5 text-[11px] text-warning-text">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              {note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * When a schedule on a daily, weekly or monthly pattern fires: its time, and
 * the days it needs, with what to know about them under the fields.
 */
export function ScheduleWhenFields({
  id,
  value,
  onChange,
  onMoveZone,
}: {
  id: string;
  value: FullScheduleForm;
  onChange: (patch: Partial<FullScheduleForm>) => void;
  /** Offered for a schedule on another zone: move it to server time. */
  onMoveZone?: () => void;
}) {
  const { t } = useTranslation("jobs");
  const toggleDay = (day: number) =>
    onChange({
      daysOfWeek: value.daysOfWeek.includes(day)
        ? value.daysOfWeek.filter((d) => d !== day)
        : [...value.daysOfWeek, day].sort((a, b) => a - b),
    });

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-time`}>{t("create.atTime")}</Label>
          <TimeField
            id={`${id}-time`}
            value={value.atTime}
            onChange={(v) => onChange({ atTime: v })}
            className="w-36"
          />
        </div>
        {value.frequency === "weekly" && (
          <div className="space-y-1.5">
            <Label>{t("create.full.onDays")}</Label>
            <div className="flex flex-wrap gap-1">
              {DAY_KEYS.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => toggleDay(i)}
                  className={cn(
                    "h-9 w-10 border font-display text-xs font-medium transition-colors",
                    value.daysOfWeek.includes(i)
                      ? "border-primary/40 bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                  aria-pressed={value.daysOfWeek.includes(i)}
                >
                  {t(`days.short.${d}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        {value.frequency === "monthly" && (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-day`}>{t("create.full.dayOfMonth")}</Label>
            <Select
              value={String(value.dayOfMonth)}
              onValueChange={(v) => onChange({ dayOfMonth: Number(v) })}
            >
              <SelectTrigger id={`${id}-day`} className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DAYS_OF_MONTH.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <OtherZoneNote zone={value.timezone} onMove={onMoveZone} />
      {value.frequency === "monthly" && value.dayOfMonth > 28 && (
        <p className="text-[11px] text-muted-foreground">
          {t("create.full.lastDayNote", { day: value.dayOfMonth })}
        </p>
      )}
    </>
  );
}

/**
 * Under a schedule read on a zone other than server time: says which, since
 * the form takes times on server time everywhere else. The job's own zone can
 * be moved to server time; a full schedule follows the job's.
 */
export function OtherZoneNote({ zone, onMove }: { zone: string | undefined; onMove?: () => void }) {
  const { t } = useTranslation("jobs");
  if (!zone || isDisplayZone(zone)) return null;
  return (
    <p className="text-[11px] text-muted-foreground" data-testid="other-zone-note">
      {t("create.zone.otherZone", { zone: scheduleZoneName(zone) })}{" "}
      {onMove && (
        <button type="button" className="font-medium text-primary hover:underline" onClick={onMove}>
          {t("create.zone.moveToServerTime")}
        </button>
      )}
    </p>
  );
}
