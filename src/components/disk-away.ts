// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { toast } from "@/components/ui/sonner";
import i18n from "@/i18n";
import { repositoryDiskAway } from "@/lib/status";
import { useWorldStore } from "@/store/world";
import type { RestorePointDeleteResult } from "@/store/world.types";
import type { RestorePoint } from "@/types";

/** Whether any of these points is in a folder of this server that cannot be
 *  used now, so that a forced delete would leave its data behind (ABR-988). */
export function useOnDiskAway(points: readonly Pick<RestorePoint, "repositoryId">[]): boolean {
  const repositories = useWorldStore((s) => s.repositories);
  return repositories.some((r) => repositoryDiskAway(r) && points.some((p) => p.repositoryId === r.id));
}

/** Says so when a delete took points off the lists but left their data in the
 *  repository, in the appliance's words. False when it left none. */
export function toastKeptData(results: readonly RestorePointDeleteResult[]): boolean {
  const kept = results.flatMap((r) => (r.ok && r.kept ? [r.kept] : []));
  if (kept.length === 0) return false;
  toast.warning(i18n.t(kept.every((k) => k.recycleBin) ? "inventory:diskAway.binTitle" : "inventory:diskAway.keptTitle"), {
    description: [...new Set(kept.map((k) => k.message))].join(" "),
    duration: 15_000,
  });
  return true;
}
