// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Which VM is meant. A VM ID alone does not say: every Proxmox VE cluster
 * numbers its VMs from 100, and two vSphere hosts can hold copies of one VM
 * under the same BIOS UUID. A VM is its environment and its ID together.
 */
import type { BackupJob, RestorePoint, VM } from "@/types";

export type VmRef = Pick<VM, "id" | "environmentId">;

/** A VM as one string, for sets, maps and list keys. */
export function vmKey(vm: VmRef): string {
  return `${vm.environmentId}/${vm.id}`;
}

/** Whether an ID with the environment it came with, when that is known, names
 *  this VM. An imported restore point can lack one: its ID has to do. */
export function isVm(vm: VmRef, id: string, environmentId: string | null | undefined): boolean {
  return vm.id === id && (!environmentId || vm.environmentId === environmentId);
}

export function findVm<T extends VmRef>(vms: readonly T[], id: string, environmentId?: string | null): T | undefined {
  return vms.find((vm) => isVm(vm, id, environmentId));
}

/** `findVm` for many lookups in one list. */
export function vmFinder<T extends VmRef>(vms: readonly T[]): (id: string, environmentId?: string | null) => T | undefined {
  const byKey = new Map(vms.map((vm) => [vmKey(vm), vm]));
  const byId = new Map<string, T>();
  for (const vm of vms) if (!byId.has(vm.id)) byId.set(vm.id, vm);
  return (id, environmentId) => (environmentId ? byKey.get(vmKey({ id, environmentId })) : byId.get(id));
}

/** Whether a restore point was made from this VM. */
export function isPointOf(point: Pick<RestorePoint, "vmId" | "environmentId">, vm: VmRef): boolean {
  return isVm(vm, point.vmId, point.environmentId);
}

/** The items of each VM, for a lookup per VM. The restore points have an index
 *  of their own, `pointIndex`. */
export function byVm<T>(
  items: readonly T[],
  refOf: (item: T) => { id: string; environmentId: string | null | undefined },
): (vm: VmRef) => T[] {
  const exact = new Map<string, T[]>();
  const byId = new Map<string, T[]>();
  for (const item of items) {
    const { id, environmentId } = refOf(item);
    const [map, key] = environmentId ? [exact, vmKey({ id, environmentId })] : [byId, id];
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return (vm) => {
    const own = exact.get(vmKey(vm)) ?? [];
    const loose = byId.get(vm.id);
    return loose ? [...own, ...loose] : own;
  };
}

/** Whether the job names this VM itself. A backup copy job that names none
 *  covers the VMs of its sources: see `jobCoversVm` in lib/backup-copy.ts. */
export function jobNamesVm(job: Pick<BackupJob, "vmIds" | "environmentId">, vm: VmRef): boolean {
  return job.vmIds.includes(vm.id) && (!job.environmentId || job.environmentId === vm.environmentId);
}

/** The query that names a VM to a page: `vm` its ID, `env` its environment. */
export const VM_PARAM = "vm";
export const ENVIRONMENT_PARAM = "env";

/** The page of a VM. */
export function vmPath(vm: VmRef): string {
  return `/inventory/${encodeURIComponent(vm.id)}?${new URLSearchParams({ [ENVIRONMENT_PARAM]: vm.environmentId })}`;
}

/** The form for a new backup job, opened with this VM selected. */
export function newBackupJobPath(vm: VmRef): string {
  return `/jobs/new/backup?${new URLSearchParams({ [VM_PARAM]: vm.id, [ENVIRONMENT_PARAM]: vm.environmentId })}`;
}
