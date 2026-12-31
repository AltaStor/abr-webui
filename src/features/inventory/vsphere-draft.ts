// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { EnvironmentVsphereAccess, VsphereApi } from "@/types";

/** An environment's Advanced settings as its form holds them. */
export interface VsphereAccessDraft {
  api: VsphereApi | "inherit";
  /** Empty inherits the server-wide library. */
  library: string;
}

export const vsphereDraftOf = (access: EnvironmentVsphereAccess): VsphereAccessDraft => ({
  api: access.apiSetting,
  library: access.library ?? "",
});
