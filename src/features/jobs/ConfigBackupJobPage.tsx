// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { AlertCircle, AlertTriangle, Clock, Database, KeyRound, Layers, Lock, Play, ServerCog } from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { NO_PASSWORD, NewPasswordFields, newPasswordProblem } from "@/components/NewPasswordFields";
import { NotPermitted } from "@/components/NotPermitted";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { CONFIG_BACKUP_KEEP, CONFIG_BACKUP_MIN_PASSWORD } from "@/lib/config-backup";
import { resourceNameErrorKey, resourceNameProblem } from "@/lib/resource-name";
import { nextFullBackupRun } from "@/lib/schedule";
import { displayTimeZone, formatDateTime, isDisplayZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { serverNow } from "@/lib/server-now";
import { REPO_TYPE_META } from "@/features/repositories/components/repoMeta";
import { apiErrorMessage, fullScheduleKey } from "@/services/api.http";
import { hasRead } from "@/store/selectors";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { BackupJob, ConfigBackupJobInput, FullBackupSchedule, Repository } from "@/types";
import { ToggleRow, WizardSkeleton } from "./components/FormBits";
import { ScheduleWhenFields, fullScheduleForm, toFullSchedule, type FullScheduleForm } from "./components/FullScheduleFields";
import { SummaryRow } from "./components/JobSummaryPanel";
import { fullScheduleLabel, runRefusedReason, uniqueJobName } from "./lib";

/** Plain ASCII in every language: the appliance refuses accents in a name. */
const DEFAULT_NAME = "Configuration backup";

/** The intervals offered for a periodic schedule, in minutes. */
const INTERVALS = [15, 60, 360, 1440];

type Frequency = FullBackupSchedule["frequency"];

/**
 * The form of a config-backup job (ABR-786): where the appliance's encrypted
 * configuration goes, under which password, how many backups stay and when. It
 * has no VMs, retention or backup options, and both creating and changing one take the right to
 * export the configuration, since its copies hold all of it.
 */
export default function ConfigBackupJobPage() {
  const { t } = useTranslation("jobs");
  const { jobId } = useParams<{ jobId: string }>();
  const ready = useWorldStore(hasRead("jobs"));
  const existing = useWorldStore((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const canExport = useCan("system.export");
  const canEdit = useCan("job.edit");
  if (!canExport || (jobId && !canEdit)) return <NotPermitted />;
  // The form takes its first values from the job.
  if (!ready) return <WizardSkeleton title={t("create.loadingJob")} />;
  if (jobId && !existing) return <Navigate to="/jobs" replace />;
  return <ConfigBackupForm existing={existing} />;
}

interface FormState {
  name: string;
  description: string;
  repositoryIds: string[];
  /** As typed; checked before it is sent. */
  keep: string;
  /** `on`: the job has a schedule; otherwise it runs only when started. */
  schedule: FullScheduleForm;
  enabled: boolean;
}

function ConfigBackupForm({ existing }: { existing?: BackupJob }) {
  const { t } = useTranslation("jobs");
  const { t: tNav } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const navigate = useNavigate();
  const jobs = useWorldStore((s) => s.jobs);
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const createConfigBackupJob = useWorldStore((s) => s.createConfigBackupJob);
  const updateConfigBackupJob = useWorldStore((s) => s.updateConfigBackupJob);
  const runJob = useWorldStore((s) => s.runJob);
  const canStart = useCan("job.start");
  const stored = existing?.configBackup;

  const [form, setForm] = useState<FormState>(() => ({
    name: existing?.name ?? uniqueJobName(DEFAULT_NAME, new Set(jobs.map((j) => j.name.trim().toLowerCase()))),
    description: existing?.description ?? "",
    repositoryIds: stored?.repositories.map((r) => r.id) ?? [],
    keep: String(stored?.keep ?? CONFIG_BACKUP_KEEP.default),
    schedule: {
      ...fullScheduleForm(stored?.schedule, {
        on: !existing,
        frequency: "daily",
        atTime: "03:00",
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
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const setSchedule = (patch: Partial<FullScheduleForm>) =>
    setForm((f) => ({ ...f, schedule: { ...f.schedule, ...patch } }));

  /* A repository the job writes to that the list does not have still shows,
   * so that it can be taken off. */
  const options = useMemo(() => {
    const known = new Set(repositories.map((r) => r.id));
    const gone = (stored?.repositories ?? []).filter((r) => !known.has(r.id));
    return [...repositories, ...gone.map((r) => ({ id: r.id, name: r.name ?? r.id }))];
  }, [repositories, stored]);
  const chosen = options.filter((r) => form.repositoryIds.includes(r.id));

  /* ------------------------------ validation ----------------------------- */
  const nameProblem = resourceNameProblem(form.name);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const nameError = nameProblem ? (nameErrorKey ? tCommon(nameErrorKey) : t("create.errors.name")) : null;
  const keepsPassword = Boolean(stored?.passwordSet) && !secret.password && !secret.confirm;
  const passwordProblem = keepsPassword ? null : newPasswordProblem(secret);
  const keep = Number(form.keep);
  const keepValid = Number.isInteger(keep) && keep >= CONFIG_BACKUP_KEEP.min && keep <= CONFIG_BACKUP_KEEP.max;
  const errors = [
    nameError,
    chosen.length === 0 && t("configBackup.errors.repository"),
    passwordProblem && t(`configBackup.errors.${passwordProblem}`, { count: CONFIG_BACKUP_MIN_PASSWORD }),
    !keepValid && t("configBackup.errors.keep", { min: CONFIG_BACKUP_KEEP.min, max: CONFIG_BACKUP_KEEP.max }),
    form.schedule.on &&
      form.schedule.frequency === "weekly" &&
      !form.schedule.daysOfWeek.length &&
      t("create.errors.scheduleDays"),
  ].filter((error): error is string => Boolean(error));

  const schedule = form.schedule.on ? toFullSchedule(form.schedule, true) : null;
  const firstRun = !form.enabled
    ? t("configBackup.firstRun.disabled")
    : !schedule
      ? t("create.firstRun.manual")
      : (() => {
          // A new job's schedule is on server time, which is not written in it.
          const next = nextFullBackupRun({ ...schedule, timezone: schedule.timezone || displayTimeZone() }, new Date(serverNow()));
          return next ? formatDateTime(next, { weekday: true }) : t("common:generic.na");
        })();

  const submit = async (runNow: boolean) => {
    setTouched(true);
    if (errors.length) return;
    setSubmitting(true);
    const input: ConfigBackupJobInput = {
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
        await updateConfigBackupJob(existing.id, input);
        toast.success(t("create.toast.updated"), { description: input.name });
        navigate(`/jobs/${existing.id}`);
        return;
      }
      const job = await createConfigBackupJob(input);
      const run = runNow ? await runJob(job.id) : null;
      toast.success(t(run?.sessionId ? "create.toast.createdRun" : "create.toast.created", { name: job.name }), {
        description: `${job.scopeSummary} · ${schedule ? fullScheduleLabel(schedule) : t("schedule.manual")}`,
      });
      if (run && !run.sessionId)
        toast.error(t("toast.runRefused", { name: job.name }), { description: runRefusedReason(job, run) });
      navigate(`/jobs/${job.id}`);
    } catch (err) {
      toast.error(t("create.toast.rejected"), { description: apiErrorMessage(err) ?? t("create.toast.rejectedDesc") });
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        backTo={existing ? { href: `/jobs/${existing.id}`, label: existing.name } : { href: "/jobs", label: tNav("backups") }}
        title={t(existing ? "configBackup.form.editTitle" : "configBackup.form.title")}
        description={t(existing ? "configBackup.form.editDescription" : "configBackup.form.description")}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="space-y-1.5">
                <Label htmlFor="config-job-name">{t("create.jobName")}</Label>
                <Input
                  id="config-job-name"
                  value={form.name}
                  onChange={(e) => set({ name: e.target.value })}
                  aria-invalid={nameError !== null}
                  className={cn(nameError && "border-danger")}
                />
                {nameError && <p className="text-xs text-danger">{nameError}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="config-job-description">{t("configBackup.form.descriptionLabel")}</Label>
                <Input
                  id="config-job-description"
                  value={form.description}
                  onChange={(e) => set({ description: e.target.value })}
                />
              </div>
            </CardContent>
          </Card>

          <FormCard icon={Database} title={t("configBackup.form.repositories")} hint={t("configBackup.form.repositoriesHint")}>
            {!repositoriesReady && <Skeleton className="h-12 w-full" />}
            {options.length === 0 ? (
              repositoriesReady && <p className="text-sm text-muted-foreground">{t("page.addConfigJobNeedsRepo")}</p>
            ) : (
              <div className="divide-y divide-border border border-border" role="group" aria-label={t("configBackup.form.repositories")}>
                {options.map((repo) => (
                  <RepositoryOption
                    key={repo.id}
                    repo={repo}
                    checked={form.repositoryIds.includes(repo.id)}
                    onChange={(checked) =>
                      set({
                        repositoryIds: checked
                          ? [...form.repositoryIds, repo.id]
                          : form.repositoryIds.filter((id) => id !== repo.id),
                      })
                    }
                  />
                ))}
              </div>
            )}
            {touched && chosen.length === 0 && options.length > 0 && (
              <p className="text-xs text-danger">{t("configBackup.errors.repository")}</p>
            )}
          </FormCard>

          <FormCard icon={KeyRound} title={t("configBackup.form.password")}>
            <div className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <p className="text-xs text-warning-text">{t("configBackup.passwordWarning")}</p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <NewPasswordFields
                id="config-job"
                value={secret}
                onChange={setSecret}
                showProblem={(touched || Boolean(secret.confirm)) && !keepsPassword}
                passwordLabel={t(stored?.passwordSet ? "configBackup.form.newPassword" : "configBackup.form.password")}
                confirmLabel={t("configBackup.confirmLabel")}
                hint={
                  stored?.passwordSet
                    ? t("configBackup.form.keepPassword")
                    : t("configBackup.passwordHint", { count: CONFIG_BACKUP_MIN_PASSWORD })
                }
              />
            </div>
            {stored?.passwordSet && !keepsPassword && (
              <p className="text-xs text-muted-foreground">{t("configBackup.form.oldCopies")}</p>
            )}
          </FormCard>

          <FormCard icon={Layers} title={t("configBackup.form.keep")} hint={t("configBackup.form.keepHint")}>
            <div className="flex items-center gap-2">
              <Input
                id="config-job-keep"
                type="number"
                inputMode="numeric"
                min={CONFIG_BACKUP_KEEP.min}
                max={CONFIG_BACKUP_KEEP.max}
                className={cn("w-28", !keepValid && "border-danger")}
                value={form.keep}
                aria-label={t("configBackup.form.keep")}
                aria-invalid={!keepValid}
                onChange={(e) => set({ keep: e.target.value })}
              />
              <span className="text-sm text-muted-foreground">
                {t("configBackup.form.keepUnit", { count: keepValid ? keep : 0 })}
              </span>
            </div>
          </FormCard>

          <FormCard icon={Clock} title={t("create.howOften")}>
            <ScheduleFields value={form.schedule} stored={stored?.schedule} onChange={setSchedule} />
            <ToggleRow
              label={t("configBackup.form.enabled")}
              hint={t(form.enabled ? "configBackup.form.enabledHint" : "configBackup.form.disabledHint")}
              checked={form.enabled}
              onChange={(enabled) => set({ enabled })}
            />
          </FormCard>
        </div>

        <div className="lg:col-span-4">
          <Card className="overflow-hidden lg:sticky lg:top-4">
            <div className="border-b border-border bg-muted/20 px-4 py-3">
              <p className="label-overline">{t(existing ? "summary.reviewChanges" : "summary.yourNewJob")}</p>
              <p className="mt-0.5 truncate text-sm font-semibold">{form.name || t("summary.untitled")}</p>
            </div>
            <div className="space-y-3 p-4">
              <SummaryRow icon={ServerCog} label={t("configBackup.summary.stores")} wrap>
                <span className="font-medium">{t("configBackup.summary.configuration")}</span>
              </SummaryRow>
              <SummaryRow icon={Database} label={t("configBackup.summary.repositories")} wrap>
                <span className="font-medium">{chosen.map((r) => r.name).join(", ") || t("common:generic.na")}</span>
              </SummaryRow>
              <SummaryRow icon={Clock} label={t("summary.schedule")} wrap>
                <span className="font-medium">{schedule ? fullScheduleLabel(schedule) : t("schedule.manual")}</span>
              </SummaryRow>
              <SummaryRow icon={Play} label={t(existing ? "configBackup.summary.nextRun" : "summary.firstRun")} wrap>
                <span className="font-medium">{firstRun}</span>
              </SummaryRow>
              <SummaryRow icon={Layers} label={t("configBackup.form.keep")} wrap>
                <span className="font-medium">
                  {keepValid ? t("configBackup.summary.keepValue", { count: keep }) : t("common:generic.na")}
                </span>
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
                  {t(existing ? "summary.saveChanges" : "summary.createJob")}
                </Button>
                {!existing && canStart && form.enabled && (
                  <Button
                    variant="outline"
                    className="w-full"
                    disabled={errors.length > 0 || submitting}
                    onClick={() => void submit(true)}
                  >
                    <Play className="h-4 w-4" />
                    {t("summary.createAndRun")}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

export function FormCard({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: typeof Clock;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="h-4 w-4 text-muted-foreground" />
          {title}
        </CardTitle>
        {hint && <CardDescription className="text-xs">{hint}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4 pt-0">{children}</CardContent>
    </Card>
  );
}

export function RepositoryOption({
  repo,
  checked,
  onChange,
}: {
  repo: Pick<Repository, "id" | "name"> & Partial<Repository>;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation("jobs");
  const lock = repo.immutability && repo.immutability.mode !== "none" ? repo.immutability : null;
  return (
    <label className={cn("flex cursor-pointer items-start gap-3 px-3 py-2.5", checked ? "bg-primary/[0.06]" : "hover:bg-muted/40")}>
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium">{repo.name}</span>
          {repo.type && <span className="shrink-0 text-xs text-muted-foreground">{REPO_TYPE_META[repo.type].short}</span>}
        </span>
        {repo.path && <span className="block truncate text-xs text-muted-foreground">{repo.path}</span>}
        {lock && (
          <span className="mt-0.5 flex items-center gap-1 text-xs text-immutable-text">
            <Lock className="h-3 w-3" aria-hidden="true" />
            {t("configBackup.form.heldByLock", { count: lock.retentionDays })}
          </span>
        )}
      </span>
    </label>
  );
}

/** The schedule of a config-backup job: none, daily, weekly, monthly or every
 *  few minutes or hours. A cron one set from the CLI is offered as it is. */
export function ScheduleFields({
  value,
  stored,
  onChange,
}: {
  value: FullScheduleForm;
  stored?: FullBackupSchedule | null;
  onChange: (patch: Partial<FullScheduleForm>) => void;
}) {
  const { t } = useTranslation("jobs");
  const cron = stored?.frequency === "cron" ? stored : undefined;
  const choices: { key: Frequency | "none"; label: string }[] = [
    { key: "daily", label: t("create.preset.daily") },
    { key: "weekly", label: t("create.preset.weekly") },
    { key: "monthly", label: t("create.full.monthly") },
    { key: "periodic", label: t("configBackup.form.periodic") },
    ...(cron ? [{ key: "cron" as const, label: fullScheduleLabel({ ...cron, enabled: true }) }] : []),
    { key: "none", label: t("configBackup.form.noSchedule") },
  ];
  const current = value.on ? value.frequency : "none";
  const minutes = value.everyMinutes ?? 60;
  const intervals = INTERVALS.includes(minutes) ? INTERVALS : [...INTERVALS, minutes].sort((a, b) => a - b);
  const movable = value.timezone && !isDisplayZone(value.timezone);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t("create.howOften")}>
        {choices.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() =>
              onChange(
                key === "none"
                  ? { on: false }
                  : { on: true, frequency: key, ...(key === "periodic" ? { everyMinutes: minutes } : {}) },
              )
            }
            className={cn(
              "border px-3 py-1 text-sm font-medium transition-colors",
              current === key
                ? "border-primary/40 bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
            aria-pressed={current === key}
          >
            {label}
          </button>
        ))}
      </div>
      {current === "none" ? (
        <p className="text-xs text-muted-foreground">{t("configBackup.form.noScheduleHint")}</p>
      ) : current === "cron" ? (
        <p className="text-xs text-muted-foreground">{t("create.full.customNote")}</p>
      ) : current === "periodic" ? (
        <div className="space-y-1.5">
          <Label htmlFor="config-job-interval">{t("configBackup.form.every")}</Label>
          <Select value={String(minutes)} onValueChange={(v) => onChange({ everyMinutes: Number(v) })}>
            <SelectTrigger id="config-job-interval" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {intervals.map((m) => (
                <SelectItem key={m} value={String(m)}>
                  {intervalLabel(m, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <ScheduleWhenFields
          id="config-job"
          value={value}
          onChange={onChange}
          onMoveZone={movable ? () => onChange({ timezone: displayTimeZone() }) : undefined}
        />
      )}
    </div>
  );
}

/** "15 minutes", "6 hours", "1 day". */
function intervalLabel(minutes: number, t: (key: string, options: { count: number }) => string): string {
  if (minutes % 1440 === 0) return t("configBackup.interval.days", { count: minutes / 1440 });
  if (minutes % 60 === 0) return t("configBackup.interval.hours", { count: minutes / 60 });
  return t("configBackup.interval.minutes", { count: minutes });
}
