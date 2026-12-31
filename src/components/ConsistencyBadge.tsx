// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { ShieldAlert, ShieldCheck } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { useConsistencyExplanation } from "@/lib/useConsistencyExplanation";
import { cn } from "@/lib/utils";
import type { BackupConsistency } from "@/types";

export function ConsistencyBadge({
  consistency,
  reason,
  className,
}: {
  consistency?: BackupConsistency | null;
  reason?: string | null;
  className?: string;
}) {
  const { t } = useTranslation("domain");
  const explanation = useConsistencyExplanation(consistency, reason);
  if (!consistency) return null;
  const warn = consistency === "crash_consistent";
  const Icon = warn ? ShieldAlert : ShieldCheck;
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 gap-1 font-normal",
        warn ? "border-warning/40 text-warning-text" : "text-muted-foreground",
        className,
      )}
      title={explanation ?? undefined}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {t(`consistency.${consistency}`)}
    </Badge>
  );
}
