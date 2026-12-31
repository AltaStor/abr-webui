// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { toast } from "@/components/ui/sonner";
import { apiErrorMessage } from "@/services/api.http";
import { useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { deletedDescription } from "./components/DeleteJobDialog";
import { runRefusedReason } from "@/lib/run-refused";
import { jobScheduleLabel } from "./lib";

/** What the console has to say, and under it the server's own words, which are
 *  the reason and never the verdict. */
function failure(t: TFunction<"jobs">, key: string, err: unknown) {
  const reason = apiErrorMessage(err);
  return (
    <span className="block">
      {t(key)}
      {reason && <span className="mt-1 block">{reason}</span>}
    </span>
  );
}

/**
 * What the jobs list and a job's own page do to a job, with what they say about
 * it. `on` is where it is asked for: on the job's page its run is in view, on
 * the list the way to it is offered.
 */
export function useJobActions(on: "list" | "page") {
  const { t } = useTranslation("jobs");
  const navigate = useNavigate();
  const runJob = useWorldStore((s) => s.runJob);
  const setJobEnabled = useWorldStore((s) => s.setJobEnabled);
  const deleteJob = useWorldStore((s) => s.deleteJob);

  return useMemo(
    () => ({
      run: async (job: BackupJob, forceFull = false): Promise<void> => {
        const run = await runJob(job.id, undefined, forceFull);
        if (!run.sessionId) {
          toast.error(t("domain:runRefused.title", { name: job.name }), { description: runRefusedReason(job, run) });
        } else if (on === "page") {
          toast.success(t("toast.started", { name: job.name }), { description: t("toast.startedBelow") });
        } else {
          toast.success(t("toast.started", { name: job.name }), {
            description: forceFull ? t("toast.startedFullDesc") : t("toast.startedDesc"),
            action: { label: t("toast.watch"), onClick: () => navigate(`/jobs/${job.id}`) },
          });
        }
      },

      setEnabled: async (job: BackupJob, enabled: boolean): Promise<void> => {
        try {
          await setJobEnabled(job.id, enabled);
          toast.success(t(enabled ? "toast.enabled" : "toast.disabled", { name: job.name }), {
            description: enabled
              ? t("toast.enabledDesc", { when: jobScheduleLabel({ ...job, state: "idle" }) })
              : t("toast.disabledDesc"),
          });
        } catch (err) {
          toast.error(t(enabled ? "toast.enableFailed" : "toast.disableFailed", { name: job.name }), {
            description: failure(t, "toast.enableDisableFailedDesc", err),
          });
        }
      },

      /** Answers whether the job is gone. */
      remove: async (job: BackupJob, deleteReplica = false): Promise<boolean> => {
        try {
          const outcome = await deleteJob(job.id, { deleteReplica });
          toast.success(t("toast.deleted", { name: job.name }), { description: deletedDescription(job, outcome) });
          return true;
        } catch (err) {
          toast.error(t("toast.deleteFailed", { name: job.name }), {
            description: failure(t, "toast.deleteFailedDesc", err),
          });
          return false;
        }
      },
    }),
    [on, t, navigate, runJob, setJobEnabled, deleteJob],
  );
}
