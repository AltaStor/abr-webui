// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useParams } from "react-router-dom";
import { AlertTriangle, Cluster, Lock } from "@/lib/icons";
import { useInputBeforeSignIn } from "@/app/unsaved";
import { NotPermitted } from "@/components/NotPermitted";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RecoveryKeyDialog } from "@/features/inventory-backups/RecoveryKeyDialog";
import { hasInventoryBackups, INVENTORY_BACKUP_KEEP, INVENTORY_BACKUP_MIN_PASSWORD } from "@/lib/inventory-backup";
import { cn } from "@/lib/utils";
import { hasRead } from "@/store/selectors";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { BackupJob, InventoryBackupJobSaved } from "@/types";
import { ConfigJobForm, type KeptInput } from "./components/ConfigJobForm";
import { FormCard, ToggleRow, WizardSkeleton } from "./components/FormBits";
import { SummaryRow } from "./components/JobSummaryPanel";

/** Plain ASCII in every language: the appliance refuses accents in a name. */
const DEFAULT_NAME = "Cluster configuration";

/** What an edit does about the recovery key: leave it, make a new one, or stop using one. */
type KeyChoice = "keep" | "new" | "stop";

/**
 * The form of an inventory-backup job (ABR-813): which inventory's
 * configuration, where to, under which password and recovery key, how many
 * backups to keep and when. It has no VMs, retention or backup options, and
 * both creating and changing one take the right to open inventory backups,
 * since they hold the cluster's keys.
 */
export default function InventoryBackupJobPage() {
  const { t } = useTranslation("jobs");
  const { jobId } = useParams<{ jobId: string }>();
  const ready = useWorldStore(hasRead("jobs", "environments"));
  const existing = useWorldStore((s) => (jobId ? s.jobs.find((j) => j.id === jobId) : undefined));
  const canOpen = useCan("inventory_backup.open");
  const canCreate = useCan("job.create");
  const canEdit = useCan("job.edit");
  if (!canOpen || (jobId ? !canEdit : !canCreate)) return <NotPermitted />;
  if (!ready) return <WizardSkeleton title={t("create.loadingJob")} />;
  if (jobId && !existing?.inventoryBackup) return <Navigate to="/jobs" replace />;
  return <InventoryBackupForm existing={existing} />;
}

/** What only this form asks for. */
interface OwnInput {
  inventoryId: string;
  /** On creation: make a recovery key. */
  recoveryKey: boolean;
  keyChoice: KeyChoice;
}

function InventoryBackupForm({ existing }: { existing?: BackupJob }) {
  const { t } = useTranslation("inventoryBackups");
  const { t: tCommon } = useTranslation("common");
  const environments = useWorldStore((s) => s.environments);
  const createJob = useWorldStore((s) => s.createInventoryBackupJob);
  const updateJob = useWorldStore((s) => s.updateInventoryBackupJob);
  const stored = existing?.inventoryBackup;
  const inventories = environments.filter(hasInventoryBackups);

  const [opened] = useState<OwnInput>(() => ({
    inventoryId: stored?.inventory.id ?? (inventories.length === 1 ? inventories[0].id : ""),
    recoveryKey: false,
    keyChoice: "keep",
  }));
  const before = useInputBeforeSignIn<KeptInput>()?.own as OwnInput | undefined;
  const [own, setOwn] = useState<OwnInput>(before ?? opened);
  const { inventoryId, recoveryKey, keyChoice } = own;
  const set = (patch: Partial<OwnInput>) => setOwn((o) => ({ ...o, ...patch }));
  /** The recovery key a save made, and how to leave once it is kept. */
  const [shownKey, setShownKey] = useState<{ key: string; leave: () => void } | null>(null);

  const inventory = stored?.inventory ?? {
    id: inventoryId || null,
    name: environments.find((e) => e.id === inventoryId)?.name ?? null,
  };
  const willHaveKey = existing ? (keyChoice === "keep" ? Boolean(stored?.recoveryKey) : keyChoice === "new") : recoveryKey;

  return (
    <>
      <ConfigJobForm<InventoryBackupJobSaved>
        id="inventory-job"
        existing={existing}
        stored={stored}
        defaults={{ name: DEFAULT_NAME, atTime: "02:00" }}
        limits={{ keep: INVENTORY_BACKUP_KEEP, password: INVENTORY_BACKUP_MIN_PASSWORD }}
        texts={{
          title: t(existing ? "form.editTitle" : "form.title"),
          description: t(existing ? "form.editDescription" : "form.description"),
          repositoriesHint: t(existing ? "form.repositoriesEditHint" : "form.repositoriesHint"),
          secrets: t("form.secrets"),
          keepHint: t("form.keepHint"),
        }}
        own={{ input: own, opened }}
        problem={!existing && !inventoryId && t("form.errors.inventory")}
        what={
          <FormCard icon={Cluster} title={t("form.inventory")} hint={t(existing ? "form.inventoryFixed" : "form.inventoryHint")}>
            {existing ? (
              <p className="text-sm font-medium">{inventory.name ?? inventory.id ?? "—"}</p>
            ) : inventories.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("form.noInventory")}</p>
            ) : (
              <Select value={inventoryId} onValueChange={(id) => set({ inventoryId: id })}>
                <SelectTrigger className="sm:w-80" aria-label={t("form.inventory")}>
                  <SelectValue placeholder={t("form.chooseInventory")} />
                </SelectTrigger>
                <SelectContent>
                  {inventories.map((environment) => (
                    <SelectItem key={environment.id} value={environment.id}>
                      {environment.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">{t("form.whatItHolds")}</p>
          </FormCard>
        }
        // A new job may leave the choice to the inventory's backup jobs; an edit replaces the list, so it keeps one.
        repositories={{ required: Boolean(existing), none: t("form.ofBackupJobs"), empty: t("form.noRepository") }}
        secrets={{
          warning: (
            <div className="space-y-1 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
              {(["noSecretNoBackup", "lostWithServer", "holdsKeys"] as const).map((key) => (
                <p key={key} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t(`form.warnings.${key}`)}
                </p>
              ))}
            </div>
          ),
          more: (keepsPassword) =>
            existing ? (
              <>
                <RecoveryKeyChoice has={Boolean(stored?.recoveryKey)} value={keyChoice} onChange={(choice) => set({ keyChoice: choice })} />
                {(!keepsPassword || keyChoice !== "keep") && (
                  <p className="text-xs text-muted-foreground">{t("form.oldBackups")}</p>
                )}
              </>
            ) : (
              <ToggleRow label={t("form.recoveryKey")} hint={t("form.recoveryKeyHint")} checked={recoveryKey} onChange={(on) => set({ recoveryKey: on })} />
            ),
        }}
        summary={{
          top: (
            <SummaryRow icon={Cluster} label={t("form.inventory")} wrap>
              <span className="font-medium">{inventory.name ?? tCommon("generic.na")}</span>
            </SummaryRow>
          ),
          bottom: (
            <SummaryRow icon={Lock} label={t("form.opensWith")} wrap>
              <span className="font-medium">{t(willHaveKey ? "facts.opensWithBoth" : "facts.opensWithPassword")}</span>
            </SummaryRow>
          ),
        }}
        create={(input) => createJob({ ...input, inventoryId, recoveryKey })}
        update={(id, input) => updateJob(id, keyChoice === "keep" ? input : { ...input, recoveryKey: keyChoice === "new" })}
        onSaved={(saved, leave) => (saved?.recoveryKey ? setShownKey({ key: saved.recoveryKey, leave }) : leave())}
      />
      {shownKey && <RecoveryKeyDialog recoveryKey={shownKey.key} onClose={shownKey.leave} />}
    </>
  );
}

/** An edit's recovery key: keep it as it is, make a new one, or stop using one. */
function RecoveryKeyChoice({ has, value, onChange }: { has: boolean; value: KeyChoice; onChange: (value: KeyChoice) => void }) {
  const { t } = useTranslation("inventoryBackups");
  const choices: KeyChoice[] = has ? ["keep", "new", "stop"] : ["keep", "new"];
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">{t("form.recoveryKey")}</p>
      <p className="text-xs text-muted-foreground">{t(has ? "form.recoveryKeyHas" : "form.recoveryKeyNone")}</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("form.recoveryKey")}>
        {choices.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={value === choice}
            onClick={() => onChange(choice)}
            className={cn(
              "border px-3 py-1 text-sm font-medium transition-colors",
              value === choice ? "border-primary/40 bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`form.keyChoice.${has ? choice : choice === "keep" ? "none" : "new"}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
