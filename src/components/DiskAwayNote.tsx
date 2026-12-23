// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { HardDrive } from "@/lib/icons";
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

/**
 * Before a delete of restore points whose repository's disk is not mounted:
 * their data stays there. `refusal` is the appliance's, when it refused the
 * delete for it; the dialog then offers to remove them from the catalog only.
 * `othersDeleted`: the same confirm did delete points in other repositories.
 */
export function DiskAwayNote({ refusal, othersDeleted = false }: { refusal?: string | null; othersDeleted?: boolean }) {
  const { t } = useTranslation("inventory");
  return (
    <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5" data-testid="disk-away-note">
      <HardDrive className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium text-foreground">{t("diskAway.title")}</p>
        {refusal && <p className="break-words text-xs leading-relaxed text-muted-foreground">{refusal}</p>}
        {othersDeleted && <p className="text-xs leading-relaxed text-foreground">{t("diskAway.othersDeleted")}</p>}
        <p className="text-xs leading-relaxed text-muted-foreground">{t(refusal ? "diskAway.offer" : "diskAway.note")}</p>
      </div>
    </div>
  );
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
