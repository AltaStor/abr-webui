// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useQuery } from "@tanstack/react-query";
import { useFlr } from "./lib";

export const FILE_SESSIONS_KEY = ["flr", "sessions"] as const;

/** The open sessions, polled in the background (a poll is no request of the user's). */
export function useOpenFileSessions(enabled = true) {
  const flr = useFlr();
  return useQuery({
    queryKey: FILE_SESSIONS_KEY,
    queryFn: () => flr.list({ background: true }),
    enabled,
    refetchInterval: 15_000,
    retry: false, // the next poll asks again
  });
}
