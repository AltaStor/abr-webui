// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useCallback } from "react";
import { allows, useGrants, type Grants } from "@/store/permissions";
import type { SessionType } from "@/types";

/** What can be done to a job. "edit" is also its switch on and off. */
export type JobAction = "run" | "stop" | "edit" | "delete" | "retention";

const FUNCTION_OF: Record<JobAction, string> = {
  run: "job.start",
  stop: "session.stop",
  edit: "job.edit",
  delete: "job.delete",
  retention: "job.retention",
};

/** Whether `grants` allow it for a job, or for a run, of this type. The server's
 *  rules (`python/srv/api/jobs.py`, `sessions.py`): the backups
 *  of an inventory-backup job hold a cluster's keys, so whatever is done to one
 *  takes the right to open them as well; a config-backup job writes the whole
 *  configuration under a password of its editor's, so changing one takes the
 *  right to export it. */
export function mayDo(grants: Grants, action: JobAction, type: SessionType): boolean {
  if (!allows(grants, FUNCTION_OF[action])) return false;
  if (type === "inventory-backup") return allows(grants, "inventory_backup.open");
  if (type === "config-backup" && action === "edit") return allows(grants, "system.export");
  return true;
}

/** Whether the signed-in user may do something to a job. The one check for
 *  every button and menu entry that acts on a job. */
export function useMayDo(): (action: JobAction, of: { type: SessionType }) => boolean {
  const grants = useGrants();
  return useCallback((action, of) => mayDo(grants, action, of.type), [grants]);
}
