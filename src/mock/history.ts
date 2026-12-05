// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The demo world's `/system/history` (ABR-701/702): the session and audit
 * history limits, held in memory, with the demo's own sessions and a sample
 * audit log to count. It answers as the appliance does, refusals included,
 * but removes nothing: the demo's history is generated whole.
 */

import { ApiError } from "@/services/api.http";
import type {
  HistoryLimits,
  HistoryLimitsPatch,
  HistorySettings,
  HistoryUpdateResult,
  Session,
} from "@/types";

/** The appliance's defaults and ranges (`history_retention.DEFAULTS`/`RANGES`). */
export const HISTORY_DEFAULTS: HistoryLimits = {
  sessionDays: 90,
  sessionCount: 10_000,
  auditDays: 365,
  auditCount: 500_000,
};
export const HISTORY_RANGES: Record<keyof HistoryLimits, readonly [number, number]> = {
  sessionDays: [7, 3650],
  sessionCount: [1_000, 100_000],
  auditDays: [30, 3650],
  auditCount: [10_000, 10_000_000],
};
const WIRE: Record<keyof HistoryLimits, string> = {
  sessionDays: "session_days",
  sessionCount: "session_count",
  auditDays: "audit_days",
  auditCount: "audit_count",
};

const DAY_MS = 86_400_000;
/** The sample audit log: this many records, spread evenly back to its oldest. */
const AUDIT_RECORDS = 48_213;
const AUDIT_AGE_DAYS = 340;

function refuse(message: string, fields: Partial<Record<keyof HistoryLimits, number>>): ApiError {
  const details = Object.fromEntries(Object.entries(fields).map(([key, value]) => [WIRE[key as keyof HistoryLimits], value]));
  return new ApiError(422, { error: { code: "invalid_history_settings", message, details: { fields: details } } });
}

/** Records removed from the old end by an age limit and a count limit together:
 *  both take the oldest first, so the larger of the two. */
function removed(ages: number[], days: number, count: number): number {
  const byAge = days ? ages.filter((age) => age > days).length : 0;
  const byCount = count ? Math.max(0, ages.length - count) : 0;
  return Math.max(byAge, byCount);
}

export function createSimHistory() {
  let limits: HistoryLimits = { ...HISTORY_DEFAULTS };
  let isDefault = true;
  let updatedAt: string | null = null;
  const lastSweepAt = new Date(Date.now() - 25 * 60_000).toISOString();

  const sessionAges = (sessions: Session[], now: number): number[] =>
    sessions
      .filter((s) => s.status !== "running" && s.status !== "queued")
      .map((s) => (now - new Date(s.finishedAt ?? s.startedAt).getTime()) / DAY_MS);

  const auditAges = (): number[] => {
    const ages: number[] = [];
    for (let i = 0; i < AUDIT_RECORDS; i++) ages.push((AUDIT_AGE_DAYS * i) / AUDIT_RECORDS);
    return ages;
  };

  const view = (sessions: Session[], values: HistoryLimits = limits): HistorySettings => {
    const now = Date.now();
    const oldestSession = sessions.reduce<string | null>(
      (oldest, s) => (oldest === null || s.startedAt < oldest ? s.startedAt : oldest),
      null,
    );
    return {
      ...values,
      defaults: { ...HISTORY_DEFAULTS },
      isDefault,
      updatedAt,
      updatedBy: updatedAt ? "admin" : null,
      sessions: { records: sessions.length, oldestAt: oldestSession, lastSweepAt, lastRemoved: 0 },
      audit: {
        records: AUDIT_RECORDS,
        oldestAt: new Date(now - AUDIT_AGE_DAYS * DAY_MS).toISOString(),
        lastSweepAt,
        lastRemoved: 112,
      },
    };
  };

  const validated = (patch: HistoryLimitsPatch): HistoryLimits | ApiError => {
    if ("useDefaults" in patch) return { ...HISTORY_DEFAULTS };
    const values = { ...limits };
    for (const key of Object.keys(WIRE) as (keyof HistoryLimits)[]) {
      const value = patch[key];
      if (value === undefined) continue;
      const [low, high] = HISTORY_RANGES[key];
      if (!Number.isInteger(value) || (value !== 0 && (value < low || value > high)))
        return refuse(
          `${WIRE[key]} must be 0 or a whole number from ${low.toLocaleString("en")} to ${high.toLocaleString("en")}`,
          { [key]: value },
        );
      values[key] = value;
    }
    if (!values.sessionDays && !values.sessionCount)
      return refuse(
        "session_days and session_count cannot both be 0: sessions are kept in the server's memory, so one of the two limits must stay on",
        { sessionDays: 0, sessionCount: 0 },
      );
    return values;
  };

  const update = (patch: HistoryLimitsPatch, sessions: Session[], dryRun: boolean): Promise<HistoryUpdateResult> => {
    const values = validated(patch);
    if (values instanceof ApiError) return Promise.reject(values);
    const now = Date.now();
    const toRemove = {
      sessions: removed(sessionAges(sessions, now), values.sessionDays, values.sessionCount),
      audit: removed(auditAges(), values.auditDays, values.auditCount),
    };
    if (!dryRun) {
      limits = values;
      isDefault = "useDefaults" in patch;
      updatedAt = new Date(now).toISOString();
    }
    return Promise.resolve({ settings: view(sessions, values), toRemove });
  };

  return { view: (sessions: Session[]) => view(sessions), update };
}
