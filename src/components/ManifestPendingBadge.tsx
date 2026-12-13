// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { AlertTriangle } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { RestorePoint } from "@/types";

/**
 * "No manifest in repository" on a restore point whose manifest its
 * repository has not taken (ABR-786): it restores from here, but a rebuild of
 * the catalog from that repository would not find it. Nothing for the rest.
 */
export function ManifestPendingBadge({
  point,
  className,
}: {
  point: Pick<RestorePoint, "manifestPending" | "manifestError">;
  className?: string;
}) {
  const { t } = useTranslation("inventory");
  if (!point.manifestPending) return null;
  return (
    <Badge
      variant="outline"
      className={cn("shrink-0 gap-1 border-warning/40 font-normal text-warning-text", className)}
      title={[t("manifestPending.tip"), point.manifestError].filter(Boolean).join("\n")}
      data-testid="manifest-pending-badge"
    >
      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
      {t("manifestPending.label")}
    </Badge>
  );
}
