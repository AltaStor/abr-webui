// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { formatDistanceStrict } from "date-fns";
import { formatDate as formatCalendarDay, formatDateTime as formatTimeStamp } from "@/lib/time";
import { CLOCK_GRACE_MS, serverNow } from "@/lib/server-now";

/**
 * A NON-BREAKING space, used everywhere below between a number and its unit.
 *
 * A measurement is one token: "130 GB" broken across two lines reads as the
 * number 130 followed by an unrelated "GB", and in a narrow table column — the
 * VM size and backup size columns on Inventory, especially — that is exactly
 * where a plain space lets the browser break it. Nothing here is ever parsed
 * back, so the character is free to be the right one.
 */
const NBSP = "\u00a0";

/**
 * Bytes in a GB of every `…GB` field and of every size the console shows:
 * 1024³, as the hypervisors count a disk, so that a 100 GB disk there is
 * 100 GB here. All conversions go through this one number.
 */
export const BYTES_PER_GB = 1024 ** 3;

/** Format a GB value into a human storage string (KB/MB/GB/TB/PB). Sub-MB
 * values fall through to KB so a heavily-deduped incremental (a few hundred KB
 * stored) reads as e.g. "244 KB" rather than a misleading "0 MB". */
export function formatStorage(gb: number, digits = 1): string {
  if (gb <= 0) return `0${NBSP}MB`;
  const mb = gb * 1024;
  if (mb < 1) return `${(mb * 1024).toFixed(0)}${NBSP}KB`;
  if (gb < 1) return `${mb.toFixed(mb < 10 ? 1 : 0)}${NBSP}MB`;
  if (gb < 1024) return `${trimZero(gb.toFixed(digits))}${NBSP}GB`;
  if (gb < 1024 * 1024) return `${trimZero((gb / 1024).toFixed(digits))}${NBSP}TB`;
  return `${trimZero((gb / 1024 / 1024).toFixed(digits))}${NBSP}PB`;
}

/**
 * Display name for a restore run. A restore has no backing job (the appliance
 * never creates one), so the Activity feed's RUN column would otherwise show
 * the "—" placeholder for every restore. Naming it after the VM it produces
 * makes restores identifiable in the feed without opening the log.
 *
 * Shared by the API mapper and the live store so both spell it identically —
 * a session named one way on first fetch and another on the next poll would
 * flicker in the feed.
 */
export function restoreRunName(vmName: string | undefined | null): string {
  const name = (vmName ?? "").trim();
  return name ? `Restore · ${name}` : "Restore";
}

/** Display name for a verification run — same problem and same shape as
 *  `restoreRunName`: an integrity check runs against a stored chain, not a job,
 *  so it has no job.name to fall back to. */
export function verifyRunName(vmName: string | undefined | null): string {
  const name = (vmName ?? "").trim();
  return name ? `Verify · ${name}` : "Verify";
}

/** Display name for a file-level restore session (ABR-735): it opens a restore
 *  point of a VM for browsing, against no job, so it is named after the VM. */
export function fileRestoreRunName(vmName: string | undefined | null): string {
  const name = (vmName ?? "").trim();
  return name ? `Files · ${name}` : "Files";
}

/** Display name for a deletion run — same problem and same shape again: the
 *  appliance removes a chain against no job at all, so the feed had nothing but
 *  "—" to put in the RUN column. */
export function deleteRunName(vmName: string | undefined | null): string {
  const name = (vmName ?? "").trim();
  return name ? `Delete · ${name}` : "Delete";
}

/** Display name for a rebuild of the catalog from a repository, which has
 *  neither a job nor a VM. */
export function rebuildRunName(repository: string | undefined | null): string {
  const name = (repository ?? "").trim();
  return name ? `Rebuild · ${name}` : "Rebuild";
}

/** Throughput in MB/s with sensible scaling. */
export function formatThroughput(mbps: number): string {
  if (mbps >= 1024) return `${(mbps / 1024).toFixed(1)}${NBSP}GB/s`;
  return `${mbps.toFixed(0)}${NBSP}MB/s`;
}

/** Full grouped integer (e.g. "1,234"). Locale-aware replacement for stray
 *  `Number.prototype.toLocaleString()` call sites. */
export function formatInt(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

/** Duration in seconds → "1h 12m", "4m 03s", "38s". */
export function formatDuration(totalSec: number): string {
  if (totalSec < 60) return `${Math.round(totalSec)}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = Math.floor(totalSec % 60);
  if (h > 0) return `${h}h${NBSP}${m.toString().padStart(2, "0")}m`;
  return `${m}m${NBSP}${s.toString().padStart(2, "0")}s`;
}

/** "4 hours". No seconds: these texts are drawn again once a minute (see
 *  `useMinute`). */
function distanceToNow(date: Date): string {
  return isNow(date) ? "under a minute" : formatDistanceStrict(date, serverNow());
}
const isNow = (date: Date): boolean => Math.abs(date.getTime() - serverNow()) < 60_000;

/** "2 hours ago", "in 4 hours". Falls back gracefully for null. A moment that
 *  seems a few seconds ahead is "just now": it has just happened, and the
 *  console's idea of the server's time is behind by that much. */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (date.getTime() > serverNow() + CLOCK_GRACE_MS) return `in ${distanceToNow(date)}`;
  return isNow(date) ? "just now" : `${distanceToNow(date)} ago`;
}

/** Distance with no direction word — "4 hours", not "in 4 hours". For a
 *  countdown whose label already points the way.
 *
 *  A moment that has already passed keeps its suffix: the label only points
 *  forward, so dropping the direction on an overdue run would print it as an
 *  upcoming one. `nextRunAt` sits in the past for the whole of a run and for
 *  any job whose backup window is shut, so this is the common case. */
export function formatCountdown(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (date.getTime() <= serverNow()) return formatRelative(iso);
  return distanceToNow(date);
}

/* Absolute times: the console's one format, on server time and in the user's
 * date and time formats (see lib/time.ts). These names stay for the call sites
 * that have always used them. */

/** Date and time to the second: "28 Oct 2026 16:14:53" (log lines, clocks). */
export function formatClock(iso: string | null | undefined): string {
  return formatTimeStamp(iso, { seconds: true });
}

/** "23 Oct 2026 01:00". */
export function formatDateTime(iso: string | null | undefined): string {
  return formatTimeStamp(iso);
}

/** With the weekday: "Thu, 23 Oct 2026 01:00". Only for a time a
 *  schedule decides — a next run, a copy window opening or closing — since
 *  schedules are set by weekday. A moment that has happened, or a fixed date
 *  (a restore point, a last run, a certificate), prints without it. */
export function formatFullDateTime(iso: string | null | undefined): string {
  return formatTimeStamp(iso, { weekday: true });
}

/** A calendar day on server time: "23 Oct 2026"; "23 Oct" with `short`,
 *  for a chart axis. */
export function formatDay(iso: string, options: { short?: boolean } = {}): string {
  return formatCalendarDay(iso, options);
}

function trimZero(s: string): string {
  return s.replace(/\.0$/, "");
}

/** Storage percentage used. */
export function usagePercent(usedGB: number, capacityGB: number): number {
  if (capacityGB <= 0) return 0;
  return Math.min(100, (usedGB / capacityGB) * 100);
}
