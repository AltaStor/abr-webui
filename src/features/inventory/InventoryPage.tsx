// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { type ColumnDef } from "@tanstack/react-table";
import {
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  X,
} from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { ListSkeleton } from "@/components/ListSkeleton";
import { DataTable } from "@/components/DataTable";
import { StatusPill } from "@/components/StatusPill";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Hint } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { formatStorage } from "@/lib/format";
import { totalVmSizeGB, vmSizeGB } from "@/lib/vmSize";
import { TimeStamp } from "@/components/TimeStamp";
import { PROTECTION_META } from "@/lib/status";
import { countByProtection, hasRead } from "@/store/selectors";
import { useWorldStore } from "@/store/world";
import { useUiStore } from "@/store/ui";
import type { Environment, ProtectionStatus, VM } from "@/types";
import { VmIcon } from "./components/VmIcon";
import { ProxmoxVmMarks } from "./components/ProxmoxVmMarks";
import {
  ProtectionFilterChips,
  type ProtectionFilter,
} from "./components/ProtectionFilterChips";
import { ProtectionCoverageStrip } from "./components/ProtectionCoverageStrip";
import { POWER_META, osFamilyLabel } from "./components/vm-presentation";
import { ResizeHandle } from "@/components/ResizablePanel";
import { useResizablePanel } from "@/lib/useResizablePanel";
import { EstateTree } from "./components/EstateTree";
import { AddEnvironmentDialog } from "./components/AddEnvironmentDialog";
import { EditEnvironmentDialog } from "./components/EditEnvironmentDialog";
import { DeleteEnvironmentDialog } from "./components/DeleteEnvironmentDialog";
import { InventoryBackupsDialog } from "@/features/inventory-backups/InventoryBackupsDialog";
import { buildTree, collectVmKeys, findNode, type TreeNode } from "./topology";
import { byVm, newBackupJobPath, vmKey, vmPath } from "@/lib/vm-ref";
import { restoreLink } from "@/features/restore/link";
import { useCan } from "@/store/permissions";
import { countOf } from "@/lib/count";
import { pointIndex } from "@/lib/point-index";

type PowerFilter = "all" | VM["powerState"];
type OsFilter = "all" | VM["osFamily"];

/** Long enough to read a cause such as "Hyper-V host 192.168.13.135 rejected
 *  the credentials for …: Failed to authenticate the user … with ntlm". */
const FAILED_RESCAN_TOAST_MS = 10_000;

/** Shown for at most this many failed environments; the rest are counted. */
const LISTED_RESCAN_FAILURES = 3;

/** A "Rescan all" verdict: the summary line, then each failed environment
 *  with the appliance's reason for it. */
function RescanFailures({
  summary,
  failures,
}: {
  summary: string;
  failures: { name: string; reason: string | null }[];
}) {
  const { t } = useTranslation("inventory");
  const listed = failures.slice(0, LISTED_RESCAN_FAILURES);
  const more = failures.length - listed.length;
  return (
    <span className="flex flex-col gap-1">
      <span>{summary}</span>
      {listed.map((f, i) => (
        <span key={i} className="break-words">
          {t("rescan.failedCause", { name: f.name, reason: f.reason ?? t("rescan.noReason") })}
        </span>
      ))}
      {more > 0 && <span>{t("rescan.moreFailed", { count: more })}</span>}
    </span>
  );
}

function isProtectionStatus(v: string | null): v is ProtectionStatus {
  return v === "protected" || v === "warning" || v === "unprotected";
}

export default function InventoryPage() {
  const { t } = useTranslation("inventory");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [addEnvOpen, setAddEnvOpen] = useState(false);
  const [rescanning, setRescanning] = useState(false);

  // Live world data — re-renders on every simulation tick.
  const vms = useWorldStore((s) => s.vms);
  const environments = useWorldStore((s) => s.environments);
  const hosts = useWorldStore((s) => s.hosts);
  const jobs = useWorldStore((s) => s.jobs);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const ready = useWorldStore(hasRead("environments", "inventory"));
  const rescanEnvironment = useWorldStore((s) => s.rescanEnvironment);
  const canAdd = useCan("inventory.create");
  const canRescan = useCan("inventory.rescan");
  const canRestore = useCan("restore.start");
  const canProtect = useCan("job.create");
  const canViewJobs = useCan("job.view");

  // envFilter from the global UI store seeds the environment filter (optional).
  const globalEnvFilter = useUiStore((s) => s.envFilter);

  const protectionParam = searchParams.get("protection");
  // The estate tree's current selection — scopes the VM list below it. Null
  // means the whole estate (no scope). Only its key: each scan builds the tree
  // anew, and the VMs under the node are those of the tree as it is now.
  const [scopeKey, setScopeKey] = useState<string | null>(null);
  const [protection, setProtection] = useState<ProtectionFilter>(
    isProtectionStatus(protectionParam) ? protectionParam : "all",
  );
  const [envId, setEnvId] = useState<string>(globalEnvFilter !== "all" ? globalEnvFilter : "all");
  const [os, setOs] = useState<OsFilter>("all");
  const [power, setPower] = useState<PowerFilter>("all");
  const [search, setSearch] = useState("");

  const treeRow = useResizablePanel("altastor.inventory.estate-width", 300);

  // Keep the protection filter in sync if the Dashboard drills in with a new param.
  useEffect(() => {
    if (isProtectionStatus(protectionParam)) setProtection(protectionParam);
  }, [protectionParam]);

  const tree = useMemo(() => buildTree(environments, hosts, vms), [environments, hosts, vms]);

  // A node that is gone, such as a removed environment, leaves the whole estate.
  const scope = useMemo(() => (scopeKey ? findNode(tree, scopeKey) : null), [tree, scopeKey]);
  const scopeVms = useMemo(() => (scope ? new Set(collectVmKeys(scope)) : null), [scope]);

  const envName = useMemo(
    () => new Map(environments.map((e) => [e.id, e.name])),
    [environments],
  );
  const hostName = useMemo(() => new Map(hosts.map((h) => [h.id, h.name])), [hosts]);

  const counts = useMemo(() => countByProtection(vms), [vms]);

  // The jobs that name a VM, for the "Protect / Back up now" action.
  const jobsOfVm = useMemo(
    () =>
      byVm(
        jobs.flatMap((job) => job.vmIds.map((id) => ({ id, environmentId: job.environmentId, jobId: job.id }))),
        (entry) => entry,
      ),
    [jobs],
  );

  // The total size of a VM's restore points, for the Backup size column.
  const backupSizeOf = useMemo(() => {
    const { ofVm } = pointIndex(restorePoints);
    return (vm: VM) => ofVm(vm).reduce((total, point) => total + point.sizeGB, 0);
  }, [restorePoints]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vms.filter((v) => {
      if (scopeVms && !scopeVms.has(vmKey(v))) return false;
      if (protection !== "all" && v.protection !== protection) return false;
      if (envId !== "all" && v.environmentId !== envId) return false;
      if (os !== "all" && v.osFamily !== os) return false;
      if (power !== "all" && v.powerState !== power) return false;
      if (q) {
        const hay = `${v.name} ${v.guestOs} ${v.ipAddress}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [vms, scopeVms, protection, envId, os, power, search]);

  const setProtectionFilter = (next: ProtectionFilter) => {
    setProtection(next);
    const params = new URLSearchParams(searchParams);
    if (next === "all") params.delete("protection");
    else params.set("protection", next);
    setSearchParams(params, { replace: true });
  };

  // The attribute selects on the toolbar.
  const selectFilterCount =
    (envId !== "all" ? 1 : 0) +
    (os !== "all" ? 1 : 0) +
    (power !== "all" ? 1 : 0);

  // What "Clear filters" is allowed to appear for. The protection chips are
  // self-clearing — the "All" chip sits right there in the same control — so a
  // chip alone must not summon a second button that undoes it; that reads as
  // noise every time the operator taps a status. A select, the search box or a
  // tree scope has no such escape hatch beside it, so those do summon it. The
  // button still clears everything, protection included, when it is shown.
  const hasClearableFilters = selectFilterCount > 0 || search.trim() !== "" || scope !== null;

  // The empty state is a different question: "no rows match" is worth offering
  // to undo whatever caused it, chip included.
  const hasActiveFilters = protection !== "all" || hasClearableFilters;

  const resetFilters = () => {
    setProtection("all");
    setEnvId("all");
    setOs("all");
    setPower("all");
    setSearch("");
    setScopeKey(null);
    const params = new URLSearchParams(searchParams);
    params.delete("protection");
    setSearchParams(params, { replace: true });
  };

  // The only way in the UI to pull freshly-discovered hosts/VMs from the
  // hypervisors into the tree — used to live behind "Expand all" on the old
  // Topology tab; now a standalone action next to the estate navigator.
  //
  // Every rescan has a verdict, and a failed one carries the appliance's own
  // reason: "the host rejected the credentials" and "the host did not answer"
  // need different fixes, so the toast must not guess which it was.
  const handleRescan = async () => {
    if (rescanning || environments.length === 0) return;
    setRescanning(true);
    try {
      const results = await Promise.all(environments.map((env) => rescanEnvironment(env.id)));
      const failures = environments.flatMap((env, i) => {
        const r = results[i];
        return r.ok ? [] : [{ name: env.name, reason: r.reason }];
      });
      const total = results.length;
      const answered = total - failures.length;
      if (failures.length === 0) {
        toast.success(t("rescan.doneTitle"), {
          description: t("rescan.doneDesc", { count: total }),
        });
        return;
      }
      const summary =
        answered === 0 ? t("rescan.failedDesc", { count: total }) : t("rescan.partialDesc", { ok: answered, total });
      const description = <RescanFailures summary={summary} failures={failures} />;
      if (answered === 0) {
        toast.error(t("rescan.failedTitle"), { description, duration: FAILED_RESCAN_TOAST_MS });
      } else {
        toast.warning(t("rescan.partialTitle"), { description, duration: FAILED_RESCAN_TOAST_MS });
      }
    } finally {
      setRescanning(false);
    }
  };

  const handleRescanEnvironment = async (env: Environment) => {
    const result = await rescanEnvironment(env.id);
    if (result.ok) {
      toast.success(t("rescan.oneDoneTitle", { name: env.name }), {
        description: t("rescan.oneDoneDesc", { count: result.vmCount }),
      });
    } else {
      toast.error(t("rescan.oneFailedTitle", { name: env.name }), {
        description: result.reason ? (
          <span className="flex flex-col gap-1">
            <span className="break-words">{result.reason}</span>
            <span>{t("rescan.oneFailedDesc")}</span>
          </span>
        ) : (
          t("rescan.oneFailedDesc")
        ),
        duration: result.reason ? FAILED_RESCAN_TOAST_MS : undefined,
      });
    }
  };

  const [deleteEnvTarget, setDeleteEnvTarget] = useState<Environment | null>(null);
  const [backupsEnvTarget, setBackupsEnvTarget] = useState<Environment | null>(null);
  const [editEnvTarget, setEditEnvTarget] = useState<Environment | null>(null);

  const columns = useMemo<ColumnDef<VM, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("table.vm"),
        cell: ({ row }) => {
          const vm = row.original;
          return (
            <div className="flex items-center gap-2.5">
              <VmIcon vm={vm} />
              <div className="min-w-0 max-w-[240px]">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{vm.name}</span>
                  <ProxmoxVmMarks vm={vm} />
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
        id: "host",
        header: t("table.host"),
        accessorFn: (vm) => hostName.get(vm.hostId) ?? vm.hostId,
        cell: ({ row }) => {
          const host = hostName.get(row.original.hostId) ?? row.original.hostId;
          return (
            <Hint label={host}>
              <span className="block max-w-[180px] truncate text-sm text-muted-foreground">
                {host}
              </span>
            </Hint>
          );
        },
      },
      {
        id: "vmSize",
        header: t("table.vmSize"),
        /* The orchestrator reports disk capacity but not per-VM used bytes, so this
         * column falls back to provisioned. The header hint says which number the
         * reader is looking at — the demo world does populate usedGB, and one
         * unlabelled column that silently changes meaning between the two is
         * exactly the kind of thing an operator sizes a repository against. */
        meta: { tooltip: t("table.vmSizeHint") },
        accessorFn: vmSizeGB,
        cell: ({ row }) => (
          <span className="nums text-sm">
            {formatStorage(vmSizeGB(row.original), 0)}
          </span>
        ),
      },
      {
        id: "backupSize",
        header: t("table.backupSize"),
        meta: { tooltip: t("table.backupSizeHint") },
        accessorFn: backupSizeOf,
        cell: ({ row }) => (
          <span className="nums text-sm">
            {row.original.protection === "unknown" ? "—" : formatStorage(backupSizeOf(row.original), 0)}
          </span>
        ),
      },
      {
        accessorKey: "protection",
        header: t("table.protection"),
        meta: { tooltip: t("table.protectionHint") },
        // Severity order so descending surfaces the most exposed VMs first.
        sortingFn: (a, b) => {
          const rank: Record<ProtectionStatus, number> = {
            protected: 0,
            unknown: 1,
            warning: 2,
            unprotected: 3,
          };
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
        header: t("table.lastBackup"),
        meta: { tooltip: t("table.lastBackupHint") },
        sortingFn: (a, b) => {
          const av = a.original.lastBackupAt ? new Date(a.original.lastBackupAt).getTime() : 0;
          const bv = b.original.lastBackupAt ? new Date(b.original.lastBackupAt).getTime() : 0;
          return av - bv;
        },
        cell: ({ row }) => (
          <TimeStamp
            value={row.original.lastBackupAt}
            fallback={row.original.protection === "unknown" ? "—" : undefined}
          />
        ),
      },
      {
        accessorKey: "restorePointCount",
        header: t("table.points"),
        meta: { tooltip: t("table.pointsHint") },
        cell: ({ row }) => (
          <span className="nums text-sm">{row.original.restorePointCount}</span>
        ),
      },
      // Guest OS sits at the END and carries only the family (Windows / Linux /
      // macOS) — the full product string ("Microsoft Windows Server 2022
      // (64-bit)") is the widest value in the table and the least often scanned,
      // so it lives in the hover tooltip instead of a wide column.
      {
        id: "guestOs",
        header: t("table.guestOs"),
        // Sort by the family shown, not the raw product string behind the
        // tooltip — sorting a column by a value it doesn't display is a
        // usability trap ("Windows 11" and "Windows Server 2022" would sort
        // apart under one identical-looking label).
        accessorFn: (vm) => osFamilyLabel(vm.osFamily),
        cell: ({ row }) => {
          const vm = row.original;
          return (
            <Hint label={vm.guestOs || osFamilyLabel(vm.osFamily)}>
              <span className="block truncate text-sm text-muted-foreground">
                {osFamilyLabel(vm.osFamily)}
              </span>
            </Hint>
          );
        },
      },
      {
        id: "action",
        header: "",
        enableSorting: false,
        cell: ({ row }) => {
          const vm = row.original;
          // The row itself is clickable, so each link stops the click from also
          // reaching the row's own navigation.
          if (vm.protection === "protected") {
            if (!canRestore) return null;
            return (
              <Button
                asChild
                variant="ghost"
                size="sm"
                className="text-muted-foreground opacity-100 transition-opacity sm:opacity-0 sm:group-hover/row:opacity-100 sm:group-focus-within/row:opacity-100 sm:focus-visible:opacity-100"
              >
                <Link to={restoreLink(vm)} onClick={(e) => e.stopPropagation()}>
                  {t("actions.restore")}
                </Link>
              </Button>
            );
          }
          const coveringJob = jobsOfVm(vm)[0]?.jobId;
          // A template is kept to clone VMs from and never runs, so it is not
          // offered for protection (ABR-741); a job can still include it.
          if (!coveringJob && vm.proxmox?.template) return null;
          if (coveringJob ? !canViewJobs : !canProtect) return null;
          return (
            <Button asChild variant="subtle" size="sm">
              <Link
                to={coveringJob ? `/jobs/${coveringJob}` : newBackupJobPath(vm)}
                onClick={(e) => e.stopPropagation()}
              >
                <Shield className="h-3.5 w-3.5" />
                {t("actions.protect")}
              </Link>
            </Button>
          );
        },
      },
    ],
    [envName, hostName, jobsOfVm, backupSizeOf, t, canRestore, canProtect, canViewJobs],
  );

  const runningCount = vms.filter((v) => v.powerState === "running").length;
  // How much data is actually exposed, not just how many VMs are. A count of
  // three unprotected VMs says nothing about whether that is a scratch box or
  // the file server — the strip's percentage is a share, and this is its
  // magnitude. Used bytes where the orchestrator reports them, provisioned
  // where it doesn't, matching the VM size column's own fallback.
  const exposedGB = useMemo(
    () => totalVmSizeGB(vms.filter((v) => v.protection !== "protected")),
    [vms],
  );

  if (!ready) return <ListSkeleton title={t("page.title")} />;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("page.title")}
        description={t("header.description", {
          vms: countOf("virtualMachine", vms.length),
          envs: countOf("environment", environments.length),
          running: runningCount,
        })}
        actions={
          <>
            {/* Default size (h-9), not sm (h-8): the header actions and every
                control on the toolbar below settle on one height. */}
            {canRescan && (
              <Hint label={t("rescan.tooltip")}>
                <Button
                  variant="outline"
                  onClick={() => void handleRescan()}
                  disabled={rescanning || environments.length === 0}
                >
                  <RefreshCw className={cn("h-4 w-4", rescanning && "animate-spin")} />
                  {rescanning ? t("rescan.running") : t("actions.rescanAll")}
                </Button>
              </Hint>
            )}
            {canAdd && (
              <Button onClick={() => setAddEnvOpen(true)}>
                <Plus className="h-4 w-4" />
                {t("actions.addEnvironment")}
              </Button>
            )}
          </>
        }
      />

      {/* One compact coverage line — proportion + %, not a KPI grid restating the dashboard. */}
      {counts.unknown === 0 && (
        <ProtectionCoverageStrip
          counts={counts}
          total={vms.length}
          running={runningCount}
          exposedGB={exposedGB}
        />
      )}

      {/* Toolbar. The filters used to hide behind a "Filters" popover while
          Backup jobs put its filter inline beside a wide search — same job, two
          grammars. This is the Backup jobs grammar: a search that takes the
          slack, the selects beside it, nothing hidden.

          Two tiers, not one row. Protection is the estate's primary
          segmentation and stays a control of its own; the selects narrow within
          it. Below `lg` the search takes its own line and the selects wrap in
          pairs — full width below `sm`. */}
      <div className="space-y-3">
        {counts.unknown === 0 && (
          <ProtectionFilterChips
            value={protection}
            counts={counts}
            total={vms.length}
            onChange={setProtectionFilter}
          />
        )}

        <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
          {/* The 16rem floor is what makes the row wrap instead of collapse: a
              search box you cannot read your own query in is worse than a
              second line. */}
          <div className="relative min-w-[16rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("search.vmsPlaceholder")}
              className="pl-9"
              aria-label={t("search.vmsAria")}
            />
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Select value={envId} onValueChange={setEnvId}>
              <SelectTrigger
                id="filter-environment"
                aria-label={t("filters.environment")}
                className="w-full sm:w-40"
              >
                <SelectValue placeholder={t("filters.placeholderEnvironment")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("filters.allEnvironments")}</SelectItem>
                {environments.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={os} onValueChange={(v) => setOs(v as OsFilter)}>
              <SelectTrigger id="filter-os" aria-label={t("filters.os")} className="w-full sm:w-40">
                <SelectValue placeholder={t("filters.placeholderOs")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("filters.allOs")}</SelectItem>
                <SelectItem value="windows">{t("filters.windows")}</SelectItem>
                <SelectItem value="linux">{t("filters.linux")}</SelectItem>
                <SelectItem value="macos">{t("filters.macos")}</SelectItem>
                <SelectItem value="unknown">{t("filters.unknown")}</SelectItem>
              </SelectContent>
            </Select>

            <Select value={power} onValueChange={(v) => setPower(v as PowerFilter)}>
              <SelectTrigger id="filter-power" aria-label={t("filters.power")} className="w-full sm:w-40">
                <SelectValue placeholder={t("filters.placeholderPower")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("filters.anyPower")}</SelectItem>
                {(Object.keys(POWER_META) as VM["powerState"][]).map((p) => (
                  <SelectItem key={p} value={p}>
                    {POWER_META[p].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {hasClearableFilters && (
              <Button variant="ghost" onClick={resetFilters} className="text-muted-foreground">
                <X className="h-3.5 w-3.5" />
                {t("filters.clear")}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Body: the estate tree on the left, scoping the VM list on the right. */}
      <div
        ref={treeRow.rowRef}
        className="grid gap-4 lg:grid-cols-[var(--estate-w)_minmax(0,1fr)]"
        style={{ "--estate-w": `${treeRow.width}px` } as React.CSSProperties}
      >
        {/* `relative` anchors the drag strip, which sits in the grid gap. */}
        <Card className="relative h-max overflow-visible">
          <ScopeHeader scope={scope} onClear={() => setScopeKey(null)} total={vms.length} />
          <div className="max-h-[64vh] overflow-y-auto overflow-x-hidden p-2">
            <EstateTree
              tree={tree}
              selectedKey={scope?.key ?? null}
              onSelectScope={(node) => setScopeKey(node.key)}
              onEditEnvironment={setEditEnvTarget}
              onRescanEnvironment={(env) => void handleRescanEnvironment(env)}
              onDeleteEnvironment={setDeleteEnvTarget}
              onShowInventoryBackups={setBackupsEnvTarget}
            />
          </div>
          <ResizeHandle
            width={treeRow.width}
            onCommit={treeRow.commit}
            onReset={treeRow.reset}
            label={t("estate.resizeLabel")}
          />
        </Card>

        <div className="min-w-0">
          <DataTable
            columns={columns}
            data={filtered}
            // Two environments can list one VM (an ESXi host and its vCenter).
            getRowId={(v) => `${v.environmentId}:${v.id}`}
            onRowClick={(v) => navigate(vmPath(v))}
            initialSorting={[{ id: "protection", desc: true }]}
            pageSize={10}
            // Narrowing the estate should show the result from the top; a
            // background refresh of the same VMs should not move the page.
            resetPageKey={`${scope?.key ?? ""}|${protection}|${envId}|${os}|${power}|${search.trim()}`}
            rowClassName={() => "group/row"}
            emptyState={
              <EmptyState
                icon={Server}
                title={hasActiveFilters ? t("empty.vmsFilteredTitle") : t("empty.vmsTitle")}
                description={hasActiveFilters ? t("empty.vmsFilteredDesc") : t("empty.vmsDesc")}
                action={
                  hasActiveFilters ? (
                    <Button variant="outline" size="sm" onClick={resetFilters}>
                      {t("empty.clearFilters")}
                    </Button>
                  ) : undefined
                }
                compact
              />
            }
          />
        </div>
      </div>

      <AddEnvironmentDialog open={addEnvOpen} onOpenChange={setAddEnvOpen} />
      <EditEnvironmentDialog
        environment={editEnvTarget}
        open={editEnvTarget !== null}
        onOpenChange={(o) => !o && setEditEnvTarget(null)}
      />
      <DeleteEnvironmentDialog
        environment={deleteEnvTarget}
        open={deleteEnvTarget !== null}
        onOpenChange={(o) => !o && setDeleteEnvTarget(null)}
      />
      <InventoryBackupsDialog environment={backupsEnvTarget} onClose={() => setBackupsEnvTarget(null)} />
    </div>
  );
}

/* --------------------------------- scope ---------------------------------- */

function ScopeHeader({
  scope,
  onClear,
  total,
}: {
  scope: TreeNode | null;
  onClear: () => void;
  total: number;
}) {
  const { t } = useTranslation("inventory");
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
      <button
        type="button"
        onClick={onClear}
        aria-current={scope === null ? "true" : undefined}
        className={cn(
          "flex items-center gap-2 px-1.5 py-1 text-left text-sm transition-colors",
          scope === null ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Server className="h-4 w-4" />
        {t("scope.allVms")}
        <span className="nums text-xs text-muted-foreground">{total}</span>
      </button>
      {scope !== null && (
        <Button variant="ghost" size="sm" className="h-7 text-muted-foreground" onClick={onClear}>
          <X className="h-3.5 w-3.5" />
          {t("common:actions.clear")}
        </Button>
      )}
    </div>
  );
}

