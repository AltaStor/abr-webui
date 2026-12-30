// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation, Trans } from "react-i18next";
import { AlertTriangle, Loader2, Trash2 } from "@/lib/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { useWorldStore } from "@/store/world";
import type { BlockingJobRef } from "@/store/world.types";
import type { Environment } from "@/types";
import { countOf } from "@/lib/count";

interface DeleteEnvironmentDialogProps {
  environment: Environment | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Confirmation for removing a registered hypervisor environment. The
 * appliance refuses (409 `inventory_in_use`) while a job targets the
 * environment or a run on it is still going, so the dialog says so before the
 * press: it names the jobs the console knows of (each job's VM scope) and
 * keeps the Remove button disabled, as Delete repository does. A refusal that
 * still comes (a job created elsewhere) replaces that estimate.
 */
export function DeleteEnvironmentDialog({ environment, open, onOpenChange }: DeleteEnvironmentDialogProps) {
  const { t } = useTranslation("inventory");
  const deleteEnvironment = useWorldStore((s) => s.deleteEnvironment);
  const jobs = useWorldStore((s) => s.jobs);
  const vms = useWorldStore((s) => s.vms);
  const sessions = useWorldStore((s) => s.sessions);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ jobs: BlockingJobRef[]; sessions: number } | null>(null);

  useEffect(() => {
    if (open) {
      setDeleting(false);
      setError(null);
      setRefusal(null);
    }
  }, [open, environment?.id]);

  const envVmIds = useMemo(
    () => new Set(environment ? vms.filter((v) => v.environmentId === environment.id).map((v) => v.id) : []),
    [environment, vms],
  );
  // A backup copy job reads restore points, not the environment: the
  // appliance does not count it, so neither does the console.
  // An inventory-backup job backs up the environment itself (ABR-813).
  const referencingJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          (j.type !== "backup-copy" &&
            (j.environmentId ? j.environmentId === environment?.id : j.vmIds.some((vmId) => envVmIds.has(vmId)))) ||
          (environment !== null && j.inventoryBackup?.inventory.id === environment.id),
      ),
    [jobs, envVmIds, environment],
  );
  // A session does not name its environment; the job it belongs to does.
  const activeRuns = useMemo(() => {
    const environmentOf = new Map(jobs.map((j) => [j.id, j.environmentId]));
    return sessions.filter((s) => {
      if (s.status !== "running" && s.status !== "queued") return false;
      const environmentId = s.jobId ? environmentOf.get(s.jobId) : null;
      return environmentId ? environmentId === environment?.id : s.vmResults.some((r) => envVmIds.has(r.vmId));
    }).length;
  }, [sessions, jobs, envVmIds, environment?.id]);

  if (!environment) return null;

  const blockingJobs = refusal ? refusal.jobs : referencingJobs;
  const blockingRuns = refusal ? refusal.sessions : activeRuns;
  const blocked = refusal !== null || blockingJobs.length > 0 || blockingRuns > 0;

  const handleConfirm = async () => {
    if (deleting || blocked) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await deleteEnvironment(environment.id);
      if (res.ok) {
        // Removed, but something stayed behind on the platform (a Proxmox VE
        // cluster that did not answer keeps AltaStor's token and key): the
        // appliance names it, and the operator has to remove it by hand.
        if (res.warnings?.length) {
          toast.warning(t("removeEnvironment.toast.removedWithWarnings.title"), {
            description: res.warnings.join(" "),
            duration: Infinity,
          });
        } else {
          toast.success(t("removeEnvironment.toast.removed.title"), {
            description: t("removeEnvironment.toast.removed.description", { name: environment.name }),
          });
        }
        onOpenChange(false);
        return;
      }
      if (res.reason === "jobs") {
        setRefusal({ jobs: res.jobs, sessions: res.sessions });
      } else {
        setError(res.message);
      }
    } catch {
      setError(t("removeEnvironment.toast.failed.description"));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (deleting ? undefined : onOpenChange(o))}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center bg-danger-subtle text-danger">
            <Trash2 className="h-5 w-5" />
          </div>
          <DialogTitle>{t("removeEnvironment.title", { name: environment.name })}</DialogTitle>
          <DialogDescription>
            {blocked ? (
              t("removeEnvironment.blockedDescription")
            ) : (
              <Trans
                i18nKey="removeEnvironment.description"
                ns="inventory"
                values={{ hosts: countOf("host", environment.hostCount), vms: countOf("vm", environment.vmCount) }}
                components={{ 1: <span className="font-medium text-foreground" /> }}
              />
            )}
          </DialogDescription>
        </DialogHeader>

        {!blocked && environment.hypervisor === "proxmox" && (
          <p className="border-l-2 border-border pl-3 text-xs text-muted-foreground">
            {t("removeEnvironment.proxmoxNote")}
          </p>
        )}

        {blockingJobs.length > 0 && (
          <BlockPanel>
            <Trans
              i18nKey="removeEnvironment.jobsBlock"
              ns="inventory"
              count={blockingJobs.length}
              values={{ count: blockingJobs.length }}
              components={{ 1: <span className="nums font-semibold" /> }}
            />
            <ul className="list-inside list-disc space-y-0.5">
              {blockingJobs.map((job) => (
                <li key={job.id} className="font-medium">
                  {job.name}
                </li>
              ))}
            </ul>
          </BlockPanel>
        )}
        {(blockingRuns > 0 || (refusal && blockingJobs.length === 0)) && (
          <BlockPanel>
            <Trans
              i18nKey="removeEnvironment.runsBlock"
              ns="inventory"
              count={Math.max(blockingRuns, 1)}
              values={{ count: Math.max(blockingRuns, 1) }}
              components={{ 1: <span className="nums font-semibold" /> }}
            />
          </BlockPanel>
        )}
        {error && (
          <BlockPanel>
            <p>{error}</p>
          </BlockPanel>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={deleting}>
            {t(blocked ? "common:actions.close" : "common:actions.cancel")}
          </Button>
          <Button variant="destructive" disabled={deleting || blocked} onClick={() => void handleConfirm()}>
            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {deleting ? t("removeEnvironment.removing") : t("removeEnvironment.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BlockPanel({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 border border-danger/30 bg-danger-subtle px-3 py-2.5">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <div className="space-y-1 text-xs text-danger">{children}</div>
    </div>
  );
}
