// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * File-level restore (ABR-735): the client the console uses (the appliance's
 * or the demo world's), and what the browser shows of volumes, paths, modes
 * and the appliance's refusals.
 */
import { useEffect, useRef } from "react";
import { apiErrorCode, apiErrorDetails, apiErrorMessage, flrHttp } from "@/services/api.http";
import { demo } from "@/store/demo";
import { useWorldStore } from "@/store/world";
import { BYTES_PER_GB, formatStorage } from "@/lib/format";
import type { FileItem, FileSession, FileVolume, FlrClient } from "@/types/flr";

/** The appliance's file-level restore, or the demo world's. */
export function useFlr(): FlrClient {
  const inDemo = useWorldStore((s) => s.mode) === "sim";
  return (inDemo && demo?.flr) || flrHttp;
}

const BUSY = "flr_session_busy";
export const isBusy = (refusal: FlrRefusal | null) => refusal?.code === BUSY;

/**
 * Sends a request again that the session refused while it served another one,
 * such as a download: once when that has ended. `waiting` is set by the
 * refusal, which also has the session read again; the moment before the retry
 * is for that answer, which says whether it is still busy.
 */
export function useWhenFree(waiting: boolean, session: FileSession, retry: () => void): void {
  const latest = useRef(retry);
  latest.current = retry;
  const busy = session.busy != null;
  useEffect(() => {
    if (!waiting || busy) return;
    const timer = window.setTimeout(() => latest.current(), 1_000);
    return () => window.clearTimeout(timer);
  }, [waiting, busy]);
}

/** Where the file browser of a session lives: a reload or a link returns to it while it is open. */
export const fileSessionPath = (sessionId: string) => `/restore/files/${encodeURIComponent(sessionId)}`;

/* -------------------------------- volumes -------------------------------- */

export type VolumeGroup = "drives" | "mounts" | "other";

/** Windows drives by letter, Linux volumes by mount point, the rest by device. */
export function volumeGroup(v: FileVolume): VolumeGroup {
  return v.drive ? "drives" : v.mountpoint ? "mounts" : "other";
}

/** "C:", "/home", or "/dev/sda1" for a volume the guest neither mounts nor letters. */
export function volumeName(v: FileVolume): string {
  if (v.drive) return `${v.drive}:`;
  if (v.mountpoint) return v.mountpoint;
  return v.device ?? v.id;
}

export function sortedVolumes(volumes: readonly FileVolume[]): FileVolume[] {
  const rank: Record<VolumeGroup, number> = { drives: 0, mounts: 1, other: 2 };
  return [...volumes].sort(
    (a, b) => rank[volumeGroup(a)] - rank[volumeGroup(b)] || volumeName(a).localeCompare(volumeName(b)),
  );
}

/** A Linux volume shows owner and mode; a Windows drive has neither to show. */
export function isPosixVolume(v: FileVolume | undefined): boolean {
  return !!v && !v.drive && !["ntfs", "vfat", "exfat", "fat", "fat32"].includes((v.type ?? "").toLowerCase());
}

/** The path as the guest names it: "C:/Users", "/home/alice" (a /home volume's "/alice"). */
export function guestPath(v: FileVolume | undefined, path: string): string {
  if (!v) return path;
  if (v.drive) return `${v.drive}:${path}`;
  if (v.mountpoint && v.mountpoint !== "/") return path === "/" ? v.mountpoint : `${v.mountpoint}${path}`;
  return path;
}

/* --------------------------------- paths --------------------------------- */

export function joinPath(folder: string, name: string): string {
  return folder === "/" ? `/${name}` : `${folder}/${name}`;
}

export function parentPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return `/${parts.join("/")}`;
}

/** The path bar's parts: each with the path it opens. */
export function pathParts(path: string): { name: string; path: string }[] {
  const parts = path.split("/").filter(Boolean);
  return parts.map((name, i) => ({ name, path: `/${parts.slice(0, i + 1).join("/")}` }));
}

export const itemKey = (item: FileItem) => `${item.volume}:${item.path}`;

/* --------------------------------- values -------------------------------- */

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes}\u00a0B`;
  return formatStorage(bytes / BYTES_PER_GB);
}

/** "rwxr-xr-x", with the set-id and sticky bits as ls shows them. */
export function modeString(mode: number | null): string {
  if (mode == null) return "—";
  const bits = ["r", "w", "x", "r", "w", "x", "r", "w", "x"].map((c, i) => (mode & (0o400 >> i) ? c : "-"));
  if (mode & 0o4000) bits[2] = bits[2] === "x" ? "s" : "S";
  if (mode & 0o2000) bits[5] = bits[5] === "x" ? "s" : "S";
  if (mode & 0o1000) bits[8] = bits[8] === "x" ? "t" : "T";
  return bits.join("");
}

/** The OS the session found: "Debian GNU/Linux 12 (bookworm)". */
export function osLabel(session: FileSession): string | null {
  const os = session.os[0];
  if (!os) return null;
  if (os.type === "windows") return os.product || "Windows";
  // Inspection gives the version alone as Debian's product name ("13.7"), so
  // the distribution goes before it, as in the appliance's own log.
  const version = os.product || os.version || "";
  if (!os.distro || version.toLowerCase().includes(os.distro.toLowerCase())) return version || os.type;
  return `${os.distro.charAt(0).toUpperCase()}${os.distro.slice(1)} ${version}`.trim();
}

/** When the session closes at the latest: its lifetime from opening. */
export function closesAtLatest(session: FileSession): string | null {
  if (session.lifetimeHours == null || !session.openedAt) return null;
  return new Date(new Date(session.openedAt).getTime() + session.lifetimeHours * 3_600_000).toISOString();
}

export function isOpen(session: FileSession): boolean {
  return session.state === "starting" || session.state === "ready";
}

/* -------------------------------- refusals ------------------------------- */

export interface FlrRefusal {
  code: string | null;
  /** The appliance's message: written for users, shown as it is. */
  message: string | null;
  /** 409 flr_session_busy: what holds the session. */
  busy: Record<string, unknown> | null;
}

export function flrRefusal(err: unknown): FlrRefusal {
  const details = apiErrorDetails(err);
  const busy = details?.busy && typeof details.busy === "object" ? (details.busy as Record<string, unknown>) : null;
  return {
    code: apiErrorCode(err),
    message: apiErrorMessage(err) ?? (err instanceof Error ? err.message : null),
    busy,
  };
}
