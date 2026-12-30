// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/// <reference types="vite/client" />

declare const __ABR_API_MAJOR__: number;
declare const __ABR_API_MINOR__: number;
/** The console's own build (vite.config.ts `webuiBuild`). */
declare const __ABR_WEBUI_BUILD__: string;
/** Whether this build has the demo world with its invented data: only the dev
 *  server, and a build made with ABR_DEMO_WORLD=1. */
declare const __DEMO_WORLD__: boolean;
