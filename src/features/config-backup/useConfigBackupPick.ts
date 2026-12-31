// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { defaultConfigBackup } from "@/lib/config-backup";
import type { ConfigBackupChoice, ConfigBackupCopy, RepositoryConfigBackups } from "@/types";
import { useConfigBackups } from "./useConfigBackups";

/** What a restore or a rebuild takes from a repository, as its picker has it. */
export interface ConfigBackupPick {
  held: RepositoryConfigBackups | null;
  loading: boolean;
  /** Why the repository could not be listed. */
  problem: string | null;
  /** Null until one is picked, and where the list cannot be read: the
   *  appliance then takes this server's newest. */
  choice: ConfigBackupChoice | null;
  copy: ConfigBackupCopy | null;
  /** The list is there and none of it is picked. */
  missing: boolean;
  pick: (choice: ConfigBackupChoice | null) => void;
}

/** Names one backup of a repository, as a picker's value. */
export const keyOf = (choice: ConfigBackupChoice) => `${choice.serverId}/${choice.name}`;

/** The configuration backup chosen in a repository: this server's newest until
 *  another is picked. Nothing is asked for null. */
export function useConfigBackupPick(repositoryId: string | null): ConfigBackupPick {
  const { data, isLoading } = useConfigBackups(repositoryId);
  const [picked, setPicked] = useState<{ repositoryId: string | null; choice: ConfigBackupChoice } | null>(null);
  const held = data?.ok ? data.value : null;
  const choice = !held
    ? null
    : picked?.repositoryId === repositoryId
      ? picked.choice
      : defaultConfigBackup(held);
  const copy = (choice && held?.copies.find((c) => keyOf(c) === keyOf(choice))) ?? null;
  return {
    held,
    loading: isLoading,
    problem: data && !data.ok ? data.message : null,
    choice: copy ? choice : null,
    copy,
    missing: held !== null && !copy,
    pick: (next) => setPicked(next && { repositoryId, choice: next }),
  };
}
