// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { HistoryLimits } from "@/types";

/** What the server takes for each history limit besides 0, "no limit"
 *  (`history_retention.RANGES`). */
export const HISTORY_RANGES: Record<keyof HistoryLimits, readonly [number, number]> = {
  sessionDays: [7, 3650],
  sessionCount: [1_000, 100_000],
  auditDays: [30, 3650],
  auditCount: [10_000, 10_000_000],
};
