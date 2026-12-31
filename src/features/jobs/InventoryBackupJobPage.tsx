// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { AlertCircle, AlertTriangle, Clock, Cluster, Database, KeyRound, Layers, Lock, Play } from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { NO_PASSWORD, NewPasswordFields, newPasswordProblem } from "@/components/NewPasswordFields";
import { NotPermitted } from "@/components/NotPermitted";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { RecoveryKeyDialog } from "@/features/inventory-backups/RecoveryKeyDialog";
import { hasInventoryBackups, INVENTORY_BACKUP_KEEP, INVENTORY_BACKUP_MIN_PASSWORD } from "@/lib/inventory-backup";
import { resourceNameErrorKey, resourceNameProblem } from "@/lib/resource-name";
import { nextFullBackupRun } from "@/lib/schedule";
import { displayTimeZone, formatDateTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { serverNow } from "@/lib/server-now";
import { apiErrorMessage, fullScheduleKey } from "@/services/api.http";
import { hasRead } from "@/store/selectors";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { BackupJob, InventoryBackupJobInput } from "@/types";
import { FormCard, RepositoryOption, ScheduleFields } from "./ConfigBackupJobPage";
import { ToggleRow, WizardSkeleton } from "./components/FormBits";
import { fullScheduleForm, toFullSchedule, type FullScheduleForm } from "./components/FullScheduleFields";
import { SummaryRow } from "./components/JobSummaryPanel";
import { fullScheduleLabel, runRefusedReason, uniqueJobName } from "./lib";

/** Plain ASCII in every language: the appliance refuses accents in a name. */
const DEFAULT_NAME = "Cluster configuration";

/** What an edit does about the recovery key: leave it, make a new one, or stop using one. */
type KeyChoice = "keep" | "new" | "stop";

/**
 * The form of an inventory-backup job (ABR-813): which inventory's
 * configuration, where to, under which password and recovery key, how many
 * backups to keep and when. It has no VMs, retention or backup options, and
 * both creating and changing one take the right to open inventory backups,
 * since they hold the cluster's keys.
 */
export default function InventoryBackupJobPage() {
  const { t } = useTranslation("jobs");
  const { jobId } = useParams<{ jobId: string }>();
  const ready = useWorldStore(hasRead("jobs", "environments"));
  const existing = useWorldStore((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const canOpen = useCan("inventory_backup.open");
  const canCreate = useCan("job.create");
  const canEdit = useCan("job.edit");
  if (!canOpen || (jobId ? !canEdit : !canCreate)) return <NotPermitted />;
  if (!ready) return <WizardSkeleton title={t("create.loadingJob")} />;
  if (jobId && !existing?.inventoryBackup) return <Navigate to="/jobs" replace />;
  return <InventoryBackupForm existing={existing} />;
}

interface FormState {
  name: string;
  description: string;
  inventoryId: string;
  repositoryIds: string[];
  keep: string;
  /** On creation: make a recovery key. */
  recoveryKey: boolean;
  keyChoice: KeyChoice;
  schedule: FullScheduleForm;
  enabled: boolean;
}

function InventoryBackupForm({ existing }: { existing?: BackupJob }) {
  const { t } = useTranslation("inventoryBackups");
  const { t: tJobs } = useTranslation("jobs");
  const { t: tNav } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const navigate = useNavigate();
  const jobs = useWorldStore((s) => s.jobs);
  const environments = useWorldStore((s) => s.environments);
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const createJob = useWorldStore((s) => s.createInventoryBackupJob);
  const updateJob = useWorldStore((s) => s.updateInventoryBackupJob);
  const runJob = useWorldStore((s) => s.runJob);
  const canStart = useCan("job.start");
  const stored = existing?.inventoryBackup;
  const inventories = environments.filter(hasInventoryBackups);

  const [form, setForm] = useState<FormState>(() => ({
    name: existing?.name ?? uniqueJobName(DEFAULT_NAME, new Set(jobs.map((j) => j.name.trim().toLowerCase()))),
    description: existing?.description ?? "",
    inventoryId: stored?.inventory.id ?? (inventories.length === 1 ? inventories[0].id : ""),
    repositoryIds: stored?.repositories.map((r) => r.id) ?? [],
    keep: String(stored?.keep ?? INVENTORY_BACKUP_KEEP.default),
    recoveryKey: false,
    keyChoice: "keep",
    schedule: {
      ...fullScheduleForm(stored?.schedule, {
        on: true,
        frequency: "daily",
        atTime: "02:00",
        daysOfWeek: [6],
        dayOfMonth: 1,
      }),
      on: existing ? Boolean(stored?.schedule) : true,
    },
    enabled: existing ? existing.state !== "disabled" : true,
  }));
  const [secret, setSecret] = useState(NO_PASSWORD);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** The recovery key a save made, and where to go once it is kept. */
  const [shownKey, setShownKey] = useState<{ key: string; then: string } | null>(null);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const setSchedule = (patch: Partial<FullScheduleForm>) => setForm((f) => ({ ...f, schedule: { ...f.schedule, ...patch } }));

  /* A repository the job writes to that the list does not have still shows, so that it can be taken off. */
  const options = useMemo(() => {
    const known = new Set(repositories.map((r) => r.id));
    const gone = (stored?.repositories ?? []).filter((r) => !known.has(r.id));
    return [...repositories, ...gone.map((r) => ({ id: r.id, name: r.name ?? r.id }))];
  }, [repositories, stored]);
  const chosen = options.filter((r) => form.repositoryIds.includes(r.id));
  const inventory = stored?.inventory ?? {
    id: form.inventoryId || null,
    name: environments.find((e) => e.id === form.inventoryId)?.name ?? null,
  };

  /* ------------------------------ validation ----------------------------- */
  const nameProblem = resourceNameProblem(form.name);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const nameError = nameProblem ? (nameErrorKey ? tCommon(nameErrorKey) : tJobs("create.errors.name")) : null;
  const keepsPassword = Boolean(stored?.passwordSet) && !secret.password && !secret.confirm;
  const passwordProblem = keepsPassword ? null : newPasswordProblem(secret);
  const keep = Number(form.keep);
  const keepValid = Number.isInteger(keep) && keep >= INVENTORY_BACKUP_KEEP.min && keep <= INVENTORY_BACKUP_KEEP.max;
  const errors = [
    nameError,
    !existing && !form.inventoryId && t("form.errors.inventory"),
    // Changing the list replaces it: an edit keeps at least one.
    existing && chosen.length === 0 && t("form.errors.repository"),
    passwordProblem && tJobs(`configBackup.errors.${passwordProblem}`, { count: INVENTORY_BACKUP_MIN_PASSWORD }),
    !keepValid && t("form.errors.keep", { min: INVENTORY_BACKUP_KEEP.min, max: INVENTORY_BACKUP_KEEP.max }),
    form.schedule.on && form.schedule.frequency === "weekly" && !form.schedule.daysOfWeek.length && tJobs("create.errors.scheduleDays"),
  ].filter((error): error is string => Boolean(error));

  const schedule = form.schedule.on ? toFullSchedule(form.schedule, true) : null;
  const firstRun = !form.enabled
    ? tJobs("configBackup.firstRun.disabled")
    : !schedule
      ? tJobs("create.firstRun.manual")
      : (() => {
          const next = nextFullBackupRun({ ...schedule, timezone: schedule.timezone || displayTimeZone() }, new Date(serverNow()));
          return next ? formatDateTime(next, { weekday: true }) : tCommon("generic.na");
        })();
  const willHaveKey = existing ? (form.keyChoice === "keep" ? Boolean(stored?.recoveryKey) : form.keyChoice === "new") : form.recoveryKey;

  const submit = async (runNow: boolean) => {
    setTouched(true);
    if (errors.length) return;
    setSubmitting(true);
    const input: InventoryBackupJobInput = {
      name: form.name,
      description: form.description.trim(),
      repositoryIds: form.repositoryIds,
      password: secret.password || null,
      keep,
      schedule,
      enabled: form.enabled,
    };
    try {
      if (existing) {
        // An unchanged schedule stays out: sending it moves the next run.
        const before = stored?.schedule ? { ...stored.schedule, enabled: true } : null;
        if (fullScheduleKey(before) === fullScheduleKey(schedule)) delete input.schedule;
        if (form.keyChoice !== "keep") input.recoveryKey = form.keyChoice === "new";
        const saved = await updateJob(existing.id, input);
        toast.success(tJobs("create.toast.updated"), { description: input.name });
        const then = `/jobs/${existing.id}`;
        if (saved.recoveryKey) setShownKey({ key: saved.recoveryKey, then });
        else navigate(then);
        return;
      }
      const saved = await createJob({ ...input, inventoryId: form.inventoryId, recoveryKey: form.recoveryKey });
      const { job } = saved;
      const run = runNow ? await runJob(job.id) : null;
      toast.success(tJobs(run?.sessionId ? "create.toast.createdRun" : "create.toast.created", { name: job.name }), {
        description: `${job.scopeSummary} · ${schedule ? fullScheduleLabel(schedule) : tJobs("schedule.manual")}`,
      });
      if (saved.warning) toast.warning(t("form.scheduleKept"), { description: saved.warning });
      if (run && !run.sessionId)
        toast.error(tJobs("toast.runRefused", { name: job.name }), { description: runRefusedReason(job, run) });
      const then = `/jobs/${job.id}`;
      if (saved.recoveryKey) setShownKey({ key: saved.recoveryKey, then });
      else navigate(then);
    } catch (err) {
      toast.error(tJobs("create.toast.rejected"), { description: apiErrorMessage(err) ?? tJobs("create.toast.rejectedDesc") });
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        backTo={existing ? { href: `/jobs/${existing.id}`, label: existing.name } : { href: "/jobs", label: tNav("backups") }}
        title={t(existing ? "form.editTitle" : "form.title")}
        description={t(existing ? "form.editDescription" : "form.description")}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="space-y-1.5">
                <Label htmlFor="inventory-job-name">{tJobs("create.jobName")}</Label>
                <Input
                  id="inventory-job-name"
                  value={form.name}
                  onChange={(e) => set({ name: e.target.value })}
                  aria-invalid={nameError !== null}
                  className={cn(nameError && "border-danger")}
                />
                {nameError && <p className="text-xs text-danger">{nameError}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inventory-job-description">{tJobs("configBackup.form.descriptionLabel")}</Label>
                <Input id="inventory-job-description" value={form.description} onChange={(e) => set({ description: e.target.value })} />
              </div>
            </CardContent>
          </Card>

          <FormCard icon={Cluster} title={t("form.inventory")} hint={t(existing ? "form.inventoryFixed" : "form.inventoryHint")}>
            {existing ? (
              <p className="text-sm font-medium">{inventory.name ?? inventory.id ?? "—"}</p>
            ) : inventories.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("form.noInventory")}</p>
            ) : (
              <Select value={form.inventoryId} onValueChange={(inventoryId) => set({ inventoryId })}>
                <SelectTrigger className="sm:w-80" aria-label={t("form.inventory")}>
                  <SelectValue placeholder={t("form.chooseInventory")} />
                </SelectTrigger>
                <SelectContent>
                  {inventories.map((environment) => (
                    <SelectItem key={environment.id} value={environment.id}>
                      {environment.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">{t("form.whatItHolds")}</p>
          </FormCard>

          <FormCard
            icon={Database}
            title={tJobs("configBackup.form.repositories")}
            hint={t(existing ? "form.repositoriesEditHint" : "form.repositoriesHint")}
          >
            {!repositoriesReady && <Skeleton className="h-12 w-full" />}
            <div className="divide-y divide-border border border-border" role="group" aria-label={tJobs("configBackup.form.repositories")}>
              {options.map((repo) => (
                <RepositoryOption
                  key={repo.id}
                  repo={repo}
                  checked={form.repositoryIds.includes(repo.id)}
                  onChange={(checked) =>
                    set({
                      repositoryIds: checked ? [...form.repositoryIds, repo.id] : form.repositoryIds.filter((id) => id !== repo.id),
                    })
                  }
                />
              ))}
            </div>
            {touched && existing && chosen.length === 0 && <p className="text-xs text-danger">{t("form.errors.repository")}</p>}
          </FormCard>

          <FormCard icon={KeyRound} title={t("form.secrets")}>
            <div className="space-y-1 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
              {(["noSecretNoBackup", "lostWithServer", "holdsKeys"] as const).map((key) => (
                <p key={key} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t(`form.warnings.${key}`)}
                </p>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <NewPasswordFields
                id="inventory-job"
                value={secret}
                onChange={setSecret}
                showProblem={(touched || Boolean(secret.confirm)) && !keepsPassword}
                passwordLabel={tJobs(stored?.passwordSet ? "configBackup.form.newPassword" : "configBackup.form.password")}
                confirmLabel={tJobs("configBackup.confirmLabel")}
                hint={stored?.passwordSet ? tJobs("configBackup.form.keepPassword") : tJobs("configBackup.passwordHint", { count: INVENTORY_BACKUP_MIN_PASSWORD })}
              />
            </div>
            {existing ? (
              <RecoveryKeyChoice has={Boolean(stored?.recoveryKey)} value={form.keyChoice} onChange={(keyChoice) => set({ keyChoice })} />
            ) : (
              <ToggleRow
                label={t("form.recoveryKey")}
                hint={t("form.recoveryKeyHint")}
                checked={form.recoveryKey}
                onChange={(recoveryKey) => set({ recoveryKey })}
              />
            )}
            {existing && (!keepsPassword || form.keyChoice !== "keep") && (
              <p className="text-xs text-muted-foreground">{t("form.oldBackups")}</p>
            )}
          </FormCard>

          <FormCard icon={Layers} title={t("form.keep")} hint={t("form.keepHint")}>
            <div className="flex items-center gap-2">
              <Input
                id="inventory-job-keep"
                type="number"
                inputMode="numeric"
                min={INVENTORY_BACKUP_KEEP.min}
                max={INVENTORY_BACKUP_KEEP.max}
                className={cn("w-28", !keepValid && "border-danger")}
                value={form.keep}
                aria-label={t("form.keep")}
                onChange={(e) => set({ keep: e.target.value })}
              />
              <span className="text-sm text-muted-foreground">{t("form.keepUnit", { count: keepValid ? keep : 0 })}</span>
            </div>
          </FormCard>

          <FormCard icon={Clock} title={tJobs("create.howOften")}>
            <ScheduleFields value={form.schedule} stored={stored?.schedule} onChange={setSchedule} />
            <ToggleRow
              label={tJobs("configBackup.form.enabled")}
              hint={tJobs(form.enabled ? "configBackup.form.enabledHint" : "configBackup.form.disabledHint")}
              checked={form.enabled}
              onChange={(enabled) => set({ enabled })}
            />
          </FormCard>
        </div>

        <div className="lg:col-span-4">
          <Card className="overflow-hidden lg:sticky lg:top-4">
            <div className="border-b border-border bg-muted/20 px-4 py-3">
              <p className="label-overline">{tJobs(existing ? "summary.reviewChanges" : "summary.yourNewJob")}</p>
              <p className="mt-0.5 truncate text-sm font-semibold">{form.name || tJobs("summary.untitled")}</p>
            </div>
            <div className="space-y-3 p-4">
              <SummaryRow icon={Cluster} label={t("form.inventory")} wrap>
                <span className="font-medium">{inventory.name ?? tCommon("generic.na")}</span>
              </SummaryRow>
              <SummaryRow icon={Database} label={tJobs("configBackup.summary.repositories")} wrap>
                <span className="font-medium">{chosen.map((r) => r.name).join(", ") || t("form.ofBackupJobs")}</span>
              </SummaryRow>
              <SummaryRow icon={Clock} label={tJobs("summary.schedule")} wrap>
                <span className="font-medium">{schedule ? fullScheduleLabel(schedule) : tJobs("schedule.manual")}</span>
              </SummaryRow>
              <SummaryRow icon={Play} label={tJobs(existing ? "configBackup.summary.nextRun" : "summary.firstRun")} wrap>
                <span className="font-medium">{firstRun}</span>
              </SummaryRow>
              <SummaryRow icon={Layers} label={t("form.keep")} wrap>
                <span className="font-medium">{keepValid ? t("form.keepValue", { count: keep }) : tCommon("generic.na")}</span>
              </SummaryRow>
              <SummaryRow icon={Lock} label={t("form.opensWith")} wrap>
                <span className="font-medium">{t(willHaveKey ? "facts.opensWithBoth" : "facts.opensWithPassword")}</span>
              </SummaryRow>

              {errors.length > 0 && (
                <div className="space-y-1 border border-danger/30 bg-danger-subtle/60 p-2.5">
                  {errors.map((error) => (
                    <p key={error} className="flex items-center gap-1.5 text-xs text-danger">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      {error}
                    </p>
                  ))}
                </div>
              )}

              <div className="space-y-2 pt-1">
                <Button className="w-full" disabled={errors.length > 0 || submitting} onClick={() => void submit(false)}>
                  {tJobs(existing ? "summary.saveChanges" : "summary.createJob")}
                </Button>
                {!existing && canStart && form.enabled && (
                  <Button variant="outline" className="w-full" disabled={errors.length > 0 || submitting} onClick={() => void submit(true)}>
                    <Play className="h-4 w-4" />
                    {tJobs("summary.createAndRun")}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
      {shownKey && <RecoveryKeyDialog recoveryKey={shownKey.key} onClose={() => navigate(shownKey.then)} />}
    </div>
  );
}

/** An edit's recovery key: keep it as it is, make a new one, or stop using one. */
function RecoveryKeyChoice({ has, value, onChange }: { has: boolean; value: KeyChoice; onChange: (value: KeyChoice) => void }) {
  const { t } = useTranslation("inventoryBackups");
  const choices: KeyChoice[] = has ? ["keep", "new", "stop"] : ["keep", "new"];
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">{t("form.recoveryKey")}</p>
      <p className="text-xs text-muted-foreground">{t(has ? "form.recoveryKeyHas" : "form.recoveryKeyNone")}</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("form.recoveryKey")}>
        {choices.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={value === choice}
            onClick={() => onChange(choice)}
            className={cn(
              "border px-3 py-1 text-sm font-medium transition-colors",
              value === choice ? "border-primary/40 bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`form.keyChoice.${has ? choice : choice === "keep" ? "none" : "new"}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
