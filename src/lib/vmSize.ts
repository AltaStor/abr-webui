// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { vmKey, type VmRef } from "@/lib/vm-ref";
import type { VM } from "@/types";

/**
 * The VMs without repeats. The inventory lists a VM once per environment that
 * has it: with an ESXi host and the vCenter that manages it both added, every
 * VM of that host is there twice under one ID (ABR-785). A number is no such
 * ID: Proxmox VE counts the VMs of each cluster from 100.
 */
export function uniqueVms<T extends VmRef>(vms: readonly T[]): T[] {
  const seen = new Set<string>();
  return vms.filter((vm) => {
    const key = /^\d+$/.test(vm.id) ? vmKey(vm) : vm.id;
    return !seen.has(key) && seen.add(key);
  });
}

/** A VM's size: what it uses, or what it is provisioned with while the
 *  appliance does not report its use, as before a first full backup. */
export function vmSizeGB(vm: Pick<VM, "usedGB" | "provisionedGB">): number {
  return vm.usedGB || vm.provisionedGB;
}

/** The size of the VMs together, each one counted once. */
export function totalVmSizeGB(vms: readonly Pick<VM, "id" | "environmentId" | "usedGB" | "provisionedGB">[]): number {
  return uniqueVms(vms).reduce((total, vm) => total + vmSizeGB(vm), 0);
}
