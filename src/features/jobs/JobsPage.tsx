// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";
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
import { apiErrorMessage } from "@/services/api.http";
import { useCan } from "@/store/permissions";
import { hasRead } from "@/store/selectors";
import { hasInventoryBackups } from "@/lib/inventory-backup";
import { useWorldStore } from "@/store/world";
import type { BackupJob, JobType, Repository, Session, SessionStatus } from "@/types";
import { DatabaseBackup } from "@/lib/icons";
import { copyJobVmIds } from "@/lib/backup-copy";
import { sourceJobProblem, jobPlatformLookup } from "@/lib/replication";
import { deletedDescription, replicaOf } from "./components/DeleteJobDialog";
import { accentColor, jobHasActiveRun, jobScheduleLabel, jobTypeMeta, runRefusedReason } from "./lib";
import { JobActionsMenu } from "./components/JobActionsMenu";
import { CancelRunDialog } from "@/components/CancelRunButton";
import { DeleteJobDialog } from "./components/DeleteJobDialog";
import { BackupsTab } from "./components/BackupsTab";
import { utcTitle } from "@/lib/time";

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
  const repositories = useWorldStore((s) => s.repositories);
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
  const canStart = useCan("job.start");
  const canEdit = useCan("job.edit");
  // A config-backup job writes the whole configuration under a password of
  // its editor's, so the appliance also asks for the right to export it.
  const canExport = useCan("system.export");
  // An inventory-backup job's backups hold a cluster's keys: changing one
  // takes the right to open them (ABR-813).
  const canOpenInventoryBackups = useCan("inventory_backup.open");
  const mayEdit = (job: BackupJob) =>
    canEdit &&
    (job.type !== "config-backup" || canExport) &&
    (job.type !== "inventory-backup" || canOpenInventoryBackups);
  const canDelete = useCan("job.delete");
  const canStop = useCan("session.stop");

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
  const [cancelTarget, setCancelTarget] = useState<Session | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const repoById = useMemo(() => {
    const map = new Map<string, Repository>();
    for (const r of repositories) map.set(r.id, r);
    return map;
  }, [repositories]);

  // A backup job needs somewhere to read from and somewhere to write to —
  // gate the create action rather than let the wizard open onto a dead end
  // (no VMs to select, no repository to store into). While the repositories
  // are still loading none is missing yet, and the form waits for them.
  const noEnvironments = environments.length === 0;
  const noRepositories = repositoriesReady && repositories.length === 0;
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
      : repositoriesReady && repositories.length < 2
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

  /* The "Last run" column shows an absolute start → end, but `job.lastRunAt` is
   * `finishedAt ?? startedAt` of the NEWEST session — so it is the run's end only
   * while nothing is in flight. With a run in flight it is that run's START, and
   * the newest *finished* session belongs to the run before it. Pairing the two
   * would print one run's start next to another run's start under
   * "Started/Finished", so the two are indexed separately and the cell picks one
   * or the other, never both. One map each, built once — never a per-row filter
   * over the whole list. */
  const lastRunByJob = useMemo(() => {
    const map = new Map<string, Session>();
    for (const s of sessions) {
      if (!s.finishedAt) continue;
      const prev = map.get(s.jobId);
      if (!prev || s.startedAt.localeCompare(prev.startedAt) > 0) map.set(s.jobId, s);
    }
    return map;
  }, [sessions]);

  /* Unfinished sessions — the run that is happening right now. */
  const runningByJob = useMemo(() => {
    const map = new Map<string, Session>();
    for (const s of sessions) {
      if (s.finishedAt) continue;
      const prev = map.get(s.jobId);
      if (!prev || s.startedAt.localeCompare(prev.startedAt) > 0) map.set(s.jobId, s);
    }
    return map;
  }, [sessions]);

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
  const handleRun = async (job: BackupJob, forceFull = false) => {
    const run = await runJob(job.id, undefined, forceFull);
    if (run.sessionId) {
      toast.success(t("toast.started", { name: job.name }), {
        description: forceFull ? t("toast.startedFullDesc") : t("toast.startedDesc"),
        action: { label: t("toast.watch"), onClick: () => navigate(`/jobs/${job.id}`) },
      });
    } else {
      toast.error(t("toast.runRefused", { name: job.name }), { description: runRefusedReason(job, run) });
    }
  };

  const handleToggle = async (job: BackupJob, enabled: boolean) => {
    try {
      await setJobEnabled(job.id, enabled);
      toast.success(enabled ? t("toast.enabled", { name: job.name }) : t("toast.disabled", { name: job.name }), {
        description: enabled
          ? t("toast.enabledDesc", { when: jobScheduleLabel({ ...job, state: "idle" }) })
          : t("toast.disabledDesc"),
      });
    } catch (err) {
      toast.error(enabled ? t("toast.enableFailed", { name: job.name }) : t("toast.disableFailed", { name: job.name }), {
        description: apiErrorMessage(err) ?? t("toast.enableDisableFailedDesc"),
      });
    }
  };

  const handleDelete = async (job: BackupJob, deleteReplica = false) => {
    try {
      const outcome = await deleteJob(job.id, { deleteReplica });
      toast.success(t("toast.deleted", { name: job.name }), {
        description: deletedDescription(job, outcome),
      });
    } catch (err) {
      toast.error(t("toast.deleteFailed", { name: job.name }), {
        description: apiErrorMessage(err) ?? t("toast.deleteFailedDesc"),
      });
    }
  };

  const selectedIds = Object.keys(rowSelection).filter((id) => rowSelection[id]);
  const selectedJobs = jobs.filter((j) => selectedIds.includes(j.id));
  // Read live, so a run that starts while a confirmation is open still blocks it.
  const runningSelected = selectedJobs.filter((j) => jobHasActiveRun(j, sessions)).length;
  const liveDeleteTarget = deleteTarget ? (jobs.find((j) => j.id === deleteTarget.id) ?? deleteTarget) : null;

  const [bulkStarting, setBulkStarting] = useState(false);
  const bulkRun = async () => {
    let started = 0;
    setBulkStarting(true);
    for (const job of selectedJobs) if ((await runJob(job.id)).sessionId) started += 1;
    setBulkStarting(false);
    toast.success(t("toast.bulkStarted", { count: started }), {
      description: started < selectedJobs.length ? t("toast.bulkStartedSome") : t("toast.bulkStartedAll"),
    });
    setRowSelection({});
  };
  // Disable acts on the selection as a whole or not at all: an already-disabled
  // job in the selection blocks the action (the bulk bar greys it out and names
  // the reason) rather than being silently skipped, so the toast can never
  // report a count that doesn't match what the user selected.
  const alreadyDisabled = selectedJobs.filter((j) => j.state === "disabled");
  const canEditSelection = selectedJobs.every(mayEdit);
  const disableBlocked = alreadyDisabled.length > 0;
  const bulkDisable = async () => {
    if (disableBlocked || selectedJobs.length === 0) return;
    const results = await Promise.allSettled(selectedJobs.map((job) => setJobEnabled(job.id, false)));
    const disabled = results.filter((r) => r.status === "fulfilled").length;
    if (disabled === selectedJobs.length) {
      toast.success(t("toast.bulkDisabled", { count: disabled }));
    } else {
      toast.warning(t("toast.bulkDisabledPartial", { disabled, total: selectedJobs.length }), {
        description: t("toast.bulkDisabledPartialDesc"),
      });
    }
    setRowSelection({});
  };
  const bulkDelete = async () => {
    if (runningSelected > 0) return;
    const results = await Promise.allSettled(selectedJobs.map((job) => deleteJob(job.id)));
    const deleted = results.filter((r) => r.status === "fulfilled").length;
    if (deleted === selectedJobs.length) {
      toast.success(t("toast.bulkDeleted", { count: deleted }), {
        description: t("toast.pointsSafe"),
      });
    } else {
      toast.warning(t("toast.bulkDeletedPartial", { deleted, total: selectedJobs.length }), {
        description: t("toast.bulkDeletedPartialDesc"),
      });
    }
    setRowSelection({});
  };

  /* Where a job writes: one repository, or each of a config-backup or inventory-backup job's. */
  const repositoryNames = (job: BackupJob): string[] => {
    const settings = job.configBackup ?? job.inventoryBackup;
    return settings
      ? settings.repositories.map((r) => repoById.get(r.id)?.name ?? r.name ?? r.id)
      : [repoById.get(job.repositoryId)?.name ?? ""].filter(Boolean);
  };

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
          // A run in flight has no finish time, and `job.lastRunAt` is then its
          // own start — so there is no honest pair to print. Say when it started
          // and leave it at that; its progress is already on the status pill.
          const running = runningByJob.get(job.id);
          if (running || job.lastStatus === "running") {
            const startedAt = running?.startedAt ?? job.lastRunAt;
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
          // A job can have `lastRunAt` without a session in the store — the
          // appliance caps its session history — so the start falls back to the
          // dash `formatDateTime` already renders for a missing timestamp.
          const session = lastRunByJob.get(job.id);
          // One time, labelled, and how long it took: a start → end pair of
          // two equal minutes read as a range that is not one (ABR-691).
          const finishedAt = session?.finishedAt ?? job.lastRunAt;
          return (
            <div className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="nums block text-sm text-muted-foreground">{formatRelative(job.lastRunAt)}</span>
                <ClockAheadMark warnings={job.clockWarnings} />
              </span>
              <Hint
                label={
                  <span className="block space-y-0.5">
                    <span className="block">{t("table.lastRunStarted", { value: formatDateTime(session?.startedAt) })}</span>
                    <span className="block">{t("table.lastRunFinished", { value: formatDateTime(finishedAt) })}</span>
                    <span className="block text-muted-foreground">{utcTitle(finishedAt)}</span>
                    {session && (
                      <span className="block">{t("table.lastRunDuration", { value: formatDuration(session.durationSec) })}</span>
                    )}
                  </span>
                }
              >
                <span
                  tabIndex={0}
                  className="nums block whitespace-nowrap text-[11px] text-muted-foreground"
                >
                  {session
                    ? t("table.lastRunStartedTook", {
                        value: formatDateTime(session.startedAt),
                        duration: formatDuration(session.durationSec),
                      })
                    : t("table.lastRunFinished", { value: formatDateTime(job.lastRunAt) })}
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
          const running = runningByJob.get(row.original.id);
          return (
          <div className="flex justify-end">
            <JobActionsMenu
              job={row.original}
              starting={startingJobIds.includes(row.original.id)}
              onRun={canStart ? () => handleRun(row.original) : undefined}
              onRunFull={canStart ? () => handleRun(row.original, true) : undefined}
              onStopRun={
                // Offered only against a real in-flight session: `job.state`
                // alone would put a stop on a job whose run the appliance has
                // already closed but whose row hasn't caught up.
                running && canStop ? () => setCancelTarget(running) : undefined
              }
              onEdit={mayEdit(row.original) ? () => navigate(`/jobs/${row.original.id}/edit`) : undefined}
              onToggleEnabled={mayEdit(row.original) ? (enabled) => handleToggle(row.original, enabled) : undefined}
              onDelete={canDelete ? () => setDeleteTarget(row.original) : undefined}
              deleteBlocked={jobHasActiveRun(row.original, sessions)}
            />
          </div>
          );
        },
      },
    ];
    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoById, repositoriesReady, lastRunByJob, runningByJob, vmCountByJob, startingJobIds, t, canStart, canStop, canEdit, canExport, canOpenInventoryBackups, canDelete]);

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
          {canStart && (
            <Button variant="ghost" size="sm" onClick={bulkRun} disabled={bulkStarting}>
              <Play className="h-3.5 w-3.5" />
              {t("bulk.run")}
            </Button>
          )}
          {canEditSelection && (
            <BulkDisableButton
              blockedCount={alreadyDisabled.length}
              selectedCount={selectedIds.length}
              onClick={bulkDisable}
            />
          )}
          {canDelete && (
            <BulkDeleteButton
              runningCount={runningSelected}
              selectedCount={selectedIds.length}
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
        enableRowSelection={canStart || canEdit || canDelete}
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
        onConfirm={({ deleteReplica }) => deleteTarget && handleDelete(deleteTarget, deleteReplica)}
      />
      <DeleteJobDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        label={selectedJobs.length === 1 ? selectedJobs[0].name : ""}
        count={selectedIds.length}
        runningCount={runningSelected}
        replicationCount={selectedJobs.filter((j) => j.type === "replication").length}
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

/* --------------------------- add job button ------------------------------ */
/** Gated behind having somewhere to read from (an environment) and write to
 *  (a repository) — otherwise the wizard opens onto a dead end. */
/* --------------------------- bulk disable -------------------------------- */
/** Disable is an all-or-nothing action on the selection: one already-disabled
 *  job in it greys the button out, because "Disable" would otherwise report a
 *  count covering jobs it never touched. The tooltip names the reason -- the
 *  whole selection already disabled, or only part of it -- so the way out
 *  (deselect those rows) is obvious. */
function BulkDisableButton({
  blockedCount,
  selectedCount,
  onClick,
}: {
  blockedCount: number;
  selectedCount: number;
  onClick: () => void;
}) {
  const { t } = useTranslation("jobs");
  const blocked = blockedCount > 0;
  const button = (
    <Button variant="ghost" size="sm" onClick={onClick} disabled={blocked}>
      {/* Power, not Pause: Play/Pause is the transport pair, and bulkRun
          sits right beside this with Play. */}
      <Power className="h-3.5 w-3.5" />
      {t("common:actions.disable")}
    </Button>
  );

  // A disabled <button> has pointer-events: none, so the tooltip trigger goes
  // on a wrapping span — the same treatment AddJobButton below uses.
  if (!blocked) return button;
  const reason =
    blockedCount === selectedCount
      ? t("bulk.disableAllAlreadyDisabled", { count: selectedCount })
      : t("bulk.disableSomeAlreadyDisabled", { count: blockedCount, total: selectedCount });
  return (
    <Hint label={reason}>
      <span tabIndex={0} className="inline-flex cursor-not-allowed">
        {button}
      </span>
    </Hint>
  );
}

/** Delete for the selection, greyed out with the reason while any selected
 *  job has a run in flight — the appliance would refuse those, and a bulk
 *  delete that silently skips some would report a count nobody asked for. */
function BulkDeleteButton({
  runningCount,
  selectedCount,
  onClick,
}: {
  runningCount: number;
  selectedCount: number;
  onClick: () => void;
}) {
  const { t } = useTranslation("jobs");
  const blocked = runningCount > 0;
  const button = (
    <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={onClick} disabled={blocked}>
      <Trash2 className="h-3.5 w-3.5" />
      {t("common:actions.delete")}
    </Button>
  );
  if (!blocked) return button;
  const reason =
    runningCount === selectedCount
      ? t("bulk.deleteAllRunning", { count: selectedCount })
      : t("bulk.deleteSomeRunning", { count: runningCount, total: selectedCount });
  return (
    <Hint label={reason}>
      <span tabIndex={0} className="inline-flex cursor-not-allowed">
        {button}
      </span>
    </Hint>
  );
}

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

/* ------------------------------ stat tile ------------------------------- */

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
