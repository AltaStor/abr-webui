// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { SystemLogEntry } from "./types";

const DAY_MS = 24 * 3_600_000;

export interface LogStats {
  errors: number;
  warnings: number;
  /** What the counts cover when that is not the last 24 hours: the lines read,
   *  from the oldest of them on, as the log goes further back. */
  partial: { lines: number; since: string } | null;
}

/**
 * The errors and warnings of the last 24 hours. The console reads only the
 * newest lines (`entries`, newest first), and a busy server writes more than
 * those in a day: the counts are then of the lines read, and say so.
 */
export function logStats(entries: readonly SystemLogEntry[], hasMore: boolean, now: number): LogStats {
  const dayAgo = now - DAY_MS;
  const inDay = entries.filter((e) => Date.parse(e.ts) >= dayAgo);
  const oldest = entries.at(-1);
  return {
    errors: inDay.filter((e) => e.level === "error").length,
    warnings: inDay.filter((e) => e.level === "warn").length,
    partial: hasMore && oldest && Date.parse(oldest.ts) >= dayAgo ? { lines: entries.length, since: oldest.ts } : null,
  };
}
