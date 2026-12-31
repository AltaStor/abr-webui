// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useCallback, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { motion } from "framer-motion";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import {
  Activity,
  CalendarClock,
  Layers,
  Loader2,
  Play,
  Power,
  Plus,
  Search,
  Trash2,
  X,
  type LucideIcon,
} from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { ListSkeleton } from "@/components/ListSkeleton";
import { DataTable } from "@/components/DataTable";
import { StatusPill } from "@/components/StatusPill";
import { TimeStamp } from "@/components/TimeStamp";
import { KpiBand } from "@/components/KpiBand";
import { KpiCard } from "@/components/KpiCard";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Hint } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { formatCountdown, formatDateTime, formatDuration, formatFullDateTime, formatRelative } from "@/lib/format";
import { useMinute } from "@/lib/useMinute";
import { JOB_DISABLED_META, JOB_NEVER_RUN_META, SESSION_META, lastRunMeta } from "@/lib/status";
import { JobDisabledMark } from "./components/JobDisabledMark";
import { ClockAheadMark } from "./components/ClockAheadMark";
import { LastRunCounts } from "./components/RunOutcome";
import { useMayDo } from "@/lib/job-rights";
import { useCan, useCanAny } from "@/store/permissions";
import { hasRead } from "@/store/selectors";
import { hasInventoryBackups } from "@/lib/inventory-backup";
import { useWorldStore } from "@/store/world";
import type { BackupJob, JobType, SessionStatus } from "@/types";
import { DatabaseBackup } from "@/lib/icons";
import { copyJobVmIds } from "@/lib/backup-copy";
import { sourceJobProblem, jobPlatformLookup } from "@/lib/replication";
import { replicaOf } from "./components/DeleteJobDialog";
import { accentColor, jobHasActiveRun, jobScheduleLabel, jobTypeMeta, runsRefusedReason } from "./lib";
import { useJobActions } from "./useJobActions";
import { JobActionsMenu } from "./components/JobActionsMenu";
import { CancelRunDialog } from "@/components/CancelRunButton";
import { DeleteJobDialog } from "./components/DeleteJobDialog";
import { BackupsTab } from "./components/BackupsTab";
import { utcTitle } from "@/lib/time";
import { isOpen, runsByJob, type JobRun } from "@/lib/job-runs";

type TabValue = "jobs" | "backups";

/**
 * The "Last run status" filter, in the SAME vocabulary the column renders.
 *
 * It used to speak its own dialect — "Healthy" / "Needs attention" for pills
 * labelled Success / Warning / Failed, and a "Disabled" option that filtered
 * the Schedule column instead of this one, so picking it hid every row whose
 * last run had actually succeeded. Both halves are fixed here: the options are
 * derived from the very metas the pills are drawn from (so they cannot drift
 * apart again), and a job's enablement — which is not a run outcome, see
 * JOB_DISABLED_META — moved to its own control below.
 */
type RunStatusFilter = "all" | SessionStatus | "never";

/** Column order, and therefore filter order. "never" is the pill a job with no
 *  runs yet wears (JOB_NEVER_RUN_META), so it is a value of this column too. */
const RUN_STATUS_VALUES: SessionStatus[] = ["success", "warning", "failed", "stopped", "running", "queued"];

/** Enablement, filtered on its own and labelled as what it is. */
type ScheduleFilter = "all" | "enabled" | "disabled";

const SCHEDULE_FILTERS: { value: ScheduleFilter; labelKey: string }[] = [
  { value: "all", labelKey: "filters.schedule.all" },
  { value: "enabled", labelKey: "filters.schedule.enabled" },
  { value: "disabled", labelKey: "filters.schedule.disabled" },
];

/** The kinds of job, filtered and listed by the names `jobTypeMeta` gives them. */
const JOB_TYPES: JobType[] = ["backup", "backup-copy", "replication", "config-backup", "inventory-backup"];

function matchesRunStatus(job: BackupJob, filter: RunStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "never") return job.lastStatus === null;
  return job.lastStatus === filter;
}

function matchesSchedule(job: BackupJob, filter: ScheduleFilter): boolean {
  if (filter === "all") return true;
  return filter === "disabled" ? job.state === "disabled" : job.state !== "disabled";
}

export default function JobsPage() {
  const { t } = useTranslation("jobs");
  useMinute();
  const navigate = useNavigate();
  // Backup, backup copy and replication jobs, side by side: each is set up,
  // run and watched the same way.
  const jobs = useWorldStore((s) => s.jobs);
  // Their names only: the room on a repository's disk is not shown here, and it
  // changes with nearly every poll, which built the whole table anew.
  const repoNames = useWorldStore(useShallow((s) => new Map(s.repositories.map((r) => [r.id, r.name]))));
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const environments = useWorldStore((s) => s.environments);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const ready = useWorldStore(hasRead("jobs", "sessions"));
  const vms = useWorldStore((s) => s.vms);
  const sessions = useWorldStore((s) => s.sessions);
  const runJob = useWorldStore((s) => s.runJob);
  const startingJobIds = useWorldStore((s) => s.startingJobIds);
  const setJobEnabled = useWorldStore((s) => s.setJobEnabled);
  const deleteJob = useWorldStore((s) => s.deleteJob);
  const canViewJobs = useCan("job.view");
  const canViewBackups = useCan("backup.view");
  const canCreate = useCan("job.create");
  const mayDo = useMayDo();
  const canSelect = useCanAny("job.start", "job.edit", "job.delete");
  const { run: startJob, setEnabled, remove } = useJobActions("list");
  // A config-backup job writes the whole configuration under a password of
  // its editor's, so the appliance also asks for the right to export it.
  const canExport = useCan("system.export");
  // The backups of an inventory-backup job hold a cluster's keys: making one
  // takes the right to open them (ABR-813).
  const canOpenInventoryBackups = useCan("inventory_backup.open");

  // Two views on one page: the schedules ("Backup jobs") and the stored restore
  // points independent of any job ("Backups", formerly its own /backups page).
  // The tab lives in the URL so it survives reloads and is deep-linkable.
  const [searchParams, setSearchParams] = useSearchParams();
  // A role that reads only one of the two gets that one, whatever the URL says.
  const tab: TabValue = (searchParams.get("tab") === "backups" && canViewBackups) || !canViewJobs ? "backups" : "jobs";
  const setTab = (v: string) => {
    const next = new URLSearchParams(searchParams);
    if (v === "jobs") next.delete("tab");
    else next.set("tab", v);
    setSearchParams(next, { replace: true });
  };

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<RunStatusFilter>("all");
  const [scheduleFilter, setScheduleFilter] = useState<ScheduleFilter>("all");
  const [typeFilter, setTypeFilter] = useState<JobType | "all">("all");
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [deleteTarget, setDeleteTarget] = useState<BackupJob | null>(null);
  const [cancelTarget, setCancelTarget] = useState<JobRun | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  // A backup job needs somewhere to read from and somewhere to write to —
  // gate the create action rather than let the wizard open onto a dead end
  // (no VMs to select, no repository to store into). While the repositories
  // are still loading none is missing yet, and the form waits for them.
  const noEnvironments = environments.length === 0;
  const noRepositories = repositoriesReady && repoNames.size === 0;
  const addJobBlockedReason =
    noEnvironments && noRepositories
      ? t("page.addJobNeedsBoth")
      : noEnvironments
        ? t("page.addJobNeedsEnv")
        : noRepositories
          ? t("page.addJobNeedsRepo")
          : null;
  // A copy job needs backups to copy, and a repository other than theirs.
  const addCopyJobBlockedReason =
    !jobs.some((j) => j.type === "backup") && restorePoints.length === 0
      ? t("page.addCopyJobNeedsBackups")
      : repositoriesReady && repoNames.size < 2
        ? t("page.addCopyJobNeedsRepo")
        : null;
  // A replica is built from a backup job of one VM that has a restore point.
  const platformOf = jobPlatformLookup(vms, environments);
  const addReplicationJobBlockedReason = jobs.some((j) => sourceJobProblem(j, restorePoints, platformOf) === null)
    ? null
    : t("page.addReplicationJobNeedsSource");

  /* How many VMs a job covers. A copy job that picked none copies every VM its
   * sources back up, which is what it counts. */
  const vmCountByJob = useMemo(() => {
    const world = { jobs, restorePoints, vms };
    return new Map(jobs.map((j) => [j.id, copyJobVmIds(j, world).length]));
  }, [jobs, restorePoints, vms]);

  /* The runs of each job, as far back as the console has read them. */
  const runsOf = useMemo(() => runsByJob(sessions, jobs), [sessions, jobs]);

  const filtered = useMemo(
    () =>
      jobs.filter(
        (j) =>
          (typeFilter === "all" || j.type === typeFilter) &&
          matchesRunStatus(j, statusFilter) &&
          matchesSchedule(j, scheduleFilter),
      ),
    [jobs, typeFilter, statusFilter, scheduleFilter],
  );

  /* Labels come from the same metas the pills use, so the option a reader picks
   * is character-for-character the word they saw in the column. */
  const runStatusFilters = useMemo(
    () => [
      { value: "all" as const, label: t("filters.status.all") },
      ...RUN_STATUS_VALUES.map((v) => ({ value: v, label: SESSION_META[v].label })),
      { value: "never" as const, label: JOB_NEVER_RUN_META.label },
    ],
    [t],
  );

  /* ----------------------------- summary strip ---------------------------- */
  const runningCount = jobs.filter((j) => j.state === "running").length;
  const activeJobs = jobs.filter((j) => j.state !== "disabled");
  const nextRunAt = jobs
    .filter((j) => j.nextRunAt)
    .map((j) => new Date(j.nextRunAt as string).getTime())
    .sort((a, b) => a - b)[0];

  /* ------------------------------- actions ------------------------------- */
  const selectedIds = Object.keys(rowSelection).filter((id) => rowSelection[id]);
  const selectedJobs = jobs.filter((j) => selectedIds.includes(j.id));
  /* Each action takes the jobs of the selection that the user's role allows it
   * for, and says which it leaves out. */
  const [runnable, switchable, deletable] = (["run", "edit", "delete"] as const).map((action) =>
    selectedJobs.filter((j) => mayDo(action, j)),
  );
  const leftOut = (taken: BackupJob[]): string | null => {
    const names = selectedJobs.filter((j) => !taken.includes(j)).map((j) => j.name);
    return names.length ? t("bulk.leftOut", { names: names.join(", ") }) : null;
  };
  /** What came of it, and under it the jobs that were left out. */
  const bulkNote = (said: string | undefined, taken: BackupJob[]) => (
    <span className="whitespace-pre-line">{[said, leftOut(taken)].filter(Boolean).join("\n")}</span>
  );
  // Read live, so a run that starts while a confirmation is open still blocks it.
  const runningSelected = deletable.filter((j) => jobHasActiveRun(j, sessions)).length;
  const liveDeleteTarget = deleteTarget ? (jobs.find((j) => j.id === deleteTarget.id) ?? deleteTarget) : null;

  const [bulkStarting, setBulkStarting] = useState(false);
  const bulkRun = async () => {
    const refused: Parameters<typeof runsRefusedReason>[0] = [];
    setBulkStarting(true);
    for (const job of runnable) {
      const run = await runJob(job.id);
      if (!run.sessionId) refused.push({ job, run });
    }
    setBulkStarting(false);
    const [total, started] = [runnable.length, runnable.length - refused.length];
    if (refused.length === 0) {
      toast.success(t("toast.bulkStarted", { count: started }), {
        description: bulkNote(t("toast.bulkStartedAll"), runnable),
      });
    } else {
      const title = started ? t("toast.bulkStartedPartial", { started, total }) : t("toast.bulkNotStarted", { count: total });
      (started ? toast.warning : toast.error)(title, {
        description: bulkNote(runsRefusedReason(refused), runnable),
        duration: 12000,
      });
    }
    setRowSelection({});
  };
  // Disable acts on the selection as a whole or not at all: an already-disabled
  // job in the selection blocks the action (the bulk bar greys it out and names
  // the reason) rather than being silently skipped, so the toast can never
  // report a count that doesn't match what the user selected.
  const alreadyDisabled = switchable.filter((j) => j.state === "disabled");
  const disableBlocked = alreadyDisabled.length > 0;
  const bulkDisable = async () => {
    if (disableBlocked || switchable.length === 0) return;
    const results = await Promise.allSettled(switchable.map((job) => setJobEnabled(job.id, false)));
    const disabled = results.filter((r) => r.status === "fulfilled").length;
    if (disabled === switchable.length) {
      toast.success(t("toast.bulkDisabled", { count: disabled }), { description: bulkNote(undefined, switchable) });
    } else {
      toast.warning(t("toast.bulkDisabledPartial", { disabled, total: switchable.length }), {
        description: bulkNote(t("toast.bulkDisabledPartialDesc"), switchable),
      });
    }
    setRowSelection({});
  };
  const bulkDelete = async () => {
    if (runningSelected > 0) return;
    const results = await Promise.allSettled(deletable.map((job) => deleteJob(job.id)));
    const deleted = results.filter((r) => r.status === "fulfilled").length;
    if (deleted === deletable.length) {
      toast.success(t("toast.bulkDeleted", { count: deleted }), {
        description: bulkNote(t("toast.pointsSafe"), deletable),
      });
    } else {
      toast.warning(t("toast.bulkDeletedPartial", { deleted, total: deletable.length }), {
        description: bulkNote(t("toast.bulkDeletedPartialDesc"), deletable),
      });
    }
    setRowSelection({});
  };

  /* Where a job writes: one repository, or each of a config-backup or inventory-backup job's. */
  const repositoryNames = useCallback(
    (job: BackupJob): string[] => {
      const settings = job.configBackup ?? job.inventoryBackup;
      return settings
        ? settings.repositories.map((r) => repoNames.get(r.id) ?? r.name ?? r.id)
        : [repoNames.get(job.repositoryId) ?? ""].filter(Boolean);
    },
    [repoNames],
  );

  /* ------------------------------- columns ------------------------------- */
  const columns = useMemo<ColumnDef<BackupJob, unknown>[]>(() => {
    const cols: ColumnDef<BackupJob, unknown>[] = [
      {
        id: "select",
        size: 36,
        enableSorting: false,
        header: ({ table }) => (
          <span onClick={(e) => e.stopPropagation()} className="flex">
            <Checkbox
              checked={
                table.getIsAllRowsSelected()
                  ? true
                  : table.getIsSomeRowsSelected()
                    ? "indeterminate"
                    : false
              }
              onCheckedChange={(v) => table.toggleAllRowsSelected(!!v)}
              aria-label={t("table.selectAll")}
            />
          </span>
        ),
        cell: ({ row }) => (
          <span onClick={(e) => e.stopPropagation()} className="flex">
            <Checkbox
              checked={row.getIsSelected()}
              onCheckedChange={(v) => row.toggleSelected(!!v)}
              aria-label={t("table.selectRow", { name: row.original.name })}
            />
          </span>
        ),
      },
      {
        id: "name",
        header: t("table.job"),
        meta: { tooltip: t("table.jobHint") },
        /* The chip has to be searchable too, or filtering the table hides the very
         * rows the reader was looking for. */
        accessorFn: (j) => `${j.name} ${j.scopeSummary}${j.state === "disabled" ? ` ${JOB_DISABLED_META.label}` : ""}`,
        cell: ({ row }) => {
          const job = row.original;
          const { icon: TypeIcon, label } = jobTypeMeta(job.type);
          /* Enablement rides with the job's identity, not with its last result —
             that column is about the run, and only the run. It reads as the whole
             row going quiet (see `rowClassName`), so the accent drops out here
             too; the mark beside the name is what survives greyscale. */
          const off = job.state === "disabled";
          return (
            <div className="flex items-center gap-2.5">
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center bg-muted/60"
                title={label}
              >
                <TypeIcon
                  className={cn("h-3.5 w-3.5", off && "text-muted-foreground")}
                  style={off ? undefined : { color: accentColor(job.accent) }}
                  aria-label={label}
                />
              </span>
              <div className="min-w-0">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{job.name}</span>
                  {/* Icon alone: the Schedule column already prints the word for these rows. */}
                  {off && <JobDisabledMark showLabel={false} />}
                </span>
                <p className="truncate text-xs text-muted-foreground">{job.scopeSummary}</p>
              </div>
            </div>
          );
        },
      },
      {
        id: "status",
        header: t("table.lastRunStatus"),
        meta: { tooltip: t("table.lastRunStatusHint") },
        /* Outcome only — disabling a job must not rewrite the history of its runs,
         * for the sort key any more than for the pill. */
        accessorFn: (j) => j.lastStatus ?? "",
        cell: ({ row }) => (
          <div>
            <StatusPill meta={lastRunMeta(row.original.lastStatus)} size="sm" />
            <LastRunCounts run={row.original.lastRun} />
          </div>
        ),
      },
      {
        id: "schedule",
        header: t("table.schedule"),
        meta: { tooltip: t("table.scheduleHint") },
        accessorFn: (j) => jobScheduleLabel(j),
        cell: ({ row }) => <span className="text-sm text-muted-foreground">{jobScheduleLabel(row.original)}</span>,
      },
      {
        id: "lastRun",
        header: t("table.lastRun"),
        meta: { tooltip: t("table.lastRunHint") },
        accessorFn: (j) => (j.lastRunAt ? new Date(j.lastRunAt).getTime() : 0),
        cell: ({ row }) => {
          const job = row.original;
          if (!job.lastRunAt) {
            return <span className="nums text-sm text-muted-foreground">{formatRelative(null)}</span>;
          }
          // A run in flight has no finish time — so there is no honest pair to
          // print. Say when it started and leave it at that; its progress is
          // already on the status pill.
          const runs = runsOf.get(job.id) ?? [];
          const running = runs.find(isOpen);
          if (running || job.lastStatus === "running") {
            const startedAt = running?.startedAt ?? job.lastRun?.startedAt ?? job.lastRunAt;
            return (
              <div className="min-w-0">
                <span className="nums block text-sm text-muted-foreground">{formatRelative(startedAt)}</span>
                <Hint
                  label={
                    <span className="block space-y-0.5">
                      <span className="block">{t("table.lastRunStarted", { value: formatDateTime(startedAt) })}</span>
                      <span className="block text-muted-foreground">{utcTitle(startedAt)}</span>
                      <span className="block">{t("table.lastRunInProgress")}</span>
                    </span>
                  }
                >
                  <span
                    tabIndex={0}
                    className="nums block whitespace-nowrap text-[11px] text-muted-foreground"
                  >
                    {t("table.lastRunRunningSince", { value: formatDateTime(startedAt) })}
                  </span>
                </Hint>
              </div>
            );
          }
          // The server's account of the run, or its sessions where it gives
          // none (a configuration backup job). Without both only the start is
          // known. One time, labelled, and how long it took: a start → end pair
          // of two equal minutes read as a range that is not one (ABR-691).
          const last = job.lastRun?.finishedAt ? job.lastRun : runs.find((run) => run.finishedAt);
          const startedAt = last?.startedAt ?? job.lastRunAt;
          const finishedAt = last?.finishedAt;
          const took =
            finishedAt && formatDuration(Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000));
          return (
            <div className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="nums block text-sm text-muted-foreground">{formatRelative(job.lastRunAt)}</span>
                <ClockAheadMark warnings={job.clockWarnings} />
              </span>
              <Hint
                label={
                  <span className="block space-y-0.5">
                    <span className="block">{t("table.lastRunStarted", { value: formatDateTime(startedAt) })}</span>
                    {finishedAt && (
                      <span className="block">{t("table.lastRunFinished", { value: formatDateTime(finishedAt) })}</span>
                    )}
                    <span className="block text-muted-foreground">{utcTitle(finishedAt ?? startedAt)}</span>
                    {took && <span className="block">{t("table.lastRunDuration", { value: took })}</span>}
                  </span>
                }
              >
                <span
                  tabIndex={0}
                  className="nums block whitespace-nowrap text-[11px] text-muted-foreground"
                >
                  {took
                    ? t("table.lastRunStartedTook", { value: formatDateTime(startedAt), duration: took })
                    : t("table.lastRunStarted", { value: formatDateTime(startedAt) })}
                </span>
              </Hint>
            </div>
          );
        },
      },
      {
        id: "nextRun",
        header: t("table.nextRun"),
        meta: { tooltip: t("table.nextRunHint") },
        accessorFn: (j) => (j.nextRunAt ? new Date(j.nextRunAt).getTime() : Number.MAX_SAFE_INTEGER),
        // Relative answers "how soon"; the absolute answers "which slot" — the
        // pair the Last run column already prints, so a schedule reads the same
        // way in both directions.
        cell: ({ row }) => (
          <TimeStamp value={row.original.nextRunAt} fallback={t("common:generic.na")} weekday />
        ),
      },
      {
        id: "objects",
        header: t("table.objects"),
        meta: { tooltip: t("table.objectsHint") },
        accessorFn: (j) => vmCountByJob.get(j.id) ?? j.vmIds.length,
        // The configuration is no VM: a 0 there would read as a job that
        // protects nothing.
        cell: ({ row }) => (
          <span className="nums text-sm tabular-nums">
            {row.original.type === "config-backup" || row.original.type === "inventory-backup"
              ? "—"
              : (vmCountByJob.get(row.original.id) ?? row.original.vmIds.length)}
          </span>
        ),
      },
      {
        id: "repository",
        header: t("table.repository"),
        meta: { tooltip: t("table.repositoryHint") },
        enableSorting: false,
        accessorFn: (j) => repositoryNames(j).join(" ") || "—",
        cell: ({ row }) => {
          const names = repositoryNames(row.original);
          if (names.length === 0 && !repositoriesReady) return <Skeleton className="h-4 w-24" />;
          return (
            <div className="flex items-center gap-1.5" title={names.join(", ")}>
              <span className="truncate text-sm text-muted-foreground">{names[0] ?? t("common:generic.na")}</span>
              {names.length > 1 && <span className="nums shrink-0 text-xs text-muted-foreground">+{names.length - 1}</span>}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "",
        size: 44,
        enableSorting: false,
        cell: ({ row }) => {
          const running = runsOf.get(row.original.id)?.find(isOpen);
          return (
          <div className="flex justify-end">
            <JobActionsMenu
              job={row.original}
              starting={startingJobIds.includes(row.original.id)}
              onRun={mayDo("run", row.original) ? () => startJob(row.original) : undefined}
              onRunFull={mayDo("run", row.original) ? () => startJob(row.original, true) : undefined}
              onStopRun={
                // Offered only against a real in-flight session: `job.state`
                // alone would put a stop on a job whose run the appliance has
                // already closed but whose row hasn't caught up.
                running && mayDo("stop", row.original) ? () => setCancelTarget(running) : undefined
              }
              onEdit={mayDo("edit", row.original) ? () => navigate(`/jobs/${row.original.id}/edit`) : undefined}
              onToggleEnabled={mayDo("edit", row.original) ? (enabled) => setEnabled(row.original, enabled) : undefined}
              onDelete={mayDo("delete", row.original) ? () => setDeleteTarget(row.original) : undefined}
              deleteBlocked={jobHasActiveRun(row.original, sessions)}
            />
          </div>
          );
        },
      },
    ];
    return cols;
  }, [repositoryNames, repositoriesReady, runsOf, sessions, vmCountByJob, startingJobIds, t, navigate, mayDo, startJob, setEnabled]);

  if (!ready) return <ListSkeleton title={t("page.title")} description={t("page.description")} />;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        /* Five buttons need the whole line until the window is very wide:
           beside the title they take over a thousand pixels. */
        className="sm:flex-col sm:items-start min-[1760px]:flex-row min-[1760px]:items-end"
        actions={
          tab === "jobs" && (canCreate || canExport) ? (
            <>
              {canCreate && canOpenInventoryBackups && (
                <AddJobButton
                  blockedReason={
                    !environments.some(hasInventoryBackups)
                      ? t("page.addInventoryJobNeedsInventory")
                      : noRepositories
                        ? t("page.addInventoryJobNeedsRepo")
                        : null
                  }
                  onClick={() => navigate("/jobs/new/inventory-backup")}
                  label={t("page.addInventoryJob")}
                  variant="outline"
                />
              )}
              {canExport && (
                <AddJobButton
                  blockedReason={noRepositories ? t("page.addConfigJobNeedsRepo") : null}
                  onClick={() => navigate("/jobs/new/config-backup")}
                  label={t("page.addConfigJob")}
                  variant="outline"
                />
              )}
              {canCreate && (
                <>
                  <AddJobButton
                    blockedReason={addReplicationJobBlockedReason}
                    onClick={() => navigate("/jobs/new/replication")}
                    label={t("page.addReplicationJob")}
                    variant="outline"
                  />
                  <AddJobButton
                    blockedReason={addCopyJobBlockedReason}
                    onClick={() => navigate("/jobs/new/backup-copy")}
                    label={t("page.addCopyJob")}
                    variant="outline"
                  />
                  <AddJobButton blockedReason={addJobBlockedReason} onClick={() => navigate("/jobs/new/backup")} />
                </>
              )}
            </>
          ) : undefined
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {canViewJobs && (
            <TabsTrigger value="jobs">
              {t("tabs.jobs")}
              <TabCount value={jobs.length} active={tab === "jobs"} />
            </TabsTrigger>
          )}
          {canViewBackups && (
            <TabsTrigger value="backups">
              {t("tabs.backups")}
              <TabCount value={restorePoints.length} active={tab === "backups"} />
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="jobs" className="space-y-4">
      {/* Summary strip */}
      <KpiBand className="sm:grid-cols-3 xl:grid-cols-3">
        <KpiCard
          icon={Layers}
          tone="neutral"
          label={t("stats.totalJobs")}
          value={jobs.length}
          hint={t("stats.activeCount", { count: activeJobs.length })}
        />
        <KpiCard
          icon={runningCount ? Loader2 : Activity}
          iconSpin={runningCount > 0}
          tone={runningCount ? "info" : "muted"}
          label={t("stats.runningNow")}
          value={runningCount}
          hint={runningCount ? t("stats.streamingLive") : t("stats.idle")}
        />
        <KpiCard
          icon={CalendarClock}
          tone={nextRunAt ? "neutral" : "muted"}
          label={t("stats.nextRun")}
          value={nextRunAt ? formatCountdown(new Date(nextRunAt).toISOString()) : t("common:generic.na")}
          hint={
            nextRunAt
              ? t("stats.scheduled", { abs: formatFullDateTime(new Date(nextRunAt).toISOString()) })
              : t("stats.nothingQueued")
          }
          hintTitle={nextRunAt ? utcTitle(nextRunAt) : undefined}
        />
      </KpiBand>

      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("toolbar.searchPlaceholder")}
            className="pl-9"
            aria-label={t("toolbar.searchLabel")}
          />
        </div>
        <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as JobType | "all")}>
          <SelectTrigger className="w-full sm:w-48" aria-label={t("toolbar.filterByType")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("filters.type.all")}</SelectItem>
            {JOB_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {jobTypeMeta(type).label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as RunStatusFilter)}>
          <SelectTrigger className="w-full sm:w-48" aria-label={t("toolbar.filterByStatus")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {runStatusFilters.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={scheduleFilter} onValueChange={(v) => setScheduleFilter(v as ScheduleFilter)}>
          <SelectTrigger className="w-full sm:w-44" aria-label={t("toolbar.filterBySchedule")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SCHEDULE_FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {t(f.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Bulk action bar */}
      {selectedIds.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-wrap items-center gap-2 border border-primary/30 bg-primary/[0.06] px-3 py-2"
        >
          <span className="text-sm font-medium">
            {t("bulk.selected", { count: selectedIds.length })}
          </span>
          <span className="h-4 w-px bg-border" />
          {runnable.length > 0 && (
            <BulkButton icon={Play} label={t("bulk.run")} note={leftOut(runnable)} onClick={bulkRun} disabled={bulkStarting} />
          )}
          {switchable.length > 0 && (
            <BulkButton
              // Power, not Pause: Play/Pause is the transport pair, and Run sits beside it with Play.
              icon={Power}
              label={t("common:actions.disable")}
              blocked={
                !disableBlocked
                  ? null
                  : alreadyDisabled.length === switchable.length
                    ? t("bulk.disableAllAlreadyDisabled", { count: switchable.length })
                    : t("bulk.disableSomeAlreadyDisabled", { count: alreadyDisabled.length, total: switchable.length })
              }
              note={leftOut(switchable)}
              onClick={bulkDisable}
            />
          )}
          {deletable.length > 0 && (
            <BulkButton
              icon={Trash2}
              label={t("common:actions.delete")}
              className="text-danger hover:text-danger"
              blocked={
                runningSelected === 0
                  ? null
                  : runningSelected === deletable.length
                    ? t("bulk.deleteAllRunning", { count: deletable.length })
                    : t("bulk.deleteSomeRunning", { count: runningSelected, total: deletable.length })
              }
              note={leftOut(deletable)}
              onClick={() => setBulkDeleteOpen(true)}
            />
          )}
          <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={t("bulk.clearSelection")} onClick={() => setRowSelection({})}>
            <X className="h-4 w-4" />
          </Button>
        </motion.div>
      )}

      <DataTable
        columns={columns}
        data={filtered}
        getRowId={(j) => j.id}
        onRowClick={(j) => navigate(`/jobs/${j.id}`)}
        /* A switched-off job goes quiet across the whole row rather than wearing
           a chip in the name cell. Muted ink, not opacity: the row still has to
           clear AA, and its last run's outcome stays in full colour — disabling
           a job does not rewrite the history of its runs. */
        rowClassName={(j) => (j.state === "disabled" ? "text-muted-foreground" : undefined)}
        globalFilter={search}
        enableRowSelection={canSelect}
        rowSelection={rowSelection}
        onRowSelectionChange={setRowSelection}
        initialSorting={[{ id: "status", desc: false }]}
        pageSize={12}
        // `search` already resets the page through `globalFilter`; the status
        // chips filter `data` before the table sees it, so they need this.
        resetPageKey={`${typeFilter}:${statusFilter}:${scheduleFilter}`}
        emptyState={
          jobs.length === 0 ? (
            <EmptyState
              icon={DatabaseBackup}
              title={t("empty.noJobs.title")}
              description={t("empty.noJobs.description")}
              action={
                canCreate ? (
                  <AddJobButton
                    blockedReason={addJobBlockedReason}
                    onClick={() => navigate("/jobs/new/backup")}
                    label={t("empty.noJobs.action")}
                  />
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              icon={Search}
              title={t("empty.noMatch.title")}
              description={t("empty.noMatch.description")}
              compact
            />
          )
        }
      />
        </TabsContent>

        <TabsContent value="backups">
          <BackupsTab />
        </TabsContent>
      </Tabs>

      <DeleteJobDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        label={deleteTarget?.name ?? ""}
        replica={replicaOf(liveDeleteTarget)}
        configBackup={liveDeleteTarget?.type === "config-backup"}
        inventoryBackup={liveDeleteTarget?.type === "inventory-backup"}
        runningCount={liveDeleteTarget && jobHasActiveRun(liveDeleteTarget, sessions) ? 1 : 0}
        onConfirm={({ deleteReplica }) => deleteTarget && remove(deleteTarget, deleteReplica)}
      />
      <DeleteJobDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        label={deletable.length === 1 ? deletable[0].name : ""}
        count={deletable.length}
        note={leftOut(deletable)}
        runningCount={runningSelected}
        replicationCount={deletable.filter((j) => j.type === "replication").length}
        onConfirm={bulkDelete}
      />
      <CancelRunDialog
        session={cancelTarget}
        open={cancelTarget !== null}
        onOpenChange={(o) => !o && setCancelTarget(null)}
      />
    </div>
  );
}

/* -------------------------- the selection's bar -------------------------- */
/** An action on the selected jobs. `blocked` greys it out and says why: one
 *  that skipped some of them in silence would report a count nobody asked for.
 *  `note` names the jobs that the user's role leaves out of it. */
function BulkButton({
  icon: Icon,
  label,
  className,
  blocked = null,
  note,
  onClick,
  disabled = false,
}: {
  icon: LucideIcon;
  label: string;
  className?: string;
  blocked?: string | null;
  note: string | null;
  onClick: () => void;
  disabled?: boolean;
}) {
  const button = (
    <Button variant="ghost" size="sm" className={className} onClick={onClick} disabled={disabled || blocked !== null}>
      <Icon className="h-3.5 w-3.5" />
      {label}
    </Button>
  );
  const hint = blocked ?? note;
  if (!hint) return button;
  // A disabled <button> has pointer-events: none, so the tooltip trigger goes
  // on a wrapping span — the same treatment AddJobButton below uses.
  return (
    <Hint label={hint}>
      <span tabIndex={blocked ? 0 : undefined} className={cn("inline-flex", blocked && "cursor-not-allowed")}>
        {button}
      </span>
    </Hint>
  );
}

/* --------------------------- add job button ------------------------------ */
/** Gated behind having somewhere to read from (an environment) and write to
 *  (a repository) — otherwise the form opens onto a dead end. */
function AddJobButton({
  blockedReason,
  onClick,
  label,
  variant,
}: {
  blockedReason: string | null;
  onClick: () => void;
  label?: string;
  variant?: "outline";
}) {
  const { t } = useTranslation("jobs");
  const button = (
    <Button onClick={onClick} disabled={!!blockedReason} variant={variant}>
      <Plus className="h-4 w-4" />
      {label ?? t("page.addJob")}
    </Button>
  );
  if (!blockedReason) return button;
  // A disabled <button> has pointer-events: none (see button.tsx), so it never
  // fires the hover/focus events the tooltip trigger listens for. Put the
  // trigger on a wrapping span instead — pointer/focus events over the button
  // pass through to it — so hovering a disabled Add job button still explains why.
  return (
    <Hint label={blockedReason}>
      <span tabIndex={0} className="inline-flex cursor-not-allowed">
        {button}
      </span>
    </Hint>
  );
}

/* --------------------------- tab count badge ---------------------------- */
function TabCount({ value, active }: { value: number; active: boolean }) {
  return (
    <span
      className={cn(
        "nums ml-0.5 min-w-[1.25rem] px-1 py-0.5 text-[11px] font-semibold tabular-nums",
        active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      {value}
    </span>
  );
}
