// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Key escrow — a copy of the encryption keys that survives this appliance.
 *
 * A job that turns encryption on without a key of its own gets one minted
 * server-side, and it is never displayed to anybody. It is stored on the job
 * record and on every restore point written with it, which makes restores work
 * without asking — and makes the catalog the only place the key exists. Lose
 * the appliance and its database, and encrypted restore points sitting safely
 * in a repository become unreadable: the classic case of the only copy of the
 * key being inside the box the key was protecting.
 *
 * NIST SP 800-209 and ISO/IEC 27040 both want keys recoverable independently
 * of the system they protect. This is that mechanism: an archive of the catalog
 * — jobs, restore points and their keys included — encrypted under a password
 * the operator chooses and downloaded to somewhere that is not this appliance.
 * It is deliberately NOT a way to read a key out in the clear; what comes back
 * is an archive, and only this password opens it.
 *
 * Import is the other half: the archive goes back into a catalog — this
 * appliance's after a rebuild, or a new one — and its jobs and restore points
 * bring their keys with them (`abr system import` does the same).
 *
 * Both also work on a repository, which keeps the archive as its configuration
 * backup; a config-backup job does that on a schedule (ABR-786).
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { DatabaseArrowDown, KeyRound } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { CatalogExportForm } from "@/features/config-backup/CatalogExportForm";
import { CatalogImportDialog } from "@/features/config-backup/CatalogImportDialog";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import { SettingsSection } from "../SettingsSection";

export function KeyEscrowCard() {
  const { t } = useTranslation("settings");
  const canExport = useCan("system.export");
  const canImport = useCan("system.import");
  const [importing, setImporting] = useState(false);

  return (
    <SettingsSection
      title={t("security.keyEscrow.title")}
      description={t("security.keyEscrow.description")}
      icon={KeyRound}
    >
      {canExport && (
        <>
          <CatalogExportForm />
          <ScheduleHint />
        </>
      )}
      {canImport && (
        <div className={canExport ? "space-y-2 border-t border-border/60 py-3.5" : "space-y-2 py-3.5"}>
          <p className="text-sm font-medium">{t("security.keyEscrow.import.title")}</p>
          <p className="max-w-prose text-xs text-muted-foreground">{t("security.keyEscrow.import.description")}</p>
          <Button variant="outline" size="sm" onClick={() => setImporting(true)} data-testid="escrow-import-open">
            <DatabaseArrowDown className="h-3.5 w-3.5" />
            {t("security.keyEscrow.import.open")}
          </Button>
          <CatalogImportDialog open={importing} onOpenChange={setImporting} />
        </div>
      )}
    </SettingsSection>
  );
}

/** Exports on a schedule are a config-backup job's: the ones there are, or
 *  where to make one. */
function ScheduleHint() {
  const { t } = useTranslation("settings");
  const jobs = useWorldStore((s) => s.jobs).filter((j) => j.type === "config-backup");
  return (
    <div className="space-y-1 border-t border-border/60 py-3.5 text-xs" data-testid="escrow-schedule-hint">
      <p className="text-sm font-medium">{t("security.keyEscrow.schedule.title")}</p>
      <p className="max-w-prose text-muted-foreground">{t("security.keyEscrow.schedule.description")}</p>
      <p className="flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
        {jobs.map((job) => (
          <Link key={job.id} to={`/jobs/${job.id}`} className="text-primary underline-offset-2 hover:underline">
            {job.name}
          </Link>
        ))}
        <Link to="/jobs/new/config-backup" className="text-primary underline-offset-2 hover:underline">
          {t("security.keyEscrow.schedule.create")}
        </Link>
      </p>
    </div>
  );
}
