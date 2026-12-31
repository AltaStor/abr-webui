// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, FolderOpen, Loader2, RotateCcw, Rocket, Server } from "@/lib/icons";
import { useUnsavedInput } from "@/app/unsaved";
import { PageHeader } from "@/components/PageHeader";
import { ListSkeleton } from "@/components/ListSkeleton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { hasRead } from "@/store/selectors";
import { apiErrorCode, apiErrorMessage } from "@/services/api.http";
import { useWorldStore } from "@/store/world";
import { repositoryIsDown } from "@/lib/status";
import { isRestorable } from "@/lib/restore-points";
import type { RestoreDatastoreMapping, RestorePoint, VM } from "@/types";
import { RestoreStepper, type StepDef } from "./components/RestoreStepper";
import { ChooseVmStep } from "./components/ChooseVmStep";
import { ChoosePointStep } from "./components/ChoosePointStep";
import { RestoreEncryptionKey } from "./components/RestoreEncryptionKey";
import {
  ChoiceCard,
  ChooseModeStep,
  validateRestoredVmName,
  type NetworkMapping,
  type RestoreDestination,
} from "./components/ChooseModeStep";
import {
  classifyRestoreFailure,
  crossHypervisorRestoreBlocked,
  refusalKey,
  type RestoreRefusal,
} from "./refusals";
import { RESTORE_ENVIRONMENT_PARAM, RESTORE_POINT_PARAM, RESTORE_VM_PARAM } from "./link";
import { findVm, isPointOf, vmKey } from "@/lib/vm-ref";
import { isRemovedSource, removedSourceVms } from "./removed-sources";
import { useCan } from "@/store/permissions";
import { fileSessionPath, flrRefusal, useFlr } from "./files/lib";
import { FILE_SESSIONS_KEY, OpenFileSessions, useOpenFileSessions } from "./files/OpenFileSessions";
import { useQueryClient } from "@tanstack/react-query";

export default function RestorePage() {
  const { t } = useTranslation("restore");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preselectVmId = searchParams.get(RESTORE_VM_PARAM);
  const preselectEnvId = searchParams.get(RESTORE_ENVIRONMENT_PARAM);
  /* Optional companion to ?vm=, written by every "Restore" affordance that has
   * a point in hand (see restoreLink). It selects the restore point the
   * operator actually picked, so the wizard stops substituting the newest one
   * underneath them — and `startRestore` therefore sends that point's id. */
  const preselectPointId = searchParams.get(RESTORE_POINT_PARAM);

  const STEPS: StepDef[] = [
    { id: 1, label: t("steps.source.label") },
    { id: 2, label: t("steps.point.label") },
    { id: 3, label: t("steps.recover.label") },
  ];

  const vms = useWorldStore((s) => s.vms);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);
  const ready = useWorldStore(hasRead("environments", "inventory", "backups"));
  const environments = useWorldStore((s) => s.environments);
  const startRestore = useWorldStore((s) => s.startRestore);
  const mayRestore = useCan("restore.start");
  /* VMs gone from the inventory whose points still restore, to a new location
   * only. Without the inventory every VM would look gone, so only a role that
   * sees it gets them. */
  const seesInventory = useCan("inventory.view");
  const removedSources = useMemo(
    () => (seesInventory ? removedSourceVms(vms, restorePoints) : []),
    [seesInventory, vms, restorePoints],
  );
  /* File-level recovery (ABR-735) needs restore.files_browse, which an
   * appliance without file-level restore does not have: the mode stays hidden
   * there. */
  const mayBrowseFiles = useCan("restore.files_browse");
  const flr = useFlr();
  const queryClient = useQueryClient();
  const { data: openFileSessions } = useOpenFileSessions(mayBrowseFiles);
  const [recovery, setRecovery] = useState<"vm" | "files">("vm");
  const [opening, setOpening] = useState(false);
  /* The appliance's refusal when a session limit is reached, shown with the
   * open sessions so one can be closed; or just the list. */
  const [sessionsDialog, setSessionsDialog] = useState<{ open: boolean; refusal: string | null }>({
    open: false,
    refusal: null,
  });

  const offlineRepoIds = useMemo(
    () => new Set(repositories.filter((r) => repositoryIsDown(r.status)).map((r) => r.id)),
    [repositories],
  );
  /** Newest restore point for a VM whose repository is reachable — so we never
   *  auto-select (and strand the wizard on) a point sitting on offline storage,
   *  or one the appliance refuses to restore.
   *  None while the repositories are loading, when that is not known yet: the
   *  effect below selects it once they are. */
  const latestRestorablePoint = useCallback(
    (target: VM): RestorePoint | null => {
      if (!repositoriesReady) return null;
      const forVm = restorePoints
        .filter((p) => isPointOf(p, target))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return forVm.find((p) => !offlineRepoIds.has(p.repositoryId) && isRestorable(p)) ?? null;
    },
    [repositoriesReady, restorePoints, offlineRepoIds],
  );

  const [step, setStep] = useState(1);
  const [vm, setVm] = useState<VM | null>(null);
  const [point, setPoint] = useState<RestorePoint | null>(null);
  const [destination, setDestination] = useState<RestoreDestination>("original");
  const [targetEnvId, setTargetEnvId] = useState("");
  const [newName, setNewName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [nameConflict, setNameConflict] = useState(false);
  const [nameSubmitError, setNameSubmitError] = useState<string | undefined>(undefined);
  const [targetHostId, setTargetHostId] = useState("");
  const [datastore, setDatastore] = useState("");
  // What "Automatic" resolves to for the target currently chosen, reported by
  // ChooseModeStep so the request can name it outright — see its
  // onAutoPlacementChange.
  const [autoPlacement, setAutoPlacement] = useState({ hostId: "", datastore: "" });
  const [networkMappings, setNetworkMappings] = useState<NetworkMapping[]>([]);
  /* Where each of the source VM's datastores lands, and whether that placement
   * is startable at all — an unmapped source datastore, or a target too small
   * for what lands on it, is refused here rather than by the appliance halfway
   * through the restore. Reported up by ChooseModeStep, which is where the
   * target inventory is loaded. */
  const [datastoreMappings, setDatastoreMappings] = useState<RestoreDatastoreMapping[]>([]);
  const [placementBlocked, setPlacementBlocked] = useState(true);
  const [powerOn, setPowerOn] = useState(false);
  /* Keep the MAC addresses the point records (ABR-738). ChooseModeStep sets it
   * from the restore context, and back off where the point cannot keep them. */
  const [keepMac, setKeepMac] = useState(false);
  /* Leave the new VM's network adapters disconnected (ABR-825). */
  const [disconnectNics, setDisconnectNics] = useState(false);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);
  /* Never persisted and never sent unless typed: an empty key means "let the
   * appliance resolve its own", which is the normal path. */
  const [encryptionKey, setEncryptionKey] = useState("");
  /* Set once the appliance has refused the restore for want of a key, which is
   * what turns the field from an option into the only way forward. */
  const [keyRequired, setKeyRequired] = useState(false);
  // A key typed for one restore point says nothing about another, nor does a
  // refusal of it.
  useEffect(() => {
    setEncryptionKey("");
    setKeyRequired(false);
  }, [point?.id]);
  /* From the click until the server has answered: a second click started a
   * second restore of the same VM. */
  const [starting, setStarting] = useState(false);

  /* Something was chosen or typed for the restore itself. The VM and the point
   * alone are two clicks, and a link brings them along. */
  const entered =
    vm !== null &&
    ((destination === "new-location" && !isRemovedSource(vm, vms)) ||
      targetEnvId !== "" ||
      newName !== "" ||
      powerOn ||
      disconnectNics ||
      overwriteConfirmed ||
      encryptionKey !== "");
  const inputIsUsed = useUnsavedInput(entered);

  // Changing the target environment invalidates any host chosen in the old one.
  const onTargetEnvChange = useCallback((id: string) => {
    setTargetEnvId(id);
    setTargetHostId("");
  }, []);

  // Auto-advance when the page is deep-linked with ?vm=<id> (2-click restore).
  const handledPreselect = useRef(false);
  useEffect(() => {
    if (handledPreselect.current || !preselectVmId || !repositoriesReady) return;
    const target =
      findVm(vms, preselectVmId, preselectEnvId) ?? findVm(removedSources, preselectVmId, preselectEnvId);
    if (!target) return;
    handledPreselect.current = true;
    if (seesInventory && isRemovedSource(target, vms)) setDestination("new-location");
    if (target.restorePointCount === 0 || target.protection === "unprotected") {
      // Still let the user see why — drop them on step 2 with the VM chosen.
      setVm(target);
      setStep(2);
      return;
    }
    /* An explicitly named point wins over "newest". It still has to belong to
     * this VM and sit on reachable storage — a stale link or a since-deleted
     * point falls back to the normal newest-restorable choice rather than
     * stranding the wizard on nothing. */
    const named = preselectPointId
      ? restorePoints.find(
          (p) =>
            p.id === preselectPointId &&
            isPointOf(p, target) &&
            !offlineRepoIds.has(p.repositoryId) &&
            isRestorable(p),
        )
      : undefined;
    const chosen = named ?? latestRestorablePoint(target);
    setVm(target);
    setPoint(chosen);
    // Preselect VM + a restorable point → jump straight to confirm. If every
    // point is on offline storage, stay on step 2 so the wizard shows why.
    setStep(chosen ? 3 : 2);
  }, [
    preselectVmId,
    preselectEnvId,
    preselectPointId,
    vms,
    removedSources,
    seesInventory,
    restorePoints,
    offlineRepoIds,
    repositoriesReady,
    latestRestorablePoint,
  ]);

  // Default-select the most recent restore point whenever a VM is chosen.
  useEffect(() => {
    if (!vm) return;
    setPoint((prev) => (prev && isPointOf(prev, vm) ? prev : latestRestorablePoint(vm)));
  }, [vm, latestRestorablePoint]);

  /** What was entered for one VM: none of it holds for another. */
  const clearChoices = () => {
    setDestination("original");
    setTargetEnvId("");
    setNewName("");
    setNameTouched(false);
    setNameConflict(false);
    setNameSubmitError(undefined);
    setTargetHostId("");
    setDatastore("");
    setDatastoreMappings([]);
    setNetworkMappings([]);
    setPlacementBlocked(true);
    setPowerOn(false);
    setKeepMac(false);
    setDisconnectNics(false);
    setRecovery("vm");
    setOverwriteConfirmed(false);
  };

  const onSelectVm = (next: VM) => {
    // Picked by hand before the link's own VM could be: the link is done with.
    handledPreselect.current = true;
    if (!vm || vmKey(vm) !== vmKey(next)) clearChoices();
    setVm(next);
    if (seesInventory && isRemovedSource(next, vms)) setDestination("new-location");
    // Select the most recent point up front so step 2 lands with a choice made
    // and Continue enabled — matching the "most recent is selected for you" copy.
    // (Done synchronously here rather than leaning on the post-render effect,
    // which didn't fire reliably against the live store.)
    setPoint(latestRestorablePoint(next));
    setStep(2);
  };

  const onSelectPoint = (p: RestorePoint) => {
    setPoint(p);
  };

  // A name the appliance already rejected is stale the moment the user
  // touches the field again — clear it rather than showing a fixed error
  // next to an edited value.
  const onNewNameChange = (name: string) => {
    setNewName(name);
    setNameSubmitError(undefined);
  };

  const resetWizard = () => {
    setStep(1);
    setVm(null);
    setPoint(null);
    clearChoices();
  };

  /* ----------------------------- step gating ----------------------------- */
  const canContinue = useMemo(() => {
    if (step === 1) return !!vm;
    if (step === 2) return !!point;
    return false;
  }, [step, vm, point]);

  // "Original location" only overwrites something when the source VM still
  // exists there (step 1 only lists currently-live VMs, so this is true
  // whenever the chosen VM hasn't since been deleted out from under the
  // wizard). The appliance restores in place by building a fully verified
  // replacement first, then destroying this VM and renaming the replacement
  // into place — irreversible, so it requires the typed confirmation below
  // before it can be authorized. When the VM is no longer live, "original
  // location" just recreates it under its own name/host/datastore — a plain
  // new_vm restore, no confirmation needed.
  const originalLocationOverwrite = destination === "original" && !!vm && !isRemovedSource(vm, vms);

  /* The VM is no longer in the inventory: there is nothing to restore over,
   * and the appliance refuses an in-place restore without it, so it goes to a
   * new location. */
  const sourceRemoved = !!vm && seesInventory && isRemovedSource(vm, vms);
  useEffect(() => {
    if (sourceRemoved && destination === "original") setDestination("new-location");
  }, [sourceRemoved, destination]);

  const chosenKey = vm ? vmKey(vm) : "";
  // Reset the typed confirmation whenever the thing it's confirming changes
  // underneath the user, so a stale "yes, overwrite" never survives a VM or
  // destination switch.
  useEffect(() => {
    setOverwriteConfirmed(false);
  }, [chosenKey, destination]);

  /* This appliance restores a VM only onto the platform it came from: it can
   * neither create the VM on another platform nor convert its disks for one.
   * The wizard can still OFFER such a target — every inventory kind registers
   * and scans — so the refusal has to happen here, on the step that offers it,
   * instead of after a typed confirmation. See `crossHypervisorRestoreBlocked`. */
  const crossHypervisorBlocked = useMemo(() => {
    if (destination !== "new-location" || !vm || !targetEnvId) return false;
    return crossHypervisorRestoreBlocked(
      environments.find((e) => e.id === vm.environmentId)?.hypervisor,
      environments.find((e) => e.id === targetEnvId)?.hypervisor,
    );
  }, [destination, vm, targetEnvId, environments]);

  const canStart = useMemo(() => {
    if (!vm || !point) return false;
    if (destination === "original" && sourceRemoved) return false;
    if (destination === "new-location") {
      if (crossHypervisorBlocked) return false;
      if (placementBlocked) return false;
      const targetPlatform = environments.find((e) => e.id === targetEnvId)?.hypervisor;
      return !!targetEnvId && !validateRestoredVmName(newName, undefined, targetPlatform) && !nameConflict;
    }
    return !originalLocationOverwrite || overwriteConfirmed;
  }, [vm, point, destination, sourceRemoved, targetEnvId, newName, nameConflict, originalLocationOverwrite, overwriteConfirmed, crossHypervisorBlocked, placementBlocked, environments]);

  /* One refusal, one toast: a console-owned headline that names what was
   * refused, the console's own explanation, and — only underneath both — the
   * appliance's own sentence, which arrives as UI-ready English the console
   * doesn't own and must not present as its verdict. */
  const showRefusal = (refusal: RestoreRefusal, detail?: string | null) => {
    toast.error(t(refusalKey(refusal, "title")), {
      description: (
        <span className="block">
          {t(refusalKey(refusal, "desc"))}
          {detail && <span className="mt-1 block">{detail}</span>}
        </span>
      ),
    });
  };

  // Runs the actual mutation + toast + navigate.
  const performRestore = async () => {
    if (!vm || !point || !canStart || starting) return;
    setNameSubmitError(undefined);
    setStarting(true);
    try {
      const sessionId = await startRestore({
        vmId: vm.id,
        vmName: vm.name,
        restorePointId: point.id,
        destination,
        targetEnvId: destination === "new-location" ? targetEnvId : undefined,
        // "Original location" restores under the VM's real name — it's the
        // only way that destination means anything — while "New location"
        // falls back to the appliance's own "<source>-restored" default.
        newName: destination === "new-location" ? newName.trim() || undefined : vm.name,
        // Send the placement the wizard showed, Automatic included: the
        // appliance's own fallback defaults were resolved against the restore
        // point's environment, so they name the wrong host for any other one.
        targetHostId:
          destination === "new-location" ? targetHostId || autoPlacement.hostId || undefined : undefined,
        datastore:
          destination === "new-location"
            ? datastore.trim() || autoPlacement.datastore || undefined
            : undefined,
        networkMappings:
          destination === "new-location" ? networkMappings.filter((m) => m.target.trim()) : undefined,
        /* Placed per source datastore, which is the only way a VM whose disks
         * span several of them lands where the operator asked. Not sent for an
         * in-place restore: every disk stays where it is and the appliance
         * refuses a mapping outright. */
        datastoreMappings:
          destination === "new-location"
            ? datastoreMappings
                .filter((m) => m.sourceDatastore && m.targetDatastoreId)
                .map((m) => ({ sourceDatastore: m.sourceDatastore, target: m.targetDatastoreId }))
            : undefined,
        powerOn: destination === "new-location" ? powerOn : undefined,
        // In place, the VM keeps its own adapters' addresses: never sent there.
        preserveMacAddresses: destination === "new-location" && keepMac ? true : undefined,
        // In place, the adapters come back as the restore point records them.
        connectNics: destination === "new-location" ? !disconnectNics : undefined,
        force: destination === "original" ? overwriteConfirmed : undefined,
        encryptionKey: encryptionKey.trim() || undefined,
      });
      if (!sessionId) {
        // The appliance answered 2xx but named no restore session, so nothing
        // is running. Say exactly that rather than guessing at a cause.
        showRefusal("noSession");
        return;
      }
      toast.success(t("toast.started.title"), {
        description: t("toast.started.desc", { name: vm.name }),
      });
      inputIsUsed();
      navigate("/activity");
    } catch (err) {
      // A name collision on a New-location restore is shown right next to the
      // field that caused it; on Original location there's no name field to
      // anchor it to (the proactive check above should have already caught
      // it), so it goes through the classifier like every other refusal.
      if (destination === "new-location" && apiErrorCode(err) === "target_vm_exists") {
        setNameSubmitError(apiErrorMessage(err) ?? t("mode.restoredVmNameError.duplicate"));
        return;
      }
      const { refusal, detail } = classifyRestoreFailure(err);
      // Open the key field and keep the wizard where it is: the operator has
      // an escrowed key to fetch, not a different restore to configure.
      if (refusal === "encryptionKeyUnavailable") setKeyRequired(true);
      showRefusal(refusal, detail);
    } finally {
      setStarting(false);
    }
  };

  /* File-level recovery: open the point's file systems and go to the browser.
   * A point of a backup copy is read from the copy's repository. */
  const openFiles = async () => {
    if (!point) return;
    setOpening(true);
    try {
      const session = await flr.open({
        restorePointId: point.id,
        repositoryId: point.copySource ? point.repositoryId : undefined,
        encryptionKey: encryptionKey.trim() || undefined,
      });
      void queryClient.invalidateQueries({ queryKey: FILE_SESSIONS_KEY });
      inputIsUsed();
      navigate(fileSessionPath(session.id));
    } catch (err) {
      const refusal = flrRefusal(err);
      if (refusal.code === "flr_session_limit") {
        setSessionsDialog({ open: true, refusal: refusal.message });
        return;
      }
      if (refusal.code?.startsWith("flr_") || refusal.code === "repository_not_found") {
        // The appliance's messages for file-level restore are written for users.
        toast.error(t("flr.open.failed"), { description: refusal.message ?? undefined });
        return;
      }
      const { refusal: kind, detail } = classifyRestoreFailure(err);
      if (kind === "encryptionKeyUnavailable") setKeyRequired(true);
      showRefusal(kind, detail);
    } finally {
      setOpening(false);
    }
  };

  if (!ready) return <ListSkeleton title={t("page.title")} description={t("page.description")} />;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        actions={
          <>
            {mayBrowseFiles && (
              <Button
                variant="outline"
                onClick={() => setSessionsDialog({ open: true, refusal: null })}
                data-testid="file-sessions-button"
              >
                <FolderOpen className="h-4 w-4" />
                {t("flr.sessions.button", { count: openFileSessions?.length ?? 0 })}
              </Button>
            )}
            {step > 1 && (
              <Button variant="ghost" onClick={resetWizard} disabled={starting} className="text-muted-foreground">
                <RotateCcw className="h-4 w-4" />
                {t("actions.startOver")}
              </Button>
            )}
          </>
        }
      />

      <Dialog open={sessionsDialog.open} onOpenChange={(open) => setSessionsDialog((d) => ({ ...d, open }))}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{t("flr.sessions.title")}</DialogTitle>
            <DialogDescription>{sessionsDialog.refusal ?? t("flr.sessions.desc")}</DialogDescription>
          </DialogHeader>
          <OpenFileSessions onNavigate={() => setSessionsDialog({ open: false, refusal: null })} />
        </DialogContent>
      </Dialog>

      <RestoreStepper steps={STEPS} current={step} onStepClick={starting ? undefined : setStep} />

      <div className="relative">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
          >
            {step === 1 && <ChooseVmStep onSelect={onSelectVm} />}
            {step === 2 && vm && (
              <ChoosePointStep vm={vm} selectedId={point?.id ?? null} onSelect={onSelectPoint} />
            )}
            {step === 3 && vm && point && mayBrowseFiles && (
              <Card className="mb-4">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{t("flr.mode.title")}</CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <ChoiceCard
                      active={recovery === "vm"}
                      icon={Server}
                      title={t("mode.entireVm.title")}
                      description={t("mode.entireVm.desc")}
                      onClick={() => setRecovery("vm")}
                    />
                    <ChoiceCard
                      active={recovery === "files"}
                      icon={FolderOpen}
                      title={t("mode.fileLevel.title")}
                      description={t("mode.fileLevel.desc")}
                      onClick={() => setRecovery("files")}
                    />
                  </div>
                  {recovery === "files" && (
                    <p className="mt-3 text-xs text-muted-foreground" data-testid="file-level-explain">
                      {t("flr.mode.explain")}
                    </p>
                  )}
                </CardContent>
              </Card>
            )}
            {step === 3 && vm && point && recovery === "vm" && (
              <ChooseModeStep
                vm={vm}
                point={point}
                destination={destination}
                onDestinationChange={setDestination}
                targetEnvId={targetEnvId}
                onTargetEnvChange={onTargetEnvChange}
                newName={newName}
                onNewNameChange={onNewNameChange}
                nameTouched={nameTouched}
                onNameBlur={() => setNameTouched(true)}
                onNameConflictChange={setNameConflict}
                nameSubmitError={nameSubmitError}
                targetHostId={targetHostId}
                onTargetHostIdChange={setTargetHostId}
                datastore={datastore}
                onDatastoreChange={setDatastore}
                datastoreMappings={datastoreMappings}
                onDatastoreMappingsChange={setDatastoreMappings}
                onPlacementBlockedChange={setPlacementBlocked}
                onAutoPlacementChange={setAutoPlacement}
                networkMappings={networkMappings}
                onNetworkMappingsChange={setNetworkMappings}
                powerOn={powerOn}
                onPowerOnChange={setPowerOn}
                keepMac={keepMac}
                onKeepMacChange={setKeepMac}
                disconnectNics={disconnectNics}
                onDisconnectNicsChange={setDisconnectNics}
                originalLocationOverwrite={originalLocationOverwrite}
                onOverwriteConfirmedChange={setOverwriteConfirmed}
                sourceRemoved={sourceRemoved}
              />
            )}
            {/* Only for a point that is, or might be, encrypted: `encrypted` is
                null on catalog entries written before the appliance recorded
                it, and offering the field is better than assuming it is in the
                clear (see RestorePoint.encrypted). */}
            {step === 3 && point && point.encrypted !== false && (
              <div className="mt-4">
                <RestoreEncryptionKey
                  value={encryptionKey}
                  onChange={(v) => {
                    setEncryptionKey(v);
                    // A typed key makes the previous refusal stale.
                    setKeyRequired(false);
                  }}
                  required={keyRequired}
                  encrypted={point.encrypted === true}
                />
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Action bar */}
      {step > 1 && (
        <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
          <Button variant="outline" onClick={() => setStep((s) => Math.max(1, s - 1))} disabled={starting}>
            <ArrowLeft className="h-4 w-4" />
            {t("common:actions.back")}
          </Button>
          {step < 3 ? (
            <Button onClick={() => setStep((s) => s + 1)} disabled={!canContinue}>
              {t("actions.continue")}
              <ArrowRight className="h-4 w-4" />
            </Button>
          ) : recovery === "files" ? (
            <Button onClick={openFiles} disabled={!point || opening} data-testid="file-level-open">
              {opening ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderOpen className="h-4 w-4" />}
              {t("flr.open.button")}
            </Button>
          ) : (
            <Button
              onClick={() => void performRestore()}
              disabled={!canStart || !mayRestore || starting}
              title={mayRestore ? undefined : t("common:permission.notAllowed")}
            >
              {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
              {t(starting ? "cta.starting" : "cta.startRestore")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
