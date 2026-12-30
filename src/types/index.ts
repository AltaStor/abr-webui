// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * AltaStor — domain model.
 * Every entity in the mock world is typed here; nothing in the app uses `any`.
 */

export type Hypervisor = "vmware" | "proxmox" | "hyperv";

export type EnvironmentType = "vcenter" | "esxi-standalone" | "proxmox" | "hyperv";

/** How a Hyper-V environment is reached over WinRM. */
export type WinrmProtocol = "https" | "http";

export interface Environment {
  id: string;
  name: string;
  type: EnvironmentType;
  hypervisor: Hypervisor;
  /** With the product's name, e.g. "vSphere 8.0 U3"; empty when the appliance
   *  does not report it. */
  version: string;
  endpoint: string;
  port?: number;
  /** Hyper-V only; unset until an environment registered before the setting
   *  existed has been reached once. */
  protocol?: WinrmProtocol;
  /** Skip TLS certificate verification (self-signed lab certs). */
  insecure?: boolean;
  connected: boolean;
  /** Why the last discovery/rescan failed (e.g. a TLS certificate error), if
   *  `connected` is false because of one. Null once a scan succeeds again. */
  statusError?: string | null;
  hostCount: number;
  vmCount: number;
  /** vCenter and ESXi only: how AltaStor reaches the disks (ABR-497). */
  vsphere?: EnvironmentVsphereAccess;
  /** Proxmox VE only: the version of AltaStor's package (abr-pve-backup) on
   *  each node, by node name, as the last setup found or installed it
   *  (ABR-794; `metadata.pve.package_versions`). */
  pveComponents?: Record<string, string>;
}

/** How abr-vmdk-tool reaches vSphere disks: the VMware VDDK, or the vSphere SOAP API. */
export type VsphereApi = "vddk" | "soap";

/** Where a value in effect comes from: set for the job, set for the environment,
 *  the server-wide default (Settings → VMware), or — for the VDDK library only —
 *  the VDDK directory's `lib64/libvixDiskLib.so` when nothing names a library. */
export type VsphereSettingSource = "job" | "hypervisor" | "global" | "vddk_directory";

/** An environment's own API and VDDK library (null/"inherit" = the server-wide
 *  one), and what its sessions use now. */
export interface EnvironmentVsphereAccess {
  api: VsphereApi;
  apiSetting: VsphereApi | "inherit";
  apiSource: VsphereSettingSource;
  library: string | null;
  effectiveLibrary: string;
  librarySource: VsphereSettingSource;
  /** The file `effectiveLibrary` resolves to, e.g. libvixDiskLib.so.9.1.0.0; null when it is missing. */
  libraryFile: string | null;
}

/** What a vSphere session recorded when it was created: the API it reads or
 *  writes disks over, and for the VDDK the library, the file it resolved to,
 *  and where each came from. */
export interface SessionDiskAccess {
  api: VsphereApi;
  apiSource?: VsphereSettingSource;
  library?: string;
  libraryFile?: string;
  librarySource?: VsphereSettingSource;
}

/** The server-wide API and VDDK library (GET /system/vsphere). */
export interface VsphereSettings {
  api: VsphereApi;
  /** Null when the library follows the VDDK directory. */
  library: string | null;
  effectiveLibrary: string;
  librarySource: VsphereSettingSource;
  libraryFile: string | null;
  directory: string;
  /** "environment" = ABR_VMDK_TOOL_VDDK_DIR; "default" = the vddk folder next to abr-vmdk-tool. */
  directorySource: "environment" | "default";
  defaultLibrary: string;
  defaultLibraryFile: string | null;
  /** False when this server's abr-vmdk-tool is too old to take a library file. */
  libraryFileSupported: boolean;
  /** Why this server cannot use each API now; null when it can. */
  unavailable: Record<VsphereApi, string | null>;
  /** vSphere environments that have their own API or library. */
  overriding: { id: string; name: string }[];
  updatedAt: string | null;
  updatedBy: string | null;
  /** The VDDK libraries found on the appliance. */
  detectedLibraries: DetectedVddkLibrary[];
}

/** LibreVDDK (the altastor-backup-librevddk package), a VMware VDDK bundle, or a
 *  library in the system's own folders. */
export type VddkLibraryKind = "librevddk" | "vmware_vddk" | "system";

export interface DetectedVddkLibrary {
  path: string;
  kind: VddkLibraryKind;
  /** The file the path resolves to, e.g. libvixDiskLib.so.9.1.0.0. */
  file: string | null;
}

export interface VsphereSettingsPatch {
  api?: VsphereApi;
  /** null resets it to follow the VDDK directory. */
  library?: string | null;
  applyToExistingEnvironments?: boolean;
}

/** Payload for registering a hypervisor environment (POST /inventories). */
export interface CreateEnvironmentInput {
  name: string;
  type: EnvironmentType;
  /** Host / management address (vCenter, ESXi, or Hyper-V host). */
  endpoint: string;
  port?: number;
  /** Hyper-V only; the appliance defaults to HTTPS. */
  protocol?: WinrmProtocol;
  username: string;
  password: string;
  /** Bearer token — the Hyper-V agent's API token (alternative to user/pass). */
  token?: string;
  /** Skip TLS certificate verification (self-signed lab certs). */
  insecure?: boolean;
}

/** "unknown": the server does not say, as for every vSphere host. */
export type HostStatus = "online" | "maintenance" | "disconnected" | "unknown";

export interface Host {
  id: string;
  environmentId: string;
  name: string;
  cluster: string;
  status: HostStatus;
  cpuCores: number;
  memoryGB: number;
  vmCount: number;
}

export type PowerState = "running" | "stopped" | "suspended" | "paused" | "unknown";

/** Protection status drives all of the green/amber/red coding across the app. */
/** "unknown": the restore points could not be read, or the role may not see them. */
export type ProtectionStatus = "protected" | "warning" | "unprotected" | "unknown";

/**
 * Guest-OS family, driving the VM glyph. "unknown" is a real state, not a
 * default: a powered-off Hyper-V VM reports no guest OS (integration-services
 * KVP is only live while it runs), so we must not guess — a Windows VM that's
 * merely switched off should never render as Linux.
 */
export type OsFamily = "windows" | "linux" | "macos" | "unknown";

export interface VM {
  id: string;
  name: string;
  environmentId: string;
  hostId: string;
  guestOs: string;
  osFamily: OsFamily;
  powerState: PowerState;
  vcpus: number;
  memoryGB: number;
  provisionedGB: number;
  usedGB: number;
  tags: string[];
  protection: ProtectionStatus;
  /** ISO timestamp of last successful backup, or null if never protected. */
  lastBackupAt: string | null;
  restorePointCount: number;
  ipAddress: string;
  /** Set when protection === "warning" / "unprotected" to explain why. */
  protectionNote?: string;
  /** Hyper-V VMs only: the configuration discovery read off the host. */
  hyperv?: HyperVVmDetails;
  /** Proxmox VE VMs only: whether it is a template, and what a backup takes of each disk. */
  proxmox?: ProxmoxVmDetails;
}

/** A Proxmox VE VM as discovery read it off the cluster (ABR-741). */
export interface ProxmoxVmDetails {
  template: boolean;
  /** In the order PVE lists them: scsi, virtio, sata, ide, then efidisk/tpmstate. */
  disks: ProxmoxDisk[];
}

export interface ProxmoxDisk {
  /** The configuration key, e.g. "scsi0". */
  name: string;
  storage: string | null;
  /** The volume ("local-lvm:vm-100-disk-0"), or the device path of a physical disk. */
  path: string | null;
  format: string | null;
  capacityGB: number;
  /** False for a disk marked backup=0: vzdump leaves it out. */
  backup: boolean;
  /** A physical disk passed through by its path: backed up like a disk, left as it is by an in-place restore. */
  passthrough: boolean;
}

/** A Hyper-V VM's configuration, disks and adapters, as discovered. */
export interface HyperVVmDetails {
  /** 1 (BIOS) or 2 (UEFI). */
  generation: number | null;
  /** The VM configuration version, e.g. "10.0". */
  configurationVersion: string | null;
  checkpointCount: number;
  /** A role of a failover cluster, rather than a VM of one standalone host. */
  clustered: boolean;
  /** The node the VM runs on now. */
  ownerNode: string | null;
  disks: HyperVDisk[];
  networkAdapters: HyperVNetworkAdapter[];
}

export interface HyperVDisk {
  name: string;
  /** Controller slot, e.g. "SCSI0:1". */
  controller: string | null;
  /** The disk's current file; empty for a pass-through physical disk. */
  path: string | null;
  /** "VHDX", "VHD" or "VHDSet". */
  format: string | null;
  /** "Fixed", "Dynamic" or "Differencing". */
  type: string | null;
  capacityGB: number;
}

export interface HyperVNetworkAdapter {
  name: string;
  /** The virtual switch it is connected to; null when it is not connected. */
  switchName: string | null;
  mac: string | null;
}

export type ScheduleFrequency = "hourly" | "periodic" | "daily" | "weekly" | "monthly" | "custom";

export interface Schedule {
  frequency: ScheduleFrequency;
  /** For hourly: run every N hours. */
  everyHours?: number;
  /** For periodic: an interval that is not a whole number of hours. */
  everyMinutes?: number;
  /** "HH:mm" 24h on the clock of `timezone`, for daily/weekly/monthly. */
  atTime?: string;
  /** 0 (Sun) – 6 (Sat) for weekly. */
  daysOfWeek?: number[];
  /** 1–31 for monthly. A month without that day runs on its last day. */
  dayOfMonth?: number;
  /** For custom: a cron expression. */
  cron?: string;
  /** The IANA zone `atTime` (or a cron expression) is read in, as the
   *  appliance reports it: never empty from a current appliance, which reports
   *  its own zone for a job saved without one. Absent only in the demo world. */
  timezone?: string;
}

/**
 * When a job takes a full backup instead of its usual incremental: the
 * appliance's `active_full_schedule` / `synthetic_full_schedule`, which run
 * alongside the job's base {@link Schedule}.
 *
 * A separate type from `Schedule` because the appliance gives these a monthly
 * form and an `enabled` flag of their own. `enabled: false` suspends the
 * schedule and keeps its settings for later. The console edits daily, weekly
 * and monthly schedules. "periodic" and "cron" can only be set from the CLI,
 * so the console shows them and sends them back unchanged.
 */
export interface FullBackupSchedule {
  frequency: "daily" | "weekly" | "monthly" | "periodic" | "cron";
  /** "HH:mm" 24h, for daily/weekly/monthly. */
  atTime?: string;
  /** 0 (Sun) – 6 (Sat), for weekly. May hold several days. */
  daysOfWeek?: number[];
  /** 1–31, for monthly. A month without that day runs on its last day. */
  dayOfMonth?: number;
  /** For periodic. */
  everyMinutes?: number;
  /** For cron. */
  cron?: string;
  enabled: boolean;
  /** The IANA zone the appliance reads `atTime` in, as it reports it (its own
   *  zone for a schedule saved without one). */
  timezone?: string;
}

export interface Retention {
  /** Days of short-term backups to keep before they age out (sent to the API as `retention_days`). */
  keepDays: number;
  minFulls?: number;
  gfs?: {
    weekly: number;
    monthly: number;
    yearly: number;
    /** Whether GFS archiving is actually applied. The appliance keeps this
     *  separate from the counts (`gfs.enabled` on the wire) so archiving can be
     *  suspended without losing the configured weekly/monthly/yearly figures —
     *  a suspended policy marks nothing, and its previously-marked points fall
     *  back under plain `keepDays` retention. Defaults to true. */
    enabled: boolean;
  };
}

/**
 * How a backup copy job copies (`copy_mode`): "periodic" copies the newest
 * state of each VM on its own schedule, when started by hand, or after another
 * job's run, merging what is new into one restore point; "immediate" copies
 * every new restore point of a source as soon as the backup that wrote it ends.
 */
export type CopyMode = "periodic" | "immediate";

/**
 * One rule of a backup copy job's copy window: copies move data only inside
 * the window's hours, wait in the queue outside them, and a copy still running
 * when the window closes is stopped and queued again for the next opening.
 */
export interface CopyWindowRule {
  /** 0 (Sun) – 6 (Sat). The appliance stores no days as every day. */
  daysOfWeek: number[];
  /** "HH:mm", 00:00–23:59. */
  start: string;
  /** "HH:mm". At or before `start` the window runs past midnight into the
   *  next day; "00:00" is the end of the day ("24:00" on the wire). */
  end: string;
  /** The IANA zone the times are read in. */
  timezone?: string;
}

export interface NamedRef {
  id: string;
  name: string;
}

/** A backup copy job's own settings (the job DTO's `backup_copy`). */
export interface BackupCopySettings {
  mode: CopyMode;
  /** Backup jobs (or other copy jobs) whose restore points are copied. */
  sourceJobs: NamedRef[];
  /** Repositories whose restore points are copied, every job's. */
  sourceRepositories: NamedRef[];
  /** Periodic only: the copy starts each time a run of this job ends. */
  runAfterJob: NamedRef | null;
  /** Retries of a VM whose copy failed, within the same session. */
  retry: { count: number; intervalMinutes: number };
  /** Empty: copies move data at any time. */
  window: CopyWindowRule[];
  /** Whether the job runs on a schedule of its own. A periodic job may have
   *  none (started by hand or after another job); an immediate one never does. */
  scheduled: boolean;
}

/** One source network sent to a target network ("source=target" on the wire).
 *  Both are names: a VMware port group, a Hyper-V virtual switch. */
export interface ReplicaNetworkMapping {
  source: string;
  target: string;
}

/** The replica VM a replication job keeps, as the appliance last saw it. */
export interface ReplicaVm {
  /** Null until the first run has created it. */
  vmId: string | null;
  vmName: string | null;
  /** The restore point of the source the replica is at. */
  pointId: string | null;
  pointCreatedAt: string | null;
  /** When a run last brought it up to date. */
  lastSuccessAt: string | null;
  /** A new replica name the next run renames it to. */
  pendingName: string | null;
}

/**
 * A replication job's own settings (the job DTO's `replication`). It keeps one
 * powered-off replica of one VM on a target environment, built from the
 * restore points of a backup job, and never reads the production VM.
 */
export interface ReplicationSettings {
  sourceJob: NamedRef | null;
  sourceVm: NamedRef | null;
  targetEnvironment: NamedRef | null;
  /** By name as the appliance resolved it (or as it was given). */
  targetHost: string | null;
  /** Hyper-V: the storage location. */
  targetDatastore: string | null;
  networkMap: ReplicaNetworkMapping[];
  replicaName: string;
  /** Runs after each successful (or warning) run of the source job. */
  runAfterSource: boolean;
  /** The restore point the first run creates the replica from; null for the
   *  newest. Meaningless once the replica exists. */
  startPointId: string | null;
  replica: ReplicaVm;
  /** A trigger came while a run was going: one more run starts after it. */
  pendingRun: { trigger: string | null; since: string | null } | null;
  /** Whether the job runs on a schedule of its own. */
  scheduled: boolean;
}

/** A replication job as the form sends it (POST /jobs/replication, PATCH). */
export interface ReplicationInput {
  sourceJobId: string;
  sourceVmId?: string;
  targetEnvironmentId: string;
  /** Host and datastore ids, as the restore context lists them. */
  targetHost: string;
  targetDatastore: string;
  networkMap: ReplicaNetworkMapping[];
  replicaName: string;
  runAfterSource: boolean;
  /** Null: the newest restore point at the first run. */
  startPointId: string | null;
  /** Whether the job's `schedule` is sent at all. */
  scheduled: boolean;
  /** The replica exists, so the source and placement are left out of an edit:
   *  the appliance refuses any change to them. */
  placementLocked?: boolean;
}

/** What a replication session did (the session DTO's `replication`). */
export interface ReplicationSessionReport {
  /** Null while it runs, and for a run that failed. */
  mode: "create" | "incremental" | "rebuild" | "up_to_date" | null;
  sourceJobName: string | null;
  restorePointId: string | null;
  restorePointCreatedAt: string | null;
  appliedPointIds: string[];
  targetEnvironmentName: string | null;
  targetHostName: string | null;
  replicaVmName: string | null;
}

/** Where a restore point a backup copy job made was copied from
 *  (`copy_source`). */
export interface RestorePointCopySource {
  jobId: string | null;
  jobName: string | null;
  repositoryId: string | null;
  repositoryName: string | null;
  /** The source restore point whose state the copy holds. */
  pointId: string | null;
  /** When that source point was made. */
  createdAt: string | null;
}

export type QuiesceFailureAction = "fail" | "crash_consistent";

export type BackupConsistency = "quiesced" | "crash_consistent" | "not_running";

export interface JobOptions {
  appAware: boolean;
  onQuiesceFailure?: QuiesceFailureAction;
  /** AES-256 at rest. On its own this is all the appliance needs: a job that
   *  turns encryption on without a key of its own gets a 256-bit one minted
   *  server-side. */
  encryption: boolean;
  /** An operator-supplied key, when they chose one over the generated default.
   *  Write-only — the appliance never returns a stored key, so this is only
   *  ever what the console is about to send, never what a job reports. Left
   *  undefined to keep the appliance-managed key (see `optionsToTaskParams`). */
  encryptionKey?: string;
  /** Zstd level 0 (fastest, no compression) – 9 (smallest, most CPU). Default 3. */
  compression: number;
  dedup: boolean;
  /** Backup window, "HH:mm-HH:mm" or undefined for anytime. */
  window?: string;
  throttleMBps?: number;
  /** Hyper-V only: checkpoint consistency. "application" quiesces a running
   *  guest through VSS and falls back to crash-consistent when it cannot;
   *  undefined leaves the appliance default (application). */
  guestConsistency?: "application" | "crash";
  /** Proxmox VE only: a stopped VM that has not run since its previous backup
   *  (`pve_unchanged_stopped_vm`). "skip" records a restore point without
   *  changes instead of reading its disks; "full" backs it up with vzdump every
   *  time, which reads a stopped VM's disks in full. Undefined leaves the
   *  appliance default (skip). */
  pveUnchangedStoppedVm?: "skip" | "full";
  /** Proxmox VE only: the most a backup reads, in MiB/s, split evenly among
   *  the disks it backs up at a time (`pve_bandwidth_limit`). 0 is no limit;
   *  undefined leaves the job's limit as it is. */
  pveBandwidthLimit?: number;
}

/** One backup chain (job × VM × repository) as a retention pass saw it. */
export interface RetentionChainReport {
  vmId: string;
  vmName: string | null;
  repositoryId: string | null;
  repositoryName: string | null;
  /** Restore points in the chain when the pass started. */
  points: number;
  /** Ids removed — or, for a preview, the ids a real pass would remove. */
  removed: string[];
  /** Expired points kept because S3 Object Lock still holds their data. */
  held: { pointId: string; until: string }[];
  /** Expired points whose stored data could not be removed; kept for retry. */
  failed: string[];
  /** Expired points kept because a newer point they carry is held or failed. */
  keptForChain: string[];
  /** Set when the chain was left alone, e.g. a backup of the VM is running. */
  skippedReason: string | null;
  keptMinFulls: string[];
  clockBlocked: string | null;
}

/** POST /jobs/{id}/retention — what a retention pass removed or would remove. */
export interface RetentionRunResult {
  ok: boolean;
  /** The appliance's refusal, when ok is false. */
  message?: string;
  jobId: string;
  jobName: string;
  dryRun: boolean;
  retentionDays: number;
  retentionMinFulls: number;
  clockBlocked: string | null;
  summary: {
    chains: number;
    points: number;
    removed: number;
    held: number;
    failed: number;
    skipped: number;
    keptMinFulls: number;
  };
  chains: RetentionChainReport[];
  ranAt: string;
}

export interface SystemClockStatus {
  blocked: boolean;
  serverTime: string;
  lastKnownAt: string | null;
  detectedAt: string | null;
  lastTrustedAt: string | null;
  jumpSeconds: number;
  source: string | null;
  thresholdHours: number;
  confirmedAt: string | null;
  confirmedBy: string | null;
  message: string | null;
  /** The appliance's own time zone (IANA), read-only; null from an appliance
   *  that does not report it. */
  timezone: string | null;
}

export type JobType = "backup" | "replication" | "backup-copy" | "config-backup" | "inventory-backup";
/** A job that works on VMs; a config-backup job stores the appliance's own
 *  configuration instead (ABR-786), and an inventory-backup job that of a
 *  hypervisor cluster (ABR-813): each has a form and API of its own. */
export type VmJobType = Exclude<JobType, "config-backup" | "inventory-backup">;
/** A session's run kind — everything a job can be, plus the three the appliance
 *  runs without a job behind them: "restore", "verify" (an integrity check over
 *  one stored backup chain) and "delete" (removing a chain or one of its
 *  segments). The appliance reports each as a session of its own
 *  (`task_type`), and a console that doesn't know one of them files it under
 *  "backup" — which is how a deletion came to be listed as a full backup. */
/** "file_browse": a file-level restore session, which opens a restore point's file systems (ABR-735).
 *  "repository-rebuild": the catalog rebuilt from what a repository holds. */
export type SessionType = JobType | "restore" | "verify" | "delete" | "file_browse" | "repository-rebuild";
export type JobRunState = "idle" | "running" | "disabled";

export type JobRunResult = "success" | "warning" | "failed" | "stopped" | "running";

export interface JobLastRunVm {
  vmId: string | null;
  vmName: string;
  result: JobRunResult;
  sessionIds: string[];
  message?: string;
}

/** The appliance's account of a job's last run over all of its VMs. */
export interface JobLastRun {
  id: string;
  startedAt: string | null;
  /** Null while it is going. */
  finishedAt: string | null;
  result: JobRunResult;
  vmCount: number;
  succeeded: number;
  warning: number;
  failed: number;
  stopped: number;
  running: number;
  vms: JobLastRunVm[];
}

export interface BackupJob {
  id: string;
  name: string;
  type: JobType;
  description?: string;
  /** Resolved VM ids in scope (after selection rules applied). */
  vmIds: string[];
  /** The environment the VMs of a backup job are in. A VM ID alone does not
   *  name a VM: two Proxmox VE clusters both have a VM 100. Null for the other
   *  kinds of jobs. */
  environmentId?: string | null;
  /** The names of `vmIds`, in their order, also of VMs that are no longer in
   *  the inventory. */
  vmNames?: string[];
  /** Human label of how the scope was defined, e.g. "Tag: production". */
  scopeSummary: string;
  repositoryId: string;
  schedule: Schedule;
  /** A backup job with no regular schedule (`schedule: null` on the
   *  appliance): it runs only when started, besides any full schedules.
   *  `schedule` is then only what the form offers, never shown or sent. */
  manual?: boolean;
  /** Full backups that run on their own schedules alongside `schedule`
   *  (backup jobs only). When several fall due at once, the appliance runs one
   *  session and picks active full over synthetic full over incremental. */
  activeFullSchedule?: FullBackupSchedule | null;
  syntheticFullSchedule?: FullBackupSchedule | null;
  /** Next firing of each full schedule. Null while the schedule or the job is off. */
  activeFullNextRunAt?: string | null;
  syntheticFullNextRunAt?: string | null;
  retention: Retention;
  options: JobOptions;
  state: JobRunState;
  /** Last run status, for the list pill. */
  lastStatus: SessionStatus | null;
  /** The last run over all VMs; null for a job that has not run since the
   *  appliance started reporting runs. */
  lastRun?: JobLastRun | null;
  lastRunAt: string | null;
  clockWarnings?: string[];
  nextRunAt: string | null;
  createdAt: string;
  accent: AccentKey;
  /** The demo world's replicas only (the hidden Replication page). */
  replicaTarget?: ReplicaTarget;
  /** For replication jobs (type === "replication"): what they replicate,
   *  where to, and the replica as it stands. */
  replication?: ReplicationSettings;
  /** For backup copy jobs (type === "backup-copy"): what they copy, and when.
   *  Their `vmIds` are the VMs picked from the sources; empty copies every VM
   *  the sources back up. */
  copy?: BackupCopySettings;
  /** For config-backup jobs (type === "config-backup"): the repositories the
   *  appliance's configuration goes into, and when. Such a job has no VMs,
   *  retention, full schedules or options; `repositoryId` is the first of its
   *  repositories. */
  configBackup?: ConfigBackupSettings;
  /** For inventory-backup jobs (type === "inventory-backup"): the inventory
   *  whose configuration they back up, where to and under which secrets.
   *  Such a job has no VMs, retention, full schedules or options either. */
  inventoryBackup?: InventoryBackupSettings;
}

/* ---------------------- inventory backups (ABR-813) ---------------------- */

/** What an inventory-backup job does: it collects the configuration of one
 *  inventory (a Proxmox VE cluster: storage, users, HA, firewall, SDN, the
 *  node network and the cluster's keys), encrypts it and stores it in each of
 *  its repositories, keeping the newest `keep` there. */
export interface InventoryBackupSettings {
  inventory: { id: string | null; name: string | null };
  repositories: { id: string; name: string | null }[];
  /** The stored password encrypts every backup. It is never returned. */
  passwordSet: boolean;
  /** The backups also open with a recovery key, whose public half alone the server keeps. */
  recoveryKey: boolean;
  keep: number;
  /** Null: the job runs only when started. */
  schedule: FullBackupSchedule | null;
  /** How the last run went in each repository; empty before the first. */
  lastResults: InventoryBackupResult[];
}

/** One repository's share of an inventory-backup job's last run. */
export interface InventoryBackupResult {
  repositoryId: string;
  repositoryName: string | null;
  ok: boolean;
  /** Why this repository refused it. */
  message: string | null;
  /** The backup's name in the repository, abr-inventory-<inventory ID>-<UTC time>. */
  name: string | null;
  location: string | null;
  sizeBytes: number;
  objectLock: boolean;
  /** Older backups the run removed, and those it kept because Object Lock holds them. */
  removed: string[];
  held: string[];
  warnings: string[];
  createdAt: string | null;
  /** When the job wrote this result. */
  at: string | null;
}

/** An inventory-backup job as its form sends it (POST /jobs/inventory-backup, PATCH). */
export interface InventoryBackupJobInput {
  name: string;
  description: string;
  /** On creation only: the inventory cannot be changed afterwards. */
  inventoryId?: string;
  /** Empty on creation: the repositories of the inventory's backup jobs. */
  repositoryIds: string[];
  /** Null: leave the stored one, on an edit only. */
  password: string | null;
  keep: number;
  /** true makes a new recovery key, false stops using one; omitted keeps it as it is. */
  recoveryKey?: boolean;
  /** Null: no schedule. Omitted on an edit that does not change it. */
  schedule?: FullBackupSchedule | null;
  enabled: boolean;
}

/** A saved inventory-backup job, with the recovery key the save made: shown once. */
export interface InventoryBackupJobSaved {
  job: BackupJob;
  recoveryKey: string | null;
  /** The job was saved, but not all of it: why. */
  warning: string | null;
}

/** Where an inventory backup is: a repository and the object's name in it. */
export interface InventoryBackupRef {
  repositoryId: string;
  name: string;
}

/** An inventory backup as its envelope says, readable without a password
 *  (GET /inventory-backups). `error` says why the envelope cannot be read; the
 *  fields from it are then missing. */
export interface InventoryBackup extends InventoryBackupRef {
  repositoryName: string | null;
  location: string | null;
  inventoryId: string;
  /** The inventory's name when the backup was made. */
  inventoryName: string | null;
  /** Its name in the catalog now; null when the catalog does not hold it. */
  catalogInventoryName: string | null;
  inventoryInCatalog: boolean;
  createdAt: string;
  platform: string | null;
  platformVersion: string | null;
  productVersion: string | null;
  serverId: string | null;
  /** This server made it, so its job's password opens it without asking. */
  thisServer: boolean;
  clusterName: string | null;
  nodeNames: string[];
  /** "cluster", and "nodes/<name>" for each node that answered. */
  parts: string[];
  counts: Record<string, number>;
  contentBytes: number;
  archiveBytes: number;
  /** A node did not answer, or a part was cut short. */
  partial: boolean;
  /** "password", and "recovery_key" when the job had one. */
  opensWith: string[];
  error: string | null;
}

export interface InventoryBackupList {
  items: InventoryBackup[];
  /** Each repository looked in: how many backups it holds, or why it could not be listed. */
  repositories: { id: string; name: string | null; ok: boolean; backups: number; error: string | null }[];
}

/** How a backup was opened: with the secret given, or a password of this server's jobs. */
export type InventoryBackupOpenedWith = "password" | "recovery_key" | "job_password";

export interface InventoryBackupCheck {
  /** "problems": the platform's own check found something wrong in a whole
   *  archive; "damaged": the archive is not what its manifest says. */
  result: "ok" | "problems" | "damaged";
  problems: string[];
  openedWith: InventoryBackupOpenedWith | null;
  files: number;
  links: number;
  bytes: number;
  partial: boolean;
  /** What the run that made the backup warned about. */
  warnings: string[];
}

/** A file or link of an inventory backup. */
export interface InventoryBackupMember {
  path: string;
  type: "file" | "link";
  size: number;
  link: string | null;
  mode: number | null;
  uid: number | null;
  gid: number | null;
  /** Seconds since the epoch. */
  mtime: number | null;
  /** "restore": copied back onto a new installation; "reference": kept for reading and for the guide. */
  how: string | null;
  /** It holds secrets, such as the cluster's keys. */
  secret: boolean;
}

export interface InventoryBackupFiles {
  openedWith: InventoryBackupOpenedWith | null;
  items: InventoryBackupMember[];
  /** What the manifest records beside the members: the cluster, the node outcomes, versions, skipped files. */
  manifest: Record<string, unknown>;
}

/** One member that differs between two backups. */
export interface InventoryBackupChange {
  path: string;
  /** What differs: type, content, link, mode, owner. */
  what: string[];
  secret: boolean;
  sizes: [number, number] | null;
  links: [string, string] | null;
  /** "0644" before and after, when the mode changed. */
  modes: [string, string] | null;
  /** "root:www-data" before and after, when the owner changed. */
  owners: [string, string] | null;
  /** It changes on every run, such as a node's report: its lines are left out unless asked for by path. */
  eachRun: boolean;
  /** The changed lines of a text file, in unified form; null when they were left out. */
  diff: string[] | null;
  /** Why the lines are left out, or how those given were made or cut. */
  diffNote: string | null;
}

export interface InventoryBackupDiff {
  from: InventoryBackupRef & { repositoryName: string | null; createdAt: string | null };
  to: InventoryBackupRef & { repositoryName: string | null; createdAt: string | null };
  added: { path: string; secret: boolean }[];
  removed: { path: string; secret: boolean }[];
  changed: InventoryBackupChange[];
  unchanged: number;
}

/** The failures a restore guide is written for (Proxmox VE). */
export type InventoryBackupFailure = "node" | "cluster" | "file" | "database";

export interface InventoryBackupGuideRequest {
  failure: InventoryBackupFailure;
  node?: string;
  path?: string;
}

export interface InventoryBackupGuideStep {
  title: string;
  /** Where it runs, such as a node or the backup server. */
  where: string | null;
  text: string[];
  /** Each a whole shell command, which may span lines; lines starting with # are notes. */
  commands: string[];
}

export interface InventoryBackupGuide {
  openedWith: InventoryBackupOpenedWith | null;
  failure: string;
  title: string;
  summary: string[];
  facts: { title: string; facts: { label: string; value: string }[] }[];
  warnings: string[];
  steps: InventoryBackupGuideStep[];
  /** The failures the platform writes guides for, with their titles. */
  failures: { id: string; title: string; needs: string[]; optional: string[] }[];
  /** The guide as text, to keep at hand during a failure. */
  text: string;
}

/** What a config-backup job does (ABR-786): it stores the encrypted catalog
 *  export, with the server's credentials and encryption keys, in each of its
 *  repositories. */
export interface ConfigBackupSettings {
  repositories: { id: string; name: string | null }[];
  /** The stored password encrypts every copy. It is never returned. */
  passwordSet: boolean;
  /** How many of the backups it made the job keeps in each repository. */
  keep: number;
  /** Null: the job runs only when started. */
  schedule: FullBackupSchedule | null;
  /** How the last run went in each repository; empty before the first. */
  lastResults: ConfigBackupResult[];
}

/** One repository's share of a config-backup job's last run. */
export interface ConfigBackupResult {
  repositoryId: string;
  repositoryName: string | null;
  ok: boolean;
  /** Why this repository refused it. */
  message: string | null;
  /** The backup's name in the repository. */
  name: string | null;
  location: string | null;
  /** Older backups of the job this run deleted, and those Object Lock still holds. */
  removed: string[];
  held: string[];
  /** Under the repository's Object Lock until then. */
  heldUntil: string | null;
  sizeBytes: number;
  createdAt: string | null;
  /** When the job wrote this result. */
  at: string | null;
}

/** A config-backup job as its form sends it (POST /jobs/config-backup, PATCH). */
export interface ConfigBackupJobInput {
  name: string;
  description: string;
  repositoryIds: string[];
  /** Null: leave the stored one, on an edit only. */
  password: string | null;
  /** How many backups the job keeps in each repository. */
  keep: number;
  /** Null: no schedule. Omitted on an edit that does not change it, which
   *  would otherwise move the next run. */
  schedule?: FullBackupSchedule | null;
  enabled: boolean;
}

/** A configuration backup stored in a repository, read without its password
 *  (GET /system/config-backups). `error` says why one cannot be read; it then
 *  has only its name, time, server and job. A name is unique per server. */
export interface ConfigBackupCopy {
  name: string;
  /** The newest and the one before it of the server a restore takes when none
   *  is named; null for every other backup. */
  copy: "current" | "previous" | null;
  error: string | null;
  createdAt: string | null;
  serverId: string;
  /** The host name; a backup may not say it. */
  serverName: string | null;
  thisServer: boolean;
  /** Null for a backup made by hand. */
  jobId: string | null;
  jobName: string | null;
  productVersion: string | null;
  /** Records by table, as in an export's manifest. */
  counts: Record<string, number>;
  sizeBytes: number;
}

/** A server with configuration backups in a repository. */
export interface ConfigBackupServer {
  serverId: string;
  serverName: string | null;
  thisServer: boolean;
  count: number;
  newestAt: string | null;
}

export interface RepositoryConfigBackups {
  repositoryId: string;
  /** This server first, then by their newest backup. */
  servers: ConfigBackupServer[];
  /** Newest first within a server. */
  copies: ConfigBackupCopy[];
}

/** One configuration backup of a repository, to restore or rebuild from. */
export interface ConfigBackupChoice {
  name: string;
  serverId: string;
}

/** Where an export into a repository went (`config_backup` of POST
 *  /system/catalog-snapshot). */
export interface StoredConfigBackup {
  repositoryId: string;
  repositoryName: string;
  name: string;
  location: string;
  /** How many earlier backups of this server stay in the repository. */
  earlierKept: number;
  /** Older backups it deleted, and those Object Lock still holds. */
  removed: string[];
  held: string[];
  createdAt: string | null;
  sizeBytes: number;
  /** Null without Object Lock. */
  objectLock: { mode: string; retentionDays: number; heldUntil: string | null } | null;
  counts: Record<string, number>;
}

/** What an import of a catalog export did. */
export interface CatalogImportResult {
  /** Records written, by table: jobs, backups, repositories, hypervisors,
   *  users, roles, tasks, resources. */
  restored: Record<string, number>;
  /** Accounts of this appliance the archive replaced with a same-named one
   *  (their sessions ended). */
  replacedUsers: string[];
  /** The exporting appliance's server settings, secrets masked. An import
   *  does not apply them. */
  configuration: Record<string, string>;
  exportedAt: string | null;
  productVersion: string | null;
  /** From a repository: the ID of the restored repository record that took
   *  the place of the one it was read through, when they differ. */
  readThroughReplacedBy?: string | null;
}

export type AccentKey = "emerald" | "cyan" | "blue" | "violet" | "amber";

/** "unknown": ended in a state this console does not know, that of a newer server. */
export type SessionStatus = "success" | "warning" | "failed" | "stopped" | "running" | "queued" | "unknown";

/** The sessions of a job from the server's own list of them. */
export interface JobHistory {
  sessions: Session[];
  /** The job has no older ones. */
  complete: boolean;
}

export interface VmRunResult {
  vmId: string;
  vmName: string;
  status: "success" | "warning" | "failed" | "stopped" | "running" | "pending" | "unknown";
  processedGB: number;
  transferredGB: number;
  durationSec: number;
  message?: string;
}

/** What a quick verify leaves open (`verify` of its session). */
export interface QuickVerifyReport {
  /** The disks whose data the storage had nothing to compare with, and why. Not a problem. */
  notCompared: { pointId: string; disk: string; reason: string }[];
  /** Points of the chain marked corrupt once it ended; a quick verify clears no mark. */
  corruptPoints: number;
}

export interface Session {
  id: string;
  jobId: string;
  /** The run of the job it is part of: a run has a session for each VM. */
  runId?: string;
  jobName: string;
  type: SessionType;
  status: SessionStatus;
  /** "full" | "incremental" — drives restore-point typing. */
  backupType: "full" | "incremental";
  /** The appliance reported no backup type. A backup copy that found nothing
   *  new to copy wrote no restore point and reports none, and `backupType`'s
   *  "full" would then claim a full copy that never happened. */
  typeUnknown?: boolean;
  /**
   * A `backupType: "full"` run that merged the existing chain in the repository
   * instead of re-reading the VM — the orchestrator's "SyntheticFull". Absent/
   * false for an active full. Kept as a separate flag rather than a third
   * `backupType` so everything that only cares "full or incremental" (run
   * history pills, chain segmentation, the sim's throughput model) keeps
   * working untouched.
   */
  synthetic?: boolean;
  startedAt: string;
  finishedAt: string | null;
  durationSec: number;
  /** 0–100. */
  progress: number;
  processedGB: number;
  transferredGB: number;
  throughputMBps: number;
  /**
   * Live guest READ rate (MB/s) — bytes pulled off the source, derived by
   * diffing `processedGB` across polls the way `throughputMBps` is derived
   * from `transferredGB`. The two are different stages and differ in size
   * (the repo write is post-compression/dedup), so a "guest read" readout must
   * use this one. Undefined until there are two samples to diff.
   */
  guestReadMBps?: number;
  /** The appliance sent neither `processed_bytes` nor `transferred_bytes`:
   *  the source reports only the percent and its message while the run goes
   *  (a Proxmox VE backup, ABR-694). The byte figures and both rates are then
   *  missing values, never a "0 MB/s" that reads as a stalled run. */
  noByteCounters?: boolean;
  vmCount: number;
  vmResults: VmRunResult[];
  /** Set for warning/failed. */
  message?: string;
  consistency?: BackupConsistency | null;
  consistencyReason?: string | null;
  /**
   * Live stage caption for a *running* session (e.g. "Backing up disk 2/3:
   * 61%", "Storing changed blocks for disk 1/2: 40%") — the same text the CLI's
   * `--watch`/`--wait` prints, straight from the orchestrator's per-disk
   * progress reporting. Real backend only; the demo simulation never sets it.
   */
  stageMessage?: string;
  /**
   * The appliance has accepted a stop for this run and is winding it down
   * (orchestrator state "stopping", see stop_session in abr_v41.py). It is
   * still a RUNNING session — `status` stays "running" until the engine
   * actually lets go — so this is the only thing that distinguishes a run
   * that was asked to stop from one that wasn't.
   */
  stopping?: boolean;
  /**
   * What started the run. Besides the schedule and a person, a backup copy
   * job's runs start on their own: "immediate" after a source backup added a
   * restore point, "copy-backlog" for the next point that piled up behind it,
   * "after-job" when the run of the job it follows ended, and "copy-window"
   * for a copy stopped by its closing window and queued for the next opening.
   * A replication job's "after-source" run follows a run of its source backup.
   */
  triggeredBy:
    | "schedule"
    | "manual"
    | "retry"
    | "immediate"
    | "copy-backlog"
    | "after-job"
    | "copy-window"
    | "after-source";
  /** Rebuild sessions: the repository whose part of the catalog is rebuilt. */
  repositoryId?: string;
  /** Replication sessions: what the run did to the replica. */
  replication?: ReplicationSessionReport;
  /** Set on a finished quick verify, which read no data (ABR-1048). */
  quickVerify?: QuickVerifyReport;
  /** vSphere sessions: the API and VDDK library the run uses (ABR-497). */
  diskAccess?: SessionDiskAccess;
  /**
   * The appliance's own account of a run that finished without an error. For
   * a backup copy it names the restore point copied, its job and repository
   * and where it went, or that there was nothing new to copy.
   */
  outcome?: string;
  /**
   * Which phase a *running* session is in. For agent-backed (real Hyper-V)
   * VMs the run isn't done when the guest read finishes — the bytes still
   * have to stream into the chunk store, which for a full disk takes minutes.
   * "storing" means the guest read is done and the session is now waiting on
   * (and reporting) the real repository ingest. Absent/"reading" is the normal
   * in-flight phase. Simulated VMs never leave "reading".
   */
  phase?: "reading" | "storing";
  /**
   * Live per-stage pipeline rates (MB/s) for the Veeam-style bottleneck view,
   * set only for agent-backed runs during the "storing" phase. Each is a REAL
   * measurement of a distinct stage, so they are not interchangeable:
   *  - sourceReadMBps: guest bytes read from the VM over the LAN (agent counter).
   *  - netMBps: bytes actually crossing the wire (compressed when gzip is on).
   *  - repoWriteMBps: PHYSICAL bytes landing in the repository after dedup +
   *    compression (datad stats delta) — the honest "written to repo" number,
   *    pool-wide under concurrency. Drives the live waveform.
   *  - logicalProcessedMBps: the reconstructed logical image streamed to the
   *    store. For an incremental this is dominated by the prior full re-emitted
   *    from datad over localhost, so it is NOT a wire or repo-write rate.
   * Undefined when not measured yet (render as "—", never 0).
   */
  pipeline?: {
    sourceReadMBps?: number;
    netMBps?: number;
    repoWriteMBps?: number;
    logicalProcessedMBps?: number;
    /** Total guest bytes pulled this run (GB) — the real off-host data moved. */
    sourcePulledGB?: number;
    /** True while the repo-write rate is a pool-wide figure (a second backup is
     * ingesting concurrently), so the UI can caveat it. */
    repoWritePooled?: boolean;
    /** The limiting stage, inferred from pipe back-pressure vs upstream starve
     * timing; null until there is enough signal. "target" = repository can't
     * absorb fast enough; "source" = guest read is the limiter; "network" = the
     * LAN is. */
    bottleneck?: "source" | "network" | "target" | null;
  };
}

/* ------------------------------------------------------------------ */
/* Cross-hypervisor restore — disk-format + guest conversion planning   */
/* ------------------------------------------------------------------ */

/** Native virtual-disk format of each platform (+ the intermediate raw image). */
export type DiskFormat = "vhdx" | "vmdk" | "qcow2" | "raw";

export type ConversionConfidence = "high" | "medium" | "low";

export interface ConversionStep {
  /** Stable key for progress mapping: reconstruct | convert-format | adapt-guest | provision. */
  key: string;
  label: string;
  detail: string;
}

/**
 * The plan for restoring a VM captured on one hypervisor onto a different one:
 * which disk-format conversion runs, how the guest is adapted (drivers/firmware),
 * and how confident we are the result boots. Computed identically on the console
 * (to preview) and the appliance (to execute) via `@/lib/conversion`.
 */
export interface ConversionPlan {
  crossPlatform: boolean;
  sourcePlatform: Hypervisor;
  targetPlatform: Hypervisor;
  sourceFormat: DiskFormat;
  targetFormat: DiskFormat;
  formatChange: boolean;
  firmware: "bios" | "uefi";
  osFamily: OsFamily;
  /** Human description of the driver/boot adaptation. */
  driverStrategy: string;
  confidence: ConversionConfidence;
  steps: ConversionStep[];
  warnings: string[];
}

export type RestorePointType = "full" | "incremental";

export interface RestorePoint {
  id: string;
  /** The backup chain (job + VM + repository) this point belongs to. Deletion
   *  is chain-granular — every point sharing a chainId is removed together,
   *  never a single point on its own. */
  chainId: string;
  vmId: string;
  vmName: string;
  jobId: string;
  jobName: string;
  createdAt: string;
  type: RestorePointType;
  /** What this point occupies in the repository, after compression. */
  sizeGB: number;
  repositoryId: string;
  /** The real, uncompressed data behind `sizeGB` — what a restore writes back.
   *  null when the appliance has no figure: points written before the data
   *  mover reported one. */
  logicalGB: number | null;
  /** `sizeGB` ÷ `logicalGB`, as the mover measured it: 0.36 means the point
   *  occupies 36% of the data it came from. Lower is better; null when
   *  unknown. */
  compressionRatio: number | null;
  /** Zstd level 0–9 this point was written with, or null when unknown (older
   *  catalog entries predate the field). */
  compressionLevel: number | null;
  /** Whether the point's data is encrypted at rest, as the appliance recorded
   *  it when the point was written. null when it didn't say: that is "unknown",
   *  and reading it as "not encrypted" would be a claim nobody made. */
  encrypted: boolean | null;
  consistency?: BackupConsistency | null;
  consistencyReason?: string | null;
  gfsProtected: boolean;
  /**
   * This full point was produced by merging an existing chain (a synthetic
   * full), not by reading the VM again (an active full). Both are `type:
   * "full"` and both restore identically and anchor the incrementals that
   * follow — the distinction is where the bytes came from, which is what makes
   * it worth showing: a synthetic full moved no data off the source host.
   * From the orchestrator's `execution_type` ("SyntheticFull").
   */
  synthetic: boolean;
  /** Set on a copy a backup copy job made: where it was copied from. Its
   *  `jobId` is the copy job's own, and the copy restores like any point. */
  copySource?: RestorePointCopySource | null;
  /** Whether its backup session is locked against the hosts. */
  sessionLock?: RestorePointSessionLock | null;
  /** When the repository's Object Lock on this point ends (`immutability_expires_at`):
   *  until then the storage refuses to change or delete it. null when it was
   *  written without a lock. */
  lockedUntil?: string | null;
  /** The repository has not taken this point's manifest (`manifest_pending`):
   *  it restores from here, but a rebuild of the catalog from the repository
   *  would not find it. The appliance saves it again in a rescan or verify. */
  manifestPending?: boolean;
  /** Why the repository refused the manifest. */
  manifestError?: string | null;
  /** Set while the point is marked corrupt: a verify found its files damaged,
   *  or those of a point it builds on. The appliance refuses to restore it. */
  corruption?: RestorePointCorruption | null;
  /** Set while the appliance lists the point but does not restore it for
   *  another reason: its data is gone, or the point is on its way out. */
  withheld?: RestorePointWithheld | null;
  /** The environment the VM was backed up from, as the point records it. It
   *  outlives the environment: the name is what is left to show once the
   *  environment has been removed. */
  environmentId?: string | null;
  environmentName?: string | null;
}

/** Why a point that is not corrupt is not restored either (its `status`). */
export interface RestorePointWithheld {
  /** "missing": the repository no longer holds its data; "chainBroken": that of
   *  a point it builds on; "inBin": deleted, kept in the recycle bin;
   *  "deleting": being deleted, or waiting for the storage's lock to end. */
  state: "missing" | "chainBroken" | "inBin" | "deleting";
  /** "inBin": when the appliance deletes it for good. */
  purgeAfter: string | null;
}

/** Why a restore point is marked corrupt (`corruption` of the point). */
export interface RestorePointCorruption {
  /** "damaged": its own files; "dependent": those of a point it builds on. */
  kind: "damaged" | "dependent";
  foundAt: string | null;
  /** What the check found, in the appliance's words; none on a dependent point. */
  message: string | null;
}

/** A target-environment datastore, scoped to the hosts it's actually mounted on. */
export interface RestoreDatastoreOption {
  id: string;
  environmentId: string;
  name: string;
  hostIds: string[];
  /** Free/total space in bytes, or null when the appliance hasn't reported it
   *  (inventory scanned before capacity collection, or the plugin can't see it). */
  freeBytes: number | null;
  capacityBytes: number | null;
}

/** A target-environment network / virtual switch a restored VM's NIC can land on. */
export interface RestoreNetworkOption {
  id: string;
  environmentId: string;
  name: string;
  /** Hosts whose virtual switches expose this network. Empty means the scope is
   *  unknown (inventory discovered before per-host networks were collected), in
   *  which case the network is offered on every host rather than hidden. */
  hostIds: string[];
}

/** One of the source VM's own network adapters — kept distinct (not deduped
 *  by network name) so two NICs on the same source network still map as
 *  separate, individually-targetable rows in the restore wizard. */
export interface RestoreSourceNic {
  id: string;
  label: string;
  sourceNetwork: string | null;
  /** The adapter's MAC address, which tells apart adapters on one network. */
  macAddress?: string | null;
  /** Where the MAC address comes from: the restore point records it, or the
   *  VM in the inventory has it now (a point made before MACs were recorded). */
  macAddressSource?: "restore_point" | "inventory" | null;
  /** The adapter model the point records ("vmxnet3", "e1000e", "virtio"); null when it records none. */
  model?: string | null;
  connected: boolean;
}

/** A host of a candidate target environment, as the appliance lists it for a
 *  restore — every discovered host, also one that runs no VM yet (which the
 *  inventory tree leaves out, being built from VMs). */
export interface RestoreHostOption {
  id: string;
  environmentId: string;
  name: string;
}

/** A VM already present in a candidate target environment — used to flag a
 *  restored-VM name that would collide before the appliance rejects it. */
export interface RestoreExistingVmOption {
  id: string;
  environmentId: string;
  name: string;
}

/**
 * One of the source VM's virtual disks, as the restore point records it.
 *
 * A VM's disks do not all live on one datastore — a system disk on flash and a
 * database on bulk storage is the ordinary case — so a restore to a new
 * location has to be told where each SOURCE datastore goes, and how much space
 * that takes on each target. Both figures are here because which one applies
 * depends on the disk: a thin disk needs only what the backup actually holds,
 * a thick one needs its whole provisioned size (`_restore_disk_target_is_thin`
 * in abr-core).
 */
export interface RestoreSourceDisk {
  id: string;
  label: string;
  /** Provisioned size. Null when the point never recorded it. */
  capacityBytes: number | null;
  /** What the backup holds — only known for a point that holds the whole disk. */
  usedBytes: number | null;
  /** The source disk type ("vmfs_thin", …), which decides which of the two
   *  figures above a restore of it needs. */
  provisioning: string | null;
  /** The datastore the disk lived on, from its "[datastore] folder/disk.vmdk"
   *  path. Null when the point recorded no path for it. */
  sourceDatastore: string | null;
}

/** Where one of the source VM's datastores is restored to. `targetDatastoreId`
 *  is a target datastore's id, never its name. */
export interface RestoreDatastoreMapping {
  sourceDatastore: string;
  targetDatastoreId: string;
}

/**
 * Placement choices for a new-location restore, resolved against the actual
 * source VM and the candidate target environments — not free text. Fetched
 * per restore point (the source VM's networks live on its manifest, not the
 * live inventory, so they must come from the point being restored).
 */
export interface RestorePlacementOptions {
  /** The source VM's real network adapters, one entry per NIC. */
  sourceNics: RestoreSourceNic[];
  /** The source VM's disks, in the order the restore point lists them. */
  sourceDisks: RestoreSourceDisk[];
  datastores: RestoreDatastoreOption[];
  networks: RestoreNetworkOption[];
  /** VMs already registered in a candidate target environment, for a
   *  best-effort client-side name-uniqueness check. */
  existingVms: RestoreExistingVmOption[];
  /** Every host of every candidate target environment (`targets.hosts`). */
  hosts: RestoreHostOption[];
  /** The datastore the source VM lived on before backup. Only a starting
   *  point for "Automatic" — it means nothing on a target host that doesn't
   *  mount it, so never show it as the resolved value without checking. */
  originalDatastore: string | null;
  /** The host the source VM lived on before backup — see `originalDatastore`
   *  for the same caveat about a different target environment. */
  originalHost: string | null;
  /** Host id the appliance itself resolves "Automatic" to, and the datastore
   *  id it pairs with that host (`defaults.target_host_id` /
   *  `target_datastore_id`). Computed for the restore point's own environment
   *  only, so they don't apply once a different target is chosen. */
  defaultHostId: string | null;
  defaultDatastoreId: string | null;
  /** Environment the two defaults above were resolved against. */
  defaultEnvironmentId: string | null;
  /** The appliance's own starting mapping — every source datastore paired with
   *  the default target (`defaults.datastore_mappings`). Like the two defaults
   *  above it is resolved for the restore point's own environment only. */
  defaultDatastoreMappings: RestoreDatastoreMapping[];
  /** Whether a restore to a new location can keep the MAC addresses the point
   *  records (ABR-738), why not, and the switch's starting value. */
  preserveMac?: { available: boolean; reason: string | null; default: boolean };
  /** The source VM had a vTPM, as the point records it; null when the point does not say. */
  tpmEnabled?: boolean | null;
  /** The environments this point can be restored into (`targets.inventories`):
   *  those of the platform it was backed up from. What tells the platform of a
   *  VM whose own environment is gone. Absent from an appliance that does not
   *  list them. */
  targetEnvironmentIds?: string[];
}

export type RepositoryType =
  | "hardened-immutable"
  | "object-lock-s3"
  | "local"
  | "smb"
  | "nfs";

/** The four repository states (ABR-673). Critical: the storage answers but
 *  its last Verify failed. Unavailable: the appliance cannot reach the storage.
 *  The console keeps the restore points of either out of reach. */
export type RepositoryStatus = "healthy" | "warning" | "critical" | "unavailable";

export interface Repository {
  id: string;
  name: string;
  type: RepositoryType;
  path: string;
  capacityGB: number;
  /** For a local or SMB repository, the use of the whole volume it is on,
   *  other data and other repositories' backups included; for S3, its backups. */
  usedGB: number;
  /** What its backups take, from the appliance's catalog (`backup_bytes`);
   *  absent from older appliances and the demo. */
  backupGB?: number | null;
  /** Restore points whose manifest it has not taken (`catalog.pending_manifests`). */
  pendingManifests?: number;
  /** The volume it is on (`volume_id`), so totals count a shared disk once;
   *  null for S3 and absent from older appliances. */
  volumeId?: string | null;
  dedupRatio: number;
  status: RepositoryStatus;
  /** What the appliance warns about a reachable repository (`warnings`), e.g.
   *  a world-writable path or one the service account cannot write. Any of
   *  them makes the status "warning". Absent for a world that doesn't report it. */
  warnings?: string[];
  /** Why it cannot be used (`storage.error`), in the appliance's words: a disk
   *  or share that is not mounted, or what the last Verify found. Null for one
   *  that can; absent for a world that doesn't report it. */
  unavailableReason?: string | null;
  /** Recent daily usage in GB, oldest→newest, for the trend sparkline. */
  usageTrend: number[];

  /* ---- Advanced storage management (optional; live mode may omit) ---- */
  /** Repository is in maintenance — reads only, jobs paused. */
  maintenanceMode?: boolean;
  /** Sealed read-only (e.g. being decommissioned). */
  readOnly?: boolean;
  /** Last integrity scan / health check timestamp (ISO), null if never run. */
  lastScanAt?: string | null;
  /** Result of the last integrity scan. */
  integrityStatus?: "verified" | "scanning" | "issues" | "never";
  /** On-disk fragmentation, 0–100. */
  fragmentationPct?: number;
  /** Write throttle in MB/s; 0/undefined = unthrottled. */
  ioThrottleMBps?: number;
  /** Max concurrent tasks writing to this repository. */
  maxConcurrentTasks?: number;
  /** Underlying RAID level for local/hardened repos, e.g. "RAID-6". */
  raidLevel?: string;
  /** Backing drive model / media descriptor. */
  driveModel?: string;
  /** Per-repo default compression for new points. */
  compression?: "none" | "optimal" | "high";
  /** Physical bytes (GB) deleted but not yet reclaimed by GC. */
  pendingGcGB?: number;
  /** Object Lock as the appliance reports it back. Null for a repository whose
   *  backend has no such concept; mode "none" for one that could but doesn't. */
  immutability?: RepositoryImmutability | null;
  /** Whether this repository's backend can lock backups at all
   *  (`capabilities.supports_immutability` — object storage only today). */
  supportsImmutability?: boolean;
  /** Whether this repository's backend can merge a backup chain into a
   *  synthetic full (`capabilities.supports_synthetic_full`). The appliance
   *  decides it — a repository's `metadata.supports_synthetic_full` when set,
   *  otherwise whether it is an AltaStor-native local/S3 repository — and
   *  refuses a synthetic full against anything else with a 422, so this is the
   *  authority for which repositories the dialog may offer. Undefined for a
   *  world that doesn't report it (the demo simulation). */
  supportsSyntheticFull?: boolean;
  /** The share Hyper-V hosts reach the repository's folder by (abr-vhdx-tool
   *  writes Hyper-V backups there from the host). An SMB repository's own,
   *  whose storage the appliance reaches at `path`, where it mounts it; or,
   *  for a `shared` local repository, the one the appliance made for `path`. */
  share?: RepositoryShare | null;
  /** An SMB repository whose share the server mounts itself
   *  (`metadata.managed_mount`): added without a path, it needs an account. */
  mountedByServer?: boolean;
  /** The default repository (`default`): a new backup job stores here unless
   *  another one is picked. At most one; "Set as default" moves it. */
  isDefault?: boolean;
  /** The Initial Repo (`initial`): the local repository the appliance made at
   *  its first start. */
  isInitial?: boolean;
  /** A local repository the appliance shares over SMB (`support_hyperv`), so
   *  Hyper-V hosts can write to it: a hidden share with a generated account,
   *  in `share`. The appliance manages both; the password is never sent to
   *  the console. New local repositories are shared right away. */
  shared?: boolean;
  /** Whether its backup sessions are locked against the hosts. Null (or
   *  absent) for a repository the hosts do not write to through a share: S3,
   *  NFS, an unshared local folder, or a world that doesn't report it. */
  sessionLock?: RepositorySessionLock | null;
  /** Whether an S3 repository has its access key and secret key
   *  (`s3.access_key_masked`, `s3.has_secret_key`). The appliance signs in
   *  with nothing else, so it cannot use a repository that an earlier version
   *  added without them. Undefined for other types and for a world that
   *  doesn't report it. */
  s3HasKeys?: boolean;
  /** How the server reaches an S3 repository; absent for other types and for a
   *  world that doesn't report it. */
  s3?: RepositoryS3Settings;
  /** Why the appliance will refuse to delete this repository (`can_delete`
   *  false), so the console can say so before anyone confirms. Null when
   *  nothing stands in the way; absent for a world that doesn't report it. */
  deleteBlock?: RepositoryDeleteBlock | null;
}

/** What keeps a repository from being deleted: the jobs that still target it,
 *  the restore points still stored in it, and the appliance's own one-line
 *  reason (`delete_disabled_reason`). */
export interface RepositoryDeleteBlock {
  jobs: { id: string; name: string }[];
  restorePointCount: number;
  reason: string | null;
}

/** An SMB repository's folder as Windows sees it: \\server\share, where
 *  `share` may go on into a folder of the share. */
export interface RepositoryShare {
  server: string;
  share: string;
  /** The repository's own account: the one this appliance opens the share
   *  with, and the one the hosts get too unless there is a `hostUsername`.
   *  Null only for a share mounted by hand without one, which the hosts are
   *  given no account for: only vSphere jobs can use it. */
  username: string | null;
  /** The host account (`host_username`): the only account Hyper-V hosts and
   *  Proxmox VE nodes get when it is set, while `username` stays on this
   *  appliance. With it, each backup session is locked against the hosts once
   *  its backup is written. Null or absent when there is none. */
  hostUsername?: string | null;
}

/** A share as it is written: the password only travels this way, and an
 *  empty one on an edit keeps the stored one. */
export interface RepositoryShareInput extends Omit<RepositoryShare, "hostUsername"> {
  password?: string;
}

/** An SMB repository's host account as it is written. A null `username` on an
 *  edit removes the host account; an empty `password` keeps the stored one of
 *  the same account. */
export interface RepositoryHostAccountInput {
  username: string | null;
  password?: string;
}

/** How many of a repository's backup sessions are locked against the hosts,
 *  wait for their first lock (written before the repository was locked, or
 *  just finished), and failed their last attempt (tried again in the
 *  background). */
export interface SessionLockCounts {
  locked: number;
  pending: number;
  failed: number;
}

/**
 * Whether a repository's backup sessions are locked against the Hyper-V hosts
 * and Proxmox VE nodes (`session_lock`). Locked means: once a backup is
 * written, the account the hosts open the share with keeps only Read on it,
 * so a compromised hypervisor cannot change or delete the backups written
 * before. An SMB repository is locked by giving it a host account; a local
 * repository this appliance shares, by protecting its share.
 */
export interface RepositorySessionLock {
  enabled: boolean;
  /** The account the hosts open the share with; null when the repository has
   *  none (a share mounted by hand without an account). */
  hostsAccount: string | null;
  /** With `enabled`: the sessions of its restore points by lock state. */
  sessions: SessionLockCounts | null;
  /** The appliance's own sentence about it. It names CLI commands, so the
   *  console words its own from the fields above and keeps this for a tooltip. */
  message: string | null;
}

/** A restore point's backup session as the lock left it (`session_lock`).
 *  Absent for a session that is not locked yet: in a repository without
 *  locks, or one written before the repository was locked, which the
 *  appliance locks in the background. */
export interface RestorePointSessionLock {
  /** "locked": the hosts can no longer change the session's files.
   *  "failed": the last attempt failed; the appliance tries again. */
  state: "locked" | "failed";
  /** When it was locked, or when the attempt failed. */
  at: string | null;
  /** Why the last attempt failed. */
  error: string | null;
}

/**
 * S3 Object Lock retention modes the appliance accepts (`IMMUTABILITY_MODES`
 * on the orchestrator).
 *
 * - "governance" — a principal holding `s3:BypassGovernanceRetention` can lift
 *   a lock early. The usual choice: ransomware-proof against a compromised
 *   backup account, still recoverable by a deliberate admin.
 * - "compliance" — nobody, including the account root, can shorten or remove a
 *   lock before it expires. Storage is paid for until then, whatever happens.
 */
export type ImmutabilityMode = "none" | "governance" | "compliance";

/** Object Lock settings on an S3 repository. */
export interface RepositoryImmutability {
  mode: ImmutabilityMode;
  /** Days a written backup stays locked. Always 0 when mode is "none", and at
   *  least 1 otherwise — the appliance rejects any other pairing. */
  retentionDays: number;
}

/** The orchestrator's ceiling on a lock (MAX_IMMUTABILITY_RETENTION_DAYS). */
export const MAX_IMMUTABILITY_RETENTION_DAYS = 36500;

/** An S3 repository's connection as the server reports it: its keys never,
 *  only a masked access key. */
export interface RepositoryS3Settings {
  bucket: string;
  prefix: string;
  region: string;
  endpointUrl: string;
  /** Empty without an access key. */
  accessKeyMasked: string;
  pathStyle: boolean;
  verifyTls: boolean;
}

/** What an edit changes of it: what is left out stays as it is. */
export interface RepositoryS3Edit {
  /** Empty for AWS itself. */
  endpointUrl?: string;
  pathStyle?: boolean;
  accessKey?: string;
  secretKey?: string;
}

/** S3 connection settings for an object-storage repository. Required when a
 *  repository is created with type "object-lock-s3". */
export interface S3RepositoryConfig {
  bucket: string;
  prefix?: string;
  region?: string;
  endpointUrl?: string;
  accessKey?: string;
  secretKey?: string;
  /** Path-style addressing (host/bucket) instead of virtual-hosted. Defaults
   *  to true when a custom endpoint is set (MinIO/Ceph/Wasabi). */
  pathStyle?: boolean;
  /** Verify the endpoint's TLS certificate. Defaults to true. */
  verifyTls?: boolean;
  /** Object Lock retention applied to every backup written here. Omitted or
   *  mode "none" leaves backups deletable. */
  immutability?: RepositoryImmutability;
}

/** Payload for creating a repository (POST /repositories). */
export interface CreateRepositoryInput {
  name: string;
  type: RepositoryType;
  /** Empty for an SMB share the server is to mount itself. */
  path: string;
  capacityGB: number;
  /** Present only when type is "object-lock-s3". */
  s3?: S3RepositoryConfig;
  /** SMB repositories only: the share Hyper-V hosts write through. */
  share?: RepositoryShareInput;
  /** SMB repositories only, optional: the host account. */
  hostAccount?: RepositoryHostAccountInput;
  /** Add a location another server wrote into lately, as when this one replaces it. */
  force?: boolean;
}

/** What the SMB connection test sends: the share as the hosts reach it, the
 *  folder it is mounted at (empty: the server mounts it for the test), and its
 *  accounts. */
export interface SmbConnectionTestInput {
  path: string;
  share: RepositoryShareInput;
  hostAccount?: RepositoryHostAccountInput;
}

/** One probe run by the appliance's real S3 connectivity test. */
export interface S3ConnectionCheck {
  name: string;
  /** "warning": passed, with something left to do by hand (the locked-session
   *  probe that could not remove its probe folder). */
  status: "ok" | "failed" | "skipped" | "warning";
  message?: string;
}

/** Result of testing S3 credentials/connectivity before a repository exists —
 *  a real round trip through the appliance's native storage tool, not a
 *  client-side format check. */
export interface S3ConnectionTestResult {
  ok: boolean;
  message: string;
  checks: S3ConnectionCheck[];
}

/**
 * What a repository's Object Lock configuration does to the data in it — the
 * appliance's own `immutability_effect` block, returned by repository create,
 * patch and `POST /repositories/{id}/verify-immutability`.
 *
 * The split matters: `effect` describes what happens to backups written FROM
 * NOW ON, `limitations` what the configuration cannot reach — above all the
 * restore points already stored, which keep whatever retention they were
 * written with until `applyRepositoryImmutability` puts them under the current
 * one. `warnings` are mismatches against the jobs that write here (a lock
 * shorter than a job's retention leaves a window where its backups are still
 * needed but deletable; a lock longer than it holds storage the job wanted
 * freed).
 */
export interface ImmutabilityEffect {
  previous: RepositoryImmutability;
  current: RepositoryImmutability;
  /** Whether this report describes a change, or just restates the setting. */
  changed: boolean;
  /** Restore points already in the repository when the change was made. */
  existingRestorePoints: number;
  /** Whether those points are covered by `current`. Always false until
   *  `applyRepositoryImmutability` has been run against them. */
  existingDataProtected: boolean;
  effect: string[];
  limitations: string[];
  warnings: string[];
}

/** Result of validating a repository that already exists — `POST
 *  /repositories/{id}/verify` (the whole repository) or `.../verify-immutability`
 *  (its Object Lock configuration, with the effect report attached). */
export interface RepositoryValidationResult {
  ok: boolean;
  message: string;
  checks: S3ConnectionCheck[];
  /** Only from the immutability endpoint. */
  immutabilityEffect?: ImmutabilityEffect | null;
  /** What a verify did about manifests the repository had not taken. */
  manifests?: ManifestOutcome | null;
  /** What a verify found that does not fail it, such as another server that
   *  writes into the repository. */
  warnings?: string[];
}

/** Manifests a verify or rescan stored in a repository that did not hold them,
 *  and the restore points whose manifest it still refuses. */
export interface ManifestOutcome {
  saved: number;
  /** The reasons, each once, with how many restore points have it. */
  failed: { message: string; count: number }[];
}

/** What a rescan found (`POST /repositories/{id}/rescan`). */
export interface RepositoryScanReport {
  manifests: ManifestOutcome | null;
  /** Backup sessions in its folder that the catalog does not know. */
  sessionsNotInCatalog: number;
  warnings: string[];
}

export type RepositoryScanResult = { ok: true; report: RepositoryScanReport } | { ok: false; message: string };

/** Result of `POST /repositories/{id}/apply-immutability`: putting the backups
 *  ALREADY stored in a repository under its current Object Lock setting. */
export interface ApplyImmutabilityResult {
  ok: boolean;
  message: string;
  immutability: RepositoryImmutability;
  restorePointCount: number;
  updatedRestorePoints: number;
  failedRestorePoints: number;
  /** The lock periods actually written. A point's lock covers the repository's
   *  configured period plus its job's full-backup cycle, so a repository with
   *  several jobs writing to it yields several figures. */
  actualRetentionDays: number[];
}

/* ------------------------------------------------------------------ */
/* Async VM replication                                                 */
/* ------------------------------------------------------------------ */

/**
 * Where a replication job maintains its replica. Unlike a backup (which writes
 * restore points to a repository), replication keeps a ready-to-run copy of the
 * VM on a target host.
 */
export interface ReplicaTarget {
  environmentId: string;
  hostId?: string;
  /** Prefix for the replica VM name, e.g. "replica-". */
  namePrefix: string;
}

export type ReplicaState =
  | "seeding" // initial full copy in progress
  | "ready" // in sync, powered off, waiting to fail over
  | "syncing" // an incremental sync is running
  | "failover" // powered on and serving (DR active)
  | "failback" // returning control to the source
  | "error";

export interface ReplicaPoint {
  id: string;
  createdAt: string;
  type: RestorePointType;
}

/** A ready-to-run replica of a source VM, maintained on a target host. */
export interface Replica {
  id: string;
  jobId: string;
  jobName: string;
  sourceVmId: string;
  sourceVmName: string;
  guestOs: string;
  osFamily: OsFamily;
  sourcePlatform: Hypervisor;
  targetEnvironmentId: string;
  targetEnvironmentName: string;
  targetHostId: string | null;
  targetHostName: string | null;
  targetPlatform: Hypervisor;
  replicaName: string;
  state: ReplicaState;
  /** ISO of the last successful sync, or null while seeding. */
  lastSyncAt: string | null;
  /** Recovery points kept on the replica, newest last. */
  points: ReplicaPoint[];
  /** The recovery point the replica is running from after a failover. */
  activePointId: string | null;
  sizeGB: number;
  createdAt: string;
  /** True while the replica VM is powered on (during failover). */
  poweredOn: boolean;
}

export type AlertSeverity = "info" | "success" | "warning" | "critical";
export type AlertCategory = "job" | "threat" | "system" | "capacity";

export interface Alert {
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  entityType?: "vm" | "job" | "repository" | "session";
  entityId?: string;
}

export type ThreatType =
  | "change-rate"
  | "encryption-pattern"
  | "mass-deletion"
  | "new-extension"
  | "honeypot";

export type ThreatStatus = "active" | "investigating" | "contained" | "dismissed";

export interface Threat {
  id: string;
  type: ThreatType;
  severity: "low" | "medium" | "high";
  status: ThreatStatus;
  vmId: string;
  vmName: string;
  detectedAt: string;
  title: string;
  description: string;
  /** e.g. "+412% change rate" — short metric chip. */
  metric: string;
}

export type LogLevel = "debug" | "info" | "warn" | "error" | "success";

export interface LogLine {
  id: string;
  ts: string;
  level: LogLevel;
  message: string;
  vmName?: string;
  /** The orchestrator component that emitted the line (e.g. "engine",
   *  "session", "copy") — see `_append_task_log` on the backend. */
  component?: string;
}

export interface ActivityPoint {
  /** ISO date (day granularity). */
  date: string;
  success: number;
  warning: number;
  failed: number;
}

export interface DashboardSummary {
  totalVms: number;
  protectedVms: number;
  warningVms: number;
  unprotectedVms: number;
  /** % of VMs protected. */
  /** Null: not known, as the role may not see the backups. */
  protectionCoverage: number | null;
  /** Success rate across last-24h sessions. Null when no sessions ran in the window — not vacuously 100%. */
  successRate24h: number | null;
  sessions24h: number;
  failed24h: number;
  totalRestorePoints: number;
  /** Aggregate repo capacity. */
  capacityGB: number;
  usedGB: number;
  activeThreats: number;
  dataProtectedGB: number;
  activityTimeline: ActivityPoint[];
}

/* ------------------------------------------------------------------ */
/* Appliance settings (server-backed in live mode, localStorage in sim) */
/* ------------------------------------------------------------------ */

export type Density = "comfortable" | "compact";
export type MailEncryption = "none" | "starttls" | "ssl";
export type WebhookKind = "slack" | "teams" | "discord" | "generic";
export type UpdateChannel = "stable" | "beta";
export type UserRole = "admin" | "operator" | "viewer";
export type UserStatus = "active" | "invited" | "disabled";
export type Compression = "none" | "optimal" | "high";

export interface GeneralSettings {
  applianceName: string;
  hostname: string;
  organization: string;
  contactEmail: string;
  timezone: string;
  timeFormat: "12h" | "24h";
  dateFormat: "iso" | "us" | "eu";
}

/** Console UI languages. The single source of truth for the set of codes is
 *  `src/i18n/languages.ts`; this mirrors it for typing. */
export type Language = "en" | "de" | "fr" | "es";

/** How the console writes a day. "D MMM YYYY" spells the month ("4 Nov
 *  2026"), which no reader can take for another day; it is the default.
 *  "MMM D, YYYY" spells it first, the American way ("Nov 4, 2026"). */
export type DateFormat = "D MMM YYYY" | "MMM D, YYYY" | "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY";
/** How the console writes a time of day. */
export type TimeFormat = "24h" | "12h";

/** Browser-local presentation prefs — never sent to the appliance. */
export interface AppearanceSettings {
  density: Density;
  reduceMotion: boolean;
  accent: AccentKey;
  sidebarAutoCollapse: boolean;
  language: Language;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

export interface EmailSettings {
  enabled: boolean;
  smtpHost: string;
  smtpPort: number;
  encryption: MailEncryption;
  username: string;
  fromAddress: string;
  recipients: string[];
}

export interface Webhook {
  id: string;
  name: string;
  kind: WebhookKind;
  url: string;
  enabled: boolean;
}

export interface NotificationEvents {
  jobFailure: boolean;
  jobSuccess: boolean;
  capacityWarning: boolean;
  restoreCompleted: boolean;
}

export interface NotificationSettings {
  email: EmailSettings;
  webhooks: Webhook[];
  events: NotificationEvents;
}

export interface SecuritySettings {
  mfaRequired: boolean;
  passwordMinLength: number;
  auditRetentionDays: number;
  autoLockThreatResponse: boolean;
}

export interface StorageDefaults {
  compression: Compression;
  dedup: boolean;
  gcSchedule: "hourly" | "daily" | "weekly";
  capacityWarnPct: number;
  capacityCriticalPct: number;
  archiveTierEnabled: boolean;
  archiveAfterDays: number;
  globalThrottleMBps: number;
}

export interface NetworkSettings {
  ipMode: "dhcp" | "static";
  address: string;
  gateway: string;
  dns: string[];
  ntpServers: string[];
  proxyUrl: string;
  managementPort: number;
}

export interface UpdateSettings {
  channel: UpdateChannel;
  autoCheck: boolean;
  autoInstall: boolean;
  maintenanceWindow: string; // "HH:mm-HH:mm"
}

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  mfaEnabled: boolean;
  lastActiveAt: string | null;
}

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scopes: "read-only" | "full-access";
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AppSettings {
  general: GeneralSettings;
  appearance: AppearanceSettings;
  notifications: NotificationSettings;
  security: SecuritySettings;
  storageDefaults: StorageDefaults;
  network: NetworkSettings;
  updates: UpdateSettings;
  users: UserAccount[];
  apiTokens: ApiToken[];
}

/**
 * The appliance-persisted subset of settings — everything except `appearance`,
 * which is a per-browser presentation preference. GET/PUT /settings round-trips
 * this shape; the client keeps `appearance` local and merges the rest.
 */
export type ApplianceSettings = Omit<AppSettings, "appearance">;

/* ------------------------------------------------------------------ */
/* Audit trail                                                         */
/* ------------------------------------------------------------------ */

export type AuditCategory =
  | "auth"
  | "job"
  | "repository"
  | "restore"
  | "settings"
  | "user"
  | "storage"
  | "system";

export type AuditSeverity = "info" | "notice" | "warning" | "critical";

export interface AuditActor {
  name: string;
  email: string;
  role: UserRole;
}

export interface AuditEvent {
  id: string;
  ts: string;
  actor: AuditActor;
  action: string;
  category: AuditCategory;
  target?: string;
  detail: string;
  severity: AuditSeverity;
  ip: string;
}

/* ------------------------------------------------------------------ */
/* Metrics history (Reports time-series)                               */
/* ------------------------------------------------------------------ */

/** One daily snapshot of estate-wide metrics, appended by the appliance. */
export interface MetricSnapshot {
  /** ISO date (day granularity). */
  date: string;
  usedGB: number;
  capacityGB: number;
  logicalGB: number;
  storedGB: number;
  success: number;
  warning: number;
  failed: number;
  throughputMBps: number;
}

/* ------------------------------ history limits ----------------------------- */

/** How long the appliance keeps finished sessions and audit records (ABR-701,
 *  `/system/history`). 0 turns a limit off; sessions keep at least one. */
export interface HistoryLimits {
  sessionDays: number;
  sessionCount: number;
  auditDays: number;
  auditCount: number;
}

/** What one kind of history holds now, and the last clean-up of it. */
export interface HistoryCollection {
  records: number;
  oldestAt: string | null;
  lastSweepAt: string | null;
  lastRemoved: number | null;
}

/** Settings → History: the limits in force, their defaults and the records. */
export interface HistorySettings extends HistoryLimits {
  defaults: HistoryLimits;
  /** No limit was ever set, so the defaults apply. */
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  sessions: HistoryCollection;
  audit: HistoryCollection;
}

/** A change of the limits: some of them, or back to the defaults. */
export type HistoryLimitsPatch = Partial<HistoryLimits> | { useDefaults: true };

/** A saved change, or with `dryRun` only how many records it removes now. */
export interface HistoryUpdateResult {
  settings: HistorySettings;
  toRemove: { sessions: number; audit: number };
}

/* -------------------------- repository rebuild --------------------------- */

/** What the rebuild of a repository takes: a dry run changes nothing. */
export interface RebuildRequest {
  dryRun: boolean;
  /** The password of the repository's configuration backup, to take what it recorded. */
  configBackupPassword?: string;
  /** Which one. Left out: this server's newest. */
  configBackup?: ConfigBackupChoice;
  /** A server without restore points goes on as this one, and takes its sessions. */
  adoptServerId?: string;
}

export interface RebuildRecord {
  id: string;
  name: string;
  /** Where its settings come from. */
  source: "config-backup" | "job-definitions" | "manifest";
  kind?: string;
  /** A recreated inventory: the inventory backup its name, cluster and nodes came from. */
  inventoryBackup?: string;
}

export interface RebuildReport {
  dryRun: boolean;
  sessionId: string | null;
  sessionsFound: number;
  alreadyRegistered: number;
  points: number;
  fromConfigBackup: number;
  missing: number;
  chainBroken: number;
  chains: number;
  orphan: number;
  foreign: number;
  unreadable: number;
  jobs: RebuildRecord[];
  inventories: RebuildRecord[];
  /** Chain IDs of encrypted backups whose key the catalog lacks. */
  chainsWithoutKeys: string[];
  brokenLinks: { session: string; reason: string }[];
  skipped: { session: string; kind: string; reason: string }[];
  /** Sessions of other servers, by server ID. */
  foreignServers: { serverId: string; sessions: number }[];
  /** How many configuration backups the repository holds that this server
   *  could take; 0 when one was used. */
  unusedConfigBackups: number;
  /** The configuration backup the rebuild took from. */
  usedConfigBackup: Pick<ConfigBackupCopy, "name" | "serverId" | "serverName" | "createdAt"> | null;
  jobDefinitionsAt: string | null;
  gfsRestored: number;
  binRestored: number;
  repositorySettings: string[];
  /** Inventory backups found in the repository (ABR-813): of how many
   *  inventories, how many recreated inventories took their name, cluster and
   *  nodes from one, and what could not be read. */
  inventoryBackups: { inventories: number; used: number; problems: string[] } | null;
}

/** What trying encryption keys on a chain's restore points did. */
export interface KeyReport {
  restorePoints: number;
  alreadyKeyed: number;
  keyed: number;
  unmatched: number;
  unreadable: number;
}

export type RebuildResult =
  | { ok: true; report: RebuildReport }
  /** `lostSessionId`: the server stopped answering while this rebuild ran, so how it went is not known. */
  | { ok: false; message: string; sessionId?: string; lostSessionId?: string };
export type KeyResult = { ok: true; report: KeyReport } | { ok: false; message: string };
