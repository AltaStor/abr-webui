// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { type ColumnDef } from "@tanstack/react-table";
import { Lock, Server } from "@/lib/icons";
import { DataTable } from "@/components/DataTable";
import { StatusPill } from "@/components/StatusPill";
import { EmptyState } from "@/components/EmptyState";
import { Hint } from "@/components/ui/tooltip";
import { formatDateTime, formatStorage } from "@/lib/format";
import { vmSizeGB } from "@/lib/vmSize";
import { lockSummary } from "@/lib/objectLock";
import { TimeStamp } from "@/components/TimeStamp";
import { PROTECTION_META } from "@/lib/status";
import { useWorldStore } from "@/store/world";
import { copyJobVmIds, jobCoversVm } from "@/lib/backup-copy";
import { vmKey, vmPath } from "@/lib/vm-ref";
import { pointIndex } from "@/lib/point-index";
import type { BackupJob, ProtectionStatus, VM } from "@/types";
import type { VmDetailOrigin } from "@/features/inventory/VmDetailPage";
import { VmIcon } from "@/features/inventory/components/VmIcon";
import { osFamilyLabel } from "@/features/inventory/components/vm-presentation";

interface Props {
  job: BackupJob;
}

/** Shared header line: resolved count + scope summary + dropped-id note. */
function ScopeLine({ job, missing, resolved }: { job: BackupJob; missing: number; resolved: number }) {
  const { t } = useTranslation("jobs");
  return (
    <p className="text-xs text-muted-foreground">
      <span className="nums font-medium text-foreground">{resolved}</span>{" "}
      {/* `objects.virtualMachine` is the column heading ("Virtual machine"); the
          counted noun is `vmNoun`, so the line reads "1 VM" / "3 VMs" in one
          register instead of switching to the long form at exactly one. */}
      {resolved === 1 ? t("objects.vmNoun") : t("objects.vms")} {t("objects.inScopeSummary", { summary: job.scopeSummary })}
      {missing > 0 && (
        <span className="text-warning">
          {" "}
          · <span className="nums">{missing}</span> {t("objects.noLongerInInventory")}
        </span>
      )}
    </p>
  );
}

/** The VMs this job actually protects — its `vmIds` resolved against live inventory. */
export function JobObjectsTab({ job }: Props) {
  const { t } = useTranslation("jobs");
  const navigate = useNavigate();
  const vms = useWorldStore((s) => s.vms);
  const jobs = useWorldStore((s) => s.jobs);
  const environments = useWorldStore((s) => s.environments);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  // A copy job that picked no VMs covers every VM its sources back up.
  const vmIds = useMemo(() => copyJobVmIds(job, { jobs, restorePoints, vms }), [job, jobs, restorePoints, vms]);

  const envName = useMemo(() => new Map(environments.map((e) => [e.id, e.name])), [environments]);

  // The job's scope as real VMs, each in the environment the job covers it in;
  // an ID without a matching VM (e.g. a machine removed from inventory) is
  // reported above the table.
  const scopeVms = useMemo(() => {
    const world = { jobs, restorePoints, vms };
    const ids = new Set(vmIds);
    return vms.filter((vm) => ids.has(vm.id) && jobCoversVm(job, vm, world));
  }, [job, jobs, restorePoints, vms, vmIds]);
  const missing = useMemo(() => {
    const found = new Set(scopeVms.map((vm) => vm.id));
    return vmIds.filter((id) => !found.has(id)).length;
  }, [scopeVms, vmIds]);

  // Total size of each VM's restore points, for the Backup size column.
  const backupSizeByVm = useMemo(() => {
    const { ofVm } = pointIndex(restorePoints);
    return new Map(scopeVms.map((vm) => [vmKey(vm), ofVm(vm).reduce((sum, rp) => sum + rp.sizeGB, 0)]));
  }, [restorePoints, scopeVms]);

  // Each VM's points of this job that their repository's Object Lock still
  // protects, and when the last of those locks ends (ABR-740).
  const lockByVm = useMemo(() => {
    const { ofVm } = pointIndex(restorePoints);
    return new Map(scopeVms.map((vm) => [vmKey(vm), lockSummary(ofVm(vm).filter((rp) => rp.jobId === job.id))]));
  }, [restorePoints, job.id, scopeVms]);

  const columns = useMemo<ColumnDef<VM, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("objects.virtualMachine"),
        cell: ({ row }) => {
          const vm = row.original;
          return (
            <div className="flex items-center gap-2.5">
              <VmIcon vm={vm} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{vm.name}</span>
                </div>
                <span className="block truncate text-xs text-muted-foreground">
                  {[envName.get(vm.environmentId) ?? vm.environmentId, vm.ipAddress].filter(Boolean).join(" · ")}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: "guestOs",
        header: t("objects.guestOs"),
        cell: ({ row }) => (
          <div className="min-w-0">
            <span className="block truncate text-sm">{row.original.guestOs}</span>
            <span className="text-xs text-muted-foreground">{osFamilyLabel(row.original.osFamily)}</span>
          </div>
        ),
      },
      {
        id: "vmSize",
        header: t("objects.vmSize"),
        accessorFn: vmSizeGB,
        cell: ({ row }) => (
          <span className="nums text-sm">
            {formatStorage(vmSizeGB(row.original), 0)}
          </span>
        ),
      },
      {
        id: "backupSize",
        header: t("objects.backupSize"),
        accessorFn: (vm) => backupSizeByVm.get(vmKey(vm)) ?? 0,
        cell: ({ row }) => (
          <span className="nums text-sm">{formatStorage(backupSizeByVm.get(vmKey(row.original)) ?? 0, 0)}</span>
        ),
      },
      {
        accessorKey: "protection",
        header: t("objects.protection"),
        meta: { tooltip: t("objects.protectionHint") },
        // Severity order so descending surfaces the most exposed VMs first.
        sortingFn: (a, b) => {
          const rank: Record<ProtectionStatus, number> = { protected: 0, unknown: 1, warning: 2, unprotected: 3 };
          return rank[a.original.protection] - rank[b.original.protection];
        },
        cell: ({ row }) => {
          const vm = row.original;
          return (
            <Hint label={vm.protectionNote ?? PROTECTION_META[vm.protection].label}>
              <span className="inline-flex">
                <StatusPill meta={PROTECTION_META[vm.protection]} size="sm" />
              </span>
            </Hint>
          );
        },
      },
      {
        accessorKey: "lastBackupAt",
        header: t("objects.lastBackup"),
        meta: { tooltip: t("objects.lastBackupHint") },
        sortingFn: (a, b) => {
          const av = a.original.lastBackupAt ? new Date(a.original.lastBackupAt).getTime() : 0;
          const bv = b.original.lastBackupAt ? new Date(b.original.lastBackupAt).getTime() : 0;
          return av - bv;
        },
        cell: ({ row }) => <TimeStamp value={row.original.lastBackupAt} />,
      },
      {
        accessorKey: "restorePointCount",
        header: t("objects.points"),
        meta: { tooltip: t("objects.pointsHint") },
        cell: ({ row }) => {
          const locked = lockByVm.get(vmKey(row.original));
          return (
            <div className="min-w-0">
              <span className="nums text-sm">{row.original.restorePointCount}</span>
              {locked && (
                <span
                  className="flex items-center gap-1 text-xs text-immutable-text"
                  title={t("objects.lockedTip", { count: locked.count, when: formatDateTime(locked.until) })}
                  data-testid="objects-locked"
                >
                  <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {t("objects.locked", { count: locked.count, when: formatDateTime(locked.until) })}
                </span>
              )}
            </div>
          );
        },
      },
    ],
    [envName, backupSizeByVm, lockByVm, t],
  );

  return (
    <div className="space-y-3">
      <ScopeLine job={job} missing={missing} resolved={scopeVms.length} />

      <DataTable
        columns={columns}
        data={scopeVms}
        getRowId={vmKey}
        // Clicking a row leaves the job for the VM's own page. The trip is
        // announced in that page's back link, which needs to know where it came
        // from — carried in navigation state, not in the URL, so the address of
        // a VM page is the same however it was reached.
        onRowClick={(v) => navigate(vmPath(v), { state: { fromJobId: job.id } satisfies VmDetailOrigin })}
        initialSorting={[{ id: "protection", desc: true }]}
        pageSize={10}
        emptyState={
          <EmptyState
            icon={Server}
            title={t("objects.vmEmptyTitle")}
            description={t("objects.vmEmptyDescription")}
            compact
          />
        }
      />
    </div>
  );
}
