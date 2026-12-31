// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Layers,
  Loader2,
  RotateCcw,
  Server,
  ServerOff,
  ShieldCheck,
  Trash2,
} from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useCan } from "@/store/permissions";
import { formatDateTime, formatRelative, formatStorage } from "@/lib/format";
import {
  compressionRatioLabel,
  pointTypeTooltip,
  type RestorePointJobVmGroup,
} from "@/lib/restore-points";
import type { RestorePoint } from "@/types";
import { SyntheticFullBadge } from "@/components/SyntheticFullBadge";
import { CopyBadge } from "@/components/CopyBadge";
import { ConsistencyBadge } from "@/components/ConsistencyBadge";
import { SessionLockBadge } from "@/components/SessionLockBadge";
import { ObjectLockBadge } from "@/components/ObjectLockBadge";
import { ManifestPendingBadge } from "@/components/ManifestPendingBadge";
import { PointStateBadge } from "@/components/PointStateBadge";
import { pointStateTip } from "@/lib/point-state";
import { PointEncryptionBadge, VmEncryptionBadge } from "./EncryptionBadge";
import { utcTitle } from "@/lib/time";
import { DateTime } from "@/components/DateTime";
import { ShowMore } from "@/components/ShowMore";
import { useFirstRows } from "@/lib/useFirstRows";

/** "full" reads all the stored data; "quick" reads none (ABR-1048). */
export type VerifyKind = "full" | "quick";

/**
 * One VM within a job's expanded tree: a header row (name, stats, verify,
 * restore, the one delete action for this whole VM-from-job backup) and —
 * expanded — its flat restore points list, full and incremental together,
 * sorted by the tab's shared time order. There is no per-point delete here;
 * that lives only on this row, and removes the VM's entire chain(s) for this
 * job at once. Verify is scoped the same way, because a chain is the unit the
 * appliance verifies (`POST /backups/{chainId}/verify`).
 */
export function BackupJobVmRow({
  jobName,
  jobEncrypts,
  vm,
  isOpen,
  onToggle,
  sortDir,
  offlineRepoIds,
  verifying,
  onVerify,
  onSyntheticFull,
  onRestore,
  onRestorePoint,
  onDelete,
}: {
  jobName: string;
  /** The job's current encryption setting; undefined when the job is gone. */
  jobEncrypts: boolean | undefined;
  vm: RestorePointJobVmGroup;
  isOpen: boolean;
  onToggle: () => void;
  sortDir: "asc" | "desc";
  offlineRepoIds: Set<string>;
  /** The verification of this VM's chain(s) that is running right now. */
  verifying: VerifyKind | null;
  /** Check the artifacts behind these points: the full verify re-reads every
   *  one, the quick one reads no data. Unlike restore, this needs no source
   *  VM — it checks what is stored, so it stays available for a VM that has
   *  since been removed. */
  onVerify: (kind: VerifyKind) => void;
  /** Merge this VM's chain under this job into a new full backup. Scoped the
   *  same way verify is — a chain is what the appliance merges — and offered
   *  here because this tree is already grouped by exactly the (job, VM) pair a
   *  synthetic full operates on. */
  onSyntheticFull: () => void;
  /** The VM-level action: recover this machine, wizard picks the newest point. */
  onRestore: () => void;
  /** The point-level action. Distinct on purpose — an operator who opens the
   *  tree and picks a three-day-old point is usually doing so *because* the
   *  newest one is the problem, so handing them the newest is the one
   *  substitution this button must never make. */
  onRestorePoint: (point: RestorePoint) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("jobs");
  const canVerify = useCan("backup.verify");
  const canSyntheticFull = useCan("job.start");
  const canRestore = useCan("restore.start");
  const canDelete = useCan("backup.delete");
  /** Hover explanation for a row whose repository is offline. */
  const offlineTip = t("point.offlineTip");
  const unreachable = vm.points.filter((p) => offlineRepoIds.has(p.repositoryId)).length;
  const allUnreachable = unreachable === vm.points.length;
  const corrupt = vm.points.filter((p) => p.corruption).length;
  const withheld = vm.points.filter((p) => p.withheld).length;
  const restoreDisabled = allUnreachable;
  const orderedPoints = useMemo(() => (sortDir === "asc" ? [...vm.points].reverse() : vm.points), [sortDir, vm.points]);
  const pointList = useFirstRows(orderedPoints, sortDir);
  /* The points don't all share one encryption state (some encrypted, or some
   * the appliance never reported), so each point row says which it is. */
  const mixedEncryption =
    vm.encryption.state === "partial" ||
    (vm.encryption.unreported > 0 && vm.encryption.unreported < vm.points.length);

  return (
    <li>
      {/* Toggle + actions are SIBLINGS — a button inside a button is invalid. */}
      <div className="flex w-full items-center gap-3 pr-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 text-left transition-colors hover:bg-muted/40"
        >
          <ChevronRight
            className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
              isOpen && "rotate-90",
            )}
          />
          <span className="flex h-7 w-7 shrink-0 items-center justify-center bg-muted/60 text-muted-foreground">
            <Server className="h-3.5 w-3.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{vm.name}</span>
              {vm.removed && (
                <Badge
                  variant="outline"
                  className="shrink-0 font-normal text-muted-foreground"
                  title={t("backupsTab.removedTip")}
                >
                  {t("backupsTab.sourceRemoved")}
                </Badge>
              )}
              {verifying && (
                <Badge
                  variant="outline"
                  className="shrink-0 gap-1 border-info/40 font-normal text-info-text"
                  title={t(verifying === "quick" ? "backupsTab.verify.quick.runningTip" : "backupsTab.verify.runningTip")}
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {t(verifying === "quick" ? "backupsTab.verify.quick.running" : "backupsTab.verify.running")}
                </Badge>
              )}
              <VmEncryptionBadge summary={vm.encryption} jobEncrypts={jobEncrypts} />
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span className="nums">{t("rp.pointsShort", { count: vm.points.length })}</span>
              {vm.storedGB > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="nums">
                    {t("backupsTab.storedShort", { size: formatStorage(vm.storedGB) })}
                  </span>
                </>
              )}
              {vm.logicalGB != null && (
                <>
                  <span aria-hidden>·</span>
                  <span className="nums" title={t("backupsTab.logicalTitle")}>
                    {t("backupsTab.fromLogical", { size: formatStorage(vm.logicalGB) })}
                    {compressionRatioLabel(vm.compressionRatio) &&
                      ` (${compressionRatioLabel(vm.compressionRatio)})`}
                  </span>
                </>
              )}
              <span aria-hidden>·</span>
              <span title={utcTitle(vm.latest)}>
                {t("rp.latest", {
                  rel: formatRelative(vm.latest),
                  abs: formatDateTime(vm.latest),
                })}
              </span>
              {unreachable > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="text-warning-text">
                    {t("rp.unavailable", { count: unreachable })}
                  </span>
                </>
              )}
              {corrupt > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="text-danger-text">{t("rp.corrupt", { count: corrupt })}</span>
                </>
              )}
              {withheld > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="text-warning-text">{t("rp.withheld", { count: withheld })}</span>
                </>
              )}
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {/* The button is the full verify, as ever; the menu beside it names
              both kinds, so the quick one is never mistaken for it. */}
          {canVerify && (
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("backupsTab.verify.aria", { vm: vm.name, job: jobName })}
                title={allUnreachable ? offlineTip : t("backupsTab.verify.tip")}
                className="text-muted-foreground"
                onClick={() => onVerify("full")}
                disabled={allUnreachable || verifying !== null}
              >
                {verifying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("backupsTab.verify.kindsAria", { vm: vm.name, job: jobName })}
                    title={allUnreachable ? offlineTip : t("backupsTab.verify.kindsTip")}
                    className="w-5 text-muted-foreground"
                    disabled={allUnreachable || verifying !== null}
                  >
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80">
                  {(["full", "quick"] as const).map((kind) => (
                    <DropdownMenuItem key={kind} className="flex-col items-start gap-0.5" onSelect={() => onVerify(kind)}>
                      <span className="font-medium">{t(`backupsTab.verify.kind.${kind}.label`)}</span>
                      <span className="text-xs text-muted-foreground">{t(`backupsTab.verify.kind.${kind}.note`)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          {canSyntheticFull && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("backupsTab.syntheticFull.aria", { vm: vm.name, job: jobName })}
              title={allUnreachable ? offlineTip : t("backupsTab.syntheticFull.tip")}
              className="text-muted-foreground"
              onClick={onSyntheticFull}
              disabled={allUnreachable}
            >
              <Layers className="h-3.5 w-3.5" />
            </Button>
          )}
          {canRestore && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("backupsTab.restoreVmAria", { vm: vm.name, job: jobName })}
              title={allUnreachable ? offlineTip : t("rp.restore")}
              className="text-muted-foreground"
              onClick={onRestore}
              disabled={restoreDisabled}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          {canDelete && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("backupsTab.deleteVmAria", { vm: vm.name, job: jobName })}
              title={t("backupsTab.deleteVmTip")}
              className="text-muted-foreground/70 hover:bg-danger/10 hover:text-danger"
              onClick={onDelete}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>
      {isOpen && (
        <div className="ml-11 border-t border-border pr-3">
          <ul className="divide-y divide-border/60">
            {pointList.rows.map((point) => (
              <BackupPointRow
                key={point.id}
                point={point}
                mixedEncryption={mixedEncryption}
                unavailable={offlineRepoIds.has(point.repositoryId)}
                onRestore={() => onRestorePoint(point)}
              />
            ))}
          </ul>
          <ShowMore list={pointList} />
        </div>
      )}
    </li>
  );
}

function BackupPointRow({
  point,
  mixedEncryption,
  unavailable,
  onRestore,
}: {
  point: RestorePoint;
  /** The VM's chain mixes encryption states, so each point says which it is. */
  mixedEncryption: boolean;
  unavailable: boolean;
  onRestore: () => void;
}) {
  const { t } = useTranslation("jobs");
  const canRestore = useCan("restore.start");
  const offlineTip = t("point.offlineTip");
  const blockedReason = pointStateTip(point);
  const restoreDisabled = unavailable || blockedReason !== undefined;
  return (
    <li className={cn("flex items-center gap-3 py-2", unavailable && "opacity-60")}>
      <span
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center text-[10px] font-semibold uppercase",
          point.type === "full" ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground",
        )}
      >
        {point.type === "full" ? "F" : "I"}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <DateTime value={point.createdAt} className="text-sm font-medium" />
          <Badge
            variant={point.type === "full" ? "default" : "secondary"}
            className="font-normal capitalize"
            title={pointTypeTooltip(point.type)}
          >
            {point.type}
          </Badge>
          {/* Same marker as the VM detail list — a merged full has to look the
              same wherever a restore point is shown. */}
          {point.synthetic && <SyntheticFullBadge />}
          <CopyBadge point={point} />
          {unavailable && (
            <Badge
              variant="outline"
              className="gap-1 border-warning/40 font-normal text-warning-text"
              title={offlineTip}
            >
              <ServerOff className="h-3 w-3" />
              {t("point.unavailable")}
            </Badge>
          )}
          <PointStateBadge point={point} />
          <PointEncryptionBadge encrypted={point.encrypted} mixedChain={mixedEncryption} />
          <ConsistencyBadge consistency={point.consistency} reason={point.consistencyReason} />
          <SessionLockBadge lock={point.sessionLock} />
          <ObjectLockBadge point={point} />
          <ManifestPendingBadge point={point} />
        </div>
        <p className="text-xs text-muted-foreground">
          {formatRelative(point.createdAt)}
          {point.compressionLevel != null &&
            ` · ${t("point.compression", { level: point.compressionLevel })}`}
        </p>
      </div>
      {point.sizeGB > 0 && (
        <span className="nums hidden shrink-0 text-sm text-muted-foreground sm:block">
          {formatStorage(point.sizeGB, 1)}
        </span>
      )}
      {canRestore && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("point.restoreAria")}
          title={unavailable ? offlineTip : (blockedReason ?? t("rp.restore"))}
          className="shrink-0 text-muted-foreground"
          onClick={onRestore}
          disabled={restoreDisabled}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>
      )}
    </li>
  );
}
