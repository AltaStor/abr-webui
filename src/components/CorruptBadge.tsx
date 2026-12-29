// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { XCircle } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";
import i18n from "@/i18n";
import type { RestorePoint } from "@/types";

/** Why a point marked corrupt cannot be restored; undefined for any other. */
export function corruptTip(point: Pick<RestorePoint, "corruption">): string | undefined {
  const { corruption } = point;
  if (!corruption) return undefined;
  return [
    i18n.t(`inventory:corrupt.${corruption.kind}Tip`),
    corruption.foundAt && i18n.t("inventory:corrupt.foundAt", { when: formatDateTime(corruption.foundAt) }),
    corruption.message,
  ]
    .filter(Boolean)
    .join("\n");
}

/** "Corrupt" on a restore point whose files, or those of a point it builds on,
 *  a verify found damaged. The appliance keeps the mark until a full verify
 *  finds the data intact. Nothing for the rest. */
export function CorruptBadge({ point, className }: { point: Pick<RestorePoint, "corruption">; className?: string }) {
  const { t } = useTranslation("inventory");
  if (!point.corruption) return null;
  return (
    <Badge
      variant="outline"
      className={cn("shrink-0 gap-1 border-danger/40 font-normal text-danger-text", className)}
      title={corruptTip(point)}
      data-testid="corrupt-badge"
    >
      <XCircle className="h-3 w-3" aria-hidden="true" />
      {t("corrupt.label")}
    </Badge>
  );
}
