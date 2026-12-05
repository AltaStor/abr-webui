// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { LockKeyhole } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";
import type { RestorePointSessionLock } from "@/types";

/**
 * Whether a restore point's backup session is locked against the Hyper-V
 * hosts and Proxmox VE nodes: "Locked" once the hosts keep only Read on it, so
 * a compromised host can no longer change or delete it; "Lock failed" while
 * the appliance's last attempt failed (the backup is kept and the appliance
 * tries again). Nothing for a session that is not locked yet, which is every
 * session of a repository without locks.
 */
export function SessionLockBadge({
  lock,
  className,
}: {
  lock?: RestorePointSessionLock | null;
  className?: string;
}) {
  const { t } = useTranslation("inventory");
  if (!lock) return null;
  const failed = lock.state === "failed";
  const when = lock.at ? formatDateTime(lock.at) : null;
  const tip = failed
    ? [t("sessionLock.failedTip"), lock.error, when && t("sessionLock.failedAt", { when })].filter(Boolean).join(" ")
    : [t("sessionLock.lockedTip"), when && t("sessionLock.lockedAt", { when })].filter(Boolean).join(" ");
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 gap-1 font-normal",
        failed ? "border-warning/40 text-warning-text" : "text-muted-foreground",
        className,
      )}
      title={tip}
      data-testid="session-lock-badge"
    >
      <LockKeyhole className="h-3 w-3" aria-hidden="true" />
      {failed ? t("sessionLock.failed") : t("sessionLock.locked")}
    </Badge>
  );
}
