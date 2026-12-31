// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Trash2, XCircle } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { pointStateTip, type PointState } from "@/lib/point-state";
import { cn } from "@/lib/utils";

/** Says what keeps a listed restore point from being restored: marked corrupt
 *  by a verify (the mark stays until a full verify finds the data intact), its
 *  data gone, or the point deleted. Nothing for a point that restores. */
export function PointStateBadge({ point, className }: { point: PointState; className?: string }) {
  const { t } = useTranslation("inventory");
  const { corruption, withheld } = point;
  if (!corruption && !withheld) return null;
  // Deleted on purpose is no fault of the backup.
  const deleted = !corruption && (withheld?.state === "inBin" || withheld?.state === "deleting");
  const Icon = deleted ? Trash2 : XCircle;
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 gap-1 font-normal",
        deleted ? "text-muted-foreground" : "border-danger/40 text-danger-text",
        className,
      )}
      title={pointStateTip(point)}
      data-testid={corruption ? "corrupt-badge" : "withheld-badge"}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {corruption ? t("corrupt.label") : t(`withheld.${withheld!.state}.label`)}
    </Badge>
  );
}
