// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { VM } from "@/types";

type SearchedVm = Pick<VM, "name" | "guestOs">;

/** What the command palette searches of a VM: "vm" finds them all. */
export function vmSearchText(vm: SearchedVm): string {
  return `vm ${vm.name} ${vm.guestOs}`;
}

/** The palette's one rule for a match, for VMs and for everything else. */
export function matchesSearch(text: string, search: string): boolean {
  return text.toLowerCase().includes(search.toLowerCase());
}

/**
 * The VMs to offer for a search, at most `limit`, and how many match in all.
 * Every VM is searched and only then the list is cut, with the VMs of that
 * very name first and the names that start with it next: a VM typed in full
 * is offered however many others hold its name in theirs.
 */
export function findVms<T extends SearchedVm>(vms: T[], search: string, limit: number): { shown: T[]; total: number } {
  const found = search ? vms.filter((vm) => matchesSearch(vmSearchText(vm), search)) : vms;
  if (found.length <= limit) return { shown: found, total: found.length };
  const wanted = search.trim().toLowerCase();
  const ranks: T[][] = [[], [], []];
  for (const vm of found) {
    const name = vm.name.toLowerCase();
    ranks[name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2].push(vm);
  }
  return { shown: ranks.flat().slice(0, limit), total: found.length };
}
