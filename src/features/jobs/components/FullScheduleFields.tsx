// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The fields that edit a schedule with a frequency of its own (a full
 * backup's, a config-backup job's). */
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "@/lib/icons";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TimeField } from "@/components/ui/time-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isDisplayZone, scheduleZoneName } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { FullBackupSchedule } from "@/types";
import { DAY_KEYS, toFullSchedule, type FullScheduleForm } from "../full-schedule";
import { fullScheduleLabel } from "../lib";

const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, i) => i + 1);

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
