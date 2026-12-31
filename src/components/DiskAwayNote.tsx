// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { HardDrive } from "@/lib/icons";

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
