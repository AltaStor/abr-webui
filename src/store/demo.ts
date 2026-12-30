// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * What the demo world brings along besides its data. It arrives with the
 * simulator (`world.sim.ts`), which only a build with the demo world has: see
 * `__DEMO_WORLD__` in vite.config.ts. Null for a console of a server.
 */
import type { SystemLogEntry } from "@/features/logs/types";
import type { LoginResult } from "@/services/api.http";
import type { FlrClient } from "@/types/flr";
import type { WorldData } from "./world.types";

export interface DemoParts {
  flr: FlrClient;
  /** Answers the sign-in form; rejects as the server does. */
  signIn: (name: string, password: string, durationSeconds?: number) => LoginResult;
  /** The password of every demo account, for the form to tell. */
  password: string;
  systemLog: (world: Pick<WorldData, "sessions" | "threats" | "alerts" | "vms">) => SystemLogEntry[];
}

export let demo: DemoParts | null = null;

export function setDemo(parts: DemoParts): void {
  demo = parts;
}
