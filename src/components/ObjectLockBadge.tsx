// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Lock, ShieldAlert } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";
import { utcTitle } from "@/lib/time";
import { activeLockUntil, lockSummary } from "@/lib/objectLock";
import { useWorldStore } from "@/store/world";
import type { RestorePoint } from "@/types";

/** The lock mode of the repository a point is in, for the tooltip: "Governance". */
function useLockMode(repositoryId: string): string | null {
  const { t } = useTranslation("repositories");
  const mode = useWorldStore((s) => s.repositories.find((r) => r.id === repositoryId)?.immutability?.mode);
  return mode === "governance" || mode === "compliance" ? t(`immutability.mode.${mode}`) : null;
}

/**
 * "Locked until 9 Dec 2026 14:05" on a restore point that its repository's
 * Object Lock protects (ABR-740): the storage refuses to change or delete it
 * until then. Nothing once the lock has ended, or for a point without one.
 */
export function ObjectLockBadge({
  point,
  className,
}: {
  point: Pick<RestorePoint, "lockedUntil" | "repositoryId">;
  className?: string;
}) {
  const { t } = useTranslation("inventory");
  const mode = useLockMode(point.repositoryId);
  const until = activeLockUntil(point);
  if (!until) return null;
  const when = formatDateTime(until);
  return (
    <Badge
      variant="outline"
      className={cn("shrink-0 gap-1 border-immutable/40 font-normal text-immutable-text", className)}
      title={[mode ? t("objectLock.tipMode", { mode, when }) : t("objectLock.tip", { when }), utcTitle(until)].join("\n")}
      data-testid="object-lock-badge"
    >
      <Lock className="h-3 w-3" aria-hidden="true" />
      {t("objectLock.until", { when })}
    </Badge>
  );
}

/**
 * Before a delete: how many of the points their Object Lock still protects and
 * until when, since the appliance then keeps them until the lock ends instead of
 * deleting them (ABR-740, ABR-536).
 */
export function ObjectLockDeleteNote({ points }: { points: readonly Pick<RestorePoint, "lockedUntil">[] }) {
  const { t } = useTranslation("inventory");
  const locked = lockSummary(points);
  if (!locked) return null;
  return (
    <div className="flex items-start gap-2.5 border border-immutable/30 bg-immutable-subtle px-3 py-2.5" data-testid="object-lock-delete-note">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-immutable-text" />
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{t("objectLock.deleteTitle")}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(points.length === 1 ? "objectLock.deleteNoteOnly" : "objectLock.deleteNote", {
            count: locked.count,
            total: points.length,
            when: formatDateTime(locked.until),
          })}
        </p>
      </div>
    </div>
  );
}
