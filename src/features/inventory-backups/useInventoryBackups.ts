// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useQuery } from "@tanstack/react-query";
import { qk } from "@/lib/query";
import { useRereadAfterRuns } from "@/lib/useRereadAfterRuns";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";

/** The inventory backups of an inventory, or in a repository (ABR-813);
 *  nothing is asked for a role that may not list them. No secret is ever part
 *  of the key: listing needs none. */
export function useInventoryBackups(filter: { inventoryId?: string; repositoryId?: string }, wanted = true) {
  const listInventoryBackups = useWorldStore((s) => s.listInventoryBackups);
  const mode = useWorldStore((s) => s.mode);
  const allowed = useCan("inventory_backup.view");
  const queryKey = [...qk.inventoryBackups, filter.inventoryId ?? null, filter.repositoryId ?? null, mode];
  const enabled = allowed && wanted && Boolean(filter.inventoryId || filter.repositoryId);
  useRereadAfterRuns("inventory-backup", queryKey, () => listInventoryBackups(filter, { background: true }), enabled);
  return useQuery({
    queryKey,
    queryFn: () => listInventoryBackups(filter),
    enabled,
    // A run may have stored one, and retention removed another, since the last look.
    staleTime: 0,
  });
}
