// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useQuery } from "@tanstack/react-query";
import { qk } from "@/lib/query";
import { useRereadAfterRuns } from "@/lib/useRereadAfterRuns";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";

/** The configuration backups a repository holds; nothing is asked for null,
 *  or for a role that may not export the configuration. */
export function useConfigBackups(repositoryId: string | null) {
  const listConfigBackups = useWorldStore((s) => s.listConfigBackups);
  const mode = useWorldStore((s) => s.mode);
  const allowed = useCan("system.export");
  const queryKey = [...qk.configBackups, repositoryId, mode];
  const enabled = allowed && repositoryId !== null;
  useRereadAfterRuns(
    "config-backup",
    queryKey,
    () => listConfigBackups(repositoryId as string, { background: true }),
    enabled,
  );
  return useQuery({
    queryKey,
    queryFn: () => listConfigBackups(repositoryId as string),
    enabled,
    // A job may have stored one since the last look.
    staleTime: 0,
  });
}
