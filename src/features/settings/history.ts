// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useQuery } from "@tanstack/react-query";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { WorldMode } from "@/store/world.types";

/** Per world, so the demo's limits never stand in for the appliance's. */
export const historyQueryKey = (mode: WorldMode) => ["history-settings", mode] as const;

/** The session and audit history limits (Settings → History, ABR-702), for
 *  roles that may read them (`system.view`); disabled for the others. `edited`:
 *  the form that changes them, which looks again each time it opens. */
export function useHistorySettings({ edited = false } = {}) {
  const mode = useWorldStore((s) => s.mode);
  const ready = useWorldStore((s) => s.ready);
  const getHistorySettings = useWorldStore((s) => s.getHistorySettings);
  const canView = useCan("system.view");
  return useQuery({
    queryKey: historyQueryKey(mode),
    queryFn: () => getHistorySettings(),
    enabled: ready && canView,
    staleTime: edited ? 0 : 60_000,
    refetchOnWindowFocus: edited,
  });
}
