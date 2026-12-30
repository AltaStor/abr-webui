// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Register a hypervisor environment — VMware vSphere (a vCenter or an ESXi
 * host on its own), a Hyper-V host or failover cluster, or a Proxmox VE
 * cluster — as an inventory the orchestrator can discover and back up.
 *
 * This POSTs `/api/v1/inventories` and triggers discovery (matching
 * `abr inventory add --type`). A Proxmox VE cluster is added with root@pam's
 * password, which the appliance uses once, over SSH, to set the cluster up for
 * itself (its own SSH key and API token, the abr-pve-backup package on every
 * node, the "abr" storage) and does not keep; that POST takes as long as the
 * setup does.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, Loader2, Network, Server, ShieldAlert } from "@/lib/icons";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import {
  RESOURCE_NAME_MAX_LENGTH,
  resourceNameErrorKey,
  resourceNameProblem,
} from "@/lib/resource-name";
import { apiErrorMessage, isCertificateRefusal } from "@/services/api.http";
import { useWorldStore } from "@/store/world";
import type { EnvironmentType, WinrmProtocol } from "@/types";
import {
  DEFAULT_WINRM_PROTOCOL,
  WINRM_PORTS,
  WinrmProtocolNote,
  WinrmProtocolSelect,
  portAfterProtocolChange,
} from "./WinrmProtocolSelect";

/** The Proxmox VE API's port, and the one account a cluster is added with:
 *  the appliance accepts root's password only, used once to set the cluster up
 *  (`check_root_user` in abr-core). */
export const PVE_API_PORT = 8006;
export const PVE_ROOT_USER = "root@pam";

interface TypeOption {
  value: EnvironmentType;
  label: string;
  defaultPort: number;
  hint: string;
  /** Example name, address and account, in the platform's own form. */
  namePlaceholder: string;
  addressPlaceholder: string;
  usernamePlaceholder: string;
}

/* One VMware entry for a vCenter and an ESXi host alike: both register as
 * `vsphere`, and the appliance itself tells which one answers at the address
 * (see `inventoryTypeOf` in api.http). */
const TYPE_OPTIONS: TypeOption[] = [
  {
    value: "vcenter",
    get label() { return i18n.t("inventory:addEnvironment.type.vcenter.label"); },
    defaultPort: 443,
    get hint() { return i18n.t("inventory:addEnvironment.type.vcenter.hint"); },
    namePlaceholder: "lab-vcenter",
    addressPlaceholder: "vcenter.corp.local",
    usernamePlaceholder: "administrator@vsphere.local",
  },
  {
    value: "hyperv",
    get label() { return i18n.t("inventory:addEnvironment.type.hyperv.label"); },
    defaultPort: WINRM_PORTS[DEFAULT_WINRM_PROTOCOL],
    get hint() { return i18n.t("inventory:addEnvironment.type.hyperv.hint"); },
    namePlaceholder: "lab-hyperv",
    addressPlaceholder: "hv01.corp.local",
    usernamePlaceholder: "CORP\\administrator",
  },
  {
    value: "proxmox",
    get label() { return i18n.t("inventory:addEnvironment.type.proxmox.label"); },
    defaultPort: PVE_API_PORT,
    get hint() { return i18n.t("inventory:addEnvironment.type.proxmox.hint"); },
    namePlaceholder: "pve-cluster",
    addressPlaceholder: "pve1.corp.local",
    usernamePlaceholder: PVE_ROOT_USER,
  },
];

/** RFC-1123 FQDN check — two or more dot-separated labels, e.g.
 *  "vcenter.corp.local". A single label ("vcenter") is a bare hostname, not a
 *  fully-qualified one, so it's rejected here same as a URL or path would be. */
const FQDN_PATTERN = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))+$/;

/** Strict IPv4 check — each octet 0-255, so "999.999.999.999" doesn't slip
 *  through as if it were a hostname label. */
const IPV4_OCTET = "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const IPV4_PATTERN = new RegExp(`^${IPV4_OCTET}(\\.${IPV4_OCTET}){3}$`);

export const HOSTNAME_MAX_LENGTH = 253;

/** Accepts a fully-qualified hostname or an IPv4 address — rejects URLs,
 *  paths, single-label hostnames, and stray whitespace so a malformed
 *  Address doesn't reach the orchestrator. Shared with EditEnvironmentDialog. */
export function isValidEnvironmentAddress(value: string): boolean {
  return value.length <= HOSTNAME_MAX_LENGTH && (FQDN_PATTERN.test(value) || IPV4_PATTERN.test(value));
}

interface FormState {
  type: EnvironmentType;
  name: string;
  endpoint: string;
  port: string;
  protocol: WinrmProtocol;
  username: string;
  password: string;
  insecure: boolean;
}

const emptyForm = (): FormState => ({
  type: "vcenter",
  name: "",
  endpoint: "",
  port: "443",
  protocol: DEFAULT_WINRM_PROTOCOL,
  username: "",
  password: "",
  // The certificate is checked unless the operator says otherwise: the account
  // typed here goes to whatever answers at the address.
  insecure: false,
});

export function AddEnvironmentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("inventory");
  const { t: tCommon } = useTranslation("common");
  const createEnvironment = useWorldStore((s) => s.createEnvironment);
  const rescanEnvironment = useWorldStore((s) => s.rescanEnvironment);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The address whose certificate the server would not trust, so nothing was
   *  added: the choice to add it anyway is offered next to the reason. */
  const [untrusted, setUntrusted] = useState<string | null>(null);
  /* Cancel is live even mid-request, so a rejection can land after the dialog
   * has closed and reset. Reporting it into the form then would leave a stale
   * complaint waiting for whoever opens the dialog next; the toast in
   * `discover` and the environment's own status are the honest channels once
   * this is closed. */
  const openRef = useRef(open);
  openRef.current = open;

  const option = useMemo(() => TYPE_OPTIONS.find((o) => o.value === form.type)!, [form.type]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const reset = useCallback(() => {
    setForm(emptyForm());
    setSubmitting(false);
    setError(null);
    setUntrusted(null);
  }, []);

  useEffect(() => {
    if (!open) {
      const t = setTimeout(reset, 200);
      return () => clearTimeout(t);
    }
  }, [open, reset]);

  const onTypeChange = (value: string) => {
    const opt = TYPE_OPTIONS.find((o) => o.value === value);
    if (!opt) return;
    setUntrusted(null);
    setForm((f) => ({
      ...f,
      type: opt.value,
      port: String(opt.defaultPort),
      protocol: DEFAULT_WINRM_PROTOCOL,
      // Proxmox VE takes root@pam and nothing else; leaving it, the field goes
      // back to empty rather than keeping an account another platform lacks.
      username: opt.value === "proxmox" ? PVE_ROOT_USER : f.username === PVE_ROOT_USER ? "" : f.username,
    }));
  };

  const onProtocolChange = (protocol: WinrmProtocol) =>
    setForm((f) => ({ ...f, protocol, port: portAfterProtocolChange(f.port, protocol) }));

  const isHyperV = form.type === "hyperv";
  const isPve = form.type === "proxmox";
  const defaultPort = isHyperV ? WINRM_PORTS[form.protocol] : option.defaultPort;

  const portNum = Number(form.port);
  const portValid = form.port.trim() === "" || (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535);
  const endpointTrimmed = form.endpoint.trim();
  const endpointValid = endpointTrimmed === "" || isValidEnvironmentAddress(endpointTrimmed);
  const authValid = form.username.trim() !== "" && form.password !== "";
  // Checked as typed rather than on a trimmed copy: the API refuses a name with
  // surrounding whitespace, so trimming it here would register the environment
  // under a name the operator never entered. See src/lib/resource-name.ts. The
  // field starts empty, so only a name that has been typed and is wrong gets an
  // error under it — an untouched field just holds Add disabled.
  const nameProblem = resourceNameProblem(form.name);
  const nameErrorKey = resourceNameErrorKey(nameProblem);
  const canSubmit =
    nameProblem === null && endpointTrimmed !== "" && endpointValid && authValid && portValid && !submitting;
  /* What keeps Register shut, beside it: an empty form gave a dead button
   * and no word (ABR-691). */
  const submitBlocker =
    nameProblem !== null
      ? t("addEnvironment.blocker.name")
      : endpointTrimmed === "" || !endpointValid
        ? t("addEnvironment.blocker.endpoint")
        : !portValid
          ? t("addEnvironment.blocker.port")
          : !authValid
            ? t("addEnvironment.blocker.credentials")
            : null;

  /**
   * Discovery, once the record exists. Deliberately NOT awaited by `submit`:
   * the dialog is already closed by the time this runs, so a vCenter that never
   * answers costs the operator nothing but a pending toast. The reason is the
   * one the rescan returns, or else the one the appliance persisted on the
   * record (`statusError`).
   */
  const discover = (environmentId: string, platform: string, endpoint: string) => {
    const settled = toast.loading(t("addEnvironment.toast.discovering", { platform }), {
      description: t("addEnvironment.toast.discoveringDesc", { endpoint }),
    });
    void rescanEnvironment(environmentId).then((result) => {
      const env = useWorldStore.getState().environments.find((e) => e.id === environmentId);
      const reason = result.ok ? null : (result.reason ?? env?.statusError ?? null);
      if (reason) {
        // Created, but the scan failed (e.g. a self-signed cert rejected with
        // "Skip TLS verification" off) — surface the appliance's own reason
        // instead of a silent "Disconnected" to go dig for. It also stays on
        // the environment in Inventory.
        toast.warning(t("addEnvironment.toast.discoveryFailed", { platform }), {
          id: settled,
          description: reason,
        });
        return;
      }
      toast.success(t("addEnvironment.toast.registered", { platform }), {
        id: settled,
        description: t("addEnvironment.toast.discoveredDesc", {
          endpoint,
          count: env?.vmCount ?? 0,
        }),
      });
    });
  };

  const submit = async (skipCertificateCheck = form.insecure) => {
    setSubmitting(true);
    setError(null);
    setUntrusted(null);
    const platform = option.label;
    const endpoint = form.endpoint.trim();
    try {
      const env = await createEnvironment({
        name: form.name,
        type: form.type,
        endpoint,
        port: form.port.trim() ? Number(form.port) : undefined,
        protocol: isHyperV ? form.protocol : undefined,
        username: form.username.trim(),
        password: form.password,
        // The setup pins the cluster's own certificates, so a Proxmox VE
        // cluster is always verified.
        insecure: isPve ? false : skipCertificateCheck,
      });
      if (!env) {
        if (openRef.current) setError(t("addEnvironment.error"));
        setSubmitting(false);
        return;
      }
      // The record exists now, so this dialog's work is done — close it and let
      // discovery report for itself. Nothing below touches component state.
      setSubmitting(false);
      onOpenChange(false);
      discover(env.id, platform, endpoint);
    } catch (err) {
      const refused = !isPve && !skipCertificateCheck && isCertificateRefusal(err);
      const message = refused
        ? t("addEnvironment.untrusted.title", { endpoint })
        : (apiErrorMessage(err) ?? t("addEnvironment.error"));
      if (openRef.current && refused) setUntrusted(endpoint);
      else if (openRef.current) setError(message);
      else toast.error(t("addEnvironment.error"), { description: message });
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="h-4 w-4 text-primary" />
            {t("addEnvironment.title")}
          </DialogTitle>
          <DialogDescription>{t("addEnvironment.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t("addEnvironment.platformLabel")}</Label>
            <Select value={form.type} onValueChange={onTypeChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{option.hint}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="env-name">{t("addEnvironment.nameLabel")}</Label>
            <Input
              id="env-name"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder={option.namePlaceholder}
              maxLength={RESOURCE_NAME_MAX_LENGTH + 20}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={nameErrorKey !== null}
              className={cn(nameErrorKey && "border-danger")}
              autoFocus
            />
            {nameErrorKey && <p className="text-xs text-danger">{tCommon(nameErrorKey)}</p>}
          </div>

          <div className={cn("grid gap-3", isHyperV ? "sm:grid-cols-[1fr_6.5rem_6rem]" : "sm:grid-cols-[1fr_7rem]")}>
            <div className="space-y-1.5">
              <Label htmlFor="env-endpoint">{t("addEnvironment.addressLabel")}</Label>
              <Input
                id="env-endpoint"
                value={form.endpoint}
                onChange={(e) => set("endpoint", e.target.value)}
                placeholder={option.addressPlaceholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!endpointValid}
                className={cn(!endpointValid && "border-danger")}
              />
              {!endpointValid && (
                <p className="text-xs text-danger">{t("addEnvironment.addressInvalid")}</p>
              )}
            </div>
            {isHyperV && <WinrmProtocolSelect id="env-protocol" value={form.protocol} onChange={onProtocolChange} />}
            <div className="space-y-1.5">
              <Label htmlFor="env-port">{t("addEnvironment.portLabel")}</Label>
              <Input
                id="env-port"
                type="number"
                min={1}
                max={65535}
                value={form.port}
                onChange={(e) => set("port", e.target.value)}
                placeholder={String(defaultPort)}
                aria-invalid={!portValid}
              />
            </div>
          </div>
          {isHyperV && <WinrmProtocolNote protocol={form.protocol} />}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="env-user">{t("addEnvironment.usernameLabel")}</Label>
              <Input
                id="env-user"
                value={form.username}
                onChange={(e) => set("username", e.target.value)}
                placeholder={option.usernamePlaceholder}
                autoComplete="off"
                spellCheck={false}
                readOnly={isPve}
                className={cn(isPve && "bg-muted/40 text-muted-foreground")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="env-pass">{t("addEnvironment.passwordLabel")}</Label>
              <PasswordInput
                id="env-pass"
                value={form.password}
                onChange={(e) => set("password", e.target.value)}
                placeholder="••••••••"
                autoComplete="off"
              />
            </div>
          </div>

          {isPve && <PveSetupNote />}

          {!(isHyperV && form.protocol === "http") && !isPve && (
            <label className="flex items-center justify-between gap-3 border border-border bg-muted/20 px-3 py-2 text-sm">
              <span className="flex flex-col">
                <span className="font-medium text-foreground">{t("addEnvironment.skipTlsLabel")}</span>
                <span className="text-xs text-muted-foreground">{t("addEnvironment.skipTlsHint")}</span>
              </span>
              <Switch checked={form.insecure} onCheckedChange={(v) => set("insecure", v)} />
            </label>
          )}
        </div>

        {/* Next to the button that was pressed, not at the top of a dialog
            scrolled down to it (ABR-691). */}
        {error && (
          <div
            className="flex items-center gap-2 border border-danger/30 bg-danger-subtle px-3 py-2 text-sm text-danger-text"
            role="alert"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="min-w-0">{error}</span>
          </div>
        )}
        {untrusted && (
          <div className="flex gap-2 border border-warning/40 bg-warning-subtle px-3 py-2 text-sm" role="alert">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
            <div className="min-w-0 space-y-2">
              <p className="font-medium text-warning-text">
                {t("addEnvironment.untrusted.title", { endpoint: untrusted })}
              </p>
              <p className="text-xs text-muted-foreground">{t("addEnvironment.untrusted.description")}</p>
              <Button
                variant="outline"
                size="sm"
                disabled={!canSubmit}
                onClick={() => {
                  set("insecure", true);
                  void submit(true);
                }}
              >
                {t("addEnvironment.untrusted.addAnyway")}
              </Button>
            </div>
          </div>
        )}
        {submitting && !isPve && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t("addEnvironment.connecting", { endpoint: endpointTrimmed })}
          </p>
        )}

        <DialogFooter className="items-center">
          {!submitting && submitBlocker && (
            <p className="mr-auto text-xs text-muted-foreground" data-testid="add-environment-blocker">
              {submitBlocker}
            </p>
          )}
          {/* Never disabled. Registration is one POST and discovery is another
              call entirely, so there is no window in which dismissing this
              dialog could leave the appliance mid-write. */}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common:actions.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Server className="h-4 w-4" />}
            {submitting && isPve ? t("addEnvironment.proxmox.settingUp") : t("addEnvironment.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What adding a Proxmox VE cluster does to it, said before it happens: the
 * root password goes no further than this setup, and everything the appliance
 * leaves on the cluster is named. Shared with the edit dialog, where the same
 * password sets the cluster up again.
 */
export function PveSetupNote({ again = false }: { again?: boolean }) {
  const { t } = useTranslation("inventory");
  return (
    <div className="space-y-1.5 border-l-2 border-primary/40 pl-3 text-xs text-muted-foreground">
      <p>{again ? t("addEnvironment.proxmox.setupAgain") : t("addEnvironment.proxmox.setup")}</p>
      <ul className="list-inside list-disc space-y-0.5">
        <li>{t("addEnvironment.proxmox.setupKey")}</li>
        <li>{t("addEnvironment.proxmox.setupToken")}</li>
        <li>{t("addEnvironment.proxmox.setupPackage")}</li>
        <li>{t("addEnvironment.proxmox.setupStorage")}</li>
      </ul>
      <p>{t("addEnvironment.proxmox.setupNeeds")}</p>
    </div>
  );
}
