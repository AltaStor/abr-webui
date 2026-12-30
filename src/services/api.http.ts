// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Real-backend client for the AltaStor console — wired to the Python FastAPI
 * orchestrator (the "v4.1" API under /api/v1/*).
 *
 * This is the single adapter seam between the console's domain model (@/types)
 * and the orchestrator's JSON. Every page reads from the zustand world store,
 * which the live driver (world.live.ts) hydrates purely through the functions
 * below — so wiring the whole console to VMware backup/restore is done here,
 * with no page changes.
 *
 * What is REAL (backed end-to-end for vSphere): environments/inventories, the
 * VM tree, backup, backup copy and replication jobs (CRUD + run + stop),
 * sessions (poll + log + stop), repositories (list/create/rescan/delete),
 * restore points, and full-VM out-of-place restore.
 *
 * What is a graceful STUB (no orchestrator support yet — surfaced in the UI as
 * "Work in progress"): replica failover/failback, threats/ransomware, the world store's audit
 * event feed (the Logs page reads the real audit log with `listAuditRecords`),
 * metrics history, appliance settings, first-boot provisioning, and the
 * Hyper-V agent lifecycle. These keep their export signatures so the
 * WIP-gated pages still compile and render empty.
 *
 * Transport: same-origin `/api/v1/*` (the Vite dev server proxies to :443).
 * There is NO server-sent-event stream on this backend, so `subscribeEvents`
 * is a polling loop (see the bottom of the file).
 */
import { fileStamp } from "@/lib/download";
import { currentZoneName, displayTimeZone } from "@/lib/time";
import { deleteRunName, fileRestoreRunName, rebuildRunName, restoreRunName, verifyRunName } from "@/lib/format";
import { readableApplianceText } from "@/lib/applianceText";
import { isRestorable } from "@/lib/restore-points";
import { pointsByVm } from "@/lib/vm-ref";
import { copyScopeSummary, mapBackupCopy, mapCopySource, windowRuleToWire } from "@/lib/backup-copy";
import { CONFIG_BACKUP_KEEP, configBackupScopeSummary } from "@/lib/config-backup";
import { inventoryBackupScopeSummary } from "@/lib/inventory-backup";
import {
  mapReplication,
  mapReplicationReport,
  networkMapToWire,
  replicationScopeSummary,
} from "@/lib/replication";
import { useWorldStore } from "@/store/world";
import type {
  Alert,
  ApplianceSettings,
  ApplyImmutabilityResult,
  AuditEvent,
  BackupConsistency,
  BackupCopySettings,
  CatalogImportResult,
  ConfigBackupCopy,
  ConfigBackupJobInput,
  ConfigBackupResult,
  ConfigBackupSettings,
  InventoryBackup,
  InventoryBackupChange,
  InventoryBackupCheck,
  InventoryBackupDiff,
  InventoryBackupFiles,
  InventoryBackupGuide,
  InventoryBackupGuideRequest,
  InventoryBackupJobInput,
  InventoryBackupJobSaved,
  InventoryBackupList,
  InventoryBackupMember,
  InventoryBackupOpenedWith,
  InventoryBackupRef,
  InventoryBackupResult,
  InventoryBackupSettings,
  ConfigBackupChoice,
  ManifestOutcome,
  RepositoryConfigBackups,
  RepositoryScanReport,
  StoredConfigBackup,
  VmJobType,
  KeyReport,
  RebuildRecord,
  RebuildReport,
  RebuildRequest,
  BackupJob,
  CreateEnvironmentInput,
  CreateRepositoryInput,
  DashboardSummary,
  Environment,
  EnvironmentVsphereAccess,
  EnvironmentType,
  FullBackupSchedule,
  Host,
  HostStatus,
  Hypervisor,
  HyperVVmDetails,
  ImmutabilityEffect,
  ImmutabilityMode,
  JobLastRun,
  JobOptions,
  JobRunResult,
  JobType,
  LogLevel,
  LogLine,
  MetricSnapshot,
  OsFamily,
  PowerState,
  ProxmoxVmDetails,
  QuickVerifyReport,
  Replica,
  ReplicationInput,
  Repository,
  RepositoryHostAccountInput,
  RepositoryImmutability,
  RepositorySessionLock,
  RepositoryShareInput,
  RepositoryType,
  RepositoryValidationResult,
  RestorePlacementOptions,
  RestorePoint,
  RestorePointCorruption,
  RestorePointWithheld,
  RestorePointSessionLock,
  RestoreSourceNic,
  RetentionRunResult,
  SystemClockStatus,
  Retention,
  S3ConnectionCheck,
  S3ConnectionTestResult,
  S3RepositoryConfig,
  SmbConnectionTestInput,
  Schedule,
  Session,
  SessionStatus,
  Threat,
  SessionDiskAccess,
  VM,
  VsphereApi,
  VsphereSettingSource,
  VsphereSettings,
  VsphereSettingsPatch,
  HistoryCollection,
  HistoryLimits,
  HistoryLimitsPatch,
  HistorySettings,
  HistoryUpdateResult,
  WinrmProtocol,
} from "@/types";
import type {
  FileEntry,
  FileEntryType,
  FileSession,
  FileSessionBusy,
  FileSessionStage,
  FileSessionState,
  FileUserRef,
  FileVolumeState,
  FlrClient,
} from "@/types/flr";

/** Same-origin by default so the Vite `/api` proxy reaches the orchestrator. */
const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "";

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`API ${status}`);
  }
}

/**
 * The orchestrator's real error body is `{ error: { code, message, details? } }`
 * (see `api_errors.py::ApiError.to_payload`); some frontend-synthesized
 * `ApiError`s in this file instead use the shorthand `{ error: "message" }`.
 * Handles both. Returns null for anything else so callers can fall back to a
 * generic message.
 */
function apiErrorMessage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { error?: unknown } | null;
  const e = body?.error;
  if (typeof e === "string") return readableApplianceText(e);
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") {
    return readableApplianceText((e as { message: string }).message);
  }
  return null;
}

/**
 * True for a major-version mismatch between this console build and the
 * appliance it's talking to (see `checkApiVersion` below and the matching
 * `api_version_incompatible` rejection in `api_version_middleware` server-side).
 * Callers use this instead of `ApiError.status` — that status is whichever
 * response happened to carry the version header first (often an unrelated
 * 401 during an unauthenticated boot hydrate), so it can't be trusted to
 * tell a version mismatch apart from a plain auth failure.
 */
function isVersionMismatchError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const body = err.body as { error?: { code?: unknown } } | null;
  return body?.error?.code === "api_version_incompatible";
}

/** The orchestrator's structured error `code` (e.g. "target_vm_exists"), so
 *  callers can react to a specific failure instead of only its message text. */
function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { error?: unknown } | null;
  const e = body?.error;
  if (e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string") {
    return (e as { code: string }).code;
  }
  return null;
}

/** Why a rescan failed, in the appliance's own words. A failed discovery is a
 *  502 `inventory_rescan_failed` whose message is the same for every cause
 *  ("Unable to query virtualization environment"); the cause itself (refused
 *  credentials, an unreachable host, a rejected certificate) is in
 *  `details.error`. Null when the appliance gave no answer at all. */
function rescanFailureReason(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { error?: { details?: { error?: unknown } } } | null;
  const cause = body?.error?.details?.error;
  if (typeof cause === "string" && cause.trim()) return cause.trim();
  return apiErrorMessage(err);
}

/* --------------------------- auth: session token -------------------------- */
let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

/** Set by the auth store on sign-in/out — every request below attaches it. */
export function setAuthToken(token: string | null): void {
  authToken = token;
}

/**
 * Whether a console session token is currently held.
 *
 * Every endpoint but `/auth/*` is behind `require_session` server-side, so
 * without one there is nothing worth asking for: callers that would otherwise
 * fetch on a timer check this first rather than issue requests the appliance is
 * certain to answer 401. It is not a claim that the token is still VALID — only
 * a request can settle that, and `setUnauthorizedHandler` clears it when one
 * comes back 401.
 */
export function hasAuthSession(): boolean {
  return authToken !== null;
}

/**
 * Registered once by the auth store. The request layer has no router access,
 * so a 401 on an authenticated call (session expired/revoked server-side)
 * reports through this single hook instead — the store decides what a
 * sign-out means for the rest of the app.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

let sessionExpiryHandler: ((expiry: SessionExpiry) => void) | null = null;

/** Registered once by the auth store: every `/auth/me` answer (the live
 *  driver asks on each poll, flagged so it does not renew anything) reports
 *  the session's expiries through it, so a renewal by any other request, or
 *  by another tab holding the same session, reaches the countdown. */
export function setSessionExpiryHandler(handler: ((expiry: SessionExpiry) => void) | null): void {
  sessionExpiryHandler = handler;
}

/* ------------------------- how a request is sent ------------------------- */
/** `background` marks a read the console repeats on its own, such as a poll's
 *  (`X-ABR-Refresh: 1`): the server neither renews the web session for it nor
 *  records it in the audit log. Whatever the user opens or clicks goes without
 *  it, also while a poll is in progress. */
export interface ReadOptions {
  background?: boolean;
}

interface RequestOptions extends RequestInit, ReadOptions {
  /** How long the answer may take, its body included; null: as long as it
   *  needs, for a file. The default depends on what is asked. */
  limitMs?: number | null;
}

/** A request that never ends would hold up what waits for it: the next poll, or
 *  a dialog. A change is given an hour, as the server may be copying or
 *  checking data all that time. */
const READ_LIMIT_MS = 2 * 60_000;
const BACKGROUND_LIMIT_MS = 30_000;
const CHANGE_LIMIT_MS = 60 * 60_000;

/* ------------------------------- server clock -------------------------------- */
let serverClockOffsetMs = 0;

/** The appliance's clock now, as far as the last response's `Date` header
 *  says (1 s resolution). Session expiries are the appliance's times, so a
 *  countdown to one must not run on a browser clock that is minutes off. */
export function serverNow(): number {
  return Date.now() + serverClockOffsetMs;
}

function noteServerClock(res: Response): void {
  const date = Date.parse(res.headers.get("date") ?? "");
  // The header truncates to the second: on average the server was half a
  // second further along than it says.
  if (Number.isFinite(date)) serverClockOffsetMs = date + 500 - Date.now();
}

const API_VERSION_HEADER = "x-abr-api-version";
let apiVersionChecked = false;

function checkApiVersion(res: Response): void {
  if (apiVersionChecked) return;
  const serverHeader = res.headers.get(API_VERSION_HEADER);
  if (!serverHeader) return;
  apiVersionChecked = true;
  const [serverMajorStr, serverMinorStr] = serverHeader.split(".");
  const serverMajor = Number(serverMajorStr);
  const serverMinor = Number(serverMinorStr);
  if (!Number.isFinite(serverMajor) || !Number.isFinite(serverMinor)) return;
  if (serverMajor !== __ABR_API_MAJOR__) {
    throw new ApiError(res.status, {
      error: {
        code: "api_version_incompatible",
        message:
          `Incompatible API version: server speaks ${serverMajor}.${serverMinor}, ` +
          `console speaks ${__ABR_API_MAJOR__}.${__ABR_API_MINOR__}. Major versions must match ` +
          "— reload after the deployment finishes, or contact your administrator.",
      },
    });
  }
  if (serverMinor !== __ABR_API_MINOR__) {
    if (serverMinor > __ABR_API_MINOR__) {
      console.warn(
        `[AltaStor] Server API is newer (${serverMajor}.${serverMinor}) than this console build ` +
          `(${__ABR_API_MAJOR__}.${__ABR_API_MINOR__}) — reload to pick up the latest console assets.`,
      );
    } else {
      console.warn(
        `[AltaStor] Server API is older (${serverMajor}.${serverMinor}) than this console build ` +
          `(${__ABR_API_MAJOR__}.${__ABR_API_MINOR__}) — the server needs an upgrade.`,
      );
    }
  }
}

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const res = await send(path, init);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

/** A request whose answer is a file, such as a tar.gz: its bytes and the name
 *  the appliance gives it in Content-Disposition, or `fallback`. */
async function requestFile(path: string, init: RequestInit, fallback: string): Promise<{ filename: string; blob: Blob }> {
  const res = await send(path, { ...init, limitMs: null });
  const disposition = res.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  let filename = fallback;
  try {
    filename = encoded ? decodeURIComponent(encoded) : (plain ?? fallback);
  } catch {
    filename = plain ?? fallback;
  }
  return { filename, blob: await res.blob() };
}

/** Sends a request with the console's headers; rejects with an ApiError on an error status. */
async function send(path: string, { background, limitMs, ...init }: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-client-type": "web",
    [API_VERSION_HEADER]: `${__ABR_API_MAJOR__}.${__ABR_API_MINOR__}`,
  };
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  // A read the role does not allow is logged as denied even so.
  if (background) headers["x-abr-refresh"] = "1";
  const limit = limitMs ?? (background ? BACKGROUND_LIMIT_MS : init.method ? CHANGE_LIMIT_MS : READ_LIMIT_MS);
  const signal = limitMs === null ? undefined : AbortSignal.timeout(limit);
  const res = await fetch(`${BASE}/api/v1${path}`, { ...init, headers, signal });
  noteServerClock(res);
  checkApiVersion(res);
  if (res.status === 401 && authToken) {
    // A previously-valid session no longer is (expired or revoked elsewhere) —
    // drop it now so nothing keeps acting on the app's behalf as it.
    authToken = null;
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    // The server says what went wrong with every error status. A 5xx without
    // that is from a proxy in front of a server that did not answer.
    if (res.status >= 500 && body === null) throw new Error(`no answer from the server (HTTP ${res.status})`);
    throw new ApiError(res.status, body);
  }
  return res;
}

/** Unwrap the orchestrator's `{items:[...]}` / `{nodes:[...]}` list envelopes. */
async function collection<T>(path: string, key: "items" | "nodes" = "items", read?: RequestOptions): Promise<T[]> {
  const raw = await request<Record<string, unknown> | T[]>(path, read);
  if (Array.isArray(raw)) return raw as T[];
  const inner = (raw as Record<string, unknown>)[key];
  return Array.isArray(inner) ? (inner as T[]) : [];
}

/* ====================================================================== */
/* Small shared coercers + enum mappers                                    */
/* ====================================================================== */

type Dict = Record<string, unknown>;
const asDict = (v: unknown): Dict => (v && typeof v === "object" ? (v as Dict) : {});
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const GB = 1_000_000_000;
/** Matches the appliance's DEFAULT_COMPRESSION_LEVEL (vcenter_backup.py). */
const DEFAULT_COMPRESSION_LEVEL = 3;

/** Deterministic accent so a job keeps the same colour across reloads. */
const ACCENTS = ["cyan", "blue", "emerald", "violet", "amber"] as const;
function accentFor(id: string): (typeof ACCENTS)[number] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return ACCENTS[h % ACCENTS.length];
}

function osFamilyOf(guest: string): OsFamily {
  const g = guest.toLowerCase();
  // macOS first: vSphere reports it as "darwin*Guest", and "darwin" would not
  // match the others, but "Mac OS X Server" contains no windows/linux token
  // either — checking it up front keeps both spellings off "unknown".
  if (/darwin|mac ?os|macintosh|osx/.test(g)) return "macos";
  if (/win|microsoft/.test(g)) return "windows";
  if (/linux|ubuntu|debian|centos|rhel|red hat|suse|fedora|oracle|rocky|alma|photon|coreos/.test(g))
    return "linux";
  return "unknown";
}

/** Power states in the words of vSphere, of Hyper-V and of Proxmox VE, in lower case. */
const POWER_STATES: Record<string, PowerState> = {
  poweredon: "running",
  running: "running",
  poweredoff: "stopped",
  off: "stopped",
  stopped: "stopped",
  suspended: "suspended",
  saved: "suspended",
  fastsaved: "suspended",
  paused: "paused",
};
const powerStateOf = (v: string): PowerState => POWER_STATES[v.toLowerCase()] ?? "unknown";

/** Host states: Proxmox VE and Hyper-V report the first two, vSphere has the others. */
const HOST_STATES: Record<string, HostStatus> = {
  connected: "online",
  unavailable: "disconnected",
  disconnected: "disconnected",
  notresponding: "disconnected",
  maintenance: "maintenance",
};
const hostStatusOf = (v: string): HostStatus => HOST_STATES[v.toLowerCase()] ?? "unknown";

/** Orchestrator inventory `type` → console EnvironmentType / Hypervisor. */
function envTypeOf(t: string): { type: EnvironmentType; hypervisor: Hypervisor } {
  switch (t) {
    case "vsphere":
      return { type: "vcenter", hypervisor: "vmware" };
    case "hyper-v":
      return { type: "hyperv", hypervisor: "hyperv" };
    case "proxmox-ve":
      return { type: "proxmox", hypervisor: "proxmox" };
    default:
      return { type: "vcenter", hypervisor: "vmware" };
  }
}

function repoTypeOf(t: string): RepositoryType {
  switch (t) {
    case "s3":
      return "object-lock-s3";
    case "nfs":
      return "nfs";
    case "smb":
      return "smb";
    default:
      return "local";
  }
}

function sessionStatusOf(state: string, hasProblems: boolean): SessionStatus {
  switch (state) {
    case "queued":
      return "queued";
    case "running":
    case "stopping":
      return "running";
    case "completed":
      return hasProblems ? "warning" : "success";
    case "completed_with_warnings":
      return "warning";
    case "failed":
      return "failed";
    // Stopped before it finished: by an operator, or by a backup copy's window
    // closing. Not a failure, and not shown as one (ABR-543).
    case "stopped":
    case "canceled":
    case "cancelled":
      return "stopped";
    // Never "queued": that would wait, and keep the poll fast, for good.
    default:
      return "unknown";
  }
}

function durationSecOf(startedAt: string, finishedAt: string | null): number {
  if (!startedAt) return 0;
  const start = new Date(startedAt).getTime();
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : 0;
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** Make orchestrator error text legible in the console (esp. non-VMware runs). */
function friendlyError(msg: string): string {
  if (/unsupported hypervisor kind/i.test(msg)) {
    return "This hypervisor’s backup engine isn’t wired up yet — registration and discovery work, but runs don’t.";
  }
  return msg;
}

/* ====================================================================== */
/* Mappers: orchestrator record  →  domain entity                          */
/* ====================================================================== */

function mapEnvironment(inv: Dict): Environment {
  const { type, hypervisor } = envTypeOf(str(inv.type));
  const conn = asDict(inv.connection);
  const discovery = asDict(inv.discovery);
  return {
    id: str(inv.id),
    name: str(inv.name) || str(inv.address) || "Environment",
    type,
    hypervisor,
    version: str(inv.version),
    endpoint: str(inv.endpoint) || str(inv.address) || str(conn.endpoint) || str(conn.address),
    port: conn.port === undefined || conn.port === null ? undefined : num(conn.port),
    protocol: conn.protocol === "https" || conn.protocol === "http" ? conn.protocol : undefined,
    insecure: Boolean(conn.insecure),
    connected: str(inv.status) === "available",
    // Why an unavailable environment is so: the check that marked it (after an
    // edit, such as a Proxmox VE cluster that could not be set up again), else
    // the last discovery's failure.
    statusError:
      (str(inv.status) !== "available" ? strOrNull(inv.status_error) : null) ??
      strOrNull(discovery.last_scan_error),
    hostCount: num(inv.host_count),
    vmCount: num(inv.vm_count),
    ...(hypervisor === "vmware" && vsphereApiOf(inv.effective_api) ? { vsphere: mapEnvironmentVsphere(inv) } : {}),
    ...(hypervisor === "proxmox" ? { pveComponents: pveComponentsOf(inv) } : {}),
  };
}

/** Each node's abr-pve-backup version from the last setup (ABR-794). */
function pveComponentsOf(inv: Dict): Record<string, string> {
  const versions = asDict(asDict(asDict(inv.metadata).pve).package_versions);
  const found: Record<string, string> = {};
  for (const [node, version] of Object.entries(versions)) {
    if (node && str(version)) found[node] = str(version);
  }
  return found;
}

/* ---------------------------------------------------------------------- */
/* vSphere API and VDDK library (ABR-497; core: disk_transport.py)         */
/* ---------------------------------------------------------------------- */

function vsphereApiOf(v: unknown): VsphereApi | null {
  return v === "vddk" || v === "soap" ? v : null;
}

function vsphereSourceOf(v: unknown): VsphereSettingSource | undefined {
  return v === "job" || v === "hypervisor" || v === "global" || v === "vddk_directory" ? v : undefined;
}

function mapEnvironmentVsphere(inv: Dict): EnvironmentVsphereAccess {
  const api = vsphereApiOf(inv.effective_api) ?? "vddk";
  return {
    api,
    apiSetting: vsphereApiOf(inv.api) ?? "inherit",
    apiSource: vsphereSourceOf(inv.api_source) ?? "global",
    library: strOrNull(inv.vddk_library),
    effectiveLibrary: str(inv.effective_vddk_library),
    librarySource: vsphereSourceOf(inv.vddk_library_source) ?? "vddk_directory",
    libraryFile: strOrNull(inv.vddk_library_file),
  };
}

/** What a vSphere session recorded about how it reaches the disks; undefined
 *  for any other session, and for one from before the appliance recorded it. */
function mapSessionDiskAccess(s: Dict): SessionDiskAccess | undefined {
  const api = vsphereApiOf(s.transport);
  if (!api) return undefined;
  return {
    api,
    apiSource: vsphereSourceOf(s.api_source),
    library: strOrNull(s.vddk_library) ?? undefined,
    libraryFile: strOrNull(s.vddk_library_file) ?? undefined,
    librarySource: vsphereSourceOf(s.vddk_library_source),
  };
}

function mapVsphereSettings(res: Dict): VsphereSettings {
  const apis = asDict(res.apis);
  const problemOf = (api: VsphereApi): string | null => {
    const entry = asDict(apis[api]);
    return entry.available === false ? (strOrNull(entry.problem) ?? "") : null;
  };
  const hypervisors = Array.isArray(res.hypervisors) ? (res.hypervisors as Dict[]) : [];
  return {
    api: vsphereApiOf(res.api) ?? "vddk",
    library: strOrNull(res.vddk_library),
    effectiveLibrary: str(res.effective_vddk_library),
    librarySource: vsphereSourceOf(res.vddk_library_source) ?? "vddk_directory",
    libraryFile: strOrNull(res.vddk_library_file),
    directory: str(res.vddk_directory),
    directorySource: res.vddk_directory_source === "environment" ? "environment" : "default",
    defaultLibrary: str(res.default_vddk_library),
    defaultLibraryFile: strOrNull(res.default_vddk_library_file),
    libraryFileSupported: res.library_file_supported !== false,
    unavailable: { vddk: problemOf("vddk"), soap: problemOf("soap") },
    overriding: hypervisors
      .map(asDict)
      .filter((inv) => inv.has_own_settings === true)
      .map((inv) => ({ id: str(inv.id), name: str(inv.name) })),
    updatedAt: strOrNull(res.updated_at),
    updatedBy: strOrNull(res.updated_by),
    detectedLibraries: (Array.isArray(res.detected_vddk_libraries) ? (res.detected_vddk_libraries as Dict[]) : [])
      .map(asDict)
      .filter((lib) => str(lib.path) !== "")
      .map((lib) => ({
        path: str(lib.path),
        kind: lib.kind === "librevddk" || lib.kind === "vmware_vddk" ? lib.kind : "system",
        file: strOrNull(lib.file),
      })),
  };
}

/* ----------------------------- history limits ------------------------------ */

const HISTORY_FIELDS = {
  sessionDays: "session_days",
  sessionCount: "session_count",
  auditDays: "audit_days",
  auditCount: "audit_count",
} as const satisfies Record<keyof HistoryLimits, string>;

function mapHistoryLimits(raw: Dict): HistoryLimits {
  return {
    sessionDays: num(raw.session_days),
    sessionCount: num(raw.session_count),
    auditDays: num(raw.audit_days),
    auditCount: num(raw.audit_count),
  };
}

function mapHistoryCollection(raw: unknown): HistoryCollection {
  const d = asDict(raw);
  return {
    records: num(d.records),
    oldestAt: strOrNull(d.oldest_at),
    lastSweepAt: strOrNull(d.last_sweep_at),
    lastRemoved: typeof d.last_removed === "number" ? d.last_removed : null,
  };
}

function mapHistorySettings(raw: Dict): HistorySettings {
  const collections = asDict(raw.collections);
  return {
    ...mapHistoryLimits(raw),
    defaults: mapHistoryLimits(asDict(raw.defaults)),
    isDefault: raw.is_default === true,
    updatedAt: strOrNull(raw.updated_at),
    updatedBy: strOrNull(raw.updated_by),
    sessions: mapHistoryCollection(collections.sessions),
    audit: mapHistoryCollection(collections.audit),
  };
}

export async function getHistorySettings(): Promise<HistorySettings> {
  return mapHistorySettings(asDict(await request<Dict>("/system/history")));
}

/** Saves new limits, or with `dryRun` only says how many records they remove
 *  now. A value out of range rejects with 422 `invalid_history_settings`,
 *  whose fields `historyErrorFields` names. */
export async function updateHistorySettings(patch: HistoryLimitsPatch, dryRun = false): Promise<HistoryUpdateResult> {
  const body: Dict = {};
  if ("useDefaults" in patch) body.use_defaults = true;
  else
    for (const [key, field] of Object.entries(HISTORY_FIELDS))
      if (patch[key as keyof HistoryLimits] !== undefined) body[field] = patch[key as keyof HistoryLimits];
  const res = asDict(
    await request<Dict>(`/system/history${dryRun ? "?dry_run=true" : ""}`, { method: "PUT", body: JSON.stringify(body) }),
  );
  const toRemove = asDict(res.to_remove);
  return { settings: mapHistorySettings(res), toRemove: { sessions: num(toRemove.sessions), audit: num(toRemove.audit) } };
}

/** The limits a refused change named (`error.details.fields` of 422
 *  `invalid_history_settings`), as the console calls them. */
export function historyErrorFields(err: unknown): (keyof HistoryLimits)[] {
  if (!(err instanceof ApiError)) return [];
  const fields = asDict(asDict(asDict(asDict(err.body).error).details).fields);
  return (Object.entries(HISTORY_FIELDS) as [keyof HistoryLimits, string][])
    .filter(([, field]) => field in fields)
    .map(([key]) => key);
}

export async function getVsphereSettings(): Promise<VsphereSettings> {
  return mapVsphereSettings(asDict(await request<Dict>("/system/vsphere")));
}

/** Saves the change, or rejects with a 422 whose problem `apiErrorFields`
 *  returns under "vddk_library", or a 503 transport_unavailable. Resolves with
 *  the settings and the environments handed back to them. */
export async function updateVsphereSettings(
  patch: VsphereSettingsPatch,
): Promise<{ settings: VsphereSettings; updated: { id: string; name: string }[] }> {
  const body: Dict = {};
  if (patch.api !== undefined) body.api = patch.api;
  if (patch.library !== undefined) body.vddk_library = patch.library;
  if (patch.applyToExistingEnvironments) body.apply_to_existing_hypervisors = true;
  const res = asDict(await request<Dict>("/system/vsphere", { method: "PUT", body: JSON.stringify(body) }));
  const updated = (Array.isArray(res.updated_hypervisors) ? (res.updated_hypervisors as Dict[]) : []).map((inv) => ({
    id: str(asDict(inv).id),
    name: str(asDict(inv).name),
  }));
  return { settings: mapVsphereSettings(res), updated };
}

/** The `verify` report of a quick verify; undefined for a full one, which has no `quick`. */
function mapQuickVerify(raw: unknown): QuickVerifyReport | undefined {
  const report = asDict(raw);
  if (report.quick !== true) return undefined;
  const skipped = Array.isArray(report.data_not_compared) ? (report.data_not_compared as Dict[]) : [];
  const corrupt = asDict(report.corrupt).corrupt_now;
  return {
    notCompared: skipped.map(asDict).map((item) => ({
      pointId: str(item.point_id),
      // A disk's number or name, whichever its platform keys it by.
      disk: item.disk_key == null ? "" : String(item.disk_key),
      reason: str(item.message),
    })),
    corruptPoints: Array.isArray(corrupt) ? corrupt.length : 0,
  };
}

function mapSession(s: Dict): Session {
  const job = asDict(s.job);
  const errors = Array.isArray(s.errors) ? (s.errors as Dict[]) : [];
  // What a run that still completed wants said: retention that could not
  // delete, change tracking that was lost and forced a full, and the like. The
  // appliance counts such a run as a warning in the job's last run
  // (`_session_run_result`), and so does every list here (ABR-535).
  const warnings = (Array.isArray(s.warnings) ? (s.warnings as Dict[]) : [])
    .map((w) => readableApplianceText(str(asDict(w).message)))
    .filter(Boolean);
  const startedAt = str(s.started_at);
  const finishedAt = strOrNull(s.finished_at);
  const state = str(s.state);
  const status = sessionStatusOf(state, errors.length > 0 || warnings.length > 0);
  const resolvedBackupType = str(s.resolved_backup_type);
  const backupType = /inc/i.test(resolvedBackupType) ? "incremental" : "full";
  // A full that merged the stored chain instead of re-reading the VM. Only
  // meaningful on a full, and only the orchestrator knows which kind it
  // resolved to (see resolve_job_execution in abr_v41.py).
  const synthetic = /synthetic/i.test(resolvedBackupType);
  const vmId = str(s.vm_id);
  const isRestore = str(s.type) === "restore";
  // An integrity check over one stored chain. Like a restore it has no job
  // behind it, so it too has to name itself after the VM it acts on rather
  // than fall through to the "—" a missing job.name leaves.
  const isVerify = str(s.type) === "verify";
  // Removing a chain (or one segment of it) is a session too, and like a verify
  // it has no job behind it. Until the console knew the type it fell through to
  // "backup" and inherited the default "full" below, so a deletion was listed
  // as a full backup of a job named "—".
  const isDelete = str(s.type) === "delete";
  // A replication job's run updates its replica from a backup's restore
  // points; like a copy it names its job, and its report says what it did.
  const isReplication = str(s.type) === "replication";
  // A file-level restore session (ABR-735): it opens a restore point's file
  // systems for browsing and downloads, with no job and no backup type.
  const isFileBrowse = str(s.type) === "file_browse";
  // A config-backup job's run stores the appliance's configuration in its
  // repositories: it names its job, and acts on no VM (ABR-786).
  const isConfigBackup = str(s.type) === "config-backup";
  // An inventory-backup job's run stores an inventory's configuration (a
  // cluster's settings and keys) in its repositories: no VM either (ABR-813).
  const isInventoryBackup = str(s.type) === "inventory-backup";
  // The catalog rebuilt from a repository: neither a job nor a VM, so it is
  // named after the repository.
  const isRebuild = str(s.type) === "repository-rebuild";
  // The VM this run acts on, by name, straight from the orchestrator (see
  // _session_vm_names in abr_v41.py). For a restore that's the VM being
  // created; source_vm_name is where the point came from.
  const vmName = str(s.vm_name);
  const sourceVmName = str(s.source_vm_name);
  // Restore tasks have no job (job_id is null), so there is no job.name to
  // fall back to — name the run after the VM it restores instead of leaving
  // the placeholder, so the feed's RUN column identifies it at a glance.
  // world.live.ts still resolves a name from inventory when the orchestrator
  // couldn't supply one (older sessions predating the vm_name field).
  const jobName = isRestore
    ? restoreRunName(vmName || sourceVmName)
    : isVerify
      ? verifyRunName(vmName)
      : isDelete
        ? deleteRunName(vmName)
        : isFileBrowse
          ? fileRestoreRunName(vmName || sourceVmName)
          : isRebuild
          ? rebuildRunName(str(asDict(s.repository).name))
          : // A deleted job's runs stay; the appliance names the job when it
          // kept the name, else they say what became of it, not "—".
          str(job.name) || (job.deleted ? "Deleted job" : "—");
  const message = errors.length
    ? friendlyError(readableApplianceText(str(errors[0].message)))
    : status === "warning"
      ? warnings.length > 1
        ? `${warnings[0]} (+${warnings.length - 1} more warning${warnings.length > 2 ? "s" : ""} in the log)`
        : warnings[0]
      : undefined;
  // The orchestrator's `message` field carries the live per-disk stage caption
  // while a session is running (see _emit_progress in vcenter_backup.py /
  // vcenter_restore.py — the same text the CLI's --watch prints) and the
  // terminal error text once it isn't — `message` above already covers the
  // latter, so only pull this while still running.
  const stageMessage = status === "running" ? strOrNull(s.message) ?? undefined : undefined;
  // A finished run without an error still says how it went — for a backup
  // copy, which restore point it copied from where, or that nothing was new.
  const outcome =
    status !== "running" && status !== "queued" && !errors.length ? strOrNull(s.message) ?? undefined : undefined;
  // Folded into "running" by sessionStatusOf (it IS still running), so the
  // distinction has to travel on its own field or the console can't tell a run
  // that has been asked to stop from one that hasn't.
  const stopping = state === "stopping";
  const progress = num(s.progress);
  const resultStatus =
    status === "queued" ? "pending" : status;
  return {
    id: str(s.id),
    jobId: str(job.id),
    jobName,
    type: isRestore
      ? "restore"
      : isVerify
        ? "verify"
        : isDelete
          ? "delete"
          : isReplication
            ? "replication"
            : isFileBrowse
              ? "file_browse"
              : isConfigBackup
                ? "config-backup"
                : isInventoryBackup
                  ? "inventory-backup"
                  : isRebuild
                    ? "repository-rebuild"
                    : "backup",
    status,
    backupType,
    ...(resolvedBackupType ? {} : { typeUnknown: true }),
    synthetic,
    startedAt,
    finishedAt,
    durationSec: durationSecOf(startedAt, finishedAt),
    progress,
    // Best-effort — the orchestrator only reports these for real vCenter
    // backups (see run_vcenter_backup's processed_bytes/transferred_bytes);
    // restores and non-vCenter engines have no byte telemetry and stay 0,
    // which the UI renders as "—" rather than a false "0 B".
    processedGB: num(s.processed_bytes) / GB,
    transferredGB: num(s.transferred_bytes) / GB,
    ...(s.processed_bytes == null && s.transferred_bytes == null ? { noByteCounters: true } : {}),
    // The orchestrator has no rate field, only cumulative bytes — a single
    // session record can't derive a rate on its own. world.live.ts fills
    // this in by diffing transferredGB across consecutive samples.
    throughputMBps: 0,
    vmCount: isConfigBackup || isInventoryBackup || isRebuild ? 0 : 1,
    vmResults: vmId
      ? [
          {
            vmId,
            // The real VM name — NOT jobName, which named the *job* here and
            // made the per-VM breakdown read "nightly-backup" instead of the
            // machine it backed up. Sessions predating the orchestrator's
            // vm_name field carry neither name; they fall back to the raw id,
            // which is opaque but honest, and which world.live.ts recognises
            // as "unnamed" and resolves against the hydrated inventory.
            vmName: vmName || sourceVmName || vmId,
            status: resultStatus,
            processedGB: num(s.processed_bytes) / GB,
            transferredGB: num(s.transferred_bytes) / GB,
            durationSec: durationSecOf(startedAt, finishedAt),
            message,
          },
        ]
      : [],
    message,
    consistency: consistencyOf(s.consistency, s.consistency_reason),
    consistencyReason: strOrNull(s.consistency_reason),
    stageMessage,
    outcome,
    stopping,
    triggeredBy: triggerOf(str(s.triggered_by)),
    ...(isReplication ? { replication: mapReplicationReport(s.replication) } : {}),
    ...(isVerify ? { quickVerify: mapQuickVerify(s.verify) } : {}),
    diskAccess: mapSessionDiskAccess(s),
  };
}

/** The triggers a backup copy job's runs start on by themselves
 *  (`_start_and_record` in backup_copy.py). */
const COPY_TRIGGERS = new Set<string>(["immediate", "copy-backlog", "after-job", "copy-window", "after-source"]);

/** Only the JobScheduler's own runs report "schedule", and a backup copy job's
 *  automatic runs their own trigger; Run now, restores and everything else are
 *  "manual" (see session_to_dto in abr_v41.py). */
function triggerOf(trigger: string): Session["triggeredBy"] {
  if (trigger === "schedule") return "schedule";
  return COPY_TRIGGERS.has(trigger) ? (trigger as Session["triggeredBy"]) : "manual";
}

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function daysOfWeekOf(sched: Dict): number[] {
  if (Array.isArray(sched.weekdays)) return sched.weekdays as number[];
  if (Array.isArray(sched.days)) {
    return (sched.days as string[])
      .map((d) => DAY_NAMES.indexOf(String(d).toLowerCase()))
      .filter((i) => i >= 0);
  }
  return [1];
}

/** Orchestrator schedule DTO (`{type, time, days, interval_minutes, …}`). */
function mapSchedule(sched: Dict): Schedule {
  const kind = str(sched.type) || str(sched.kind);
  const time = str(sched.time) || str(sched.start_time) || "00:00";
  const zone = str(sched.timezone) ? { timezone: str(sched.timezone) } : {};
  switch (kind) {
    case "weekly":
      return { frequency: "weekly", atTime: time, daysOfWeek: daysOfWeekOf(sched), ...zone };
    case "periodic": {
      const mins = num(sched.interval_minutes, 60);
      return mins % 60 === 0
        ? { frequency: "hourly", everyHours: mins / 60, ...zone }
        : { frequency: "periodic", everyMinutes: mins, ...zone };
    }
    case "monthly":
      return { frequency: "monthly", atTime: time, dayOfMonth: num(sched.day_of_month, 1), ...zone };
    case "cron":
      return { frequency: "custom", cron: str(sched.expression), ...zone };
    default:
      return { frequency: "daily", atTime: time, ...zone };
  }
}

/**
 * An active/synthetic full schedule DTO (`_schedule_dto`), or null when the job
 * has none. Unlike the base schedule, every kind is kept as it is, so that a
 * periodic or cron schedule set from the CLI can be shown and sent back
 * unchanged.
 */
function mapFullSchedule(raw: unknown): FullBackupSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const sched = raw as Dict;
  const kind = str(sched.type) || str(sched.kind);
  const common = {
    // The appliance defaults a missing flag to on (`schedule.get("enabled", True)`).
    enabled: sched.enabled !== false,
    timezone: str(sched.timezone) || undefined,
  };
  const atTime = str(sched.time) || str(sched.start_time) || "00:00";
  switch (kind) {
    case "daily":
      return { ...common, frequency: "daily", atTime };
    case "weekly":
      return { ...common, frequency: "weekly", atTime, daysOfWeek: daysOfWeekOf(sched) };
    case "monthly":
      return { ...common, frequency: "monthly", atTime, dayOfMonth: num(sched.day_of_month, 1) };
    case "periodic":
      return { ...common, frequency: "periodic", everyMinutes: num(sched.interval_minutes, 60) };
    case "cron":
      return { ...common, frequency: "cron", cron: str(sched.expression) };
    default:
      return null;
  }
}

/** A VM that was not running is crash-consistent on the wire, on every platform,
 *  yet nothing changed its disks: no reason for a warning (ABR-1052). */
function consistencyOf(value: unknown, reason: unknown): BackupConsistency | null {
  if (reason === "vm_not_running") return "not_running";
  return value === "quiesced" || value === "crash_consistent" ? value : null;
}

function mapJobOptions(job: Dict): JobOptions {
  const params = asDict(job.task_parameters ?? job.backup_options);
  const encryption = asDict(job.encryption);
  const level = Math.round(num(job.compression_level, DEFAULT_COMPRESSION_LEVEL));
  // The job's own value is the one that holds: the server's default differs by
  // platform, and `task_parameters` names the policy only once somebody set it.
  const onQuiesceFailure = job.on_quiesce_failure ?? params.on_quiesce_failure;
  return {
    appAware: Boolean(params.app_aware ?? params.application_aware ?? params.quiesce),
    // The job DTO's own `encryption` block is what the appliance actually acts
    // on; task_parameters is the fallback for payloads that predate it. Note
    // the key is `encryption_enabled` there — reading a bare `encryption` off
    // task_parameters is what let a job report itself encrypted while its
    // restore points were written in the clear.
    encryption: Boolean(encryption.enabled ?? params.encryption_enabled),
    compression: Math.min(9, Math.max(0, level)),
    dedup: params.dedup === undefined ? true : Boolean(params.dedup),
    guestConsistency:
      params.hyperv_consistency === "crash" || params.hyperv_consistency === "application"
        ? params.hyperv_consistency
        : undefined,
    onQuiesceFailure: onQuiesceFailure === "crash_consistent" ? "crash_consistent" : "fail",
    pveUnchangedStoppedVm:
      params.pve_unchanged_stopped_vm === "skip" || params.pve_unchanged_stopped_vm === "full"
        ? params.pve_unchanged_stopped_vm
        : undefined,
    // Stored only while set: the appliance keeps no key for "no limit".
    pveBandwidthLimit: params.pve_bandwidth_limit == null ? undefined : num(params.pve_bandwidth_limit),
  };
}

function mapRetention(job: Dict): Retention {
  const gfs = asDict(job.gfs);
  const keep = num(job.retention_days, 7);
  const out: Retention = { keepDays: keep, minFulls: num(job.retention_min_fulls, 0) };
  if (gfs.weekly || gfs.monthly || gfs.yearly) {
    out.gfs = {
      weekly: num(gfs.weekly),
      monthly: num(gfs.monthly),
      yearly: num(gfs.yearly),
      // The appliance defaults this to true (`_coerce_gfs_enabled`), and an
      // older record has no key at all — absent must not read as "suspended".
      enabled: gfs.enabled === undefined ? true : Boolean(gfs.enabled),
    };
  }
  return out;
}

/**
 * The three job fields derived from its run history: the last-12 outcome strip,
 * the success ratio, and the pill's last status.
 *
 * Split out of `mapJob` so a caller that already holds the session list can
 * attach these without `mapJob` refetching it — see `withJobRunStats`.
 */
const RUN_RESULTS: JobRunResult[] = ["success", "warning", "failed", "stopped", "running"];

function mapLastRun(raw: unknown): JobLastRun | null {
  const run = asDict(raw);
  const result = str(run.result) as JobRunResult;
  if (!str(run.id) || !RUN_RESULTS.includes(result)) return null;
  return {
    id: str(run.id),
    result,
    vmCount: num(run.vm_count),
    succeeded: num(run.succeeded),
    warning: num(run.warning),
    failed: num(run.failed),
    stopped: num(run.stopped),
    running: num(run.running),
    vms: (Array.isArray(run.vms) ? run.vms : []).map((item) => {
      const vm = asDict(item);
      const vmResult = str(vm.result) as JobRunResult;
      return {
        vmId: strOrNull(vm.vm_id),
        vmName: str(vm.vm_name) || str(vm.vm_id),
        result: RUN_RESULTS.includes(vmResult) ? vmResult : "running",
        sessionIds: Array.isArray(vm.session_ids) ? vm.session_ids.map((id) => str(id)) : [],
        message: str(vm.message) || undefined,
      };
    }),
  };
}

function jobRunStats(
  jobSessions: Session[],
  lastRun?: JobLastRun | null,
): Pick<BackupJob, "recentRuns" | "successRate" | "lastStatus"> {
  const mine = [...jobSessions].sort(
    (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
  );
  const recentRuns = mine.slice(-12).map((s) => s.status);
  // A stopped run says nothing about whether the job works, so like a running
  // one it is left out of the rate; with nothing else there is no rate.
  const finished = mine.filter((s) => s.status === "success" || s.status === "warning" || s.status === "failed");
  return {
    recentRuns,
    successRate: finished.length
      ? Math.round((finished.filter((s) => s.status === "success").length / finished.length) * 100)
      : null,
    lastStatus: lastRun ? lastRun.result : mine.length ? mine[mine.length - 1].status : null,
  };
}

/**
 * Attach run history to already-mapped jobs.
 *
 * `listJobs` deliberately does NOT fetch sessions: hydrate pulls the session
 * list once for the store, and having `listJobs` pull it again meant every
 * poll fetched the whole session history twice. The live driver calls this
 * with the list it already has.
 */
export function withJobRunStats(jobs: BackupJob[], sessions: Session[]): BackupJob[] {
  const byJob = new Map<string, Session[]>();
  for (const session of sessions) {
    const bucket = byJob.get(session.jobId);
    if (bucket) bucket.push(session);
    else byJob.set(session.jobId, [session]);
  }
  return jobs.map((job) => ({ ...job, ...jobRunStats(byJob.get(job.id) ?? [], job.lastRun) }));
}

/** Build a job from its DTO, enriched with run history from `sessions` (may be
 *  empty — `withJobRunStats` can fill it in later). */
function mapJob(job: Dict, sessions: Session[]): BackupJob {
  const id = str(job.id);
  const repo = asDict(job.repository);
  const inventory = asDict(job.inventory);
  const jobType = str(job.job_type);
  const type: JobType =
    jobType === "backup-copy" ||
    jobType === "replication" ||
    jobType === "config-backup" ||
    jobType === "inventory-backup"
      ? jobType
      : "backup";
  const vmIds = Array.isArray(job.vm_ids) ? (job.vm_ids as string[]) : [];
  const vmCount = num(job.vm_count, vmIds.length);
  const activeCount = num(job.active_session_count);
  const enabled = job.enabled !== false && str(job.status) !== "disabled";

  const lastRun = mapLastRun(job.last_run);
  const { recentRuns, successRate, lastStatus } = jobRunStats(sessions.filter((s) => s.jobId === id), lastRun);
  // A copy job may have no schedule at all; the appliance reports null then.
  const copy = type === "backup-copy" ? mapBackupCopy(job.backup_copy, job.schedule != null) : undefined;
  const replication = type === "replication" ? mapReplication(job.replication, job.schedule != null) : undefined;
  const configBackup = type === "config-backup" ? mapConfigBackup(job) : undefined;
  const inventoryBackup = type === "inventory-backup" ? mapInventoryBackupSettings(job) : undefined;

  const scopeSummary = configBackup
    ? configBackupScopeSummary(configBackup)
    : inventoryBackup
    ? inventoryBackupScopeSummary(inventoryBackup)
    : copy
    ? copyScopeSummary(copy, vmIds.length)
    : replication
      ? replicationScopeSummary(replication)
      : (str(inventory.name) ? `${str(inventory.name)} · ` : "") + `${vmCount} VM${vmCount === 1 ? "" : "s"}`;

  return {
    id,
    name: str(job.name) || "Job",
    type,
    description: str(job.description) || undefined,
    vmIds,
    vmNames: strList(job.vm_names),
    environmentId: strOrNull(inventory.id),
    scopeSummary,
    repositoryId: str(repo.id),
    schedule: mapSchedule(asDict(job.schedule)),
    ...((type === "backup" || configBackup || inventoryBackup) && job.schedule == null ? { manual: true } : {}),
    activeFullSchedule: mapFullSchedule(job.active_full_schedule),
    syntheticFullSchedule: mapFullSchedule(job.synthetic_full_schedule),
    // The appliance keeps these stamps while the job is disabled, but nothing
    // fires then, so they are hidden like `nextRunAt`.
    activeFullNextRunAt: enabled ? strOrNull(job.active_full_next_run_at) : null,
    syntheticFullNextRunAt: enabled ? strOrNull(job.synthetic_full_next_run_at) : null,
    retention: mapRetention(job),
    options: mapJobOptions(job),
    // Switched off wins over a run in flight: the Enable/Disable toggle reads
    // this, and a copy queued behind a closed copy window can keep a disabled
    // job "running" for hours. The run itself still shows as running, and
    // `jobHasActiveRun` still keeps such a job from being deleted.
    state: !enabled ? "disabled" : activeCount > 0 ? "running" : "idle",
    lastStatus,
    // It counts VMs. A config-backup job has none: its run counts as one
    // nameless VM, and `configBackup.lastResults` says what went where.
    // So does an inventory-backup job's (ABR-813), with `inventoryBackup.lastResults`.
    lastRun: configBackup || inventoryBackup ? null : lastRun,
    lastRunAt: strOrNull(job.last_run_at),
    clockWarnings: (Array.isArray(job.clock_anomalies) ? job.clock_anomalies : [])
      .map((anomaly) => str(asDict(anomaly).message))
      .filter(Boolean),
    nextRunAt: enabled ? strOrNull(job.next_run_at) : null,
    createdAt: str(job.created_at) || new Date(0).toISOString(),
    successRate,
    recentRuns,
    accent: accentFor(id),
    ...(copy ? { copy } : {}),
    ...(replication ? { replication } : {}),
    ...(configBackup ? { configBackup } : {}),
    ...(inventoryBackup ? { inventoryBackup } : {}),
  };
}

/** A config-backup job's `config_backup` and schedule → the console shape. */
function mapConfigBackup(job: Dict): ConfigBackupSettings {
  const raw = asDict(job.config_backup);
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  return {
    repositories: list(raw.repositories).map((r) => ({ id: str(r.id), name: strOrNull(r.name) })),
    passwordSet: raw.password_set === true,
    keep: num(raw.keep, CONFIG_BACKUP_KEEP.default),
    schedule: mapFullSchedule(job.schedule),
    lastResults: list(raw.last_results).map(
      (entry): ConfigBackupResult => ({
        repositoryId: str(entry.repository_id),
        repositoryName: strOrNull(entry.repository_name),
        ok: str(entry.status) === "ok",
        message: strOrNull(entry.message),
        name: strOrNull(entry.name),
        location: strOrNull(entry.location),
        removed: strList(entry.removed),
        held: strList(entry.held),
        heldUntil: strOrNull(asDict(entry.object_lock).held_until),
        sizeBytes: num(entry.size_bytes),
        createdAt: strOrNull(entry.created_at),
        at: strOrNull(entry.at),
      }),
    ),
  };
}

/** An inventory-backup job's `inventory_backup` and schedule → the console shape (ABR-813). */
function mapInventoryBackupSettings(job: Dict): InventoryBackupSettings {
  const raw = asDict(job.inventory_backup);
  const inventory = asDict(raw.inventory);
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  return {
    inventory: { id: strOrNull(inventory.id), name: strOrNull(inventory.name) },
    repositories: list(raw.repositories).map((r) => ({ id: str(r.id), name: strOrNull(r.name) })),
    passwordSet: raw.password_set === true,
    recoveryKey: raw.recovery_key === true,
    keep: num(raw.keep, 14),
    schedule: mapFullSchedule(job.schedule),
    lastResults: list(raw.last_results).map(
      (entry): InventoryBackupResult => ({
        repositoryId: str(entry.repository_id),
        repositoryName: strOrNull(entry.repository_name),
        ok: str(entry.status) === "ok",
        message: strOrNull(entry.message),
        name: strOrNull(entry.name),
        location: strOrNull(entry.location),
        sizeBytes: num(entry.size_bytes),
        objectLock: Boolean(entry.object_lock),
        removed: strList(entry.removed),
        held: strList(entry.held),
        warnings: strList(entry.warnings),
        createdAt: strOrNull(entry.created_at),
        at: strOrNull(entry.at),
      }),
    ),
  };
}

function hasS3Keys(r: Dict): boolean {
  const s3 = asDict(r.s3);
  return Boolean(str(s3.access_key_masked)) && s3.has_secret_key === true;
}

/** The appliance's repository `status` as one of the four console states.
 *  It says `unavailable` both when it cannot reach the storage and when the
 *  storage answers but the last Verify failed. A file repository it reached
 *  still carries its capacity, and an S3 one is never probed when listed, so a
 *  failed Verify on either is Critical and anything else Unavailable, as is an
 *  S3 one without the keys to reach it with. Down wins over warnings; a
 *  reachable one with warnings is a Warning. */
function repositoryStatusOf(r: Dict, status: string, warnings: string[]): Repository["status"] {
  if (status === "error") return "critical";
  if (status === "unavailable") {
    const lastVerify = asDict(r.last_verify);
    const verifyFailed = Object.keys(lastVerify).length > 0 && str(lastVerify.status) !== "success";
    const reached = str(r.type) === "s3" ? hasS3Keys(r) : asDict(r.storage).capacity_bytes != null;
    return verifyFailed && reached ? "critical" : "unavailable";
  }
  return status === "available" && warnings.length === 0 ? "healthy" : "warning";
}

function mapRepository(r: Dict): Repository {
  const storage = asDict(r.storage);
  const capacityGB = num(storage.capacity_bytes) / GB;
  const usedGB = num(storage.used_bytes) / GB;
  const status = str(r.status);
  const warnings = (Array.isArray(r.warnings) ? r.warnings : []).map((w) => str(w)).filter(Boolean);
  return {
    id: str(r.id),
    name: str(r.name) || "Repository",
    // A local repository the appliance shares is stored as an SMB one, but it
    // is still the appliance's own folder: the console keeps calling it local.
    type: r.support_hyperv === true ? "local" : repoTypeOf(str(r.type)),
    path: str(r.path) || str(r.address) || str(r.location),
    capacityGB,
    usedGB,
    backupGB: storage.backup_bytes == null ? null : num(storage.backup_bytes) / GB,
    pendingManifests: num(asDict(r.catalog).pending_manifests),
    volumeId: strOrNull(storage.volume_id),
    dedupRatio: 1,
    status: repositoryStatusOf(r, status, warnings),
    warnings,
    unavailableReason: status === "unavailable" ? strOrNull(storage.error) : null,
    usageTrend: [usedGB, usedGB],
    lastScanAt: strOrNull(r.last_scan_at),
    immutability: mapImmutability(r.immutability),
    supportsImmutability: Boolean(asDict(r.capabilities).supports_immutability),
    supportsSyntheticFull: Boolean(asDict(r.capabilities).supports_synthetic_full),
    share:
      str(r.type) === "smb" && str(r.server) && str(r.share)
        ? {
            server: str(r.server),
            share: str(r.share),
            username: strOrNull(r.username),
            hostUsername: strOrNull(r.host_username),
          }
        : null,
    mountedByServer: str(r.type) === "smb" && asDict(r.metadata).managed_mount === true,
    isDefault: r.default === true,
    isInitial: r.initial === true,
    shared: r.support_hyperv === true,
    sessionLock: mapRepositorySessionLock(r.session_lock),
    ...(str(r.type) === "s3"
      ? { s3HasKeys: hasS3Keys(r) }
      : {}),
    deleteBlock:
      r.can_delete === false
        ? {
            jobs: (Array.isArray(r.referenced_jobs) ? r.referenced_jobs : []).map((job) => {
              const j = asDict(job);
              return { id: str(j.id), name: str(j.name) || str(j.id) };
            }),
            restorePointCount: num(r.restore_point_count),
            reason: strOrNull(r.delete_disabled_reason),
          }
        : null,
  };
}

/** Wire `session_lock` of a repository → the console shape. Null for a
 *  repository the hosts do not write to through a share, and for an appliance
 *  from before locked sessions, which sends none. */
function mapRepositorySessionLock(raw: unknown): RepositorySessionLock | null {
  if (!raw || typeof raw !== "object") return null;
  const lock = asDict(raw);
  const sessions = lock.sessions && typeof lock.sessions === "object" ? asDict(lock.sessions) : null;
  return {
    enabled: lock.enabled === true,
    hostsAccount: strOrNull(lock.hosts_account),
    sessions: sessions
      ? { locked: num(sessions.locked), pending: num(sessions.pending), failed: num(sessions.failed) }
      : null,
    message: strOrNull(lock.message),
  };
}

/** Wire `session_lock` of a restore point → the console shape: locked, or a
 *  failed attempt the appliance repeats. Anything else is a session not
 *  locked yet, which says nothing. */
function mapPointSessionLock(raw: unknown): RestorePointSessionLock | null {
  const lock = asDict(raw);
  const state = str(lock.state);
  if (state === "locked") return { state, at: strOrNull(lock.locked_at), error: null };
  if (state === "failed") return { state, at: strOrNull(lock.failed_at), error: strOrNull(lock.error) };
  return null;
}

function mapPointCorruption(point: Dict): RestorePointCorruption | null {
  if (str(point.status) !== "corrupt") return null;
  const corruption = asDict(point.corruption);
  return {
    kind: str(corruption.kind) === "dependent" ? "dependent" : "damaged",
    foundAt: strOrNull(corruption.found_at),
    message: strOrNull(corruption.message),
  };
}

const WITHHELD_STATES: Record<string, RestorePointWithheld["state"]> = {
  missing: "missing",
  chain_broken: "chainBroken",
  deleted: "inBin",
  deleting: "deleting",
};

/** The catalog keeps a point whose data is gone, and one that is being deleted
 *  or is in the recycle bin; the appliance restores none of them. */
function mapPointWithheld(point: Dict): RestorePointWithheld | null {
  const state = WITHHELD_STATES[str(point.status)];
  return state ? { state, purgeAfter: strOrNull(point.purge_after) } : null;
}

function mapRestorePointFromChainPoint(chain: Dict, point: Dict): RestorePoint {
  const vm = asDict(chain.vm);
  const job = asDict(chain.job);
  const repo = asDict(chain.repository);
  const inventory = asDict(chain.inventory);
  const execType = str(point.execution_type);
  return {
    id: str(point.id),
    chainId: str(chain.id),
    vmId: str(point.vm_id) || str(vm.id),
    vmName: str(point.vm_name) || str(vm.name),
    jobId: str(job.id),
    jobName: str(job.name),
    createdAt: str(point.created_at),
    type: /inc/i.test(execType) ? "incremental" : "full",
    sizeGB: num(point.size_bytes) / GB,
    repositoryId: str(point.repository_id) || str(repo.id),
    logicalGB: point.logical_size_bytes == null ? null : num(point.logical_size_bytes) / GB,
    compressionRatio: point.compression_ratio == null ? null : num(point.compression_ratio),
    compressionLevel: point.compression_level == null ? null : num(point.compression_level),
    encrypted: typeof point.encryption_enabled === "boolean" ? point.encryption_enabled : null,
    consistency: consistencyOf(point.consistency, point.consistency_reason),
    consistencyReason: strOrNull(point.consistency_reason),
    gfsProtected: Boolean(point.gfs_protected),
    // "SyntheticFull" is a full point (the /inc/ test above already types it
    // as one) that was merged from the chain rather than read off the VM.
    synthetic: /synthetic/i.test(execType),
    copySource: mapCopySource(point.copy_source),
    sessionLock: mapPointSessionLock(point.session_lock),
    lockedUntil: strOrNull(point.immutability_expires_at),
    manifestPending: point.manifest_pending === true,
    manifestError: strOrNull(point.manifest_error),
    corruption: mapPointCorruption(point),
    withheld: mapPointWithheld(point),
    environmentId: strOrNull(inventory.id),
    environmentName: strOrNull(inventory.name),
  };
}

const LOG_LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error", "success"]);

/** Anything the appliance can't name is "info" — a line with an unknown level
 *  is still a line, and dropping or reddening it would both be lies. */
function logLevelOf(level: string): LogLevel {
  return LOG_LEVELS.has(level) ? (level as LogLevel) : "info";
}

function mapLogLines(logs: unknown): LogLine[] {
  if (!Array.isArray(logs)) return [];
  return logs.map((raw, i) => {
    const l = asDict(raw);
    return {
      id: `${str(l.timestamp) || i}-${i}`,
      ts: str(l.timestamp) || new Date().toISOString(),
      level: logLevelOf(str(l.level)),
      message: str(l.message),
      vmName: str(l.vm_name) || undefined,
      component: str(l.component) || undefined,
    };
  });
}

/* ====================================================================== */
/* VM tree → VMs + Hosts                                                    */
/* ====================================================================== */

interface TreeNode extends Dict {
  kind?: string;
  children?: TreeNode[];
}

function walkTree(nodes: TreeNode[], visit: (n: TreeNode) => void): void {
  for (const n of nodes) {
    visit(n);
    if (Array.isArray(n.children)) walkTree(n.children, visit);
  }
}

/** Fetch the VM tree once and derive both hosts and VMs from it. */
async function fetchInventoryTree(read?: ReadOptions): Promise<{ vms: VM[]; hosts: Host[] }> {
  const nodes = await collection<TreeNode>("/inventories/vms/tree", "nodes", read).catch(() => [] as TreeNode[]);
  const hosts: Host[] = [];
  const vms: VM[] = [];
  walkTree(nodes, (n) => {
    if (n.kind === "host") {
      hosts.push({
        id: str(n.host_id) || str(n.id),
        environmentId: str(n.inventory_id),
        name: str(n.host_name) || str(n.label) || "host",
        cluster: str(n.cluster_name),
        status: hostStatusOf(str(n.host_status)),
        cpuCores: num(n.cpu_count),
        memoryGB: num(n.memory_mb) / 1024,
        vmCount: num(n.vm_count),
      });
    } else if (n.kind === "vm") {
      const guest = str(n.guest_os);
      vms.push({
        id: str(n.vm_id) || str(n.id),
        name: str(n.label) || str(n.vm_id) || "vm",
        environmentId: str(n.inventory_id),
        hostId: str(n.host_id),
        guestOs: guest || "Unknown",
        osFamily: osFamilyOf(guest),
        powerState: powerStateOf(str(n.power_state)),
        vcpus: num(n.cpu_count),
        memoryGB: num(n.memory_mb) / 1024,
        // Sum of the VM's discovered disks; usedGB is filled in from real
        // restore-point sizes once backup coverage is overlaid (applyProtection).
        provisionedGB: num(n.disk_capacity_bytes) / GB,
        usedGB: 0,
        tags: [],
        protection: "unprotected",
        lastBackupAt: null,
        restorePointCount: 0,
        ipAddress: str(n.ip_address),
        hyperv: n.hyperv ? mapHyperVDetails(asDict(n.hyperv)) : undefined,
        proxmox: n.proxmox ? mapProxmoxDetails(asDict(n.proxmox)) : undefined,
      });
    }
  });
  return { vms, hosts };
}

function mapHyperVDetails(d: Dict): HyperVVmDetails {
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(asDict) : []);
  return {
    generation: d.generation == null ? null : num(d.generation),
    configurationVersion: strOrNull(d.configuration_version),
    checkpointCount: num(d.checkpoint_count),
    clustered: Boolean(d.clustered),
    ownerNode: strOrNull(d.owner_node),
    disks: list(d.disks).map((disk) => ({
      name: str(disk.name),
      controller: strOrNull(disk.controller),
      path: strOrNull(disk.path),
      format: strOrNull(disk.format),
      type: strOrNull(disk.type),
      capacityGB: num(disk.capacity_bytes) / GB,
    })),
    networkAdapters: list(d.network_adapters).map((nic) => ({
      name: str(nic.name),
      // Discovery reports the switch even for an adapter that is switched off
      // from it; only a connected one is on that switch.
      switchName: nic.connected === false ? null : strOrNull(nic.switch),
      mac: strOrNull(nic.mac),
    })),
  };
}

function mapProxmoxDetails(d: Dict): ProxmoxVmDetails {
  const disks = Array.isArray(d.disks) ? (d.disks as unknown[]).map(asDict) : [];
  return {
    template: d.template === true,
    disks: disks.map((disk) => ({
      name: str(disk.name),
      storage: strOrNull(disk.storage),
      path: strOrNull(disk.path),
      format: strOrNull(disk.format),
      capacityGB: num(disk.capacity_bytes) / GB,
      backup: disk.backup !== false,
      passthrough: disk.passthrough === true,
    })),
  };
}

/** Overlay restore-point coverage onto VMs so protection status is real: only
 *  a point that can be restored protects a VM. */
function applyProtection(vms: VM[], points: RestorePoint[]): VM[] {
  const pointsOf = pointsByVm(points);
  const DAY = 86_400_000;
  return vms.map((vm) => {
    const all = pointsOf(vm);
    if (all.length === 0) return vm;
    const restorable = all.filter(isRestorable);
    const pts = restorable.length > 0 ? restorable : all;
    const latest = pts.reduce((a, b) => (new Date(a.createdAt) > new Date(b.createdAt) ? a : b));
    const fresh = Date.now() - new Date(latest.createdAt).getTime() < DAY;
    // A full restore point captures the VM's real data footprint — use the most
    // recent one as "used" so the size column isn't stuck at 0 in live mode.
    const latestFull = pts
      .filter((p) => p.type === "full")
      .reduce<RestorePoint | null>(
        (a, b) => (!a || new Date(b.createdAt) > new Date(a.createdAt) ? b : a),
        null,
      );
    const covered = {
      ...vm,
      restorePointCount: all.length,
      lastBackupAt: latest.createdAt,
      usedGB: (latestFull ?? latest).sizeGB,
    };
    if (restorable.length === 0) {
      return { ...covered, protection: "unprotected", protectionNote: "None of its restore points can be restored" };
    }
    return {
      ...covered,
      protection: fresh ? "protected" : "warning",
      protectionNote: fresh ? undefined : "Last backup is older than 24h",
    };
  });
}

/* ====================================================================== */
/* Auth — console sign-in (POST /auth/login, /auth/logout,                 */
/* /auth/change-password), added alongside the rest of the v4.1 API.       */
/* ====================================================================== */

export interface AuthUser {
  id: string;
  name: string;
  fullName: string;
  /** The user's one role, by role ID ("backup_operator"). Null from an
   *  appliance that predates roles. */
  role: string | null;
  enabled: boolean;
  createdAt: string | null;
  /** True when the account's password fails the security policy (e.g. the
   * bootstrap admin's default password) — the console forces a change before
   * anything else. */
  passwordPolicyExempt: boolean;
  /** Whether signing in also takes a code from an authenticator app. */
  totpEnabled: boolean;
}

/** When a session ends: `expiresAt` if it stays idle (each request the user
 *  causes moves it), `absoluteExpiresAt` whatever the activity (null: no
 *  such limit). Both are the appliance's clock — compare with `serverNow()`. */
export interface SessionExpiry {
  expiresAt: string;
  absoluteExpiresAt: string | null;
}

function mapSessionExpiry(res: Dict): SessionExpiry {
  return { expiresAt: str(res.expires_at), absoluteExpiresAt: strOrNull(res.absolute_expires_at) };
}

export interface LoginResult extends SessionExpiry {
  token: string;
  user: AuthUser;
  /** The function IDs the user's role allows; null from an appliance that
   *  predates roles, where everything is allowed. */
  permissions: string[] | null;
  /** How many recovery codes are left, when one was used for this sign-in. */
  recoveryCodesLeft: number | null;
}

function mapAuthUser(u: Dict): AuthUser {
  return {
    id: str(u.id),
    name: str(u.name),
    fullName: str(u.fullName),
    role: strOrNull(u.role),
    enabled: u.enabled !== false,
    createdAt: strOrNull(u.created_at),
    passwordPolicyExempt: Boolean(u.passwordPolicyExempt),
    totpEnabled: Boolean(u.totpEnabled),
  };
}

const strListOrNull = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : null;

/** The second step of a sign-in or of a change to one's own two-factor
 *  sign-in: a code from the authenticator app, or a recovery code. */
export type SecondFactor = { totp_code: string } | { recovery_code: string };

/** A code typed where either kind is taken: six digits are the app's. */
export function secondFactorOf(code: string): SecondFactor {
  const trimmed = code.replace(/\s/g, "");
  return /^\d{6}$/.test(trimmed) ? { totp_code: trimmed } : { recovery_code: code.trim() };
}

export async function login(
  name: string,
  password: string,
  durationSeconds?: number,
  secondFactor?: SecondFactor,
): Promise<LoginResult> {
  const body: Dict = { name, password, ...secondFactor };
  if (durationSeconds !== undefined) body.duration_seconds = durationSeconds;
  const res = asDict(await request<Dict>("/auth/login", { method: "POST", body: JSON.stringify(body) }));
  return {
    token: str(res.token),
    ...mapSessionExpiry(res),
    user: mapAuthUser(asDict(res.user)),
    permissions: strListOrNull(res.permissions),
    recoveryCodesLeft: typeof res.recovery_codes_left === "number" ? res.recovery_codes_left : null,
  };
}

export interface RoleSummary {
  id: string;
  name: string;
  description: string;
}

export interface WhoAmI {
  user: AuthUser;
  role: RoleSummary | null;
  permissions: string[];
  /** Null from an appliance that does not report it. */
  session: SessionExpiry | null;
  /** Unused recovery codes; null with two-factor sign-in off. */
  recoveryCodesLeft: number | null;
}

function mapRoleSummary(r: Dict): RoleSummary {
  return { id: str(r.id), name: str(r.name), description: str(r.description) };
}

/** The signed-in user, their role and what it allows (GET /auth/me). Null
 *  from an appliance that predates roles (404), where everything is allowed. */
export async function whoami(read?: ReadOptions): Promise<WhoAmI | null> {
  try {
    const res = asDict(await request<Dict>("/auth/me", read));
    const me: WhoAmI = {
      user: mapAuthUser(asDict(res.user)),
      role: res.role ? mapRoleSummary(asDict(res.role)) : null,
      permissions: strListOrNull(res.permissions) ?? [],
      session: res.expires_at ? mapSessionExpiry(res) : null,
      recoveryCodesLeft: typeof res.recovery_codes_left === "number" ? res.recovery_codes_left : null,
    };
    if (me.session) sessionExpiryHandler?.(me.session);
    return me;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/* ---- Users and roles (Settings -> Users) ---- */

export async function listUsers(): Promise<AuthUser[]> {
  return (await collection<Dict>("/users")).map(mapAuthUser);
}

export interface CreateUserInput {
  name: string;
  fullName: string;
  role: string;
  password: string;
}

export async function createUser(input: CreateUserInput): Promise<AuthUser> {
  return mapAuthUser(asDict(await request<Dict>("/users", { method: "POST", body: JSON.stringify(input) })));
}

/** A change to a user. A new `name` keeps the password; a `password` signs
 *  the user out everywhere, and is refused for the caller's own, which needs
 *  the current one (`changePassword`). `totp_reset` turns off another user's
 *  two-factor sign-in and signs them out too. */
export type UserPatch = Partial<Pick<AuthUser, "name" | "fullName" | "role" | "enabled">> & {
  password?: string;
  totp_reset?: boolean;
};

export async function updateUser(id: string, patch: UserPatch): Promise<AuthUser> {
  return mapAuthUser(
    asDict(await request<Dict>(`/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) })),
  );
}

export const deleteUser = (id: string) => request<Dict>(`/users/${encodeURIComponent(id)}`, { method: "DELETE" });

export interface RoleInfo extends RoleSummary {
  /** False for a role an Administrator made; the built-in ones can't be
   *  changed or deleted. */
  builtIn: boolean;
  /** Function IDs this role allows; every other function is disabled. */
  allowedFunctions: string[];
  /** How many users hold it; null from an appliance that doesn't say. */
  userCount: number | null;
  clonedFrom: { id: string; name: string } | null;
}

export interface ProductFunction {
  id: string;
  name: string;
  category: string;
  /** Every role allows it, a custom one too (signing in and out, one's own
   *  password and session). */
  alwaysAllowed: boolean;
}

function mapRoleInfo(r: Dict): RoleInfo {
  const source = r.cloned_from ? asDict(r.cloned_from) : null;
  return {
    ...mapRoleSummary(r),
    builtIn: r.built_in !== false,
    allowedFunctions: strListOrNull(r.allowed_functions) ?? [],
    userCount: typeof r.user_count === "number" ? r.user_count : null,
    clonedFrom: source ? { id: str(source.id), name: str(source.name) } : null,
  };
}

export async function listRoles(): Promise<RoleInfo[]> {
  return (await collection<Dict>("/roles")).map(mapRoleInfo);
}

export async function listFunctions(): Promise<ProductFunction[]> {
  return (await collection<Dict>("/functions")).map((f) => ({
    id: str(f.id),
    name: str(f.name),
    category: str(f.category),
    alwaysAllowed: f.always_allowed === true,
  }));
}

/** A new custom role: from scratch with `allowedFunctions`, or a clone of
 *  `cloneFrom`, whose functions and description are then the defaults. */
export interface RoleInput {
  name?: string;
  description?: string;
  allowedFunctions?: string[];
  cloneFrom?: string;
}

function roleBody(input: RoleInput): Dict {
  const body: Dict = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.description !== undefined) body.description = input.description;
  if (input.allowedFunctions !== undefined) body.allowed_functions = input.allowedFunctions;
  if (input.cloneFrom !== undefined) body.clone_from = input.cloneFrom;
  return body;
}

export async function createRole(input: RoleInput): Promise<RoleInfo> {
  return mapRoleInfo(asDict(await request<Dict>("/roles", { method: "POST", body: JSON.stringify(roleBody(input)) })));
}

/** A change to a custom role; `allowedFunctions` is the whole new list. */
export async function updateRole(id: string, patch: Omit<RoleInput, "cloneFrom">): Promise<RoleInfo> {
  return mapRoleInfo(
    asDict(
      await request<Dict>(`/roles/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(roleBody(patch)) }),
    ),
  );
}

export const deleteRole = (id: string) => request<Dict>(`/roles/${encodeURIComponent(id)}`, { method: "DELETE" });

/* ---- Audit log (Logs -> Audit) ---- */

export type AuditResult = "allowed" | "denied" | "failed";

export interface AuditRecord {
  id: string;
  /** UTC, ISO 8601. */
  timestamp: string;
  user: string;
  /** The role the user held when the record was written. */
  role: string | null;
  functionId: string;
  target: { type: string; id: string | null; name: string | null } | null;
  result: AuditResult;
  sessionId: string | null;
  /** "web", "cli" or "api". */
  interface: string;
  command: string | null;
  client: string | null;
  error: { code: string; message: string } | null;
  /** The request, with credentials masked by the appliance. */
  parameters: Dict | null;
  details: Dict | null;
}

export interface AuditLogQuery {
  limit?: number;
  offset?: number;
  user?: string;
  /** A function ID, or an area with a trailing dot ("job.") for all of it. */
  function?: string;
  result?: AuditResult;
  since?: string;
}

function mapAuditRecord(r: Dict): AuditRecord {
  const target = r.target ? asDict(r.target) : null;
  const error = r.error ? asDict(r.error) : null;
  const result = str(r.result);
  return {
    id: str(r.id),
    timestamp: str(r.timestamp),
    user: str(r.user),
    role: strOrNull(r.role),
    functionId: str(r.function_id),
    target: target ? { type: str(target.type), id: strOrNull(target.id), name: strOrNull(target.name) } : null,
    result: result === "denied" || result === "failed" ? result : "allowed",
    sessionId: strOrNull(r.session_id),
    interface: str(r.interface, "api"),
    command: strOrNull(r.command),
    client: strOrNull(r.client),
    error: error ? { code: str(error.code), message: str(error.message) } : null,
    parameters: r.parameters ? asDict(r.parameters) : null,
    details: r.details ? asDict(r.details) : null,
  };
}

export async function listAuditRecords(q: AuditLogQuery = {}): Promise<{ items: AuditRecord[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(q)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const query = params.toString();
  const res = asDict(await request<Dict>(`/audit${query ? `?${query}` : ""}`));
  const items = Array.isArray(res.items) ? (res.items as Dict[]).map(mapAuditRecord) : [];
  return { items, total: num(res.total, items.length) };
}

/** True when the appliance refused the request because the signed-in user's
 *  role does not allow it. */
export function isPermissionDenied(err: unknown): boolean {
  return apiErrorCode(err) === "permission_denied";
}

export const logout = () => request<void>("/auth/logout", { method: "POST", body: "{}" });

/** Changes the current session's inactivity timeout in place (Settings ->
 *  Security's slider) -- takes effect immediately rather than waiting for the
 *  next login. The limit from sign-in does not move. */
export async function extendSession(durationSeconds: number): Promise<SessionExpiry> {
  const res = asDict(
    await request<Dict>("/auth/session/duration", {
      method: "PUT",
      body: JSON.stringify({ duration_seconds: durationSeconds }),
    }),
  );
  return mapSessionExpiry(res);
}

/** The keep-alive: renews the session after a user action that sent no
 *  request of its own (switching views reads only what the store holds). */
export async function touchSession(): Promise<SessionExpiry> {
  return mapSessionExpiry(asDict(await request<Dict>("/auth/session/touch", { method: "POST", body: "{}" })));
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<AuthUser> {
  const res = await request<Dict>("/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
  return mapAuthUser(asDict(res));
}

/* The caller's own two-factor sign-in. A wrong password or code answers 422
 * here, not 401, so that it never reads as the session having ended. */

export interface TotpSetup {
  /** The secret as text, for an authenticator app that can't scan. */
  secret: string;
  /** The QR code as an image `data:` URI. */
  qrCode: string;
}

/** A new secret: to turn it on, or, with `secondFactor`, to set it up again
 *  while it is on. The current one keeps working until `enableTotp`. */
export async function startTotpSetup(password: string, secondFactor?: SecondFactor): Promise<TotpSetup> {
  const body = JSON.stringify({ password, ...secondFactor });
  const res = asDict(await request<Dict>("/auth/totp/setup", { method: "POST", body }));
  return { secret: str(res.secret), qrCode: str(res.qr_code) };
}

export async function enableTotp(code: string): Promise<{ user: AuthUser; recoveryCodes: string[] }> {
  const res = asDict(
    await request<Dict>("/auth/totp/enable", { method: "POST", body: JSON.stringify({ totp_code: code }) }),
  );
  return { user: mapAuthUser(asDict(res.user)), recoveryCodes: strListOrNull(res.recovery_codes) ?? [] };
}

export async function disableTotp(password: string, secondFactor: SecondFactor): Promise<AuthUser> {
  const body = JSON.stringify({ password, ...secondFactor });
  return mapAuthUser(asDict(await request<Dict>("/auth/totp/disable", { method: "POST", body })));
}

/** New recovery codes; every earlier one stops working. */
export async function regenerateRecoveryCodes(password: string, secondFactor: SecondFactor): Promise<string[]> {
  const body = JSON.stringify({ password, ...secondFactor });
  const res = asDict(await request<Dict>("/auth/totp/recovery-codes", { method: "POST", body }));
  return strListOrNull(res.recovery_codes) ?? [];
}

/* ====================================================================== */
/* Reads (same signatures the world driver + pages expect)                 */
/* ====================================================================== */

/** All restore points, flattened from the backup chains catalog. */
export async function listRestorePoints(vmId?: string, read?: ReadOptions): Promise<RestorePoint[]> {
  const chains = await collection<Dict>("/backups", "items", read);
  const points: RestorePoint[] = [];
  for (const chain of chains) {
    const rps = Array.isArray(chain.restore_points) ? (chain.restore_points as Dict[]) : [];
    for (const p of rps) points.push(mapRestorePointFromChainPoint(chain, p));
  }
  return vmId ? points.filter((p) => p.vmId === vmId) : points;
}

export async function listEnvironments(read?: ReadOptions): Promise<Environment[]> {
  const items = await collection<Dict>("/inventories", "items", read);
  return items.map(mapEnvironment);
}

/** Console EnvironmentType → orchestrator inventory `type`. */
function inventoryTypeOf(t: EnvironmentType): string {
  switch (t) {
    case "hyperv":
      return "hyper-v";
    case "proxmox":
      return "proxmox-ve";
    default:
      // vcenter + esxi-standalone both register as vSphere; the backend probes
      // whether it's a vCenter or a standalone host.
      return "vsphere";
  }
}

export async function createEnvironment(input: CreateEnvironmentInput): Promise<Environment> {
  const body: Dict = {
    name: input.name,
    type: inventoryTypeOf(input.type),
    address: input.endpoint,
    username: input.username,
    password: input.password,
    insecure: Boolean(input.insecure),
  };
  if (input.token) body.token = input.token;
  if (input.port) body.port = input.port;
  if (input.protocol) body.protocol = input.protocol;
  return mapEnvironment(asDict(await request<Dict>("/inventories", { method: "POST", body: JSON.stringify(body) })));
}

export interface EnvironmentPatch {
  name?: string;
  /** Host / management address (vCenter, ESXi, or Hyper-V host). */
  endpoint?: string;
  port?: number;
  protocol?: WinrmProtocol;
  username?: string;
  password?: string;
  /** Skip TLS certificate verification (self-signed lab certs). */
  insecure?: boolean;
  /** vSphere only: "vddk", "soap", or "inherit" for the server-wide API. */
  vsphereApi?: VsphereApi | "inherit";
  /** vSphere only: a library file, or "inherit" for the server-wide one. */
  vddkLibrary?: string;
}

export async function patchEnvironment(id: string, patch: EnvironmentPatch): Promise<Environment> {
  const body: Dict = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.endpoint !== undefined) body.address = patch.endpoint;
  if (patch.port !== undefined) body.port = patch.port;
  if (patch.protocol !== undefined) body.protocol = patch.protocol;
  if (patch.username !== undefined) body.username = patch.username;
  if (patch.password !== undefined) body.password = patch.password;
  if (patch.insecure !== undefined) body.insecure = patch.insecure;
  if (patch.vsphereApi !== undefined) body.api = patch.vsphereApi;
  if (patch.vddkLibrary !== undefined) body.vddk_library = patch.vddkLibrary;
  return mapEnvironment(
    asDict(await request<Dict>(`/inventories/${id}`, { method: "PATCH", body: JSON.stringify(body) })),
  );
}

/** Removes an environment; resolves with what the appliance could not clean up
 *  (`warnings`), such as a Proxmox VE cluster that kept AltaStor's API token
 *  and SSH key because no node answered. */
export async function deleteEnvironment(id: string): Promise<string[]> {
  const res = asDict(await request<Dict>(`/inventories/${id}`, { method: "DELETE" }));
  return (Array.isArray(res.warnings) ? res.warnings : []).map((w) => str(w)).filter(Boolean);
}

export async function listHosts(read?: ReadOptions): Promise<Host[]> {
  return (await fetchInventoryTree(read)).hosts;
}

export async function listVms(read?: ReadOptions): Promise<VM[]> {
  const [{ vms }, points] = await Promise.all([
    fetchInventoryTree(read),
    listRestorePoints(undefined, read).catch(() => []),
  ]);
  return applyProtection(vms, points);
}

export async function getVM(id: string): Promise<VM> {
  const vms = await listVms();
  const vm = vms.find((v) => v.id === id);
  if (!vm) throw new ApiError(404, { error: "vm not found" });
  return vm;
}

/**
 * Sessions per request. The appliance keeps one session per VM per run, so an
 * appliance a few months old has thousands: at 1000 they came back as a single
 * ~1.8 MB response, which the poll loop below refetches every 2.5 s while
 * anything is running.
 *
 * Paging that response was only half the fix. Walking every page on each poll
 * moved the same megabytes in more envelopes — so the console now fetches *one*
 * page, the newest, and treats older history as something to ask for rather
 * than something to carry. `total` says how much more there is; `loadOlder`
 * below fetches the next page when a screen actually needs it.
 *
 * The server caps `limit` at 500 (SESSION_PAGE_LIMIT_MAX in abr_v41.py).
 */
export const SESSION_PAGE_SIZE = 100;

/** One page of sessions, newest first, with the envelope that locates it. */
export interface SessionPage {
  items: Session[];
  /** Match count *before* limit/offset — how many exist, not how many arrived. */
  total: number;
  /** Whether a further (older) page follows this one. */
  hasNext: boolean;
  /** 1-based position of this page, and how many there are in total. */
  page: number;
  pages: number;
}

export async function listSessionsPage(
  { background, ...opts }: { limit?: number; offset?: number } & ReadOptions = {},
): Promise<SessionPage> {
  const limit = opts.limit ?? SESSION_PAGE_SIZE;
  const offset = opts.offset ?? 0;
  const res = asDict(await request<Dict>(`/sessions?limit=${limit}&offset=${offset}`, { background }));
  const items = Array.isArray(res.items) ? (res.items as Dict[]).map(mapSession) : [];
  // An appliance predating the envelope ignores the params and sends everything
  // with no `total`: falling back to the page length makes that look like a
  // single complete page, which is exactly what it is.
  const total = num(res.total, items.length);
  return {
    items,
    total,
    hasNext:
      typeof res.has_next === "boolean" ? res.has_next : offset + items.length < total,
    page: num(res.page, Math.floor(offset / limit) + 1),
    pages: num(res.pages, Math.max(1, Math.ceil(total / Math.max(1, limit)))),
  };
}

export async function getSession(id: string, read?: ReadOptions): Promise<Session> {
  return mapSession(asDict(await request<Dict>(`/sessions/${id}`, read)));
}

/** This job's runs out of the history the console already holds — the same
 *  source `getJob` reads, so asking for one job's runs never re-fetches the
 *  session list. */
export async function getJobSessions(jobId: string): Promise<Session[]> {
  return useWorldStore.getState().sessions.filter((s) => s.jobId === jobId);
}

/** Jobs without run history — the caller attaches it via `withJobRunStats`
 *  from the session list it already holds (see hydrate in world.live.ts). */
export async function listJobs(read?: ReadOptions): Promise<BackupJob[]> {
  return (await collection<Dict>("/jobs", "items", read)).map((j) => mapJob(j, []));
}

/**
 * Run history here comes from the world the live driver already hydrated, not
 * from a fresh list: this runs on every job-changed event, and refetching the
 * entire session history to compute one job's 12-run strip is what made the
 * session list the console's heaviest traffic.
 */
export async function getJob(id: string): Promise<BackupJob> {
  const job = asDict(await request<Dict>(`/jobs/${id}`));
  return mapJob(job, useWorldStore.getState().sessions);
}

/** The server looks at the storage of each one first, so it may take as long as
 *  a read of the user's. */
export async function listRepositories(read?: ReadOptions): Promise<Repository[]> {
  const items = await collection<Dict>("/repositories", "items", { ...read, limitMs: READ_LIMIT_MS });
  return items.map(mapRepository);
}

/* ---- Appliance system log (the server's own log file) ---- */

/** One parsed line of `server.log` (see services/system_log_service.py). */
export interface SystemLogRow {
  id: string;
  /** ISO-8601 with the appliance's UTC offset — the file itself is local time. */
  ts: string;
  level: LogLevel;
  /** The emitting module, e.g. "job_scheduler" — what the Logs page groups by. */
  source: string;
  /** Full Python logger name behind `source`, e.g. "python.srv.core.job_scheduler". */
  logger: string;
  message: string;
}

export interface SystemLogPage {
  entries: SystemLogRow[];
  /** Older lines exist beyond the window the appliance read. */
  hasMore: boolean;
  /** Log files actually read — empty when the appliance found none. */
  files: string[];
  /** Where it looked. Only interesting when `files` is empty. */
  searched: string[];
}

/**
 * The appliance's OWN log, newest-first (GET /system/logs).
 *
 * Not a session log: that is `getSessionLog`, and it only ever covers one run.
 * This is the server process — scheduler, TLS, database, API — which is the
 * half of "what happened last night" no per-session view can answer.
 */
export async function listSystemLog(
  { background, ...opts }: { limit?: number; level?: "debug" | "info" | "warn" | "error" } & ReadOptions = {},
): Promise<SystemLogPage> {
  const params = new URLSearchParams();
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.level) params.set("level", opts.level);
  const query = params.toString();
  const res = asDict(await request<Dict>(`/system/logs${query ? `?${query}` : ""}`, { background }));
  const rows = Array.isArray(res.entries) ? (res.entries as Dict[]) : [];
  return {
    entries: rows.map((row, index) => ({
      id: str(row.id) || `syslog-${index}`,
      ts: str(row.ts),
      level: logLevelOf(str(row.level)),
      source: str(row.source) || "srv",
      logger: str(row.logger),
      message: str(row.message),
    })),
    hasMore: Boolean(res.has_more),
    files: Array.isArray(res.files) ? (res.files as unknown[]).map(String) : [],
    searched: Array.isArray(res.searched) ? (res.searched as unknown[]).map(String) : [],
  };
}

export const getSessionLog = async (sessionId: string, read?: ReadOptions) => {
  const res = asDict(await request<Dict>(`/sessions/${sessionId}/log`, read));
  return { lines: mapLogLines(res.logs) };
};

/**
 * Dashboard summary. The console computes the rich summary client-side from the
 * hydrated world (see services/api.ts), so this thin mapping of the backend's
 * summary endpoint exists only to satisfy the export contract.
 */
export async function getDashboard(): Promise<DashboardSummary> {
  const s = asDict(await request<Dict>("/dashboard/summary").catch(() => ({})));
  return {
    totalVms: num(s.protected_vms),
    protectedVms: num(s.protected_vms),
    warningVms: 0,
    unprotectedVms: 0,
    protectionCoverage: 0,
    successRate24h: null,
    sessions24h: 0,
    failed24h: 0,
    totalRestorePoints: 0,
    capacityGB: 0,
    usedGB: 0,
    activeThreats: 0,
    dataProtectedGB: num(s.recent_backups_size_tb) * 1000,
    activityTimeline: [],
  };
}

/** System-health "alerts" derived from the dashboard's problem-areas list. */
export async function listAlerts(read?: ReadOptions): Promise<Alert[]> {
  const s = asDict(await request<Dict>("/dashboard/summary", read).catch(() => ({})));
  const problems = Array.isArray(s.problem_areas) ? (s.problem_areas as Dict[]) : [];
  const now = new Date().toISOString();
  return problems.map((p) => ({
    id: str(p.id) || `alert-${Math.abs(hashString(str(p.message)))}`,
    severity: str(p.type) === "error" ? "critical" : "warning",
    category: "system",
    title: str(p.message).slice(0, 64) || "System notice",
    message: str(p.message),
    createdAt: now,
    read: false,
  }));
}

/* ---- Reads with no orchestrator backing yet (WIP features) ---- */
export const listReplicas = async (): Promise<Replica[]> => [];
export const listThreats = async (): Promise<Threat[]> => [];
export const getMetricsHistory = async (_days = 90): Promise<MetricSnapshot[]> => [];
export const listAuditEvents = async (_q: AuditQuery = {}): Promise<AuditEvent[]> => [];

/* ====================================================================== */
/* Mutations — jobs                                                        */
/* ====================================================================== */

export interface CreateJobPayload {
  name: string;
  type?: VmJobType;
  description?: string;
  vmIds: string[];
  /** Backup jobs: the environment the VMs are in. */
  environmentId?: string | null;
  scopeSummary: string;
  repositoryId: string;
  /** A backup job's regular schedule. On edit, omitted leaves it as it is and
   *  null removes it, so the job runs only when started (ABR-563, ABR-596). */
  schedule?: Schedule | null;
  /** Omitted: leave the job's schedule as it is. null: remove it. */
  activeFullSchedule?: FullBackupSchedule | null;
  syntheticFullSchedule?: FullBackupSchedule | null;
  retention: Retention;
  options: JobOptions;
  accent?: BackupJob["accent"];
  runNow?: boolean;
  /** Backup copy jobs: their sources, mode, window and retries. Its
   *  `scheduled` decides whether `schedule` is sent at all. */
  copy?: BackupCopySettings;
  /** Replication jobs: source, target and when they run. */
  replication?: ReplicationInput;
}

/** Domain Schedule → orchestrator schedule dict. */
function scheduleToWire(s: Schedule): Dict {
  // The form always names one; a time without one is on server time, like
  // every time in the console. Sent by its current name: an appliance on
  // Debian 13 refuses "Europe/Kiev".
  const timezone = currentZoneName(s.timezone || displayTimeZone());
  switch (s.frequency) {
    case "weekly":
      // The API validates weekdays as "Mon".."Sun" names (DAY_ALIASES in
      // abr_v41.py) and 422s on raw numbers — convert from the domain's
      // 0 (Sun) – 6 (Sat) indices before sending.
      return {
        schedule_type: "weekly",
        start_time: s.atTime ?? "00:00",
        weekdays: [...(s.daysOfWeek ?? [1])].sort((a, b) => a - b).map((d) => DAY_NAMES[d]).filter(Boolean),
        timezone,
      };
    case "monthly":
      return { schedule_type: "monthly", start_time: s.atTime ?? "00:00", day_of_month: s.dayOfMonth ?? 1, timezone };
    case "hourly":
      return { schedule_type: "periodic", interval_minutes: (s.everyHours ?? 1) * 60, timezone };
    case "periodic":
      return { schedule_type: "periodic", interval_minutes: s.everyMinutes ?? 60, timezone };
    case "custom":
      return s.cron
        ? { schedule_type: "cron", expression: s.cron, timezone }
        : { schedule_type: "daily", start_time: s.atTime ?? "00:00", timezone };
    default:
      return { schedule_type: "daily", start_time: s.atTime ?? "00:00", timezone };
  }
}

/** Domain full schedule → the dict `normalize_schedule_payload` reads. */
function fullScheduleToWire(s: FullBackupSchedule): Dict {
  const common = { enabled: s.enabled, timezone: currentZoneName(s.timezone || displayTimeZone()) };
  const time = s.atTime ?? "00:00";
  switch (s.frequency) {
    case "weekly":
      return {
        ...common,
        type: "weekly",
        time,
        // Sorted so the same days picked in a different order compare equal
        // in `fullScheduleKey`.
        days: [...new Set(s.daysOfWeek ?? [])]
          .sort((a, b) => a - b)
          .map((d) => DAY_NAMES[d])
          .filter(Boolean),
      };
    case "monthly":
      return { ...common, type: "monthly", time, day_of_month: s.dayOfMonth ?? 1 };
    case "periodic":
      return { ...common, type: "periodic", interval_minutes: s.everyMinutes ?? 60 };
    case "cron":
      return { ...common, type: "cron", expression: s.cron ?? "" };
    case "daily":
    default:
      return { ...common, type: "daily", time };
  }
}

/** A stable key for a full schedule as the appliance would store it, so the
 *  edit form can tell whether one actually changed. Re-sending an unchanged
 *  schedule is not harmless: the appliance recalculates its next run from
 *  the moment of the edit, which pushes a periodic full further out. */
export function fullScheduleKey(s: FullBackupSchedule | null | undefined): string {
  return s ? JSON.stringify(fullScheduleToWire(s)) : "none";
}

function optionsToTaskParams(o: JobOptions): Dict {
  const params: Dict = {
    app_aware: o.appAware,
    // The appliance reads `encryption_enabled` (+ `encryption_key`) and
    // ignores every other spelling, so anything else here silently produces
    // unencrypted backups for a job the UI shows as encrypted.
    encryption_enabled: o.encryption,
    compression_level: o.compression,
    dedup: o.dedup,
  };
  // Left out until somebody chose it: the server's default follows the platform.
  if (o.onQuiesceFailure) params.on_quiesce_failure = o.onQuiesceFailure;
  // null clears any stored key on the way back off (see
  // _merge_task_parameters), so no stale key outlives the setting.
  if (!o.encryption) params.encryption_key = null;
  // A key is only ever sent when the operator typed or generated one. Omitting
  // it is what lets the appliance mint its own on create, and what carries the
  // stored key through untouched on an edit — sending a key here REPLACES the
  // job's, so it must never be sent speculatively.
  else if (o.encryptionKey) params.encryption_key = o.encryptionKey;
  // Hyper-V policy: only sent once chosen, so a VMware job never grows it.
  if (o.guestConsistency) params.hyperv_consistency = o.guestConsistency;
  // Proxmox VE policy, likewise only once chosen. A limit of 0 is sent as 0,
  // which the appliance stores as no limit, so clearing it removes the old one.
  if (o.pveUnchangedStoppedVm) params.pve_unchanged_stopped_vm = o.pveUnchangedStoppedVm;
  if (o.pveBandwidthLimit !== undefined) params.pve_bandwidth_limit = o.pveBandwidthLimit;
  return params;
}

function createJobBody(payload: Partial<CreateJobPayload>): Dict {
  const body: Dict = {};
  if (payload.name !== undefined) body.name = payload.name;
  if (payload.vmIds?.length) body.vms = payload.vmIds;
  if (payload.environmentId) body.inventory_id = payload.environmentId;
  if (payload.repositoryId) body.repo_id = payload.repositoryId;
  if (payload.schedule) body.schedule = scheduleToWire(payload.schedule);
  else if (payload.schedule === null) body.schedule = null;
  // null is meaningful here: it removes the schedule (and any legacy
  // `*_full_days` behind it). Only an omitted key leaves the job's schedule alone.
  if (payload.activeFullSchedule !== undefined) {
    body.active_full_schedule = payload.activeFullSchedule && fullScheduleToWire(payload.activeFullSchedule);
  }
  if (payload.syntheticFullSchedule !== undefined) {
    body.synthetic_full_schedule =
      payload.syntheticFullSchedule && fullScheduleToWire(payload.syntheticFullSchedule);
  }
  if (payload.retention) {
    body.retention_days = payload.retention.keepDays;
    // Create (CreateJobRequest) reads a nested `gfs` object; update
    // (UpdateJobRequest, PATCH) only reads flat gfs_weekly/monthly/yearly —
    // send both shapes so this body works unmodified for either endpoint.
    const gfs = payload.retention.gfs ?? { weekly: 0, monthly: 0, yearly: 0, enabled: true };
    body.gfs = gfs;
    body.gfs_weekly = gfs.weekly;
    body.gfs_monthly = gfs.monthly;
    body.gfs_yearly = gfs.yearly;
    // Archiving on/off is a separate switch from the counts on both endpoints:
    // create reads it inside the nested object, PATCH as a flat `gfs_enabled`.
    body.gfs_enabled = gfs.enabled;
    if (payload.retention.minFulls !== undefined) body.retention_min_fulls = payload.retention.minFulls;
  }
  if (payload.options) body.task_parameters = optionsToTaskParams(payload.options);
  return body;
}

/**
 * A backup copy job's body, for POST /jobs/backup-copy and PATCH /jobs/{id}
 * (CreateBackupCopyJobRequest, UpdateJobRequest). Unlike a backup job's it
 * names no inventory, which the appliance refuses for a copy job, and its VMs
 * are picked from what the sources back up: none copies every one of them.
 * Only compression and encryption apply to a copy, so those are the only task
 * parameters sent.
 */
function backupCopyJobBody(payload: Partial<CreateJobPayload>): Dict {
  const body = createJobBody({ ...payload, vmIds: undefined, schedule: undefined, options: undefined });
  if (payload.vmIds) body.vms = payload.vmIds;
  const copy = payload.copy;
  if (copy) {
    body.copy_mode = copy.mode;
    body.source_job_ids = copy.sourceJobs.map((j) => j.id);
    body.source_repository_ids = copy.sourceRepositories.map((r) => r.id);
    // Cleared for an immediate copy, which already follows every source backup.
    body.run_after_job_id = copy.mode === "periodic" ? (copy.runAfterJob?.id ?? "") : "";
    body.retry_count = copy.retry.count;
    body.retry_interval_minutes = copy.retry.intervalMinutes;
    body.copy_window = copy.window.map(windowRuleToWire);
    if (copy.mode === "periodic" && copy.scheduled && payload.schedule) body.schedule = scheduleToWire(payload.schedule);
  }
  if (payload.options) {
    const { compression_level, encryption_enabled, encryption_key } = optionsToTaskParams(payload.options);
    body.task_parameters = {
      compression_level,
      encryption_enabled,
      ...(encryption_key !== undefined ? { encryption_key } : {}),
    };
  }
  return body;
}

/**
 * A replication job's body, for POST /jobs/replication and PATCH /jobs/{id}
 * (CreateReplicationJobRequest, UpdateJobRequest). It keeps no backups, so no
 * repository, retention, full schedules or task parameters go with it: the
 * appliance refuses them. Once the replica exists the source and placement
 * are fixed, and an edit leaves them out.
 */
function replicationJobBody(payload: Partial<CreateJobPayload>): Dict {
  const body: Dict = {};
  if (payload.name !== undefined) body.name = payload.name;
  if (payload.description !== undefined) body.description = payload.description;
  const r = payload.replication;
  if (!r) return body;
  if (!r.placementLocked) {
    body.source_job_id = r.sourceJobId;
    if (r.sourceVmId) body.source_vm = r.sourceVmId;
    body.target_inventory_id = r.targetEnvironmentId;
    body.target_host = r.targetHost;
    body.target_datastore = r.targetDatastore;
    body.network_map = networkMapToWire(r.networkMap);
    // "" is the newest restore point, which clears a start point set earlier.
    body.restore_point_id = r.startPointId ?? "";
  }
  body.replica_name = r.replicaName;
  body.run_after_source = r.runAfterSource;
  if (r.scheduled && payload.schedule) body.schedule = scheduleToWire(payload.schedule);
  return body;
}

function jobBodyFor(type: BackupJob["type"] | undefined, payload: Partial<CreateJobPayload>): Dict {
  if (type === "backup-copy") return backupCopyJobBody(payload);
  if (type === "replication") return replicationJobBody(payload);
  return createJobBody(payload);
}

const CREATE_PATH: Record<VmJobType, string> = {
  backup: "/jobs",
  "backup-copy": "/jobs/backup-copy",
  replication: "/jobs/replication",
};

export async function createJob(payload: CreateJobPayload): Promise<BackupJob> {
  const created = asDict(
    await request<Dict>(CREATE_PATH[payload.type ?? "backup"], {
      method: "POST",
      body: JSON.stringify(jobBodyFor(payload.type, payload)),
    }),
  );
  if (payload.runNow && created.id) {
    await request(`/jobs/${str(created.id)}/start`, { method: "POST", body: "{}" }).catch(() => undefined);
  }
  return mapJob(created, useWorldStore.getState().sessions);
}

/** A job's settings as the form would send them if nobody touched it. */
function payloadOf(job: BackupJob): Partial<CreateJobPayload> {
  const scheduled = !job.manual && (job.copy?.scheduled ?? job.replication?.scheduled ?? true);
  const r = job.replication;
  return {
    name: job.name,
    description: job.description,
    vmIds: job.vmIds,
    environmentId: job.environmentId,
    repositoryId: job.repositoryId,
    schedule: job.manual ? null : scheduled ? job.schedule : undefined,
    activeFullSchedule: job.activeFullSchedule,
    syntheticFullSchedule: job.syntheticFullSchedule,
    retention: job.retention,
    options: job.options,
    copy: job.copy,
    ...(r
      ? {
          replication: {
            sourceJobId: r.sourceJob?.id ?? "",
            sourceVmId: r.sourceVm?.id,
            targetEnvironmentId: r.targetEnvironment?.id ?? "",
            targetHost: r.targetHost ?? "",
            targetDatastore: r.targetDatastore ?? "",
            networkMap: r.networkMap,
            replicaName: r.replicaName,
            runAfterSource: r.runAfterSource,
            startPointId: r.startPointId,
            scheduled: r.scheduled,
            placementLocked: Boolean(r.replica.vmId),
          },
        }
      : {}),
  };
}

/** What of `after` is not in `before`. */
function changedOnly(before: Dict, after: Dict): Dict {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])),
  );
}

/**
 * Saves the changes of `patch`, and only those: the server does not take a
 * setting it already has as "no change". It counts the next run of a schedule
 * again, looks up every VM it is given in the inventory, and keeps a default
 * it is sent as the user's choice.
 *
 * `opened` is the job as the form showed it. Compared with that, a setting
 * somebody else changed since is left as they made it.
 */
export async function updateJob(id: string, patch: Partial<CreateJobPayload>, opened?: BackupJob): Promise<BackupJob> {
  const current = useWorldStore.getState().jobs.find((j) => j.id === id);
  const shown = opened ?? current;
  const type = shown?.type ?? patch.type;
  const before = shown ? jobBodyFor(type, payloadOf(shown)) : {};
  const after = jobBodyFor(type, patch);
  const body = changedOnly(before, after);
  if (body.task_parameters) {
    body.task_parameters = changedOnly(asDict(before.task_parameters), asDict(after.task_parameters));
  }
  // VM 100 of one cluster is not VM 100 of another: with a new environment the
  // server is always told which VMs are meant.
  if (body.inventory_id && after.vms) body.vms = after.vms;
  if (shown && Object.keys(body).length === 0) return current ?? shown;
  // A schedule sent without `enabled` is an enabled one, and the appliance
  // switches the job on with it — so saving any change to a disabled job used
  // to turn it back on. Its schedule goes out as off, the way it is.
  if (body.schedule && current?.state === "disabled") body.schedule = { ...asDict(body.schedule), enabled: false };
  const updated = asDict(await request<Dict>(`/jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  return mapJob(updated, useWorldStore.getState().sessions);
}

/** A new config-backup job (`POST /jobs/config-backup`). Its schedule carries
 *  its own `enabled`; without one the job's own flag says whether it is on. */
export async function createConfigBackupJob(input: ConfigBackupJobInput): Promise<BackupJob> {
  const created = asDict(
    await request<Dict>("/jobs/config-backup", {
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        description: input.description,
        repo_ids: input.repositoryIds,
        password: input.password,
        keep: input.keep,
        schedule: input.schedule ? fullScheduleToWire({ ...input.schedule, enabled: input.enabled }) : null,
        enabled: input.enabled,
      }),
    }),
  );
  return mapJob(created, useWorldStore.getState().sessions);
}

/** Changes a config-backup job. What the form leaves out stays: the password
 *  when none was typed, and an unchanged schedule, whose next run would move. */
export async function updateConfigBackupJob(id: string, patch: Partial<ConfigBackupJobInput>): Promise<BackupJob> {
  const current = useWorldStore.getState().jobs.find((j) => j.id === id);
  const enabled = patch.enabled ?? current?.state !== "disabled";
  const body: Dict = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.repositoryIds) body.repo_ids = patch.repositoryIds;
  if (patch.password) body.password = patch.password;
  if (patch.keep !== undefined) body.keep = patch.keep;
  if (patch.schedule !== undefined) {
    body.schedule = patch.schedule && fullScheduleToWire({ ...patch.schedule, enabled });
  }
  if (patch.enabled !== undefined) body.enabled = patch.enabled;
  const updated = asDict(await request<Dict>(`/jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  return mapJob(updated, useWorldStore.getState().sessions);
}

/** A new inventory-backup job (`POST /jobs/inventory-backup`, ABR-813), with
 *  the recovery key the server made for it, which it shows this once. */
export async function createInventoryBackupJob(input: InventoryBackupJobInput): Promise<InventoryBackupJobSaved> {
  const body: Dict = {
    name: input.name,
    description: input.description,
    inventory_id: input.inventoryId,
    password: input.password,
    keep: input.keep,
    recovery_key: input.recoveryKey === true,
    // Null is the server's own default, daily at 02:00, and a switched-off
    // schedule would disable the job: one without a schedule is created with
    // the default and has it taken off at once.
    schedule: fullScheduleToWire({ ...(input.schedule ?? INVENTORY_BACKUP_SCHEDULE), enabled: input.enabled }),
    enabled: input.enabled,
  };
  // Left out, the repositories of the inventory's backup jobs are taken.
  if (input.repositoryIds.length) body.repo_ids = input.repositoryIds;
  let created = asDict(await request<Dict>("/jobs/inventory-backup", { method: "POST", body: JSON.stringify(body) }));
  const recoveryKey = strOrNull(created.new_recovery_key);
  let warning: string | null = null;
  if (input.schedule === null) {
    // The job and its recovery key exist by now: a refusal here must not lose the key.
    try {
      created = asDict(
        await request<Dict>(`/jobs/${encodeURIComponent(str(created.id))}`, {
          method: "PATCH",
          body: JSON.stringify({ schedule: null }),
        }),
      );
    } catch (err) {
      warning = apiErrorMessage(err) ?? (err instanceof ApiError ? `Request failed (${err.status})` : "Backup server unreachable");
    }
  }
  return { job: mapJob(created, useWorldStore.getState().sessions), recoveryKey, warning };
}

/** The schedule a new inventory-backup job gets when it names none. */
const INVENTORY_BACKUP_SCHEDULE: FullBackupSchedule = {
  enabled: true,
  frequency: "daily",
  atTime: "02:00",
  daysOfWeek: [],
  dayOfMonth: 1,
};

/** Changes an inventory-backup job. Its inventory stays; so do the password
 *  when none was typed, the recovery key when the form leaves it, and an
 *  unchanged schedule, whose next run would move. */
export async function updateInventoryBackupJob(
  id: string,
  patch: Partial<InventoryBackupJobInput>,
): Promise<InventoryBackupJobSaved> {
  const current = useWorldStore.getState().jobs.find((j) => j.id === id);
  const enabled = patch.enabled ?? current?.state !== "disabled";
  const body: Dict = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.repositoryIds?.length) body.repo_ids = patch.repositoryIds;
  if (patch.password) body.password = patch.password;
  if (patch.keep !== undefined) body.keep = patch.keep;
  if (patch.recoveryKey !== undefined) body.recovery_key = patch.recoveryKey;
  if (patch.schedule !== undefined) {
    body.schedule = patch.schedule && fullScheduleToWire({ ...patch.schedule, enabled });
  }
  if (patch.enabled !== undefined) body.enabled = patch.enabled;
  const updated = asDict(await request<Dict>(`/jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  return {
    job: mapJob(updated, useWorldStore.getState().sessions),
    recoveryKey: strOrNull(updated.new_recovery_key),
    warning: null,
  };
}

export interface JobDeleteOutcome {
  /** Replication jobs: the replica VM was deleted with the job. */
  replicaDeleted: boolean;
  /** The appliance's account of what it removed, kept and could not delete
   *  (replication jobs deleted with their replica only). */
  message: string | null;
}

/** DELETE /jobs/{id}. `deleteReplica` (replication jobs only) deletes the
 *  replica VM and its disks too; the appliance refuses it, and keeps the job,
 *  while the replica is powered on or its target cannot be reached. */
export async function deleteJob(id: string, opts: { deleteReplica?: boolean } = {}): Promise<JobDeleteOutcome> {
  const query = opts.deleteReplica ? "?delete_replica=true" : "";
  const res = asDict(await request<Dict>(`/jobs/${id}${query}`, { method: "DELETE" }));
  return { replicaDeleted: res.replica_deleted === true, message: strOrNull(res.message) };
}

export interface RunJobOptions {
  /** Re-read the whole VM: the orchestrator's "ActiveFull". */
  forceFull?: boolean;
  /**
   * Merge the stored chain into a new full instead of reading the VM at all —
   * the orchestrator's "SyntheticFull". Mutually exclusive with `forceFull`
   * (the appliance 422s on both: "A run is either an active full or a
   * synthetic full, not both"), which is why the two are separate flags rather
   * than one that callers could set twice.
   */
  forceSynthetic?: boolean;
  /**
   * Where the merged full should land. Synthetic-full runs only — the
   * appliance rejects it otherwise ("A target repository is only used by a
   * synthetic full"). Omitted, the merge is written to the job's own
   * repository, which is also where the chain is read from.
   */
  targetRepositoryId?: string;
}

/**
 * Start one run of a job (POST /jobs/{id}/start).
 *
 * The appliance fans this out to one session PER VM in the job (see
 * `start_job_record` in abr_v41.py) and answers with all of them. The single
 * `sessionId` returned here is the first, kept for the existing "run now"
 * call sites that only have one VM in view; `runJobSessions` below hands back
 * the whole set for callers that need to follow every VM the run touched.
 */
export async function runJob(id: string, opts?: RunJobOptions): Promise<{ sessionId: string }> {
  const { sessionIds, lastSessionId } = await runJobSessions(id, opts);
  return { sessionId: sessionIds[0] || lastSessionId };
}

/** Every session `POST /jobs/{id}/start` created — one per VM the job covers. */
export async function runJobSessions(
  id: string,
  opts?: RunJobOptions,
): Promise<{ sessionIds: string[]; lastSessionId: string }> {
  const body: Dict = {};
  if (opts?.forceFull) body.force_full = true;
  if (opts?.forceSynthetic) body.force_synthetic = true;
  // Only ever sent alongside force_synthetic — on its own the appliance
  // refuses it, and silently dropping it would write the merge somewhere the
  // operator didn't pick.
  if (opts?.forceSynthetic && opts.targetRepositoryId) {
    body.target_repository_id = opts.targetRepositoryId;
  }
  const res = asDict(await request<Dict>(`/jobs/${id}/start`, { method: "POST", body: JSON.stringify(body) }));
  const items = Array.isArray(res.items) ? (res.items as Dict[]) : [];
  return {
    sessionIds: items.map((item) => str(item.id)).filter(Boolean),
    lastSessionId: str(res.last_session_id),
  };
}

function mapRetentionRun(res: Dict): RetentionRunResult {
  const summary = asDict(res.summary);
  const chains = Array.isArray(res.chains) ? (res.chains as Dict[]) : [];
  const ids = (value: unknown) => (Array.isArray(value) ? value.map((item) => str(item)).filter(Boolean) : []);
  return {
    ok: true,
    jobId: str(res.job_id),
    jobName: str(res.job_name),
    dryRun: Boolean(res.dry_run),
    retentionDays: num(res.retention_days),
    retentionMinFulls: num(res.retention_min_fulls),
    clockBlocked: str(res.clock_blocked) || null,
    summary: {
      chains: num(summary.chains),
      points: num(summary.points),
      removed: num(summary.removed),
      held: num(summary.held),
      failed: num(summary.failed),
      skipped: num(summary.skipped),
      keptMinFulls: num(summary.kept_min_fulls),
    },
    chains: chains.map((chain) => ({
      vmId: str(chain.vm_id),
      vmName: str(chain.vm_name) || null,
      repositoryId: str(chain.repository_id) || null,
      repositoryName: str(chain.repository_name) || null,
      points: num(chain.points),
      removed: ids(chain.removed),
      held: (Array.isArray(chain.held) ? (chain.held as Dict[]) : []).map((item) => ({
        pointId: str(asDict(item).point_id),
        until: str(asDict(item).until),
      })),
      failed: ids(chain.failed),
      keptForChain: ids(chain.kept_for_chain),
      skippedReason: str(chain.skipped_reason) || null,
      keptMinFulls: ids(chain.kept_min_fulls),
      clockBlocked: str(chain.clock_blocked) || null,
    })),
    ranAt: str(res.ran_at),
  };
}

/**
 * Apply a backup job's retention to every chain it wrote — or, with
 * `dryRun`, report what that would remove without removing anything
 * (`POST /jobs/{id}/retention`). Retention also runs after every backup on
 * the appliance; this is the operator's "now", and the preview behind it.
 */
export async function runJobRetention(id: string, dryRun: boolean): Promise<RetentionRunResult> {
  const res = asDict(
    await request<Dict>(`/jobs/${id}/retention`, { method: "POST", body: JSON.stringify({ dry_run: dryRun }) }),
  );
  return mapRetentionRun(res);
}

export const setJobEnabled = (id: string, enabled: boolean) =>
  request<void>(`/jobs/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });

export interface StopSessionResult {
  /** The session's state as the appliance reports it back: "stopping" for a
   *  run it is now winding down, "stopped" for one cancelled before it started,
   *  or an already-terminal state when the run finished first. */
  state: string;
  message: string;
}

/**
 * Ask the appliance to stop one run (POST /sessions/{id}/stop).
 *
 * The stop is a REQUEST, not a kill: `stop_session` flags the task and the
 * engine unwinds at its next checkpoint, so a run that answers here is
 * "stopping", not stopped. Stopping a finished session is accepted and
 * answers with its terminal state — the caller doesn't have to race the poll.
 */
export async function stopSession(
  id: string,
  opts: { force?: boolean } = {},
): Promise<StopSessionResult> {
  const res = asDict(
    await request<Dict>(`/sessions/${id}/stop`, {
      method: "POST",
      body: JSON.stringify(opts.force ? { force: true } : {}),
    }),
  );
  return { state: str(res.state), message: str(res.message) };
}

/**
 * Stop every active session of a job (no per-job stop route on the backend).
 *
 * The job DTO already reports its queued/running sessions (`active_sessions`,
 * built by _active_sessions_for_job in abr_v41.py), so this reads them from
 * the one job it is stopping instead of scanning the whole session history.
 */
export async function stopJob(id: string): Promise<void> {
  const job = asDict(await request<Dict>(`/jobs/${id}`));
  // `active_sessions` is exactly {queued, running, stopping} — the same set the
  // old whole-history scan covered, since sessionStatusOf folds "stopping" into
  // "running". Re-stopping one already stopping is a no-op server-side.
  const active = Array.isArray(job.active_sessions) ? (job.active_sessions as Dict[]) : [];
  await Promise.all(active.map((s) => stopSession(str(s.id)).catch(() => undefined)));
}

/* ====================================================================== */
/* Mutations — restore                                                     */
/* ====================================================================== */

/**
 * Placement options for a new-location restore: the source VM's real NICs
 * (from its manifest) and the candidate target environments' real datastores
 * and networks (from live inventory) — everything the wizard needs to offer
 * dropdowns instead of free text, and to auto-suggest a target network whose
 * name matches the source. Datastores and networks each carry the hosts they
 * are reachable from, so picking a host narrows both lists to what that host
 * can actually serve.
 */

/**
 * The storage location a Hyper-V disk path is on, as the host reports its
 * storage: "C:\ClusterStorage\Volume1" for a Cluster Shared Volume,
 * "\\fs01\vms" for an SMB share, "D:" for a local drive. Mirrors
 * `_parse_windows_storage_path` in abr-core, which keys `datastore_map` by the
 * same names. Null for anything that isn't a Windows path.
 */
export function windowsStorageLocation(path: string): string | null {
  const value = path.trim().replace(/\//g, "\\");
  const csv = /^([A-Za-z]:\\ClusterStorage\\[^\\]+)(?:\\|$)/i.exec(value);
  if (csv) return csv[1][0].toUpperCase() + csv[1].slice(1);
  const unc = /^(\\\\[^\\]+\\[^\\]+)(?:\\|$)/.exec(value);
  if (unc) return unc[1];
  const drive = /^([A-Za-z]:)(?:\\|$)/.exec(value);
  return drive ? drive[1].toUpperCase() : null;
}

/** A Proxmox VE volume ID, "<storage>:<volume>": a storage name of two
 *  characters or more, which a Windows drive letter is not. Mirrors
 *  `_PVE_VOLUME` in abr-core. */
const PVE_VOLUME = /^([A-Za-z][A-Za-z0-9_.-]*[A-Za-z0-9]):([^/\\:]\S*)$/;

export async function getRestorePlacementOptions(restorePointId: string): Promise<RestorePlacementOptions> {
  const res = asDict(
    await request<Dict>(`/restore/context?restore_point_id=${encodeURIComponent(restorePointId)}`),
  );
  const sourceVm = asDict(res.source_vm);
  const nics = Array.isArray(sourceVm.nics) ? (sourceVm.nics as Dict[]) : [];
  // One entry per real adapter — never deduped by network name, so two NICs
  // on the same source network still show (and map) as separate rows.
  const sourceNics = nics.map((n, i): RestoreSourceNic => ({
    id: str(n.id) || `nic-${i}`,
    label: str(n.label) || `Network adapter ${i + 1}`,
    sourceNetwork: str(n.source_network).trim() || null,
    macAddress: str(n.mac_address).trim() || null,
    macAddressSource:
      n.mac_address_source === "restore_point" || n.mac_address_source === "inventory" ? n.mac_address_source : null,
    model: str(n.model).trim() || null,
    connected: n.connected !== false,
  }));
  /* "[datastore1] folder/disk.vmdk" — the datastore a disk lived on is the part
   * in brackets, which is also the name `datastore_map` takes on the way back
   * (`_source_disk_datastore` parses the same path server-side). A Hyper-V disk
   * is a Windows path instead, and its storage location is the Cluster Shared
   * Volume, share or drive it is on (`_parse_windows_storage_path`). A Proxmox
   * VE disk is a volume ID, "local-lvm:vm-100-disk-0", whose storage is the
   * part before the colon (`_PVE_VOLUME`). */
  const sourceDatastoreOf = (datastorePath: string): string | null => {
    const match = /^\s*\[([^\]]+)\]/.exec(datastorePath);
    if (match) return match[1].trim() || null;
    const volume = PVE_VOLUME.exec(datastorePath.trim());
    if (volume) return volume[1];
    return windowsStorageLocation(datastorePath);
  };
  const disks = Array.isArray(sourceVm.disks) ? (sourceVm.disks as Dict[]) : [];
  const sourceDisks = disks.map((d, i) => ({
    id: str(d.id) || `disk-${i}`,
    label: str(d.label) || `Hard disk ${i + 1}`,
    capacityBytes: d.capacity_bytes == null ? null : num(d.capacity_bytes),
    usedBytes: d.used_bytes == null ? null : num(d.used_bytes),
    provisioning: str(d.provisioning).trim() || null,
    sourceDatastore: sourceDatastoreOf(str(d.datastore_path)),
  }));
  const originalDatastore = str(sourceVm.original_datastore).trim() || null;
  const originalHost = str(sourceVm.original_host).trim() || null;

  const targets = asDict(res.targets);
  const datastores = (Array.isArray(targets.datastores) ? (targets.datastores as Dict[]) : []).map((d) => ({
    id: str(d.id),
    environmentId: str(d.inventory_id),
    name: str(d.name),
    hostIds: (Array.isArray(d.host_ids) ? d.host_ids : []).map((h) => String(h)),
    freeBytes: d.free_bytes == null ? null : num(d.free_bytes),
    capacityBytes: d.capacity_bytes == null ? null : num(d.capacity_bytes),
  }));
  const networks = (Array.isArray(targets.networks) ? (targets.networks as Dict[]) : []).map((n) => ({
    id: str(n.id),
    environmentId: str(n.inventory_id),
    name: str(n.name),
    hostIds: (Array.isArray(n.host_ids) ? n.host_ids : []).map((h) => String(h)),
  }));
  const existingVms = (Array.isArray(targets.existing_vms) ? (targets.existing_vms as Dict[]) : []).map((v) => ({
    id: str(v.id),
    environmentId: str(v.inventory_id),
    name: str(v.name),
  }));
  const hosts = (Array.isArray(targets.hosts) ? (targets.hosts as Dict[]) : [])
    .map((h) => ({ id: str(h.id), environmentId: str(h.inventory_id), name: str(h.name) || str(h.id) }))
    .filter((h) => h.id !== "");
  const targetEnvironmentIds = Array.isArray(targets.inventories)
    ? (targets.inventories as Dict[]).map((i) => str(i.id)).filter(Boolean)
    : undefined;

  const defaults = asDict(res.defaults);
  const capabilities = asDict(res.capabilities);

  const defaultDatastoreMappings = (
    Array.isArray(defaults.datastore_mappings) ? (defaults.datastore_mappings as Dict[]) : []
  )
    .map((m) => ({
      sourceDatastore: str(m.source_datastore).trim(),
      targetDatastoreId: str(m.target_datastore_id).trim(),
    }))
    .filter((m) => m.sourceDatastore !== "");

  return {
    sourceNics,
    sourceDisks,
    datastores,
    networks,
    existingVms,
    hosts,
    originalDatastore,
    originalHost,
    defaultHostId: str(defaults.target_host_id).trim() || null,
    defaultDatastoreId: str(defaults.target_datastore_id).trim() || null,
    defaultEnvironmentId: str(defaults.target_inventory_id).trim() || null,
    defaultDatastoreMappings,
    preserveMac: {
      available: capabilities.supports_preserve_mac === true,
      reason: str(capabilities.preserve_mac_unavailable_reason).trim() || null,
      default: defaults.preserve_mac_addresses === true,
    },
    tpmEnabled: typeof sourceVm.tpm_enabled === "boolean" ? sourceVm.tpm_enabled : null,
    targetEnvironmentIds,
  };
}

/**
 * Start a full-VM restore. The wizard's "New location" picks host/datastore/
 * name explicitly and always restores out-of-place ("new_vm"). "Original
 * location" restores in place ("in_place") — the orchestrator forces target
 * host/datastore/name to the source VM's own original placement server-side,
 * so none of those are sent for it; it destroys the still-live original once
 * every disk is fully written, so it requires `force: true`, set only once
 * the wizard's typed confirmation has been completed.
 */
export async function startRestore(payload: {
  vmId: string;
  restorePointId: string;
  target: { mode: "original" | "new"; newName?: string };
  targetEnvironmentId?: string;
  targetHostId?: string;
  datastore?: string;
  /** Per-adapter mapping — `target` is a target network *id*, not a name, so
   *  two source NICs sharing a network name can still map independently
   *  (see `_resolve_restore_network_selection`'s `source_nic_id` branch). */
  networkMappings?: { nicId: string; target: string }[];
  /** Per source datastore — `target` is a target datastore *id*. Sent for a
   *  new-location restore only: an in-place restore keeps every disk on its own
   *  datastore and the appliance refuses a mapping for it. */
  datastoreMappings?: { sourceDatastore: string; target: string }[];
  powerOn?: boolean;
  /** Gives the restored VM's adapters the MAC addresses the point records
   *  (ABR-738). Sent for a new-location restore only: in place, the VM keeps
   *  its own adapters' addresses. */
  preserveMacAddresses?: boolean;
  /** False leaves the restored VM's network adapters disconnected (ABR-825).
   *  For a new-location restore only: in place, the appliance puts them back
   *  as the point records them. */
  connectNics?: boolean;
  /** Authorizes an in-place restore — required by the backend whenever
   *  `target.mode` is "original"; ignored otherwise. */
  force?: boolean;
  /** Overrides the key the appliance would resolve from its own catalog. */
  encryptionKey?: string;
}): Promise<{ restoreId: string; sessionId: string }> {
  const isInPlace = payload.target.mode === "original";
  const body: Dict = {
    point_id: payload.restorePointId,
    restore_mode: isInPlace ? "in_place" : "new_vm",
    power_on_after_restore: Boolean(payload.powerOn),
    connect_nics: payload.connectNics !== false,
  };
  if (isInPlace) {
    if (payload.force) body.force = true;
  } else {
    if (payload.target.newName) body.target_vm_name = payload.target.newName;
    if (payload.preserveMacAddresses) body.preserve_mac_addresses = true;
    if (payload.targetEnvironmentId) body.target_inventory_id = payload.targetEnvironmentId;
    if (payload.targetHostId) body.target_host = payload.targetHostId;
    if (payload.datastore) body.target_datastore = payload.datastore;
    /* `target_datastore` above is the default every disk falls back to; this
     * places the disks of each SOURCE datastore individually, which is what a
     * VM spread over several datastores needs (see
     * `_resolve_restore_datastore_placement`). */
    if (payload.datastoreMappings?.length) {
      body.datastore_mappings = payload.datastoreMappings.map((m) => ({
        source_datastore: m.sourceDatastore,
        target_datastore_id: m.target,
      }));
    }
  }
  if (payload.networkMappings?.length) {
    body.network_mappings = payload.networkMappings.map((m) => ({
      source_nic_id: m.nicId,
      target_network_id: m.target,
    }));
  }
  // Only when the operator typed one: `restore_start` prefers an explicit key
  // over everything the catalog knows, so an empty string here would be sent
  // as a key and fail a restore the appliance could have resolved by itself.
  if (payload.encryptionKey) body.encryption_key = payload.encryptionKey;
  const res = asDict(await request<Dict>("/restore/start", { method: "POST", body: JSON.stringify(body) }));
  const sessionId = str(res.restore_session_id) || str(res.id);
  return { restoreId: sessionId, sessionId };
}

/** Deletes a backup chain, or — when `segmentId` is given — just one full
 *  backup and the incrementals chained onto it (`RestorePointSegment.id`).
 *  `chainId` is `RestorePoint.chainId`, which the orchestrator's `/backups/{id}`
 *  DELETE resolves as a chain id; `segmentId` maps to its `?segment=` param. */
export interface BackupDeleteReport {
  /** Every restore point of the request is gone. */
  deleted: boolean;
  /** Points the storage kept: held under S3 Object Lock, and older points they
   *  need to restore. They are marked for deletion and go once the lock ends. */
  heldPointIds: string[];
  /** When the last of those locks ends; null when the appliance can't say. */
  heldUntil: string | null;
  /** The points left the catalog but their data stays in the repository
   *  (`artifacts_removed` false), as when its disk is not mounted. */
  dataKept: boolean;
  /** They are in the recycle bin (`recycle_bin`), which deletes their data later. */
  recycleBin: boolean;
  /** The appliance's own account, when not everything went. */
  message: string | null;
}

/** The answer of DELETE /backups/{id} (BackupDeleteResult). A 200 is not a
 *  delete: Object Lock can refuse it, and the appliance then keeps the points,
 *  marked for deletion, and says until when (ABR-536). */
export async function deleteRestorePoint(chainId: string, segmentId?: string, force = false): Promise<BackupDeleteReport> {
  const params = new URLSearchParams();
  if (segmentId) params.set("segment", segmentId);
  if (force) params.set("force", "true");
  const query = params.toString();
  const res = asDict(await request<Dict>(`/backups/${chainId}${query ? `?${query}` : ""}`, { method: "DELETE" }));
  const ids = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean) : []);
  return {
    deleted: res.deleted !== false,
    heldPointIds: ids(res.pending_deletion_restore_point_ids ?? res.retained_restore_point_ids),
    heldUntil: strOrNull(res.delete_after),
    dataKept: res.artifacts_removed === false,
    recycleBin: Boolean(res.recycle_bin),
    message: strOrNull(res.message),
  };
}

/** The days the recycle bin keeps a deleted backup; 0 when it is off and a
 *  delete is for good at once. Set with `abr settings`, not in the console. */
export async function getRecycleBinDays(): Promise<number> {
  return num(asDict(await request<Dict>("/system/recycle-bin")).keep_days);
}

/**
 * Starts an integrity check over one stored backup chain
 * (`POST /backups/{id}/verify`) and returns the session it runs under.
 *
 * `wait=false` deliberately: with `wait=true` the appliance re-reads every
 * artifact in the chain before it answers, which is minutes of a held-open
 * request for a large chain — long enough for a proxy to give up on it. The
 * run is a normal session either way, so the console follows it the way it
 * follows a backup: through the session feed.
 *
 * A `quick` one reads no data (ABR-1048). An appliance whose disk tool cannot
 * do it refuses with 409 `disk_tool_too_old`.
 */
export async function verifyBackupChain(chainId: string, quick = false): Promise<{ sessionId: string }> {
  const body = JSON.stringify(quick ? { quick: true } : {});
  const res = asDict(await request<Dict>(`/backups/${chainId}/verify?wait=false`, { method: "POST", body }));
  return { sessionId: str(res.session_id) || str(res.id) };
}

/* ====================================================================== */
/* Mutations — repositories                                                */
/* ====================================================================== */

/** Wire shape for the orchestrator's nested `s3` config object, read in
 *  _normalize_s3_configuration (bucket/region/keys/etc.) — shared by create
 *  and the pre-create connection test so both send identical settings. */
function s3ConfigWireBody(s3: S3RepositoryConfig): Dict {
  return {
    bucket: s3.bucket,
    prefix: s3.prefix ?? "",
    region: s3.region ?? "",
    endpoint_url: s3.endpointUrl ?? "",
    access_key: s3.accessKey ?? "",
    secret_key: s3.secretKey ?? "",
    path_style: s3.pathStyle ?? Boolean(s3.endpointUrl),
    verify_tls: s3.verifyTls ?? true,
    // The appliance pairs these strictly (_validate_s3_configuration): mode
    // "none" demands 0 days, and any other mode demands at least 1. Sending an
    // explicitly-zeroed "none" is what lets the dialog turn the lock back off.
    immutability: {
      mode: s3.immutability?.mode ?? "none",
      retention_days:
        s3.immutability && s3.immutability.mode !== "none" ? s3.immutability.retentionDays : 0,
    },
  };
}

/** Wire `immutability` block → the console shape. Absent for a backend that has
 *  no Object Lock at all, which is not the same as one that has it switched off. */
function mapImmutability(raw: unknown): RepositoryImmutability | null {
  if (!raw || typeof raw !== "object") return null;
  const config = asDict(raw);
  const mode = str(config.mode) as ImmutabilityMode;
  const known: ImmutabilityMode[] = ["none", "governance", "compliance"];
  return {
    mode: known.includes(mode) ? mode : "none",
    retentionDays: num(config.retention_days),
  };
}

/** Wire `checks` array → the console shape. Every repository-validation
 *  endpoint returns the same list of probes, so they all read it through here. */
function mapChecks(raw: unknown): S3ConnectionCheck[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((c) => {
    const check = asDict(c);
    return {
      name: str(check.name),
      status: str(check.status, "failed") as S3ConnectionCheck["status"],
      message: strOrNull(check.message) ?? undefined,
    };
  });
}

/** The appliance attaches the probes it ran to a 422 it raises over them
 *  (`_assert_immutability_is_usable` passes `checks=` into `api_error`), so a
 *  rejected create/edit can say WHICH check refused instead of one summary
 *  line. Anything else yields an empty list and the message stands alone. */
export function apiErrorChecks(err: unknown): S3ConnectionCheck[] {
  if (!(err instanceof ApiError)) return [];
  const body = err.body as { error?: { details?: unknown } } | null;
  const details = body?.error?.details;
  if (!details || typeof details !== "object") return [];
  return mapChecks((details as Dict).checks);
}

/** Wire `immutability_effect` → the console shape. Null when the endpoint
 *  reported none, which is every non-S3 repository. */
function mapImmutabilityEffect(raw: unknown): ImmutabilityEffect | null {
  if (!raw || typeof raw !== "object") return null;
  const effect = asDict(raw);
  const lines = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((v) => str(v)).filter(Boolean) : [];
  return {
    previous: mapImmutability(effect.previous) ?? { mode: "none", retentionDays: 0 },
    current: mapImmutability(effect.current) ?? { mode: "none", retentionDays: 0 },
    changed: Boolean(effect.changed),
    existingRestorePoints: num(effect.existing_restore_points),
    existingDataProtected: Boolean(effect.existing_data_protected),
    effect: lines(effect.effect),
    limitations: lines(effect.limitations),
    warnings: lines(effect.warnings),
  };
}

export async function createRepository(
  input: CreateRepositoryInput,
): Promise<{
  repository: Repository;
  immutabilityEffect: ImmutabilityEffect | null;
  shareError: string | null;
  foundSessions: number;
  /** The server that wrote them, by its host name when the location says it. */
  foundServer: string | null;
}> {
  const wireType =
    input.type === "object-lock-s3" ? "s3" : input.type === "nfs" || input.type === "smb" ? input.type : "local";
  const body: Dict = { name: input.name, type: wireType, address: input.path, description: "" };
  // Without it the backend rejects the create with "S3 bucket is required".
  if (wireType === "s3" && input.s3) {
    body.s3 = s3ConfigWireBody(input.s3);
  }
  // An SMB repository's address is its share. A path goes only for a share
  // mounted by hand; without one the server mounts the share itself.
  if (wireType === "smb" && input.share) {
    delete body.address;
    Object.assign(body, input.path ? { path: input.path } : {}, shareWireFields(input.share));
    if (input.hostAccount?.username) Object.assign(body, hostAccountWireFields(input.hostAccount));
  }
  if (input.force) body.force = true;
  const created = asDict(await request<Dict>("/repositories", { method: "POST", body: JSON.stringify(body) }));
  // Creating an S3 repository with Object Lock on comes back with the same
  // effect report an edit does — what the setting does to data written from
  // now on, and what it cannot reach. Worth showing: a bucket that already
  // held backups now has some under lock and some not.
  return {
    repository: mapRepository(created),
    immutabilityEffect: mapImmutabilityEffect(created.immutability_effect),
    // A new local repository is shared right away; when that fails it is
    // still added, unshared, and this says why.
    shareError: strOrNull(created.share_error),
    foundSessions: num(asDict(created.found).sessions),
    foundServer: strOrNull(asDict(created.found).server_name),
  };
}

/** Share a local repository's folder over SMB from the appliance, or stop
 *  sharing it (`POST` / `DELETE /repositories/{id}/share`). The answer is a
 *  share summary, not the repository, so the repository is read back. */
export async function setRepositoryShared(id: string, shared: boolean): Promise<Repository> {
  await request(`/repositories/${id}/share`, shared ? { method: "POST", body: "{}" } : { method: "DELETE" });
  return mapRepository(asDict(await request<Dict>(`/repositories/${id}`)));
}

/** Lock the backup sessions of a local repository's share against the hosts,
 *  or stop locking them (`PUT /repositories/{id}/share/protection`). In the
 *  protected mode the hosts open the share as its own account, which keeps
 *  only Read on every backup and may write only into the session of a running
 *  one. The appliance proves the share with a probe session first and puts it
 *  back when that fails, which is refused with the reason. The answer is the
 *  share's summary with what was found, so the repository is read back. */
export async function setRepositoryShareProtected(
  id: string,
  protectedShare: boolean,
): Promise<{ repository: Repository; message: string | null; warnings: string[] }> {
  const res = asDict(
    await request<Dict>(`/repositories/${id}/share/protection`, {
      method: "PUT",
      body: JSON.stringify({ protected: protectedShare }),
    }),
  );
  return {
    repository: mapRepository(asDict(await request<Dict>(`/repositories/${id}`))),
    message: strOrNull(res.message),
    warnings: (Array.isArray(res.warnings) ? res.warnings : []).map((w) => str(w)).filter(Boolean),
  };
}

/** Make a repository the default, where a new backup job stores unless
 *  another is picked (`PATCH /repositories/{id}` with `default: true`). The
 *  appliance moves the mark off the previous default. */
export async function setDefaultRepository(id: string): Promise<Repository> {
  return mapRepository(
    asDict(await request<Dict>(`/repositories/${id}`, { method: "PATCH", body: JSON.stringify({ default: true }) })),
  );
}

/** Take the folder of a local repository as it is now, after its disk was
 *  replaced for good (`PATCH /repositories/{id}` with `new_disk: true`). The
 *  appliance checks the folder as for a new repository and marks the restore
 *  points that are not on it as missing. Answers its `warnings`, which say how
 *  many; they are about this edit, so they are not the repository's own. */
export async function takeRepositoryDisk(id: string): Promise<string[]> {
  const res = asDict(
    await request<Dict>(`/repositories/${id}`, { method: "PATCH", body: JSON.stringify({ new_disk: true }) }),
  );
  return strList(res.warnings);
}

/** Real pre-create S3 connectivity test — probes the given settings through
 *  the appliance's native storage tool via POST /repositories/test-s3
 *  without persisting a repository record. */
export async function testS3RepositoryConnection(s3: S3RepositoryConfig): Promise<S3ConnectionTestResult> {
  const body: Dict = { type: "s3", s3: s3ConfigWireBody(s3) };
  const res = asDict(
    await request<Dict>("/repositories/test-s3", { method: "POST", body: JSON.stringify(body) }),
  );
  return {
    ok: str(res.status) === "success",
    message: str(res.message) || (str(res.status) === "success" ? "S3 connection succeeded" : "S3 connection failed"),
    checks: mapChecks(res.checks),
  };
}

/**
 * Pre-create SMB test (POST /repositories/test-smb), the same check an add
 * runs without adding anything: that the folder is the share mounted on this
 * appliance, that the account opens it from a Hyper-V host, and with a host
 * account, that the share locks sessions (a probe session opened, written,
 * locked and refused every change, as both accounts).
 */
export async function testSmbRepositoryConnection(input: SmbConnectionTestInput): Promise<S3ConnectionTestResult> {
  const body: Dict = { type: "smb", ...(input.path && { path: input.path }), ...shareWireFields(input.share) };
  if (input.hostAccount?.username) Object.assign(body, hostAccountWireFields(input.hostAccount));
  const res = asDict(await request<Dict>("/repositories/test-smb", { method: "POST", body: JSON.stringify(body) }));
  return {
    ok: str(res.status) === "success",
    message: str(res.message) || (str(res.status) === "success" ? "SMB share checked" : "SMB check failed"),
    checks: mapChecks(res.checks),
  };
}

/**
 * Pre-create Object Lock test (POST /repositories/test-immutability).
 *
 * A different question from `testS3RepositoryConnection`: that one asks whether
 * the bucket is reachable and writable, this one asks whether it will actually
 * hold a backup under the requested retention — it reads the bucket's default
 * retention rule, writes a probe object, reads its lock back, and tries to
 * delete it. Both are worth running, so the dialog runs both.
 */
export async function testS3RepositoryImmutability(
  s3: S3RepositoryConfig,
): Promise<S3ConnectionTestResult> {
  const body: Dict = { type: "s3", s3: s3ConfigWireBody(s3) };
  const res = asDict(
    await request<Dict>("/repositories/test-immutability", { method: "POST", body: JSON.stringify(body) }),
  );
  return {
    ok: str(res.status) === "success",
    message: str(res.message) || (str(res.status) === "success" ? "Immutability verified" : "Immutability check failed"),
    checks: mapChecks(res.checks),
  };
}

export interface RepositoryPatch {
  name?: string;
  capacityGB?: number;
  compression?: "none" | "optimal" | "high";
  ioThrottleMBps?: number;
  maxConcurrentTasks?: number;
  maintenanceMode?: boolean;
  /** Object Lock. Sent as the appliance's strictly-paired block — mode "none"
   *  with 0 days turns it off, any other mode needs at least 1 day. */
  immutability?: RepositoryImmutability;
  /** An SMB repository's share. */
  share?: RepositoryShareInput;
  /** An SMB repository's host account; a null username removes it. */
  hostAccount?: RepositoryHostAccountInput;
}

/** An SMB repository's share as the appliance takes it: its server, share,
 *  username and password fields, where an empty username removes the account
 *  (only vSphere jobs then use the share). The password goes only when one
 *  was typed, so an edit that leaves it blank keeps the stored one. */
function shareWireFields(share: RepositoryShareInput): Dict {
  const fields: Dict = { server: share.server, share: share.share, username: share.username ?? "" };
  if (share.password) fields.password = share.password;
  return fields;
}

/** The host account as the appliance takes it: an empty `host_username`
 *  removes it, and `host_password` goes only when one was typed, so an edit
 *  that leaves it blank keeps the stored one of the same account. */
function hostAccountWireFields(host: RepositoryHostAccountInput): Dict {
  const fields: Dict = { host_username: host.username ?? "" };
  if (host.username && host.password) fields.host_password = host.password;
  return fields;
}

export async function patchRepository(
  id: string,
  patch: RepositoryPatch,
): Promise<{ repository: Repository; immutabilityEffect: ImmutabilityEffect | null }> {
  // Name and Object Lock round-trip to the backend; the storage-management
  // fields (throttle, maintenance) have no orchestrator support yet.
  const body: Dict = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.immutability !== undefined) {
    body.immutability = {
      mode: patch.immutability.mode,
      retention_days:
        patch.immutability.mode === "none" ? 0 : patch.immutability.retentionDays,
    };
  }
  if (patch.share !== undefined) Object.assign(body, shareWireFields(patch.share));
  if (patch.hostAccount !== undefined) Object.assign(body, hostAccountWireFields(patch.hostAccount));
  const updated = asDict(
    await request<Dict>(`/repositories/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  );
  return {
    repository: mapRepository(updated),
    immutabilityEffect: mapImmutabilityEffect(updated.immutability_effect),
  };
}

export const deleteRepository = (id: string) => request<void>(`/repositories/${id}`, { method: "DELETE" });

/** What a rescan or verify did about manifests a repository did not hold: the
 *  ones it had refused, and those of sessions from 26.11 and earlier. Null
 *  when there were none. */
function mapManifestOutcome(res: Dict): ManifestOutcome | null {
  const reasons = new Map<string, number>();
  let saved = 0;
  for (const key of ["pending_manifests", "migrated_manifests"]) {
    const outcome = asDict(res[key]);
    saved += Array.isArray(outcome.saved) ? outcome.saved.length : 0;
    for (const item of Array.isArray(outcome.failed) ? outcome.failed : []) {
      const message = str(asDict(item).message);
      reasons.set(message, (reasons.get(message) ?? 0) + 1);
    }
  }
  if (saved === 0 && reasons.size === 0) return null;
  return { saved, failed: [...reasons].map(([message, count]) => ({ message, count })) };
}

export async function rescanRepository(id: string): Promise<RepositoryScanReport> {
  const res = asDict(await request<Dict>(`/repositories/${id}/rescan`, { method: "POST", body: "{}" }));
  return {
    manifests: mapManifestOutcome(res),
    sessionsNotInCatalog: num(res.sessions_not_in_catalog),
    warnings: strList(res.warnings),
  };
}

export async function getRepository(id: string): Promise<Repository> {
  return mapRepository(asDict(await request<Dict>(`/repositories/${id}`)));
}

function mapRebuildReport(raw: Dict): RebuildReport {
  const registered = asDict(raw.registered);
  const classes = asDict(raw.classes);
  const config = asDict(raw.config_backup);
  const definitions = asDict(raw.job_definitions);
  const states = asDict(raw.restore_point_states);
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map((item) => str(item)).filter(Boolean) : []);
  const record = (item: Dict): RebuildRecord => ({
    id: str(item.id),
    name: str(item.name, str(item.id)),
    source: str(item.source, "manifest") as RebuildRecord["source"],
    kind: str(item.kind) || undefined,
    inventoryBackup: str(item.inventory_backup) || undefined,
  });
  const inventoryBackups = asDict(raw.inventory_backups);
  return {
    dryRun: raw.dry_run === true,
    sessionId: strOrNull(raw.session_id),
    sessionsFound: num(raw.sessions_found),
    alreadyRegistered: num(raw.already_registered),
    points: num(registered.points),
    fromConfigBackup: num(registered.from_config_backup),
    missing: num(registered.missing),
    chainBroken: num(registered.chain_broken),
    chains: num(raw.chains),
    orphan: num(classes.orphan),
    foreign: num(classes.foreign),
    unreadable: num(classes.unreadable),
    jobs: list(raw.jobs).map(record),
    inventories: list(raw.inventories).map(record),
    chainsWithoutKeys: texts(raw.encrypted_chains_without_keys),
    brokenLinks: list(raw.broken_links).map((item) => ({ session: str(item.session), reason: str(item.reason) })),
    skipped: list(raw.skipped).map((item) => ({
      session: str(item.session),
      kind: str(item.class),
      reason: str(item.reason),
    })),
    foreignServers: Object.entries(asDict(asDict(raw.server).foreign)).map(([serverId, count]) => ({
      serverId,
      sessions: num(count),
    })),
    unusedConfigBackups:
      config.used === true ? 0 : Object.values(asDict(config.servers)).reduce<number>((sum, count) => sum + num(count), 0),
    usedConfigBackup:
      config.used === true
        ? {
            name: str(config.name),
            serverId: str(config.server_id),
            serverName: strOrNull(config.server_name),
            createdAt: strOrNull(config.created_at),
          }
        : null,
    jobDefinitionsAt: definitions.used === true ? strOrNull(definitions.created_at) : null,
    gfsRestored: num(states.gfs),
    binRestored: num(states.recycle_bin),
    repositorySettings: texts(raw.repository_settings),
    inventoryBackups:
      raw.inventory_backups && typeof raw.inventory_backups === "object"
        ? {
            inventories: num(inventoryBackups.inventories),
            used: num(inventoryBackups.used),
            problems: texts(inventoryBackups.problems),
          }
        : null,
  };
}

const REBUILD_POLL_MS = 1500;

/**
 * `POST /repositories/{id}/rebuild`. A dry run answers its report at once. A
 * rebuild runs as a session, which is polled until it ends, so a large
 * repository does not hold one request open for its whole run.
 */
export async function rebuildRepository(id: string, input: RebuildRequest): Promise<RebuildReport> {
  const body: Dict = { dry_run: input.dryRun, wait: input.dryRun };
  if (input.configBackupPassword) {
    body.config_backup_password = input.configBackupPassword;
    Object.assign(body, configBackupFields("config_backup", input.configBackup));
  }
  if (input.adoptServerId) body.adopt_server_id = input.adoptServerId;
  const res = asDict(
    await request<Dict>(`/repositories/${id}/rebuild`, { method: "POST", body: JSON.stringify(body) }),
  );
  if (input.dryRun) return mapRebuildReport(res);
  const sessionId = str(res.session_id);
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, REBUILD_POLL_MS));
    const session = asDict(await request<Dict>(`/sessions/${sessionId}`, { background: true }));
    const state = str(session.state);
    if (state === "failed" || state === "stopped") {
      throw new ApiError(500, { error: { code: "rebuild_failed", message: str(session.message) } });
    }
    if (session.rebuild && state !== "running" && state !== "queued") return mapRebuildReport(asDict(session.rebuild));
  }
}

/** `POST /backups/{id}/keys`: try keys on a chain's restore points that have none. */
export async function addBackupKeys(backupId: string, keys: string[]): Promise<KeyReport> {
  const res = asDict(
    await request<Dict>(`/backups/${encodeURIComponent(backupId)}/keys`, {
      method: "POST",
      body: JSON.stringify({ encryption_keys: keys }),
    }),
  );
  return {
    restorePoints: num(res.restore_points),
    alreadyKeyed: num(res.already_keyed),
    keyed: num(res.keyed_count),
    unmatched: num(res.unmatched_count),
    unreadable: num(res.errors_count),
  };
}

/**
 * Validate a repository that already exists — `POST /repositories/{id}/verify`.
 *
 * The whole repository, not just its lock: reachability, then (for S3 with
 * Object Lock on) that the bucket still supports the configured mode and
 * period, then a block-consistency pass over the backups it holds. This is
 * what "Repository validation results are displayed to the user" reads from.
 */
export async function verifyRepository(id: string): Promise<RepositoryValidationResult> {
  const res = asDict(await request<Dict>(`/repositories/${id}/verify`, { method: "POST", body: "{}" }));
  return {
    ok: str(res.status) === "success",
    message: str(res.message) || (str(res.status) === "success" ? "Repository verified" : "Repository check failed"),
    checks: mapChecks(res.checks),
    manifests: mapManifestOutcome(res),
    warnings: strList(res.warnings),
  };
}

/**
 * Validate just the Object Lock configuration of an existing repository —
 * `POST /repositories/{id}/verify-immutability`.
 *
 * A stricter question than `verifyRepository` asks: this one WRITES a probe
 * object under the configured retention, reads its lock back and tries to
 * delete it, so it answers "will this bucket really hold a backup immutable"
 * rather than "does its configuration look right". It also returns the effect
 * report, which is where the console gets its account of what the current
 * setting does and does not cover.
 */
export async function verifyRepositoryImmutability(id: string): Promise<RepositoryValidationResult> {
  const res = asDict(
    await request<Dict>(`/repositories/${id}/verify-immutability`, { method: "POST", body: "{}" }),
  );
  return {
    ok: str(res.status) === "success",
    message:
      str(res.message) ||
      (str(res.status) === "success" ? "Immutability verified" : "Immutability check failed"),
    checks: mapChecks(res.checks),
    immutabilityEffect: mapImmutabilityEffect(res.immutability_effect),
  };
}

/**
 * Put the backups ALREADY stored in a repository under its current Object Lock
 * setting — `POST /repositories/{id}/apply-immutability`.
 *
 * This is the answer to "a repository containing existing backups without
 * immutability can be configured for immutability": changing the setting only
 * governs what is written after it, so without this the existing points stay
 * deletable forever. The lock it writes runs from NOW, not from each point's
 * own creation time.
 */
export async function applyRepositoryImmutability(id: string): Promise<ApplyImmutabilityResult> {
  const res = asDict(
    await request<Dict>(`/repositories/${id}/apply-immutability`, { method: "POST", body: "{}" }),
  );
  const days = Array.isArray(res.actual_retention_days) ? res.actual_retention_days : [];
  return {
    ok: str(res.status) === "success",
    message: str(res.message),
    immutability: mapImmutability(res.immutability) ?? { mode: "none", retentionDays: 0 },
    restorePointCount: num(res.restore_point_count),
    updatedRestorePoints: num(res.updated_restore_points),
    failedRestorePoints: num(res.failed_restore_points),
    actualRetentionDays: days.map((d) => num(d)).filter((d) => d > 0),
  };
}

export async function setRepositoryMaintenance(_id: string, _maintenance: boolean): Promise<Repository> {
  throw new ApiError(501, { error: "Repository maintenance mode is not available yet" });
}

/* ====================================================================== */
/* Mutations — alerts / threats / replication (WIP stubs)                  */
/* ====================================================================== */

export const markAlertRead = async (_id: string): Promise<void> => undefined;
export const markAllAlertsRead = async (): Promise<void> => undefined;
export const setThreatStatus = async (_id: string, _status: Threat["status"]): Promise<Threat> => {
  throw new ApiError(501, { error: "Threat management is not available yet" });
};
export const failoverReplica = async (_id: string, _planned: boolean, _pointId?: string): Promise<{ ok: true }> => {
  throw new ApiError(501, { error: "Replication is not available yet" });
};
export const failbackReplica = async (_id: string): Promise<{ ok: true }> => {
  throw new ApiError(501, { error: "Replication is not available yet" });
};
export const undoFailover = async (_id: string): Promise<{ ok: true }> => {
  throw new ApiError(501, { error: "Replication is not available yet" });
};

/* ====================================================================== */
/* Appliance settings / system ops (WIP stubs — no orchestrator support)   */
/* ====================================================================== */

const EMPTY_SETTINGS: ApplianceSettings = {
  general: {
    applianceName: "AltaStor",
    hostname: "altastor",
    organization: "",
    contactEmail: "",
    timezone: "UTC",
    timeFormat: "24h",
    dateFormat: "iso",
  },
  notifications: {
    email: {
      enabled: false,
      smtpHost: "",
      smtpPort: 587,
      encryption: "starttls",
      username: "",
      fromAddress: "",
      recipients: [],
    },
    webhooks: [],
    events: {
      jobFailure: true,
      jobSuccess: false,
      capacityWarning: true,
      restoreCompleted: true,
    },
  },
  security: {
    mfaRequired: false,
    passwordMinLength: 12,
    auditRetentionDays: 90,
    autoLockThreatResponse: false,
  },
  storageDefaults: {
    compression: "optimal",
    dedup: true,
    gcSchedule: "daily",
    capacityWarnPct: 80,
    capacityCriticalPct: 92,
    archiveTierEnabled: false,
    archiveAfterDays: 30,
    globalThrottleMBps: 0,
  },
  network: { ipMode: "dhcp", address: "", gateway: "", dns: [], ntpServers: [], proxyUrl: "", managementPort: 443 },
  updates: { channel: "stable", autoCheck: true, autoInstall: false, maintenanceWindow: "02:00-04:00" },
  users: [],
  apiTokens: [],
};

/**
 * True while `getSettings`/`putSettings` below are stand-ins rather than real
 * calls — there is no settings endpoint on the orchestrator yet.
 *
 * This exists so the console can *say so*. Without it the two stubs are
 * indistinguishable from a working round trip: `getSettings` resolves, the
 * store records `syncStatus: "synced"`, and the page presents the constant
 * below as this appliance's configuration — an organization name, an SMTP
 * relay, a management port. `putSettings` then echoes its argument, so every
 * Save reports success and nothing leaves the browser; a reload silently
 * restores the constant. Flip this to `false` in the same commit that wires
 * the real endpoints and every notice keyed off it disappears.
 */
// Annotated `boolean` rather than left to infer the literal `true`: consumers
// branch on it, and a literal type makes the not-yet-live half of every branch
// look like dead code to the compiler.
export const SETTINGS_ARE_LOCAL_ONLY: boolean = true;

export const getSettings = async (): Promise<ApplianceSettings> => EMPTY_SETTINGS;
export const putSettings = async (settings: ApplianceSettings): Promise<ApplianceSettings> => settings;

/**
 * True while the appliance has no notification delivery at all — no relay, no
 * webhook dispatch, nothing that turns a stored preference into a message.
 * `testNotification` below refuses for exactly this reason.
 *
 * This exists so the Notifications section can *say so*. The per-event
 * switches read as a subscription — flip "Job failure" on and you have been
 * told a failure will reach you — when in truth the choice is only recorded.
 * Flip this to `false` in the same commit that wires real delivery and every
 * notice keyed off it disappears.
 */
export const NOTIFICATIONS_ARE_NOT_DELIVERED = true;

export interface TestNotificationResult {
  channel: "email" | "webhook";
  ok: boolean;
  detail: string;
  status?: number;
}
export const testNotification = async (
  channel: "email" | "webhook",
  _webhookId?: string,
): Promise<TestNotificationResult> => ({
  channel,
  ok: false,
  detail: "Notifications are not available yet",
});

export interface UpdateCheckResult {
  current: string;
  latest: string | null;
  upToDate: boolean;
  source: string;
  checkedAt: string;
  note?: string;
}
export async function checkForUpdates(read?: ReadOptions): Promise<UpdateCheckResult> {
  const v = asDict(await request<Dict>("/system/version", read).catch(() => ({})));
  return {
    current: str(v.version) || "4.1.0",
    latest: null,
    upToDate: true,
    source: "orchestrator",
    checkedAt: new Date().toISOString(),
    note: "Update checks are not available yet",
  };
}
export const restartControlPlane = async (): Promise<{ ok: boolean; detail: string }> => ({
  ok: false,
  detail: "Not available yet",
});
export const resetAppliance = async (): Promise<{ status: string }> => ({ status: "unavailable" });
export async function getSupportBundle(): Promise<{ blob: Blob; filename: string }> {
  const res = asDict(await request<Dict>("/system/support-bundle", { method: "POST", body: "{}" }));
  const archiveBase64 = str(res.archive_base64);
  if (!archiveBase64) {
    throw new ApiError(502, { error: "The backup server returned an empty support bundle" });
  }
  const binary = atob(archiveBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return {
    blob: new Blob([bytes], { type: "application/zip" }),
    filename: `support-bundle-${fileStamp()}.zip`,
  };
}

/**
 * A password-encrypted copy of the appliance's catalog and configuration
 * (`POST /system/catalog-snapshot`).
 *
 * This is the console's key-escrow path. Job records and restore points carry
 * their encryption keys, and the snapshot carries the records — so an archive
 * taken today can hand the keys back after the appliance and its database are
 * gone, which is exactly the recovery the keys' normal home cannot survive.
 * The appliance never returns a bare key, and this does not either: the keys
 * are inside an archive only `password` opens.
 *
 * The password minimum matches the appliance's own (`MIN_PASSWORD_LENGTH`) —
 * it is all that protects the credentials in the archive.
 */
export async function exportCatalogSnapshot(
  password: string,
): Promise<{ blob: Blob; filename: string; counts: Record<string, number> }> {
  const res = asDict(
    await request<Dict>("/system/catalog-snapshot", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  );
  const archiveBase64 = str(res.archive_base64);
  if (!archiveBase64) {
    throw new ApiError(502, { error: "The backup server returned an empty catalog export" });
  }
  const binary = atob(archiveBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return {
    blob: new Blob([bytes], { type: "application/octet-stream" }),
    filename: `altastor-catalog-${fileStamp()}.abrsnap`,
    counts: mapCounts(asDict(res.manifest).counts),
  };
}

/** Records by table. */
function mapCounts(raw: unknown): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [table, value] of Object.entries(asDict(raw))) counts[table] = num(value, 0);
  return counts;
}

/**
 * The same export, stored in a repository (`POST /system/catalog-snapshot` with
 * `repo_id`) as a configuration backup of this server. The newest 14 made by
 * hand are kept, each under the repository's Object Lock when it has one.
 */
export async function storeConfigBackup(repositoryId: string, password: string): Promise<StoredConfigBackup> {
  const res = asDict(
    await request<Dict>("/system/catalog-snapshot", {
      method: "POST",
      body: JSON.stringify({ password, repo_id: repositoryId }),
    }),
  );
  const stored = asDict(res.config_backup);
  const lock = stored.object_lock ? asDict(stored.object_lock) : null;
  return {
    repositoryId: str(stored.repository_id) || repositoryId,
    repositoryName: str(stored.repository_name),
    name: str(stored.name),
    location: str(stored.location),
    earlierKept: num(stored.earlier_kept),
    removed: strList(stored.removed),
    held: strList(stored.held),
    createdAt: strOrNull(stored.created_at),
    sizeBytes: num(stored.size_bytes),
    objectLock: lock && {
      mode: str(lock.mode),
      retentionDays: num(lock.retention_days),
      heldUntil: strOrNull(lock.held_until),
    },
    counts: mapCounts(asDict(res.manifest).counts),
  };
}

/* ------------------------ inventory backups (ABR-813) ------------------------ */

const inventoryBackupPath = (ref: InventoryBackupRef, action: string) =>
  `/inventory-backups/${encodeURIComponent(ref.repositoryId)}/${encodeURIComponent(ref.name)}/${action}`;

/** The body of a request that opens a backup. Without a password the server
 *  tries those of its own jobs of the inventory. */
const openBody = (password: string | null, extra: Dict = {}): string =>
  JSON.stringify({ ...(password ? { password } : {}), ...extra });

const openedWith = (value: unknown): InventoryBackupOpenedWith | null => {
  const text = str(value);
  return text === "password" || text === "recovery_key" || text === "job_password" ? text : null;
};

function mapInventoryBackup(raw: Dict): InventoryBackup {
  const sizes = asDict(raw.sizes);
  const counts = asDict(raw.counts);
  return {
    repositoryId: str(raw.repository_id),
    repositoryName: strOrNull(raw.repository_name),
    name: str(raw.name),
    location: strOrNull(raw.location),
    inventoryId: str(raw.inventory_id),
    inventoryName: strOrNull(raw.inventory_name),
    catalogInventoryName: strOrNull(raw.catalog_inventory_name),
    inventoryInCatalog: raw.inventory_in_catalog === true,
    createdAt: str(raw.created_at),
    platform: strOrNull(raw.platform),
    platformVersion: strOrNull(raw.platform_version),
    productVersion: strOrNull(raw.product_version),
    serverId: strOrNull(raw.server_id),
    thisServer: raw.this_server === true,
    clusterName: strOrNull(raw.cluster_name),
    nodeNames: strList(raw.node_names),
    parts: strList(raw.parts),
    counts: Object.fromEntries(
      Object.entries(counts).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
    ),
    contentBytes: num(sizes.content_bytes),
    archiveBytes: num(sizes.archive_bytes),
    partial: raw.partial === true,
    opensWith: strList(raw.opens_with),
    error: strOrNull(raw.error),
  };
}

/** The inventory backups of one inventory, or in one repository, newest first
 *  (`GET /inventory-backups`). */
export async function listInventoryBackups(
  filter: { inventoryId?: string; repositoryId?: string },
  read?: ReadOptions,
): Promise<InventoryBackupList> {
  const query = new URLSearchParams();
  if (filter.inventoryId) query.set("inventory_id", filter.inventoryId);
  if (filter.repositoryId) query.set("repo_id", filter.repositoryId);
  const res = asDict(await request<Dict>(`/inventory-backups?${query.toString()}`, read));
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  return {
    items: list(res.items).map(mapInventoryBackup),
    repositories: list(res.repositories).map((r) => ({
      id: str(r.id),
      name: strOrNull(r.name),
      ok: str(r.status, "ok") === "ok",
      backups: num(r.backups),
      error: strOrNull(r.error),
    })),
  };
}

/** Opens a backup and checks every file against its manifest, and the
 *  platform's own parts with the platform's own check. */
export async function verifyInventoryBackup(ref: InventoryBackupRef, password: string | null): Promise<InventoryBackupCheck> {
  const res = asDict(await request<Dict>(inventoryBackupPath(ref, "verify"), { method: "POST", body: openBody(password) }));
  const result = str(res.result);
  return {
    result: result === "problems" || result === "damaged" ? result : "ok",
    problems: strList(res.problems),
    openedWith: openedWith(res.opened_with),
    files: num(res.files),
    links: num(res.links),
    bytes: num(res.bytes),
    partial: res.partial === true,
    warnings: strList(res.warnings),
  };
}

/** Opens a backup and lists its members. */
export async function listInventoryBackupFiles(ref: InventoryBackupRef, password: string | null): Promise<InventoryBackupFiles> {
  const res = asDict(await request<Dict>(inventoryBackupPath(ref, "files"), { method: "POST", body: openBody(password) }));
  return {
    openedWith: openedWith(res.opened_with),
    manifest: asDict(res.manifest),
    items: (Array.isArray(res.items) ? res.items.map(asDict) : []).map(
      (item): InventoryBackupMember => ({
        path: str(item.path),
        type: str(item.type) === "link" ? "link" : "file",
        size: num(item.size),
        link: strOrNull(item.link),
        mode: numOrNull(item.mode),
        uid: numOrNull(item.uid),
        gid: numOrNull(item.gid),
        mtime: numOrNull(item.mtime),
        how: strOrNull(item.how),
        secret: item.secret === true,
      }),
    ),
  };
}

/** The members of a backup, all or those under `paths`, as a tar.gz in clear. */
export async function extractInventoryBackup(
  ref: InventoryBackupRef,
  password: string | null,
  paths?: string[],
): Promise<{ filename: string; blob: Blob }> {
  return requestFile(
    inventoryBackupPath(ref, "extract"),
    { method: "POST", body: openBody(password, paths?.length ? { paths } : {}) },
    `${ref.name}.tar.gz`,
  );
}

/** Compares a backup with another, by default the one before it in the same
 *  repository, from the older to the newer; all members, or those under `paths`. */
export async function diffInventoryBackup(
  ref: InventoryBackupRef,
  password: string | null,
  other?: { name: string; repositoryId: string; password?: string | null },
  paths?: string[],
): Promise<InventoryBackupDiff> {
  const extra: Dict = paths?.length ? { paths } : {};
  if (other) {
    extra.other = other.name;
    if (other.repositoryId !== ref.repositoryId) extra.other_repository_id = other.repositoryId;
    if (other.password) extra.other_password = other.password;
  }
  const res = asDict(await request<Dict>(inventoryBackupPath(ref, "diff"), { method: "POST", body: openBody(password, extra) }));
  const side = (value: unknown) => {
    const raw = asDict(value);
    return {
      repositoryId: str(raw.repository_id),
      repositoryName: strOrNull(raw.repository_name),
      name: str(raw.name),
      createdAt: strOrNull(raw.created_at),
    };
  };
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  const pair = <T,>(from: unknown, to: unknown, is: (v: unknown) => v is T): [T, T] | null =>
    is(from) && is(to) ? [from, to] : null;
  const isNum = (v: unknown): v is number => typeof v === "number";
  const isStr = (v: unknown): v is string => typeof v === "string";
  return {
    from: side(res.from),
    to: side(res.to),
    added: list(res.added).map((m) => ({ path: str(m.path), secret: m.secret === true })),
    removed: list(res.removed).map((m) => ({ path: str(m.path), secret: m.secret === true })),
    changed: list(res.changed).map(
      (m): InventoryBackupChange => ({
        path: str(m.path),
        what: strList(m.what),
        secret: m.secret === true,
        sizes: pair(m.size_from, m.size_to, isNum),
        links: pair(m.link_from, m.link_to, isStr),
        modes: pair(m.mode_from, m.mode_to, isStr),
        owners: pair(m.owner_from, m.owner_to, isStr),
        eachRun: m.each_run === true,
        diff: strListOrNull(m.diff),
        diffNote: strOrNull(m.diff_note),
      }),
    ),
    unchanged: num(res.unchanged),
  };
}

/** The restore guide for one failure, written from the backup. */
export async function inventoryBackupGuide(
  ref: InventoryBackupRef,
  password: string | null,
  ask: InventoryBackupGuideRequest,
): Promise<InventoryBackupGuide> {
  const extra: Dict = { failure: ask.failure };
  if (ask.node) extra.node = ask.node;
  if (ask.path) extra.path = ask.path;
  const res = asDict(await request<Dict>(inventoryBackupPath(ref, "guide"), { method: "POST", body: openBody(password, extra) }));
  const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.map(asDict) : []);
  return {
    openedWith: openedWith(res.opened_with),
    failure: str(res.failure, ask.failure),
    title: str(res.title),
    summary: strList(res.summary),
    facts: list(res.facts).map((group) => ({
      title: str(group.title),
      facts: list(group.facts).map((fact) => ({ label: str(fact.label), value: str(fact.value) })),
    })),
    warnings: strList(res.warnings),
    steps: list(res.steps).map((step) => ({
      title: str(step.title),
      where: strOrNull(step.where),
      text: strList(step.text),
      commands: strList(step.commands),
    })),
    failures: list(res.failures).map((failure) => ({
      id: str(failure.id),
      title: str(failure.title),
      needs: strList(failure.needs),
      optional: strList(failure.optional),
    })),
    text: str(res.text),
  };
}

/** The configuration backups a repository holds, of every server that wrote
 *  some, as they read without their password (`GET /system/config-backups`). */
export async function listConfigBackups(repositoryId: string, read?: ReadOptions): Promise<RepositoryConfigBackups> {
  const res = asDict(
    await request<Dict>(`/system/config-backups?repo_id=${encodeURIComponent(repositoryId)}`, read),
  );
  return {
    repositoryId,
    servers: (Array.isArray(res.servers) ? res.servers.map(asDict) : []).map((server) => ({
      serverId: str(server.server_id),
      serverName: strOrNull(server.server_name),
      thisServer: server.this_server === true,
      count: num(server.count),
      newestAt: strOrNull(server.newest_at),
    })),
    copies: (Array.isArray(res.copies) ? res.copies.map(asDict) : []).map(
      (copy): ConfigBackupCopy => ({
        name: str(copy.name),
        copy: copy.copy === "current" || copy.copy === "previous" ? copy.copy : null,
        error: strOrNull(copy.error),
        createdAt: strOrNull(copy.created_at),
        serverId: str(copy.server_id),
        serverName: strOrNull(copy.server_name),
        thisServer: copy.this_server === true,
        jobId: strOrNull(copy.job_id),
        jobName: strOrNull(copy.job_name),
        productVersion: strOrNull(copy.product_version),
        counts: mapCounts(copy.counts),
        sizeBytes: num(copy.size_bytes),
      }),
    ),
  };
}

/** A chosen configuration backup on the wire: its name in the field the
 *  request has for it, and always its server, since the backup of another
 *  server is refused without. None chosen means this server's newest. */
function configBackupFields(field: "which" | "config_backup", choice: ConfigBackupChoice | null | undefined): Dict {
  return choice ? { [field]: choice.name, from_server: choice.serverId } : { [field]: "current" };
}

/** A file's bytes as base64, without holding a second binary-string copy. */
function fileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read"));
    reader.readAsDataURL(file);
  });
}

/**
 * Bring an archive from `exportCatalogSnapshot` back into this appliance's
 * catalog (`POST /system/catalog-restore`, the same as `abr system import`):
 * the other half of key escrow. The archive's records are written over the
 * ones with the same ID and the rest are kept; an account with the same name
 * but another ID is replaced. Refused with `wrong_password`, `invalid_export`
 * or `incompatible_export`.
 */
export async function importCatalogSnapshot(file: Blob, password: string): Promise<CatalogImportResult> {
  return restoreCatalog({ password, archive_base64: await fileAsBase64(file) });
}

/** The same import, of a configuration backup a repository holds. */
export async function restoreConfigBackup(
  repositoryId: string,
  password: string,
  choice: ConfigBackupChoice | null,
): Promise<CatalogImportResult> {
  return restoreCatalog({ password, repo_id: repositoryId, ...configBackupFields("which", choice) });
}

async function restoreCatalog(body: Dict): Promise<CatalogImportResult> {
  const res = asDict(await request<Dict>("/system/catalog-restore", { method: "POST", body: JSON.stringify(body) }));
  const configuration: Record<string, string> = {};
  for (const [key, value] of Object.entries(asDict(res.configuration))) configuration[key] = str(value);
  const manifest = asDict(res.manifest);
  return {
    restored: mapCounts(res.restored),
    replacedUsers: strList(res.replaced_users),
    configuration,
    exportedAt: strOrNull(manifest.exported_at),
    productVersion: strOrNull(manifest.product_version),
    readThroughReplacedBy: strOrNull(asDict(res.config_backup).read_through_repository_replaced_by),
  };
}

export interface AuditQuery {
  category?: string;
  severity?: string;
  actor?: string;
  limit?: number;
}

/* ---- Setup / provisioning (WIP: no first-boot flow on this backend) ---- */

export interface ApplianceServiceInfo {
  name: string;
  status: "running" | "degraded" | "stopped";
  pid: number;
  uptimeSec: number;
}
export interface ApplianceInfo {
  hostname: string;
  version: string;
  /** From the appliance image, or from packages on a host. */
  installation: "appliance" | "package";
  os: string;
  kernel: string;
  mgmtIp: string;
  uptimeSec: number;
  cpuCores: number;
  memoryGB: number;
  cpuUsagePct: number;
  memUsagePct: number;
  services: ApplianceServiceInfo[];
  ntpSynced: boolean;
}
export type ProvisioningStage =
  | "unconfigured"
  | "network"
  | "storage-layout"
  | "pool"
  | "repository"
  | "hypervisors"
  | "policies"
  | "complete";
export interface ProvisioningStatus {
  stage: ProvisioningStage;
  completedStages: ProvisioningStage[];
  manifestApplied: boolean;
  progress: number;
  startedAt: string | null;
  finishedAt: string | null;
  log: LogLine[];
}
export type DiskMedia = "nvme" | "ssd" | "hdd";
export type DiskStatus = "healthy" | "failing" | "failed" | "spare" | "unassigned";
export interface PhysicalDisk {
  id: string;
  slot: string;
  model: string;
  serial: string;
  media: DiskMedia;
  capacityGB: number;
  status: DiskStatus;
  arrayId: string | null;
  temperatureC: number;
  powerOnHours: number;
  smartErrors: number;
}
export type RaidLevel = "raid1" | "raid5" | "raid6" | "raid10";
export interface ManifestArraySpec {
  name: string;
  level: RaidLevel;
  media: DiskMedia;
  diskCount: number;
  spares: number;
}
export interface ApplianceManifest {
  hostname: string;
  network: { mode: "dhcp" } | { mode: "static"; address: string; gateway: string; dns: string[] };
  storage: { layout: "auto" | ManifestArraySpec[] };
  repository: {
    name: string;
    encryption: boolean;
  };
  hypervisors: Array<{ type: EnvironmentType; endpoint: string; username: string; credentialRef: string }>;
  defaultPolicy: { scheduleAt: string; keepPoints: number; tag?: string } | null;
}

function mapSystemClock(res: Dict): SystemClockStatus {
  return {
    blocked: res.blocked === true,
    serverTime: str(res.server_time),
    lastKnownAt: str(res.last_known_at) || null,
    detectedAt: str(res.detected_at) || null,
    lastTrustedAt: str(res.last_trusted_at) || null,
    jumpSeconds: num(res.jump_seconds),
    source: str(res.source) || null,
    thresholdHours: num(res.threshold_hours),
    confirmedAt: str(res.confirmed_at) || null,
    confirmedBy: str(res.confirmed_by) || null,
    message: str(res.message) || null,
    timezone: strOrNull(res.timezone),
  };
}

export async function getSystemClock(read?: ReadOptions): Promise<SystemClockStatus> {
  return mapSystemClock(asDict(await request<Dict>("/system/clock", read)));
}

export async function confirmSystemClock(): Promise<SystemClockStatus> {
  return mapSystemClock(asDict(await request<Dict>("/system/clock/confirm", { method: "POST" })));
}

export async function getSystemInfo(): Promise<ApplianceInfo> {
  const res = asDict(await request<Dict>("/system/info"));
  return {
    hostname: str(res.hostname),
    version: str(res.version) || "4.1.0",
    installation: str(res.installation) === "appliance" ? "appliance" : "package",
    os: str(res.os),
    kernel: str(res.kernel),
    mgmtIp: "",
    uptimeSec: num(res.uptime_sec),
    cpuCores: num(res.cpu_cores),
    memoryGB: num(res.memory_gb),
    cpuUsagePct: 0,
    memUsagePct: 0,
    services: [],
    ntpSynced: true,
  };
}

/* ---------------------------- HTTPS certificate --------------------------- */

/** Something about the served certificate a browser would object to. `code`
 *  is what the console translates; `message` is the appliance's own English
 *  wording, the fallback for a code this build doesn't know. */
export interface TlsCertificateWarning {
  code: string;
  message: string;
  daysRemaining?: number;
  applianceNames?: string[];
}

/** The certificate the console and REST API are served over HTTPS with
 *  (`GET /system/tls-certificate`). */
export interface TlsCertificate {
  /** "generated": the appliance's own self-signed certificate, renewed
   *  automatically. "administrator": installed by an administrator (or placed
   *  over the certificate files by hand) and never renewed or replaced. */
  source: "generated" | "administrator";
  autoRenew: boolean;
  subject: string;
  commonName: string | null;
  issuer: string;
  issuerCommonName: string | null;
  selfSigned: boolean;
  dnsNames: string[];
  ipAddresses: string[];
  serialNumber: string;
  fingerprintSha256: string;
  keyType: string;
  notBefore: string;
  notAfter: string;
  daysRemaining: number;
  expired: boolean;
  /** Certificates in the served file: the server certificate plus intermediates. */
  chainLength: number;
  installedAt: string | null;
  installedBy: string | null;
  /** The server can swap certificates without a restart. False only when the
   *  API runs without its HTTPS entry point (dev setups). */
  liveReload: boolean;
  /** Set on install/revert: the new certificate is already being served. */
  reloaded?: boolean;
  warnings: TlsCertificateWarning[];
}

export interface TlsCertificateInput {
  certificate: string;
  privateKey: string;
  passphrase?: string;
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function mapTlsCertificate(raw: unknown): TlsCertificate {
  const r = asDict(raw);
  return {
    source: r.source === "administrator" ? "administrator" : "generated",
    autoRenew: Boolean(r.auto_renew),
    subject: str(r.subject),
    commonName: strOrNull(r.common_name),
    issuer: str(r.issuer),
    issuerCommonName: strOrNull(r.issuer_common_name),
    selfSigned: Boolean(r.self_signed),
    dnsNames: strList(r.dns_names),
    ipAddresses: strList(r.ip_addresses),
    serialNumber: str(r.serial_number),
    fingerprintSha256: str(r.fingerprint_sha256),
    keyType: str(r.key_type),
    notBefore: str(r.not_before),
    notAfter: str(r.not_after),
    daysRemaining: num(r.days_remaining),
    expired: Boolean(r.expired),
    chainLength: num(r.chain_length, 1),
    installedAt: strOrNull(r.installed_at),
    installedBy: strOrNull(r.installed_by),
    liveReload: Boolean(r.live_reload),
    reloaded: typeof r.reloaded === "boolean" ? r.reloaded : undefined,
    warnings: (Array.isArray(r.warnings) ? r.warnings : []).map((w) => {
      const d = asDict(w);
      return {
        code: str(d.code),
        message: str(d.message),
        daysRemaining: typeof d.days_remaining === "number" ? d.days_remaining : undefined,
        applianceNames: Array.isArray(d.appliance_names) ? strList(d.appliance_names) : undefined,
      };
    }),
  };
}

export async function getTlsCertificate(): Promise<TlsCertificate> {
  return mapTlsCertificate(await request<Dict>("/system/tls-certificate"));
}

/** Replace the served certificate. A 422 names the offending input in
 *  `error.details.field` ("certificate" | "private_key" | "passphrase"). */
export async function installTlsCertificate(input: TlsCertificateInput): Promise<TlsCertificate> {
  const body: Dict = { certificate: input.certificate, private_key: input.privateKey };
  if (input.passphrase) body.passphrase = input.passphrase;
  return mapTlsCertificate(
    await request<Dict>("/system/tls-certificate", { method: "PUT", body: JSON.stringify(body) }),
  );
}

/** Drop the administrator's certificate; the appliance generates a self-signed one. */
export async function revertTlsCertificate(): Promise<TlsCertificate> {
  return mapTlsCertificate(await request<Dict>("/system/tls-certificate", { method: "DELETE" }));
}

/** The input field a certificate install was refused over, when the appliance said. */
export function tlsCertificateErrorField(err: unknown): "certificate" | "privateKey" | "passphrase" | null {
  if (!(err instanceof ApiError)) return null;
  const details = asDict(asDict(asDict(err.body).error).details);
  switch (details.field) {
    case "certificate":
      return "certificate";
    case "private_key":
      return "privateKey";
    case "passphrase":
      return "passphrase";
    default:
      return null;
  }
}

// The console is already provisioned against a running orchestrator, so the
// setup wizard never engages (stage is always "complete").
export const getProvisioning = async (): Promise<ProvisioningStatus> => ({
  stage: "complete",
  completedStages: ["network", "storage-layout", "pool", "repository", "hypervisors", "policies", "complete"],
  manifestApplied: true,
  progress: 100,
  startedAt: null,
  finishedAt: null,
  log: [],
});
export const getProvisionPlan = async (): Promise<{ layout: ManifestArraySpec[]; notes?: string[] }> => ({ layout: [] });
export const applyProvisioning = async (_manifest: ApplianceManifest): Promise<{ status: string }> => ({
  status: "complete",
});
export const listStorageDisks = async (): Promise<PhysicalDisk[]> => [];

/** Re-scan a vSphere inventory (maps to the orchestrator's rescan). */
export async function refreshEnvironment(
  envId: string,
): Promise<{ status: string; added: number; removed: number; total: number }> {
  const res = asDict(await request<Dict>(`/inventories/${envId}/rescan`, { method: "POST", body: "{}" }));
  const discovery = asDict(res.discovery);
  return { status: "ok", added: 0, removed: 0, total: num(discovery.vm_count) };
}

/**
 * One cheap request whose only job is to answer "is an appliance there, and is
 * its API version compatible with this console".
 *
 * Used on the sign-in screen, where there is no session and so no data the
 * console is allowed to fetch: a form that no server would answer is not shown.
 *
 * A 401 is a SUCCESSFUL probe: the appliance answered, it just doesn't know
 * this caller. `checkApiVersion` reads the version header off that same 401
 * response, so an incompatible build is still caught here and rethrown.
 */
export async function probeAppliance(): Promise<void> {
  try {
    await request<Dict>("/system/version");
  } catch (err) {
    // A version mismatch is raised as an ApiError too, and it is the one kind
    // the caller must NOT read as a clean probe — the console and the appliance
    // cannot work together, which is a standing condition, not a 401.
    if (err instanceof ApiError && !isVersionMismatchError(err)) return;
    throw err; // incompatible, or network/DNS/TLS — nothing usable is listening
  }
}

/* ====================================================================== */
/* Live events → polling (no SSE on this backend)                          */
/* ====================================================================== */
/* E-mail notifications (Settings -> Notifications)                        */
/* ====================================================================== */

export type SmtpSecurity = "starttls" | "ssl" | "none";
export type SmtpAuth = "password" | "none";

export interface EmailSmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  verifyTls: boolean;
  auth: SmtpAuth;
  username: string;
  passwordSet: boolean;
  timeoutSeconds: number;
}

export interface NotificationEventSetting {
  id: string;
  name: string;
  description: string;
  default: boolean;
  enabled: boolean;
}

export interface EmailDeliveryError {
  code: string;
  message: string;
  stage: string;
}

export interface EmailDelivery {
  id: string;
  event: string;
  subject: string;
  recipients: string[];
  queuedAt: string | null;
  sentAt: string | null;
  status: "queued" | "retrying" | "sent" | "failed" | "cancelled";
  attempts: number;
  nextAttemptAt: string | null;
  refused: string[];
  error: EmailDeliveryError | null;
}

export interface EmailNotificationState {
  enabled: boolean;
  smtp: EmailSmtpSettings;
  sender: { address: string; name: string };
  recipients: string[];
  repositorySpaceThresholdPercent: number;
  updatedAt: string | null;
  updatedBy: string | null;
  events: NotificationEventSetting[];
  deliveries: EmailDelivery[];
}

/** A change to the settings. A secret left undefined keeps the stored one;
 *  an empty string clears it. */
export interface EmailNotificationPatch {
  enabled?: boolean;
  smtp?: Partial<Omit<EmailSmtpSettings, "passwordSet">> & { password?: string };
  sender?: { address?: string; name?: string };
  recipients?: string[];
  events?: Record<string, boolean>;
  repositorySpaceThresholdPercent?: number;
}

function mapNotificationEvent(e: Dict): NotificationEventSetting {
  return {
    id: str(e.id),
    name: str(e.name),
    description: str(e.description),
    default: e.default === true,
    enabled: e.enabled === true,
  };
}

function mapEmailState(res: Dict): EmailNotificationState {
  const smtp = asDict(res.smtp);
  const sender = asDict(res.sender);
  return {
    enabled: res.enabled === true,
    smtp: {
      host: str(smtp.host),
      port: num(smtp.port, 587),
      security: (["starttls", "ssl", "none"].includes(str(smtp.security)) ? str(smtp.security) : "starttls") as SmtpSecurity,
      verifyTls: smtp.verify_tls !== false,
      auth: (str(smtp.auth) === "none" ? "none" : "password") as SmtpAuth,
      username: str(smtp.username),
      passwordSet: smtp.password_set === true,
      timeoutSeconds: num(smtp.timeout_seconds, 30),
    },
    sender: { address: str(sender.address), name: str(sender.name) },
    recipients: strList(res.recipients),
    repositorySpaceThresholdPercent: num(res.repository_space_threshold_percent, 85),
    updatedAt: strOrNull(res.updated_at),
    updatedBy: strOrNull(res.updated_by),
    events: (Array.isArray(res.events) ? res.events : []).map((raw) => mapNotificationEvent(asDict(raw))),
    deliveries: (Array.isArray(res.deliveries) ? res.deliveries : []).map((raw) => mapEmailDelivery(asDict(raw))),
  };
}

function mapEmailDelivery(d: Dict): EmailDelivery {
  const error = d.error && typeof d.error === "object" ? asDict(d.error) : null;
  const status = str(d.status);
  return {
    id: str(d.id),
    event: str(d.event),
    subject: str(d.subject),
    recipients: strList(d.recipients),
    queuedAt: strOrNull(d.queued_at),
    sentAt: strOrNull(d.sent_at),
    status: (["queued", "retrying", "sent", "failed", "cancelled"].includes(status) ? status : "queued") as EmailDelivery["status"],
    attempts: num(d.attempts),
    nextAttemptAt: strOrNull(d.next_attempt_at),
    refused: strList(d.refused),
    error: error ? { code: str(error.code), message: str(error.message), stage: str(error.stage) } : null,
  };
}

function emailPatchToWire(p: EmailNotificationPatch): Dict {
  const out: Dict = {};
  if (p.enabled !== undefined) out.enabled = p.enabled;
  if (p.smtp) {
    const { verifyTls, timeoutSeconds, ...rest } = p.smtp;
    const smtp: Dict = { ...rest };
    if (verifyTls !== undefined) smtp.verify_tls = verifyTls;
    if (timeoutSeconds !== undefined) smtp.timeout_seconds = timeoutSeconds;
    out.smtp = smtp;
  }
  if (p.sender) out.sender = p.sender;
  if (p.recipients) out.recipients = p.recipients;
  if (p.events) out.events = p.events;
  if (p.repositorySpaceThresholdPercent !== undefined) {
    out.repository_space_threshold_percent = p.repositorySpaceThresholdPercent;
  }
  return out;
}

export async function getEmailNotifications(): Promise<EmailNotificationState> {
  return mapEmailState(asDict(await request<Dict>("/notifications/email")));
}

/** Saves the change, or rejects with a 422 whose problems
 *  `apiErrorFields` returns by field ("smtp.host", "recipients", ...). */
export async function updateEmailNotifications(patch: EmailNotificationPatch): Promise<EmailNotificationState> {
  return mapEmailState(
    asDict(await request<Dict>("/notifications/email", { method: "PUT", body: JSON.stringify(emailPatchToWire(patch)) })),
  );
}

export interface EmailTestResult {
  recipients: string[];
  refused: string[];
  durationMs: number;
}

/** Sends a test e-mail with the stored settings and `patch` over them (not
 *  saved). A delivery the server did not take rejects with the reason as the
 *  error code (smtp_auth_failed, ...). */
export async function testEmailNotifications(patch?: EmailNotificationPatch, to?: string[]): Promise<EmailTestResult> {
  const body: Dict = {};
  if (patch) body.settings = emailPatchToWire(patch);
  if (to?.length) body.to = to;
  const res = asDict(await request<Dict>("/notifications/email/test", { method: "POST", body: JSON.stringify(body) }));
  return { recipients: strList(res.recipients), refused: strList(res.refused), durationMs: num(res.duration_ms) };
}

/* ---- Messaging platforms (Settings -> Notifications) ---- */

export type MessagingPlatformId = "telegram" | "slack" | "discord" | "ntfy";
export const MESSAGING_PLATFORM_IDS: MessagingPlatformId[] = ["telegram", "slack", "discord", "ntfy"];

/** Apprise, the program the appliance sends messaging notifications through. */
export interface AppriseState {
  available: boolean;
  version: string | null;
}

export interface ChatDelivery {
  id: string;
  event: string;
  subject: string;
  queuedAt: string | null;
  sentAt: string | null;
  status: EmailDelivery["status"];
  attempts: number;
  nextAttemptAt: string | null;
  /** Telegram: the chats it goes to. */
  recipients: string[];
  /** The chats (Telegram) or the webhook that got it. */
  deliveredTo: string[];
  error: EmailDeliveryError | null;
}

export interface MessagingPlatformState {
  id: MessagingPlatformId;
  name: string;
  /** Set up: its settings were saved, and it was not removed since. */
  added: boolean;
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  events: NotificationEventSetting[];
  deliveries: ChatDelivery[];
  /** Telegram. */
  botTokenSet: boolean;
  /** Telegram: the number before the colon of the token, which names the bot. */
  botId: string | null;
  chatIds: string[];
  /** Slack, Discord and ntfy (its topic URL). */
  webhookUrlSet: boolean;
  webhookHost: string | null;
  /** ntfy: an access token for a server with access control. */
  accessTokenSet: boolean;
}

export interface MessagingState {
  apprise: AppriseState;
  platforms: MessagingPlatformState[];
}

/** A change to a platform. A secret left undefined keeps the stored one; an
 *  empty string clears it. */
export interface MessagingPatch {
  enabled?: boolean;
  botToken?: string;
  chatIds?: string[];
  webhookUrl?: string;
  accessToken?: string;
  events?: Record<string, boolean>;
}

function mapChatDelivery(d: Dict): ChatDelivery {
  const delivery = mapEmailDelivery(d);
  return {
    id: delivery.id,
    event: delivery.event,
    subject: delivery.subject,
    queuedAt: delivery.queuedAt,
    sentAt: delivery.sentAt,
    status: delivery.status,
    attempts: delivery.attempts,
    nextAttemptAt: delivery.nextAttemptAt,
    recipients: delivery.recipients,
    deliveredTo: strList(d.delivered_to),
    error: delivery.error,
  };
}

function mapPlatform(res: Dict): MessagingPlatformState {
  return {
    id: str(res.id) as MessagingPlatformId,
    name: str(res.name),
    added: res.added === true,
    enabled: res.enabled === true,
    updatedAt: strOrNull(res.updated_at),
    updatedBy: strOrNull(res.updated_by),
    events: (Array.isArray(res.events) ? res.events : []).map((raw) => mapNotificationEvent(asDict(raw))),
    deliveries: (Array.isArray(res.deliveries) ? res.deliveries : []).map((raw) => mapChatDelivery(asDict(raw))),
    botTokenSet: res.bot_token_set === true,
    botId: strOrNull(res.bot_id),
    chatIds: strList(res.chat_ids),
    webhookUrlSet: res.webhook_url_set === true,
    webhookHost: strOrNull(res.webhook_host),
    accessTokenSet: res.access_token_set === true,
  };
}

function messagingPatchToWire(p: MessagingPatch): Dict {
  const out: Dict = {};
  if (p.enabled !== undefined) out.enabled = p.enabled;
  if (p.botToken !== undefined) out.bot_token = p.botToken;
  if (p.chatIds) out.chat_ids = p.chatIds;
  if (p.webhookUrl !== undefined) out.webhook_url = p.webhookUrl;
  if (p.accessToken !== undefined) out.access_token = p.accessToken;
  if (p.events) out.events = p.events;
  return out;
}

export interface ChatTestResult {
  deliveredTo: string[];
  durationMs: number;
}

/** Every platform, set up or not, and whether Apprise is installed. */
export async function getMessaging(): Promise<MessagingState> {
  const res = asDict(await request<Dict>("/notifications/messaging"));
  const apprise = asDict(res.apprise);
  return {
    apprise: { available: apprise.available === true, version: strOrNull(apprise.version) },
    platforms: (Array.isArray(res.items) ? res.items : [])
      .map((raw) => mapPlatform(asDict(raw)))
      .filter((p) => MESSAGING_PLATFORM_IDS.includes(p.id)),
  };
}

/** Saves the change, which sets the platform up when it was not; rejects with
 *  a 422 whose problems `apiErrorFields` returns by field ("bot_token",
 *  "chat_ids", "webhook_url", ...). */
export async function updateMessagingPlatform(id: MessagingPlatformId, patch: MessagingPatch): Promise<MessagingPlatformState> {
  return mapPlatform(
    asDict(await request<Dict>(`/notifications/${id}`, { method: "PUT", body: JSON.stringify(messagingPatchToWire(patch)) })),
  );
}

/** Takes the platform off: its settings and secret go; its history stays. */
export async function removeMessagingPlatform(id: MessagingPlatformId): Promise<MessagingPlatformState> {
  return mapPlatform(asDict(await request<Dict>(`/notifications/${id}`, { method: "DELETE" })));
}

/** Sends a test message with the stored settings and `patch` over them (not
 *  saved). One that did not go rejects with the reason as the error code. */
export async function testMessagingPlatform(id: MessagingPlatformId, patch?: MessagingPatch): Promise<ChatTestResult> {
  const body = patch ? { settings: messagingPatchToWire(patch) } : {};
  const res = asDict(await request<Dict>(`/notifications/${id}/test`, { method: "POST", body: JSON.stringify(body) }));
  return { deliveredTo: strList(res.delivered_to), durationMs: num(res.duration_ms) };
}

/** The per-field problems of a 422 (`error.details.fields`). */
export function apiErrorFields(err: unknown): Record<string, string> | null {
  if (!(err instanceof ApiError)) return null;
  const details = asDict(asDict(asDict(err.body).error).details);
  const fields = asDict(details.fields);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) if (typeof value === "string") out[key] = value;
  return Object.keys(out).length ? out : null;
}

/** `error.details.stage` of a failed test e-mail. */
export function apiErrorStage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  return strOrNull(asDict(asDict(asDict(err.body).error).details).stage);
}

/** The host answered, and its TLS certificate is not one the server trusts
 *  (422 `inventory_unreachable`, `error.details.reason`). */
export function isCertificateRefusal(err: unknown): boolean {
  return apiErrorCode(err) === "inventory_unreachable" && apiErrorDetails(err)?.reason === "certificate";
}

/** The targets a failed messaging-platform test did reach (`error.details.delivered_to`). */
export function apiErrorDeliveredTo(err: unknown): string[] {
  if (!(err instanceof ApiError)) return [];
  return strList(asDict(asDict(asDict(err.body).error).details).delivered_to);
}

/* ====================================================================== */

export interface ApplianceEventMessage {
  type: string;
  [key: string]: unknown;
}

/**
 * Poll-based stand-in for the appliance event stream. The Python orchestrator
 * exposes no SSE, so instead of relaying push events we re-hydrate the whole
 * world on a cadence: `onOpen` (which the live driver wires to a full
 * re-hydrate) fires immediately, then repeats — fast while any session is
 * active, slow when idle. `onEvent` is unused (there is nothing to push).
 */
export function subscribeEvents(
  onEvent: (ev: ApplianceEventMessage) => void,
  onOpen?: () => void,
  onError?: () => void,
): () => void {
  void onEvent;
  const ACTIVE_MS = 2500;
  const IDLE_MS = 8000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = (): void => {
    if (stopped) return;
    try {
      onOpen?.();
    } catch {
      onError?.();
    }
    const sessions = useWorldStore.getState().sessions;
    const active = sessions.some((s) => s.status === "running" || s.status === "queued");
    timer = setTimeout(tick, active ? ACTIVE_MS : IDLE_MS);
  };

  // Kick off on the next macrotask so the driver finishes wiring first.
  timer = setTimeout(tick, 0);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/* ====================================================================== */
/* File-level restore (ABR-735)                                            */
/* ====================================================================== */

/** The `details` of an appliance error, e.g. `busy` on 409 `flr_session_busy`. */
function apiErrorDetails(err: unknown): Dict | null {
  if (!(err instanceof ApiError)) return null;
  const e = asDict(asDict(err.body).error);
  return e.details && typeof e.details === "object" ? (e.details as Dict) : null;
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const nsToMs = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v / 1e6) : null);
const userRef = (v: unknown): FileUserRef | null => {
  const d = asDict(v);
  return d.id == null && d.name == null ? null : { id: strOrNull(d.id), name: strOrNull(d.name) };
};

const FILE_SESSION_STATES: readonly FileSessionState[] = ["starting", "ready", "closing", "ended", "failed"];
const FILE_STAGES: readonly FileSessionStage[] = ["disks", "launch", "inspect", "mount"];
const VOLUME_STATES: readonly FileVolumeState[] = ["mounted", "locked", "unsupported", "incomplete", "unreadable"];
const ENTRY_TYPES: readonly FileEntryType[] = ["file", "folder", "link", "block", "char", "fifo", "socket", "unknown"];

function mapFileBusy(v: unknown): FileSessionBusy | null {
  const b = asDict(v);
  const request = str(b.request);
  if (request !== "download" && request !== "find" && request !== "size") return null;
  return {
    request,
    startedAt: strOrNull(b.started_at),
    user: userRef(b.user),
    seconds: numOrNull(b.seconds),
    filename: strOrNull(b.filename),
    format: strOrNull(b.format),
    items: numOrNull(b.items),
    bytes: numOrNull(b.bytes),
  };
}

function mapFileSession(raw: unknown): FileSession {
  const s = asDict(raw);
  const fb = asDict(s.file_browse);
  const state = str(fb.state) as FileSessionState;
  const stage = str(fb.stage) as FileSessionStage;
  const errors = (Array.isArray(s.errors) ? (s.errors as unknown[]) : [])
    .map((e) => readableApplianceText(str(asDict(e).message)))
    .filter(Boolean);
  return {
    id: str(s.id),
    state: FILE_SESSION_STATES.includes(state) ? state : str(s.state) === "running" ? "starting" : "ended",
    stage: FILE_STAGES.includes(stage) ? stage : null,
    vmId: strOrNull(s.vm_id),
    vmName: str(s.vm_name) || str(s.source_vm_name) || str(s.vm_id),
    restorePointId: strOrNull(s.restore_point_id),
    pointCreatedAt: strOrNull(fb.point_created_at),
    repositoryName: strOrNull(asDict(s.repository).name),
    owner: userRef(fb.owner),
    os: (Array.isArray(fb.os) ? (fb.os as unknown[]) : []).map((o) => {
      const d = asDict(o);
      return {
        id: str(d.id),
        type: strOrNull(d.type),
        distro: strOrNull(d.distro),
        product: strOrNull(d.product),
        version: strOrNull(d.version),
        hostname: strOrNull(d.hostname),
        arch: strOrNull(d.arch),
      };
    }),
    volumes: (Array.isArray(fb.volumes) ? (fb.volumes as unknown[]) : []).map((v) => {
      const d = asDict(v);
      const volumeState = str(d.state) as FileVolumeState;
      return {
        id: str(d.id),
        device: strOrNull(d.device),
        type: strOrNull(d.type),
        label: strOrNull(d.label),
        size: numOrNull(d.size),
        used: numOrNull(d.used),
        state: VOLUME_STATES.includes(volumeState) ? volumeState : "unreadable",
        reason: strOrNull(d.reason),
        mountpoint: strOrNull(d.mountpoint),
        drive: strOrNull(d.drive),
        subvolume: strOrNull(d.subvolume),
        os: strOrNull(d.os),
      };
    }),
    kvm: typeof fb.kvm === "boolean" ? fb.kvm : null,
    readySeconds: numOrNull(fb.ready_seconds),
    idleMinutes: numOrNull(fb.idle_minutes),
    lifetimeHours: numOrNull(fb.lifetime_hours),
    busy: mapFileBusy(fb.busy),
    openedAt: str(s.started_at),
    finishedAt: strOrNull(s.finished_at),
    message: strOrNull(s.message),
    errors,
  };
}

function mapFileEntry(raw: unknown): FileEntry {
  const e = asDict(raw);
  const type = str(e.type) as FileEntryType;
  return {
    name: str(e.name),
    type: ENTRY_TYPES.includes(type) ? type : "unknown",
    size: numOrNull(e.size),
    mode: numOrNull(e.mode),
    uid: numOrNull(e.uid),
    gid: numOrNull(e.gid),
    mtime: nsToMs(e.mtime_ns),
    atime: nsToMs(e.atime_ns),
    ctime: nsToMs(e.ctime_ns),
    link: strOrNull(e.link),
    unreadableName: e.unreadable_name === true,
  };
}

const FLR = "/restore/files";
const flrQuery = (params: Record<string, string | null | undefined>) =>
  Object.entries(params)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");

/** The appliance's file-level restore, under `/api/v1/restore/files`. */
export const flrHttp: FlrClient = {
  async open({ restorePointId, repositoryId, encryptionKey }) {
    const body: Dict = { restore_point_id: restorePointId };
    if (repositoryId) body.repository_id = repositoryId;
    if (encryptionKey) body.encryption_key = encryptionKey;
    return mapFileSession(await request<Dict>(`${FLR}/sessions`, { method: "POST", body: JSON.stringify(body) }));
  },
  async get(sessionId, read) {
    return mapFileSession(await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}`, read));
  },
  async list(read) {
    return (await collection<Dict>(`${FLR}/sessions`, "items", read)).map(mapFileSession);
  },
  async entries(sessionId, volume, path, cursor) {
    const res = asDict(
      await request<Dict>(
        `${FLR}/sessions/${encodeURIComponent(sessionId)}/entries?${flrQuery({ volume, path, cursor: cursor ?? undefined })}`,
      ),
    );
    return {
      volume: str(res.volume) || volume,
      path: str(res.path) || path,
      total: num(res.total),
      entries: (Array.isArray(res.entries) ? (res.entries as unknown[]) : []).map(mapFileEntry),
      nextCursor: strOrNull(res.next_cursor),
    };
  },
  async entry(sessionId, volume, path) {
    const res = asDict(
      await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}/entry?${flrQuery({ volume, path })}`),
    );
    const acl = asDict(res.acl);
    return {
      ...mapFileEntry(res),
      volume: str(res.volume) || volume,
      path: str(res.path) || path,
      nlink: numOrNull(res.nlink),
      inode: numOrNull(res.inode),
      xattrs: (Array.isArray(res.xattrs) ? (res.xattrs as unknown[]) : []).map((x) => {
        const d = asDict(x);
        return { name: str(d.name), size: numOrNull(d.size), value: strOrNull(d.value) };
      }),
      acl: res.acl ? { access: strOrNull(acl.access), default: strOrNull(acl.default) } : null,
      entries: numOrNull(res.entries),
    };
  },
  async find(sessionId, { volume, path, pattern, caseSensitive }) {
    const res = asDict(
      await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}/find`, {
        method: "POST",
        body: JSON.stringify({ volume, path, pattern, case_sensitive: caseSensitive }),
      }),
    );
    const truncated = str(res.truncated);
    return {
      volume: str(res.volume) || volume,
      path: str(res.path) || path,
      matches: (Array.isArray(res.matches) ? (res.matches as unknown[]) : []).map((m) => ({
        ...mapFileEntry(m),
        path: str(asDict(m).path),
      })),
      truncated: truncated === "results" || truncated === "time" ? truncated : null,
      folders: numOrNull(res.folders),
      unreadable: numOrNull(res.unreadable),
    };
  },
  async size(sessionId, items, seconds) {
    const res = asDict(
      await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}/size`, {
        method: "POST",
        body: JSON.stringify({ items, seconds }),
      }),
    );
    return {
      files: num(res.files),
      folders: num(res.folders),
      links: num(res.links),
      others: num(res.others),
      bytes: num(res.bytes),
      unreadable: num(res.unreadable),
      complete: res.complete !== false,
    };
  },
  async download(sessionId, { items, format, compression }) {
    const body: Dict = { items };
    if (format) body.format = format;
    if (compression) body.compression = compression;
    const res = asDict(
      await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}/downloads`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    return {
      // A path on the appliance ("/api/v1/restore/files/downloads/<token>").
      url: `${BASE}${str(res.url)}`,
      filename: str(res.filename),
      expiresAt: strOrNull(res.expires_at),
      format: str(res.format) === "zip" ? "zip" : "tar.gz",
    };
  },
  async close(sessionId) {
    await request<Dict>(`${FLR}/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  },
};

export { ApiError, apiErrorMessage, apiErrorCode, apiErrorDetails, isVersionMismatchError, rescanFailureReason };
