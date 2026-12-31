// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useRef, useState } from "react";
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
import { useWorldStore } from "@/store/world";
import type { RestorePointJobVmGroup } from "@/lib/restore-points";
import { utcTitle } from "@/lib/time";
import { ObjectLockDeleteNote } from "@/components/ObjectLockBadge";
import { DeleteConsequence } from "@/components/DeleteConsequence";
import { DiskAwayNote } from "@/components/DiskAwayNote";
import { toastKeptData, useOnDiskAway } from "@/components/disk-away";
import type { RestorePointDeleteResult } from "@/store/world.types";

export interface DeleteJobVmBackupsTarget {
  jobName: string;
  vm: RestorePointJobVmGroup;
}

/**
 * Confirmation for removing a VM's entire backup history within one job —
 * every chain (normally just one; more only if the job's target repository
 * changed over the VM's history) and every point on it, full and incremental
 * alike. This is the only delete surface on the Backups tab: there is no
 * per-point or per-full-backup delete here, so a click can never take out
 * more or less than "this VM, from this job".
 */
export function DeleteJobVmBackupsDialog({
  target,
  open,
  onOpenChange,
}: {
  target: DeleteJobVmBackupsTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("jobs");
  const deleteRestorePoint = useWorldStore((s) => s.deleteRestorePoint);
  const [deleting, setDeleting] = useState(false);
  // The chains the appliance refused to delete, by reason: confirming again
  // forces those. A chain is forced only for its own reason, since a forced
  // one on a disk that is not mounted leaves its data there unasked (ABR-988).
  const [gfsRefused, setGfsRefused] = useState<string[]>([]);
  const [diskRefused, setDiskRefused] = useState<{ chainIds: string[]; message: string; othersDeleted: boolean } | null>(null);
  // The chains already done with, which a second confirm leaves alone.
  const settled = useRef(new Map<string, RestorePointDeleteResult>());

  useEffect(() => {
    if (open) {
      setDeleting(false);
      setGfsRefused([]);
      setDiskRefused(null);
      settled.current.clear();
    }
  }, [open, target?.vm.vmId]);

  const forced = (chainId: string) =>
    gfsRefused.includes(chainId) || Boolean(target?.vm.points.some((p) => p.chainId === chainId && p.gfsProtected));
  const diskAway = useOnDiskAway((target?.vm.points ?? []).filter((p) => forced(p.chainId)));

  if (!target) return null;
  const { jobName, vm } = target;

  const protectedCount = vm.points.filter((p) => p.gfsProtected).length;
  const overridingGfs = protectedCount > 0 || gfsRefused.length > 0;

  const oldest = vm.points.reduce((a, p) => (p.createdAt < a.createdAt ? p : a), vm.points[0]);
  const newest = vm.points.reduce((a, p) => (p.createdAt > a.createdAt ? p : a), vm.points[0]);

  const handleConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const answers = await Promise.all(
        vm.chainIds
          .filter((chainId) => !settled.current.has(chainId))
          .map(async (chainId) => ({
            chainId,
            result: await deleteRestorePoint(
              chainId,
              undefined,
              forced(chainId) || Boolean(diskRefused?.chainIds.includes(chainId)),
            ),
          })),
      );
      for (const { chainId, result } of answers) {
        if (result.ok || result.reason === "not-found") settled.current.set(chainId, result);
      }
      const gfs = answers.filter(({ result }) => !result.ok && result.reason === "gfs-protected");
      const away = answers.flatMap(({ chainId, result }) =>
        !result.ok && result.reason === "disk-away" ? [{ chainId, message: result.message }] : [],
      );
      if (gfs.length > 0) setGfsRefused((before) => [...before, ...gfs.map(({ chainId }) => chainId)]);
      if (away.length > 0) {
        setDiskRefused({
          chainIds: away.map(({ chainId }) => chainId),
          message: [...new Set(away.map(({ message }) => message))].join(" "),
          othersDeleted: [...settled.current.values()].some((r) => r.ok),
        });
      }
      const failure = answers.map(({ result }) => result).find((r) => !r.ok && r.reason === "error");
      if (failure && !failure.ok && failure.reason === "error") {
        toast.error(t("deleteBackup.errorTitle"), { description: failure.message });
        return;
      }
      if (gfs.length > 0 || away.length > 0) return;
      const results = [...settled.current.values()];
      // Object Lock can keep points the appliance was asked to delete; then
      // the toast says how many stay, and until when (ABR-536).
      const heldIds = new Set(results.flatMap((r) => (r.ok && r.held ? r.held.pointIds : [])));
      if (heldIds.size > 0) {
        const until = results
          .map((r) => (r.ok && r.held ? r.held.until : null))
          .filter((u): u is string => !!u)
          .sort()
          .at(-1);
        const removed = Math.max(0, vm.points.length - heldIds.size);
        toast.warning(t("deleteBackup.heldTitle"), {
          description: [
            until
              ? t("deleteBackup.heldUntil", { count: heldIds.size, name: vm.name, until: formatDateTime(until) })
              : t("deleteBackup.heldNoDate", { count: heldIds.size, name: vm.name }),
            removed > 0 ? t("deleteBackup.heldRemoved", { count: removed }) : null,
          ]
            .filter(Boolean)
            .join(" "),
          duration: 15_000,
        });
        toastKeptData(results);
        onOpenChange(false);
        return;
      }
      if (!toastKeptData(results)) toast.success(t("deleteBackup.successTitle"), {
        description: t("deleteBackup.successDesc", {
          count: vm.points.length,
          name: vm.name,
        }),
      });
      onOpenChange(false);
    } catch {
      toast.error(t("deleteBackup.errorTitle"), {
        description: t("deleteBackup.errorUnreachable"),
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
          <DialogTitle>{t("deleteBackup.title")}</DialogTitle>
          <DialogDescription>
            <Trans
              i18nKey="deleteBackup.description"
              ns="jobs"
              values={{ vm: vm.name, job: jobName }}
              components={{
                1: <span className="font-medium text-foreground" />,
                2: <span className="font-medium text-foreground" />,
              }}
            />
          </DialogDescription>
        </DialogHeader>

        <div className="border border-border bg-muted/30 p-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">
              {t("deleteBackup.pointsCount", { count: vm.points.length })}
            </span>
            {vm.storedGB > 0 && (
              <span className="nums text-muted-foreground">{formatStorage(vm.storedGB, 1)}</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground" title={utcTitle(newest.createdAt)}>
            {oldest.createdAt === newest.createdAt
              ? formatDateTime(newest.createdAt)
              : `${formatDateTime(oldest.createdAt)} – ${formatDateTime(newest.createdAt)}`}
          </p>
        </div>

        {overridingGfs && (
          <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">{t("deleteBackup.gfsTitle")}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {protectedCount > 0
                  ? t("deleteBackup.gfsWarn", { count: protectedCount })
                  : t("deleteBackup.gfsWarnUnknown")}
              </p>
            </div>
          </div>
        )}

        {/* A forced delete is not refused, so say beforehand that the data stays. */}
        {(diskRefused || diskAway) && <DiskAwayNote refusal={diskRefused?.message} othersDeleted={diskRefused?.othersDeleted} />}

        <ObjectLockDeleteNote points={vm.points} />

        <DeleteConsequence name={vm.name} points={vm.points}>
          <Trans
            i18nKey="deleteBackup.warning"
            ns="jobs"
            values={{ vm: vm.name }}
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
              ? t("deleteBackup.deleting")
              : diskRefused
                ? t("inventory:diskAway.confirm")
                : overridingGfs
                  ? t("deleteBackup.gfsConfirm")
                  : t("deleteBackup.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
