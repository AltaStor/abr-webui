// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Hypervisor } from "@/types";

/** Client-side rules for the "Restored VM name" field — mirrors the
 *  characters vSphere/Hyper-V forbid in a VM/folder name, checked up front
 *  so the wizard never round-trips an invalid name to the appliance. Empty
 *  is valid: the appliance then defaults to "<source>-restored". A name that
 *  passes these syntax checks can still collide with a VM already in the
 *  target environment — pass `existingNames` (case-insensitive) to catch
 *  that too; when it's omitted (data not loaded yet) uniqueness is left to
 *  the appliance's own check on submit. */
export const RESTORED_VM_NAME_MAX_LENGTH = 80;
const RESTORED_VM_NAME_FORBIDDEN_CHARS = /[\\/:*?"<>|]/;
const RESTORED_VM_NAME_NON_ASCII = /[^\x20-\x7e]/;

/** PVE's dns-name format, which a Proxmox VE VM's name must follow: letters,
 *  digits and hyphens, in parts separated by dots, up to 63 characters
 *  (`VM_NAME` in abr-core's PVE plugin). */
const PVE_VM_NAME = /^(?=.{1,63}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

export type RestoredVmNameError =
  | "whitespace"
  | "tooLong"
  | "forbiddenChars"
  | "nonAscii"
  | "pveName"
  | "duplicate";

/** `platform` is the target environment's: a Proxmox VE VM's name follows
 *  PVE's stricter rule on top of the others. */
export function validateRestoredVmName(
  name: string,
  existingNames?: ReadonlySet<string>,
  platform?: Hypervisor,
): RestoredVmNameError | null {
  if (!name) return null;
  if (name !== name.trim()) return "whitespace";
  if (name.length > RESTORED_VM_NAME_MAX_LENGTH) return "tooLong";
  if (RESTORED_VM_NAME_FORBIDDEN_CHARS.test(name)) return "forbiddenChars";
  if (RESTORED_VM_NAME_NON_ASCII.test(name)) return "nonAscii";
  if (platform === "proxmox" && !PVE_VM_NAME.test(name)) return "pveName";
  if (existingNames?.has(name.toLowerCase())) return "duplicate";
  return null;
}
