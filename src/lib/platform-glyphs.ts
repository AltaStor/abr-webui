// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { ComponentType } from "react";
import type { Hypervisor } from "@/types";
import { ProxmoxLogo, WindowsLogo } from "@/lib/icons";
import { VmwareLogo } from "@/lib/vmware-logo";

export type PlatformLogo = ComponentType<{ className?: string }>;

/** Per-platform brand mark, shown as a small chip on hosts & clusters. */
export const PLATFORM_LOGO: Record<Hypervisor, PlatformLogo> = {
  vmware: VmwareLogo,
  hyperv: WindowsLogo,
  proxmox: ProxmoxLogo,
};
