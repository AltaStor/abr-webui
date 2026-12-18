// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Environment, ProxmoxDisk, VM } from "@/types";

/**
 * What sets a Proxmox VE VM apart from an ordinary one for a backup (ABR-741):
 * it is a template, a disk is marked backup=0 (vzdump leaves it out), or a disk
 * is a physical disk passed through by its path (backed up like a disk, but an
 * in-place restore leaves the VM's physical disk as it is).
 */
export interface ProxmoxVmNotes {
  template: boolean;
  excluded: ProxmoxDisk[];
  passthrough: ProxmoxDisk[];
}

/** The VM's notes, or null for an ordinary VM (or one of another hypervisor). */
export function proxmoxVmNotes(vm: Pick<VM, "proxmox">): ProxmoxVmNotes | null {
  const details = vm.proxmox;
  if (!details) return null;
  const notes = {
    template: details.template,
    excluded: details.disks.filter((disk) => !disk.backup),
    passthrough: details.disks.filter((disk) => disk.backup && disk.passthrough),
  };
  return notes.template || notes.excluded.length > 0 || notes.passthrough.length > 0 ? notes : null;
}

/** The disks' names, "scsi1, virtio2". */
export function diskNames(disks: readonly ProxmoxDisk[]): string {
  return disks.map((disk) => disk.name).join(", ");
}

/** The AltaStor package version (abr-pve-backup) a Proxmox VE environment's
 *  setup recorded for a node (ABR-794); node names match without regard to case. */
export function pveComponentVersion(environment: Environment | undefined, node: string): string | undefined {
  const versions = environment?.pveComponents;
  if (!versions) return undefined;
  const wanted = node.toLowerCase();
  const found = Object.keys(versions).find((name) => name.toLowerCase() === wanted);
  return found === undefined ? undefined : versions[found];
}
