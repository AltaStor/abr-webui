// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Query-layer API over the world store.
 *
 * Everything reads the store, which the live driver keeps fresh, so list
 * "endpoints" stay instant.
 * In sim mode all of it is computed locally, with a small latency shim so
 * loading states stay honest in demos.
 */
import { useWorldStore } from "@/store/world";
import { computeDashboardSummary, hasRead } from "@/store/selectors";
import type {
  Alert,
  BackupJob,
  DashboardSummary,
  Environment,
  Host,
  Repository,
  RestorePoint,
  Session,
  Threat,
  VM,
} from "@/types";

const delay = (min = 200, max = 650) =>
  new Promise<void>((r) => setTimeout(r, min + Math.random() * (max - min)));

const world = () => useWorldStore.getState();

/** Waits until everything the dashboard counts has been read: figures of an
 *  empty store would read as an estate without backups. */
function whenRead(): Promise<void> {
  const read = hasRead("inventory", "backups", "jobs", "sessions");
  if (read(world())) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useWorldStore.subscribe((s) => {
      if (!read(s)) return;
      unsubscribe();
      resolve();
    });
  });
}

export async function getDashboard(): Promise<DashboardSummary> {
  await whenRead();
  const s = world();
  // Both worlds compute the rich summary from the hydrated store. In live mode
  // the store now holds real vCenter data, so the same selector that powered
  // the sim dashboard produces an honest, orchestrator-backed summary — far
  // richer than the backend's thin /dashboard/summary. (getDashboardHttp stays
  // available for callers that want the raw server figure.)
  if (s.mode === "sim") await delay();
  return computeDashboardSummary(s);
}

export async function listJobs(): Promise<BackupJob[]> {
  await delay();
  return world().jobs;
}

export async function getJob(id: string): Promise<BackupJob | undefined> {
  await delay(150, 400);
  return world().jobs.find((j) => j.id === id);
}

export async function listSessions(): Promise<Session[]> {
  await delay();
  return world().sessions;
}

export async function getJobSessions(jobId: string): Promise<Session[]> {
  await delay(150, 450);
  return world().sessions.filter((s) => s.jobId === jobId);
}

export async function listVms(): Promise<VM[]> {
  await delay();
  return world().vms;
}

export async function getVM(id: string): Promise<VM | undefined> {
  await delay(150, 400);
  return world().vms.find((v) => v.id === id);
}

export async function listRestorePoints(vmId?: string): Promise<RestorePoint[]> {
  await delay();
  const all = world().restorePoints;
  return vmId ? all.filter((rp) => rp.vmId === vmId) : all;
}

export async function listRepositories(): Promise<Repository[]> {
  await delay();
  return world().repositories;
}

export async function listEnvironments(): Promise<Environment[]> {
  await delay(120, 350);
  return world().environments;
}

export async function listHosts(): Promise<Host[]> {
  await delay(120, 350);
  return world().hosts;
}

export async function listThreats(): Promise<Threat[]> {
  await delay(150, 400);
  return world().threats;
}

export async function listAlerts(): Promise<Alert[]> {
  await delay(120, 350);
  return world().alerts;
}
