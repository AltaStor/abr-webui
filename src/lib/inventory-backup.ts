// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Inventory backups (ABR-813): the configuration of one inventory (for a
 * Proxmox VE cluster its storage, users, HA, firewall and SDN settings, the
 * node network and the cluster's keys), encrypted and kept in repositories by
 * an inventory-backup job, so that a lost node or cluster can be rebuilt.
 */
import i18n from "@/i18n";
import type { Environment, InventoryBackup, InventoryBackupMember, InventoryBackupSettings } from "@/types";

/** The server's own minimum: the password is all that protects the cluster's keys in a backup. */
export const INVENTORY_BACKUP_MIN_PASSWORD = 8;

/** How many backups each repository keeps: the server's bounds and its default. */
export const INVENTORY_BACKUP_KEEP = { min: 1, max: 3650, default: 14 } as const;

/** The platforms whose inventories have inventory backups today. */
export function hasInventoryBackups(environment: Pick<Environment, "hypervisor">): boolean {
  return environment.hypervisor === "proxmox";
}

/** "Proxmox VE 8.2.4". */
export function platformLabel(backup: Pick<InventoryBackup, "platform" | "platformVersion">): string {
  const name = backup.platform === "proxmox-ve" ? "Proxmox VE" : (backup.platform ?? "");
  return [name, backup.platformVersion].filter(Boolean).join(" ");
}

/** "Migration Cluster to SMB share and 1 more": an inventory-backup job's scope in a line. */
export function inventoryBackupScopeSummary(settings: InventoryBackupSettings): string {
  const inventory = settings.inventory.name ?? settings.inventory.id ?? "—";
  const [first, ...rest] = settings.repositories;
  if (!first) return i18n.t("domain:inventoryBackup.scope.none", { inventory });
  const repository = first.name ?? first.id;
  return rest.length
    ? i18n.t("domain:inventoryBackup.scope.more", { inventory, repository, count: rest.length })
    : i18n.t("domain:inventoryBackup.scope.single", { inventory, repository });
}

/** A folder of a backup's members: what the files tree shows. */
export interface MemberFolder {
  name: string;
  path: string;
  folders: MemberFolder[];
  members: InventoryBackupMember[];
  /** Every member under it, at any depth. */
  count: number;
  /** Some member under it holds secrets. */
  secret: boolean;
}

/** The members as a tree of folders, by their paths. */
export function memberTree(items: InventoryBackupMember[]): MemberFolder {
  const root: MemberFolder = { name: "", path: "", folders: [], members: [], count: 0, secret: false };
  const byPath = new Map<string, MemberFolder>([["", root]]);
  const folderOf = (path: string): MemberFolder => {
    const known = byPath.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const parent = folderOf(cut < 0 ? "" : path.slice(0, cut));
    const folder: MemberFolder = { name: path.slice(cut + 1), path, folders: [], members: [], count: 0, secret: false };
    parent.folders.push(folder);
    byPath.set(path, folder);
    return folder;
  };
  for (const item of items) {
    const path = item.path.replace(/^\/+/, "");
    const cut = path.lastIndexOf("/");
    folderOf(cut < 0 ? "" : path.slice(0, cut)).members.push(item);
    // Every folder above it counts it.
    for (let dir = cut < 0 ? "" : path.slice(0, cut); ; ) {
      const folder = byPath.get(dir) as MemberFolder;
      folder.count += 1;
      folder.secret ||= item.secret;
      if (!dir) break;
      const up = dir.lastIndexOf("/");
      dir = up < 0 ? "" : dir.slice(0, up);
    }
  }
  const sort = (folder: MemberFolder) => {
    folder.folders.sort((a, b) => a.name.localeCompare(b.name));
    folder.members.sort((a, b) => a.path.localeCompare(b.path));
    folder.folders.forEach(sort);
  };
  sort(root);
  return root;
}

/** The last part of a member's path. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}
