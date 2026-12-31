// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Navigate, useParams } from "react-router-dom";
import { AlertTriangle, ServerCog } from "@/lib/icons";
import { NotPermitted } from "@/components/NotPermitted";
import { CONFIG_BACKUP_KEEP, CONFIG_BACKUP_MIN_PASSWORD } from "@/lib/config-backup";
import { hasRead } from "@/store/selectors";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { ConfigJobForm } from "./components/ConfigJobForm";
import { WizardSkeleton } from "./components/FormBits";
import { SummaryRow } from "./components/JobSummaryPanel";

/** Plain ASCII in every language: the appliance refuses accents in a name. */
const DEFAULT_NAME = "Configuration backup";

/**
 * The form of a config-backup job (ABR-786): where the appliance's encrypted
 * configuration goes, under which password, how many backups stay and when. It
 * has no VMs, retention or backup options, and both creating and changing one take the right to
 * export the configuration, since its copies hold all of it.
 */
export default function ConfigBackupJobPage() {
  const { t } = useTranslation("jobs");
  const { jobId } = useParams<{ jobId: string }>();
  const ready = useWorldStore(hasRead("jobs"));
  const existing = useWorldStore((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const canExport = useCan("system.export");
  const canEdit = useCan("job.edit");
  if (!canExport || (jobId && !canEdit)) return <NotPermitted />;
  // The form takes its first values from the job.
  if (!ready) return <WizardSkeleton title={t("create.loadingJob")} />;
  if (jobId && !existing) return <Navigate to="/jobs" replace />;
  return <ConfigBackupForm existing={existing} />;
}

function ConfigBackupForm({ existing }: { existing?: BackupJob }) {
  const { t } = useTranslation("jobs");
  const createJob = useWorldStore((s) => s.createConfigBackupJob);
  const updateJob = useWorldStore((s) => s.updateConfigBackupJob);
  const stored = existing?.configBackup;
  return (
    <ConfigJobForm
      id="config-job"
      existing={existing}
      stored={stored}
      defaults={{ name: DEFAULT_NAME, atTime: "03:00" }}
      limits={{ keep: CONFIG_BACKUP_KEEP, password: CONFIG_BACKUP_MIN_PASSWORD }}
      texts={{
        title: t(existing ? "configBackup.form.editTitle" : "configBackup.form.title"),
        description: t(existing ? "configBackup.form.editDescription" : "configBackup.form.description"),
        repositoriesHint: t("configBackup.form.repositoriesHint"),
        secrets: t("configBackup.form.password"),
        keepHint: t("configBackup.form.keepHint"),
      }}
      repositories={{ required: true, none: t("common:generic.na"), empty: t("page.addConfigJobNeedsRepo") }}
      secrets={{
        warning: (
          <div className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <p className="text-xs text-warning-text">{t("configBackup.passwordWarning")}</p>
          </div>
        ),
        more: (keepsPassword) =>
          stored?.passwordSet &&
          !keepsPassword && <p className="text-xs text-muted-foreground">{t("configBackup.form.oldCopies")}</p>,
      }}
      summary={{
        top: (
          <SummaryRow icon={ServerCog} label={t("configBackup.summary.stores")} wrap>
            <span className="font-medium">{t("configBackup.summary.configuration")}</span>
          </SummaryRow>
        ),
      }}
      create={async (input) => ({ job: await createJob(input) })}
      update={updateJob}
    />
  );
}
