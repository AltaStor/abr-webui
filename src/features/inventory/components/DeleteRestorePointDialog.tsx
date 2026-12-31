// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ShieldAlert, Trash2 } from "@/lib/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { formatDateTime, formatStorage } from "@/lib/format";
import { segmentChainPoints } from "@/lib/restore-points";
import { useWorldStore } from "@/store/world";
import type { RestorePoint } from "@/types";
import { utcTitle } from "@/lib/time";
import { ObjectLockDeleteNote } from "@/components/ObjectLockBadge";
import { DeleteConsequence } from "@/components/DeleteConsequence";
import { DiskAwayNote } from "@/components/DiskAwayNote";
import { toastKeptData, useOnDiskAway } from "@/components/disk-away";

interface DeleteRestorePointDialogProps {
  /** The full backup whose delete button was clicked — the segment anchor.
   *  `RestorePointItem` only renders a delete button on full-backup rows, so
   *  this is never an incremental. */
  point: RestorePoint | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Confirmation for removing one full backup and the incrementals chained onto
 * it (its segment). There is no single-point delete — an incremental never
 * has its own delete button — and deleting a segment never touches other
 * full-backup generations sharing the same chain.
 */
export function DeleteRestorePointDialog({
  point,
  open,
  onOpenChange,
}: DeleteRestorePointDialogProps) {
  const { t } = useTranslation("inventory");
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const deleteRestorePoint = useWorldStore((s) => s.deleteRestorePoint);
  const [deleting, setDeleting] = useState(false);
  const [gfsRefused, setGfsRefused] = useState(false);
  // The appliance's refusal while the repository's disk is not mounted. Confirming
  // again then removes the points from the catalog only (ABR-988).
  const [diskRefusal, setDiskRefusal] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDeleting(false);
      setGfsRefused(false);
      setDiskRefusal(null);
    }
  }, [open, point?.id]);

  const segment = useMemo(() => {
    if (!point) return [];
    const chainPoints = restorePoints.filter((p) => p.chainId === point.chainId);
    return segmentChainPoints(chainPoints).find((seg) => seg.id === point.id)?.points ?? [point];
  }, [restorePoints, point]);

  const diskAway = useOnDiskAway(segment);

  if (!point) return null;

  const protectedCount = segment.filter((p) => p.gfsProtected).length;
  const overridingGfs = protectedCount > 0 || gfsRefused;

  const sizeGB = segment.reduce((a, p) => a + p.sizeGB, 0);
  const oldest = segment.reduce((a, p) => (p.createdAt < a.createdAt ? p : a), point);
  const newest = segment.reduce((a, p) => (p.createdAt > a.createdAt ? p : a), point);

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const res = await deleteRestorePoint(point.chainId, point.id, overridingGfs || diskRefusal !== null);
      if (res.ok && res.held) {
        // Kept by Object Lock: the points stay until the lock ends (ABR-536).
        const removed = Math.max(0, segment.length - res.held.pointIds.length);
        toast.warning(t("deleteOne.heldTitle"), {
          description: [
            res.held.until
              ? t("deleteOne.heldUntil", {
                  count: res.held.pointIds.length,
                  name: point.vmName,
                  until: formatDateTime(res.held.until),
                })
              : t("deleteOne.heldNoDate", { count: res.held.pointIds.length, name: point.vmName }),
            removed > 0 ? t("deleteOne.heldRemoved", { count: removed }) : null,
          ]
            .filter(Boolean)
            .join(" "),
          duration: 15_000,
        });
        onOpenChange(false);
        return;
      }
      if (res.ok) {
        if (!toastKeptData([res])) toast.success(t("deleteOne.deletedTitle"), {
          description: t("deleteOne.deletedDesc", { count: segment.length, name: point.vmName }),
        });
        onOpenChange(false);
        return;
      }
      if (res.reason === "not-found") {
        toast.success(t("deleteOne.alreadyTitle"), {
          description: t("deleteOne.alreadyDesc"),
        });
        onOpenChange(false);
      } else if (res.reason === "gfs-protected") {
        setGfsRefused(true);
      } else if (res.reason === "disk-away") {
        setDiskRefusal(res.message);
      } else {
        toast.error(t("deleteOne.errorTitle"), { description: res.message });
      }
    } catch {
      toast.error(t("deleteOne.errorTitle"), {
        description: t("deleteOne.errorDesc"),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center bg-danger-subtle text-danger">
            <Trash2 className="h-5 w-5" />
          </div>
          <DialogTitle>{t("deleteOne.title")}</DialogTitle>
          <DialogDescription>{t("deleteOne.desc")}</DialogDescription>
        </DialogHeader>

        {/* Segment summary — the full backup and every incremental chained onto it. */}
        <div className="border border-border bg-muted/30 p-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{t("deleteOne.pointCount", { count: segment.length })}</span>
            <span className="nums text-muted-foreground">{formatStorage(sizeGB, 1)}</span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground" title={utcTitle(newest.createdAt)}>
            {oldest.createdAt === newest.createdAt
              ? formatDateTime(newest.createdAt)
              : t("deleteOne.range", {
                  from: formatDateTime(oldest.createdAt),
                  to: formatDateTime(newest.createdAt),
                })}
            {" · "}
            {point.jobName}
          </p>
        </div>

        {overridingGfs && (
          <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">{t("deleteOne.gfsTitle")}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {protectedCount > 0
                  ? t("deleteOne.gfsWarn", { count: protectedCount })
                  : t("deleteOne.gfsWarnUnknown")}
              </p>
            </div>
          </div>
        )}

        {/* A forced delete is not refused, so say beforehand that the data stays. */}
        {(diskRefusal || (diskAway && overridingGfs)) && <DiskAwayNote refusal={diskRefusal} />}

        <ObjectLockDeleteNote points={segment} />

        <DeleteConsequence name={point.vmName} points={segment}>
          <Trans
            i18nKey="deleteOne.recoverWarn"
            ns="inventory"
            values={{ name: point.vmName }}
            components={{ 1: <span className="font-medium text-foreground" /> }}
          />
        </DeleteConsequence>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common:actions.cancel")}
          </Button>
          <Button variant="destructive" disabled={deleting} onClick={() => void handleConfirm()}>
            <Trash2 className="h-4 w-4" />
            {deleting
              ? t("deleteOne.deleting")
              : diskRefusal
                ? t("diskAway.confirm")
                : overridingGfs
                  ? t("deleteOne.gfsConfirm")
                  : t("deleteOne.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
