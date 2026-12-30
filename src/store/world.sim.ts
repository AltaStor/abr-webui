// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The "sim" world driver — the original in-browser demo world.
 *
 * Ports the full simulation from the legacy zustand store: seeded data plus a
 * 1.2 s tick loop that advances running sessions, streams phase-templated log
 * lines, and applies completion effects (restore points, VM protection,
 * alerts, job bookkeeping, the SQL-hourly auto re-run). All state flows
 * through the shared `WorldHandle`; every mutation resolves immediately.
 */
import { clamp, pick, seededRandom } from "@/lib/utils";
import { createSeedWorld, simVsphereAccess, type World } from "@/mock/seed";
import { DEMO_PASSWORD, simLogin } from "@/mock/auth";
import { buildLogsWorld } from "@/features/logs/mock";
import { setDemo } from "@/store/demo";
import { flrSim } from "@/store/flr.sim";
import { applyReadState, persistAllAlertsRead, persistAlertRead } from "@/store/notifications.persist";
import { segmentChainPoints, simChainId, simCompressionRatio } from "@/lib/restore-points";
import {
  resolveSyntheticFullChain,
  syntheticFullRefusalMessage,
  validateSyntheticFull,
} from "@/lib/synthetic-full";
import { formatDateTime, verifyRunName } from "@/lib/format";
import { copyJobVmIds } from "@/lib/backup-copy";
import { settingsFromInput } from "@/lib/replication";
import { jobRepositoryIds } from "@/lib/config-backup";
import { createSimConfigBackups, DEMO_USERS, demoConfigJob, demoConfigSettings, type DemoCounts } from "@/mock/configBackups";
import { createSimHistory } from "@/mock/history";
import { ApiError } from "@/services/api.http";
import {
  createSimInventoryBackups,
  demoInventoryJob,
  demoInventorySettings,
  demoRecoveryKey,
} from "@/mock/inventoryBackups";
import { nextFullBackupRun } from "@/lib/schedule";
import type {
  Alert,
  ApplyImmutabilityResult,
  BackupJob,
  ConfigBackupResult,
  InventoryBackupResult,
  Environment,
  EnvironmentType,
  FullBackupSchedule,
  Host,
  Hypervisor,
  ImmutabilityEffect,
  LogLine,
  ManifestOutcome,
  QuickVerifyReport,
  ReplicationInput,
  ReplicationSettings,
  Repository,
  RepositoryImmutability,
  RepositorySessionLock,
  RepositoryValidationResult,
  RestoreDatastoreOption,
  RestoreExistingVmOption,
  RestoreNetworkOption,
  RestorePoint,
  RetentionChainReport,
  RetentionRunResult,
  RestoreSourceDisk,
  RestoreSourceNic,
  S3ConnectionCheck,
  Schedule,
  Session,
  SessionStatus,
  VM,
  VmRunResult,
} from "@/types";
import type {
  BlockingJobRef,
  EnvDeleteResult,
  RescanOutcome,
  RepoDeleteResult,
  RepositoryWriteResult,
  ShareProtectionResult,
  RestorePointDeleteResult,
  SyntheticFullStartResult,
  VerifyBackupResult,
  WorldActions,
  WorldDriver,
  WorldHandle,
  WorldState,
} from "@/store/world.types";
import { retentionRefused } from "@/store/world.types";

/* --------------------------- id / time helpers -------------------------- */
let _id = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(_id++).toString(36)}`;
/** Eight random lowercase letters and digits, like the appliance's generated
 *  share and account names. */
const simToken = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");
/** The hidden share and account the appliance makes for a shared local repository. */
const simMaskedKey = (key: string) => (key ? `${key.slice(0, 2)}****${key.slice(-2)}` : "");
const simShare = () => ({ server: "abr-server.local", share: `abr-${simToken()}$`, username: `abr-smb-${simToken()}` });
const nowIso = () => new Date().toISOString();

/**
 * The demo world's `session_lock` of a repository, worked out the way the
 * appliance's `protection_view` does: a local repository's share is locked
 * while it is protected, an SMB repository while it has a host account, and
 * the hosts open the share with the host account, else the repository's own.
 * Null for a repository the hosts reach through no share.
 */
function simSessionLock(
  repo: Repository,
  points: readonly RestorePoint[],
  protectedShare = false,
): RepositorySessionLock | null {
  if (!repo.share) return null;
  const enabled = repo.shared ? protectedShare : Boolean(repo.share.hostUsername);
  const hostsAccount = (repo.shared ? null : repo.share.hostUsername) || repo.share.username || null;
  if (!enabled) return { enabled, hostsAccount, sessions: null, message: null };
  const sessions = { locked: 0, pending: 0, failed: 0 };
  for (const p of points) {
    if (p.repositoryId !== repo.id) continue;
    sessions[p.sessionLock?.state === "locked" ? "locked" : p.sessionLock?.state === "failed" ? "failed" : "pending"]++;
  }
  return { enabled, hostsAccount, sessions, message: null };
}

/** The appliance locks the sessions a repository already holds in the
 *  background once it is locked; the demo world does it at once. */
function simLockStoredSessions(points: RestorePoint[], repositoryId: string): RestorePoint[] {
  return points.map((p) =>
    p.repositoryId === repositoryId && p.sessionLock?.state !== "locked"
      ? { ...p, sessionLock: { state: "locked" as const, at: nowIso(), error: null } }
      : p,
  );
}
const TICK_MS = 1200;
const TICK_SECONDS = TICK_MS / 1000;

/**
 * The demo world's stand-in for the appliance's `immutability_effect` report.
 *
 * Written to say the same things the real one says — what the setting governs
 * from now on, what it cannot reach (the points already stored), and where it
 * disagrees with the retention of the jobs writing here — because this text is
 * the whole point of the panel that renders it. What it can't do is inspect a
 * bucket, so it never reports a storage-side limitation.
 */
function simImmutabilityEffect(
  state: WorldState,
  repositoryId: string,
  lock: { previous: RepositoryImmutability; current: RepositoryImmutability },
): ImmutabilityEffect {
  const { previous, current } = lock;
  const enabled = (c: RepositoryImmutability) => c.mode !== "none" && c.retentionDays > 0;
  const existing = state.restorePoints.filter((p) => p.repositoryId === repositoryId).length;
  const effect = enabled(current)
    ? [
        `Backups created from now on are written under ${current.mode} Object Lock retention and cannot be ` +
          `deleted or overwritten for ${current.retentionDays} day(s), counted from each backup's own creation time.`,
      ]
    : ["Immutability is disabled: new backups are written without Object Lock retention and stay deletable."];

  const limitations: string[] = [];
  if (existing > 0) {
    limitations.push(
      `${existing} restore point(s) are already stored in this repository. Changing this setting does not touch ` +
        "them; apply it to stored backups to put them under the current one.",
    );
    limitations.push(
      enabled(previous)
        ? `Each keeps the retention it was written with: ${previous.mode} for ${previous.retentionDays} day(s) ` +
          "from its own creation for those written under that setting, none for any written before immutability was enabled."
        : "They were written without Object Lock, so they stay deletable and are not protected by this configuration.",
    );
  }
  const rank = (mode: RepositoryImmutability["mode"]) =>
    mode === "compliance" ? 2 : mode === "governance" ? 1 : 0;
  if (
    rank(current.mode) < rank(previous.mode) ||
    (enabled(current) && enabled(previous) && current.retentionDays < previous.retentionDays)
  ) {
    limitations.push(
      "Object Lock retention that is already written can never be shortened or removed, so relaxing immutability " +
        "only affects backups created from now on.",
    );
  }

  const warnings: string[] = [];
  if (enabled(current)) {
    for (const job of state.jobs.filter((j) => j.repositoryId === repositoryId)) {
      const keep = job.retention.keepDays;
      if (keep <= 0) continue;
      if (keep < current.retentionDays) {
        warnings.push(
          `Job '${job.name}' keeps restore points for ${keep} day(s), but backups written to this repository stay ` +
            `locked for ${current.retentionDays} day(s); retention cannot delete them until the lock expires.`,
        );
      } else if (current.retentionDays < keep) {
        warnings.push(
          `Job '${job.name}' keeps restore points for ${keep} day(s), but they are locked for only ` +
            `${current.retentionDays} day(s); from day ${current.retentionDays} to day ${keep} its backups are ` +
            "still needed but can be deleted. Raise the immutability period to cover the whole retention.",
        );
      }
    }
  }

  return {
    previous,
    current,
    changed: previous.mode !== current.mode || previous.retentionDays !== current.retentionDays,
    existingRestorePoints: existing,
    existingDataProtected: false,
    effect,
    limitations,
    warnings,
  };
}

/** What an export of the demo world counts. */
function simCatalogCounts(state: WorldState): DemoCounts {
  return {
    jobs: state.jobs.length,
    backups: state.restorePoints.length,
    repositories: state.repositories.length,
    hypervisors: state.environments.length,
    users: DEMO_USERS,
  };
}

/**
 * What a quick verify of a demo chain reports, in the appliance's words. The
 * object storage took a checksum of the data when it was uploaded, so the data
 * is compared there; a folder keeps none, so there every disk is listed.
 */
function simQuickVerify(
  points: readonly RestorePoint[],
  repositories: readonly Repository[],
): { report: QuickVerifyReport; outcome: string } {
  const compares = (p: RestorePoint) =>
    repositories.find((r) => r.id === p.repositoryId)?.type === "object-lock-s3";
  const notCompared = points
    .filter((p) => !compares(p))
    .map((p) => ({ pointId: p.id, disk: "2000", reason: "the storage has no checksum of the whole data file" }));
  return {
    report: { notCompared, corruptPoints: points.filter((p) => p.corruption).length },
    outcome:
      `Quick check of ${points.length} backup artifact(s) across ${points.length} restore point(s): every index is ` +
      `in order, and the storage was given the right data for ${points.length - notCompared.length} of them. The ` +
      "data was not read, so whether the storage still holds it intact is not known",
  };
}

function makeLog(level: LogLine["level"], message: string, vmName?: string): LogLine {
  return { id: uid("log"), ts: nowIso(), level, message, vmName };
}

function computeNextRun(schedule: Schedule): string {
  const now = new Date();
  if (schedule.frequency === "hourly") {
    return new Date(now.getTime() + (schedule.everyHours ?? 1) * 3600_000).toISOString();
  }
  if (schedule.frequency === "weekly") {
    return new Date(now.getTime() + 7 * 86_400_000).toISOString();
  }
  // daily / custom → next occurrence of atTime
  const [h, m] = (schedule.atTime ?? "22:00").split(":").map(Number);
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.toISOString();
}

/** A full schedule's next firing, as the appliance stamps `*_full_next_run_at`. */
function fullNextRun(schedule: FullBackupSchedule | null | undefined): string | null {
  return schedule ? (nextFullBackupRun(schedule, new Date())?.toISOString() ?? null) : null;
}

/* ------------------ restore placement (networks/datastores) ------------------
 * Neither is stored on Environment/Host/VM — the real appliance resolves them
 * on demand from separate inventory resources (get_restore_context in
 * abr_v41.py), not from the host/VM records themselves. This mirrors that: a
 * deterministic catalog keyed by id, computed on request rather than seeded
 * once, so it stays in sync with whatever environments/hosts exist. */
function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h || 1;
}

/** Port groups / virtual switches known to an environment. A standard vSwitch
 *  belongs to a single host, so which of these a given host actually exposes is
 *  decided by {@link hostNetworkNames} — this is only the catalog. */
const ENV_NETWORKS: Record<string, string[]> = {
  "env-hq": ["VM Network", "Production-LAN", "DMZ", "Management", "vMotion"],
  "env-dr": ["VM Network", "Production-LAN", "DR-Replication"],
  "env-edge": ["VM Network", "Branch-LAN"],
  "env-prox": ["vmbr0", "vmbr1-dmz"],
};
const DEFAULT_NETWORKS = ["VM Network"];

function envNetworks(environmentId: string): string[] {
  return ENV_NETWORKS[environmentId] ?? DEFAULT_NETWORKS;
}

/** The network(s) a VM's NIC(s) are connected to — deterministic per VM so it
 *  doesn't reshuffle between renders. DMZ-tagged VMs get a second, dual-homed
 *  NIC, mirroring a common web-tier layout. */
function vmSourceNetworks(vm: VM): string[] {
  const catalog = envNetworks(vm.environmentId);
  const roll = seededRandom(hashId(vm.id))();
  const primary = pick(catalog, roll);
  if (vm.tags.includes("dmz") && catalog.length > 1) {
    const second = catalog.find((n) => n !== primary) ?? primary;
    return second === primary ? [primary] : [primary, second];
  }
  return [primary];
}

/** The VM's individual NICs, each carrying its own id — a dual-homed (DMZ) VM
 *  gets two distinct adapters even when {@link vmSourceNetworks} would return
 *  just one name, so the wizard has real per-adapter rows to exercise. */
function vmSourceNics(vm: VM, recording: PointRecording): RestoreSourceNic[] {
  return vmSourceNetworks(vm).map((sourceNetwork, index) => ({
    id: `${vm.id}::nic::${index + 1}`,
    label: `Network adapter ${index + 1}`,
    sourceNetwork,
    macAddress: `00:50:56:${(hashId(vm.id) & 0x7f).toString(16).padStart(2, "0")}:${(index + 1).toString(16).padStart(2, "0")}:${((hashId(vm.id) >> 8) & 0xff).toString(16).padStart(2, "0")}`,
    macAddressSource: recording.records ? "restore_point" : "inventory",
    model:
      recording.platform === "proxmox"
        ? "virtio"
        : recording.platform === "vmware" && recording.records
          ? hashId(`${vm.id}-nic-${index}`) % 5 === 0
            ? "e1000e"
            : "vmxnet3"
          : null,
    connected: true,
  }));
}

/** What a demo restore point records of the VM's hardware (ABR-737/738): a
 *  VMware point made in the last week records each adapter's model and MAC
 *  and the vTPM, an older one does not; a Proxmox VE point records its
 *  adapters, a Hyper-V point no model. */
interface PointRecording {
  platform: Hypervisor | undefined;
  records: boolean;
}

function pointRecording(point: RestorePoint, platform: Hypervisor | undefined): PointRecording {
  const recent = Date.now() - new Date(point.createdAt).getTime() < 7 * 86_400_000;
  return { platform, records: platform === "proxmox" || (platform === "vmware" && recent) };
}

/** Mirrors `_preserve_mac_problem` in abr-core: null where the point can keep its MAC addresses. */
function preserveMacProblem(point: RestorePoint, recording: PointRecording): string | null {
  if (recording.platform !== "vmware")
    return `Keeping the MAC addresses is not supported for ${recording.platform === "proxmox" ? "Proxmox VE" : "Hyper-V"} restore points yet`;
  if (!recording.records)
    return `Restore point ${point.id} was made before MAC addresses were recorded in backups, so it cannot keep them; restore it without keeping the MAC addresses`;
  return null;
}

const PROXMOX_DATASTORES = ["local-lvm", "nfs-backup", "ceph-pool1"];
const VSPHERE_DATASTORES = ["vsanDatastore", "datastore1", "datastore2", "nfs-archive"];

/** The datastore the VM "originally" lived on — deterministic per VM, so
 *  "Automatic" in the restore wizard can show a concrete current value. */
function vmOriginalDatastore(vm: VM): string {
  const catalog = vm.environmentId === "env-prox" ? PROXMOX_DATASTORES : VSPHERE_DATASTORES;
  const roll = seededRandom(hashId(`${vm.id}-ds`))();
  return pick(catalog, roll);
}

/** Port groups a given host's virtual switches expose — deterministic per host.
 *  Always includes the environment's first network (the management/VM network
 *  every host carries) and a varying tail, so target networks genuinely differ
 *  between hosts the way per-host standard switches do. */
function hostNetworkNames(host: Host): string[] {
  const catalog = envNetworks(host.environmentId);
  if (catalog.length <= 1) return catalog;
  const roll = seededRandom(hashId(`${host.id}-net`))();
  return catalog.slice(0, 1 + Math.max(1, Math.round(roll * (catalog.length - 1))));
}

/**
 * The source VM's disks, as a restore point would record them — deterministic
 * per VM, and deliberately spread over more than one datastore for some VMs:
 * the demo world is where the multi-datastore placement UI gets exercised, and
 * a world where every VM sits on exactly one datastore would never show it.
 */
function vmSourceDisks(vm: VM): RestoreSourceDisk[] {
  const catalog = vm.environmentId === "env-prox" ? PROXMOX_DATASTORES : VSPHERE_DATASTORES;
  const home = vmOriginalDatastore(vm);
  const roll = seededRandom(hashId(`${vm.id}-disks`))();
  const diskCount = 1 + Math.round(roll * 2);
  const second = catalog.find((name) => name !== home) ?? home;
  const provisionedBytes = Math.max(vm.provisionedGB, 1) * 1_000_000_000;
  const usedBytes = Math.max(vm.usedGB, 1) * 1_000_000_000;
  return Array.from({ length: diskCount }, (_, index) => ({
    id: `${vm.id}::disk::${index + 1}`,
    label: `Hard disk ${index + 1}`,
    capacityBytes: Math.round(provisionedBytes / diskCount),
    usedBytes: Math.round(usedBytes / diskCount),
    // The first disk is the system disk and stays thick; the rest are thin, so
    // the two figures above are both exercised by the capacity check.
    provisioning: index === 0 ? "vmfs_thick" : "vmfs_thin",
    // Second and later disks live elsewhere — that is the case being modelled.
    sourceDatastore: index === 0 ? home : second,
  }));
}

/** Datastores mounted on a given host — deterministic per host. */
function hostDatastoreNames(host: Host): string[] {
  const catalog = host.environmentId === "env-prox" ? PROXMOX_DATASTORES : VSPHERE_DATASTORES;
  const roll = seededRandom(hashId(host.id))();
  const count = 2 + Math.floor(roll * (catalog.length - 1));
  return catalog.slice(0, count);
}

/* ------------------------------- helpers -------------------------------- */
function scopeUsed(state: World, s: Session): number {
  const total = s.vmResults.reduce((a, r) => a + (state.vms.find((v) => v.id === r.vmId)?.usedGB ?? 30), 0);
  return Math.max(total, s.vmCount * 20);
}

function pushRunLog(log: LogLine[], s: Session, vmName: string | undefined, progress: number, job?: BackupJob): void {
  const phase = Math.floor(progress / 18) % 6;
  const isRestore = s.jobId.startsWith("restore");
  if (isRestore) {
    const msgs = [
      "Reading restore point…",
      `Transferring blocks · ${s.throughputMBps} MB/s`,
      "Reassembling disk geometry…",
      "Applying changed blocks…",
      "Reconfiguring network adapters…",
      "Powering on guest…",
    ];
    log.push(makeLog("info", msgs[phase], vmName));
    return;
  }
  const templates = [
    `Creating ${job?.options.appAware ? "application-aware" : "crash-consistent"} snapshot…`,
    "Reading changed blocks (CBT)…",
    `Processing disk scsi0:0 · ${s.throughputMBps} MB/s`,
    `Deduplicating & compressing (level ${job?.options.compression ?? 3})…`,
    "Writing restore point…",
    "Restore point committed.",
  ];
  log.push(makeLog(phase === 5 ? "success" : "info", templates[phase], vmName));
}

function seedLiveLogs(world: World): Record<string, LogLine[]> {
  const live = world.sessions.find((s) => s.status === "running");
  if (!live) return {};
  return {
    [live.id]: [
      makeLog("info", `Starting ${live.jobName}`),
      makeLog("info", `Connecting to environment · ${live.vmCount} VM(s) in scope`),
      makeLog("info", "Application-aware processing enabled (VSS / pre-freeze scripts)"),
      makeLog("info", "Creating application-aware snapshot…", live.vmResults[0]?.vmName),
      makeLog("info", "Reading changed blocks (CBT)…", live.vmResults[0]?.vmName),
      makeLog("success", "Restore point committed.", live.vmResults[0]?.vmName),
      makeLog("info", "Creating application-aware snapshot…", live.vmResults[1]?.vmName),
    ],
  };
}

/* -------------------------------- driver -------------------------------- */

/** A replication job's settings as the appliance would resolve them from the
 *  form: names looked up in the demo world. */
function simReplicationSettings(
  state: Pick<World, "jobs" | "vms" | "environments" | "hosts">,
  input: ReplicationInput,
  previous?: ReplicationSettings,
): ReplicationSettings {
  return settingsFromInput(
    input,
    {
      sourceJob: state.jobs.find((j) => j.id === input.sourceJobId)?.name,
      sourceVm: state.vms.find((v) => v.id === input.sourceVmId)?.name,
      targetEnvironment: state.environments.find((e) => e.id === input.targetEnvironmentId)?.name,
      host: state.hosts.find((h) => h.id === input.targetHost)?.name,
      datastore: input.targetDatastore.split("::").pop(),
    },
    previous,
  );
}

/** A refusal in the appliance's own shape, so a form shows it as it would a real one. */
const simRefusal = (status: number, code: string, message: string) => new ApiError(status, { error: { code, message } });

setDemo({
  flr: flrSim,
  signIn: simLogin,
  password: DEMO_PASSWORD,
  systemLog: (world) => buildLogsWorld(world).system,
});

export function createSimDriver(handle: WorldHandle): WorldDriver {
  const simHistory = createSimHistory();
  const simConfigBackups = createSimConfigBackups();
  const simInventoryBackups = createSimInventoryBackups();
  /* The VMs of removed environments, with their platform: what the appliance
   * keeps in each point, so their points still restore to a new location. */
  const removedVms = new Map<string, { vm: VM; platform: Hypervisor }>();

  /** Why a repository whose disk is not mounted cannot be used, or null for one that can. */
  const awayReason = (repositoryId: string | null): string | null => {
    const repo = handle.get().repositories.find((r) => r.id === repositoryId);
    return repo?.status === "unavailable" ? (repo.unavailableReason ?? null) : null;
  };

  /** A rescan or a verify stores the manifests the repository had not taken. */
  const storePendingManifests = (repositoryId: string): ManifestOutcome | null => {
    const pending = new Set(
      handle
        .get()
        .restorePoints.filter((p) => p.repositoryId === repositoryId && p.manifestPending)
        .map((p) => p.id),
    );
    if (pending.size === 0) return null;
    handle.set((s) => ({
      restorePoints: s.restorePoints.map((p) =>
        pending.has(p.id) ? { ...p, manifestPending: false, manifestError: null } : p,
      ),
      repositories: s.repositories.map((r) => (r.id === repositoryId ? { ...r, pendingManifests: 0 } : r)),
      revision: s.revision + 1,
    }));
    return { saved: pending.size, failed: [] };
  };
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let autoRunAt: number | null = null;

  /* ------------------------------- tick -------------------------------- */
  const tick = (): void => {
    const state = handle.get();
    const running = state.sessions.filter((s) => s.status === "running");

    // Kick the auto re-run of the SQL hourly job to keep the world alive.
    if (running.length === 0 && autoRunAt && Date.now() >= autoRunAt) {
      autoRunAt = null;
      void actions.runJob("job-sql-hourly", "schedule");
      return;
    }
    if (running.length === 0) return;

    const sessions = [...state.sessions];
    const liveLogs = { ...state.liveLogs };
    let finishedAny = false;
    const newAlerts: Alert[] = [];
    const vmPatches: Record<string, { lastBackupAt: string }> = {};
    const newRestorePoints: RestorePoint[] = [];
    // jobId → the VM ids that actually synced this run (the run's scoped VMs),
    // so we only resync/create replicas for VMs the run touched (as the server does).
    const syncedReplicaJobs = new Map<string, Set<string>>();
    const configResults = new Map<string, ConfigBackupResult[]>();
    const inventoryResults = new Map<string, InventoryBackupResult[]>();

    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      if (s.status !== "running") continue;

      const job = state.jobs.find((jb) => jb.id === s.jobId);
      const totalUsed = scopeUsed(state, s);
      const step = 5 + Math.random() * 6;
      const progress = clamp(s.progress + step, 0, 100);
      const done = progress >= 100;

      // An inventory-backup job's run acts on no VM either: it collects the
      // cluster's configuration and stores a backup in each repository (ABR-813).
      if (job?.inventoryBackup) {
        const settings = job.inventoryBackup;
        const stage =
          progress < 50
            ? `Collecting the configuration of ${settings.inventory.name ?? "the inventory"}`
            : `Storing the inventory backup in ${settings.repositories.map((r) => r.name ?? r.id).join(", ")}`;
        const log = [...(liveLogs[s.id] ?? [])];
        if (!done) {
          if (s.stageMessage !== stage) log.push(makeLog("info", stage));
          sessions[i] = { ...s, progress, stageMessage: stage, durationSec: s.durationSec + TICK_SECONDS };
          liveLogs[s.id] = log;
          continue;
        }
        finishedAny = true;
        const results = simInventoryBackups.run(job);
        inventoryResults.set(job.id, results);
        const outcome = `Inventory backup of ${settings.inventory.name} stored in ${results.length} of ${
          results.length
        } repositories: ${results.map((r) => r.repositoryName).join(", ")}`;
        sessions[i] = {
          ...s,
          status: "success",
          progress: 100,
          finishedAt: nowIso(),
          durationSec: Math.round(s.durationSec + TICK_SECONDS),
          throughputMBps: 0,
          stageMessage: undefined,
          outcome,
        };
        for (const r of results) {
          if (r.removed.length) log.push(makeLog("info", `Removed ${r.removed.length} older backup(s) from ${r.repositoryName}`));
        }
        log.push(makeLog("success", outcome));
        liveLogs[s.id] = log;
        newAlerts.push({
          id: uid("al"),
          severity: "success",
          category: "job",
          title: `${job.name} completed`,
          message: outcome,
          createdAt: nowIso(),
          read: false,
          entityType: "job",
          entityId: job.id,
        });
        continue;
      }

      // A config-backup job's run acts on no VM: it stores one copy in each of
      // its repositories (ABR-786).
      if (job?.configBackup) {
        const names = job.configBackup.repositories.map((r) => r.name ?? r.id);
        const stage = `Storing the configuration backup in repository ${
          names[Math.min(names.length - 1, Math.floor((progress / 100) * names.length))]
        }`;
        const log = [...(liveLogs[s.id] ?? [])];
        if (!done) {
          if (s.stageMessage !== stage) log.push(makeLog("info", stage));
          sessions[i] = { ...s, progress, stageMessage: stage, durationSec: s.durationSec + TICK_SECONDS };
          liveLogs[s.id] = log;
          continue;
        }
        finishedAny = true;
        const results = simConfigBackups.run(job, state.repositories, simCatalogCounts(state));
        const stored = results.filter((r) => r.ok);
        const refused = results.filter((r) => !r.ok);
        const outcome = `Configuration backup stored in ${stored.length} of ${results.length} repositories: ${stored
          .map((r) => r.repositoryName)
          .join(", ")}`;
        configResults.set(job.id, results);
        sessions[i] = {
          ...s,
          status: stored.length === 0 ? "failed" : refused.length ? "warning" : "success",
          progress: 100,
          finishedAt: nowIso(),
          durationSec: Math.round(s.durationSec + TICK_SECONDS),
          throughputMBps: 0,
          stageMessage: undefined,
          ...(refused.length ? { message: refused[0].message ?? undefined } : {}),
          outcome,
        };
        for (const r of refused) log.push(makeLog("warn", r.message ?? ""));
        log.push(makeLog("success", outcome));
        liveLogs[s.id] = log;
        newAlerts.push({
          id: uid("al"),
          severity: refused.length ? "warning" : "success",
          category: "job",
          title: `${job.name} ${refused.length ? "finished with warnings" : "completed"}`,
          message: outcome,
          createdAt: nowIso(),
          read: false,
          entityType: "job",
          entityId: job.id,
        });
        continue;
      }

      const processedGB = Math.round((totalUsed * progress) / 100);
      // A full backup transfers most of what it reads (compression only); an
      // incremental transfers just the changed-block delta CBT found — the
      // same distinction that now drives s.backupType, so the two agree.
      const transferredGB = Math.round(processedGB * (s.backupType === "full" ? 0.85 : 0.08));
      const throughputMBps = done ? 0 : Math.round(460 + Math.random() * 280);
      // Guest read runs ahead of the repo write by the same ratio the volumes
      // do (compression + dedup shrink what actually lands), so the demo's two
      // rate readouts stay consistent with its own byte counters.
      const guestReadMBps = done
        ? 0
        : Math.round(throughputMBps / (s.backupType === "full" ? 0.85 : 0.08));
      const completed = Math.floor((progress / 100) * s.vmCount);

      const vmResults: VmRunResult[] = s.vmResults.map((r, idx) => {
        if (idx < completed) {
          return { ...r, status: "success", processedGB: r.processedGB || 1, durationSec: r.durationSec || 60 };
        }
        if (idx === completed && !done) {
          return {
            ...r,
            status: "running",
            processedGB: Math.round((r.processedGB || 1)),
            durationSec: r.durationSec + TICK_SECONDS,
          };
        }
        return r;
      });

      // Streaming log lines for the active VM.
      const activeVm = s.vmResults[Math.min(completed, s.vmResults.length - 1)];
      const log = liveLogs[s.id] ? [...liveLogs[s.id]] : [];
      pushRunLog(log, s, activeVm?.vmName, progress, job);
      liveLogs[s.id] = log.slice(-400);

      if (done) {
        finishedAny = true;
        const finalStatus: SessionStatus = Math.random() > 0.92 ? "warning" : "success";
        const durationSec = Math.round(s.durationSec + TICK_SECONDS);
        const isRestore = s.jobId.startsWith("restore");
        sessions[i] = {
          ...s,
          status: finalStatus,
          progress: 100,
          finishedAt: nowIso(),
          durationSec,
          processedGB,
          transferredGB,
          throughputMBps: Math.round((transferredGB * 1024) / Math.max(durationSec, 1)),
          vmResults: vmResults.map((r) => ({ ...r, status: r.status === "running" ? "success" : r.status })),
        };
        log.push(
          makeLog(
            finalStatus === "warning" ? "warn" : "success",
            isRestore
              ? "Restore completed successfully. Guest is reachable."
              : finalStatus === "warning"
                ? "Backup completed with warnings. All restore points are valid."
                : `Backup completed. ${s.vmCount} restore point(s) created.`,
          ),
        );
        liveLogs[s.id] = log.slice(-400);

        if (job && !isRestore) {
          if (job.type === "replication") {
            // Replication resyncs the replica — no repo restore points.
            // Record which VMs actually ran so we don't touch out-of-scope VMs.
            const synced = syncedReplicaJobs.get(job.id) ?? new Set<string>();
            for (const r of s.vmResults) synced.add(r.vmId);
            syncedReplicaJobs.set(job.id, synced);
          } else if (job.type === "backup") {
            // Create restore points + mark VMs protected.
            for (const r of s.vmResults) {
              const vm = state.vms.find((v) => v.id === r.vmId);
              if (!vm) continue;
              // vm.lastBackupAt still reflects the pre-tick state here, so this
              // is "did this VM have a restore point before THIS run" — a VM's
              // first point is a full (whole-disk read), not a 6%-sized delta.
              const isFirstForVm = !vm.lastBackupAt;
              vmPatches[r.vmId] = { lastBackupAt: nowIso() };
              // A synthetic full merges the chain rather than reading the VM,
              // so it lands as a FULL point the size of one — the run just
              // moved no data off the source host to get there.
              const isFullPoint = isFirstForVm || Boolean(s.synthetic);
              const storedGB = isFullPoint
                ? Math.max(1, Math.round(vm.usedGB))
                : Math.max(1, Math.round(vm.usedGB * 0.06));
              const ratio = simCompressionRatio(job.options.compression);
              newRestorePoints.push({
                id: uid("rp"),
                chainId: simChainId(job.id, r.vmId, job.repositoryId),
                vmId: r.vmId,
                vmName: r.vmName,
                jobId: job.id,
                jobName: job.name,
                createdAt: nowIso(),
                type: isFullPoint ? "full" : "incremental",
                sizeGB: storedGB,
                repositoryId: job.repositoryId,
                logicalGB: Math.round(storedGB / ratio),
                compressionRatio: ratio,
                compressionLevel: job.options.compression,
                encrypted: job.options.encryption,
                gfsProtected: false,
                synthetic: Boolean(s.synthetic),
                // Locked once the manifest is written, in a repository that
                // locks its sessions against the hosts.
                sessionLock: state.repositories.find((repo) => repo.id === job.repositoryId)?.sessionLock?.enabled
                  ? { state: "locked", at: nowIso(), error: null }
                  : null,
              });
            }
          }
          newAlerts.push({
            id: uid("al"),
            severity: finalStatus === "warning" ? "warning" : "success",
            category: "job",
            title: `${job.name} ${finalStatus === "warning" ? "finished with warnings" : "completed"}`,
            message: `${s.vmCount} VM(s) processed · ${processedGB} GB read · ${transferredGB} GB transferred.`,
            createdAt: nowIso(),
            read: false,
            entityType: "job",
            entityId: job.id,
          });
        }
        if (isRestore) {
          newAlerts.push({
            id: uid("al"),
            severity: "success",
            category: "system",
            title: "Restore completed",
            message: `${s.jobName} finished successfully.`,
            createdAt: nowIso(),
            read: false,
          });
        }
      } else {
        sessions[i] = { ...s, progress, processedGB, transferredGB, throughputMBps, guestReadMBps, durationSec: s.durationSec + TICK_SECONDS, vmResults };
      }
    }

    // Apply VM protection patches + restore points + job updates on completion.
    let vms = state.vms;
    let jobs = state.jobs;
    let restorePoints = state.restorePoints;
    let alerts = state.alerts;

    if (finishedAny) {
      vms = state.vms.map((v) =>
        vmPatches[v.id]
          ? {
              ...v,
              protection: "protected" as const,
              lastBackupAt: vmPatches[v.id].lastBackupAt,
              restorePointCount: v.restorePointCount + 1,
              protectionNote: undefined,
            }
          : v,
      );
      restorePoints = [...newRestorePoints, ...state.restorePoints];
      alerts = [...newAlerts, ...state.alerts].slice(0, 60);
      // Update jobs whose session just finished.
      const justFinished = sessions.filter((s) => s.finishedAt && s.progress === 100 && state.sessions.find((o) => o.id === s.id)?.status === "running");
      jobs = state.jobs.map((jb) => {
        const fin = justFinished.find((s) => s.jobId === jb.id);
        if (!fin) return jb;
        const ended = { ...jb, state: "idle" as const, lastStatus: fin.status, lastRunAt: fin.finishedAt };
        const lastResults = configResults.get(jb.id);
        if (jb.configBackup && lastResults) return demoConfigJob(ended, { ...jb.configBackup, lastResults }, true);
        const inventoryRun = inventoryResults.get(jb.id);
        if (jb.inventoryBackup && inventoryRun) {
          return demoInventoryJob(ended, { ...jb.inventoryBackup, lastResults: inventoryRun }, true);
        }
        return { ...ended, nextRunAt: computeNextRun(jb.schedule) };
      });
    }

    const sqlFinished = finishedAny && sessions.some((s) => s.jobId === "job-sql-hourly" && s.progress === 100 && s.status !== "running");
    if (sqlFinished) autoRunAt = Date.now() + 22_000;

    // A completed replication run resyncs its replicas (new point) and
    // materializes a replica for any of the job's VMs that don't have one yet —
    // mirroring the server's commitReplication (create-or-resync per source VM).
    // A failed-over replica is left untouched — the source isn't syncing it.
    let replicas = state.replicas;
    if (syncedReplicaJobs.size > 0) {
      replicas = replicas.map((r) => {
        // Resync only the VMs this run actually synced (not the whole job) — the
        // same per-VM scope the create loop uses and the server's per-plan commit.
        const syncedVmIds = syncedReplicaJobs.get(r.jobId);
        if (!syncedVmIds || !syncedVmIds.has(r.sourceVmId) || r.state === "failover") return r;
        const job = state.jobs.find((j) => j.id === r.jobId);
        const keep = Math.max(1, Math.min(job?.retention.keepDays ?? 24, 24));
        return {
          ...r,
          lastSyncAt: nowIso(),
          state: "ready" as const,
          points: [...r.points, { id: uid("rpl"), createdAt: nowIso(), type: "incremental" as const }].slice(-keep),
        };
      });
      for (const [jobId, syncedVmIds] of syncedReplicaJobs) {
        const job = state.jobs.find((j) => j.id === jobId);
        if (!job?.replicaTarget) continue;
        const target = job.replicaTarget;
        const targetEnv = state.environments.find((e) => e.id === target.environmentId);
        // Only the VMs this run actually synced — not the whole job scope.
        for (const vmId of syncedVmIds) {
          if (replicas.some((r) => r.jobId === jobId && r.sourceVmId === vmId)) continue;
          const vm = state.vms.find((v) => v.id === vmId);
          if (!vm) continue;
          const targetHost = target.hostId
            ? state.hosts.find((h) => h.id === target.hostId)
            : state.hosts.find((h) => h.environmentId === targetEnv?.id);
          replicas = [
            {
              id: uid("replica"),
              jobId: job.id,
              jobName: job.name,
              sourceVmId: vm.id,
              sourceVmName: vm.name,
              guestOs: vm.guestOs,
              osFamily: vm.osFamily,
              sourcePlatform: state.environments.find((e) => e.id === vm.environmentId)?.hypervisor ?? "hyperv",
              targetEnvironmentId: targetEnv?.id ?? "",
              targetEnvironmentName: targetEnv?.name ?? "target",
              targetHostId: targetHost?.id ?? null,
              targetHostName: targetHost?.name ?? null,
              targetPlatform: targetEnv?.hypervisor ?? "hyperv",
              replicaName: `${target.namePrefix ?? "replica-"}${vm.name}`,
              state: "ready" as const,
              lastSyncAt: nowIso(),
              points: [{ id: uid("rpl"), createdAt: nowIso(), type: "full" as const }],
              activePointId: null,
              sizeGB: Math.round(vm.usedGB),
              createdAt: nowIso(),
              poweredOn: false,
            },
            ...replicas,
          ];
        }
      }
    }

    // The lock counts of a locked repository take in the sessions just written.
    const repositories = finishedAny
      ? state.repositories.map((repo) =>
          repo.sessionLock?.enabled ? { ...repo, sessionLock: simSessionLock(repo, restorePoints, true) } : repo,
        )
      : state.repositories;

    handle.set({
      sessions,
      liveLogs,
      vms,
      jobs,
      restorePoints,
      repositories,
      alerts,
      replicas,
      revision: finishedAny ? state.revision + 1 : state.revision,
    });
  };

  /* ------------------------------ actions ------------------------------- */
  const actions: WorldActions = {
    /* The simulated world is generated whole and held in memory — there is no
     * older page to go and fetch, so the store's history is already complete
     * (`sessionsHasMore` stays false) and this has nothing to do. */
    loadOlderSessions: () => Promise.resolve(),
    readJobHistory: (jobId) =>
      Promise.resolve({ sessions: handle.get().sessions.filter((s) => s.jobId === jobId), complete: true }),

    // The demo deletes at once, as an appliance does by default.
    getRecycleBinDays: () => Promise.resolve(0),

    /* ------------------------- history limits ------------------------- */
    /* The appliance's `/system/history` in memory (src/mock/history.ts): the
     * limits, the demo's own sessions and a sample audit log, so the demo
     * shows Settings → History with counts. Nothing is removed. */
    getHistorySettings: () => Promise.resolve(simHistory.view(handle.get().sessions)),
    updateHistorySettings: (patch, opts) => simHistory.update(patch, handle.get().sessions, opts?.dryRun ?? false),

    /* ------------------------------ runJob ----------------------------- */
    runJob: (jobId, triggeredBy = "manual", forceFull = false) => {
      const state = handle.get();
      const job = state.jobs.find((j) => j.id === jobId);
      if (!job || job.state === "running") return Promise.resolve({ sessionId: null, message: null });
      const existing = state.sessions.find((s) => s.jobId === jobId && s.status === "running");
      if (existing) return Promise.resolve({ sessionId: existing.id, message: null });

      // A copy job that picked no VMs copies every VM of its sources.
      const inScope = copyJobVmIds(job, state);
      const scope = inScope.slice(0, Math.min(inScope.length, 10));
      const id = uid("sess");
      const vmResults: VmRunResult[] = scope.map((vmId, idx) => {
        const vm = state.vms.find((v) => v.id === vmId);
        return {
          vmId,
          vmName: vm?.name ?? vmId,
          status: idx === 0 ? "running" : "pending",
          processedGB: 0,
          transferredGB: 0,
          durationSec: 0,
        };
      });
      // A VM with no prior restore point gets a full, not an incremental — this
      // mirrors the server's resolve_job_execution ("previous is None" ⇒
      // ActiveFull/FirstRun). A mixed scope (some VMs new, some not) still reads
      // as "full" at the session level since at least one disk gets a full read.
      // `forceFull` mirrors the server's manual_force_full reason — the operator
      // asked for an active full even though one already exists.
      const needsFull =
        job.type === "backup" &&
        (forceFull || scope.some((vmId) => !state.vms.find((v) => v.id === vmId)?.lastBackupAt));

      const session: Session = {
        id,
        jobId: job.id,
        jobName: job.name,
        type: job.type,
        status: "running",
        backupType: needsFull ? "full" : "incremental",
        startedAt: nowIso(),
        finishedAt: null,
        durationSec: 0,
        progress: 0,
        processedGB: 0,
        transferredGB: 0,
        throughputMBps: job.configBackup || job.inventoryBackup ? 0 : 480,
        ...(job.configBackup || job.inventoryBackup ? { typeUnknown: true, noByteCounters: true } : {}),
        vmCount: scope.length,
        vmResults,
        triggeredBy,
      };

      const startLog: LogLine[] = job.configBackup || job.inventoryBackup
        ? [makeLog("info", `Starting ${job.name}`)]
        : [
        makeLog("info", `Starting ${job.name}`),
        makeLog("info", `Connecting to environment · ${scope.length} VM(s) in scope`),
        makeLog("info", job.options.appAware ? "Application-aware processing enabled (VSS / pre-freeze scripts)" : "Crash-consistent snapshot mode"),
      ];

      handle.set({
        sessions: [session, ...state.sessions],
        jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, state: "running", lastStatus: "running" } : j)),
        liveLogs: { ...state.liveLogs, [id]: startLog },
        revision: state.revision + 1,
      });
      return Promise.resolve({ sessionId: id, message: null });
    },

    /* -------------------------- stopSession ---------------------------- */
    /* The demo world has no engine to unwind, so a cancel lands immediately —
     * where the live driver only flags the run and waits for the appliance.
     * A cancelled run is a STOPPED run with a reason, not a quiet disappearance:
     * whatever it had already read is real, and the history has to show it was
     * stopped rather than that it never happened — or that it failed. */
    stopSession: (sessionId) => {
      const state = handle.get();
      const session = state.sessions.find((s) => s.id === sessionId);
      if (!session || session.status !== "running") return Promise.resolve(false);

      const log = [...(state.liveLogs[sessionId] ?? []), makeLog("warn", "Run cancelled by operator.")];
      handle.set({
        sessions: state.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status: "stopped",
                finishedAt: nowIso(),
                throughputMBps: 0,
                message: "Cancelled by operator",
                // Whatever hadn't started never will; what was in flight stopped
                // where it stood.
                vmResults: s.vmResults.map((r) =>
                  r.status === "running" || r.status === "pending" ? { ...r, status: "stopped" } : r,
                ),
              }
            : s,
        ),
        jobs: state.jobs.map((j) =>
          j.id === session.jobId && j.state === "running"
            ? { ...j, state: "idle", lastStatus: "stopped", lastRunAt: nowIso() }
            : j,
        ),
        liveLogs: { ...state.liveLogs, [sessionId]: log.slice(-400) },
        revision: state.revision + 1,
      });
      return Promise.resolve(true);
    },

    /* ---------------------------- createJob ---------------------------- */
    createJob: (input) => {
      const state = handle.get();
      const job: BackupJob = {
        id: uid("job"),
        name: input.name,
        type: input.type,
        description: input.description,
        vmIds: input.vmIds,
        environmentId: input.environmentId,
        scopeSummary: input.scopeSummary,
        repositoryId: input.repositoryId,
        schedule: input.schedule,
        ...(input.manual ? { manual: true } : {}),
        activeFullSchedule: input.activeFullSchedule ?? null,
        syntheticFullSchedule: input.syntheticFullSchedule ?? null,
        activeFullNextRunAt: fullNextRun(input.activeFullSchedule),
        syntheticFullNextRunAt: fullNextRun(input.syntheticFullSchedule),
        retention: input.retention,
        options: input.options,
        state: "idle",
        lastStatus: null,
        lastRunAt: null,
        nextRunAt: input.manual ? null : computeNextRun(input.schedule),
        createdAt: nowIso(),
        accent: input.accent,
        ...(input.type === "replication" && input.replication
          ? { replication: simReplicationSettings(state, input.replication) }
          : {}),
        ...(input.type === "backup-copy" && input.copy ? { copy: input.copy } : {}),
      };
      handle.set({ jobs: [job, ...state.jobs], revision: state.revision + 1 });
      if (input.runNow) {
        // Guarded by the interval handle: a mode switch clears the driver, and
        // this deferred run must not fire into the successor world.
        setTimeout(() => {
          if (intervalId !== null) void actions.runJob(job.id, "manual");
        }, 400);
      }
      return Promise.resolve(job);
    },

    updateJob: (jobId, patch) => {
      handle.set((state) => {
        const existing = state.jobs.find((j) => j.id === jobId);
        // Flipping a replication job to a non-replication type reaps its standby
        // replicas + clears the now-meaningless target (mirrors the server).
        const flippedOff =
          existing?.type === "replication" && patch.type !== undefined && patch.type !== "replication";
        const jobs = state.jobs.map((j) => {
          if (j.id !== jobId) return j;
          const { replication, ...rest } = patch;
          const next: BackupJob = {
            ...j,
            ...rest,
            ...(replication ? { replication: simReplicationSettings(state, replication, j.replication) } : {}),
          };
          if (flippedOff) delete next.replicaTarget;
          // Like the appliance, only a schedule that was sent gets a new next
          // run, and a disabled job keeps none.
          const live = next.state !== "disabled";
          if (patch.manual === true) next.nextRunAt = null;
          else if (patch.schedule !== undefined) next.nextRunAt = live ? computeNextRun(patch.schedule) : null;
          if (patch.activeFullSchedule !== undefined) {
            next.activeFullNextRunAt = live ? fullNextRun(patch.activeFullSchedule) : null;
          }
          if (patch.syntheticFullSchedule !== undefined) {
            next.syntheticFullNextRunAt = live ? fullNextRun(patch.syntheticFullSchedule) : null;
          }
          return next;
        });
        return {
          jobs,
          replicas: flippedOff
            ? state.replicas.filter((r) => r.jobId !== jobId || r.state === "failover")
            : state.replicas,
          revision: state.revision + 1,
        };
      });
      return Promise.resolve();
    },

    createConfigBackupJob: (input) => {
      const state = handle.get();
      const job = demoConfigJob(
        { id: uid("job"), name: input.name, description: input.description || undefined, createdAt: nowIso() },
        demoConfigSettings(input, state.repositories),
        input.enabled,
      );
      handle.set({ jobs: [job, ...state.jobs], revision: state.revision + 1 });
      return Promise.resolve(job);
    },

    updateConfigBackupJob: (jobId, patch) => {
      handle.set((state) => ({
        jobs: state.jobs.map((j) =>
          j.id === jobId && j.configBackup
            ? demoConfigJob(
                {
                  ...j,
                  name: patch.name ?? j.name,
                  description: patch.description === undefined ? j.description : patch.description || undefined,
                },
                demoConfigSettings(patch, state.repositories, j.configBackup),
                patch.enabled ?? j.state !== "disabled",
              )
            : j,
        ),
        revision: state.revision + 1,
      }));
      return Promise.resolve();
    },

    createInventoryBackupJob: (input) => {
      const state = handle.get();
      const settings = demoInventorySettings(input, state);
      if (!settings.repositories.length) {
        return Promise.reject(
          simRefusal(422, "invalid_job", `Inventory ${settings.inventory.name} has no backup jobs: choose the repositories`),
        );
      }
      const job = demoInventoryJob(
        { id: uid("job"), name: input.name, description: input.description || undefined, createdAt: nowIso() },
        settings,
        input.enabled,
      );
      handle.set({ jobs: [job, ...state.jobs], revision: state.revision + 1 });
      return Promise.resolve({ job, recoveryKey: input.recoveryKey ? demoRecoveryKey() : null, warning: null });
    },

    updateInventoryBackupJob: (jobId, patch) => {
      const state = handle.get();
      const current = state.jobs.find((j) => j.id === jobId);
      if (!current?.inventoryBackup) return Promise.reject(simRefusal(404, "job_not_found", "Job not found"));
      const job = demoInventoryJob(
        {
          ...current,
          name: patch.name ?? current.name,
          description: patch.description === undefined ? current.description : patch.description || undefined,
        },
        demoInventorySettings(patch, state, current.inventoryBackup),
        patch.enabled ?? current.state !== "disabled",
      );
      handle.set({ jobs: state.jobs.map((j) => (j.id === jobId ? job : j)), revision: state.revision + 1 });
      return Promise.resolve({ job, recoveryKey: patch.recoveryKey ? demoRecoveryKey() : null, warning: null });
    },

    setJobEnabled: (jobId, enabled) => {
      handle.set((state) => ({
        jobs: state.jobs.map((j) => {
          if (j.id !== jobId) return j;
          if (j.configBackup) return demoConfigJob(j, j.configBackup, enabled);
          if (j.inventoryBackup) return demoInventoryJob(j, j.inventoryBackup, enabled);
          return {
            ...j,
            state: enabled ? "idle" : "disabled",
            nextRunAt: enabled && !j.manual ? computeNextRun(j.schedule) : null,
            // The full schedules ride along with the job's own switch.
            activeFullNextRunAt: enabled ? fullNextRun(j.activeFullSchedule) : null,
            syntheticFullNextRunAt: enabled ? fullNextRun(j.syntheticFullSchedule) : null,
          };
        }),
        revision: state.revision + 1,
      }));
      return Promise.resolve();
    },

    deleteJob: (jobId, opts) => {
      handle.set((state) => {
        // A replication job's standby replicas are reaped on delete; a serving
        // (failover) replica is kept so it can still be failed back (mirrors the server).
        const reap = state.jobs.find((j) => j.id === jobId)?.type === "replication";
        return {
          jobs: state.jobs.filter((j) => j.id !== jobId),
          replicas: reap
            ? state.replicas.filter((r) => r.jobId !== jobId || r.state === "failover")
            : state.replicas,
          revision: state.revision + 1,
        };
      });
      return Promise.resolve({ replicaDeleted: Boolean(opts?.deleteReplica), message: null });
    },

    markAllAlertsRead: () => {
      persistAllAlertsRead(handle.get().alerts);
      handle.set((state) => ({ alerts: state.alerts.map((a) => ({ ...a, read: true })) }));
      return Promise.resolve();
    },

    watchLog: () => () => undefined, // every run's log is in the store
    markAlertRead: (id) => {
      persistAlertRead(id);
      handle.set((state) => ({ alerts: state.alerts.map((a) => (a.id === id ? { ...a, read: true } : a)) }));
      return Promise.resolve();
    },

    dismissThreat: (id) => {
      handle.set((state) => ({
        threats: state.threats.map((t) => (t.id === id ? { ...t, status: "dismissed" } : t)),
        revision: state.revision + 1,
      }));
      return Promise.resolve();
    },

    /* --------------- hypervisor environment lifecycle --------------- */
    createEnvironment: (input) => {
      const hypervisor: Hypervisor =
        input.type === "hyperv" ? "hyperv" : input.type === "proxmox" ? "proxmox" : "vmware";
      const env: Environment = {
        id: uid("env"),
        name: input.name,
        type: input.type as EnvironmentType,
        hypervisor,
        version: hypervisor === "vmware" ? "vSphere 8.0" : "",
        endpoint: input.endpoint,
        port: input.port,
        protocol: input.type === "hyperv" ? (input.protocol ?? "https") : undefined,
        insecure: Boolean(input.insecure),
        connected: true,
        hostCount: 0,
        vmCount: 0,
      };
      handle.set((s) => ({ environments: [...s.environments, env], revision: s.revision + 1 }));
      return Promise.resolve(env);
    },

    // The demo has no server-wide VMware settings to hand environments back to.
    reloadEnvironments: () => Promise.resolve(),

    editEnvironment: (id, patch) => {
      // Credentials (username/password) aren't part of the domain model — the
      // sim has nowhere to hold them, same as the appliance never returning
      // them back over GET. Only name/endpoint/port/protocol/insecure are visibly
      // editable here.
      handle.set((s) => ({
        environments: s.environments.map((e) =>
          e.id === id
            ? {
                ...e,
                ...(patch.name !== undefined && { name: patch.name }),
                ...(patch.endpoint !== undefined && { endpoint: patch.endpoint }),
                ...(patch.port !== undefined && { port: patch.port }),
                ...(patch.protocol !== undefined && { protocol: patch.protocol }),
                ...(patch.insecure !== undefined && { insecure: patch.insecure }),
                ...(e.vsphere &&
                  (patch.vsphereApi !== undefined || patch.vddkLibrary !== undefined) && {
                    vsphere: simVsphereAccess(e.vsphere, patch),
                  }),
              }
            : e,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve();
    },

    deleteEnvironment: (id) => {
      const state = handle.get();
      const envVmIds = new Set(state.vms.filter((v) => v.environmentId === id).map((v) => v.id));
      const jobs: BlockingJobRef[] = state.jobs
        .filter((j) => j.type !== "backup-copy" && j.vmIds.some((vmId) => envVmIds.has(vmId)))
        .map((j) => ({ id: j.id, name: j.name }));
      const sessions = state.sessions.filter(
        (x) => (x.status === "running" || x.status === "queued") && x.vmResults.some((r) => envVmIds.has(r.vmId)),
      ).length;
      if (jobs.length > 0 || sessions > 0) {
        return Promise.resolve<EnvDeleteResult>({ ok: false, reason: "jobs", jobs, sessions });
      }
      const removedEnv = state.environments.find((e) => e.id === id);
      if (removedEnv) {
        for (const vm of state.vms) {
          if (vm.environmentId === id) removedVms.set(vm.id, { vm, platform: removedEnv.hypervisor });
        }
      }
      handle.set((s) => ({
        environments: s.environments.filter((e) => e.id !== id),
        hosts: s.hosts.filter((h) => h.environmentId !== id),
        vms: s.vms.filter((v) => v.environmentId !== id),
        // A point keeps the environment it came from, as the appliance's do.
        restorePoints: s.restorePoints.map((p) =>
          envVmIds.has(p.vmId) ? { ...p, environmentId: id, environmentName: removedEnv?.name ?? null } : p,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve<EnvDeleteResult>({ ok: true });
    },

    rescanEnvironment: (id) => {
      const env = handle.get().environments.find((e) => e.id === id);
      return Promise.resolve<RescanOutcome>(env ? { ok: true, vmCount: env.vmCount } : { ok: false, reason: null });
    },

    /* --------------------------- startRestore -------------------------- */
    startRestore: (input) => {
      const state = handle.get();
      const id = uid("restore");
      const label = `Restore · ${input.vmName} → ${input.destination === "original" ? "original location" : "new location"}`;
      const session: Session = {
        id,
        jobId: id,
        jobName: label,
        type: "restore",
        status: "running",
        backupType: "full",
        startedAt: nowIso(),
        finishedAt: null,
        durationSec: 0,
        progress: 0,
        processedGB: 0,
        transferredGB: 0,
        throughputMBps: 520,
        vmCount: 1,
        vmResults: [{ vmId: input.vmId, vmName: input.vmName, status: "running", processedGB: 0, transferredGB: 0, durationSec: 0 }],
        triggeredBy: "manual",
      };
      const logs: LogLine[] = [
        makeLog("info", `Mounting restore point ${input.restorePointId}…`),
        makeLog("info", "Registering VM from backup…"),
      ];
      if (input.destination === "new-location") {
        const target = input.targetHostId
          ? state.hosts.find((h) => h.id === input.targetHostId)?.name
          : undefined;
        logs.push(
          makeLog(
            "info",
            `Placing on ${target ?? "an automatically-selected host"}${input.datastore ? ` · datastore ${input.datastore}` : ""}…`,
          ),
        );
        if (input.datastoreMappings?.length) {
          // Named individually: which datastore each one lands on is the whole
          // point of the mapping, and a count would hide it.
          for (const mapping of input.datastoreMappings) {
            const target = state.hosts
              .flatMap((h) => hostDatastoreNames(h).map((name) => ({ id: `${h.environmentId}::datastore::${name}`, name })))
              .find((d) => d.id === mapping.target)?.name;
            logs.push(
              makeLog("info", `Placing disks from ${mapping.sourceDatastore} on ${target ?? mapping.target}…`),
            );
          }
        }
        if (input.networkMappings?.length) {
          const count = input.networkMappings.length;
          logs.push(makeLog("info", `Mapping ${count} network adapter${count === 1 ? "" : "s"}…`));
        }
        if (input.preserveMacAddresses)
          logs.push(makeLog("info", "Giving the network adapters the MAC addresses the restore point records…"));
        if (input.connectNics === false) logs.push(makeLog("info", "Leaving the network adapters disconnected…"));
        if (input.powerOn) logs.push(makeLog("info", "Will power on once the restore completes…"));
      }
      handle.set({ sessions: [session, ...state.sessions], liveLogs: { ...state.liveLogs, [id]: logs }, revision: state.revision + 1 });
      return Promise.resolve(id);
    },

    /* --------------------- restore placement options --------------------- */
    getRestorePlacementOptions: (restorePointId) => {
      const state = handle.get();
      const point = state.restorePoints.find((p) => p.id === restorePointId);
      const removed = point ? removedVms.get(point.vmId) : undefined;
      const vm = point ? (state.vms.find((v) => v.id === point.vmId) ?? removed?.vm) : undefined;
      const platform = vm
        ? (state.environments.find((e) => e.id === vm.environmentId)?.hypervisor ?? removed?.platform)
        : undefined;
      const recording = point ? pointRecording(point, platform) : { platform, records: false };
      const sourceNics = vm ? vmSourceNics(vm, recording) : [];
      const macProblem = point ? preserveMacProblem(point, recording) : "No restore point";
      const originalDatastore = vm ? vmOriginalDatastore(vm) : null;
      const originalHost = vm ? (state.hosts.find((h) => h.id === vm.hostId)?.name ?? null) : null;

      // Networks come from the hosts that expose them, so the wizard can narrow
      // the list to the chosen target host. An environment with no discovered
      // hosts still offers its catalog, scoped to nothing in particular.
      const networkMap = new Map<string, RestoreNetworkOption>();
      for (const host of state.hosts) {
        for (const name of hostNetworkNames(host)) {
          const id = `${host.environmentId}::network::${name}`;
          const entry = networkMap.get(id) ?? { id, environmentId: host.environmentId, name, hostIds: [] };
          entry.hostIds.push(host.id);
          networkMap.set(id, entry);
        }
      }
      for (const env of state.environments) {
        if (state.hosts.some((h) => h.environmentId === env.id)) continue;
        for (const name of envNetworks(env.id)) {
          const id = `${env.id}::network::${name}`;
          networkMap.set(id, { id, environmentId: env.id, name, hostIds: [] });
        }
      }
      const networks: RestoreNetworkOption[] = Array.from(networkMap.values());

      const datastoreMap = new Map<string, RestoreDatastoreOption>();
      for (const host of state.hosts) {
        for (const name of hostDatastoreNames(host)) {
          const id = `${host.environmentId}::datastore::${name}`;
          const entry =
            datastoreMap.get(id) ??
            (() => {
              // No real datastore telemetry in the demo world — fabricate a
              // stable capacity/free split per datastore so the placement UI
              // has something plausible (and occasionally low-space) to show.
              const capacityBytes = Math.round((2 + seededRandom(hashId(id))() * 6) * 1024 ** 4);
              const freeBytes = Math.round(capacityBytes * (0.1 + seededRandom(hashId(`${id}-free`))() * 0.6));
              return { id, environmentId: host.environmentId, name, hostIds: [], capacityBytes, freeBytes };
            })();
          entry.hostIds.push(host.id);
          datastoreMap.set(id, entry);
        }
      }

      // Mirrors `_build_restore_existing_vms` on the appliance, which lists
      // every VM resource in the inventory unfiltered — including the source
      // VM itself, since a same-named copy back into its own environment
      // collides with it too.
      const existingVms: RestoreExistingVmOption[] = state.vms.map((v) => ({
        id: v.id,
        environmentId: v.environmentId,
        name: v.name,
      }));

      // The demo world has no appliance to resolve "Automatic" for it, so the
      // wizard falls back to its own rule (source host, else the environment's
      // first) — exactly what it does against a real target environment that
      // isn't the restore point's own.
      const sourceDisks = vm ? vmSourceDisks(vm) : [];
      return Promise.resolve({
        sourceNics,
        sourceDisks,
        datastores: Array.from(datastoreMap.values()),
        networks,
        existingVms,
        hosts: state.hosts.map((h) => ({ id: h.id, environmentId: h.environmentId, name: h.name })),
        originalDatastore,
        originalHost,
        defaultHostId: vm?.hostId ?? null,
        defaultDatastoreId: null,
        defaultEnvironmentId: vm?.environmentId ?? null,
        // No appliance to resolve a default target, so the wizard pairs by name
        // and lets the operator finish it — same as any other target
        // environment that isn't the restore point's own.
        defaultDatastoreMappings: [],
        preserveMac: { available: macProblem === null, reason: macProblem, default: false },
        // Mirrors `_restore_target_kind_matches`: the environments of the
        // point's own platform; for a point whose platform is unknown, any
        // but Hyper-V, whose restore needs a Hyper-V manifest.
        targetEnvironmentIds: state.environments
          .filter((e) => (platform ? e.hypervisor === platform : e.hypervisor !== "hyperv"))
          .map((e) => e.id),
        // Some recent Windows points of vSphere VMs record a vTPM.
        tpmEnabled:
          platform === "vmware" && recording.records
            ? vm?.osFamily === "windows" && hashId(vm.id) % 3 === 0
            : null,
      });
    },

    /* --------------------- repository lifecycle --------------------- */
    editRepository: (id, patch) => {
      const before = handle.get().repositories.find((r) => r.id === id);
      if (!before) {
        return Promise.resolve<RepositoryWriteResult>({
          ok: false,
          message: "Repository not found",
          checks: [],
        });
      }
      // Mirrors the appliance's refusal: Object Lock exists only where the
      // backend has the concept, so the demo world rejects it in the same
      // place rather than silently accepting a setting that means nothing.
      if (patch.immutability && !before.supportsImmutability) {
        return Promise.resolve<RepositoryWriteResult>({
          ok: false,
          message: "Immutability is only available for S3 repositories",
          checks: [],
        });
      }
      const updated: Repository = {
        ...before,
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.capacityGB !== undefined && { capacityGB: patch.capacityGB }),
        ...(patch.compression !== undefined && { compression: patch.compression }),
        ...(patch.ioThrottleMBps !== undefined && { ioThrottleMBps: patch.ioThrottleMBps }),
        ...(patch.maxConcurrentTasks !== undefined && { maxConcurrentTasks: patch.maxConcurrentTasks }),
        ...(patch.share !== undefined && {
          share: {
            server: patch.share.server,
            share: patch.share.share,
            username: patch.share.username,
            hostUsername: before.share?.hostUsername ?? null,
          },
        }),
        ...(patch.maintenanceMode !== undefined && { maintenanceMode: patch.maintenanceMode }),
        ...(patch.immutability !== undefined && { immutability: patch.immutability }),
        ...(patch.s3 !== undefined &&
          before.s3 && {
            s3: {
              ...before.s3,
              endpointUrl: patch.s3.endpointUrl ?? before.s3.endpointUrl,
              pathStyle: patch.s3.pathStyle ?? before.s3.pathStyle,
              accessKeyMasked: patch.s3.accessKey ? simMaskedKey(patch.s3.accessKey) : before.s3.accessKeyMasked,
            },
            s3HasKeys: true,
          }),
      };
      if (patch.hostAccount !== undefined) {
        // The appliance's own refusals of a host account (apply_host_account).
        const hostRefusal = !updated.share || updated.shared
          ? "Only an SMB repository on another server has a host account"
          : patch.hostAccount.username && !updated.share.username
            ? "A host account needs the repository's own account: give username and password too"
            : null;
        if (hostRefusal) return Promise.resolve<RepositoryWriteResult>({ ok: false, message: hostRefusal, checks: [] });
        updated.share = { ...updated.share!, hostUsername: patch.hostAccount.username };
      }
      const wasLocked = Boolean(before.sessionLock?.enabled);
      let points = handle.get().restorePoints;
      if (updated.share && !updated.shared) {
        if (!wasLocked && updated.share.hostUsername) points = simLockStoredSessions(points, id);
        updated.sessionLock = simSessionLock(updated, points);
      }
      handle.set((state) => ({
        repositories: state.repositories.map((r) => (r.id === id ? updated : r)),
        restorePoints: points,
        revision: state.revision + 1,
      }));
      return Promise.resolve<RepositoryWriteResult>({
        ok: true,
        repository: updated,
        immutabilityEffect:
          patch.immutability === undefined
            ? null
            : simImmutabilityEffect(handle.get(), id, {
                previous: before.immutability ?? { mode: "none", retentionDays: 0 },
                current: patch.immutability,
              }),
      });
    },

    deleteRestorePoint: (chainId, segmentId, force) => {
      const state = handle.get();
      // A chain is a (job, VM, repository) triple, so every point in it shares
      // one VM and one repository. A chain can hold several full-backup
      // segments; `segmentId`, when given, scopes the delete to just one.
      const chainPoints = state.restorePoints.filter((p) => p.chainId === chainId);
      if (chainPoints.length === 0) return Promise.resolve<RestorePointDeleteResult>({ ok: false, reason: "not-found" });
      const { vmId, repositoryId } = chainPoints[0];
      const targetPoints =
        segmentId === undefined
          ? chainPoints
          : (segmentChainPoints(chainPoints).find((seg) => seg.id === segmentId)?.points ?? []);
      if (targetPoints.length === 0) return Promise.resolve<RestorePointDeleteResult>({ ok: false, reason: "not-found" });
      if (!force && targetPoints.some((p) => p.gfsProtected))
        return Promise.resolve<RestorePointDeleteResult>({ ok: false, reason: "gfs-protected" });
      const away = awayReason(repositoryId);
      if (away && !force) {
        return Promise.resolve<RestorePointDeleteResult>({
          ok: false,
          reason: "disk-away",
          message: `${away}. To remove the restore points from the catalog alone, delete them with --force`,
        });
      }
      const removeIds = new Set(targetPoints.map((p) => p.id));
      const freedGB = targetPoints.reduce((a, p) => a + p.sizeGB, 0);
      handle.set((s) => {
        const restorePoints = s.restorePoints.filter((p) => !removeIds.has(p.id));
        // Re-derive the VM's denormalized backup summary from what's left, so the
        // count / protection never outlive the points behind them.
        const remaining = restorePoints.filter((p) => p.vmId === vmId);
        const count = remaining.length;
        let lastBackupAt: string | null = null;
        for (const p of remaining)
          if (lastBackupAt === null || p.createdAt > lastBackupAt) lastBackupAt = p.createdAt;
        return {
          restorePoints,
          repositories: s.repositories.map((r) =>
            r.id === repositoryId ? { ...r, usedGB: Math.max(0, r.usedGB - freedGB) } : r,
          ),
          vms: s.vms.map((v) =>
            v.id === vmId
              ? {
                  ...v,
                  restorePointCount: count,
                  lastBackupAt,
                  protection: count === 0 ? "unprotected" : v.protection,
                }
              : v,
          ),
          revision: s.revision + 1,
        };
      });
      return Promise.resolve<RestorePointDeleteResult>(
        away
          ? {
              ok: true,
              kept: {
                message: `Catalog entry removed; the data of these backups could not be deleted. ${away}`,
                recycleBin: false,
              },
            }
          : { ok: true },
      );
    },

    /* ------------------------- runSyntheticFull ------------------------ */
    /* The demo world has no repository to merge in, so this stages the run the
     * appliance would produce and lets the ordinary tick loop finish it — the
     * session settles like any other backup, and its completion writes a FULL
     * restore point flagged `synthetic` (see the tick's point-creation above).
     *
     * It refuses through the SAME rules the live driver's appliance applies
     * (@/lib/synthetic-full), so a chain that could not be merged against a
     * real appliance cannot be merged here either — a demo that accepted what
     * production refuses would be worse than no demo. */
    /* Retention, by the appliance's rule (apply_retention_to_chain): a
     * full-plus-incrementals segment goes only when every point in it has
     * expired and none is kept by GFS; under a GFS-kept full, its expired
     * incrementals may go alone. The demo has no Object Lock to hold anything. */
    runRetention: (jobId, dryRun) => {
      const state = handle.get();
      const job = state.jobs.find((j) => j.id === jobId);
      if (!job) return Promise.resolve(retentionRefused(jobId, dryRun, "Job not found"));
      if (job.type !== "backup") {
        return Promise.resolve(retentionRefused(jobId, dryRun, "Retention applies to backup jobs"));
      }
      const cutoff = Date.now() - job.retention.keepDays * 86_400_000;
      const expired = (point: RestorePoint) => new Date(point.createdAt).getTime() < cutoff;
      const chains = new Map<string, RestorePoint[]>();
      for (const point of state.restorePoints) {
        if (point.jobId !== jobId) continue;
        const key = `${point.vmId}::${point.repositoryId}`;
        chains.set(key, [...(chains.get(key) ?? []), point]);
      }
      const minFulls = job.retention.minFulls ?? 0;
      const reports: RetentionChainReport[] = [...chains.values()].map((points) => {
        const away = awayReason(points[0].repositoryId);
        const removed: string[] = [];
        const keptMinFulls: string[] = [];
        const segments = away ? [] : segmentChainPoints(points);
        const floor = new Set(
          (minFulls > 0 ? segments.slice(-minFulls) : []).flatMap((segment) => segment.points.map((point) => point.id)),
        );
        for (const segment of segments) {
          const all = segment.points;
          const incrementals = all.filter((point) => point.type !== "full");
          if (segment.full?.gfsProtected) {
            if (incrementals.length && incrementals.every((point) => expired(point) && !point.gfsProtected)) {
              removed.push(...incrementals.map((point) => point.id));
            }
          } else if (all.every(expired) && !all.some((point) => point.gfsProtected)) {
            removed.push(...all.map((point) => point.id));
          }
        }
        keptMinFulls.push(...removed.filter((id) => floor.has(id)));
        const kept = new Set(keptMinFulls);
        removed.splice(0, removed.length, ...removed.filter((id) => !kept.has(id)));
        const first = points[0];
        return {
          vmId: first.vmId,
          vmName: first.vmName || null,
          repositoryId: first.repositoryId || null,
          repositoryName: state.repositories.find((r) => r.id === first.repositoryId)?.name ?? null,
          points: points.length,
          removed,
          held: [],
          failed: [],
          keptForChain: [],
          skippedReason: away,
          keptMinFulls,
          clockBlocked: null,
        };
      });
      const removedIds = new Set(reports.flatMap((report) => report.removed));
      if (!dryRun && removedIds.size > 0) {
        handle.set((s) => ({
          restorePoints: s.restorePoints.filter((point) => !removedIds.has(point.id)),
          revision: s.revision + 1,
        }));
      }
      return Promise.resolve<RetentionRunResult>({
        ok: true,
        jobId,
        jobName: job.name,
        dryRun,
        retentionDays: job.retention.keepDays,
        retentionMinFulls: minFulls,
        clockBlocked: null,
        summary: {
          chains: reports.length,
          points: reports.reduce((sum, report) => sum + report.points, 0),
          removed: removedIds.size,
          held: 0,
          failed: 0,
          skipped: reports.filter((report) => report.skippedReason).length,
          keptMinFulls: reports.reduce((sum, report) => sum + report.keptMinFulls.length, 0),
        },
        chains: reports,
        ranAt: nowIso(),
      });
    },

    runSyntheticFull: ({ jobId, vmId, targetRepositoryId }) => {
      const state = handle.get();
      const job = state.jobs.find((j) => j.id === jobId);
      if (!job) {
        return Promise.resolve<SyntheticFullStartResult>({
          ok: false,
          message: syntheticFullRefusalMessage({ code: "no-job" }),
        });
      }
      const chain = resolveSyntheticFullChain(vmId, jobId, state);
      const refusal = validateSyntheticFull(chain, state, targetRepositoryId);
      if (refusal || !chain) {
        return Promise.resolve<SyntheticFullStartResult>({
          ok: false,
          message: syntheticFullRefusalMessage(refusal ?? { code: "no-chain" }),
        });
      }

      const id = uid("sess");
      // Per-job, not per-VM: the appliance resolves EVERY VM the job covers to
      // a synthetic full, and the demo has to show the same blast radius or
      // the dialog's warning would read as a lie here.
      const scope = job.vmIds.slice(0, Math.min(job.vmIds.length, 10));
      const session: Session = {
        id,
        jobId: job.id,
        jobName: job.name,
        type: "backup",
        status: "running",
        backupType: "full",
        synthetic: true,
        startedAt: nowIso(),
        finishedAt: null,
        durationSec: 0,
        progress: 0,
        processedGB: 0,
        transferredGB: 0,
        // A merge is repository-to-repository: no guest read, no network hop,
        // so it runs at storage speed rather than a backup's wire speed.
        throughputMBps: 1100,
        vmCount: scope.length,
        vmResults: scope.map((scopedVmId, idx) => {
          const vm = state.vms.find((v) => v.id === scopedVmId);
          return {
            vmId: scopedVmId,
            vmName: vm?.name ?? scopedVmId,
            status: idx === 0 ? ("running" as const) : ("pending" as const),
            processedGB: 0,
            transferredGB: 0,
            durationSec: 0,
          };
        }),
        triggeredBy: "manual",
      };

      handle.set({
        sessions: [session, ...state.sessions],
        jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, state: "running", lastStatus: "running" } : j)),
        liveLogs: {
          ...state.liveLogs,
          [id]: [
            makeLog("info", `Synthetic full of ${chain.vmName} — merging ${chain.points.length} restore point(s)`, chain.vmName),
            makeLog(
              "info",
              `Reading the full backup of ${formatDateTime(chain.full?.createdAt ?? chain.points[0].createdAt)} and ${chain.incrementals.length} incremental(s)`,
              chain.vmName,
            ),
            makeLog("info", "No data is read from the source host", chain.vmName),
          ],
        },
        revision: state.revision + 1,
      });
      return Promise.resolve<SyntheticFullStartResult>({ ok: true, sessionId: id, sessionIds: [id] });
    },

    /* The demo world has no artifacts to re-read, so this stages the run the
     * appliance would produce — a verify session per chain, settling clean a
     * few seconds later — rather than resolving into nothing. What it cannot
     * do is FIND corruption: every simulated verification passes. */
    verifyBackups: (chainIds, opts) => {
      const state = handle.get();
      const quick = new Map<string, ReturnType<typeof simQuickVerify>>();
      const seconds = opts?.quick ? 2 : 4;
      const sessionIds: string[] = [];
      const sessions: Session[] = [];
      const logs: Record<string, LogLine[]> = {};
      for (const chainId of chainIds) {
        const points = state.restorePoints.filter((p) => p.chainId === chainId);
        if (points.length === 0) continue;
        const id = uid("sess");
        sessionIds.push(id);
        const vmName = points[0].vmName;
        sessions.push({
          id,
          jobId: points[0].jobId,
          jobName: verifyRunName(vmName),
          type: "verify",
          status: "running",
          backupType: "full",
          startedAt: nowIso(),
          finishedAt: null,
          durationSec: 0,
          progress: 0,
          processedGB: 0,
          transferredGB: 0,
          throughputMBps: 0,
          vmCount: 1,
          vmResults: [
            { vmId: points[0].vmId, vmName, status: "running", processedGB: 0, transferredGB: 0, durationSec: 0 },
          ],
          triggeredBy: "manual",
        });
        logs[id] = [
          makeLog(
            "info",
            opts?.quick
              ? `Started quick check of ${points.length} restore point(s) of ${vmName}`
              : `Verifying ${points.length} restore point(s) of ${vmName}`,
            vmName,
          ),
        ];
        if (opts?.quick) quick.set(id, simQuickVerify(points, state.repositories));
      }
      if (sessionIds.length === 0) {
        return Promise.resolve<VerifyBackupResult>({ ok: false, message: "No stored backups to verify" });
      }
      handle.set((s) => ({
        sessions: [...sessions, ...s.sessions],
        liveLogs: { ...s.liveLogs, ...logs },
        revision: s.revision + 1,
      }));
      const done = new Set(sessionIds);
      setTimeout(() => {
        // Guarded against a mode switch, same as the simulated repository scan.
        if (intervalId === null) return;
        handle.set((s) => ({
          sessions: s.sessions.map((session) =>
            done.has(session.id)
              ? {
                  ...session,
                  status: "success" as const,
                  progress: 100,
                  finishedAt: nowIso(),
                  durationSec: seconds,
                  vmResults: session.vmResults.map((r) => ({ ...r, status: "success" as const, durationSec: seconds })),
                  quickVerify: quick.get(session.id)?.report,
                  outcome: quick.get(session.id)?.outcome,
                }
              : session,
          ),
          liveLogs: Object.fromEntries(
            Object.entries(s.liveLogs).map(([id, lines]) =>
              done.has(id)
                ? [id, [...lines, makeLog("success", quick.get(id)?.outcome ?? "All artifacts verified")]]
                : [id, lines],
            ),
          ),
          revision: s.revision + 1,
        }));
      }, seconds * 1000);
      return Promise.resolve<VerifyBackupResult>({ ok: true, sessionIds });
    },

    createRepository: (input) => {
      const id = uid("repo");
      const mountedByServer = input.type === "smb" && !input.path;
      const repo: Repository = {
        id,
        name: input.name,
        type: input.type,
        path: mountedByServer ? `/run/altastor-backup-mounts/${id}` : input.path,
        mountedByServer,
        capacityGB: input.capacityGB,
        usedGB: 0,
        dedupRatio: 1,
        status: "healthy",
        usageTrend: Array.from({ length: 14 }, () => 0),
        integrityStatus: "never",
        lastScanAt: null,
        // Read back the way the appliance reports it, so the demo world's
        // repository card carries the same lock badge a real one does.
        supportsImmutability: input.type === "object-lock-s3",
        immutability:
          input.type === "object-lock-s3"
            ? (input.s3?.immutability ?? { mode: "none", retentionDays: 0 })
            : null,
        ...(input.s3 && {
          s3: {
            bucket: input.s3.bucket,
            prefix: input.s3.prefix ?? "",
            region: input.s3.region ?? "",
            endpointUrl: input.s3.endpointUrl ?? "",
            accessKeyMasked: simMaskedKey(input.s3.accessKey ?? ""),
            pathStyle: Boolean(input.s3.endpointUrl),
            verifyTls: input.s3.verifyTls ?? true,
          },
          s3HasKeys: true,
        }),
        // A new local repository is shared right away, as on the appliance.
        share:
          input.type === "smb" && input.share
            ? {
                server: input.share.server,
                share: input.share.share,
                username: input.share.username,
                hostUsername: input.hostAccount?.username ?? null,
              }
            : input.type === "local"
              ? simShare()
              : null,
        shared: input.type === "local",
      };
      repo.sessionLock = simSessionLock(repo, []);
      handle.set((s) => ({
        repositories: [...s.repositories, repo],
        revision: s.revision + 1,
      }));
      return Promise.resolve<RepositoryWriteResult>({
        ok: true,
        repository: repo,
        immutabilityEffect: repo.immutability
          ? simImmutabilityEffect(handle.get(), repo.id, {
              previous: { mode: "none", retentionDays: 0 },
              current: repo.immutability,
            })
          : null,
      });
    },

    setDefaultRepository: (id) => {
      if (!handle.get().repositories.some((r) => r.id === id)) {
        return Promise.resolve({ ok: false, message: "Repository not found" } as const);
      }
      handle.set((s) => ({
        repositories: s.repositories.map((r) => ({ ...r, isDefault: r.id === id })),
        revision: s.revision + 1,
      }));
      return Promise.resolve({ ok: true } as const);
    },

    // The folder on the disk mounted now is empty: none of the points is on it.
    takeRepositoryDisk: (id) => {
      const repo = handle.get().repositories.find((r) => r.id === id);
      if (!repo) return Promise.resolve({ ok: false, message: "Repository not found" } as const);
      const missing = handle.get().restorePoints.filter((p) => p.repositoryId === id).length;
      handle.set((s) => ({
        repositories: s.repositories.map((r) =>
          r.id === id ? { ...r, status: "healthy", unavailableReason: null, capacityGB: 8192, usedGB: 0 } : r,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve({
        ok: true,
        warnings: missing
          ? [
              `${missing} restore point(s) of repository ${repo.name} are not on this disk and are marked missing. ` +
                "The next backup of their VMs is a full one",
            ]
          : [],
      });
    },

    setRepositoryShared: (id, shared) => {
      const before = handle.get().repositories.find((r) => r.id === id);
      if (!before || before.type !== "local") {
        return Promise.resolve<RepositoryWriteResult>({
          ok: false,
          message: "Only a local repository is shared from this backup server",
          checks: [],
        });
      }
      const repository: Repository = { ...before, shared, share: shared ? (before.share ?? simShare()) : null };
      handle.set((s) => ({
        repositories: s.repositories.map((r) => (r.id === id ? repository : r)),
        revision: s.revision + 1,
      }));
      return Promise.resolve<RepositoryWriteResult>({ ok: true, repository, immutabilityEffect: null });
    },

    setRepositoryShareProtected: (id, protectedShare) => {
      const state = handle.get();
      const before = state.repositories.find((r) => r.id === id);
      if (!before || before.type !== "local" || !before.shared) {
        return Promise.resolve<ShareProtectionResult>({
          ok: false,
          message: `${before?.name ?? "The repository"} is not shared; share it first`,
          checks: [],
        });
      }
      const points = protectedShare ? simLockStoredSessions(state.restorePoints, id) : state.restorePoints;
      const repository: Repository = { ...before, sessionLock: simSessionLock(before, points, protectedShare) };
      handle.set((s) => ({
        repositories: s.repositories.map((r) => (r.id === id ? repository : r)),
        restorePoints: points,
        revision: s.revision + 1,
      }));
      const account = before.share?.username ?? "its account";
      return Promise.resolve<ShareProtectionResult>(
        protectedShare
          ? {
              ok: true,
              repository,
              message: `The share is protected: ${account} keeps Read on every backup in it, may write only into the session of a running backup, and each session is locked once its backup is written.`,
              warnings: [],
            }
          : {
              ok: true,
              repository,
              message: null,
              warnings: [
                `The sessions of ${before.name} are no longer protected: the hosts open the share as ${account}, which may change and delete every backup in it.`,
              ],
            },
      );
    },

    deleteRepository: (id) => {
      const state = handle.get();
      const points = state.restorePoints.filter((p) => p.repositoryId === id);
      const jobs: BlockingJobRef[] = state.jobs
        .filter((j) => jobRepositoryIds(j).includes(id))
        .map((j) => ({ id: j.id, name: j.name }));
      if (jobs.length > 0) return Promise.resolve<RepoDeleteResult>({ ok: false, reason: "jobs", jobs });
      const removedVmIds = new Set(points.map((p) => p.vmId));
      handle.set((s) => ({
        repositories: s.repositories.filter((r) => r.id !== id),
        restorePoints: s.restorePoints.filter((p) => p.repositoryId !== id),
        vms: s.vms.map((v) =>
          removedVmIds.has(v.id)
            ? { ...v, restorePointCount: Math.max(0, v.restorePointCount - points.filter((p) => p.vmId === v.id).length) }
            : v,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve<RepoDeleteResult>({ ok: true });
    },

    // The demo world has lost nothing: a rebuild finds every session registered already
    rebuildRepository: (id, input) => {
      const state = handle.get();
      const sessions = state.restorePoints.filter((point) => point.repositoryId === id).length;
      const used = input.configBackupPassword ? simConfigBackups.find(id, input.configBackup) : undefined;
      return Promise.resolve({
        ok: true,
        report: {
          dryRun: input.dryRun,
          sessionId: null,
          sessionsFound: sessions,
          alreadyRegistered: sessions,
          points: 0,
          fromConfigBackup: 0,
          missing: 0,
          chainBroken: 0,
          chains: 0,
          orphan: 0,
          foreign: 0,
          unreadable: 0,
          jobs: [],
          inventories: [],
          chainsWithoutKeys: [],
          brokenLinks: [],
          skipped: [],
          foreignServers: [],
          unusedConfigBackups: used ? 0 : simConfigBackups.list(id).copies.filter((c) => c.thisServer).length,
          usedConfigBackup: used ?? null,
          jobDefinitionsAt: null,
          gfsRestored: 0,
          binRestored: 0,
          repositorySettings: [],
          inventoryBackups: null,
        },
      });
    },

    addBackupKeys: () =>
      Promise.resolve({ ok: true, report: { restorePoints: 0, alreadyKeyed: 0, keyed: 0, unmatched: 0, unreadable: 0 } }),

    rescanRepository: (id) => {
      const away = awayReason(id);
      if (away) return Promise.resolve({ ok: false, message: away });
      handle.set((state) => ({
        repositories: state.repositories.map((r) =>
          r.id === id ? { ...r, integrityStatus: "scanning", lastScanAt: nowIso() } : r,
        ),
        revision: state.revision + 1,
      }));
      // Settle the scan a couple of seconds later, guarded against a mode switch.
      return new Promise((resolve) => {
        setTimeout(() => {
          if (intervalId === null) return resolve({ ok: false, message: "world not started" });
          const manifests = storePendingManifests(id);
          handle.set((state) => ({
            repositories: state.repositories.map((r) => {
              if (r.id !== id) return r;
              const frag = Math.max(0, Math.round((r.fragmentationPct ?? 8) * 0.7));
              return {
                ...r,
                fragmentationPct: frag,
                integrityStatus: frag > 25 ? "issues" : "verified",
                lastScanAt: nowIso(),
              };
            }),
            revision: state.revision + 1,
          }));
          resolve({ ok: true, report: { manifests, sessionsNotInCatalog: 0, warnings: [] } });
        }, 2500);
      });
    },

    /* --------------------- configuration backups ----------------------- */
    listConfigBackups: (id) => Promise.resolve({ ok: true, value: simConfigBackups.list(id) }),

    /* The demo's inventory backups (src/mock/inventoryBackups.ts). */
    listInventoryBackups: (filter) => Promise.resolve({ ok: true, value: simInventoryBackups.list(filter) }),
    verifyInventoryBackup: (ref, password) => Promise.resolve(simInventoryBackups.verify(ref, password)),
    listInventoryBackupFiles: (ref, password) => Promise.resolve(simInventoryBackups.files(ref, password)),
    extractInventoryBackup: (ref, password, paths) => Promise.resolve(simInventoryBackups.extract(ref, password, paths)),
    diffInventoryBackup: (ref, password, other, paths) =>
      Promise.resolve(simInventoryBackups.diff(ref, password, other, paths)),
    inventoryBackupGuide: (ref, password, ask) => Promise.resolve(simInventoryBackups.guide(ref, password, ask)),
    storeConfigBackup: (id) => {
      const state = handle.get();
      const repository = state.repositories.find((r) => r.id === id);
      if (!repository) return Promise.resolve({ ok: false, message: "Repository not found", code: "not_found" });
      const value = simConfigBackups.store(repository, simCatalogCounts(state));
      handle.set((s) => ({ revision: s.revision + 1 }));
      return new Promise((resolve) => setTimeout(() => resolve({ ok: true, value }), 800));
    },
    restoreConfigBackup: (id, _password, choice) => {
      const value = simConfigBackups.restore(id, choice);
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve(
              value
                ? { ok: true, value }
                : { ok: false, message: "The repository holds no such configuration backup", code: "config_backup_not_found" },
            ),
          800,
        ),
      );
    },

    setRepositoryMaintenance: (id, maintenance) => {
      handle.set((state) => ({
        repositories: state.repositories.map((r) => (r.id === id ? { ...r, maintenanceMode: maintenance } : r)),
        revision: state.revision + 1,
      }));
      return Promise.resolve();
    },

    // Sim has no appliance to actually dial out to, so this only replays the
    // same format checks the real backend runs before it ever reaches the
    // network — bucket/region present, endpoint a valid http(s) URL — then
    // resolves as reachable. It cannot simulate a real DNS/credential failure.
    /* No share to reach: the demo world says what it would check. */
    testSmbConnection: (input) => {
      const host = input.hostAccount?.username;
      const unc = `\\\\${input.share.server}\\${input.share.share}`;
      const mounted = `${unc} was mounted with this account, written to and unmounted again`;
      const checks: S3ConnectionCheck[] = [
        { name: "mounted", status: "ok", message: input.path ? `${input.path} is the share ${unc}` : mounted },
      ];
      if (host) {
        checks.push({
          name: "session_lock",
          status: "ok",
          message: `A probe session was opened for ${host}, written by it, locked and refused every change it then tried`,
        });
      }
      return Promise.resolve({ ok: true, message: input.path ? "SMB folder and share match" : mounted, checks });
    },

    testS3Connection: (config) => {
      const checks: { name: string; status: "ok" | "failed" | "skipped"; message?: string }[] = [];
      const bucket = config.bucket.trim();
      if (!bucket) {
        return Promise.resolve({
          ok: false,
          message: "S3 bucket is missing",
          checks: [{ name: "bucket", status: "failed" }],
        });
      }
      checks.push({ name: "bucket", status: "ok", message: bucket });

      const region = config.region?.trim();
      if (!region) {
        checks.push({ name: "region", status: "failed" });
        return Promise.resolve({ ok: false, message: "S3 region is missing", checks });
      }
      checks.push({ name: "region", status: "ok", message: region });

      const endpointUrl = config.endpointUrl?.trim();
      if (endpointUrl) {
        let validEndpoint = false;
        try {
          const parsed = new URL(endpointUrl);
          validEndpoint = parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          validEndpoint = false;
        }
        if (!validEndpoint) {
          checks.push({ name: "endpoint_url", status: "failed" });
          return Promise.resolve({ ok: false, message: "S3 endpoint URL is invalid", checks });
        }
        checks.push({ name: "endpoint_url", status: "ok", message: endpointUrl });
      }

      checks.push({ name: "connectivity", status: "ok", message: "Bucket/prefix access validated (simulated)" });

      // The demo bucket always supports Object Lock; the point of running the
      // check here is that the dialog's result panel looks the same in both
      // worlds, not that anything is really probed.
      const lock = config.immutability;
      let message = "S3 connection succeeded";
      if (lock && lock.mode !== "none") {
        checks.push({
          name: "immutability_mode",
          status: "ok",
          message: `${lock.mode} is available on this bucket (simulated)`,
        });
        checks.push({
          name: "retention_period",
          status: "ok",
          message: `${lock.retentionDays} day(s) requested (simulated)`,
        });
        message = `S3 repository is validated for immutable backups: ${lock.mode} for ${lock.retentionDays} day(s)`;
      }

      return new Promise((resolve) => setTimeout(() => resolve({ ok: true, message, checks }), 600));
    },

    /* ------------------- repository validation / Object Lock ------------- */
    /* Nothing to dial out to here, so these replay the SHAPE of the appliance's
     * answers — the same checks by name, the same verdict fields — so the panel
     * that renders them looks and behaves the same in both worlds. What they
     * cannot do is find a real problem: every simulated validation passes. */
    verifyRepository: (id) => {
      const repo = handle.get().repositories.find((r) => r.id === id);
      if (!repo) {
        return Promise.resolve<RepositoryValidationResult>({
          ok: false,
          message: "Repository not found",
          checks: [],
        });
      }
      const away = awayReason(id);
      if (away) return Promise.resolve<RepositoryValidationResult>({ ok: false, message: away, checks: [] });
      const manifests = storePendingManifests(id);
      const lock = repo.immutability;
      const locked = Boolean(lock && lock.mode !== "none" && lock.retentionDays > 0);
      const checks: S3ConnectionCheck[] = [
        { name: "connectivity", status: "ok", message: `${repo.path} is reachable (simulated)` },
      ];
      if (repo.supportsImmutability) {
        checks.push(
          locked
            ? {
                name: "immutability",
                status: "ok",
                message: `${lock!.mode} for ${lock!.retentionDays} day(s) (simulated)`,
              }
            : {
                name: "immutability",
                status: "skipped",
                message:
                  "Repository immutability is disabled; backups are written without Object Lock retention",
              },
        );
      }
      checks.push({
        name: "block_consistency",
        status: "ok",
        message: "All stored backups are consistent (simulated)",
      });
      handle.set((state) => ({
        repositories: state.repositories.map((r) =>
          r.id === id ? { ...r, integrityStatus: "verified" as const, lastScanAt: nowIso() } : r,
        ),
        revision: state.revision + 1,
      }));
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: true,
              message: `Repository is available; immutability: ${
                locked ? `${lock!.mode} for ${lock!.retentionDays} day(s)` : "disabled, backups stay deletable"
              }`,
              checks,
              manifests,
              warnings: simConfigBackups.sharedWarnings(id),
            }),
          700,
        ),
      );
    },

    verifyRepositoryImmutability: (id) => {
      const state = handle.get();
      const repo = state.repositories.find((r) => r.id === id);
      if (!repo || !repo.supportsImmutability) {
        return Promise.resolve<RepositoryValidationResult>({
          ok: false,
          message: "Immutability is only available for S3 repositories",
          checks: [],
        });
      }
      const lock = repo.immutability ?? { mode: "none" as const, retentionDays: 0 };
      const locked = lock.mode !== "none" && lock.retentionDays > 0;
      const checks: S3ConnectionCheck[] = [
        { name: "object_lock", status: "ok", message: "Object Lock is enabled, up to 'compliance' mode (simulated)" },
        { name: "versioning", status: "ok", message: "Bucket versioning confirmed by behaviour (simulated)" },
      ];
      if (locked) {
        checks.push(
          { name: "immutability_mode", status: "ok", message: `${lock.mode} is available on this bucket` },
          { name: "retention_period", status: "ok", message: `${lock.retentionDays} day(s) requested` },
          { name: "write_retention", status: "ok", message: `A test backup was written under ${lock.mode} Object Lock retention` },
          { name: "worm_enforcement", status: "ok", message: "Deleting the locked test backup was refused by the storage" },
        );
      } else {
        checks.push({
          name: "immutability_mode",
          status: "skipped",
          message: "Repository immutability is disabled; the bucket would support it if it is enabled",
        });
      }
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: true,
              message: locked
                ? `Repository is validated for immutable backups: ${lock.mode} for ${lock.retentionDays} day(s)`
                : "Bucket supports immutable backups; repository immutability is currently disabled",
              checks,
              immutabilityEffect: simImmutabilityEffect(state, id, { previous: lock, current: lock }),
            }),
          900,
        ),
      );
    },

    applyRepositoryImmutability: (id) => {
      const state = handle.get();
      const repo = state.repositories.find((r) => r.id === id);
      const lock = repo?.immutability ?? { mode: "none" as const, retentionDays: 0 };
      const points = state.restorePoints.filter((p) => p.repositoryId === id).length;
      if (!repo || lock.mode === "none" || lock.retentionDays <= 0) {
        return Promise.resolve<ApplyImmutabilityResult>({
          ok: false,
          message: "Repository immutability is disabled; enable it before applying it to stored backups",
          immutability: lock,
          restorePointCount: points,
          updatedRestorePoints: 0,
          failedRestorePoints: 0,
          actualRetentionDays: [],
        });
      }
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: true,
              message: points
                ? `${points} restore point(s) are now held in ${lock.mode} mode for ${lock.retentionDays} day(s), counted from now`
                : "Repository holds no restore points; nothing to place under Object Lock",
              immutability: lock,
              restorePointCount: points,
              updatedRestorePoints: points,
              failedRestorePoints: 0,
              actualRetentionDays: points ? [lock.retentionDays] : [],
            }),
          1100,
        ),
      );
    },

    /* --------------------------- replication --------------------------- */
    failoverReplica: (id, input) => {
      handle.set((s) => ({
        replicas: s.replicas.map((r) =>
          r.id === id && r.state !== "failover"
            ? {
                ...r,
                state: "failover" as const,
                poweredOn: true,
                activePointId:
                  (input.pointId && r.points.some((p) => p.id === input.pointId)
                    ? input.pointId
                    : r.points.at(-1)?.id) ?? null,
              }
            : r,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve();
    },
    failbackReplica: (id) => {
      handle.set((s) => ({
        replicas: s.replicas.map((r) =>
          r.id === id && r.state === "failover"
            ? { ...r, state: "ready" as const, poweredOn: false, activePointId: null, lastSyncAt: nowIso() }
            : r,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve();
    },
    undoFailover: (id) => {
      handle.set((s) => ({
        replicas: s.replicas.map((r) =>
          r.id === id && r.state === "failover"
            ? { ...r, state: "ready" as const, poweredOn: false, activePointId: null }
            : r,
        ),
        revision: s.revision + 1,
      }));
      return Promise.resolve();
    },
  };

  return {
    mode: "sim",
    actions,
    start: () => {
      if (intervalId !== null) return Promise.resolve();
      const seed = createSeedWorld();
      handle.set({
        ...seed,
        alerts: applyReadState(seed.alerts),
        liveLogs: seedLiveLogs(seed),
        ready: true,
        repositoriesReady: true,
        connected: true,
        revision: handle.get().revision + 1,
      });
      intervalId = setInterval(tick, TICK_MS);
      return Promise.resolve();
    },
    stop: () => {
      if (intervalId !== null) clearInterval(intervalId);
      intervalId = null;
    },
  };
}
