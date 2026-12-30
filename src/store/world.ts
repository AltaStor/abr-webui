// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The world store — one zustand store, filled by a driver:
 *
 *  - "live": the console of a backup server, read over its REST API.
 *  - "sim": the demo world, with invented data. Only a build that has it (see
 *    `__DEMO_WORLD__` in vite.config.ts) opens it, for a visit that asks for it
 *    with `?world=sim`. Nothing else leads there, and it is not remembered.
 */
import { create } from "zustand";
import { createLiveDriver } from "./world.live";
import { roleRef, usePermissionsStore } from "./permissions";
import {
  EMPTY_WORLD,
  retentionRefused,
  type RepositoryWriteResult,
  type RunOutcome,
  type WorldDriver,
  type WorldHandle,
  type WorldMode,
  type WorldState,
} from "./world.types";

export type { CreateJobInput, JobDeleteOutcome, JobPatch, RestoreInput, RunOutcome, WorldMode } from "./world.types";

/** Where earlier versions remembered the demo world. */
const OLD_MODE_KEY = "basalt.world-mode";

/** The harmless no-op every repository write resolves with before a driver is
 *  running — same shape as a real rejection, so callers need no special case. */
const NO_WORLD_WRITE: RepositoryWriteResult = {
  ok: false,
  message: "world not started",
  checks: [],
};

const NO_WORLD_CONFIG_BACKUP = { ok: false as const, message: "world not started", code: null };

function askedMode(): WorldMode {
  localStorage.removeItem(OLD_MODE_KEY);
  return __DEMO_WORLD__ && new URLSearchParams(window.location.search).get("world") === "sim" ? "sim" : "live";
}
/** Read as the console opens: when the world starts, the sign-in page has already
 *  taken the place of the address. */
const asked = askedMode();

let driver: WorldDriver | null = null;
let started: Promise<void> | null = null;
/** The starts of jobs the server has not answered yet, by job. */
const starting = new Map<string, Promise<RunOutcome>>();

/** Starts a job, once: until the server has answered, another start of the
 *  same job is that one. */
function startJob(jobId: string, start: () => Promise<RunOutcome>): Promise<RunOutcome> {
  const running = starting.get(jobId);
  if (running) return running;
  const note = () => useWorldStore.setState({ startingJobIds: [...starting.keys()] });
  const outcome = start().finally(() => {
    starting.delete(jobId);
    note();
  });
  starting.set(jobId, outcome);
  note();
  return outcome;
}

/** Bumped by every activation; a superseded activate's continuations bail. */
let generation = 0;

export const useWorldStore = create<WorldState>(() => ({
  ...EMPTY_WORLD,
  liveLogs: {},
  revision: 0,
  mode: "live",
  connected: false,
  ready: false,
  unanswered: false,
  repositoriesReady: false,
  failedReads: [],
  apiVersionError: null,
  startingJobIds: [],

  /* Mutations delegate to the active driver; before startWorld() they are
   * harmless no-ops so a stray early call can't crash the app. */
  runJob: (jobId, triggeredBy, forceFull) =>
    startJob(
      jobId,
      async () => (await driver?.actions.runJob(jobId, triggeredBy, forceFull)) ?? { sessionId: null, message: null },
    ),
  watchLog: (sessionId) => driver?.actions.watchLog(sessionId) ?? (() => undefined),
  stopSession: (sessionId) => driver?.actions.stopSession(sessionId) ?? Promise.resolve(false),
  createJob: (input) =>
    driver
      ? driver.actions.createJob(input)
      : Promise.reject(new Error("world not started")),
  updateJob: (jobId, patch, opened) =>
    driver?.actions.updateJob(jobId, patch, opened) ?? Promise.resolve(),
  createConfigBackupJob: (input) =>
    driver?.actions.createConfigBackupJob(input) ?? Promise.reject(new Error("world not started")),
  updateConfigBackupJob: (jobId, patch) =>
    driver?.actions.updateConfigBackupJob(jobId, patch) ?? Promise.reject(new Error("world not started")),
  createInventoryBackupJob: (input) =>
    driver?.actions.createInventoryBackupJob(input) ?? Promise.reject(new Error("world not started")),
  updateInventoryBackupJob: (jobId, patch) =>
    driver?.actions.updateInventoryBackupJob(jobId, patch) ?? Promise.reject(new Error("world not started")),
  setJobEnabled: (jobId, enabled) =>
    driver?.actions.setJobEnabled(jobId, enabled) ?? Promise.resolve(),
  deleteJob: (jobId, opts) =>
    driver?.actions.deleteJob(jobId, opts) ?? Promise.resolve({ replicaDeleted: false, message: null }),
  markAllAlertsRead: () => driver?.actions.markAllAlertsRead() ?? Promise.resolve(),
  markAlertRead: (id) => driver?.actions.markAlertRead(id) ?? Promise.resolve(),
  dismissThreat: (id) => driver?.actions.dismissThreat(id) ?? Promise.resolve(),
  createEnvironment: (input) => driver?.actions.createEnvironment(input) ?? Promise.resolve(null),
  editEnvironment: (id, patch) => driver?.actions.editEnvironment(id, patch) ?? Promise.resolve(),
  reloadEnvironments: () => driver?.actions.reloadEnvironments() ?? Promise.resolve(),
  deleteEnvironment: (id) =>
    driver?.actions.deleteEnvironment(id) ??
    Promise.resolve({ ok: false, reason: "error", message: "world not started" } as const),
  rescanEnvironment: (id) =>
    driver?.actions.rescanEnvironment(id) ?? Promise.resolve({ ok: false as const, reason: null }),
  readJobHistory: (jobId) => driver?.actions.readJobHistory(jobId) ?? Promise.reject(new Error("world not started")),
  loadOlderSessions: () => driver?.actions.loadOlderSessions() ?? Promise.resolve(),
  getRecycleBinDays: () => driver?.actions.getRecycleBinDays() ?? Promise.reject(new Error("world not started")),
  getHistorySettings: () => driver?.actions.getHistorySettings() ?? Promise.reject(new Error("world not started")),
  updateHistorySettings: (patch, opts) =>
    driver?.actions.updateHistorySettings(patch, opts) ?? Promise.reject(new Error("world not started")),
  startRestore: (input) =>
    driver?.actions.startRestore(input) ?? Promise.resolve(null),
  getRestorePlacementOptions: (restorePointId) =>
    driver?.actions.getRestorePlacementOptions(restorePointId) ??
    Promise.resolve({
      sourceNics: [],
      sourceDisks: [],
      datastores: [],
      networks: [],
      existingVms: [],
      hosts: [],
      originalDatastore: null,
      originalHost: null,
      defaultHostId: null,
      defaultDatastoreId: null,
      defaultEnvironmentId: null,
      defaultDatastoreMappings: [],
    }),
  deleteRestorePoint: (id, segmentId, force) =>
    driver?.actions.deleteRestorePoint(id, segmentId, force) ??
    Promise.resolve({ ok: false, reason: "error", message: "world not started" } as const),
  verifyBackups: (chainIds, opts) =>
    driver?.actions.verifyBackups(chainIds, opts) ??
    Promise.resolve({ ok: false, message: "world not started" } as const),
  runSyntheticFull: (input) =>
    driver?.actions.runSyntheticFull(input) ??
    Promise.resolve({ ok: false, message: "world not started" } as const),
  runRetention: (jobId, dryRun) =>
    driver?.actions.runRetention(jobId, dryRun) ?? Promise.resolve(retentionRefused(jobId, dryRun, "world not started")),
  createRepository: (input) =>
    driver?.actions.createRepository(input) ?? Promise.resolve(NO_WORLD_WRITE),
  setDefaultRepository: (id) =>
    driver?.actions.setDefaultRepository(id) ?? Promise.resolve({ ok: false, message: "world not started" } as const),
  takeRepositoryDisk: (id) =>
    driver?.actions.takeRepositoryDisk(id) ?? Promise.resolve({ ok: false, message: "world not started" } as const),
  setRepositoryShared: (id, shared) =>
    driver?.actions.setRepositoryShared(id, shared) ?? Promise.resolve(NO_WORLD_WRITE),
  setRepositoryShareProtected: (id, protectedShare) =>
    driver?.actions.setRepositoryShareProtected(id, protectedShare) ??
    Promise.resolve({ ok: false as const, message: "world not started", checks: [] }),
  editRepository: (id, patch) =>
    driver?.actions.editRepository(id, patch) ?? Promise.resolve(NO_WORLD_WRITE),
  deleteRepository: (id) =>
    driver?.actions.deleteRepository(id) ??
    Promise.resolve({ ok: false, reason: "error", message: "world not started" } as const),
  rescanRepository: (id) =>
    driver?.actions.rescanRepository(id) ?? Promise.resolve({ ok: false as const, message: "world not started" }),
  listConfigBackups: (id, read) =>
    driver?.actions.listConfigBackups(id, read) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  storeConfigBackup: (id, password) =>
    driver?.actions.storeConfigBackup(id, password) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  restoreConfigBackup: (id, password, which) =>
    driver?.actions.restoreConfigBackup(id, password, which) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  listInventoryBackups: (filter, read) =>
    driver?.actions.listInventoryBackups(filter, read) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  verifyInventoryBackup: (ref, password) =>
    driver?.actions.verifyInventoryBackup(ref, password) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  listInventoryBackupFiles: (ref, password) =>
    driver?.actions.listInventoryBackupFiles(ref, password) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  extractInventoryBackup: (ref, password, paths) =>
    driver?.actions.extractInventoryBackup(ref, password, paths) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  diffInventoryBackup: (ref, password, other, paths) =>
    driver?.actions.diffInventoryBackup(ref, password, other, paths) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  inventoryBackupGuide: (ref, password, ask) =>
    driver?.actions.inventoryBackupGuide(ref, password, ask) ?? Promise.resolve(NO_WORLD_CONFIG_BACKUP),
  rebuildRepository: (id, input) =>
    driver?.actions.rebuildRepository(id, input) ?? Promise.resolve({ ok: false, message: "world not started" }),
  followRebuild: (sessionId) =>
    driver?.actions.followRebuild(sessionId) ?? Promise.resolve({ ok: false, message: "world not started" }),
  addBackupKeys: (backupId, keys) =>
    driver?.actions.addBackupKeys(backupId, keys) ?? Promise.resolve({ ok: false, message: "world not started" }),
  setRepositoryMaintenance: (id, maintenance) =>
    driver?.actions.setRepositoryMaintenance(id, maintenance) ?? Promise.resolve(),
  testS3Connection: (config) =>
    driver?.actions.testS3Connection(config) ??
    Promise.resolve({ ok: false, message: "world not started", checks: [] }),
  testSmbConnection: (input) =>
    driver?.actions.testSmbConnection(input) ??
    Promise.resolve({ ok: false, message: "world not started", checks: [] }),
  verifyRepository: (id) =>
    driver?.actions.verifyRepository(id) ??
    Promise.resolve({ ok: false, message: "world not started", checks: [] }),
  verifyRepositoryImmutability: (id) =>
    driver?.actions.verifyRepositoryImmutability(id) ??
    Promise.resolve({ ok: false, message: "world not started", checks: [] }),
  applyRepositoryImmutability: (id) =>
    driver?.actions.applyRepositoryImmutability(id) ??
    Promise.resolve({
      ok: false,
      message: "world not started",
      immutability: { mode: "none" as const, retentionDays: 0 },
      restorePointCount: 0,
      updatedRestorePoints: 0,
      failedRestorePoints: 0,
      actualRetentionDays: [],
    }),
  failoverReplica: (id, input) => driver?.actions.failoverReplica(id, input) ?? Promise.resolve(),
  failbackReplica: (id) => driver?.actions.failbackReplica(id) ?? Promise.resolve(),
  undoFailover: (id) => driver?.actions.undoFailover(id) ?? Promise.resolve(),
}));

const handle: WorldHandle = {
  set: (partial) => useWorldStore.setState(partial),
  get: () => useWorldStore.getState(),
};

async function activate(mode: WorldMode): Promise<void> {
  const gen = ++generation;
  driver?.stop();
  driver = null;
  let createDriver = createLiveDriver;
  if (__DEMO_WORLD__ && mode === "sim") {
    createDriver = (await import("./world.sim")).createSimDriver;
    if (gen !== generation) return;
  }
  useWorldStore.setState({
    ...EMPTY_WORLD,
    liveLogs: {},
    mode,
    connected: false,
    ready: false,
    unanswered: false,
    repositoriesReady: false,
    failedReads: [],
    apiVersionError: null,
  });
  // The demo world has nothing to protect: every action is offered there. The
  // live driver asks the server what the signed-in role allows.
  if (mode === "sim") usePermissionsStore.getState().setGrants(null, roleRef("administrator"));
  const next = createDriver(handle);
  driver = next;
  await next.start();
}

/** Starts the world (Providers calls this once), and resolves when its first
 *  data is there or could not be read. Safe to call repeatedly. */
export function startWorld(): Promise<void> {
  started ??= activate(asked);
  return started;
}

export function stopWorld(): void {
  generation += 1;
  driver?.stop();
  driver = null;
  started = null;
}

/**
 * Starts a live world anew — called right after a
 * console sign-in/sign-out (see store/auth.ts) so the app isn't left showing
 * the empty/unauthenticated placeholder world (or, on sign-out, the previous
 * user's data) until the live driver's next poll tick. No-op outside live
 * mode — the demo simulation has nothing to re-fetch.
 */
export function refreshWorld(): void {
  if (useWorldStore.getState().mode !== "live") return;
  void activate("live");
}

/* Dev-only escape hatch for debugging the world from the browser console. */
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__world = useWorldStore;
}
