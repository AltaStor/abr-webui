// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Hypervisor } from "@/types";

/** The i18n context a platform words a restore in: Hyper-V's storage
 *  locations and virtual switches, Proxmox VE's storages, nodes and bridges.
 *  Every "_hyperv" and "_proxmox" key falls back to the plain, vSphere one. */
export type RestoreTerms = "hyperv" | "proxmox";

export function restoreTermsOf(platform: Hypervisor | undefined): RestoreTerms | undefined {
  return platform === "hyperv" || platform === "proxmox" ? platform : undefined;
}
