// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  KeyRound,
  Loader2,
  MapPin,
  Network,
  Power,
  RotateCcw,
  Server,
  ServerCog,
  ShieldCheck,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorMessage } from "@/services/api.http";
import { cn } from "@/lib/utils";
import { formatDateTime, formatStorage } from "@/lib/format";
import { qk } from "@/lib/query";
import { PLATFORM_META } from "@/lib/platform";
import { crossHypervisorRestoreBlocked } from "../refusals";
import { findVm } from "@/lib/vm-ref";
import { useWorldStore } from "@/store/world";
import { CrossHypervisorBlockCard } from "./ConversionPlanCard";
import type { Hypervisor, RestoreDatastoreMapping, RestorePoint, VM } from "@/types";
import { DatastoreMappingFields } from "./DatastoreMappingFields";
import {
  datastoreMappingProblems,
  defaultTargetGroup,
  resolveDatastoreMappings,
  sourceDatastoreGroups,
} from "../datastore-mapping";
import { restoreTermsOf } from "../terms";
import { sourcePlatformOf } from "../removed-sources";

export type RestoreDestination = "original" | "new-location";

/** One row in the network-mapping list — keyed by the source NIC's own id
 *  (not its network name), so two adapters on the same source network still
 *  map independently. `target` is a target-network id. */
export interface NetworkMapping {
  nicId: string;
  source: string;
  target: string;
}

/** Client-side rules for the "Restored VM name" field — mirrors the
 *  characters vSphere/Hyper-V forbid in a VM/folder name, checked up front
 *  so the wizard never round-trips an invalid name to the appliance. Empty
 *  is valid: the appliance then defaults to "<source>-restored". A name that
 *  passes these syntax checks can still collide with a VM already in the
 *  target environment — pass `existingNames` (case-insensitive) to catch
 *  that too; when it's omitted (data not loaded yet) uniqueness is left to
 *  the appliance's own check on submit. */
export const RESTORED_VM_NAME_MAX_LENGTH = 80;
const RESTORED_VM_NAME_FORBIDDEN_CHARS = /[\\/:*?"<>|]/;
const RESTORED_VM_NAME_NON_ASCII = /[^\x20-\x7e]/;

/** PVE's dns-name format, which a Proxmox VE VM's name must follow: letters,
 *  digits and hyphens, in parts separated by dots, up to 63 characters
 *  (`VM_NAME` in abr-core's PVE plugin). */
const PVE_VM_NAME = /^(?=.{1,63}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

export type RestoredVmNameError =
  | "whitespace"
  | "tooLong"
  | "forbiddenChars"
  | "nonAscii"
  | "pveName"
  | "duplicate";

/** `platform` is the target environment's: a Proxmox VE VM's name follows
 *  PVE's stricter rule on top of the others. */
export function validateRestoredVmName(
  name: string,
  existingNames?: ReadonlySet<string>,
  platform?: Hypervisor,
): RestoredVmNameError | null {
  if (!name) return null;
  if (name !== name.trim()) return "whitespace";
  if (name.length > RESTORED_VM_NAME_MAX_LENGTH) return "tooLong";
  if (RESTORED_VM_NAME_FORBIDDEN_CHARS.test(name)) return "forbiddenChars";
  if (RESTORED_VM_NAME_NON_ASCII.test(name)) return "nonAscii";
  if (platform === "proxmox" && !PVE_VM_NAME.test(name)) return "pveName";
  if (existingNames?.has(name.toLowerCase())) return "duplicate";
  return null;
}


interface ChooseModeStepProps {
  vm: VM;
  point: RestorePoint;
  destination: RestoreDestination;
  onDestinationChange: (d: RestoreDestination) => void;
  targetEnvId: string;
  onTargetEnvChange: (id: string) => void;
  newName: string;
  onNewNameChange: (name: string) => void;
  nameTouched: boolean;
  onNameBlur: () => void;
  /** Reported whenever the client-side duplicate check flips, so the parent
   *  can hold "Start restore" disabled the same way it already does for a
   *  syntactically invalid name. */
  onNameConflictChange: (conflict: boolean) => void;
  /** The appliance's own rejection of the name (e.g. 409 target_vm_exists),
   *  surfaced here when the client-side check missed it — a stale existing-VM
   *  list, or a name someone else claimed between page-load and submit. */
  nameSubmitError?: string;
  targetHostId: string;
  onTargetHostIdChange: (id: string) => void;
  datastore: string;
  onDatastoreChange: (v: string) => void;
  /** Where each of the source VM's datastores lands. One row per source
   *  datastore, because a VM's disks are routinely spread over several and the
   *  appliance places them per datastore, not per VM. */
  datastoreMappings: RestoreDatastoreMapping[];
  onDatastoreMappingsChange: (mappings: RestoreDatastoreMapping[]) => void;
  /** Reported whenever the placement stops being startable — an unmapped
   *  source datastore, or a target that certainly cannot hold what lands on
   *  it. Same one-way reporting shape as onNameConflictChange. */
  onPlacementBlockedChange: (blocked: boolean) => void;
  /** What an "Automatic" host/datastore actually resolves to for the target
   *  currently chosen. Reported up so the restore request names them outright
   *  instead of leaving the appliance to re-derive defaults that only ever
   *  covered the restore point's own environment. */
  onAutoPlacementChange: (placement: { hostId: string; datastore: string }) => void;
  networkMappings: NetworkMapping[];
  onNetworkMappingsChange: (mappings: NetworkMapping[]) => void;
  powerOn: boolean;
  onPowerOnChange: (v: boolean) => void;
  /** Keep the MAC addresses the restore point records (ABR-738); a
   *  new-location restore only, and only where the restore context allows it. */
  keepMac: boolean;
  onKeepMacChange: (v: boolean) => void;
  /** Leave the restored VM's network adapters disconnected (ABR-825); a
   *  new-location restore only, on every platform. */
  disconnectNics: boolean;
  onDisconnectNicsChange: (v: boolean) => void;
  /** True when "Original location" will overwrite a still-live VM — the
   *  in-place restore path, which destroys that VM once its replacement is
   *  fully written and so needs explicit typed confirmation before it can
   *  be authorized. */
  originalLocationOverwrite: boolean;
  /** Reported whenever the typed-confirmation input starts/stops matching
   *  the VM's name — same one-way reporting shape as onNameConflictChange. */
  onOverwriteConfirmedChange: (confirmed: boolean) => void;
  /** The VM is no longer in the inventory: "Original location" is shut, and
   *  the target environments are the ones the appliance offers for the point,
   *  those of its own platform. */
  sourceRemoved?: boolean;
}

export function ChoiceCard({
  active,
  icon: Icon,
  title,
  description,
  onClick,
  disabled = false,
}: {
  active: boolean;
  icon: typeof Server;
  title: string;
  description: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      className={cn(
        "group relative flex flex-col gap-2 border p-4 text-left transition-colors duration-250",
        active
          ? "border-primary/50 bg-primary/[0.06]"
          : "border-border bg-card hover:border-primary/30 hover:bg-primary/[0.03]",
        disabled && "cursor-not-allowed opacity-60 hover:border-border hover:bg-card",
      )}
    >
      <span
        className={cn(
          "flex h-10 w-10 items-center justify-center transition-colors",
          active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span className="flex items-center gap-1.5 text-sm font-semibold">{title}</span>
      <span className="text-xs text-muted-foreground">{description}</span>
      {active && (
        <span className="absolute right-3 top-3 flex h-5 w-5 items-center justify-center bg-primary text-primary-foreground">
          <Check className="h-3 w-3" />
        </span>
      )}
    </button>
  );
}

export function ChooseModeStep({
  vm,
  point,
  destination,
  onDestinationChange,
  targetEnvId,
  onTargetEnvChange,
  newName,
  onNewNameChange,
  nameTouched,
  onNameBlur,
  onNameConflictChange,
  nameSubmitError,
  targetHostId,
  onTargetHostIdChange,
  datastore,
  onDatastoreChange,
  datastoreMappings,
  onDatastoreMappingsChange,
  onPlacementBlockedChange,
  onAutoPlacementChange,
  networkMappings,
  onNetworkMappingsChange,
  powerOn,
  onPowerOnChange,
  keepMac,
  onKeepMacChange,
  disconnectNics,
  onDisconnectNicsChange,
  originalLocationOverwrite,
  onOverwriteConfirmedChange,
  sourceRemoved = false,
}: ChooseModeStepProps) {
  const { t } = useTranslation("restore");

  // Typed confirmation for an in-place restore — mirrors DeleteRepositoryDialog's
  // type-to-confirm pattern. Cleared whenever the VM changes so a stale "yes,
  // overwrite" typed for a different VM can never authorize this one.
  const [overwriteTyped, setOverwriteTyped] = useState("");
  useEffect(() => {
    setOverwriteTyped("");
  }, [vm.id, vm.environmentId]);
  const overwriteTypedConfirmed = overwriteTyped.trim() === vm.name;
  useEffect(() => {
    onOverwriteConfirmedChange(overwriteTypedConfirmed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overwriteTypedConfirmed]);

  const environments = useWorldStore((s) => s.environments);
  const hosts = useWorldStore((s) => s.hosts);
  const getRestorePlacementOptions = useWorldStore((s) => s.getRestorePlacementOptions);
  const connectedEnvs = useMemo(() => environments.filter((e) => e.connected), [environments]);

  // Real datastores/networks for the destination — resolved from the source
  // VM's actual NICs and the candidate targets' live inventory, never typed
  // in free text. Only fetched for a new-location restore, where placement
  // actually matters.
  const placementQuery = useQuery({
    queryKey: qk.restorePlacement(point.id),
    queryFn: () => getRestorePlacementOptions(point.id),
    enabled: destination === "new-location",
  });
  const { data: placement, isLoading: placementLoading } = placementQuery;
  /* Without them there is nothing to place the VM by, and the restore would
   * go out with no hosts, datastores or networks named. */
  const placementFailed = !placement && placementQuery.isError;
  const sourceNics = placement?.sourceNics ?? [];

  /* A VM gone from the inventory can go only where the appliance offers its
   * point: the environments of the platform it was backed up from. They are
   * known once the restore context is in, so the list waits for it. An
   * appliance that does not list them leaves every environment on offer. */
  const offeredIds = placement?.targetEnvironmentIds;
  const targetEnvs = useMemo(
    () => (sourceRemoved && offeredIds ? connectedEnvs.filter((e) => offeredIds.includes(e.id)) : connectedEnvs),
    [sourceRemoved, offeredIds, connectedEnvs],
  );
  const targetEnvsPending = sourceRemoved && placementLoading;
  useEffect(() => {
    if (!sourceRemoved || !targetEnvId || !offeredIds) return;
    if (!offeredIds.includes(targetEnvId)) onTargetEnvChange("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceRemoved, targetEnvId, offeredIds]);

  /* Keep MAC addresses (ABR-738): available only where the restore context
   * says this point can keep them (a VMware point that records them), with its
   * reason otherwise. The switch starts at the context's default, once per
   * point, and goes back off where the point cannot keep them, so no request
   * carries the option for such a point. */
  const macAvailable = placement?.preserveMac?.available === true;
  const macDefaultFor = useRef<string | null>(null);
  useEffect(() => {
    if (!placement || macDefaultFor.current === point.id) return;
    macDefaultFor.current = point.id;
    if (macAvailable && placement.preserveMac?.default) onKeepMacChange(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement, point.id]);
  useEffect(() => {
    if (keepMac && placement && !macAvailable) onKeepMacChange(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepMac, placement, macAvailable]);
  /* Two VMs with one MAC address on a network break each other's connections:
   * warn while the source VM is still in the inventory and running. */
  const sourceRunning = useWorldStore((s) => findVm(s.vms, vm.id, vm.environmentId)?.powerState === "running");
  const macReason = placementLoading
    ? t("mode.keepMacChecking")
    : placement
      ? (placement.preserveMac?.reason ?? t("mode.keepMacUnavailable"))
      : null;

  // The target environment's hosts as the appliance lists them for a restore.
  // The inventory tree (the store's `hosts`) is built from VMs, so a host that
  // runs none yet — typically the very host a VM is being moved to — is not in
  // it, and the wizard offered only "Automatic" and then sent no host at all.
  // The tree is only the fallback while the restore context is loading.
  const targetHostOptions = useMemo(() => {
    const listed = (placement?.hosts ?? []).filter((h) => h.environmentId === targetEnvId);
    if (listed.length > 0) return listed.map((h) => ({ id: h.id, name: h.name }));
    return hosts.filter((h) => h.environmentId === targetEnvId).map((h) => ({ id: h.id, name: h.name }));
  }, [placement, hosts, targetEnvId]);

  // VM names already registered in the chosen target environment — a
  // best-effort client-side uniqueness check. The appliance validates this
  // for real on submit (inventory-wide, not folder-scoped — it has no folder
  // concept), so a name this misses still comes back as a clear inline error.
  const existingNamesInEnv = useMemo(
    () =>
      new Set(
        (placement?.existingVms ?? [])
          .filter((v) => v.environmentId === targetEnvId)
          .map((v) => v.name.trim().toLowerCase()),
      ),
    [placement, targetEnvId],
  );
  const nameError = validateRestoredVmName(
    newName,
    existingNamesInEnv,
    environments.find((e) => e.id === targetEnvId)?.hypervisor,
  );
  // A backend rejection only ever appears right after a submit attempt, so it
  // shows regardless of whether the field itself was ever blurred — unlike
  // the live syntax/duplicate check, which only nags once the user leaves it.
  const showNameError = !!nameSubmitError || (nameTouched && !!nameError);
  const nameErrorMessage = nameSubmitError ?? (nameError ? t(`mode.restoredVmNameError.${nameError}`) : undefined);
  useEffect(() => {
    onNameConflictChange(nameError === "duplicate");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameError]);

  // "Automatic" is not "anywhere": the restore lands on exactly one host, and
  // a datastore or port group that host doesn't mount is not a choice the user
  // can actually make — offering the whole environment just moved the failure
  // to submit time ("Target datastore is not available on the selected host").
  // So resolve Automatic to a concrete host and scope both lists to it.
  // Mirrors the appliance's own rule (get_restore_context's default_host_id):
  // the source VM's original host when the target environment still has it,
  // otherwise that environment's first host. The appliance only computes this
  // for the restore point's own environment, so its answer is used only there.
  const autoHostId = useMemo(() => {
    if (targetHostOptions.length === 0) return "";
    if (placement?.defaultEnvironmentId === targetEnvId) {
      const applianceChoice = targetHostOptions.find((h) => h.id === placement?.defaultHostId);
      if (applianceChoice) return applianceChoice.id;
    }
    const original = placement?.originalHost?.trim().toLowerCase();
    const sameHost = original
      ? targetHostOptions.find((h) => h.name.trim().toLowerCase() === original)
      : undefined;
    return (sameHost ?? targetHostOptions[0]).id;
  }, [targetHostOptions, targetEnvId, placement]);
  const effectiveHostId = targetHostId || autoHostId;

  // A port group lives on one host's virtual switch, so the target host
  // narrows the list to what that host can actually reach. Networks whose host
  // scope is unknown (empty hostIds) stay on offer everywhere — hiding them
  // would leave the user with nothing to pick on older inventory data.
  const targetNetworkOptions = useMemo(() => {
    const inEnv = (placement?.networks ?? []).filter((n) => n.environmentId === targetEnvId);
    return effectiveHostId
      ? inEnv.filter((n) => n.hostIds.length === 0 || n.hostIds.includes(effectiveHostId))
      : inEnv;
  }, [placement, targetEnvId, effectiveHostId]);
  const targetDatastoreOptions = useMemo(() => {
    const inEnv = (placement?.datastores ?? []).filter((d) => d.environmentId === targetEnvId);
    return effectiveHostId ? inEnv.filter((d) => d.hostIds.includes(effectiveHostId)) : inEnv;
  }, [placement, targetEnvId, effectiveHostId]);

  // The datastores this VM's disks actually live on — the rows the operator
  // maps, and the unit the appliance places disks by.
  const sourceGroups = useMemo(
    () => sourceDatastoreGroups(placement?.sourceDisks ?? []),
    [placement],
  );

  /* Re-derive the mapping whenever the target host or environment changes, the
   * same way the network rows are re-derived: keep a choice that is still
   * valid on the new host, otherwise pair by name, otherwise fall back to the
   * appliance's default target. Keyed so an unrelated re-render never clobbers
   * a choice the operator made. */
  const mappedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!placement) return;
    const key = `${point.id}:${targetEnvId}:${effectiveHostId}`;
    if (mappedKeyRef.current === key) return;
    mappedKeyRef.current = key;
    const previous = new Map(datastoreMappings.map((m) => [m.sourceDatastore, m.targetDatastoreId]));
    const resolved = resolveDatastoreMappings(sourceGroups, targetDatastoreOptions, { previous });
    onDatastoreMappingsChange(
      sourceGroups.map((group) => ({
        sourceDatastore: group.name,
        targetDatastoreId: resolved.get(group.name) ?? "",
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement, point.id, targetEnvId, effectiveHostId]);

  /* `target_datastore` on the wire is the default every disk falls back to, so
   * it follows the target of the one source datastore, or of the disks whose
   * datastore is not recorded; the others ride in the mapping. */
  const primaryTargetName = useMemo(() => {
    const primary = defaultTargetGroup(sourceGroups);
    if (!primary) return "";
    const targetId = datastoreMappings.find((m) => m.sourceDatastore === primary.name)?.targetDatastoreId;
    return targetDatastoreOptions.find((d) => d.id === targetId)?.name ?? "";
  }, [sourceGroups, datastoreMappings, targetDatastoreOptions]);
  useEffect(() => {
    if (destination !== "new-location") return;
    if (primaryTargetName !== datastore) onDatastoreChange(primaryTargetName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primaryTargetName, destination]);

  /* Adapters still waiting for a target network. The appliance takes the
   * mapping all-or-nothing — "Network mappings are required for all source
   * adapters" (422) the moment one adapter is mapped and another is not — so a
   * half-filled list is a refusal, and it belongs here rather than at submit
   * time. An adapter whose source network the point never recorded cannot be
   * mapped at all and is not counted. */
  const unmappedNics = useMemo(
    () =>
      targetNetworkOptions.length === 0
        ? []
        : networkMappings
            .filter((mapping) => mapping.source.trim() && !mapping.target.trim())
            .map((mapping) => sourceNics.find((nic) => nic.id === mapping.nicId)?.label ?? mapping.source),
    [networkMappings, sourceNics, targetNetworkOptions],
  );

  /* What the appliance would refuse, refused here instead: a source datastore
   * with nowhere to go, a target that certainly cannot hold what the mapping
   * sends it, or an adapter left without a network; and a restore whose
   * hosts, datastores and networks are not known yet. Only for a new-location
   * restore — in place, every disk stays on its own datastore and there is
   * nothing to map. */
  const placementBlocked =
    destination === "new-location" &&
    (!placement ||
      !targetEnvId ||
      unmappedNics.length > 0 ||
      datastoreMappingProblems(
        sourceGroups,
        new Map(datastoreMappings.map((m) => [m.sourceDatastore, m.targetDatastoreId])),
        targetDatastoreOptions,
      ).length > 0);
  useEffect(() => {
    onPlacementBlockedChange(placementBlocked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placementBlocked]);

  // Re-derive the mapping rows (one per real source NIC — never deduped by
  // network name, so two adapters sharing a source network still get their
  // own row) whenever the point, target environment or target host changes —
  // auto-pairing by name where a network on the target host shares it,
  // leaving the rest for the user to pick. A pick the user already made
  // survives a host change as long as that network exists on the new host;
  // otherwise it falls back to the auto-match so nothing silently keeps
  // pointing at an unreachable switch. Keyed so an unrelated re-render never
  // clobbers a choice.
  const syncedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!placement) return;
    const key = `${point.id}:${targetEnvId}:${effectiveHostId}`;
    if (syncedKeyRef.current === key) return;
    syncedKeyRef.current = key;
    const targetIdByName = new Map(targetNetworkOptions.map((n) => [n.name, n.id]));
    const targetIds = new Set(targetNetworkOptions.map((n) => n.id));
    const chosen = new Map(networkMappings.map((m) => [m.nicId, m.target]));
    onNetworkMappingsChange(
      sourceNics.map((nic) => {
        const source = nic.sourceNetwork ?? "";
        const previous = chosen.get(nic.id);
        if (previous && targetIds.has(previous)) return { nicId: nic.id, source, target: previous };
        const autoId = nic.sourceNetwork ? targetIdByName.get(nic.sourceNetwork) : undefined;
        return { nicId: nic.id, source, target: autoId ?? "" };
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement, point.id, targetEnvId, effectiveHostId]);

  // A datastore chosen under a previous host/environment may no longer be
  // valid (not mounted on the newly-selected host) — fall back to Automatic
  // rather than silently submitting a stale name.
  useEffect(() => {
    if (!placement || !datastore) return;
    if (!targetDatastoreOptions.some((d) => d.name === datastore)) onDatastoreChange("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement, targetEnvId, effectiveHostId]);

  const updateNetworkTarget = (nicId: string, target: string) =>
    onNetworkMappingsChange(networkMappings.map((m) => (m.nicId === nicId ? { ...m, target } : m)));

  /* Source platform = the hypervisor of the VM's own environment; for a VM
   * whose environment is gone, the platform of the environments its point
   * can go to. */
  const sourcePlatform = useMemo(
    () => sourcePlatformOf(vm, environments, placement?.targetEnvironmentIds),
    [vm, environments, placement],
  );

  const targetEnv = useMemo(
    () => environments.find((e) => e.id === targetEnvId),
    [environments, targetEnvId],
  );

  /* Hyper-V calls a datastore a storage location and a network a virtual
   * switch, and replaces a VM's disks in place rather than the VM itself;
   * Proxmox VE has storages, nodes and bridges, and restores over the VM with
   * its disks removed first — the wording follows the platform the VM lands on
   * (an i18n context, `restoreTermsOf`). The "Original location" and "New
   * location" cards always describe the source VM's own platform. */
  const sourceTerms = restoreTermsOf(sourcePlatform);
  const terms = restoreTermsOf(destination === "original" || !targetEnv ? sourcePlatform : targetEnv.hypervisor);

  /* A New-location restore onto a target whose platform differs from the
   * source's is refused: nothing here can register the VM on another platform
   * or convert its disks for it. RestorePage holds "Start restore" disabled on
   * the same condition. */
  const crossHypervisorTarget = useMemo(() => {
    if (destination !== "new-location") return undefined;
    if (!sourcePlatform || !targetEnv) return undefined;
    if (!crossHypervisorRestoreBlocked(sourcePlatform, targetEnv.hypervisor)) return undefined;
    return { from: sourcePlatform, to: targetEnv.hypervisor };
  }, [destination, sourcePlatform, targetEnv]);

  // The datastore Automatic resolves to, for the host it will actually land
  // on. Keeping the source VM's original datastore here regardless of host was
  // the bug: change the host and the label went on naming a datastore that
  // host never mounted, one the dropdown below no longer even listed.
  /* What "Automatic" resolves to, but only where that can be said truthfully:
   * the target datastore this VM's own disks came from, or the appliance's
   * default for the restore point's own environment. It deliberately does NOT
   * fall back to the host's first datastore the way it used to — in a vCenter
   * whose datastores are named ds-01, ds-02, ds-03 that named ds-01 for every
   * VM in the estate, which reads as a decision about this VM and is nothing of
   * the kind. With no honest answer the label stays a plain "Automatic". */
  const autoDatastoreName = useMemo(() => {
    if (targetDatastoreOptions.length === 0) return null;
    const original = placement?.originalDatastore
      ? targetDatastoreOptions.find((d) => d.name === placement.originalDatastore)
      : undefined;
    const applianceChoice =
      placement?.defaultEnvironmentId === targetEnvId
        ? targetDatastoreOptions.find((d) => d.id === placement?.defaultDatastoreId)
        : undefined;
    return (original ?? applianceChoice)?.name ?? null;
  }, [targetDatastoreOptions, targetEnvId, placement]);
  const autoHostName = useMemo(
    () => targetHostOptions.find((h) => h.id === autoHostId)?.name ?? null,
    [targetHostOptions, autoHostId],
  );

  // Hand the resolved pair up so the request carries them explicitly. Without
  // this the appliance falls back to defaults it only computed for the restore
  // point's own environment — which, against any other target, names a host
  // that isn't in it.
  useEffect(() => {
    onAutoPlacementChange({ hostId: autoHostId, datastore: autoDatastoreName ?? "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHostId, autoDatastoreName]);

  // "Automatic" on its own doesn't say what actually happens — show the
  // concrete value it resolves to wherever one is known.
  const hostAutoLabel = autoHostName
    ? t("mode.targetHostAutoWithValue", { name: autoHostName })
    : t("mode.targetHostAuto");
  const datastoreAutoLabel = autoDatastoreName
    ? t("mode.datastoreAutoWithValue", { name: autoDatastoreName })
    : t("mode.datastoreAuto");

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("whereLand")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 pt-0">
          <div className="grid gap-3 sm:grid-cols-2">
            <ChoiceCard
              active={destination === "original"}
              icon={MapPin}
              title={t("mode.original.title")}
              description={
                sourceRemoved ? t("mode.original.sourceRemoved") : t("mode.original.desc", { context: sourceTerms })
              }
              onClick={() => onDestinationChange("original")}
              disabled={sourceRemoved}
            />
            <ChoiceCard
              active={destination === "new-location"}
              icon={ServerCog}
              title={t("mode.newLocation.title")}
              description={t("mode.newLocation.desc", { context: sourceTerms })}
              onClick={() => onDestinationChange("new-location")}
            />
          </div>
          {destination === "original" && originalLocationOverwrite && (
            <div className="space-y-2">
              <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/[0.06] px-3 py-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <p className="text-xs text-warning-text">
                  {t("mode.originalOverwriteWarning", { context: terms })}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="restore-overwrite-confirm">
                  <Trans
                    i18nKey="mode.originalOverwriteConfirmLabel"
                    ns="restore"
                    values={{ name: vm.name }}
                    components={{ 1: <span className="font-semibold text-foreground" /> }}
                  />
                </Label>
                <Input
                  id="restore-overwrite-confirm"
                  className={cn("max-w-md", overwriteTypedConfirmed && "border-success")}
                  value={overwriteTyped}
                  onChange={(e) => setOverwriteTyped(e.target.value)}
                  placeholder={vm.name}
                  autoComplete="off"
                />
              </div>
            </div>
          )}
          {destination === "new-location" && (
            <div className="space-y-1.5">
              <label htmlFor="restore-target-env" className="text-xs font-medium text-muted-foreground">
                {t("mode.targetEnv")}
              </label>
              <Select value={targetEnvId} onValueChange={onTargetEnvChange} disabled={targetEnvsPending}>
                <SelectTrigger id="restore-target-env" className="max-w-md">
                  <SelectValue placeholder={t("mode.targetPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {targetEnvs.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name} · {e.version || PLATFORM_META[e.hypervisor].short}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* The host, datastore and network lists below come from the
                  environment, so they stay shut until one is picked: say so
                  where they are, not only in the review panel. */}
              {sourceRemoved && !targetEnvsPending && targetEnvs.length === 0 ? (
                <p className="text-xs text-warning-text" data-testid="restore-no-target-env">
                  {t("mode.noTargetEnvForRemoved")}
                </p>
              ) : (
                !targetEnvId && (
                  <p className="text-[11px] text-muted-foreground" data-testid="restore-target-env-first">
                    {t("mode.targetEnvFirst")}
                  </p>
                )
              )}
              {crossHypervisorTarget && targetEnv && (
                <CrossHypervisorBlockCard
                  from={crossHypervisorTarget.from}
                  to={crossHypervisorTarget.to}
                  targetEnvName={targetEnv.name}
                />
              )}
              <div className="space-y-1.5 pt-1">
                <label htmlFor="restore-new-name" className="text-xs font-medium text-muted-foreground">
                  {t("mode.restoredVmName")}
                </label>
                <Input
                  id="restore-new-name"
                  value={newName}
                  onChange={(e) => onNewNameChange(e.target.value)}
                  onBlur={onNameBlur}
                  placeholder={`${vm.name}-restored`}
                  className={cn("max-w-md", showNameError && "border-danger")}
                  aria-invalid={showNameError}
                  maxLength={RESTORED_VM_NAME_MAX_LENGTH + 20}
                />
                {showNameError ? (
                  <p className="text-xs text-danger">{nameErrorMessage}</p>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    <Trans
                      i18nKey="mode.restoredVmNameHint"
                      ns="restore"
                      values={{ name: `${vm.name}-restored` }}
                      components={{ 1: <span className="font-medium" /> }}
                    />
                  </p>
                )}
              </div>

              {placementFailed && (
                <PlacementError
                  error={placementQuery.error}
                  retrying={placementQuery.isFetching}
                  onRetry={() => void placementQuery.refetch()}
                />
              )}

              {/* Advanced placement — target host, datastore mapping, network
                  mapping, power-on. The host comes first because it decides
                  which datastores and port groups the two mappings below can
                  even offer. */}
              {!placementFailed && (
                <>
                  <div className="pt-1">
                    <div className="max-w-[320px] space-y-1.5">
                      <label htmlFor="restore-target-host" className="text-xs font-medium text-muted-foreground">
                        {t("mode.targetHost", { context: terms })}
                      </label>
                      <Select
                        value={targetHostId}
                        onValueChange={onTargetHostIdChange}
                        disabled={!targetEnvId}
                      >
                        <SelectTrigger id="restore-target-host">
                          <SelectValue placeholder={hostAutoLabel} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="">{hostAutoLabel}</SelectItem>
                          {targetHostOptions.map((h) => (
                            <SelectItem key={h.id} value={h.id}>
                              {h.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* Datastore mapping — one row per datastore the VM's disks live
                      on, because they do not all live on one. */}
                  <DatastoreMappingFields
                    groups={sourceGroups}
                    targets={targetDatastoreOptions}
                    mappings={datastoreMappings}
                    onChange={onDatastoreMappingsChange}
                    loading={placementLoading}
                    disabled={!targetEnvId}
                    noHostDatastores={
                      !!targetEnvId && !placementLoading && targetDatastoreOptions.length === 0
                    }
                    terms={terms}
                  />

                  <div className="space-y-1.5 pt-1">
                    <span className="text-xs font-medium text-muted-foreground">{t("mode.networkMap", { context: terms })}</span>
                    {destination === "new-location" && placementLoading ? (
                      <Skeleton className="h-9 w-full max-w-md" />
                    ) : sourceNics.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t("mode.networkMapNone")}</p>
                    ) : (
                      <div className="space-y-2">
                        {networkMappings.map((mapping) => {
                          const nic = sourceNics.find((n) => n.id === mapping.nicId);
                          // Adapter label kept alongside the network name so two
                          // NICs on the same source network still read as the
                          // distinct, independently-mappable rows they are. The
                          // MAC address, which tells "Network adapter 1/2/3 · VM
                          // Network" apart, follows the row as the datastore rows'
                          // "needs" figure does: the box is too narrow to hold it
                          // (ABR-691).
                          const sourceLabel = nic
                            ? [nic.label, mapping.source].filter(Boolean).join(" · ")
                            : mapping.source;
                          return (
                            <div key={mapping.nicId} className="flex items-center gap-2">
                              <Select value={mapping.nicId} disabled>
                                <SelectTrigger
                                  className="max-w-[240px]"
                                  aria-label={t("mode.networkMapSource", { context: terms })}
                                  title={[sourceLabel, nic?.model && adapterModelLabel(nic.model), nic?.macAddress]
                                    .filter(Boolean)
                                    .join(" · ")}
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value={mapping.nicId}>{sourceLabel}</SelectItem>
                                </SelectContent>
                              </Select>
                              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <Select
                                value={mapping.target}
                                onValueChange={(value) => updateNetworkTarget(mapping.nicId, value)}
                                disabled={!targetEnvId || targetNetworkOptions.length === 0}
                              >
                                <SelectTrigger className="max-w-[200px]" aria-label={t("mode.networkMapTarget", { context: terms })}>
                                  <SelectValue placeholder={t("mode.networkMapTargetPlaceholder", { context: terms })} />
                                </SelectTrigger>
                                <SelectContent>
                                  {targetNetworkOptions.map((n) => (
                                    <SelectItem key={n.id} value={n.id}>
                                      {n.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              {nic?.model && (
                                <span className="text-[11px] text-muted-foreground" data-testid="restore-nic-model">
                                  {adapterModelLabel(nic.model)}
                                </span>
                              )}
                              {nic?.macAddress && (
                                <span
                                  className="font-mono text-[11px] text-muted-foreground"
                                  data-testid="restore-nic-mac"
                                  data-source={nic.macAddressSource ?? undefined}
                                  title={
                                    nic.macAddressSource === "inventory"
                                      ? t("mode.macFromInventory")
                                      : nic.macAddressSource === "restore_point"
                                        ? t("mode.macFromPoint")
                                        : undefined
                                  }
                                >
                                  {t("mode.networkMapMac", { mac: nic.macAddress })}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {targetEnvId && sourceNics.length > 0 && !placementLoading && targetNetworkOptions.length === 0 ? (
                      <p className="text-xs text-warning-text">
                        {targetHostId ? t("mode.networkMapHostNone", { context: terms }) : t("mode.networkMapEnvNone", { context: terms })}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">{t("mode.networkMapHint", { context: terms })}</p>
                    )}
                    {targetEnvId && !placementLoading && unmappedNics.length > 0 && (
                      <p className="flex items-start gap-1.5 text-xs text-danger" role="alert">
                        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                        <span>
                          {t("mode.networkMapIncomplete", {
                            context: terms,
                            count: unmappedNics.length,
                            adapters: unmappedNics.join(", "),
                          })}
                        </span>
                      </p>
                    )}
                  </div>
                </>
              )}

              <label className="flex cursor-pointer items-start justify-between gap-3 border border-border bg-muted/20 p-3">
                <span className="min-w-0">
                  <span className="text-sm font-medium">{t("mode.powerOn")}</span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">{t("mode.powerOnHint")}</span>
                </span>
                <Switch checked={powerOn} onCheckedChange={onPowerOnChange} aria-label={t("mode.powerOn")} />
              </label>

              <label
                className="flex cursor-pointer items-start justify-between gap-3 border border-border bg-muted/20 p-3"
                data-testid="disconnect-nics"
              >
                <span className="min-w-0">
                  <span className="text-sm font-medium">{t("mode.disconnectNics")}</span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    {t("mode.disconnectNicsHint", { context: terms })}
                  </span>
                </span>
                <Switch
                  checked={disconnectNics}
                  onCheckedChange={onDisconnectNicsChange}
                  aria-label={t("mode.disconnectNics")}
                />
              </label>

              <div className="border border-border bg-muted/20 p-3" data-testid="keep-mac">
                <label
                  className={cn("flex items-start justify-between gap-3", macAvailable ? "cursor-pointer" : "cursor-not-allowed")}
                >
                  <span className="min-w-0">
                    <span className={cn("text-sm font-medium", !macAvailable && "text-muted-foreground")}>
                      {t("mode.keepMac")}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">{t("mode.keepMacHint")}</span>
                    {!macAvailable && macReason && (
                      <span className="mt-1 block text-[11px] text-muted-foreground" data-testid="keep-mac-unavailable">
                        {macReason}
                      </span>
                    )}
                  </span>
                  <Switch
                    checked={keepMac && macAvailable}
                    onCheckedChange={onKeepMacChange}
                    disabled={!macAvailable}
                    aria-label={t("mode.keepMac")}
                  />
                </label>
                {keepMac && macAvailable && sourceRunning && !disconnectNics && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-warning-text" role="alert" data-testid="keep-mac-running">
                    <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                    <span>{t("mode.keepMacRunning", { vm: vm.name })}</span>
                  </p>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirmation summary */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t("review.title")}</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            <SummaryRow
              icon={Server}
              label={t("summary.machine")}
              value={vm.name}
              sub={sourceRemoved ? t("chooseVm.sourceRemoved") : vm.guestOs}
            />
            <SummaryRow
              icon={ShieldCheck}
              label={t("summary.restorePoint")}
              value={formatDateTime(point.createdAt)}
              sub={t(point.copySource ? "restorePointSubCopy" : "restorePointSub", {
                type: point.type === "full" ? t("point.full") : t("point.incremental"),
                size: point.sizeGB > 0 ? formatStorage(point.sizeGB) : t("sizeUnknown"),
                // A copy is restored like any point; the review still says which
                // backup it is a copy of, and which job made it.
                source: point.copySource?.jobName ?? point.copySource?.repositoryName,
                job: point.jobName,
              })}
            />
            <SummaryRow
              icon={MapPin}
              label={t("summary.recoveryMode")}
              value={t("mode.entireVm.title")}
              sub={destination === "original" ? t("mode.sub.original", { context: terms }) : t("mode.sub.newLocation")}
            />
            <SummaryRow
              icon={MapPin}
              label={t("summary.destination")}
              value={
                destination === "original"
                  ? t("mode.original.title")
                  : (environments.find((e) => e.id === targetEnvId)?.name ?? t("mode.dest.selectTarget"))
              }
              sub={
                destination === "new-location" && !targetEnvId
                  ? t("mode.dest.pickTarget")
                  : crossHypervisorTarget
                    ? t("mode.dest.blocked")
                    : undefined
              }
            />
            {destination === "new-location" && (
              <SummaryRow
                icon={Server}
                label={t("mode.restoredVmName")}
                value={newName.trim() || `${vm.name}-restored`}
              />
            )}
            {destination === "new-location" && targetEnvId && placement && (
              <SummaryRow
                icon={ServerCog}
                label={t("summary.placement")}
                value={targetHostOptions.find((h) => h.id === targetHostId)?.name ?? hostAutoLabel}
                /* Names where the disks actually land. With one source
                   datastore that is one name; with several, the extra targets
                   are the part a single name would hide. */
                sub={
                  datastore.trim()
                    ? sourceGroups.length > 1
                      ? t("summary.placementSubMapped", {
                          context: terms,
                          datastore: datastore.trim(),
                          count: sourceGroups.length - 1,
                        })
                      : t("summary.placementSub", { datastore: datastore.trim(), context: terms })
                    : datastoreAutoLabel
                }
              />
            )}
            {destination === "new-location" && targetEnvId && (
              <SummaryRow
                icon={Power}
                label={t("summary.powerState")}
                value={powerOn ? t("mode.powerOnYes") : t("mode.powerOnNo")}
              />
            )}
            {destination === "new-location" && targetEnvId && (
              <SummaryRow
                icon={Network}
                label={t("summary.networkAdapters")}
                value={disconnectNics ? t("summary.nicsDisconnected") : t("summary.nicsConnected")}
              />
            )}
            {destination === "new-location" && targetEnvId && (
              <SummaryRow
                icon={Network}
                label={t("summary.macAddresses")}
                value={keepMac && macAvailable ? t("summary.macKept") : t("summary.macNew")}
              />
            )}
            {/* The vTPM's contents live in the VM's encrypted NVRAM, not in the
                backup: a VM restored as a new one gets a new, empty vTPM. */}
            {destination === "new-location" && targetEnvId && placement?.tpmEnabled && (
              <SummaryRow
                icon={KeyRound}
                label={t("summary.vtpm")}
                value={t("summary.vtpmNew")}
                sub={t("summary.vtpmSub")}
              />
            )}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

/** The hosts, datastores and networks to restore to could not be read. */
export function PlacementError({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation("restore");
  return (
    <div className="flex items-start gap-2.5 border border-danger/40 bg-danger/[0.06] px-3 py-2.5" role="alert" data-testid="restore-placement-error">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium">{t("mode.placementFailed.title")}</p>
        <p className="text-xs text-muted-foreground">{apiErrorMessage(error) ?? t("mode.placementFailed.noAnswer")}</p>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
        {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
        {t("common:actions.retry")}
      </Button>
    </div>
  );
}

/** "VMXNET3", "E1000E", "VirtIO": an adapter model as vSphere and PVE name it. */
const ADAPTER_MODELS: Record<string, string> = {
  vmxnet3: "VMXNET3",
  vmxnet2: "VMXNET2",
  vmxnet: "VMXNET",
  e1000e: "E1000E",
  e1000: "E1000",
  pcnet32: "PCNet32",
  sriov: "SR-IOV",
  vmxnet3vrdma: "PVRDMA",
  virtio: "VirtIO",
  rtl8139: "RTL8139",
};

export function adapterModelLabel(model: string): string {
  return ADAPTER_MODELS[model.toLowerCase()] ?? model.toUpperCase();
}

/** Review-card row — shared with the non-VM recovery steps. */
export function SummaryRow({
  icon: Icon,
  label,
  value,
  sub,
  extra,
}: {
  icon: typeof Server;
  label: string;
  value: string;
  sub?: string;
  extra?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center bg-muted text-muted-foreground">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <dt className="label-overline">{label}</dt>
        <dd className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{value}</span>
          {extra}
        </dd>
        {sub && <dd className="text-xs text-muted-foreground">{sub}</dd>}
      </div>
    </div>
  );
}
