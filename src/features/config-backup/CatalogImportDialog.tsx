// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, DatabaseArrowDown, FolderOpen, Loader2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { downloadText } from "@/lib/download";
import { formatDateTime } from "@/lib/format";
import { queryClient } from "@/lib/query";
import { apiErrorCode, apiErrorMessage, importCatalogSnapshot } from "@/services/api.http";
import { refreshWorld, useWorldStore } from "@/store/world";
import type { CatalogImportResult, ConfigBackupWhich, Repository } from "@/types";
import { useConfigBackups } from "./useConfigBackups";

/** The "archive file" source: a select item can't be "". */
const FILE = "file";

/** The tables an import reports, in the order the result lists them. */
const IMPORTED_TABLES = ["jobs", "backups", "repositories", "hypervisors", "users"] as const;

/** Refusals with a sentence of their own; anything else shows the appliance's. */
const REFUSALS = new Set(["wrong_password", "invalid_export", "incompatible_export"]);

/**
 * Bring a catalog export back into this appliance's catalog: an archive file,
 * or a configuration backup a repository holds (ABR-786). Given a repository,
 * it restores from there and offers no other source.
 *
 * The result is kept here, not in what opened the dialog: the import may
 * replace the record of the very repository it was read from.
 */
export function CatalogImportDialog({
  open,
  onOpenChange,
  repository,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repository?: Repository;
  onImported?: (result: CatalogImportResult) => void;
}) {
  const { t } = useTranslation("settings");
  const live = useWorldStore((s) => s.mode === "live");
  const repositories = useWorldStore((s) => s.repositories);
  const restoreConfigBackup = useWorldStore((s) => s.restoreConfigBackup);
  const fileInput = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState(FILE);
  const [file, setFile] = useState<File | null>(null);
  const [which, setWhich] = useState<ConfigBackupWhich>("current");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ source: string; fromFile: boolean; result: CatalogImportResult } | null>(null);

  const source = repository?.id ?? chosen;
  const fromFile = source === FILE;

  const close = (next: boolean) => {
    if (pending) return;
    onOpenChange(next);
    if (next) return;
    // A password must not outlive the dialog it was typed into.
    setChosen(FILE);
    setFile(null);
    setWhich("current");
    setPassword("");
    setTouched(false);
    setError(null);
    setDone(null);
  };

  const fileError = touched && fromFile && !file ? t("security.keyEscrow.import.fileRequired") : null;
  const passwordError =
    touched && !password
      ? t(fromFile ? "security.keyEscrow.import.passwordRequired" : "repositories:configBackups.passwordRequired")
      : null;

  const refusal = (code: string | null | undefined, message: string | null | undefined) =>
    code && REFUSALS.has(code) && (fromFile || code === "wrong_password")
      ? t(`security.keyEscrow.import.refusal.${code}`, { detail: message ?? "" })
      : (message ?? t("security.keyEscrow.import.failed"));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if ((fromFile && !file) || !password) return;
    if (fromFile && !live) {
      toast.info(t("toast.connectLive"));
      return;
    }
    setPending(true);
    try {
      let result: CatalogImportResult;
      let name: string;
      if (fromFile) {
        result = await importCatalogSnapshot(file as File, password);
        name = (file as File).name;
        refreshWorld();
      } else {
        const outcome = await restoreConfigBackup(source, password, which);
        if (!outcome.ok) {
          setError(refusal(outcome.code, outcome.message));
          return;
        }
        result = outcome.value;
        name = repository?.name ?? repositories.find((r) => r.id === source)?.name ?? source;
      }
      setDone({ source: name, fromFile, result });
      setPassword("");
      // Jobs, restore points, repositories and environments may all have
      // changed under the console.
      void queryClient.invalidateQueries();
      onImported?.(result);
      toast.success(t(fromFile ? "security.keyEscrow.import.toast" : "repositories:configBackups.restoredToast"));
    } catch (err) {
      setError(refusal(apiErrorCode(err), apiErrorMessage(err)));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {repository
              ? t("repositories:configBackups.restoreTitle", { name: repository.name })
              : t("security.keyEscrow.import.dialogTitle")}
          </DialogTitle>
          <DialogDescription>
            {t(repository ? "repositories:configBackups.restoreDescription" : "security.keyEscrow.import.dialogDescription")}
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <ImportResult {...done} onClose={() => close(false)} />
        ) : (
          <form onSubmit={(e) => void onSubmit(e)} noValidate className="space-y-4">
            <div className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <p className="text-xs text-warning-text">
                {t(fromFile ? "security.keyEscrow.import.warning" : "repositories:configBackups.restoreWarning")}
              </p>
            </div>

            {!repository && (
              <div className="space-y-1.5">
                <Label htmlFor="escrow-import-source">{t("security.keyEscrow.source.label")}</Label>
                <Select
                  value={chosen}
                  onValueChange={(value) => {
                    setChosen(value);
                    setWhich("current");
                    setError(null);
                  }}
                  disabled={pending}
                >
                  <SelectTrigger id="escrow-import-source">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={FILE}>{t("security.keyEscrow.source.file")}</SelectItem>
                    {repositories.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {t("security.keyEscrow.repositoryOption", { name: r.name })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {fromFile ? (
              <div className="space-y-1.5">
                <Label htmlFor="escrow-import-file">{t("security.keyEscrow.import.fileLabel")}</Label>
                <div className="flex items-center gap-2">
                  <Button
                    id="escrow-import-file"
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => fileInput.current?.click()}
                    aria-invalid={fileError ? true : undefined}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("security.keyEscrow.import.chooseFile")}
                  </Button>
                  <span className="min-w-0 truncate text-xs text-muted-foreground" data-testid="escrow-import-file-name">
                    {file ? file.name : t("security.keyEscrow.import.noFile")}
                  </span>
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".abrsnap"
                    className="hidden"
                    tabIndex={-1}
                    data-testid="escrow-import-input"
                    onChange={(e) => {
                      setFile(e.target.files?.[0] ?? null);
                      setError(null);
                      e.target.value = "";
                    }}
                  />
                </div>
                {fileError && <p className="text-xs text-danger-text">{fileError}</p>}
              </div>
            ) : (
              <CopySelect
                repositoryId={source}
                value={which}
                onChange={(next) => {
                  setWhich(next);
                  setError(null);
                }}
                disabled={pending}
              />
            )}

            <div className="space-y-1.5">
              <Label htmlFor="escrow-import-password">
                {t(fromFile ? "security.keyEscrow.passwordLabel" : "jobs:configBackup.form.password")}
              </Label>
              <PasswordInput
                id="escrow-import-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                autoComplete="off"
                aria-invalid={passwordError ? true : undefined}
                className="h-9"
                disabled={pending}
              />
              {passwordError && <p className="text-xs text-danger-text">{passwordError}</p>}
            </div>

            {error && (
              <p role="alert" className="break-words text-xs text-danger-text" data-testid="escrow-import-error">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => close(false)}>
                {t("common:actions.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={pending} data-testid="escrow-import-submit">
                {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <DatabaseArrowDown className="h-3.5 w-3.5" />}
                {fromFile
                  ? t(pending ? "security.keyEscrow.import.importing" : "security.keyEscrow.import.submit")
                  : t(pending ? "repositories:configBackups.restoring" : "repositories:configBackups.restore")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Which of a repository's two copies to bring back, each with its time once
 *  the repository has been read. A copy it lacks cannot be picked. */
function CopySelect({
  repositoryId,
  value,
  onChange,
  disabled,
}: {
  repositoryId: string;
  value: ConfigBackupWhich;
  onChange: (next: ConfigBackupWhich) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("repositories");
  const { data } = useConfigBackups(repositoryId);
  const held = data?.ok ? data.value : null;
  const note = (which: ConfigBackupWhich) => {
    if (held?.missing.includes(which)) return t("configBackups.missing");
    const copy = held?.copies.find((c) => c.which === which);
    return copy?.error ? t("configBackups.unreadableShort") : copy?.createdAt ? formatDateTime(copy.createdAt) : null;
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor="config-restore-copy">{t("configBackups.copyLabel")}</Label>
      <Select value={value} onValueChange={(next) => onChange(next as ConfigBackupWhich)} disabled={disabled}>
        <SelectTrigger id="config-restore-copy">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(["current", "previous"] as const).map((which) => (
            <SelectItem key={which} value={which} disabled={held?.missing.includes(which)}>
              {[t(`configBackups.which.${which}`), note(which)].filter(Boolean).join(" · ")}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** What an import wrote, whom it replaced, and what it left out. */
function ImportResult({
  source,
  fromFile,
  result,
  onClose,
}: {
  source: string;
  fromFile: boolean;
  result: CatalogImportResult;
  onClose: () => void;
}) {
  const { t } = useTranslation("settings");
  const settingsCount = Object.keys(result.configuration).length;
  const downloadSettings = () => {
    const lines = Object.keys(result.configuration)
      .sort()
      .map((key) => `${key}=${result.configuration[key]}`);
    downloadText(`${source}-default.env`, `${t("security.keyEscrow.import.settingsHeader")}\n${lines.join("\n")}\n`);
  };
  return (
    <div className="space-y-3 text-sm" data-testid="escrow-import-result">
      <p className="flex items-center gap-2 font-medium text-success-text">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        {fromFile
          ? t("security.keyEscrow.import.done", { file: source })
          : t("repositories:configBackups.restoredFrom", { name: source })}
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 border border-border px-3 py-2 text-xs">
        {IMPORTED_TABLES.map((table) => (
          <div key={table} className="contents">
            <dt className="text-muted-foreground">{t(`security.keyEscrow.import.tables.${table}`)}</dt>
            <dd className="nums text-right font-medium">{result.restored[table] ?? 0}</dd>
          </div>
        ))}
      </dl>
      {result.readThroughReplacedBy && (
        <p className="text-xs text-muted-foreground">{t("repositories:configBackups.repositoryReplaced")}</p>
      )}
      {result.replacedUsers.length > 0 && (
        <p className="text-xs text-warning-text">
          {t("security.keyEscrow.import.replacedUsers", { list: result.replacedUsers.join(", ") })}
        </p>
      )}
      {settingsCount > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("security.keyEscrow.import.settings", { count: settingsCount })}{" "}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={downloadSettings}>
            {t("security.keyEscrow.import.downloadSettings")}
          </button>
        </p>
      )}
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {t("common:actions.close")}
        </Button>
      </DialogFooter>
    </div>
  );
}
