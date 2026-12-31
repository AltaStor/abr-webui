// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useWorldStore } from "@/store/world";
import { computeDashboardSummary, hasRead } from "@/store/selectors";
import type { DashboardSummary } from "@/types";

/** Waits until everything the dashboard counts has been read: figures of an
 *  empty store would read as an estate without backups. */
function whenRead(): Promise<void> {
  const read = hasRead("inventory", "backups", "jobs", "sessions");
  if (read(useWorldStore.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useWorldStore.subscribe((s) => {
      if (!read(s)) return;
      unsubscribe();
      resolve();
    });
  });
}

/** The dashboard's figures, counted from the lists the console holds. */
export async function getDashboard(): Promise<DashboardSummary> {
  await whenRead();
  return computeDashboardSummary(useWorldStore.getState());
}
