// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type {
  ActivityPoint,
  DashboardSummary,
  ProtectionStatus,
  Session,
  VM,
} from "@/types";
import type { World } from "@/mock/seed";
import type { WorldList, WorldState } from "@/store/world.types";
import { instantAt, displayTimeZone, wallTime } from "@/lib/time";
import { hasOutcome } from "@/lib/status";
import { storageTotals } from "@/lib/storageTotals";

const DAY = 86_400_000;

/** Bucket sessions into the last `days` days for the activity timeline: the
 *  display zone's calendar days, which is what the chart labels them as. */
function buildActivityTimeline(sessions: Session[], days = 14): ActivityPoint[] {
  const zone = displayTimeZone();
  const today = wallTime(Date.now(), zone);
  const midnight = (daysBack: number) => {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - daysBack));
    return instantAt({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: 0, minute: 0 }, zone);
  };
  const buckets: ActivityPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = midnight(i);
    const dayEnd = midnight(i - 1).getTime();
    const inDay = sessions.filter((s) => {
      const t = new Date(s.finishedAt ?? s.startedAt).getTime();
      return t >= dayStart.getTime() && t < dayEnd;
    });
    buckets.push({
      date: dayStart.toISOString(),
      success: inDay.filter((s) => s.status === "success").length,
      warning: inDay.filter((s) => s.status === "warning").length,
      failed: inDay.filter((s) => s.status === "failed").length,
    });
  }
  return buckets;
}

/** Whether these lists have been read: only then is something that is not in
 *  them not there. Until then a page goes on loading. */
export const hasRead =
  (...lists: WorldList[]) =>
  (s: Pick<WorldState, "ready" | "failedReads">): boolean =>
    s.ready && !s.failedReads.some((read) => read.neverRead && lists.includes(read.list));

export function countByProtection(vms: VM[]): Record<ProtectionStatus, number> {
  return {
    protected: vms.filter((v) => v.protection === "protected").length,
    warning: vms.filter((v) => v.protection === "warning").length,
    unprotected: vms.filter((v) => v.protection === "unprotected").length,
    unknown: vms.filter((v) => v.protection === "unknown").length,
  };
}

/**
 * Dashboard figures, computed over the run history the store is holding.
 *
 * That is the newest page plus whatever "Load older runs" has pulled in — not
 * necessarily every session the appliance has (see api.http SESSION_PAGE_SIZE;
 * the full list was a ~1.8 MB response refetched every 2.5 s). On an appliance
 * quiet enough that a page covers the last 14 days these are exact. On a busier
 * one the 24 h rate and the timeline describe the window that is loaded, so the
 * older end of the 14-day chart can undercount. Making them exact regardless
 * wants the appliance to aggregate server-side rather than the console to pull
 * the archive back over the wire.
 */
export function computeDashboardSummary(world: World): DashboardSummary {
  const { vms, sessions, repositories, threats, restorePoints } = world;
  const counts = countByProtection(vms);
  const totalVms = vms.length;

  // A stopped run is no verdict on the job either way, so like a running one
  // it stays out of the rate (ABR-543).
  const last24h = sessions.filter(
    (s) =>
      hasOutcome(s.status) &&
      Date.now() - new Date(s.finishedAt ?? s.startedAt).getTime() < DAY,
  );
  const success24h = last24h.filter((s) => s.status === "success").length;
  const failed24h = last24h.filter((s) => s.status === "failed").length;

  // Each volume once: repositories on one disk report that disk each.
  const { capacityGB, usedGB } = storageTotals(repositories);

  return {
    totalVms,
    protectedVms: counts.protected,
    warningVms: counts.warning,
    unprotectedVms: counts.unprotected,
    protectionCoverage: counts.unknown > 0 ? null : totalVms ? (counts.protected / totalVms) * 100 : 0,
    // No sessions in the window means there is nothing to measure — null (not
    // a vacuous 100%), so the KPI renders "—" instead of a false-green rate.
    successRate24h: last24h.length ? (success24h / last24h.length) * 100 : null,
    sessions24h: last24h.length,
    failed24h,
    totalRestorePoints: restorePoints.length,
    capacityGB,
    usedGB,
    activeThreats: threats.filter((t) => t.status === "active" || t.status === "investigating").length,
    dataProtectedGB: vms.filter((v) => v.protection === "protected").reduce((a, v) => a + v.usedGB, 0),
    activityTimeline: buildActivityTimeline(sessions),
  };
}

export function jobSuccessSeries(statuses: string[]): number[] {
  // Map status history to a 0..1 health series for sparklines.
  return statuses.map((s) => (s === "success" ? 1 : s === "warning" ? 0.55 : s === "running" ? 0.8 : 0.15));
}
