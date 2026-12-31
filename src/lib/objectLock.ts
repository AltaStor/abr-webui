// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * A restore point's storage lock (S3 Object Lock), from the appliance's
 * `immutability_expires_at` (ABR-740). The storage refuses to change or delete
 * the point until then, and the appliance defers a delete asked for earlier.
 * A lock that has ended is no lock: it says nothing.
 */
import type { RestorePoint } from "@/types";
import { serverNow } from "@/lib/server-now";

/** When the point's lock ends, or null when it has none or it has ended. */
export function activeLockUntil(point: Pick<RestorePoint, "lockedUntil">, now: number = serverNow()): string | null {
  const until = point.lockedUntil;
  if (!until) return null;
  const end = Date.parse(until);
  return Number.isFinite(end) && end > now ? until : null;
}

/** How many of the points are locked, and when the last of those locks ends. */
export function lockSummary(
  points: readonly Pick<RestorePoint, "lockedUntil">[],
  now: number = serverNow(),
): { count: number; until: string } | null {
  let count = 0;
  let until: string | null = null;
  for (const point of points) {
    const end = activeLockUntil(point, now);
    if (!end) continue;
    count++;
    if (!until || Date.parse(end) > Date.parse(until)) until = end;
  }
  return until ? { count, until } : null;
}
