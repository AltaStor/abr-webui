// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Shared contract between the two world drivers:
 *  - "live": the console is a client of a backup server — filled by a poll over
 *    REST, mutations are API calls.
 *  - "sim": the original in-browser demo world — seeded data + a 1.2 s tick.
 *
 * Components only ever see `WorldState`; they cannot tell the drivers apart.
 * Every mutation is async in the contract (the sim driver resolves instantly).
 */
import type { ReadOptions } from "@/services/api.http";
import type {
  HistoryLimitsPatch,
  HistorySettings,
  HistoryUpdateResult,
  AccentKey,
  Alert,
  ApplyImmutabilityResult,
  AuditEvent,
  BackupCopySettings,
  BackupJob,
  CatalogImportResult,
  ConfigBackupJobInput,
  InventoryBackupCheck,
  InventoryBackupDiff,
  InventoryBackupFiles,
  InventoryBackupGuide,
  InventoryBackupGuideRequest,
  InventoryBackupJobInput,
  InventoryBackupJobSaved,
  InventoryBackupList,
  InventoryBackupRef,
  ConfigBackupChoice,
  CreateEnvironmentInput,
  CreateRepositoryInput,
  Environment,
  FullBackupSchedule,
  Host,
  ImmutabilityEffect,
  JobHistory,
  JobOptions,
  LogLine,
  MetricSnapshot,
  Replica,
  ReplicationInput,
  Repository,
  RepositoryImmutability,
  RepositoryHostAccountInput,
  RepositoryS3Edit,
  RepositoryShareInput,
  RepositoryValidationResult,
  RestorePlacementOptions,
  RestorePoint,
  Retention,
  RetentionRunResult,
  S3ConnectionCheck,
  S3ConnectionTestResult,
  S3RepositoryConfig,
  SmbConnectionTestInput,
  Schedule,
  Session,
  Threat,
  VM,
  VsphereApi,
  WinrmProtocol,
  KeyResult,
  RebuildRequest,
  RebuildResult,
  RepositoryConfigBackups,
  RepositoryScanResult,
  StoredConfigBackup,
  VmJobType,
} from "@/types";

export type WorldMode = "live" | "sim";

/** What the live driver reads from the server: "inventory" is the hosts and
 *  VMs, "backups" their restore points. */
export type WorldList =
  | "environments"
  | "inventory"
  | "backups"
  | "jobs"
  | "sessions"
  | "alerts"
  | "repositories";

/** A list the server could not give the last time it was asked. The console
 *  goes on asking, and shows what it had before. */
export interface FailedRead {
  list: WorldList;
  /** The server's reason; null: it gave no answer. */
  message: string | null;
  /** There is nothing from before: the list was never read. */
  neverRead: boolean;
}

export interface WorldData {
  environments: Environment[];
  hosts: Host[];
  vms: VM[];
  jobs: BackupJob[];
  /** The sessions the console holds: the newest page (see api.http
   *  SESSION_PAGE_SIZE), those of the runs still going, and what
   *  `loadOlderSessions` added. Screens that summarise "all runs" are
   *  summarising this; a job's page reads its own (`readJobHistory`). */
  sessions: Session[];
  /** How many sessions the appliance has in total, from the page envelope —
   *  so a screen can say what it is *not* showing. */
  sessionsTotal: number;
  /** Whether older sessions remain unfetched. */
  sessionsHasMore: boolean;
  /** True while `loadOlderSessions` is in flight. */
  sessionsLoadingMore: boolean;
  restorePoints: RestorePoint[];
  repositories: Repository[];
  alerts: Alert[];
  threats: Threat[];
  /** Appliance audit trail (server-backed in live mode). */
  auditEvents: AuditEvent[];
  /** Daily estate-wide metric snapshots for Reports. */
  metricsHistory: MetricSnapshot[];
  /** Ready-to-run replicas maintained by replication jobs. */
  replicas: Replica[];
}

/** Failover options for a replica. */
export interface FailoverInput {
  /** Planned = graceful (final sync, then power off source); unplanned = DR now. */
  planned: boolean;
  /** Recovery point to fail over to; defaults to the latest. */
  pointId?: string;
}

/** Editable repository fields for the edit dialog / world action. */
export interface RepositoryEdit {
  name?: string;
  capacityGB?: number;
  compression?: "none" | "optimal" | "high";
  ioThrottleMBps?: number;
  maxConcurrentTasks?: number;
  maintenanceMode?: boolean;
  /** Object Lock. Omitted leaves the repository's setting untouched; included,
   *  it replaces it — mode "none" turns the lock off for future backups. */
  immutability?: RepositoryImmutability;
  /** An SMB repository's share for Hyper-V hosts. Omitted leaves it as it
   *  is; an SMB repository is never without one. */
  share?: RepositoryShareInput;
  /** An SMB repository's host account. Omitted leaves it as it is; a null
   *  username removes it. */
  hostAccount?: RepositoryHostAccountInput;
  /** An S3 repository's keys and endpoint. The server checks them against the
   *  bucket before it saves them. */
  s3?: RepositoryS3Edit;
}

/** Editable environment fields for the edit dialog / world action. */
export interface EnvironmentEdit {
  name?: string;
  endpoint?: string;
  port?: number;
  protocol?: WinrmProtocol;
  username?: string;
  password?: string;
  /** Skip TLS certificate verification (self-signed lab certs). */
  insecure?: boolean;
  /** vSphere only: the environment's own API, or "inherit" for the server-wide one. */
  vsphereApi?: VsphereApi | "inherit";
  /** vSphere only: the environment's own VDDK library file, or "inherit" for the server-wide one. */
  vddkLibrary?: string;
}

/** A backup job referencing an environment/repository that blocks its deletion. */
export interface BlockingJobRef {
  id: string;
  name: string;
}

/** Outcome of asking the appliance to verify one or more stored backup chains.
 *  Each chain is its own run, so the ids come back as a list: a VM's backups
 *  within one job normally live in a single chain, but span two when the job's
 *  target repository changed part-way through that VM's history. */
export type VerifyBackupResult =
  | { ok: true; sessionIds: string[] }
  | { ok: false; message: string };

/** What a synthetic full should merge, and where the result should land. */
export interface SyntheticFullInput {
  /** The job owning the chain. The appliance starts the run per JOB, not per
   *  chain, so every VM the job covers gets a synthetic full of its own. */
  jobId: string;
  /** The VM whose chain the operator was looking at. The appliance does not
   *  take it (there is no per-VM start), so it is carried only to identify
   *  this VM's session among the ones the run creates. */
  vmId: string;
  /** Where to write the merged full. Omitted, it lands in the job's own
   *  repository, alongside the chain it was merged from. */
  targetRepositoryId?: string;
}

/**
 * Outcome of starting a synthetic full.
 *
 * `sessionIds` is every session the run created — one per VM in the job — and
 * `sessionId` is this VM's, the one the dialog follows. `message` on failure is
 * the appliance's own refusal (an unmergeable repository, a job that is already
 * running), which the dialog shows rather than a generic "couldn't start".
 */
export type SyntheticFullStartResult =
  | { ok: true; sessionId: string | null; sessionIds: string[] }
  | { ok: false; message: string };

/**
 * Outcome of creating or editing a repository.
 *
 * Not `Repository | null`: the appliance refuses an unusable Object Lock
 * configuration with a 422 that names the individual probes that failed
 * (`_assert_immutability_is_usable`), and a null throws that away — leaving the
 * dialog to say "something went wrong" about a bucket that told it exactly what
 * was wrong. `immutabilityEffect` is the appliance's account of what the
 * setting now does, and what it cannot reach.
 */
export type RepositoryWriteResult =
  | {
      ok: true;
      repository: Repository;
      immutabilityEffect: ImmutabilityEffect | null;
      /** Create only: why a new local repository could not be shared (it is
       *  added unshared). */
      shareError?: string | null;
      /** Create only: the backup sessions the location already held. */
      foundSessions?: number;
      foundServer?: string | null;
    }
  | { ok: false; message: string; checks: S3ConnectionCheck[]; code?: string };

/** Outcome of protecting a local repository's share, or of taking the
 *  protection off: the repository read back, what the appliance found when it
 *  proved the share, and what it warns about (turning it off). */
export type ShareProtectionResult =
  | { ok: true; repository: Repository; message: string | null; warnings: string[] }
  | { ok: false; message: string; checks: S3ConnectionCheck[] };

/** Outcome of a repository delete — the guard reasons are surfaced to the UI. */
export type RepoDeleteResult =
  | { ok: true }
  | { ok: false; reason: "jobs"; jobs: BlockingJobRef[] }
  /** 409 `repository_has_backups`: restore points are still stored in it. */
  | { ok: false; reason: "backups"; restorePointCount: number }
  | { ok: false; reason: "error"; message: string };

/** Outcome of an environment delete — the guard reasons are surfaced to the UI. */
/** What a rescan of one environment came to. `reason` is the appliance's own
 *  account of a failed discovery ("Hyper-V host … rejected the credentials for
 *  …"), so the operator is not sent to look for a network fault that is not
 *  there. */
export type RescanOutcome = { ok: true; vmCount: number } | { ok: false; reason: string | null };

export type EnvDeleteResult =
  /** `warnings`: what the appliance could not clean up, such as a Proxmox VE
   *  cluster that kept AltaStor's API token and SSH key. */
  | { ok: true; warnings?: string[] }
  /** 409 `inventory_in_use`: the jobs that target it, and how many of its
   *  runs are still going (either one blocks the removal). */
  | { ok: false; reason: "jobs"; jobs: BlockingJobRef[]; sessions: number }
  | { ok: false; reason: "error"; message: string };

/** Outcome of a single restore-point delete. */
export type RestorePointDeleteResult =
  /** `held`: the storage kept some of the points under Object Lock; they are
   *  marked for deletion and go once the lock ends, `until`.
   *  `kept`: the points left the lists but their data is still in the
   *  repository, with the appliance's account of why. */
  | { ok: true; held?: { pointIds: string[]; until: string | null }; kept?: { message: string; recycleBin: boolean } }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "gfs-protected" }
  /** The repository's disk is not mounted, so the data cannot be deleted.
   *  Forced, the points leave the catalog without it. */
  | { ok: false; reason: "disk-away"; message: string }
  | { ok: false; reason: "error"; message: string };

/** A configuration backup action on a repository: what it answered, or the
 *  appliance's refusal, whose `code` tells a wrong password from the rest. */
export type ConfigBackupOutcome<T> = { ok: true; value: T } | { ok: false; message: string; code: string | null };

export interface CreateJobInput {
  name: string;
  type: VmJobType;
  description?: string;
  vmIds: string[];
  /** Backup jobs: the environment the VMs are in. */
  environmentId?: string | null;
  scopeSummary: string;
  repositoryId: string;
  schedule: Schedule;
  /** Backup jobs only: no regular schedule, so `schedule` is not sent and the
   *  job runs only when started (besides its full schedules). */
  manual?: boolean;
  /** Backup jobs only. Omitted or null: the job has no such schedule. */
  activeFullSchedule?: FullBackupSchedule | null;
  syntheticFullSchedule?: FullBackupSchedule | null;
  retention: Retention;
  options: JobOptions;
  accent: AccentKey;
  /** For backup copy jobs — what they copy, how and when. */
  copy?: BackupCopySettings;
  /** For replication jobs — what they replicate, where to and when. */
  replication?: ReplicationInput;
}

/** A change to a job. A replication job's settings go as the form's input,
 *  which the appliance resolves into the job's `replication`. */
export type JobPatch = Partial<Omit<BackupJob, "replication" | "type" | "configBackup">> & {
  type?: VmJobType;
  replication?: ReplicationInput;
};

/** What came of starting a job. */
export interface RunOutcome {
  /** Null when the job did not start. */
  sessionId: string | null;
  /** Why not, in the server's words; null when it gave no reason. */
  message: string | null;
}

/** What deleting a job did beyond removing it. */
export interface JobDeleteOutcome {
  /** Replication jobs: the replica VM was deleted with the job. */
  replicaDeleted: boolean;
  /** The appliance's own account of it, when it gave one. */
  message: string | null;
}

export interface RestoreInput {
  vmId: string;
  vmName: string;
  restorePointId: string;
  destination: "original" | "new-location";
  /** Required by the wizard for new-location restores; forwarded to the appliance. */
  targetEnvId?: string;
  /** Name for the restored VM. Empty ⇒ the appliance defaults to "<source>-restored". */
  newName?: string;
  /** Host within the target environment. Empty ⇒ the appliance picks one. */
  targetHostId?: string;
  /** Target datastore name/id. Empty ⇒ the appliance picks one. */
  datastore?: string;
  /** Source-NIC → target-network id pairs, one per source adapter. Empty ⇒
   *  automatic mapping. */
  networkMappings?: { nicId: string; target: string }[];
  /** Source-datastore → target-datastore id pairs, one per datastore the source
   *  VM's disks live on. `datastore` above is the default the rest fall back
   *  to; this is what places a VM whose disks span several datastores. */
  datastoreMappings?: { sourceDatastore: string; target: string }[];
  /** Power the restored VM on once the restore completes. */
  powerOn?: boolean;
  /** Keep the MAC addresses the restore point records; new-location restores only (ABR-738). */
  preserveMacAddresses?: boolean;
  /** False leaves the new VM's network adapters disconnected; new-location restores only (ABR-825). */
  connectNics?: boolean;
  /** Authorizes an in-place restore (destination "original" against a VM
   *  that still exists) — the appliance requires this explicitly since it
   *  destroys the live original once the replacement is fully written. Set
   *  once the wizard's typed-confirmation step is satisfied. */
  force?: boolean;
  /** Decrypts this restore point with a key the operator supplies instead of
   *  the one the catalog holds. Empty ⇒ the appliance resolves its own (the
   *  point's key, then the source job's — `_resolve_restore_encryption_key`).
   *  This is the path that survives a lost catalog: the data carries no key,
   *  so a restore with the escrowed key is what recovers it. */
  encryptionKey?: string;
}

export interface WorldState extends WorldData {
  /** The lines of the logs on the screen (see `watchLog`): the last ones of a
   *  run still going, all of one that is over. The demo world: of every run. */
  liveLogs: Record<string, LogLine[]>;
  /** Counts the changes of the lists: the dashboard is computed again after each. */
  revision: number;

  mode: WorldMode;
  /** The server answered the last time it was asked. The demo world: always. */
  connected: boolean;
  /** The server was asked and did not answer; false until it was asked. */
  unanswered: boolean;
  /** First data load finished (sim: immediately on start), but for the
   *  repositories: see `repositoriesReady`. */
  ready: boolean;
  /** The repositories were read once. They load on their own: the appliance
   *  looks at each one's storage before it answers, so a share that does not
   *  respond holds their list for many seconds. Until then an empty
   *  `repositories` says nothing about what the appliance has. */
  repositoriesReady: boolean;
  /** What could not be read, for the banner over the pages. A page whose list
   *  was never read goes on loading (see `hasRead`). */
  failedReads: readonly FailedRead[];
  /** Set when the appliance speaks an incompatible major API version — the
   *  console can't safely talk to it at all (not a reachability problem, a
   *  reload/upgrade problem), so this is surfaced as a standing banner. */
  apiVersionError: string | null;

  /** Jobs whose start the server has not answered yet: they cannot be started
   *  again until it has. */
  startingJobIds: readonly string[];

  runJob(jobId: string, triggeredBy?: Session["triggeredBy"], forceFull?: boolean): Promise<RunOutcome>;
  /** Ask the appliance to stop one in-flight run. Resolves false when the
   *  request didn't reach it — the run keeps going and the caller says so. */
  stopSession(sessionId: string): Promise<boolean>;
  /** Keeps `liveLogs` of a run up to date while its log is on the screen;
   *  the answer ends that and drops the lines. */
  watchLog(sessionId: string): () => void;
  createJob(input: CreateJobInput): Promise<BackupJob>;
  /** Saves what of `patch` differs from `opened`, the job as the form showed
   *  it (by default, as it is now). */
  updateJob(jobId: string, patch: JobPatch, opened?: BackupJob): Promise<void>;
  /** A job that stores the appliance's configuration in repositories
   *  (ABR-786). Both reject as the appliance does. */
  createConfigBackupJob(input: ConfigBackupJobInput): Promise<BackupJob>;
  updateConfigBackupJob(jobId: string, patch: Partial<ConfigBackupJobInput>): Promise<void>;
  /** A job that backs up an inventory's configuration (ABR-813). Both reject
   *  as the appliance does, and answer the recovery key the save made. */
  createInventoryBackupJob(input: InventoryBackupJobInput): Promise<InventoryBackupJobSaved>;
  updateInventoryBackupJob(jobId: string, patch: Partial<InventoryBackupJobInput>): Promise<InventoryBackupJobSaved>;
  setJobEnabled(jobId: string, enabled: boolean): Promise<void>;
  /** `deleteReplica` (replication jobs only) deletes the replica VM too. */
  deleteJob(jobId: string, opts?: { deleteReplica?: boolean }): Promise<JobDeleteOutcome>;
  markAllAlertsRead(): Promise<void>;
  markAlertRead(id: string): Promise<void>;
  dismissThreat(id: string): Promise<void>;
  /* --------------- hypervisor environment lifecycle --------------- */
  /** Register a vSphere/ESXi/Hyper-V environment. Resolves once the record
   *  exists — discovery is the separate `rescanEnvironment` call, which the
   *  caller runs next and need not block its UI on: an unresponsive vCenter
   *  must not hold a dialog open on an environment that is already created. */
  createEnvironment(input: CreateEnvironmentInput): Promise<Environment | null>;
  editEnvironment(id: string, patch: EnvironmentEdit): Promise<void>;
  /** Read the environments again, after a change the appliance made to several
   *  at once (Settings → VMware handing them back to the server-wide values). */
  reloadEnvironments(): Promise<void>;
  deleteEnvironment(id: string): Promise<EnvDeleteResult>;
  /** Re-scan an environment; resolves with the discovered VM count, or with
   *  the appliance's reason when discovery failed (null when it gave none,
   *  e.g. the appliance itself did not answer). */
  rescanEnvironment(id: string): Promise<RescanOutcome>;
  /** Fetch the next (older) page of run history and add it to `sessions`.
   *  A no-op when nothing older remains or a load is already running. */
  loadOlderSessions(): Promise<void>;
  /** The newest runs of a job, each with all of its sessions, however far back
   *  `sessions` goes. */
  readJobHistory(jobId: string): Promise<JobHistory>;
  /** The days the recycle bin keeps a deleted backup, 0 while it is off. */
  getRecycleBinDays(): Promise<number>;
  /** Settings → History (ABR-702): how long sessions and audit records are
   *  kept, and what the appliance holds now. */
  getHistorySettings(): Promise<HistorySettings>;
  /** Save new limits, or with `dryRun` only learn how many records they
   *  remove now. Rejects as the appliance does (422 `invalid_history_settings`). */
  updateHistorySettings(patch: HistoryLimitsPatch, opts?: { dryRun?: boolean }): Promise<HistoryUpdateResult>;
  startRestore(input: RestoreInput): Promise<string | null>;
  /** Real datastores/networks for a new-location restore's target picker,
   *  resolved from the restore point's source VM and the candidate targets —
   *  never free text. */
  getRestorePlacementOptions(restorePointId: string): Promise<RestorePlacementOptions>;
  /** Remove a backup chain, or — when `segmentId` is given — just one full
   *  backup and the incrementals chained onto it. There's no single-point
   *  delete; a point is never removed on its own, only as part of its segment. */
  deleteRestorePoint(chainId: string, segmentId?: string, force?: boolean): Promise<RestorePointDeleteResult>;
  /** Re-read every artifact in these backup chains and check it against what
   *  the catalog recorded. Starts the runs and resolves — the verification
   *  itself reports through the session feed like any other run. A `quick` one
   *  checks the indexes and what the storage recorded, and reads no data. */
  verifyBackups(chainIds: string[], opts?: { quick?: boolean }): Promise<VerifyBackupResult>;
  /** Merge a stored chain into a new full backup, without reading the source
   *  VM. Starts the run and resolves; the merge itself reports through the
   *  session feed like any other run, and lands as a new full restore point. */
  runSyntheticFull(input: SyntheticFullInput): Promise<SyntheticFullStartResult>;
  /** Apply a backup job's retention to every chain it wrote — or, with
   *  `dryRun`, report what that would remove and change nothing. Never
   *  rejects: a refusal comes back as `ok: false` with the appliance's words. */
  runRetention(jobId: string, dryRun: boolean): Promise<RetentionRunResult>;
  /* -------- repository lifecycle (advanced storage management) -------- */
  createRepository(input: CreateRepositoryInput): Promise<RepositoryWriteResult>;
  /** Make the repository the default one new backup jobs store to. */
  setDefaultRepository(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Take the folder of a local repository as it is now, after its disk was
   *  replaced for good. Answers the appliance's warnings, such as how many
   *  restore points are not on this disk. Never rejects. */
  takeRepositoryDisk(id: string): Promise<{ ok: true; warnings: string[] } | { ok: false; message: string }>;
  /** Share a local repository over SMB from the appliance, or stop sharing it. */
  setRepositoryShared(id: string, shared: boolean): Promise<RepositoryWriteResult>;
  /** Lock the backup sessions of a local repository's share against the
   *  hosts (protected mode), or stop locking them. */
  setRepositoryShareProtected(id: string, protectedShare: boolean): Promise<ShareProtectionResult>;
  editRepository(id: string, patch: RepositoryEdit): Promise<RepositoryWriteResult>;
  deleteRepository(id: string): Promise<RepoDeleteResult>;
  /** Read a repository again. Answers what it found: manifests it stored or
   *  still refuses, and sessions the catalog does not know. Never rejects. */
  rescanRepository(id: string): Promise<RepositoryScanResult>;
  /* ----- configuration backups in a repository (ABR-786); never reject ----- */
  listConfigBackups(repositoryId: string, read?: ReadOptions): Promise<ConfigBackupOutcome<RepositoryConfigBackups>>;
  /** Export the configuration into a repository now. */
  storeConfigBackup(repositoryId: string, password: string): Promise<ConfigBackupOutcome<StoredConfigBackup>>;
  /** Import a repository's configuration backup over this appliance's records:
   *  the one named, or with null this server's newest. */
  restoreConfigBackup(
    repositoryId: string,
    password: string,
    choice: ConfigBackupChoice | null,
  ): Promise<ConfigBackupOutcome<CatalogImportResult>>;
  /* ------------- inventory backups (ABR-813); never reject ------------- */
  /** The inventory backups of an inventory, or in a repository. */
  listInventoryBackups(
    filter: { inventoryId?: string; repositoryId?: string },
    read?: ReadOptions,
  ): Promise<ConfigBackupOutcome<InventoryBackupList>>;
  /* Each opens the backup. Without a password the appliance tries those of its
   * own jobs; it answers code password_required or wrong_password when it needs one. */
  verifyInventoryBackup(ref: InventoryBackupRef, password: string | null): Promise<ConfigBackupOutcome<InventoryBackupCheck>>;
  listInventoryBackupFiles(ref: InventoryBackupRef, password: string | null): Promise<ConfigBackupOutcome<InventoryBackupFiles>>;
  /** The members, all or those under `paths`, as a tar.gz in clear. */
  extractInventoryBackup(
    ref: InventoryBackupRef,
    password: string | null,
    paths?: string[],
  ): Promise<ConfigBackupOutcome<{ filename: string; blob: Blob }>>;
  /** Compared with `other`, by default the backup before it in the same
   *  repository. `paths` limits it to those members and what is under them,
   *  with the lines of the ones that change on every run too. */
  diffInventoryBackup(
    ref: InventoryBackupRef,
    password: string | null,
    other?: { name: string; repositoryId: string; password?: string | null },
    paths?: string[],
  ): Promise<ConfigBackupOutcome<InventoryBackupDiff>>;
  inventoryBackupGuide(
    ref: InventoryBackupRef,
    password: string | null,
    ask: InventoryBackupGuideRequest,
  ): Promise<ConfigBackupOutcome<InventoryBackupGuide>>;
  /** Register the sessions of a repository the catalog does not hold, or with a dry run say what would be. Never
   *  rejects: a refusal comes back with the appliance's words. */
  rebuildRepository(id: string, input: RebuildRequest): Promise<RebuildResult>;
  /** Wait for a rebuild that runs already, by its session. Never rejects, like `rebuildRepository`. */
  followRebuild(sessionId: string): Promise<RebuildResult>;
  /** Try encryption keys on the restore points of a chain that have none. */
  addBackupKeys(backupId: string, keys: string[]): Promise<KeyResult>;
  setRepositoryMaintenance(id: string, maintenance: boolean): Promise<void>;
  /** Real S3 connectivity test before a repository exists — probes the given
   *  credentials/endpoint, it doesn't just check the fields are non-empty. */
  testS3Connection(config: S3RepositoryConfig): Promise<S3ConnectionTestResult>;
  /** The check an SMB repository's add runs, without adding it. */
  testSmbConnection(input: SmbConnectionTestInput): Promise<S3ConnectionTestResult>;
  /* ------------------- repository validation / Object Lock ------------- */
  /** Validate an existing repository end to end: reachable, Object Lock still
   *  as configured, and the backups it holds still consistent. */
  verifyRepository(id: string): Promise<RepositoryValidationResult>;
  /** Validate just the Object Lock configuration, by really writing a locked
   *  probe object and trying to delete it — and report what the current
   *  setting does and does not cover. */
  verifyRepositoryImmutability(id: string): Promise<RepositoryValidationResult>;
  /** Put the backups already stored in this repository under its current
   *  Object Lock setting. Changing the setting alone never touches them. */
  applyRepositoryImmutability(id: string): Promise<ApplyImmutabilityResult>;
  /* ----------------------- VM replication ------------------------ */
  failoverReplica(id: string, input: FailoverInput): Promise<void>;
  failbackReplica(id: string): Promise<void>;
  undoFailover(id: string): Promise<void>;
}

/** The mutation surface a driver provides; the facade store delegates to it. */
export type WorldActions = Pick<
  WorldState,
  | "runJob"
  | "stopSession"
  | "watchLog"
  | "createJob"
  | "updateJob"
  | "createConfigBackupJob"
  | "updateConfigBackupJob"
  | "createInventoryBackupJob"
  | "updateInventoryBackupJob"
  | "setJobEnabled"
  | "deleteJob"
  | "markAllAlertsRead"
  | "markAlertRead"
  | "dismissThreat"
  | "createEnvironment"
  | "editEnvironment"
  | "reloadEnvironments"
  | "deleteEnvironment"
  | "rescanEnvironment"
  | "loadOlderSessions"
  | "readJobHistory"
  | "getRecycleBinDays"
  | "getHistorySettings"
  | "updateHistorySettings"
  | "startRestore"
  | "getRestorePlacementOptions"
  | "deleteRestorePoint"
  | "verifyBackups"
  | "runSyntheticFull"
  | "runRetention"
  | "createRepository"
  | "setDefaultRepository"
  | "takeRepositoryDisk"
  | "setRepositoryShared"
  | "setRepositoryShareProtected"
  | "editRepository"
  | "deleteRepository"
  | "rescanRepository"
  | "listConfigBackups"
  | "storeConfigBackup"
  | "restoreConfigBackup"
  | "listInventoryBackups"
  | "verifyInventoryBackup"
  | "listInventoryBackupFiles"
  | "extractInventoryBackup"
  | "diffInventoryBackup"
  | "inventoryBackupGuide"
  | "rebuildRepository"
  | "followRebuild"
  | "addBackupKeys"
  | "setRepositoryMaintenance"
  | "testS3Connection"
  | "testSmbConnection"
  | "verifyRepository"
  | "verifyRepositoryImmutability"
  | "applyRepositoryImmutability"
  | "failoverReplica"
  | "failbackReplica"
  | "undoFailover"
>;

/** Narrow store handle handed to drivers — no zustand types leak in. */
export interface WorldHandle {
  set(partial: Partial<WorldState> | ((s: WorldState) => Partial<WorldState>)): void;
  get(): WorldState;
}

export interface WorldDriver {
  readonly mode: WorldMode;
  readonly actions: WorldActions;
  /** Begin feeding the store. Resolves when the first data is there, or could
   *  not be read; never rejects. */
  start(): Promise<void>;
  stop(): void;
}

/** The shape every refused or unreachable retention run resolves with, so the
 *  dialog has a single result type to render. */
export function retentionRefused(jobId: string, dryRun: boolean, message: string): RetentionRunResult {
  return {
    ok: false,
    message,
    jobId,
    jobName: "",
    dryRun,
    retentionDays: 0,
    retentionMinFulls: 0,
    clockBlocked: null,
    summary: { chains: 0, points: 0, removed: 0, held: 0, failed: 0, skipped: 0, keptMinFulls: 0 },
    chains: [],
    ranAt: new Date().toISOString(),
  };
}

export const EMPTY_WORLD: WorldData = {
  environments: [],
  hosts: [],
  vms: [],
  jobs: [],
  sessions: [],
  sessionsTotal: 0,
  sessionsHasMore: false,
  sessionsLoadingMore: false,
  restorePoints: [],
  repositories: [],
  alerts: [],
  threats: [],
  auditEvents: [],
  metricsHistory: [],
  replicas: [],
};
