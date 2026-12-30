// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  CopyPlus,
  Database,
  DatabaseBackup,
  Layers,
  Pencil,
  Play,
  Power,
  Server,
  Trash2,
} from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { KpiBand } from "@/components/KpiBand";
import { KpiCard } from "@/components/KpiCard";
import { DetailSkeleton } from "@/components/DetailSkeleton";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Hint } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { formatDateTime, formatFullDateTime, formatRelative } from "@/lib/format";
import { useMinute } from "@/lib/useMinute";
import { lastRunMeta, rateTone } from "@/lib/status";
import { apiErrorMessage } from "@/services/api.http";
import { hasRead } from "@/store/selectors";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import { REPO_TYPE_META } from "@/features/repositories/components/repoMeta";
import { copyJobVmIds, copyWindowState } from "@/lib/backup-copy";
import {
  copyModeLabel,
  copyWindowLabel,
  fullScheduleLabel,
  jobHasActiveRun,
  runRefusedReason,
  jobScheduleLabel,
  jobTypeMeta,
  retentionLabel,
} from "./lib";
import { ActiveRunPanel } from "./components/ActiveRunPanel";
import { CancelRunButton } from "@/components/CancelRunButton";
import { LastRunSummary } from "./components/LastRunSummary";
import { LastRunProblems } from "./components/RunOutcome";
import { ThroughputChart } from "./components/ThroughputChart";
import { RunHistoryTable } from "./components/RunHistoryTable";
import { JobObjectsTab } from "./components/JobObjectsTab";
import { JobSettingsTab } from "./components/JobSettingsTab";
import { DeleteJobDialog, deletedDescription, replicaOf } from "./components/DeleteJobDialog";
import { ConfigBackupResults, ConfigBackupRuns, ConfigBackupTiles } from "./components/ConfigBackupJobDetails";
import { InventoryBackupResults, InventoryBackupTiles } from "./components/InventoryBackupJobDetails";
import { InventoryBackupList } from "@/features/inventory-backups/InventoryBackupList";
import { ReplicationAbout, ReplicationPendingNotes } from "./components/ReplicationDetails";
import { RetentionDialog } from "./components/RetentionDialog";
import { utcTitle } from "@/lib/time";
import { isOpen, jobRuns, successRateOf, withHistory } from "@/lib/job-runs";
import { qk } from "@/lib/query";

export default function JobDetailPage() {
  const { t } = useTranslation("jobs");
  useMinute();
  /* The back-link names the destination the way the sidebar does, so it
   * cannot drift from it — the section has been called "Backup" since the
   * jobs list and the restore points became one page. */
  const { t: tNav } = useTranslation("nav");
  const { jobId } = useParams<{ jobId: string }>();
  const navigate = useNavigate();

  const job = useWorldStore((s) => s.jobs.find((j) => j.id === jobId));
  const jobs = useWorldStore((s) => s.jobs);
  const sessions = useWorldStore((s) => s.sessions);
  const ready = useWorldStore(hasRead("jobs", "sessions"));
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const vms = useWorldStore((s) => s.vms);
  const runJob = useWorldStore((s) => s.runJob);
  const starting = useWorldStore((s) => !!jobId && s.startingJobIds.includes(jobId));
  const setJobEnabled = useWorldStore((s) => s.setJobEnabled);
  const readJobHistory = useWorldStore((s) => s.readJobHistory);
  const deleteJob = useWorldStore((s) => s.deleteJob);
  const canStart = useCan("job.start");
  const canSeeRuns = useCan("session.view");
  const mayEdit = useCan("job.edit");
  const mayExport = useCan("system.export");
  const mayOpenInventoryBackups = useCan("inventory_backup.open");
  const mayListInventoryBackups = useCan("inventory_backup.view");
  const canDelete = useCan("job.delete");
  const canRetention = useCan("job.retention");

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [retentionOpen, setRetentionOpen] = useState(false);

  const jobSessions = useMemo(
    () =>
      job
        ? sessions
            .filter((s) => s.jobId === job.id)
            .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
        : [],
    [sessions, job],
  );
  const history = useQuery({
    queryKey: qk.jobSessions(jobId ?? ""),
    queryFn: () => readJobHistory(jobId ?? ""),
    enabled: ready && !!job && canSeeRuns,
  });
  const runs = useMemo(
    () => jobRuns(withHistory(history.data, jobSessions), job?.lastRun),
    [history.data, jobSessions, job?.lastRun],
  );
  // Not before the history is there: it would be the rate of a few runs.
  const success = history.isLoading ? null : successRateOf(runs);
  const activeRun = runs.find((run) => run.status === "running");
  // The newest finished run — shown when nothing is live so the Overview never
  // goes blank the instant a run ends (the live panel used to just disappear).
  // A queued run hasn't happened yet — a copy can wait hours for its window —
  // so it is not the last run either.
  const lastFinished = runs.find((run) => !isOpen(run));

  // Keep the big run panel up for a grace window AFTER a run finishes, showing
  // its terminal Success/Failed state — so a run visibly *completes* instead of
  // the panel vanishing the moment status flips. After the window it collapses
  // to the compact LastRunSummary.
  const [justFinishedId, setJustFinishedId] = useState<string | null>(null);
  const prevActiveId = useRef<string | null>(null);
  useEffect(() => {
    const id = activeRun?.id ?? null;
    if (prevActiveId.current && !id) {
      const finishedId = prevActiveId.current;
      setJustFinishedId(finishedId);
      const t = setTimeout(() => {
        setJustFinishedId((cur) => (cur === finishedId ? null : cur));
      }, 25_000);
      prevActiveId.current = id;
      return () => clearTimeout(t);
    }
    prevActiveId.current = id;
  }, [activeRun?.id]);
  const justFinished =
    !activeRun && justFinishedId ? runs.find((run) => run.id === justFinishedId && !isOpen(run)) : undefined;

  // Only a loaded console knows that there is no such job (ABR-1018).
  if (!job && !ready) {
    return <DetailSkeleton title={t("create.loadingJob")} backTo={{ href: "/jobs", label: tNav("backups") }} />;
  }
  if (!job) {
    return (
      <div className="space-y-4">
        <PageHeader title={t("notFound.title")} backTo={{ href: "/jobs", label: tNav("backups") }} />
        <Card>
          <EmptyState
            icon={DatabaseBackup}
            title={t("notFound.heading")}
            description={t("notFound.description")}
            action={
              <Button asChild>
                <Link to="/jobs">{t("notFound.backTo", { section: tNav("backups") })}</Link>
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const repository = repositories.find((r) => r.id === job.repositoryId);
  const disabled = job.state === "disabled";
  const running = job.state === "running";
  // Wider than `running`: also the last run the page shows as Running, and a
  // session of this job that is queued or running but not yet counted.
  const deleteBlocked = jobHasActiveRun(job, jobSessions);
  const { icon: TypeIcon, label: typeLabel } = jobTypeMeta(job.type);
  const copy = job.copy;
  // A copy job that picked no VMs covers every VM its sources back up.
  const vmCount = copyJobVmIds(job, { jobs, restorePoints, vms }).length;
  /* Copies queued behind a closed copy window are not stuck, and the page says
   * so — with when they will move. */
  const windowState = copy?.window.length ? copyWindowState(copy.window) : null;
  const queuedSessions = jobSessions.filter((s) => s.status === "queued");
  const waitingForWindow = windowState && !windowState.open && queuedSessions.length > 0 ? windowState : null;
  /* Both kinds take an active full and keep their own retention; a copy's
   * full reads the source's newest state again. */
  const runsFull = job.type === "backup" || job.type === "backup-copy";
  /* A replication job keeps no backups: its tiles are about the replica. */
  const repl = job.replication;
  /* A config-backup job has no VMs, retention or options either, and changing
   * one takes the right to export the configuration it writes (ABR-786). */
  const config = job.configBackup;
  /* An inventory-backup job (ABR-813) has none of them either, and changing
   * one takes the right to open inventory backups, which hold a cluster's keys. */
  const inventory = job.inventoryBackup;
  /** A job that backs up configuration, not VMs. */
  const noVms = Boolean(config || inventory);
  const canEdit = mayEdit && (!config || mayExport) && (!inventory || mayOpenInventoryBackups);

  /* ------------------------------- actions ------------------------------- */
  /* Console-owned sentence first, the appliance's own words underneath — they
   * arrive as UI-ready English the console doesn't own, so they are evidence,
   * never the verdict. */
  const failureBody = (body: string, detail?: string | null) => (
    <span className="block">
      {body}
      {detail && <span className="mt-1 block">{detail}</span>}
    </span>
  );

  const handleRun = async (forceFull = false) => {
    const run = await runJob(job.id, undefined, forceFull);
    if (run.sessionId) {
      toast.success(t("toast.started", { name: job.name }), { description: t("toast.startedBelow") });
      return;
    }
    toast.error(t("toast.runRefused", { name: job.name }), { description: runRefusedReason(job, run) });
  };
  const handleToggle = async () => {
    try {
      await setJobEnabled(job.id, disabled);
      toast.success(disabled ? t("toast.enabled", { name: job.name }) : t("toast.disabled", { name: job.name }));
    } catch (err) {
      toast.error(disabled ? t("toast.enableFailed", { name: job.name }) : t("toast.disableFailed", { name: job.name }), {
        description: failureBody(t("toast.enableDisableFailedDesc"), apiErrorMessage(err)),
      });
    }
  };
  const handleDelete = async (deleteReplica = false) => {
    try {
      const outcome = await deleteJob(job.id, { deleteReplica });
      toast.success(t("toast.deleted", { name: job.name }), { description: deletedDescription(job, outcome) });
      navigate("/jobs");
    } catch (err) {
      toast.error(t("toast.deleteFailed", { name: job.name }), {
        description: failureBody(t("toast.deleteFailedDesc"), apiErrorMessage(err)),
      });
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        backTo={{ href: "/jobs", label: tNav("backups") }}
        title={job.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <TypeIcon className="h-3.5 w-3.5" />
              {typeLabel}
            </span>
            <span className="text-muted-foreground/50">·</span>
            <span>{job.scopeSummary}</span>
            <span className="text-muted-foreground/50">·</span>
            <span>{jobScheduleLabel(job)}</span>
          </span>
        }
        actions={
          <>
            {!canStart ? null : runsFull ? (
              <div className="flex">
                <Button
                  variant="default"
                  onClick={() => handleRun()}
                  disabled={running || starting}
                  title={copy ? t("actions.runNowCopyHint") : t("actions.runNowHint")}
                >
                  <Play className="h-4 w-4" />
                  {t("actions.runNow")}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="default"
                      disabled={running || starting}
                      aria-label={t("actions.runOptions")}
                      className="border-l border-primary-foreground/20 px-2"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  {/* Each says what it does: "Run now", "Run full backup" and
                      "Apply retention now" read alike to a newcomer (ABR-691). */}
                  <DropdownMenuContent align="end" className="max-w-xs">
                    <DropdownMenuItem onSelect={() => handleRun(true)} className="items-start">
                      <DatabaseBackup className="mt-0.5 h-4 w-4" />
                      <span>
                        <span className="block">{copy ? t("actions.runFullCopy") : t("actions.runFull")}</span>
                        <span className="block text-xs text-muted-foreground">
                          {copy ? t("actions.runFullCopyHint") : t("actions.runFullHint")}
                        </span>
                      </span>
                    </DropdownMenuItem>
                    {canRetention && (
                      <DropdownMenuItem onSelect={() => setRetentionOpen(true)} className="items-start">
                        <Layers className="mt-0.5 h-4 w-4" />
                        <span>
                          <span className="block">{t("actions.applyRetention")}</span>
                          <span className="block text-xs text-muted-foreground">{t("actions.applyRetentionHint")}</span>
                        </span>
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : (
              <Button
                variant="default"
                onClick={() => handleRun()}
                disabled={running || starting}
                title={config ? t("actions.runNowConfigHint") : inventory ? t("inventoryBackups:details.runNowHint") : t("actions.runNowHint")}
              >
                <Play className="h-4 w-4" />
                {t("actions.runNow")}
              </Button>
            )}
            {canEdit && (
              <Button asChild variant="outline">
                <Link to={`/jobs/${job.id}/edit`}>
                  <Pencil className="h-4 w-4" />
                  {t("common:actions.edit")}
                </Link>
              </Button>
            )}
            {canEdit && (
              <Button variant="outline" onClick={handleToggle}>
                {/* Power, not Play/Pause: transport belongs to "Run now" / "Stop run".
                    The wire protocol has always called this enable/disable. */}
                <Power className="h-4 w-4" />
                {disabled ? t("common:actions.enable") : t("common:actions.disable")}
              </Button>
            )}
            {canDelete && (
              /* A labelled outline button like Edit and Enable beside it — same
                 height, padding and border — in danger ink. Disabled while a run
                 is in flight; the wrapper carries the reason, since a disabled
                 button gets no pointer events. */
              <DeleteJobButton blocked={deleteBlocked} onClick={() => setDeleteOpen(true)} />
            )}
          </>
        }
      />

      {/* Stat tiles */}
      {/* One framed block divided by hairlines, not six floating cards —
          KpiBand is the console's stats-row treatment everywhere else.
          All three column counts divide six, so no cell is ever left
          empty showing the band's ground. */}
      {/* Six across only from xl. At lg the tiles are ~160px wide, which clipped
          the hint's timestamp and left the repository name and status pill cramped
          for the same reason; three across is the shape this band already had. */}
      {job.clockWarnings?.length ? (
        <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="space-y-1 text-xs text-foreground">
            <p className="font-medium text-warning-text">{t("clock.title")}</p>
            {job.clockWarnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </div>
      ) : null}
      <LastRunProblems run={job.lastRun} />
      {waitingForWindow && copy && (
        <div className="flex items-start gap-2.5 border border-info/30 bg-info/[0.06] px-3 py-2.5" role="status">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-xs text-foreground">
            {waitingForWindow.opensAt
              ? t("copy.waiting", {
                  window: copyWindowLabel(copy.window),
                  when: formatFullDateTime(waitingForWindow.opensAt.toISOString()),
                })
              : t("copy.waitingNever", { window: copyWindowLabel(copy.window) })}
          </p>
          {/* A copy started outside its window by mistake need not wait for
              it (ABR-589): it ends as stopped, before it started. */}
          {queuedSessions.map((s) => (
            <CancelRunButton key={s.id} session={s} className="h-7 shrink-0" />
          ))}
        </div>
      )}
      {repl && <ReplicationPendingNotes replication={repl} />}
      <KpiBand className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
        <KpiCard
          density="compact"
          icon={lastRunMeta(job.lastStatus).icon}
          tone={disabled ? "muted" : lastRunMeta(job.lastStatus).tone}
          label={t("detailStats.lastRun")}
          /* The outcome of the last run, and nothing else. It used to answer a
             different question than its label asked: "Queued" on a job that had
             never run, and "Disabled" on a job whose last run had an outcome
             like any other — while the jobs list, reading the same two fields,
             said "Never run" for both. Enablement is the Next run tile's
             business; here it only drains the colour. */
          value={<StatusPill meta={lastRunMeta(job.lastStatus)} size="sm" />}
          // Six tiles across cannot carry both halves without clipping, and the
          // Last run card directly below already says how long ago. So the tile
          // takes the half the page was missing: which run this was.
          hint={job.lastRunAt ? formatDateTime(job.lastRunAt) : undefined}
          hintTitle={utcTitle(job.lastRunAt)}
        />
        <KpiCard
          density="compact"
          icon={CheckCircle2}
          tone={success?.rate == null ? "muted" : rateTone(success.rate)}
          label={t("detailStats.successRate")}
          value={<span className="nums">{success?.rate == null ? "—" : `${success.rate}%`}</span>}
          hint={success?.runs ? t("detailStats.ratedRuns", { count: success.runs }) : undefined}
        />
        {config ? (
          <ConfigBackupTiles settings={config} />
        ) : inventory ? (
          <InventoryBackupTiles settings={inventory} />
        ) : repl ? (
          <>
            <KpiCard
              density="compact"
              icon={DatabaseBackup}
              tone={repl.sourceJob ? "neutral" : "muted"}
              label={t("repl.stats.source")}
              value={
                <span className="truncate text-base font-semibold" title={repl.sourceJob?.name}>
                  {repl.sourceJob?.name ?? t("common:generic.na")}
                </span>
              }
              hint={repl.sourceVm?.name ?? t("common:generic.na")}
            />
            <KpiCard
              density="compact"
              icon={CopyPlus}
              tone={repl.replica.vmId ? "neutral" : "muted"}
              label={t("repl.stats.replica")}
              value={
                <span className="truncate text-base font-semibold" title={repl.replica.vmName ?? repl.replicaName}>
                  {repl.replica.vmId ? (repl.replica.vmName ?? repl.replicaName) : t("repl.stats.notCreated")}
                </span>
              }
              hint={[repl.targetEnvironment?.name, repl.targetHost].filter(Boolean).join(" · ") || t("common:generic.na")}
            />
          </>
        ) : (
        <>
        <KpiCard
          density="compact"
          icon={Server}
          tone="neutral"
          label={t("detailStats.objects")}
          value={<span className="nums">{vmCount}</span>}
          hint={
            copy && !job.vmIds.length
              ? t("copy.scope.allVms")
              : t("detailStats.inScope", { noun: vmCount === 1 ? "VM" : "VMs" })
          }
        />
        <KpiCard
          density="compact"
          icon={Database}
          tone={repository ? "neutral" : "muted"}
          loading={!repository && !repositoriesReady}
          label={t("detailStats.repository")}
          value={<span className="truncate text-base font-semibold" title={repository?.name}>{repository?.name ?? t("common:generic.na")}</span>}
          hint={repository ? REPO_TYPE_META[repository.type].short : t("common:generic.na")}
        />
        </>
        )}
        <KpiCard
          density="compact"
          icon={CalendarClock}
          tone={job.nextRunAt ? "neutral" : "muted"}
          label={t("detailStats.nextRun")}
          value={
            <span className="nums text-base font-semibold">
              {job.nextRunAt
                ? formatRelative(job.nextRunAt)
                : jobScheduleLabel(job)}
            </span>
          }
          // The value above is already the countdown; the hint slot is free to
          // say which slot that lands in, instead of the filler word "Scheduled".
          hint={job.nextRunAt ? formatFullDateTime(job.nextRunAt) : t("detailStats.notScheduled")}
          hintTitle={utcTitle(job.nextRunAt)}
        />
        {noVms ? null : repl ? (
          /* When the replica was last brought up to date, and to which restore
             point of the source: how old the replica is if it is needed now. */
          <KpiCard
            density="compact"
            icon={CheckCircle2}
            tone={repl.replica.lastSuccessAt ? "neutral" : "muted"}
            label={t("repl.stats.lastUpdate")}
            value={
              <span className="nums text-base font-semibold">
                {repl.replica.lastSuccessAt ? formatRelative(repl.replica.lastSuccessAt) : t("repl.stats.never")}
              </span>
            }
            hint={
              repl.replica.pointCreatedAt
                ? t("repl.stats.pointOf", { when: formatDateTime(repl.replica.pointCreatedAt) })
                : t("repl.stats.noPoint")
            }
            hintTitle={utcTitle(repl.replica.pointCreatedAt)}
          />
        ) : (
          <KpiCard
            density="compact"
            icon={Layers}
            tone="neutral"
            label={t("detailStats.retention")}
            value={<span className="nums text-base font-semibold">{t("detailStats.daysValue", { count: job.retention.keepDays })}</span>}
            hint={job.retention.gfs ? t("detailStats.gfsLongTerm") : retentionLabel(job.retention)}
          />
        )}
      </KpiBand>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">{t("detailTabs.overview")}</TabsTrigger>
          {!noVms && <TabsTrigger value="objects">{t("detailTabs.objects")}</TabsTrigger>}
          {inventory && mayListInventoryBackups && (
            <TabsTrigger value="backups">{t("inventoryBackups:details.backupsTab")}</TabsTrigger>
          )}
          <TabsTrigger value="history">{t("detailTabs.history")}</TabsTrigger>
          {!noVms && <TabsTrigger value="settings">{t("detailTabs.settings")}</TabsTrigger>}
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          {activeRun ? (
            <ActiveRunPanel run={activeRun} />
          ) : justFinished ? (
            <ActiveRunPanel run={justFinished} />
          ) : (
            lastFinished && <LastRunSummary run={lastFinished} />
          )}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-7">
              {config ? (
                <ConfigBackupResults settings={config} />
              ) : inventory ? (
                <InventoryBackupResults settings={inventory} />
              ) : (
                <ThroughputChart runs={runs} accent={job.accent} />
              )}
            </div>
            <div className="lg:col-span-5">
              <Card className="flex h-full flex-col p-5">
                <h3 className="text-sm font-semibold">{t("about.title")}</h3>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  {job.description?.trim() || t("about.noDescription")}
                </p>
                <div className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
                  <Detail label={t("about.schedule")} value={jobScheduleLabel(job)} />
                  {copy && (
                    <>
                      <Detail label={t("copy.about.mode")} value={copyModeLabel(copy.mode)} />
                      <Detail
                        label={t("copy.about.from")}
                        value={[...copy.sourceJobs, ...copy.sourceRepositories].map((s) => s.name).join(", ")}
                      />
                      <Detail label={t("copy.about.window")} value={copyWindowLabel(copy.window)} />
                    </>
                  )}
                  {config ? (
                    <>
                      <Detail
                        label={t("configBackup.summary.repositories")}
                        value={config.repositories.map((r) => r.name ?? r.id).join(", ")}
                      />
                      <Detail label={t("configBackup.summary.stores")} value={t("configBackup.summary.configuration")} />
                      <Detail label={t("configBackup.form.keep")} value={t("configBackup.summary.keepValue", { count: config.keep })} />
                      <Detail label={t("about.encryption")} value={t("configBackup.encryption")} />
                    </>
                  ) : inventory ? (
                    <>
                      <Detail
                        label={t("inventoryBackups:form.inventory")}
                        value={inventory.inventory.name ?? inventory.inventory.id ?? t("common:generic.na")}
                      />
                      <Detail
                        label={t("configBackup.summary.repositories")}
                        value={inventory.repositories.map((r) => r.name ?? r.id).join(", ")}
                      />
                      <Detail label={t("inventoryBackups:form.keep")} value={t("inventoryBackups:form.keepValue", { count: inventory.keep })} />
                      <Detail
                        label={t("about.encryption")}
                        value={t(inventory.recoveryKey ? "inventoryBackups:facts.opensWithBoth" : "inventoryBackups:facts.opensWithPassword")}
                      />
                    </>
                  ) : repl ? (
                    <ReplicationAbout replication={repl} />
                  ) : (
                    <>
                      <Detail label={t("fullSchedule.active")} value={fullScheduleLabel(job.activeFullSchedule)} />
                      <Detail label={t("fullSchedule.synthetic")} value={fullScheduleLabel(job.syntheticFullSchedule)} />
                      <Detail label={t("about.retention")} value={retentionLabel(job.retention)} />
                      <Detail label={t("about.scope")} value={job.scopeSummary} />
                      <Detail
                        label={t("about.encryption")}
                        value={job.options.encryption ? t("about.aes256") : t("state.off")}
                      />
                      <Detail
                        label={t("about.compression")}
                        value={t("settings.compressionLevel", { level: job.options.compression })}
                      />
                    </>
                  )}
                  <Detail label={t("about.created")} value={formatDateTime(job.createdAt)} />
                </div>
              </Card>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="objects">
          {!noVms && <JobObjectsTab job={job} />}
        </TabsContent>

        {inventory?.inventory.id && mayListInventoryBackups && (
          <TabsContent value="backups">
            <Card className="p-5">
              <InventoryBackupList filter={{ inventoryId: inventory.inventory.id }} />
            </Card>
          </TabsContent>
        )}

        <TabsContent value="history">
          {noVms ? <ConfigBackupRuns runs={runs} /> : <RunHistoryTable runs={runs} />}
          {history.data?.complete === false && (
            <p className="mt-3 text-xs text-muted-foreground">{t("history.newestOnly", { count: runs.length })}</p>
          )}
        </TabsContent>

        <TabsContent value="settings">
          {!noVms && (
            <JobSettingsTab
              job={job}
              repository={repository}
              onApplyRetention={runsFull && canRetention ? () => setRetentionOpen(true) : undefined}
            />
          )}
        </TabsContent>
      </Tabs>

      <DeleteJobDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={job.name}
        runningCount={deleteBlocked ? 1 : 0}
        replica={replicaOf(job)}
        configBackup={Boolean(config)}
        inventoryBackup={Boolean(inventory)}
        onConfirm={({ deleteReplica }) => handleDelete(deleteReplica)}
      />
      {runsFull && <RetentionDialog job={job} open={retentionOpen} onOpenChange={setRetentionOpen} />}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {/* A long value (a copy window, several sources) is cut, and readable whole on hover. */}
      <span className="truncate font-medium" title={value}>
        {value}
      </span>
    </div>
  );
}

function DeleteJobButton({ blocked, onClick }: { blocked: boolean; onClick: () => void }) {
  const { t } = useTranslation("jobs");
  const button = (
    <Button
      variant="outline"
      className="text-danger-text hover:border-danger hover:text-danger"
      disabled={blocked}
      aria-label={t("actions.deleteJob")}
      onClick={onClick}
    >
      <Trash2 className="h-4 w-4" />
      {t("common:actions.delete")}
    </Button>
  );
  if (!blocked) return button;
  return (
    <Hint label={t("delete.blocked")}>
      <span tabIndex={0} className="inline-flex cursor-not-allowed">
        {button}
      </span>
    </Hint>
  );
}
