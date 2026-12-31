// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnimatePresence, m } from "framer-motion";
import {
  AlertTriangle,
  CalendarDays,
  Hand,
  ChevronDown,
  Clock,
  Database,
  DatabaseBackup,
  Globe,
  HardDriveDownload,
  Network,
  Repeat,
  RotateCw,
  Settings2,
  Sliders,
} from "@/lib/icons";
import { useInputBeforeSignIn, useKeepInput, useUnsavedInput } from "@/app/unsaved";
import { PageHeader } from "@/components/PageHeader";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { TimeField } from "@/components/ui/time-field";
import { nextWallClockRun } from "@/lib/schedule";
import { displayTimeZone, formatDateTime, isDisplayZone, scheduleZoneName } from "@/lib/time";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { BYTES_PER_GB, formatStorage } from "@/lib/format";
import { totalVmSizeGB } from "@/lib/vmSize";
import { findVm, isVm, vmKey } from "@/lib/vm-ref";
import { PLATFORM_META } from "@/lib/platform";
import {
  repositorySupportsSyntheticFull,
  syntheticFullOverride,
} from "@/lib/synthetic-full";
import { resourceNameErrorKey, resourceNameProblem } from "@/lib/resource-name";
import { encryptionKeyProblem } from "@/lib/encryption-key";
import { apiErrorCode, apiErrorMessage } from "@/services/api.http";
import { NotPermitted } from "@/components/NotPermitted";
import { useCan } from "@/store/permissions";
import { hasRead } from "@/store/selectors";
import { useServerClockStore } from "@/store/serverClock";
import { useWorldStore } from "@/store/world";
import { REPO_TYPE_META } from "@/features/repositories/components/repoMeta";
import { lacksHostsAccount, lacksS3Keys, reachableFromHyperV, reachableFromPve } from "@/features/repositories/components/share";
import type {
  BackupJob,
  CopyMode,
  JobOptions,
  QuiesceFailureAction,
  ReplicaNetworkMapping,
  ReplicationInput,
} from "@/types";
import i18n from "@/i18n";
import {
  COPY_RETRY_DEFAULTS,
  copySourcesEncrypted,
  copySourcesOnPlatform,
  copySourceVms,
  copyWindowRuleProblem,
} from "@/lib/backup-copy";
import {
  copyModeLabel,
  copyWindowLabel,
  fullScheduleLabel,
  jobScheduleLabel,
  pickAccent,
  retentionLabel,
  scheduleLabel,
  uniqueJobName,
} from "./lib";
import {
  copySettingsOf,
  formOf,
  gfsOf,
  jobPatch,
  jobScope,
  jobSettings,
  ownScheduleOf,
  presetToSchedule,
  scheduleToPreset,
  storedZoneOf,
  type FormExtras,
  type FormState,
  type JobTypeChoice,
  type ScopeVm,
} from "./job-form";
import ConfigBackupJobPage from "./ConfigBackupJobPage";
import InventoryBackupJobPage from "./InventoryBackupJobPage";
import { ScopePicker } from "./components/ScopePicker";
import { ProxmoxScopeNote } from "@/features/inventory/components/ProxmoxVmMarks";
import { JobSummaryPanel, type SummaryData } from "./components/JobSummaryPanel";
import { EncryptionKeyField } from "./components/EncryptionKeyField";
import { HelpHint, PresetChip, ToggleRow, WizardSkeleton } from "./components/FormBits";
import { FullScheduleEditor, OtherZoneNote } from "./components/FullScheduleFields";
import { DAY_KEYS, toFullSchedule } from "./full-schedule";
import {
  CopyModeChoice,
  CopyRetryFields,
  CopySourcesPicker,
  CopyVmPicker,
  CopyWindowEditor,
} from "./components/BackupCopyFields";
import { qk } from "@/lib/query";
import { runRefusedReason } from "@/lib/run-refused";
import {
  defaultReplicaName,
  replicaCreated,
  replicatesOn,
  sourceJobProblem,
  sourcePoints,
  jobPlatformLookup,
} from "@/lib/replication";
import { validateRestoredVmName } from "@/features/restore/vm-name";
import { PlacementError } from "@/features/restore/components/ChooseModeStep";
import { LockedSetting, NetworkMapFields, ReplicationSourcePicker, StartPointSelect } from "./components/ReplicationFields";

const RETENTION_PRESETS = [7, 14, 30, 90];
/** The appliance's ceiling on a Proxmox VE bandwidth limit, 1 TiB/s
 *  (`MAX_BANDWIDTH_LIMIT_MIB`). */
const PVE_MAX_BANDWIDTH_LIMIT_MIB = 1 << 20;
/** The appliance's ceilings on the GFS counts (`MAX_GFS_COUNTS`): ten years
 *  of weekly points, ten years of monthly ones, 99 yearly ones. */
const GFS_MAX = { weekly: 520, monthly: 120, yearly: 99 } as const;
type GfsPeriod = keyof typeof GFS_MAX;
const GFS_PERIODS: GfsPeriod[] = ["weekly", "monthly", "yearly"];
const GFS_FORM_KEY = { weekly: "gfsWeekly", monthly: "gfsMonthly", yearly: "gfsYearly" } as const;

/** A GFS count as typed, or null when the appliance would refuse it: a whole
 *  number from 0 to the period's ceiling, empty for 0. */
function gfsCount(draft: string, period: GfsPeriod): number | null {
  const value = draft.trim() === "" ? 0 : Number(draft);
  return Number.isInteger(value) && value >= 0 && value <= GFS_MAX[period] ? value : null;
}
/** One toast for the form's refusals, replaced by the next one and dismissed
 *  by the next save. */
const FORM_ERROR_TOAST = "job-form-error";
/** The "no job" choice of the run-after picker: a select item can't be "". */
const NO_JOB = "none";

// The API constrains job names (`_ensure_ascii_name` + `job_name_exists` in
// services/engine): ^[A-Za-z0-9][A-Za-z0-9 ._-]*$, max 125 chars, and unique across
// jobs case-insensitively — anything else is a 400 `invalid_job` / 409
// `job_name_exists` at create time.
//
// That pattern rejects every accented character, so this default is deliberately
// plain ASCII and is NOT run through i18n: a translated "Täglich" / "Réplique"
// would be rejected on the accent alone. Please keep it that way.
const DEFAULT_JOB_NAME = "New job";

/** The first scheduled run of a daily or weekly job: the moment, on the job's
 *  clock and, when that reads differently, on the viewer's. */
function firstRunLabel(form: FormState, job: BackupJob | undefined): string {
  switch (form.preset) {
    // Only the server projects a cron expression or an interval.
    case "stored":
      return job?.nextRunAt ? formatDateTime(job.nextRunAt, { weekday: true }) : i18n.t("jobs:create.firstRun.stored");
    case "manual":
      return i18n.t("jobs:create.firstRun.manual");
    case "hourly":
      return i18n.t("jobs:create.firstRun.hourly");
    case "every4h":
      return i18n.t("jobs:create.firstRun.every4h");
    default: {
      // No day picked is not a schedule yet, and naming a run for it is what
      // let the summary read like a finished setting while the save button
      // refused it.
      if (form.preset === "weekly" && !form.daysOfWeek.length) return i18n.t("jobs:create.firstRun.weeklyNoDay");
      const next = nextWallClockRun(
        form.atTime,
        form.timezone,
        form.preset === "weekly" ? { daysOfWeek: form.daysOfWeek } : {},
      );
      if (!next) return i18n.t("jobs:create.firstRun.weeklyNoDay");
      // On server time, like every time in the console, whatever zone the
      // schedule is read in.
      return formatDateTime(next, { weekday: true });
    }
  }
}

export default function CreateJobPage({ kind: kindProp }: { kind?: JobTypeChoice } = {}) {
  const { t } = useTranslation("jobs");
  const { jobId } = useParams<{ jobId: string }>();
  const ready = useWorldStore(hasRead("jobs", "environments", "inventory"));
  const existingJob = useWorldStore((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const permitted = useCan(jobId ? "job.edit" : "job.create");
  // Another form altogether: it has no VMs, retention or options (ABR-786).
  if (existingJob?.type === "config-backup") return <ConfigBackupJobPage />;
  // So does an inventory-backup job's (ABR-813).
  if (existingJob?.type === "inventory-backup") return <InventoryBackupJobPage />;
  if (!permitted) return <NotPermitted />;

  // Edit mode seeds the form from the job via one-shot useState initializers, so
  // the form must not mount until the job is loaded. On a cold deep-link/refresh
  // to /jobs/:id/edit the store is still hydrating (existingJob undefined) — show
  // a skeleton until it lands, then bounce to the list if it truly doesn't exist.
  // Normal in-app navigation hits the already-hydrated store and renders the
  // wizard immediately, with no skeleton flash.
  if (jobId && !existingJob) {
    return ready ? <Navigate to="/jobs" replace /> : <WizardSkeleton title={t("create.loadingJob")} />;
  }

  return <JobWizard kindProp={kindProp} jobId={jobId} existingJob={existingJob} />;
}

/** What of the form outlives the end of the session (see `useKeepInput`): all
 *  but the encryption key. */
interface KeptJobInput {
  /** The job as the form opened with it, which a save is compared with. */
  opened?: BackupJob;
  form: FormState;
  selected: string[];
  scope: string[];
  nameEdited: boolean;
  replicaNameEdited: boolean;
  bandwidth: string;
  gfs: Record<GfsPeriod, string>;
  quiesceTouched: boolean;
  onServerTime: boolean;
}

const sameItems = (now: ReadonlySet<string>, before: readonly string[]) =>
  now.size === before.length && before.every((item) => now.has(item));

function JobWizard({
  kindProp,
  jobId,
  existingJob,
}: {
  kindProp?: JobTypeChoice;
  jobId?: string;
  existingJob?: BackupJob;
}) {
  const { t } = useTranslation("jobs");
  const { t: tNav } = useTranslation("nav");
  const { t: tCommon } = useTranslation("common");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // "Protect" from Inventory/VM detail deep-links here with the target VM so
  // the wizard opens with it already selected instead of an empty/default scope.
  const preselectVmId = searchParams.get("vm");
  const preselectEnvId = searchParams.get("env");
  /* The job as the form opened with it: what a save is compared with, so that
   * it sends the user's changes and nothing else. */
  const before = useInputBeforeSignIn<KeptJobInput>();
  const [opened] = useState(before ? before.opened : existingJob);

  const vms = useWorldStore((s) => s.vms);
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const environments = useWorldStore((s) => s.environments);
  const hosts = useWorldStore((s) => s.hosts);
  // The whole list, not just the count: the derived name has to dodge names that
  // are already taken (the API rejects duplicates with 409 `job_name_exists`).
  const jobs = useWorldStore((s) => s.jobs);
  const jobCount = jobs.length;
  const sessions = useWorldStore((s) => s.sessions);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const createJob = useWorldStore((s) => s.createJob);
  const runJob = useWorldStore((s) => s.runJob);
  const updateJob = useWorldStore((s) => s.updateJob);

  const editMode = !!jobId;

  // The wizard's kind is fixed by the route (create) or the job being edited —
  // there is no in-form type toggle; Backup, Backup copy and Replication are
  // separate wizards.
  const kind: JobTypeChoice = editMode
    ? existingJob?.type === "replication" || existingJob?.type === "backup-copy"
      ? existingJob.type
      : "backup"
    : kindProp ?? "backup";
  const isReplication = kind === "replication";
  const isCopy = kind === "backup-copy";
  const storedCopy = existingJob?.copy;
  const storedRepl = existingJob?.replication;
  /* Once the replica exists its source and placement are fixed: the appliance
   * refuses any change to them, so the form shows them instead of asking. */
  const placementLocked = isReplication && replicaCreated(existingJob);

  // ----- initial state (prefill in edit mode, smart defaults for create) -----
  // A copy job's destination is picked, never assumed: it has to differ from
  // every source, and none are picked yet. A backup job starts on the default
  // repository ("Set as default" on the Repositories page).
  const defaultRepositoryId = isCopy ? undefined : repositories.find((r) => r.isDefault)?.id;
  const [form, setForm] = useState<FormState>(() => before?.form ?? formOf(opened, defaultRepositoryId));
  const ownSchedule = ownScheduleOf(opened);
  const storedZone = storedZoneOf(opened);

  /* A copy job's VMs, by ID: it picks from what its sources hold, and starts
   * with every VM. */
  const selectedBefore = isCopy ? (opened?.vmIds ?? []) : [];
  const [selected, setSelected] = useState<Set<string>>(() => new Set(before?.selected ?? selectedBefore));
  /* A backup job's VMs, each with its environment (`vmKey`): VM 100 of one
   * cluster is not VM 100 of another. */
  const scopeBefore = useMemo(
    () => (kind === "backup" && opened ? jobScope(opened, vms) : []),
    // As the form opened: the inventory can change under it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, opened],
  );
  const [scopeOpened] = useState<string[]>(() => {
    if (kind !== "backup") return [];
    if (opened) return scopeBefore.map((vm) => vmKey(vm));
    const linked = preselectVmId ? findVm(vms, preselectVmId, preselectEnvId) : undefined;
    if (linked) return [vmKey(linked)];
    // Default: pre-select the 'production' tag, in one environment.
    const tagged = vms.filter((v) => v.tags.includes("production"));
    return tagged.filter((v) => v.environmentId === tagged[0].environmentId).map(vmKey);
  });
  const [scope, setScope] = useState<Set<string>>(() => new Set(before?.scope ?? scopeOpened));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /* The appliance's refusal of the repository (`repository_without_account`,
   * ABR-706), kept for the repository it named so that picking another one
   * clears it. */
  const [repoRefusal, setRepoRefusal] = useState<{ repositoryId: string; message: string } | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  /* The key lives outside `form.options` until submit: `options` is the shape
   * that goes on the wire, and the key is only part of it when the operator
   * actually entered one. */
  const [encryptionKey, setEncryptionKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  // Distinct from `nameTouched` (a blur/submit flag that only gates the error
  // message): this tracks whether the user has actually typed a name, which is
  // what freezes the derived default. Edit mode starts frozen so a saved name is
  // never overwritten.
  const [nameEdited, setNameEdited] = useState(before?.nameEdited ?? !!opened);
  // Likewise for the replica's name, which follows the source VM until typed.
  const [replicaNameEdited, setReplicaNameEdited] = useState(before?.replicaNameEdited ?? !!opened);
  const [replicaNameTouched, setReplicaNameTouched] = useState(false);
  const getRestorePlacementOptions = useWorldStore((s) => s.getRestorePlacementOptions);

  // Opened straight from its URL, the page can be up before the repositories
  // are: take the default once it arrives, unless one was picked already.
  useEffect(() => {
    if (existingJob || !defaultRepositoryId) return;
    setForm((f) => (f.repositoryId ? f : { ...f, repositoryId: defaultRepositoryId }));
  }, [existingJob, defaultRepositoryId]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  /* Hyper-V carries a policy of its own (checkpoint consistency); it only means
   * something once a Hyper-V VM is in scope, so it only shows then. */
  const selectedVms = useMemo(() => vms.filter((v) => scope.has(vmKey(v))), [vms, scope]);
  /* The job's VMs that are no longer in the inventory. They stay in the job
   * until somebody takes them out. */
  const goneVms = useMemo(() => {
    const live = new Set(vms.map(vmKey));
    return scopeBefore.filter((vm) => !live.has(vmKey(vm)));
  }, [scopeBefore, vms]);
  // In the job's own order, so that an untouched selection is sent as it came.
  const byKey = new Map<string, ScopeVm>([...selectedVms, ...goneVms].map((vm) => [vmKey(vm), vm]));
  const scopeVms = [...scope].flatMap((key) => byKey.get(key) ?? []);
  const scopeEnvIds = [...new Set(scopeVms.map((vm) => vm.environmentId))];
  const scopeChanged = scope.size !== scopeBefore.length || scopeBefore.some((vm) => !scope.has(vmKey(vm)));
  const selectedPlatforms = new Set(scopeEnvIds.map((id) => environments.find((e) => e.id === id)?.hypervisor));
  const hypervSelected = selectedPlatforms.has("hyperv");
  /* Proxmox VE likewise has a policy of its own (unchanged stopped VMs, a
   * bandwidth limit) and a repository rule of its own. PVE freezes a running
   * guest through the QEMU guest agent by itself and goes on crash-consistent
   * when it cannot, so the quiescing fallback says nothing for its VMs. */
  const pveSelected = selectedPlatforms.has("proxmox");
  const onlyPveSelected = pveSelected && selectedPlatforms.size === 1;
  /* The bandwidth limit as typed: whole MiB/s, empty for none. The job's
   * options take it only once it is a valid number. */
  const bandwidthOpened = opened?.options.pveBandwidthLimit ? String(opened.options.pveBandwidthLimit) : "";
  const [bandwidthDraft, setBandwidthDraft] = useState(before?.bandwidth ?? bandwidthOpened);
  const bandwidthValue = bandwidthDraft.trim() === "" ? 0 : Number(bandwidthDraft);
  const bandwidthValid =
    Number.isInteger(bandwidthValue) && bandwidthValue >= 0 && bandwidthValue <= PVE_MAX_BANDWIDTH_LIMIT_MIB;

  const setOption = <K extends keyof JobOptions>(key: K, value: JobOptions[K]) =>
    setForm((f) => ({ ...f, options: { ...f.options, [key]: value } }));

  /* The GFS counts as typed. The form (and the summary that reads it) takes a
   * count only once the appliance would accept it, so "-1", "1.5" or "9999"
   * mark their field instead of reaching the summary or the request. */
  const gfsOpened: Record<GfsPeriod, string> = {
    weekly: opened?.retention.gfs?.weekly ? String(opened.retention.gfs.weekly) : "",
    monthly: opened?.retention.gfs?.monthly ? String(opened.retention.gfs.monthly) : "",
    yearly: opened?.retention.gfs?.yearly ? String(opened.retention.gfs.yearly) : "",
  };
  const [gfsDrafts, setGfsDrafts] = useState(before?.gfs ?? gfsOpened);
  const gfsInvalid = GFS_PERIODS.filter((period) => gfsCount(gfsDrafts[period], period) === null);
  const setGfsDraft = (period: GfsPeriod, draft: string) => {
    setGfsDrafts((d) => ({ ...d, [period]: draft }));
    const value = gfsCount(draft, period);
    if (value !== null) setForm((f) => ({ ...f, [GFS_FORM_KEY[period]]: value }));
  };

  /* What a backup does when the guest cannot be quiesced. The appliance's
   * default differs by platform (fail on VMware, crash-consistent on Hyper-V),
   * so a new job follows the platform of its VMs until the operator picks a
   * value; an edited job keeps the value it has. */
  const [quiesceTouched, setQuiesceTouched] = useState(before?.quiesceTouched ?? Boolean(opened));
  const quiesceFailure: QuiesceFailureAction = quiesceTouched
    ? (form.options.onQuiesceFailure ?? "fail")
    : hypervSelected
      ? "crash_consistent"
      : "fail";
  /* A new job is on server time and has no zone to choose. A job saved on
   * another zone (older, or set from the CLI) keeps it unless moved to server
   * time; its full schedules and copy window rules on that zone move with it,
   * and one set to a zone of its own keeps it. */
  const moveToServerTime = () => {
    setOnServerTime(true);
    setTimezone(displayTimeZone());
  };
  const setTimezone = (zone: string) =>
    setForm((f) => {
      if (f.timezone === zone) return f;
      const follow = <T extends { timezone?: string }>(item: T): T =>
        !item.timezone || item.timezone === f.timezone ? { ...item, timezone: zone } : item;
      return {
        ...f,
        timezone: zone,
        activeFull: follow(f.activeFull),
        syntheticFull: follow(f.syntheticFull),
        copyWindow: f.copyWindow.map(follow),
      };
    });
  /* "On server time" means the appliance's zone, whichever it turns out to be.
   * On a first visit the form opens before the appliance has named it, on the
   * browser's zone as a stand-in, and the label and summary are read again
   * only when the form next draws — typing a time used to turn the new job
   * into one on the browser's zone (ABR-575). So a job on server time moves
   * with the zone when it arrives, or when the appliance's own changes. */
  const serverZone = useServerClockStore((s) => s.zone);
  const [onServerTime, setOnServerTime] = useState(before?.onServerTime ?? !storedZone);
  useEffect(() => {
    if (onServerTime) setTimezone(displayTimeZone());
  }, [onServerTime, serverZone]);

  /* Whether the user changed anything: against the form as it would open now,
   * so that the default repository and the server's zone, which can arrive
   * after it opened, are no changes. */
  const changed =
    JSON.stringify([form, bandwidthDraft, gfsDrafts, quiesceTouched]) !==
      JSON.stringify([formOf(opened, defaultRepositoryId), bandwidthOpened, gfsOpened, Boolean(opened)]) ||
    !sameItems(scope, scopeOpened) ||
    !sameItems(selected, selectedBefore);
  const inputIsSaved = useUnsavedInput(changed || encryptionKey !== "");
  useKeepInput(changed, {
    opened,
    form,
    selected: [...selected],
    scope: [...scope],
    nameEdited,
    replicaNameEdited,
    bandwidth: bandwidthDraft,
    gfs: gfsDrafts,
    quiesceTouched,
    onServerTime,
  } satisfies KeptJobInput);

  /* The retries follow the mode's defaults until the operator sets their own,
   * so switching a new job to immediate gives it the appliance's 3 × 10 min. */
  const setCopyMode = (mode: CopyMode) =>
    setForm((f) => {
      const before = COPY_RETRY_DEFAULTS[f.copyMode];
      const defaults =
        f.retryCount === before.count && f.retryIntervalMinutes === before.intervalMinutes
          ? { retryCount: COPY_RETRY_DEFAULTS[mode].count, retryIntervalMinutes: COPY_RETRY_DEFAULTS[mode].intervalMinutes }
          : {};
      return { ...f, copyMode: mode, ...defaults };
    });
  const toggleScheduleDay = (day: number) =>
    setForm((f) => ({
      ...f,
      daysOfWeek: f.daysOfWeek.includes(day)
        ? f.daysOfWeek.filter((d) => d !== day)
        : [...f.daysOfWeek, day].sort((a, b) => a - b),
    }));

  const repository = repositories.find((r) => r.id === form.repositoryId);
  const schedule = presetToSchedule(form, opened?.schedule);

  // ----- backup copy derivation -----
  /* A copy job reads backup jobs (and other copy jobs, never itself) and
   * whole repositories, and copies the VMs they back up — every one, or the
   * ones picked from that list. */
  const sourceJobCandidates = useMemo(
    () => jobs.filter((j) => j.id !== existingJob?.id && (j.type === "backup" || j.type === "backup-copy")),
    [jobs, existingJob?.id],
  );
  const copySources = useMemo(
    () => ({ jobIds: form.sourceJobIds, repositoryIds: form.sourceRepositoryIds }),
    [form.sourceJobIds, form.sourceRepositoryIds],
  );
  const copyKnownVms = useMemo(
    () => (isCopy ? copySourceVms(copySources, { jobs, restorePoints, vms }, existingJob?.id) : []),
    [isCopy, copySources, jobs, restorePoints, vms, existingJob?.id],
  );
  const copiedVmIds = form.copyAllVms ? copyKnownVms.map((vm) => vm.id) : [...selected];
  /* Periodic copies may run without a schedule; immediate ones never have one.
   * A schedule the job already has stays: the appliance can't remove one. */
  const copyScheduleLocked = !!storedCopy?.scheduled;
  const copyScheduled = isCopy && form.copyMode === "periodic" && form.copyScheduled;
  /* A replication job, like a periodic copy, may run without a schedule; one
   * it already has stays, since the appliance can't remove a schedule. */
  const replScheduleLocked = !!storedRepl?.scheduled;
  const showSchedule = isCopy ? copyScheduled : isReplication ? form.replScheduled : true;
  const runAfterJob = isCopy && form.copyMode === "periodic" ? jobs.find((j) => j.id === form.runAfterJobId) : undefined;

  // usedGB stays 0 until a VM's first full backup lands (see api.http.ts
  // applyProtection) — exactly the common case here, since this page exists to
  // protect VMs for the first time. Fall back to provisioned capacity so the
  // estimate reflects the VM's real current size instead of reading as 0 B.
  const totalSizeGB = useMemo(() => totalVmSizeGB(selectedVms), [selectedVms]);

  // Effective throughput used to estimate the backup window. Self-calibrate from
  // measured reality instead of a hardcoded rate: a real agent-over-LAN backup
  // runs ~30-140 MB/s, not the 500 MB/s local-NVMe figure the estimate used to
  // assume (which made a 1-hour full look like ~15 min).
  //
  // Use the MOST RECENT successful FULL run that covered one of this job's VMs —
  // NOT an average. Throughput is not comparable across appliance-config changes,
  // so old runs at a different config would skew an average badly; the latest run
  // is the best predictor of the next one. Incrementals are excluded — they
  // re-PUT a synthetic full over localhost and report an inflated logical rate.
  // Fall back to the most recent full of any scope, then a realistic default
  // before any history exists.
  const effectiveMBps = useMemo(() => {
    const fulls = sessions
      .filter(
        (s) =>
          s.type === "backup" &&
          s.backupType === "full" &&
          (s.status === "success" || s.status === "warning") &&
          s.throughputMBps > 0,
      )
      .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
    const envOfJob = new Map(jobs.map((j) => [j.id, j.environmentId]));
    const inScope = fulls.find((s) =>
      s.vmResults?.some((r) => selectedVms.some((vm) => isVm(vm, r.vmId, envOfJob.get(s.jobId)))),
    );
    // 0 when no full has run: the summary assumes a rate then, and says so.
    return (inScope ?? fulls[0])?.throughputMBps ?? 0;
  }, [sessions, jobs, selectedVms]);

  // ----- replication derivation -----
  /* The source: a backup job of one VM, and its restore points of that VM. */
  const replSourceJob = isReplication ? jobs.find((j) => j.id === form.sourceJobId) : undefined;
  const replVmId = replSourceJob?.vmIds[0] ?? storedRepl?.sourceVm?.id;
  const replVm = replVmId ? findVm(vms, replVmId, replSourceJob?.environmentId) : undefined;
  const replVmName = replVm?.name ?? storedRepl?.sourceVm?.name ?? "";
  const replPoints = useMemo(
    () => (replSourceJob ? sourcePoints(replSourceJob, restorePoints) : []),
    [replSourceJob, restorePoints],
  );
  const replSourceProblem = replSourceJob
    ? sourceJobProblem(replSourceJob, restorePoints, jobPlatformLookup(vms, environments))
    : null;
  const replStartPoint = replPoints.find((p) => p.id === form.startPointId) ?? replPoints.at(-1);
  const replRepository = repositories.find((r) => r.id === replStartPoint?.repositoryId);

  /* Hosts, datastores and networks come from the restore context of the
   * point the replica starts from: the first run IS a restore of it, so these
   * are exactly the choices that restore accepts, scoped per host. */
  const placementPointId = isReplication && !placementLocked ? replStartPoint?.id : undefined;
  const placementQuery = useQuery({
    queryKey: qk.restorePlacement(placementPointId ?? ""),
    queryFn: () => getRestorePlacementOptions(placementPointId as string),
    enabled: !!placementPointId,
  });
  const { data: placement, isLoading: placementLoading } = placementQuery;
  const placementFailed = !placement && placementQuery.isError;

  /* The target is the same platform as the source: VMware to VMware,
   * Hyper-V to Hyper-V. Proxmox VE keeps no replicas. */
  const sourcePlatform = environments.find((e) => e.id === replVm?.environmentId)?.hypervisor;
  const targetEnvOptions = useMemo(
    () =>
      environments.filter(
        (e) =>
          e.id === form.targetEnvironmentId ||
          (e.connected && replicatesOn(e.hypervisor) && (!sourcePlatform || e.hypervisor === sourcePlatform)),
      ),
    [environments, sourcePlatform, form.targetEnvironmentId],
  );
  const targetEnv = environments.find((e) => e.id === form.targetEnvironmentId);
  const targetHyperV = targetEnv?.hypervisor === "hyperv";

  /** An option picked by id, or named by a job being edited. */
  const resolveOption = <T extends { id: string; name: string }>(options: T[], ref: string): T | undefined =>
    ref ? options.find((o) => o.id === ref) ?? options.find((o) => o.name.toLowerCase() === ref.toLowerCase()) : undefined;
  // The restore context lists every host, including one that runs no VM yet
  // and so is missing from the inventory tree; the tree is the fallback.
  const targetHostOptions = useMemo(() => {
    const listed = (placement?.hosts ?? []).filter((h) => h.environmentId === form.targetEnvironmentId);
    if (listed.length) return listed.map((h) => ({ id: h.id, name: h.name }));
    return hosts.filter((h) => h.environmentId === form.targetEnvironmentId).map((h) => ({ id: h.id, name: h.name }));
  }, [placement, hosts, form.targetEnvironmentId]);
  const targetHost = resolveOption(targetHostOptions, form.targetHostId);
  const targetDatastoreOptions = useMemo(
    () =>
      (placement?.datastores ?? []).filter(
        (d) => d.environmentId === form.targetEnvironmentId && (!targetHost || d.hostIds.includes(targetHost.id)),
      ),
    [placement, form.targetEnvironmentId, targetHost],
  );
  const targetDatastore = resolveOption(targetDatastoreOptions, form.targetDatastoreId);
  // A port group lives on one host's switches; one with no host scope is
  // offered everywhere rather than hidden.
  const targetNetworkNames = useMemo(
    () => [
      ...new Set(
        (placement?.networks ?? [])
          .filter(
            (n) =>
              n.environmentId === form.targetEnvironmentId &&
              (!targetHost || n.hostIds.length === 0 || n.hostIds.includes(targetHost.id)),
          )
          .map((n) => n.name),
      ),
    ],
    [placement, form.targetEnvironmentId, targetHost],
  );
  const sourceNetworks = useMemo(
    () => [...new Set((placement?.sourceNics ?? []).map((n) => n.sourceNetwork).filter((n): n is string => !!n))],
    [placement],
  );
  const existingVmNames = useMemo(
    () =>
      new Set(
        (placement?.existingVms ?? [])
          .filter((v) => v.environmentId === form.targetEnvironmentId)
          .map((v) => v.name.trim().toLowerCase()),
      ),
    [placement, form.targetEnvironmentId],
  );
  /* The replica's name: the source VM's with a suffix until one is typed. A
   * VM of that name on the target is refused — unless it is this job's own
   * replica keeping its name. */
  const replicaName = replicaNameEdited ? form.replicaName : replVmName ? defaultReplicaName(replVmName) : form.replicaName;
  const keepsReplicaName = placementLocked && replicaName === storedRepl?.replicaName;
  const replicaNameProblem = replicaName.trim()
    ? validateRestoredVmName(replicaName, keepsReplicaName ? undefined : existingVmNames)
    : "empty";
  /* What goes on the wire: an explicit target for a source network the
   * restore point carries. Before the context loads, keep what the job has. */
  const networkMapping: ReplicaNetworkMapping[] = Object.entries(form.networkMap)
    .filter(([source, target]) => target && (!placement || sourceNetworks.includes(source)))
    .map(([source, target]) => ({ source, target }));

    // ----- default job name -----
  // A plain placeholder the user is expected to replace, stepped past any name
  // already in use so the create call can't 409. Shown until they type their own
  // name, after which it never moves again.
  const autoName = useMemo(
    () =>
      uniqueJobName(
        DEFAULT_JOB_NAME,
        new Set(jobs.filter((j) => j.id !== existingJob?.id).map((j) => j.name.trim().toLowerCase())),
      ),
    [jobs, existingJob?.id],
  );
  const jobName = nameEdited ? form.name : autoName;

  // ----- validation -----
  const errors: string[] = [];
  // Against the name as typed, never a trimmed copy: the API refuses a name
  // with surrounding whitespace, so trimming it here would submit something
  // the operator never entered. See src/lib/resource-name.ts.
  const nameProblem = resourceNameProblem(jobName);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const nameErrorMessage = nameErrorKey ? tCommon(nameErrorKey) : t("create.nameHelp");
  if (nameProblem === "empty") errors.push(t("create.errors.name"));
  else if (nameProblem) errors.push(nameErrorMessage);
  // An encrypted job is always given its key here — the operator is the only
  // one who can hold a copy of it (see EncryptionKeyField). The exception is a
  // job that is already encrypted: the appliance is holding that key, so an
  // empty field means "keep it" rather than "no key".
  const hasStoredKey = Boolean(editMode && existingJob?.options.encryption);
  const keyEntered = form.options.encryption && !(hasStoredKey && encryptionKey === "");
  const keyProblem = keyEntered ? encryptionKeyProblem(encryptionKey) : null;
  if (keyProblem) errors.push(t(`create.opt.encryptionKeyError.${keyProblem}`));
  // Same rule the appliance enforces (`normalize_schedule_payload`: "Weekly
  // schedules require at least one weekday") and the same one the Full backups
  // block below already applied to its own weekly pickers.
  if (showSchedule && form.preset === "weekly" && form.daysOfWeek.length === 0)
    errors.push(t("create.errors.scheduleDays"));
  if (kind === "backup") {
    if (scope.size === 0) errors.push(t("create.vm.scopeError"));
    // The server looks up the whole list again as soon as one VM of it changes.
    else if (scopeChanged) {
      if (scopeEnvIds.length > 1)
        errors.push(
          t("create.vm.severalEnvironments", {
            environments: scopeEnvIds.map((id) => environments.find((e) => e.id === id)?.name ?? id).join(", "),
          }),
        );
      const gone = goneVms.filter((vm) => scope.has(vmKey(vm)));
      if (gone.length) errors.push(t("create.vm.goneSelected", { names: gone.map((vm) => vm.name).join(", ") }));
    }
  }
  if (!isReplication && !repository) errors.push(isCopy ? t("copy.errors.destination") : t("create.errors.repository"));
  // An S3 repository without its keys serves no job on any platform. A
  // replication reads the backups of its source job from theirs.
  const usedRepository = isReplication ? replRepository : repository;
  if (usedRepository && lacksS3Keys(usedRepository))
    errors.push(t("create.errors.s3Keys", { repository: usedRepository.name }));
  // The appliance's own checks on a replication job (validate_replication_settings
  // in replication_settings.py), made here so the form names them first. The
  // source and placement are only checked while they can still change.
  if (isReplication && !placementLocked) {
    if (!form.sourceJobId) errors.push(t("repl.errors.source"));
    else if (!replSourceJob) errors.push(t("repl.errors.sourceGone"));
    else if (replSourceProblem) errors.push(t(`repl.source.problem.${replSourceProblem}`, { count: replSourceJob.vmIds.length }));
    if (!form.targetEnvironmentId) errors.push(t("create.errors.targetEnv"));
    else if (sourcePlatform && targetEnv && targetEnv.hypervisor !== sourcePlatform)
      errors.push(t("repl.errors.platform"));
    else if (placementFailed) errors.push(t("restore:mode.placementFailed.title"));
    else if (!targetHost) errors.push(t("repl.errors.host"));
    else if (!targetDatastore)
      errors.push(
        placementLoading ? t("repl.errors.loading") : t(targetHyperV ? "repl.errors.storage" : "repl.errors.datastore"),
      );
    const unreachable = networkMapping.find((m) => placement && !targetNetworkNames.includes(m.target));
    if (unreachable) errors.push(t("repl.errors.network", { source: unreachable.source, target: unreachable.target }));
    // A Hyper-V host reads the backup itself, and it reaches S3 and SMB
    // repositories (through their share), never a local folder.
    if (targetHyperV && replRepository && !reachableFromHyperV(replRepository))
      errors.push(
        t(lacksHostsAccount(replRepository) ? "create.errors.repositoryWithoutAccount" : "repl.errors.hypervRepository", {
          repository: replRepository.name,
        }),
      );
  }
  if (isReplication && replicaNameProblem)
    errors.push(
      replicaNameProblem === "empty"
        ? t("repl.errors.replicaName")
        : t(`restore:mode.restoredVmNameError.${replicaNameProblem}`),
    );
  // The appliance's own checks on a copy job (apply_copy_settings and
  // validate_copy_job in backup_copy.py), made here so the form names them
  // before a save is refused.
  if (isCopy) {
    if (!form.sourceJobIds.length && !form.sourceRepositoryIds.length) errors.push(t("copy.errors.noSource"));
    if (!form.copyAllVms) {
      const known = new Set(copyKnownVms.map((vm) => vm.id));
      const gone = [...selected].filter((id) => !known.has(id)).length;
      if (selected.size === 0) errors.push(t("copy.errors.noVms"));
      else if (gone) errors.push(t("copy.errors.vmsNotInSources", { count: gone }));
    }
    if (repository) {
      const sourceJobInto = jobs.find((j) => form.sourceJobIds.includes(j.id) && j.repositoryId === repository.id);
      if (form.sourceRepositoryIds.includes(repository.id))
        errors.push(t("copy.errors.destinationIsSource", { repository: repository.name }));
      else if (sourceJobInto)
        errors.push(t("copy.errors.destinationOfSourceJob", { repository: repository.name, job: sourceJobInto.name }));
    }
    if (form.copyWindowOn) {
      const problems = new Set(form.copyWindow.map(copyWindowRuleProblem));
      if (!form.copyWindow.length) errors.push(t("copy.errors.windowEmpty"));
      if (problems.has("days")) errors.push(t("copy.errors.windowDays"));
      if (problems.has("sameTime")) errors.push(t("copy.errors.windowSameTime"));
    }
    if (!form.options.encryption && copySourcesEncrypted(copySources, copiedVmIds, { jobs, restorePoints, vms }, existingJob?.id))
      errors.push(t("copy.errors.encryptedSources"));
    // A Hyper-V restore reads the copy from the Hyper-V host, which reaches S3
    // and SMB repositories (through their share), never a local folder.
    if (
      repository &&
      !reachableFromHyperV(repository) &&
      copySourcesOnPlatform("hyperv", copySources, copiedVmIds, { jobs, restorePoints, vms, environments }, existingJob?.id)
    )
      errors.push(
        t(lacksHostsAccount(repository) ? "create.errors.repositoryWithoutAccount" : "copy.errors.hypervDestination", {
          repository: repository.name,
        }),
      );
    // A Proxmox VE restore reads the copy on the node, likewise.
    if (
      repository &&
      !reachableFromPve(repository) &&
      copySourcesOnPlatform("proxmox", copySources, copiedVmIds, { jobs, restorePoints, vms, environments }, existingJob?.id)
    )
      errors.push(
        t(lacksHostsAccount(repository) ? "create.errors.repositoryWithoutAccount" : "copy.errors.pveDestination", {
          repository: repository.name,
        }),
      );
  }
  // abr-vhdx-tool moves Hyper-V disks on the host itself, which reaches S3 and
  // SMB repositories (through the share they name), never a local folder.
  // An SMB repository mounted by hand without an account: the hosts are lent
  // no other, so the appliance refuses it (`repository_without_account`).
  if (hypervSelected && repository && !reachableFromHyperV(repository))
    errors.push(
      t(lacksHostsAccount(repository) ? "create.errors.repositoryWithoutAccount" : "create.errors.hypervRepository", {
        repository: repository.name,
      }),
    );
  // The PVE nodes write the backups themselves: to S3, or to SMB with an
  // account. The appliance refuses SMB without an account when the job is
  // saved; named here first.
  if (pveSelected && repository && !reachableFromPve(repository))
    errors.push(
      t(lacksHostsAccount(repository) ? "create.errors.repositoryWithoutAccount" : "create.errors.pveRepository", {
        repository: repository.name,
      }),
    );
  /* Said at the repository field too, not only in the toast: the appliance's
   * refusal of the last save, else the same rule checked here. */
  const repositoryFieldError =
    repoRefusal && repository && repoRefusal.repositoryId === repository.id
      ? repoRefusal.message
      : repository && lacksS3Keys(repository)
        ? t("create.errors.s3Keys", { repository: repository.name })
        : (hypervSelected || pveSelected) && repository && lacksHostsAccount(repository)
          ? t("create.errors.repositoryWithoutAccount", { repository: repository.name })
          : null;
  if (pveSelected && !bandwidthValid)
    errors.push(t("create.errors.pveBandwidth", { max: PVE_MAX_BANDWIDTH_LIMIT_MIB }));
  if (!isReplication)
    for (const period of gfsInvalid)
      errors.push(t("create.errors.gfsCount", { period: t(`create.gfsPeriod.${period}`), max: GFS_MAX[period] }));

  // Full backup schedules belong to backup and backup copy jobs: a copy job's
  // active full copies the newest state from the source again, its synthetic
  // full merges the copied chain in the destination.
  const hasFullSchedules = !isReplication;
  // Retention can only delete a chain once a newer full has started the next
  // one. With retention set, a job that only takes incrementals would keep a
  // chain that is never deleted, so the appliance refuses it
  // (`_ensure_full_backup_schedule`).
  const retentionSet = form.keepDays > 0;
  const fullScheduleMissing =
    hasFullSchedules && retentionSet && !form.activeFull.on && !form.syntheticFull.on;
  if (hasFullSchedules) {
    if (form.activeFull.on && form.activeFull.frequency === "weekly" && !form.activeFull.daysOfWeek.length)
      errors.push(t("create.full.errors.activeDays"));
    if (form.syntheticFull.on && form.syntheticFull.frequency === "weekly" && !form.syntheticFull.daysOfWeek.length)
      errors.push(t("create.full.errors.syntheticDays"));
    if (fullScheduleMissing) errors.push(t("create.full.errors.required"));
  }
  /* Not an error — the appliance accepts it and runs an active full instead —
   * so it is a note under the synthetic editor rather than a blocked submit.
   * "partial" carries the days the two schedules actually meet on, which is the
   * case a same-day-and-time-only check used to miss entirely (a daily merge
   * against a weekly active full). */
  const syntheticOverride = hasFullSchedules
    ? syntheticFullOverride(
        form.activeFull.on ? toFullSchedule(form.activeFull, true) : null,
        form.syntheticFull.on ? toFullSchedule(form.syntheticFull, true) : null,
      )
    : null;
  const syntheticOverrideNote = (() => {
    if (!syntheticOverride) return undefined;
    const { kind, days, dayOfMonth, monthsWithoutDay } = syntheticOverride;
    const dayList = () => (days ?? []).map((d) => t(`days.long.${DAY_KEYS[d]}`)).join(", ");
    // Only some months: the ones without a day, or the ones a day of the month
    // falls on one of the weekdays ("Monday or Wednesday").
    if (monthsWithoutDay !== undefined) {
      return t(kind === "sameDay" ? "create.full.syntheticSameMonthEnd" : "create.full.syntheticOverriddenMonthEnd", {
        day: monthsWithoutDay,
      });
    }
    if (dayOfMonth !== undefined && days?.length) {
      const anyOfDays = new Intl.ListFormat(i18n.language, { type: "disjunction" }).format(
        days.map((d) => t(`days.long.${DAY_KEYS[d]}`)),
      );
      return t(
        kind === "sameDay" ? "create.full.syntheticSameDayOfMonthOnDays" : "create.full.syntheticOverriddenDayOfMonthOnDays",
        { day: dayOfMonth, days: anyOfDays },
      );
    }
    if (kind === "sameDay") {
      // Different times, so neither overrides the other — they just both happen
      // that day, and the merge is the one that ends up with nothing to do.
      if (dayOfMonth !== undefined) return t("create.full.syntheticSameDayOfMonth", { day: dayOfMonth });
      return days?.length
        ? t("create.full.syntheticSameDays", { days: dayList() })
        : t("create.full.syntheticSameDayEvery");
    }
    if (kind === "always") return t("create.full.syntheticOverridden");
    if (dayOfMonth !== undefined) {
      return t("create.full.syntheticOverriddenDayOfMonth", { day: dayOfMonth });
    }
    return t("create.full.syntheticOverriddenDays", { days: dayList() });
  })();

  /** Whether any GFS count is set at all — an "active" policy with every count
   *  at zero archives nothing, and the switch's hint says so rather than
   *  implying long-term copies are being kept. */
  const gfsConfigured = Boolean(form.gfsWeekly || form.gfsMonthly || form.gfsYearly);

  /** A backup job with no regular schedule. */
  const manual = kind === "backup" && form.preset === "manual";
  const copySettings = isCopy ? copySettingsOf(form, jobs, repositories) : undefined;
  /** When the job runs, in the words the jobs list will use for it. */
  const whenLabel = isCopy
    ? jobScheduleLabel({ schedule, state: "idle", copy: copySettings })
    : isReplication
      ? jobScheduleLabel({
          schedule,
          state: "idle",
          replication: {
            scheduled: form.replScheduled,
            runAfterSource: form.runAfterSource,
            sourceJob: replSourceJob ? { id: replSourceJob.id, name: replSourceJob.name } : storedRepl?.sourceJob ?? null,
          },
        })
      : form.preset === "manual"
        ? t(form.activeFull.on || form.syntheticFull.on ? "schedule.manualWithFulls" : "schedule.manual")
        : scheduleLabel(schedule);
  /* A replication job's settings as the form sends them. Host and datastore
   * go by id; the appliance resolves them and reports names back. */
  const replicationInput: ReplicationInput | undefined = isReplication
    ? {
        sourceJobId: form.sourceJobId,
        sourceVmId: replVmId,
        targetEnvironmentId: form.targetEnvironmentId,
        targetHost: targetHost?.id ?? form.targetHostId,
        targetDatastore: targetDatastore?.id ?? form.targetDatastoreId,
        networkMap: networkMapping,
        replicaName: replicaName.trim(),
        runAfterSource: form.runAfterSource,
        startPointId: form.startPointId || null,
        scheduled: form.replScheduled,
        placementLocked,
      }
    : undefined;
  /** The VMs the job covers, as a count or "every VM of the sources". */
  const objectsLabel = (count: number) =>
    isCopy && form.copyAllVms ? t("domain:copyScope.allVms") : t("create.scope.vmSummary", { count });

  const extras: FormExtras = {
    kind,
    job: opened,
    name: jobName,
    scope: scopeVms,
    copiedVmIds: [...selected],
    quiesceFailure: quiesceTouched ? quiesceFailure : undefined,
    encryptionKey: keyEntered ? encryptionKey : undefined,
    proxmox: pveSelected,
    copy: copySettings,
    replication: replicationInput,
    replicationRepositoryId: replRepository?.id ?? opened?.repositoryId,
  };
  const scopeSummaryOf = (vmCount: number) =>
    isReplication
      ? t("domain:replication.scope", { vm: replVmName || t("common:generic.na"), target: targetEnv?.name ?? t("common:generic.na") })
      : t("create.scope.vmSummary", { count: vmCount });

  const handleSubmit = async (runNow: boolean) => {
    setNameTouched(true);
    setKeyTouched(true);
    if (errors.length) {
      toast.error(t("create.toast.almostThere"), { id: FORM_ERROR_TOAST, description: errors[0] });
      return;
    }
    setSubmitting(true);
    const settings = jobSettings(form, extras);
    // A refusal from an earlier press is answered by this one: it must not
    // stay on screen next to "Created", as if the save had failed.
    toast.dismiss(FORM_ERROR_TOAST);

    try {
      if (opened) {
        await updateJob(
          opened.id,
          { ...jobPatch(form, { ...extras, job: opened }), scopeSummary: scopeSummaryOf(settings.vmIds.length) },
          opened,
        );
        toast.success(t("create.toast.updated"), {
          description: t("create.toast.updatedDesc", { name: settings.name, objects: objectsLabel(settings.vmIds.length) }),
        });
        inputIsSaved();
        navigate(`/jobs/${opened.id}`);
        return;
      }

      const job = await createJob({
        ...settings,
        type: kind,
        scopeSummary: scopeSummaryOf(settings.vmIds.length),
        schedule,
        ...(manual ? { manual: true } : {}),
        accent: pickAccent(jobCount),
      });
      const run = runNow ? await runJob(job.id) : null;
      toast.success(t(run?.sessionId ? "create.toast.createdRun" : "create.toast.created", { name: job.name }), {
        description: isReplication
          ? t("repl.toast.createdDesc", { replica: replicaName.trim(), target: targetEnv?.name ?? "", schedule: whenLabel })
          : t("create.toast.createdDesc", {
              objects: objectsLabel(settings.vmIds.length),
              schedule: whenLabel,
              retention: retentionLabel(settings.retention),
            }),
      });
      if (run && !run.sessionId)
        toast.error(t("domain:runRefused.title", { name: job.name }), { description: runRefusedReason(job, run) });
      inputIsSaved();
      navigate(`/jobs/${job.id}`);
    } catch (err) {
      if (apiErrorCode(err) === "repository_without_account")
        setRepoRefusal({
          repositoryId: settings.repositoryId,
          message: apiErrorMessage(err) ?? t("create.errors.repositoryWithoutAccount", { repository: repository?.name ?? "" }),
        });
      toast.error(t("create.toast.rejected"), {
        id: FORM_ERROR_TOAST,
        description: apiErrorMessage(err) ?? t("create.toast.rejectedDesc"),
      });
      setSubmitting(false);
    }
  };


  /** When the first run happens. A copy job without a schedule waits for a
   *  person, for the job it follows, or for a source backup. */
  const copyFirstRunLabel =
    form.copyMode === "immediate"
      ? t("copy.firstRun.immediate")
      : copyScheduled
        ? firstRunLabel(form, opened)
        : runAfterJob
          ? t("copy.firstRun.afterJob", { job: runAfterJob.name })
          : t("copy.firstRun.manual");
  /** A replication job's first run creates the replica: on the schedule,
   *  after the next source backup, or when someone starts it. */
  const replFirstRunLabel = form.replScheduled
    ? firstRunLabel(form, opened)
    : form.runAfterSource
      ? t("repl.firstRun.afterSource", { job: replSourceJob?.name ?? t("repl.when.sourceJob") })
      : t("repl.firstRun.manual");

  const summary: SummaryData = {
    name: jobName,
    vmCount: isCopy ? copiedVmIds.length : scope.size,
    totalSizeGB,
    effectiveMBps,
    compressionLevel: form.options.compression,
    repository,
    scheduleLabel: whenLabel,
    retentionLabel: isReplication
      ? ""
      : retentionLabel({
          keepDays: form.keepDays,
          minFulls: form.minFulls,
          gfs: gfsOf(form),
        }),
    firstRunLabel: isCopy ? copyFirstRunLabel : isReplication ? replFirstRunLabel : firstRunLabel(form, opened),
    fullBackups: hasFullSchedules
      ? {
          active: fullScheduleLabel(form.activeFull.on ? toFullSchedule(form.activeFull, true) : null),
          synthetic: fullScheduleLabel(form.syntheticFull.on ? toFullSchedule(form.syntheticFull, true) : null),
        }
      : undefined,
    errors,
    replication: isReplication
      ? {
          source: replSourceJob
            ? `${replSourceJob.name} · ${replVmName || t("common:generic.na")}`
            : storedRepl?.sourceJob?.name ?? "",
          startPoint: placementLocked
            ? t("repl.summary.replicaExists")
            : replStartPoint && form.startPointId
              ? formatDateTime(replStartPoint.createdAt)
              : t("repl.summary.newestPoint"),
          targetEnvName: targetEnv?.name ?? storedRepl?.targetEnvironment?.name ?? "",
          targetPlatform: targetEnv ? PLATFORM_META[targetEnv.hypervisor].short : "",
          targetHostName: placementLocked ? (storedRepl?.targetHost ?? "") : (targetHost?.name ?? ""),
          datastoreName: placementLocked ? (storedRepl?.targetDatastore ?? "") : (targetDatastore?.name ?? ""),
          replicaName: replicaName.trim(),
        }
      : undefined,
    copy: copySettings
      ? {
          allVms: form.copyAllVms,
          mode: copyModeLabel(copySettings.mode),
          sources:
            [...copySettings.sourceJobs, ...copySettings.sourceRepositories].map((s) => s.name).join(", ") ||
            t("common:generic.na"),
          window: copyWindowLabel(copySettings.window),
        }
      : undefined,
  };

  const showNameError = nameTouched && nameProblem !== null;
  const needsTime = form.preset === "daily" || form.preset === "weekly";
  // Only a backup job is offered no regular schedule here: a copy or a
  // replication job has its own switch for it.
  const offersManual = !isCopy && !isReplication;
  /* The job's own schedule, when no other choice says it: every 15 minutes,
   * monthly, a cron expression. */
  const storedSchedule = ownSchedule && !opened?.manual && scheduleToPreset(ownSchedule) === "stored" ? ownSchedule : undefined;

  return (
    <div className="space-y-4">
      <PageHeader
        backTo={
          editMode
            // Name the destination, and name it through i18n: these were
            // hardcoded English, so every non-EN locale read "Backup" under a
            // sidebar saying "Sauvegarde". The edit crumb points at a page
            // titled with the job's own name, so it carries that name.
            ? { href: `/jobs/${jobId}`, label: existingJob?.name ?? tNav("backups") }
            : { href: "/jobs", label: tNav("backups") }
        }
        title={
          isReplication
            ? editMode
              ? t("repl.form.editTitle")
              : t("repl.form.title")
            : isCopy
              ? editMode
                ? t("copy.form.editTitle")
                : t("copy.form.title")
              : editMode
                ? t("create.vm.editTitle")
                : t("create.vm.title")
        }
        description={
          isReplication
            ? editMode
              ? placementLocked
                ? t("repl.form.editDescriptionLocked")
                : t("repl.form.editDescription")
              : t("repl.form.description")
            : isCopy
              ? editMode
                ? t("copy.form.editDescription")
                : t("copy.form.description")
              : editMode
                ? t("create.editDescription")
                : t("create.vm.description")
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* ------------------------------- FORM ------------------------------- */}
        <div className="space-y-4 lg:col-span-8">
          {/* Name */}
          <Card>
            <CardContent className="space-y-2 p-5">
              <Label htmlFor="job-name">{t("create.jobName")}</Label>
              <Input
                id="job-name"
                value={jobName}
                onChange={(e) => {
                  setNameEdited(true);
                  set("name", e.target.value);
                }}
                onBlur={() => setNameTouched(true)}
                // Plain ASCII, no em-dash: this is an example of a name the API
                // will actually accept (see DEFAULT_JOB_NAME above).
                placeholder={t("create.jobNamePlaceholder")}
                className={cn(showNameError && "border-danger")}
                aria-invalid={showNameError}
              />
              {showNameError && <p className="text-xs text-danger">{nameErrorMessage}</p>}
            </CardContent>
          </Card>

          {/* What to back up / replicate / copy */}
          {isReplication ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Database className="h-4 w-4 text-muted-foreground" />
                  {t("repl.form.source")}
                </CardTitle>
                <CardDescription className="text-xs">{t("repl.form.sourceHint")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-0">
                {placementLocked ? (
                  <div className="space-y-2">
                    <LockedSetting label={t("repl.about.sourceJob")} value={storedRepl?.sourceJob?.name ?? t("common:generic.na")} />
                    <LockedSetting label={t("repl.about.sourceVm")} value={storedRepl?.sourceVm?.name ?? t("common:generic.na")} />
                  </div>
                ) : (
                  <>
                    <ReplicationSourcePicker
                      jobs={jobs.filter((j) => j.id !== existingJob?.id)}
                      restorePoints={restorePoints}
                      vms={vms}
                      environments={environments}
                      value={form.sourceJobId}
                      onChange={(id) =>
                        // A start point belongs to the job it was picked from.
                        setForm((f) => ({ ...f, sourceJobId: id, startPointId: id === f.sourceJobId ? f.startPointId : "" }))
                      }
                    />
                    {replSourceJob && !replSourceProblem && (
                      <StartPointSelect
                        job={replSourceJob}
                        restorePoints={restorePoints}
                        value={form.startPointId}
                        onChange={(id) => set("startPointId", id)}
                      />
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          ) : isCopy ? (
            <>
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <HardDriveDownload className="h-4 w-4 text-muted-foreground" />
                    {t("copy.form.copyFrom")}
                  </CardTitle>
                  <CardDescription className="text-xs">{t("copy.form.copyFromHint")}</CardDescription>
                </CardHeader>
                <CardContent className="pt-0">
                  <CopySourcesPicker
                    jobs={sourceJobCandidates}
                    repositories={repositories}
                    restorePoints={restorePoints}
                    sourceJobIds={form.sourceJobIds}
                    sourceRepositoryIds={form.sourceRepositoryIds}
                    destinationId={form.repositoryId}
                    onChange={({ jobIds, repositoryIds }) =>
                      setForm((f) => ({ ...f, sourceJobIds: jobIds, sourceRepositoryIds: repositoryIds }))
                    }
                  />
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Database className="h-4 w-4 text-muted-foreground" />
                    {t("copy.form.whichVms")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  <CopyVmPicker
                    allVms={form.copyAllVms}
                    onAllVms={(all) => set("copyAllVms", all)}
                    known={copyKnownVms}
                    selected={selected}
                    onToggle={(vmId) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(vmId)) next.delete(vmId);
                        else next.add(vmId);
                        return next;
                      })
                    }
                  />
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Database className="h-4 w-4 text-muted-foreground" />
                  {t("create.whatToBackUp")}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <ScopePicker selected={scope} gone={goneVms} onChange={setScope} />
                <ProxmoxScopeNote vms={selectedVms} />
              </CardContent>
            </Card>
          )}

          {/* Where — repository (backup) OR replica target (replication) */}
          {isReplication ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Globe className="h-4 w-4 text-muted-foreground" />
                  {t("create.replicateTo")}
                </CardTitle>
                <CardDescription className="text-xs">{t("repl.form.targetHint")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-0">
                {placementLocked ? (
                  <div className="space-y-2">
                    <LockedSetting label={t("create.targetEnvironment")} value={storedRepl?.targetEnvironment?.name ?? t("common:generic.na")} />
                    <LockedSetting label={t("create.targetHost")} value={storedRepl?.targetHost ?? t("common:generic.na")} />
                    <LockedSetting
                      label={targetHyperV ? t("repl.form.storage") : t("repl.form.datastore")}
                      value={storedRepl?.targetDatastore ?? t("common:generic.na")}
                    />
                    <LockedSetting
                      label={t("repl.form.networks")}
                      value={
                        storedRepl?.networkMap.length
                          ? storedRepl.networkMap.map((m) => `${m.source} → ${m.target}`).join(", ")
                          : t("repl.network.sameNames")
                      }
                    />
                    <p className="pt-1 text-[11px] text-muted-foreground">{t("repl.form.lockedNote")}</p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="target-env">{t("create.targetEnvironment")}</Label>
                        <Select
                          value={form.targetEnvironmentId}
                          // Hosts and datastores belong to the environment.
                          onValueChange={(v) =>
                            setForm((f) => ({ ...f, targetEnvironmentId: v, targetHostId: "", targetDatastoreId: "" }))
                          }
                        >
                          <SelectTrigger id="target-env" aria-label={t("create.targetEnvironment")}>
                            <SelectValue placeholder={t("create.chooseTargetEnv")} />
                          </SelectTrigger>
                          <SelectContent>
                            {targetEnvOptions.map((e) => (
                              <SelectItem key={e.id} value={e.id}>
                                <span className="flex items-center gap-2">
                                  {e.name}
                                  <span className="text-[11px] text-muted-foreground">· {PLATFORM_META[e.hypervisor].short}</span>
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[11px] text-muted-foreground">
                          {sourcePlatform
                            ? t("repl.form.samePlatform", { platform: PLATFORM_META[sourcePlatform].short })
                            : t("repl.form.pickSourceFirst")}
                        </p>
                      </div>
                      {placementFailed && (
                        <div className="sm:col-span-2">
                          <PlacementError
                            error={placementQuery.error}
                            retrying={placementQuery.isFetching}
                            onRetry={() => void placementQuery.refetch()}
                          />
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <Label htmlFor="target-host">{t("create.targetHost")}</Label>
                        <Select
                          value={targetHost?.id ?? ""}
                          // A datastore is offered per host.
                          onValueChange={(v) => setForm((f) => ({ ...f, targetHostId: v, targetDatastoreId: "" }))}
                          disabled={!form.targetEnvironmentId}
                        >
                          <SelectTrigger id="target-host" aria-label={t("create.targetHost")}>
                            <SelectValue placeholder={t("repl.form.pickHost")} />
                          </SelectTrigger>
                          <SelectContent>
                            {targetHostOptions.map((h) => (
                              <SelectItem key={h.id} value={h.id}>
                                {h.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="target-datastore">
                          {targetHyperV ? t("repl.form.storage") : t("repl.form.datastore")}
                        </Label>
                        <Select
                          value={targetDatastore?.id ?? ""}
                          onValueChange={(v) => set("targetDatastoreId", v)}
                          disabled={!targetHost || placementLoading}
                        >
                          <SelectTrigger id="target-datastore">
                            <SelectValue
                              placeholder={placementLoading ? t("repl.network.loading") : t("repl.form.pickDatastore")}
                            />
                          </SelectTrigger>
                          <SelectContent>
                            {targetDatastoreOptions.map((d) => (
                              <SelectItem key={d.id} value={d.id}>
                                <span className="flex items-center gap-2">
                                  {d.name}
                                  {d.freeBytes != null && (
                                    <span className="text-[11px] text-muted-foreground">
                                      · {t("create.freeSuffix", { free: formatStorage(d.freeBytes / BYTES_PER_GB, 0) })}
                                    </span>
                                  )}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {targetHost && placement && targetDatastoreOptions.length === 0 && (
                          <p className="text-[11px] text-warning-text">{t("repl.form.noDatastores", { host: targetHost.name })}</p>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="replica-name">{t("summary.replicaName")}</Label>
                        <Input
                          id="replica-name"
                          value={replicaName}
                          onChange={(e) => {
                            setReplicaNameEdited(true);
                            set("replicaName", e.target.value);
                          }}
                          onBlur={() => setReplicaNameTouched(true)}
                          aria-invalid={replicaNameTouched && !!replicaNameProblem}
                          className={cn(replicaNameTouched && replicaNameProblem && "border-danger")}
                        />
                        {replicaNameTouched && replicaNameProblem && replicaNameProblem !== "empty" ? (
                          <p className="text-[11px] text-danger">{t(`restore:mode.restoredVmNameError.${replicaNameProblem}`)}</p>
                        ) : (
                          <p className="text-[11px] text-muted-foreground">{t("repl.form.replicaNameHint")}</p>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2 border-t border-border pt-4">
                      <p className="flex items-center gap-1.5 text-sm font-medium">
                        <Network className="h-3.5 w-3.5 text-muted-foreground" />
                        {t("repl.form.networks")}
                      </p>
                      {form.targetEnvironmentId && targetHost ? (
                        <NetworkMapFields
                          sourceNetworks={sourceNetworks}
                          targetNetworks={targetNetworkNames}
                          value={form.networkMap}
                          onChange={(next) => set("networkMap", next)}
                          loading={placementLoading}
                          hyperv={targetHyperV}
                        />
                      ) : (
                        <p className="text-xs text-muted-foreground">{t("repl.network.pickHostFirst")}</p>
                      )}
                    </div>
                  </>
                )}
                {placementLocked && (
                  <div className="space-y-1.5 border-t border-border pt-4">
                    <Label htmlFor="replica-name">{t("summary.replicaName")}</Label>
                    <Input
                      id="replica-name"
                      value={replicaName}
                      onChange={(e) => {
                        setReplicaNameEdited(true);
                        set("replicaName", e.target.value);
                      }}
                      onBlur={() => setReplicaNameTouched(true)}
                      aria-invalid={replicaNameTouched && !!replicaNameProblem}
                      className={cn("sm:w-80", replicaNameTouched && replicaNameProblem && "border-danger")}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      {replicaName.trim() !== storedRepl?.replicaName
                        ? t("repl.form.renameNote", { name: storedRepl?.replicaName ?? "" })
                        : t("repl.form.renameHint")}
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Database className="h-4 w-4 text-muted-foreground" />
                  {isCopy ? t("copy.form.copyTo") : t("create.whereToStore")}
                </CardTitle>
                {isCopy && <CardDescription className="text-xs">{t("copy.form.copyToHint")}</CardDescription>}
              </CardHeader>
              <CardContent className="space-y-3 pt-0">
                {!repositoriesReady ? (
                <Skeleton className="h-9 w-full" />
                ) : (
                <Select value={form.repositoryId} onValueChange={(v) => set("repositoryId", v)}>
                  <SelectTrigger
                    aria-label={isCopy ? t("copy.form.copyTo") : t("create.whereToStore")}
                    aria-invalid={repositoryFieldError !== null}
                    className={cn(repositoryFieldError && "border-danger")}
                  >
                    <SelectValue placeholder={t("copy.form.pickDestination")} />
                  </SelectTrigger>
                  <SelectContent>
                    {repositories.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        <span className="flex items-center gap-2">
                          {r.name}
                          <span className="text-[11px] text-muted-foreground">· {REPO_TYPE_META[r.type].short}</span>
                          {/* A source can't take the copies; say so in the list
                              rather than only once it is picked. */}
                          {isCopy &&
                            (form.sourceRepositoryIds.includes(r.id) ||
                              jobs.some((j) => form.sourceJobIds.includes(j.id) && j.repositoryId === r.id)) && (
                              <span className="text-[11px] text-warning-text">· {t("copy.form.isSource")}</span>
                            )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                )}
                {repositoryFieldError && (
                  <p className="text-xs text-danger" data-testid="repository-field-error">
                    {repositoryFieldError}
                  </p>
                )}
                {repository && (
                  <div className="flex items-center justify-between gap-3 bg-muted/30 px-3 py-2 text-xs">
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">{repository.path}</span>
                    </span>
                    <span className="nums shrink-0 font-medium">
                      {/* S3 reports no capacity, so "capacity - used" was a flat
                          "0 MB free" on every object-storage repository. There is
                          no ceiling to report, so say that instead of inventing one. */}
                      {repository.capacityGB > 0
                        ? t("create.freeSuffix", {
                            free: formatStorage(repository.capacityGB - repository.usedGB, 0),
                          })
                        : t("create.elasticCapacity")}
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Schedule — for a copy job, also how it copies and what it follows */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Repeat className="h-4 w-4 text-muted-foreground" />
                {isCopy ? t("copy.form.when") : isReplication ? t("repl.form.when") : t("create.howOften")}
              </CardTitle>
              {/* A backup job only: when it runs in full, and that retention
                  goes with its runs, not on its own as in some other products */}
              {!isCopy && !isReplication && (
                <CardDescription className="space-y-1 text-xs">
                  <span className="block">{t("create.scheduleDescription")}</span>
                  <span className="block">{t("create.scheduleRetentionNote")}</span>
                </CardDescription>
              )}
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              {isReplication && (
                <>
                  <ToggleRow
                    label={t("repl.when.afterSourceToggle")}
                    hint={t("repl.when.afterSourceHint", {
                      job: replSourceJob?.name ?? storedRepl?.sourceJob?.name ?? t("repl.when.sourceJob"),
                    })}
                    checked={form.runAfterSource}
                    onChange={(v) => set("runAfterSource", v)}
                  />
                  <ToggleRow
                    label={t("copy.form.onSchedule")}
                    hint={
                      replScheduleLocked
                        ? t("repl.when.scheduleLocked")
                        : form.replScheduled
                          ? t("repl.when.onScheduleOn")
                          : t("repl.when.onScheduleOff")
                    }
                    checked={form.replScheduled}
                    onChange={(v) => set("replScheduled", v)}
                    disabled={replScheduleLocked}
                  />
                  {!form.replScheduled && !form.runAfterSource && (
                    <p className="text-xs text-muted-foreground">{t("repl.when.manualOnly")}</p>
                  )}
                </>
              )}
              {isCopy && (
                <CopyModeChoice
                  mode={form.copyMode}
                  onChange={setCopyMode}
                  immediateLockedReason={copyScheduleLocked ? t("copy.mode.immediateLocked") : undefined}
                />
              )}
              {isCopy && form.copyMode === "immediate" && (
                <p className="text-xs text-muted-foreground">{t("copy.form.immediateNote")}</p>
              )}
              {isCopy && form.copyMode === "periodic" && (
                <ToggleRow
                  label={t("copy.form.onSchedule")}
                  hint={
                    copyScheduleLocked
                      ? t("copy.form.scheduleLocked")
                      : form.copyScheduled
                        ? t("copy.form.onScheduleOn")
                        : t("copy.form.onScheduleOff")
                  }
                  checked={form.copyScheduled}
                  onChange={(v) => set("copyScheduled", v)}
                  disabled={copyScheduleLocked}
                />
              )}
              {showSchedule && (
              <>
              <div
                className={cn(
                  "grid grid-cols-2 gap-2",
                  offersManual && storedSchedule
                    ? "sm:grid-cols-3"
                    : offersManual || storedSchedule
                      ? "sm:grid-cols-5"
                      : "sm:grid-cols-4",
                )}
              >
                {storedSchedule && (
                  <PresetChip icon={CalendarDays} label={t("create.preset.stored")} sub={scheduleLabel(storedSchedule)} active={form.preset === "stored"} onClick={() => set("preset", "stored")} />
                )}
                <PresetChip icon={Clock} label={t("create.preset.hourly")} sub={t("create.preset.hourlySub")} active={form.preset === "hourly"} onClick={() => set("preset", "hourly")} />
                <PresetChip icon={Clock} label={t("create.preset.every4h")} sub={t("create.preset.every4hSub")} active={form.preset === "every4h"} onClick={() => set("preset", "every4h")} />
                <PresetChip icon={CalendarDays} label={t("create.preset.daily")} sub={t("create.preset.dailySub")} active={form.preset === "daily"} onClick={() => set("preset", "daily")} />
                <PresetChip icon={CalendarDays} label={t("create.preset.weekly")} sub={t("create.preset.weeklySub", { count: form.preset === "weekly" ? Math.max(form.daysOfWeek.length, 1) : 1 })} active={form.preset === "weekly"} onClick={() => set("preset", "weekly")} />
                {offersManual && (
                  <PresetChip icon={Hand} label={t("create.preset.manual")} sub={t("create.preset.manualSub")} active={form.preset === "manual"} onClick={() => set("preset", "manual")} />
                )}
              </div>
              {form.preset === "manual" && offersManual && (
                <p className="text-xs text-muted-foreground">{t("create.manualNote")}</p>
              )}
              {needsTime && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="run-time">
                      {t("create.atTime")}{" "}
                      {/* The clock the time is read on: server time, or the job's
                          own zone when it was saved on another. */}
                      <span className="font-normal text-muted-foreground">
                        {isDisplayZone(form.timezone)
                          ? t("create.zone.serverTime")
                          : t("create.zone.inZone", { zone: scheduleZoneName(form.timezone) })}
                      </span>
                    </Label>
                    <TimeField
                      id="run-time"
                      value={form.atTime}
                      onChange={(v) => set("atTime", v)}
                      className="w-36"
                    />
                  </div>
                  {form.preset === "weekly" && (
                    <div className="space-y-1.5">
                      <Label>{t("create.onDays")}</Label>
                      <div className="flex flex-wrap gap-1">
                        {DAY_KEYS.map((d, i) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => toggleScheduleDay(i)}
                            className={cn(
                              "h-9 w-10 border font-display text-xs font-medium transition-colors",
                              form.daysOfWeek.includes(i)
                                ? "border-primary/40 bg-primary/15 text-primary"
                                : "border-border text-muted-foreground hover:text-foreground",
                            )}
                            aria-pressed={form.daysOfWeek.includes(i)}
                          >
                            {t(`days.short.${d}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {(needsTime || form.preset === "stored") && <OtherZoneNote zone={form.timezone} onMove={moveToServerTime} />}
              </>
              )}
              {/* Without a schedule the zone still decides when the copy
                  window and the full backups below fall. */}
              {isCopy && !showSchedule && <OtherZoneNote zone={form.timezone} onMove={moveToServerTime} />}
              {isCopy && form.copyMode === "periodic" && (
                <div className="space-y-1.5">
                  <Label htmlFor="copy-run-after">{t("copy.form.runAfter")}</Label>
                  <Select
                    value={form.runAfterJobId || NO_JOB}
                    onValueChange={(v) => set("runAfterJobId", v === NO_JOB ? "" : v)}
                  >
                    <SelectTrigger id="copy-run-after" className="sm:w-80">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_JOB}>{t("copy.form.runAfterNone")}</SelectItem>
                      {jobs
                        .filter((j) => j.id !== existingJob?.id && j.type !== "replication")
                        .map((j) => (
                          <SelectItem key={j.id} value={j.id}>
                            {j.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    {runAfterJob ? t("copy.form.runAfterHint", { job: runAfterJob.name }) : t("copy.form.manualHint")}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {isCopy && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  {t("copy.form.windowTitle")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 pt-0">
                <CopyWindowEditor
                  on={form.copyWindowOn}
                  onToggle={(on) => set("copyWindowOn", on)}
                  rules={form.copyWindow}
                  onChange={(rules) => set("copyWindow", rules)}
                  timezone={form.timezone}
                />
                <div className="space-y-2 border-t border-border pt-4">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <RotateCw className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("copy.retry.title")}
                  </p>
                  <CopyRetryFields
                    count={form.retryCount}
                    intervalMinutes={form.retryIntervalMinutes}
                    mode={form.copyMode}
                    onChange={({ count, intervalMinutes }) =>
                      setForm((f) => ({ ...f, retryCount: count, retryIntervalMinutes: intervalMinutes }))
                    }
                  />
                </div>
              </CardContent>
            </Card>
          )}

          {/* Full backups — optional schedules of their own, next to the one above */}
          {hasFullSchedules && (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <DatabaseBackup className="h-4 w-4 text-muted-foreground" />
                    {t("create.full.title")}
                  </CardTitle>
                  <HelpHint term={t("create.full.term")} label={t("create.full.help")} />
                </div>
                <CardDescription className="text-xs">
                  {isCopy ? t("copy.full.description") : t("create.full.description")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 pt-0">
                <FullScheduleEditor
                  id="active-full"
                  title={t("create.full.active")}
                  hint={isCopy ? t("copy.full.activeHint") : t("create.full.activeHint")}
                  value={form.activeFull}
                  stored={existingJob?.activeFullSchedule}
                  onChange={(v) => set("activeFull", v)}
                />
                <FullScheduleEditor
                  id="synthetic-full"
                  title={t("create.full.synthetic")}
                  hint={isCopy ? t("copy.full.syntheticHint") : t("create.full.syntheticHint")}
                  value={form.syntheticFull}
                  stored={existingJob?.syntheticFullSchedule}
                  onChange={(v) => set("syntheticFull", v)}
                  // The appliance runs an active full instead when the
                  // repository can't merge a chain. Say so here, before the
                  // operator counts on the cheaper kind.
                  note={
                    repository && !repositorySupportsSyntheticFull(repository)
                      ? t("create.full.syntheticUnsupported", { repository: repository.name })
                      // Legal, but the active full wins wherever the two fall
                      // due together — always, or on the days named. Say so
                      // rather than let the job quietly do the expensive thing.
                      : syntheticOverrideNote
                  }
                />
                {fullScheduleMissing && (
                  <p className="flex items-center gap-1.5 text-xs text-danger" role="alert">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {t("create.full.errors.required")}
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {/* Retention — days of backups to keep. A replication job keeps none:
              the replica is one VM, always at the newest restore point. */}
          {!isReplication && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Sliders className="h-4 w-4 text-muted-foreground" />
                {t("create.howLongToKeep")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              <div className="flex flex-wrap gap-2">
                {RETENTION_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => set("keepDays", n)}
                    className={cn(
                      "border px-3 py-1 text-sm font-medium transition-colors",
                      form.keepDays === n
                        ? "border-primary/40 bg-primary/15 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                    aria-pressed={form.keepDays === n}
                  >
                    {t("create.daysShort", { count: n })}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-4">
                <Slider
                  value={[form.keepDays]}
                  min={1}
                  max={120}
                  step={1}
                  onValueChange={([v]) => set("keepDays", v)}
                  className="flex-1"
                  aria-label={t("create.retentionAriaBackup")}
                />
                <span className="nums w-14 shrink-0 text-right font-display text-sm font-medium">
                  {t("create.daysShort", { count: form.keepDays })}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {isCopy
                  ? t("copy.keepNote", { count: form.keepDays })
                  : t("create.keepBackupNote", { count: form.keepDays })}
              </p>
              <div className="space-y-2 border-t border-border pt-4" data-testid="retention-min-fulls">
                <Label htmlFor="retention-min-fulls">{t("create.minFulls")}</Label>
                <div className="flex items-center gap-3">
                  <Input
                    id="retention-min-fulls"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100}
                    step={1}
                    value={form.minFulls}
                    onChange={(event) => {
                      const value = Math.trunc(Number(event.target.value));
                      set("minFulls", Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0);
                    }}
                    className="w-24"
                    aria-label={t("create.minFullsAria")}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {form.minFulls > 0
                    ? t("create.minFullsOn", { count: form.minFulls })
                    : t("create.minFullsOff")}
                </p>
              </div>
            </CardContent>
          </Card>
          )}

          {/* Advanced disclosure — compression and encryption are the
              backups', which a replication job reads with their own keys. */}
          {!isReplication && (
          <Card>
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full items-center justify-between p-5 text-left"
              aria-expanded={advancedOpen}
            >
              <span className="flex items-center gap-2 font-display text-base font-semibold">
                <Settings2 className="h-4 w-4 text-muted-foreground" />
                {t("create.advanced")}
                <span className="text-xs font-normal text-muted-foreground">{t("create.advancedHint")}</span>
              </span>
              <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", advancedOpen && "rotate-180")} />
            </button>
            <AnimatePresence initial={false}>
              {advancedOpen && (
                <m.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="space-y-4 border-t border-border p-5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <ToggleRow
                        label={t("create.opt.encryption")}
                        hint={
                          isCopy ? t("copy.encryptionHint") : t("create.opt.encryptionHintBackup")
                        }
                        checked={form.options.encryption}
                        onChange={(v) => setOption("encryption", v)}
                      />
                      <div className="space-y-1.5">
                        <span className="flex items-center gap-1.5">
                          <Label>{t("settings.compression")}</Label>
                          <HelpHint
                            term={t("create.opt.compressionTerm")}
                            label={t("create.opt.compressionHelp")}
                          />
                        </span>
                        <div className="flex items-center gap-3">
                          <Slider
                            value={[form.options.compression]}
                            min={0}
                            max={9}
                            step={1}
                            onValueChange={([v]) => setOption("compression", v)}
                            className="flex-1"
                            aria-label={t("settings.compression")}
                          />
                          <span className="nums w-4 text-right font-display text-sm font-medium">{form.options.compression}</span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">{t("create.opt.compressionHint")}</p>
                      </div>
                    </div>

                    {/* A copy reads stored backups and never quiesces anything. */}
                    {!isCopy && !onlyPveSelected && (!hypervSelected || (form.options.guestConsistency ?? "application") === "application") && (
                      <ToggleRow
                        label={t("create.opt.quiesceFallback")}
                        hint={t("create.opt.quiesceFallbackHint")}
                        help={t(hypervSelected ? "create.opt.quiesceFallbackHelpHyperV" : "create.opt.quiesceFallbackHelp")}
                        helpTerm={t("create.opt.quiesceFallbackTerm")}
                        checked={quiesceFailure === "crash_consistent"}
                        onChange={(v) => {
                          setQuiesceTouched(true);
                          setOption("onQuiesceFailure", v ? "crash_consistent" : "fail");
                        }}
                      />
                    )}

                    {/* The key is only asked for once encryption is on, and
                        answering it is a disaster-recovery decision rather than
                        a preference — see EncryptionKeyField. */}
                    {form.options.encryption && (
                      <EncryptionKeyField
                        value={encryptionKey}
                        onChange={setEncryptionKey}
                        touched={keyTouched || encryptionKey !== ""}
                        hasStoredKey={hasStoredKey}
                      />
                    )}

                    {hypervSelected && (
                      <div className="space-y-3">
                        <p className="flex items-center gap-1.5 text-sm font-medium">
                          {t("create.hyperv.title")}
                          <HelpHint term={t("create.hyperv.term")} label={t("create.hyperv.help")} />
                        </p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor="hyperv-consistency">{t("settings.guestConsistency")}</Label>
                            <Select
                              value={form.options.guestConsistency ?? "application"}
                              onValueChange={(v) => setOption("guestConsistency", v as "application" | "crash")}
                            >
                              <SelectTrigger id="hyperv-consistency">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="application">{t("hyperv.consistency.application")}</SelectItem>
                                <SelectItem value="crash">{t("hyperv.consistency.crash")}</SelectItem>
                              </SelectContent>
                            </Select>
                            <p className="text-[11px] text-muted-foreground">
                              {t(`create.hyperv.consistencyHint.${form.options.guestConsistency ?? "application"}`)}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {pveSelected && (
                      <div className="space-y-3">
                        <p className="flex items-center gap-1.5 text-sm font-medium">
                          {t("create.pve.title")}
                          <HelpHint term={t("create.pve.term")} label={t("create.pve.help")} />
                        </p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor="pve-unchanged-stopped">{t("settings.pveUnchangedStoppedVm")}</Label>
                            <Select
                              value={form.options.pveUnchangedStoppedVm ?? "skip"}
                              onValueChange={(v) => setOption("pveUnchangedStoppedVm", v as "skip" | "full")}
                            >
                              <SelectTrigger id="pve-unchanged-stopped">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="skip">{t("pve.unchangedStoppedVm.skip")}</SelectItem>
                                <SelectItem value="full">{t("pve.unchangedStoppedVm.full")}</SelectItem>
                              </SelectContent>
                            </Select>
                            <p className="text-[11px] text-muted-foreground">
                              {t(`create.pve.unchangedStoppedVmHint.${form.options.pveUnchangedStoppedVm ?? "skip"}`)}
                            </p>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="pve-bandwidth">{t("settings.pveBandwidthLimit")}</Label>
                            <div className="flex items-center gap-2">
                              <Input
                                id="pve-bandwidth"
                                type="number"
                                inputMode="numeric"
                                min={0}
                                max={PVE_MAX_BANDWIDTH_LIMIT_MIB}
                                step={1}
                                value={bandwidthDraft}
                                onChange={(e) => {
                                  const draft = e.target.value;
                                  setBandwidthDraft(draft);
                                  const value = draft.trim() === "" ? 0 : Number(draft);
                                  if (Number.isInteger(value) && value >= 0 && value <= PVE_MAX_BANDWIDTH_LIMIT_MIB)
                                    setOption("pveBandwidthLimit", value);
                                }}
                                placeholder={t("settings.unlimited")}
                                aria-invalid={!bandwidthValid}
                                className={cn("w-32", !bandwidthValid && "border-danger")}
                              />
                              <span className="text-xs text-muted-foreground">{t("create.pve.bandwidthUnit")}</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">{t("create.pve.bandwidthHint")}</p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* GFS archival — long-term restore points on top of the days kept. */}
                    <div>
                      <p className="mb-0.5 flex items-center gap-1.5 text-sm font-medium">
                        {t("create.gfsTitle")}
                        <HelpHint
                          term={t("create.gfsTerm")}
                          label={t("create.gfsHelp")}
                        />
                      </p>
                      <p className="mb-2 text-[11px] text-muted-foreground">
                        {t("create.gfsDescription")}
                      </p>
                      {/* Protection on/off is the appliance's own `gfs.enabled`,
                          deliberately separate from the counts: suspending
                          archiving must not make the operator retype the
                          weekly/monthly/yearly figures to resume it. */}
                      <ToggleRow
                        label={t("create.gfsEnabledLabel")}
                        hint={
                          form.gfsEnabled
                            ? gfsConfigured
                              ? t("create.gfsEnabledHint")
                              : t("create.gfsEnabledNoCounts")
                            : t("create.gfsSuspendedHint")
                        }
                        help={t("create.gfsEnabledHelp")}
                        helpTerm={t("create.gfsEnabledTerm")}
                        checked={form.gfsEnabled}
                        onChange={(v) => set("gfsEnabled", v)}
                      />
                      <div className="mt-3 grid grid-cols-3 gap-3">
                        {GFS_PERIODS.map((period) => (
                          <GfsInput
                            key={period}
                            id={`gfs-${period}`}
                            label={t(`create.${GFS_FORM_KEY[period]}`)}
                            draft={gfsDrafts[period]}
                            onDraft={(draft) => setGfsDraft(period, draft)}
                            max={GFS_MAX[period]}
                            error={gfsInvalid.includes(period) ? t("create.gfsCountError", { max: GFS_MAX[period] }) : null}
                            dimmed={!form.gfsEnabled}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </m.div>
              )}
            </AnimatePresence>
          </Card>
          )}
        </div>

        {/* ------------------------------ SUMMARY ----------------------------- */}
        <div className="lg:col-span-4">
          <div className="lg:sticky lg:top-4">
            <JobSummaryPanel
              data={summary}
              editMode={editMode}
              submitting={submitting}
              onCreate={() => handleSubmit(false)}
              onCreateAndRun={() => handleSubmit(true)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ small bits ------------------------------ */
/** One GFS count. `dimmed` marks a count that is configured but not currently
 *  in force (archiving suspended) — still editable, just visibly inert, rather
 *  than disabled, which would hide what the policy will resume with. */
function GfsInput({
  id,
  label,
  draft,
  onDraft,
  max,
  error,
  dimmed = false,
}: {
  id: string;
  label: string;
  draft: string;
  onDraft: (draft: string) => void;
  max: number;
  error: string | null;
  dimmed?: boolean;
}) {
  return (
    <div className={cn("space-y-1.5", dimmed && !error && "opacity-60")}>
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        step={1}
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        placeholder="0"
        aria-invalid={error !== null}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cn(error && "border-danger")}
      />
      {error && (
        <p id={`${id}-error`} className="text-[11px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
