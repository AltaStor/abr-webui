// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2, Lock, LockKeyhole, ShieldCheck, Wrench } from "@/lib/icons";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { useWorldStore } from "@/store/world";
import type { RepositoryEdit } from "@/store/world.types";
import type {
  ImmutabilityEffect,
  Repository,
  RepositoryValidationResult,
  S3ConnectionCheck,
} from "@/types";
import { ImmutabilityFields } from "./ImmutabilityFields";
import { ImmutabilityEffectPanel } from "./ImmutabilityEffectPanel";
import { ValidationResultPanel } from "./ValidationResultPanel";
import { S3ConnectionFields } from "./S3ConnectionFields";
import { s3Changes, s3DraftProblem, s3ToDraft, type S3Draft } from "./s3";
import { ShareFields } from "./ShareFields";
import {
  draftToHostAccount,
  draftToShare,
  hostAccountChanged,
  shareDraftChanged,
  shareDraftProblem,
  shareToDraft,
  type ShareDraft,
} from "./share";
import {
  RESOURCE_NAME_MAX_LENGTH,
  resourceNameErrorKey,
  resourceNameProblem,
} from "@/lib/resource-name";
import { immutabilityLabel } from "./repoMeta";
import {
  draftToImmutability,
  draftValid,
  immutabilityChange,
  immutabilityEnabled,
  immutabilityToDraft,
  sameImmutability,
  weakensLock,
  type ImmutabilityDraft,
} from "./immutability";
import { useCan } from "@/store/permissions";

interface EditRepositoryDialogProps {
  repo: Repository | null;
  /** Restore points already stored here. Decides whether "apply to stored
   *  backups" has anything to act on, and whether a lock change needs the
   *  "this does not reach what is already written" warning at all. */
  restorePointCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Edit an existing repository — its name, (for object storage) its endpoint,
 * keys and Object Lock configuration, (for an SMB repository) the share Hyper-V hosts reach it
 * by and its host account, and (for a local repository this appliance shares)
 * whether its backup sessions are locked against the hosts.
 *
 * Immutability used to be write-once: it could be set while creating a
 * repository and never seen again, so a lock that was too short, too long or
 * simply wrong was permanent as far as the console was concerned. Everything
 * the appliance offers for it is reachable from here now — read the current
 * setting, change it, validate it against the real bucket, and put the backups
 * already stored under it — through the common API rather than any console-side
 * notion of what immutability means.
 */
export function EditRepositoryDialog({
  repo,
  restorePointCount,
  open,
  onOpenChange,
}: EditRepositoryDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0">
        {repo && (
          <EditRepositoryForm
            key={repo.id}
            repo={repo}
            restorePointCount={restorePointCount}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditRepositoryForm({
  repo,
  restorePointCount,
  onClose,
}: {
  repo: Repository;
  restorePointCount: number;
  onClose: () => void;
}) {
  const { t } = useTranslation("repositories");
  const { t: tCommon } = useTranslation("common");
  const editRepository = useWorldStore((s) => s.editRepository);
  const setRepositoryShareProtected = useWorldStore((s) => s.setRepositoryShareProtected);
  const verifyRepositoryImmutability = useWorldStore((s) => s.verifyRepositoryImmutability);
  const applyRepositoryImmutability = useWorldStore((s) => s.applyRepositoryImmutability);
  const canValidateLock = useCan("repository.verify");
  const canApplyLock = useCan("repository.apply_immutability");

  const [name, setName] = useState(repo.name);
  const [lock, setLock] = useState<ImmutabilityDraft>(() => immutabilityToDraft(repo.immutability));
  const [s3Draft, setS3Draft] = useState<S3Draft>(() => s3ToDraft(repo.s3));
  const [shareDraft, setShareDraft] = useState<ShareDraft>(() => shareToDraft(repo.share));
  // A local repository's share is protected while its sessions are locked.
  const isSharedLocal = repo.type === "local" && Boolean(repo.shared);
  const savedProtected = isSharedLocal && Boolean(repo.sessionLock?.enabled);
  const [protect, setProtect] = useState(savedProtected);
  const [saving, setSaving] = useState(false);
  /* Removing the host account, switching the share's protection and a weaker
   * Object Lock change what a compromised host or account can do to the
   * backups, so Save asks first. */
  const [confirm, setConfirm] = useState<"removeHost" | "protectOn" | "protectOff" | "weakenLock" | null>(null);
  const [validating, setValidating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyArmed, setApplyArmed] = useState(false);
  const [validation, setValidation] = useState<RepositoryValidationResult | null>(null);
  const [effect, setEffect] = useState<ImmutabilityEffect | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; checks: S3ConnectionCheck[] } | null>(null);
  /* The save went through and the dialog stayed open for the effect report.
   * Without this it looked identical to a dialog that had done nothing. */
  const [justSaved, setJustSaved] = useState(false);

  /* The dialog is keyed on repo.id, so the form is seeded once per repository
   * and never fights the poll: a store refresh mid-edit must not overwrite what
   * the operator is typing. `saved` below is what the appliance last told us. */
  const saved = repo.immutability ?? { mode: "none" as const, retentionDays: 0 };
  const next = draftToImmutability(lock);
  const supportsLock = Boolean(repo.supportsImmutability);
  const lockDirty = supportsLock && !sameImmutability(saved, next);
  const change = immutabilityChange(saved, next);
  // Blank means "leave the name alone", so it is not an error. Anything else is
  // checked as typed rather than trimmed — see src/lib/resource-name.ts.
  // The name as stored is left alone, also one an older rule let in: it must
  // not hold up an edit of something else.
  const nameProblem = name === "" || name === repo.name ? null : resourceNameProblem(name);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const nameDirty = name !== "" && name !== repo.name;
  const lockValid = draftValid(lock);
  const isSmb = repo.type === "smb";
  // A local repository's share is the appliance's own, made when the
  // repository is added; nothing in it is edited here.
  const shareDirty = isSmb && shareDraftChanged(shareDraft, repo.share);
  const hostDirty = isSmb && hostAccountChanged(shareDraft, repo.share);
  const shareValid = !isSmb || shareDraftProblem(shareDraft, repo.share, repo.mountedByServer) === null;
  const s3Change = repo.s3 ? s3Changes(s3Draft, repo.s3) : null;
  const s3Problem = s3DraftProblem(s3Draft, repo);
  const protectDirty = isSharedLocal && protect !== savedProtected;
  const removesHost = hostDirty && Boolean(repo.share?.hostUsername) && !shareDraft.hostUsername.trim();
  const dirty = nameDirty || lockDirty || shareDirty || hostDirty || protectDirty || s3Change !== null;
  const canSave = dirty && lockValid && shareValid && s3Problem === null && nameProblem === null && !saving;
  /* Placing stored backups under the lock only makes sense once the lock is
   * saved: the appliance reads the repository's persisted setting, not the
   * draft in this form, and refuses outright when it is off. */
  const canApply =
    supportsLock &&
    immutabilityEnabled(saved) &&
    !lockDirty &&
    restorePointCount > 0 &&
    !applying;

  /** Any edit invalidates a validation run — it spoke to the settings as they
   *  were then. The effect report is the appliance's answer about the SAVED
   *  configuration, so it goes too. */
  function editLock(draft: ImmutabilityDraft) {
    setLock(draft);
    setValidation(null);
    setEffect(null);
    setSaveError(null);
    setApplyArmed(false);
    setJustSaved(false);
  }

  async function handleValidate() {
    setValidating(true);
    setValidation(null);
    try {
      const result = await verifyRepositoryImmutability(repo.id);
      setValidation(result);
      if (result.immutabilityEffect) setEffect(result.immutabilityEffect);
    } finally {
      setValidating(false);
    }
  }

  async function handleApply() {
    setApplying(true);
    setApplyArmed(false);
    try {
      const result = await applyRepositoryImmutability(repo.id);
      if (!result.ok) {
        toast.error(t("immutability.apply.toast.failed"), { description: result.message });
        return;
      }
      toast.success(t("immutability.apply.toast.done"), { description: result.message });
      // The report on screen said these points were not covered; they are now.
      setEffect((prev) =>
        prev ? { ...prev, existingDataProtected: result.failedRestorePoints === 0 } : prev,
      );
    } finally {
      setApplying(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    if (removesHost) setConfirm("removeHost");
    else if (protectDirty) setConfirm(protect ? "protectOn" : "protectOff");
    else if (lockDirty && weakensLock(saved, next)) setConfirm("weakenLock");
    else void save();
  }

  async function save() {
    setConfirm(null);

    // Only the fields that actually changed — a PATCH with nothing in it is a
    // 422 ("repo edit requires at least one editable option") server-side.
    const patch: RepositoryEdit = {};
    if (nameDirty) patch.name = name;
    if (lockDirty) patch.immutability = next;
    if (shareDirty) patch.share = draftToShare(shareDraft, repo.share) ?? undefined;
    if (hostDirty) patch.hostAccount = draftToHostAccount(shareDraft);
    if (s3Change) patch.s3 = s3Change;

    setSaving(true);
    setSaveError(null);
    try {
      let savedName = repo.name;
      let effectReport: ImmutabilityEffect | null = null;
      if (Object.keys(patch).length > 0) {
        const result = await editRepository(repo.id, patch);
        if (!result.ok) {
          // The appliance names the probe that refused an unusable lock; keeping
          // that in the dialog is what lets the operator fix the setting rather
          // than guess at it.
          setSaveError({ message: result.message, checks: result.checks });
          toast.error(t("edit.toast.failed.title"), { description: result.message });
          return;
        }
        savedName = result.repository.name;
        effectReport = result.immutabilityEffect;
      }
      // Its own call: the share moves to or from the protected mode, which the
      // appliance proves with a probe session and refuses while a session uses
      // the repository. What it found, or warns about, goes with the toast.
      if (protectDirty) {
        const result = await setRepositoryShareProtected(repo.id, protect);
        if (!result.ok) {
          setSaveError({ message: result.message, checks: result.checks });
          toast.error(t("protect.toast.failed"), { description: result.message });
          return;
        }
        const description = [result.message, ...result.warnings].filter(Boolean).join(" ") || undefined;
        if (protect) {
          toast.success(t("protect.toast.on", { name: savedName }), { description });
        } else {
          // Turning it off leaves every backup open to the hosts again: the
          // appliance's warning stays up long enough to be read.
          toast.warning(t("protect.toast.off", { name: savedName }), { description, duration: 12000 });
        }
        if (!nameDirty) {
          onClose();
          return;
        }
      }
      toast.success(t("edit.toast.saved.title"), {
        description: t("edit.toast.saved.descriptionGeneric", { name: savedName }),
      });
      /* Stay open only while there is something left to DO here. A lock change
       * leaves the backups already stored outside it, and "apply to stored
       * backups" — the only place that can fix that — lives in this dialog, so
       * closing would hide the one action the save just made necessary.
       *
       * When there is nothing stored to protect, or it is already covered, the
       * report is just an account of a save that worked: it goes to the toast
       * and the dialog closes, which is what every other save in the console
       * does and what an operator waiting on a spinner expects. */
      const leavesStoredDataUncovered =
        effectReport != null &&
        effectReport.existingRestorePoints > 0 &&
        !effectReport.existingDataProtected &&
        immutabilityEnabled(effectReport.current);
      if (leavesStoredDataUncovered) {
        setEffect(effectReport);
        setValidation(null);
        setS3Draft((draft) => ({ ...draft, accessKey: "", secretKey: "" })); // saved, and not told again
        setJustSaved(true);
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const currentLabel = immutabilityLabel(repo) ?? t("detail.immutabilityOff");
  const nextLabel = immutabilityLabel({ ...repo, immutability: next }) ?? t("detail.immutabilityOff");

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader className="border-b border-border p-6 pb-5">
        <div className="mb-1 flex h-10 w-10 items-center justify-center bg-muted text-muted-foreground">
          <Wrench className="h-5 w-5" />
        </div>
        <DialogTitle>{t("edit.title")}</DialogTitle>
        <DialogDescription>
          {t(
            isSmb
              ? "edit.description.smb"
              : supportsLock
                ? "edit.description.s3"
                : isSharedLocal
                  ? "edit.description.sharedLocal"
                  : "edit.description.name",
          )}
        </DialogDescription>
      </DialogHeader>

      <ScrollArea className="max-h-[60vh]">
        <div className="space-y-5 p-6 py-5">
          <div className="space-y-1.5">
            <Label htmlFor="edit-repo-name">{t("add.nameLabel")}</Label>
            <Input
              id="edit-repo-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={repo.name}
              maxLength={RESOURCE_NAME_MAX_LENGTH + 20}
              aria-invalid={nameProblem !== null}
              className={cn(nameProblem !== null && "border-danger")}
            />
            {nameErrorKey && <p className="text-xs text-danger">{tCommon(nameErrorKey)}</p>}
          </div>

          {isSmb && (
            <ShareFields
              idPrefix="edit-repo"
              draft={shareDraft}
              onChange={(draft) => {
                setShareDraft(draft);
                setSaveError(null);
              }}
              saved={repo.share}
              accountRequired={repo.mountedByServer}
              disabled={saving}
            />
          )}

          {repo.s3 && (
            <S3ConnectionFields
              draft={s3Draft}
              onChange={(draft) => {
                setS3Draft(draft);
                setSaveError(null);
                setJustSaved(false);
              }}
              saved={repo.s3}
              problem={s3Problem}
              disabled={saving}
            />
          )}

          {/* A shared local repository's sessions are locked by protecting its
              share; an SMB repository's by its host account, above. */}
          {isSharedLocal && (
            <div className="space-y-3 border border-border bg-muted/30 p-3" data-testid="share-protection">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Label htmlFor="edit-repo-protect" className="flex items-center gap-1.5 text-xs font-medium">
                    <LockKeyhole className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("protect.label")}
                  </Label>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {t("protect.hint", { account: repo.share?.username ?? "" })}
                  </p>
                </div>
                <Switch
                  id="edit-repo-protect"
                  checked={protect}
                  onCheckedChange={(next) => {
                    setProtect(next);
                    setSaveError(null);
                  }}
                  disabled={saving}
                />
              </div>
              {protectDirty &&
                (protect ? (
                  <p className="bg-info-subtle px-3 py-2 text-[11px] leading-relaxed text-info-text">
                    {t("protect.turningOn")}
                  </p>
                ) : (
                  <p className="flex items-start gap-1.5 bg-warning-subtle px-3 py-2 text-[11px] leading-relaxed text-warning-text">
                    <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                    {t("protect.turningOff", { account: repo.share?.username ?? "" })}
                  </p>
                ))}
            </div>
          )}

          {/* Object Lock — only where the backend has the concept, so a local
              repository isn't offered a setting that would mean nothing there. */}
          {supportsLock ? (
            <div className="space-y-3 border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("immutability.currentLabel")}
                </span>
                <span className="inline-flex items-center gap-1.5 bg-immutable-subtle px-2 py-0.5 text-[11px] font-medium text-immutable-text">
                  <Lock className="h-3 w-3" />
                  {currentLabel}
                </span>
              </div>

              <ImmutabilityFields idPrefix="edit-repo" draft={lock} onChange={editLock} disabled={saving}>
                {lockDirty && (
                  <p className="bg-info-subtle px-3 py-2 text-[11px] leading-relaxed text-info-text">
                    {t(`immutability.change.${change}`, { count: restorePointCount })}
                  </p>
                )}
              </ImmutabilityFields>

              {canValidateLock && (
                <>
                  <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleValidate()}
                      disabled={validating || saving}
                    >
                      {validating ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-4 w-4" />
                      )}
                      {validating ? t("immutability.validating") : t("immutability.validate")}
                    </Button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {lockDirty ? t("immutability.validateDirtyHint") : t("immutability.validateHint")}
                  </p>
                </>
              )}

              {validation && (
                <ValidationResultPanel
                  ok={validation.ok}
                  message={validation.message}
                  checks={validation.checks}
                />
              )}

              {justSaved && (
                <p className="flex items-start gap-1.5 bg-success-subtle px-3 py-2 text-[11px] leading-relaxed text-success-text">
                  <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" />
                  {t("edit.savedStaysOpen", { count: restorePointCount })}
                </p>
              )}

              {effect && <ImmutabilityEffectPanel effect={effect} />}

              {/* Bringing already-stored backups under the lock. Its own action,
                  not a side effect of saving: it rewrites retention on every
                  artifact in the repository, and in compliance mode that is a
                  storage bill nobody can cancel until it expires. */}
              {supportsLock && restorePointCount > 0 && canApplyLock && (
                <div className="space-y-2 border-t border-border pt-3">
                  <p className="text-xs font-medium">{t("immutability.apply.title")}</p>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t("immutability.apply.description", { count: restorePointCount })}
                  </p>
                  {!immutabilityEnabled(saved) ? (
                    <p className="text-[11px] text-muted-foreground">
                      {t("immutability.apply.needsEnabled")}
                    </p>
                  ) : lockDirty ? (
                    <p className="text-[11px] text-muted-foreground">
                      {t("immutability.apply.needsSaved")}
                    </p>
                  ) : applyArmed ? (
                    <div className="space-y-2 bg-warning-subtle px-3 py-2">
                      <p className="text-[11px] leading-relaxed text-warning-text">
                        {t("immutability.apply.confirm", {
                          count: restorePointCount,
                          mode: t(`immutability.mode.${saved.mode}`),
                          days: t("immutability.apply.days", { count: saved.retentionDays }),
                        })}
                      </p>
                      <div className="flex gap-2">
                        <Button type="button" size="sm" onClick={() => void handleApply()} disabled={applying}>
                          {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                          {t("immutability.apply.confirmAction")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setApplyArmed(false)}
                          disabled={applying}
                        >
                          {t("common:actions.cancel")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setApplyArmed(true)}
                      disabled={!canApply}
                    >
                      <Lock className="h-4 w-4" />
                      {t("immutability.apply.action")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {saveError && (
            <ValidationResultPanel ok={false} message={saveError.message} checks={saveError.checks} />
          )}
        </div>
      </ScrollArea>

      <DialogFooter className="border-t border-border p-6 pt-4">
        <DialogClose asChild>
          {/* Once the save is in, closing is the way out, not cancelling
              something — there is nothing left to cancel. */}
          <Button type="button" variant={justSaved ? "default" : "ghost"}>
            {justSaved || effect ? t("common:actions.close") : t("common:actions.cancel")}
          </Button>
        </DialogClose>
        {!justSaved && (
          <Button type="submit" disabled={!canSave}>
            {/* A repository save can take a while — the appliance may be talking
                to the bucket — so the button holds the wait instead of looking
                like a click that did nothing. */}
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {saving ? t("edit.saving") : t("edit.saveSettings")}
          </Button>
        )}
      </DialogFooter>

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent className="max-w-md" data-testid="session-lock-confirm">
          <DialogHeader>
            <DialogTitle>{confirm && t(`lockConfirm.${confirm}.title`)}</DialogTitle>
            <DialogDescription>
              {confirm &&
                t(`lockConfirm.${confirm}.description`, {
                  account: confirm === "removeHost" ? repo.share?.hostUsername : repo.share?.username,
                  repoAccount: repo.share?.username,
                  was: currentLabel,
                  now: nextLabel,
                })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirm(null)}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant={confirm === "protectOn" ? "default" : "destructive"}
              onClick={() => void save()}
              data-testid="session-lock-confirm-action"
            >
              {confirm && t(`lockConfirm.${confirm}.action`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}
