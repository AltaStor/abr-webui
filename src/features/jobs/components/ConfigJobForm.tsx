// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { AlertCircle, Clock, Database, KeyRound, Layers, Lock, Play } from "@/lib/icons";
import { useInputBeforeSignIn, useKeepInput, useUnsavedInput } from "@/app/unsaved";
import { PageHeader } from "@/components/PageHeader";
import { NewPasswordFields } from "@/components/NewPasswordFields";
import { NO_PASSWORD, newPasswordProblem } from "@/lib/new-password";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { REPO_TYPE_META } from "@/features/repositories/components/repoMeta";
import { resourceNameErrorKey, resourceNameProblem } from "@/lib/resource-name";
import { nextFullBackupRun } from "@/lib/schedule";
import { serverNow } from "@/lib/server-now";
import { displayTimeZone, formatDateTime, isDisplayZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { apiErrorMessage, fullScheduleKey } from "@/services/api.http";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { BackupJob, ConfigBackupJobInput, ConfigBackupSettings, FullBackupSchedule, Repository } from "@/types";
import { runRefusedReason } from "@/lib/run-refused";
import { fullScheduleLabel, uniqueJobName } from "../lib";
import { FormCard, ToggleRow } from "./FormBits";
import { ScheduleWhenFields } from "./FullScheduleFields";
import { fullScheduleForm, toFullSchedule, type FullScheduleForm } from "../full-schedule";
import { SummaryRow } from "./JobSummaryPanel";

/** The intervals offered for a periodic schedule, in minutes. */
const INTERVALS = [15, 60, 360, 1440];

type Frequency = FullBackupSchedule["frequency"];

/** What a save answers with. */
export interface SavedConfigJob {
  job: BackupJob;
  /** The job was saved, but not all of it: why. */
  warning?: string | null;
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

/** What of the form outlives the end of the session: all but the password. */
export interface KeptInput {
  form: FormState;
  own?: unknown;
}

/**
 * The form of a job that stores a configuration, encrypted, in repositories:
 * this backup server's own (config-backup) or a cluster's (inventory-backup).
 * Both ask for a name, the repositories, a password, how many backups stay and
 * when; what only one of them asks for comes in from its page.
 */
export function ConfigJobForm<Saved extends SavedConfigJob>({
  id,
  existing,
  stored,
  defaults,
  limits,
  texts,
  what,
  problem,
  own,
  repositories,
  secrets,
  summary,
  create,
  update,
  onSaved,
}: {
  /** Opens the IDs of its fields. */
  id: string;
  existing?: BackupJob;
  stored?: Pick<ConfigBackupSettings, "repositories" | "passwordSet" | "keep" | "schedule">;
  defaults: { name: string; atTime: string };
  limits: { keep: { min: number; max: number; default: number }; password: number };
  texts: { title: string; description: string; repositoriesHint: string; secrets: string; keepHint: string };
  /** The card that says what is backed up, when there is a choice. */
  what?: ReactNode;
  /** What is still missing in the fields of its own. */
  problem?: string | false;
  /** What is in them, no secret among it, and what was when the form opened. */
  own?: { input: unknown; opened: unknown };
  repositories: {
    /** At least one has to be chosen. */
    required: boolean;
    /** Stands in the summary while none is chosen. */
    none: string;
    /** Shown when there is none to choose. */
    empty: string;
  };
  secrets: {
    warning: ReactNode;
    /** Below the password: `keepsPassword` while an edit leaves the stored one. */
    more?: (keepsPassword: boolean) => ReactNode;
  };
  /** Rows of its own in the summary, above and below the shared ones. */
  summary: { top: ReactNode; bottom?: ReactNode };
  create: (input: ConfigBackupJobInput) => Promise<Saved>;
  update: (id: string, input: ConfigBackupJobInput) => Promise<Saved | void>;
  /** Has the page show something first; it then calls `leave`. */
  onSaved?: (saved: Saved | void, leave: () => void) => void;
}) {
  const { t } = useTranslation("jobs");
  const { t: tNav } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const navigate = useNavigate();
  const jobs = useWorldStore((s) => s.jobs);
  const known = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const runJob = useWorldStore((s) => s.runJob);
  const canStart = useCan("job.start");

  const [opened] = useState<FormState>(() => ({
    name: existing?.name ?? uniqueJobName(defaults.name, new Set(jobs.map((j) => j.name.trim().toLowerCase()))),
    description: existing?.description ?? "",
    repositoryIds: stored?.repositories.map((r) => r.id) ?? [],
    keep: String(stored?.keep ?? limits.keep.default),
    schedule: {
      ...fullScheduleForm(stored?.schedule, {
        on: true,
        frequency: "daily",
        atTime: defaults.atTime,
        daysOfWeek: [6],
        dayOfMonth: 1,
      }),
      on: existing ? Boolean(stored?.schedule) : true,
    },
    enabled: existing ? existing.state !== "disabled" : true,
  }));
  const before = useInputBeforeSignIn<KeptInput>();
  const [form, setForm] = useState<FormState>(before?.form ?? opened);
  const [secret, setSecret] = useState(NO_PASSWORD);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const setSchedule = (patch: Partial<FullScheduleForm>) =>
    setForm((f) => ({ ...f, schedule: { ...f.schedule, ...patch } }));

  const changed = JSON.stringify([form, own?.input]) !== JSON.stringify([opened, own?.opened]);
  const inputIsSaved = useUnsavedInput(changed || Boolean(secret.password || secret.confirm));
  useKeepInput(changed, { form, own: own?.input } satisfies KeptInput);

  /* A repository the job writes to that the list does not have still shows,
   * so that it can be taken off. */
  const options = useMemo(() => {
    const ids = new Set(known.map((r) => r.id));
    const gone = (stored?.repositories ?? []).filter((r) => !ids.has(r.id));
    return [...known, ...gone.map((r) => ({ id: r.id, name: r.name ?? r.id }))];
  }, [known, stored]);
  const chosen = options.filter((r) => form.repositoryIds.includes(r.id));

  /* ------------------------------ validation ----------------------------- */
  const nameProblem = resourceNameProblem(form.name);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const nameError = nameProblem ? (nameErrorKey ? tCommon(nameErrorKey) : t("create.errors.name")) : null;
  const noRepository = repositories.required && chosen.length === 0;
  const keepsPassword = Boolean(stored?.passwordSet) && !secret.password && !secret.confirm;
  const passwordProblem = keepsPassword ? null : newPasswordProblem(secret);
  const keep = Number(form.keep);
  const keepValid = Number.isInteger(keep) && keep >= limits.keep.min && keep <= limits.keep.max;
  const errors = [
    nameError,
    problem,
    noRepository && t("configBackup.errors.repository"),
    passwordProblem && t(`configBackup.errors.${passwordProblem}`, { count: limits.password }),
    !keepValid && t("configBackup.errors.keep", { min: limits.keep.min, max: limits.keep.max }),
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
          return next ? formatDateTime(next, { weekday: true }) : tCommon("generic.na");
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
    const finish = (saved: Saved | void, jobId: string) => {
      inputIsSaved();
      const leave = () => navigate(`/jobs/${jobId}`);
      if (onSaved) onSaved(saved, leave);
      else leave();
    };
    try {
      if (existing) {
        // An unchanged schedule stays out: sending it moves the next run.
        const before = stored?.schedule ? { ...stored.schedule, enabled: true } : null;
        if (fullScheduleKey(before) === fullScheduleKey(schedule)) delete input.schedule;
        const saved = await update(existing.id, input);
        toast.success(t("create.toast.updated"), { description: input.name });
        finish(saved, existing.id);
        return;
      }
      const saved = await create(input);
      const { job } = saved;
      const run = runNow ? await runJob(job.id) : null;
      toast.success(t(run?.sessionId ? "create.toast.createdRun" : "create.toast.created", { name: job.name }), {
        description: `${job.scopeSummary} · ${schedule ? fullScheduleLabel(schedule) : t("schedule.manual")}`,
      });
      if (saved.warning) toast.warning(t("configBackup.form.scheduleKept"), { description: saved.warning });
      if (run && !run.sessionId)
        toast.error(t("domain:runRefused.title", { name: job.name }), { description: runRefusedReason(job, run) });
      finish(saved, job.id);
    } catch (err) {
      toast.error(t("create.toast.rejected"), { description: apiErrorMessage(err) ?? t("create.toast.rejectedDesc") });
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        backTo={existing ? { href: `/jobs/${existing.id}`, label: existing.name } : { href: "/jobs", label: tNav("backups") }}
        title={texts.title}
        description={texts.description}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>{t("create.jobName")}</Label>
                <Input
                  id={`${id}-name`}
                  value={form.name}
                  onChange={(e) => set({ name: e.target.value })}
                  aria-invalid={nameError !== null}
                  className={cn(nameError && "border-danger")}
                />
                {nameError && <p className="text-xs text-danger">{nameError}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-description`}>{t("configBackup.form.descriptionLabel")}</Label>
                <Input
                  id={`${id}-description`}
                  value={form.description}
                  onChange={(e) => set({ description: e.target.value })}
                />
              </div>
            </CardContent>
          </Card>

          {what}

          <FormCard icon={Database} title={t("configBackup.form.repositories")} hint={texts.repositoriesHint}>
            {!repositoriesReady && <Skeleton className="h-12 w-full" />}
            {options.length === 0 ? (
              repositoriesReady && <p className="text-sm text-muted-foreground">{repositories.empty}</p>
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
                          : form.repositoryIds.filter((r) => r !== repo.id),
                      })
                    }
                  />
                ))}
              </div>
            )}
            {touched && noRepository && options.length > 0 && (
              <p className="text-xs text-danger">{t("configBackup.errors.repository")}</p>
            )}
          </FormCard>

          <FormCard icon={KeyRound} title={texts.secrets}>
            {secrets.warning}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <NewPasswordFields
                id={id}
                value={secret}
                onChange={setSecret}
                showProblem={(touched || Boolean(secret.confirm)) && !keepsPassword}
                passwordLabel={t(stored?.passwordSet ? "configBackup.form.newPassword" : "configBackup.form.password")}
                confirmLabel={t("configBackup.confirmLabel")}
                hint={
                  stored?.passwordSet
                    ? t("configBackup.form.keepPassword")
                    : t("configBackup.passwordHint", { count: limits.password })
                }
              />
            </div>
            {secrets.more?.(keepsPassword)}
          </FormCard>

          <FormCard icon={Layers} title={t("configBackup.form.keep")} hint={texts.keepHint}>
            <div className="flex items-center gap-2">
              <Input
                id={`${id}-keep`}
                type="number"
                inputMode="numeric"
                min={limits.keep.min}
                max={limits.keep.max}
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
            <ScheduleFields id={id} value={form.schedule} stored={stored?.schedule} onChange={setSchedule} />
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
              {summary.top}
              <SummaryRow icon={Database} label={t("configBackup.summary.repositories")} wrap>
                <span className="font-medium">{chosen.map((r) => r.name).join(", ") || repositories.none}</span>
              </SummaryRow>
              <SummaryRow icon={Clock} label={t("summary.schedule")} wrap>
                <span className="font-medium">{schedule ? fullScheduleLabel(schedule) : t("schedule.manual")}</span>
              </SummaryRow>
              <SummaryRow icon={Play} label={t(existing ? "configBackup.summary.nextRun" : "summary.firstRun")} wrap>
                <span className="font-medium">{firstRun}</span>
              </SummaryRow>
              <SummaryRow icon={Layers} label={t("configBackup.form.keep")} wrap>
                <span className="font-medium">
                  {keepValid ? t("configBackup.summary.keepValue", { count: keep }) : tCommon("generic.na")}
                </span>
              </SummaryRow>
              {summary.bottom}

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

function RepositoryOption({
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

/** The schedule of such a job: none, daily, weekly, monthly or every
 *  few minutes or hours. A cron one set from the CLI is offered as it is. */
function ScheduleFields({
  id,
  value,
  stored,
  onChange,
}: {
  id: string;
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
          <Label htmlFor={`${id}-interval`}>{t("configBackup.form.every")}</Label>
          <Select value={String(minutes)} onValueChange={(v) => onChange({ everyMinutes: Number(v) })}>
            <SelectTrigger id={`${id}-interval`} className="w-40">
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
          id={id}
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
