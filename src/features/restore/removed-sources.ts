// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * VMs whose restore points outlive them in the inventory: the VM was deleted,
 * or the environment it ran in was removed. The appliance keeps their points
 * and restores them into any environment of the same platform (its restore
 * context lists those), so the wizard offers them too, to a new location only:
 * there is nothing left to restore over.
 */
import { findVm, isPointOf, vmKey, type VmRef } from "@/lib/vm-ref";
import type { Environment, Hypervisor, RestorePoint, VM } from "@/types";

/** A wizard VM stands for a removed source: it is not in the inventory. */
export function isRemovedSource(vm: VmRef, vms: readonly VM[]): boolean {
  return !findVm(vms, vm.id, vm.environmentId);
}

/**
 * One stand-in VM per VM that has restore points and is not in the inventory,
 * built from what its newest point records. Only the fields the wizard reads
 * mean anything: the rest are neutral, and the wizard never shows them as the
 * VM's own.
 */
export function removedSourceVms(vms: readonly VM[], points: readonly RestorePoint[]): VM[] {
  const live = new Set(vms.flatMap((v) => [vmKey(v), v.id]));
  const removed = new Map<string, RestorePoint[]>();
  for (const point of points) {
    if (!point.vmId) continue;
    const key = point.environmentId ? vmKey({ id: point.vmId, environmentId: point.environmentId }) : point.vmId;
    if (live.has(key)) continue;
    const list = removed.get(key) ?? [];
    list.push(point);
    removed.set(key, list);
  }
  return [...removed.values()].map((list) => {
    const newest = list.reduce((a, b) => (new Date(b.createdAt) > new Date(a.createdAt) ? b : a));
    const vmId = newest.vmId;
    return {
      id: vmId,
      name: newest.vmName || vmId,
      environmentId: newest.environmentId ?? "",
      hostId: "",
      guestOs: "",
      osFamily: "unknown",
      powerState: "stopped",
      vcpus: 0,
      memoryGB: 0,
      provisionedGB: 0,
      usedGB: 0,
      tags: [],
      protection: "protected",
      lastBackupAt: newest.createdAt,
      restorePointCount: list.length,
      ipAddress: "",
    };
  });
}

/** The name of the environment a removed source was backed up from: its own,
 *  while it is still there, else the one its newest point recorded. */
export function removedSourceEnvironmentName(
  vm: VM,
  points: readonly RestorePoint[],
  environments: readonly Environment[],
): string | null {
  const own = environments.find((e) => e.id === vm.environmentId);
  if (own) return own.name;
  const newest = points
    .filter((p) => isPointOf(p, vm))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
  return newest?.environmentName ?? null;
}

/**
 * The platform a VM was backed up from: its environment's while that is still
 * there, else the one platform every environment the restore context offers
 * shares (the appliance offers only those of the point's own platform). Null
 * when neither tells: an imported point of unknown origin.
 */
export function sourcePlatformOf(
  vm: VM,
  environments: readonly Environment[],
  targetEnvironmentIds: readonly string[] | undefined,
): Hypervisor | undefined {
  const own = environments.find((e) => e.id === vm.environmentId)?.hypervisor;
  if (own) return own;
  const offered = new Set(
    environments.filter((e) => targetEnvironmentIds?.includes(e.id)).map((e) => e.hypervisor),
  );
  return offered.size === 1 ? [...offered][0] : undefined;
}
