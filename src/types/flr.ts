// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * File-level restore (ABR-735): a session that opens a restore point's file
 * systems read-only on the appliance, so files and folders can be browsed,
 * searched and downloaded without restoring the VM. The shapes follow
 * abr-core's `/api/v1/restore/files` (doc/FileLevelRestore.md).
 */

export type FileSessionState = "starting" | "ready" | "closing" | "ended" | "failed";

/** While starting: serving the disks, starting the appliance, finding the file systems, mounting them. */
export type FileSessionStage = "disks" | "launch" | "inspect" | "mount";

export interface FileUserRef {
  id: string | null;
  name: string | null;
}

export interface FileSystemOs {
  id: string;
  /** "linux", "windows", or another type inspection names. */
  type: string | null;
  distro: string | null;
  product: string | null;
  version: string | null;
  hostname: string | null;
  arch: string | null;
}

/** mounted: it can be read; locked: encrypted (LUKS, BitLocker); the rest cannot be read either. */
export type FileVolumeState = "mounted" | "locked" | "unsupported" | "incomplete" | "unreadable";

export interface FileVolume {
  /** v1, v2 ...: what every path names. */
  id: string;
  device: string | null;
  /** ext4, xfs, btrfs, ntfs, vfat, exfat, crypto_luks, bitlocker ... */
  type: string | null;
  label: string | null;
  size: number | null;
  used: number | null;
  state: FileVolumeState;
  reason: string | null;
  /** Linux volumes the guest mounts: "/", "/home". */
  mountpoint: string | null;
  /** Windows volumes with a letter: "C". */
  drive: string | null;
  subvolume: string | null;
  os: string | null;
}

/** What holds a session: a download (other requests are refused meanwhile), or a search or count (they wait). */
export interface FileSessionBusy {
  request: "download" | "find" | "size";
  startedAt: string | null;
  user: FileUserRef | null;
  /** find and size: their time limit. */
  seconds: number | null;
  filename: string | null;
  format: string | null;
  items: number | null;
  /** download: bytes of the archive made so far. */
  bytes: number | null;
}

export interface FileSession {
  id: string;
  state: FileSessionState;
  stage: FileSessionStage | null;
  vmId: string | null;
  vmName: string;
  restorePointId: string | null;
  pointCreatedAt: string | null;
  repositoryName: string | null;
  owner: FileUserRef | null;
  os: FileSystemOs[];
  volumes: FileVolume[];
  /** false: the appliance runs emulated (TCG), which is slower. null: not known yet. */
  kvm: boolean | null;
  readySeconds: number | null;
  idleMinutes: number | null;
  lifetimeHours: number | null;
  busy: FileSessionBusy | null;
  openedAt: string;
  finishedAt: string | null;
  /** The session's own message: its stage while opening, why it ended or failed. */
  message: string | null;
  errors: string[];
}

export type FileEntryType = "file" | "folder" | "link" | "block" | "char" | "fifo" | "socket" | "unknown";

export interface FileEntry {
  name: string;
  type: FileEntryType;
  size: number | null;
  /** Permission bits, 0 to 0o7777. */
  mode: number | null;
  uid: number | null;
  gid: number | null;
  /** Milliseconds since 1970 (the appliance sends nanoseconds). */
  mtime: number | null;
  atime: number | null;
  ctime: number | null;
  /** Links: the target, as the guest sees it. */
  link: string | null;
  /** A name that is not UTF-8: shown with replacement characters, not selectable alone. */
  unreadableName: boolean;
}

export interface FileListing {
  volume: string;
  path: string;
  /** Entries in the whole folder. */
  total: number;
  entries: FileEntry[];
  nextCursor: string | null;
}

export interface FileAttribute {
  name: string;
  size: number | null;
  /** Base64 of values up to 4 KiB. */
  value: string | null;
}

export interface FileDetails extends FileEntry {
  volume: string;
  path: string;
  nlink: number | null;
  inode: number | null;
  xattrs: FileAttribute[];
  /** POSIX ACLs in text form. */
  acl: { access?: string | null; default?: string | null } | null;
  /** Folders: the number of entries. */
  entries: number | null;
}

export interface FileMatch extends FileEntry {
  path: string;
}

export interface FindResult {
  volume: string;
  path: string;
  matches: FileMatch[];
  /** null: every folder was searched; it stopped at the result limit or the time limit otherwise. */
  truncated: "results" | "time" | null;
  folders: number | null;
  unreadable: number | null;
}

/** A file or a folder of a session, with everything in it. */
export interface FileItem {
  volume: string;
  path: string;
}

export interface SelectionSize {
  files: number;
  folders: number;
  links: number;
  others: number;
  bytes: number;
  unreadable: number;
  /** false: counting stopped at its time limit, so the numbers are too low. */
  complete: boolean;
}

export type ArchiveFormat = "tar.gz" | "zip";
export type ZipCompression = "deflate" | "store";

export interface DownloadLink {
  /** Navigate to it to download, once, before `expiresAt`: it needs no session token. */
  url: string;
  filename: string;
  expiresAt: string | null;
  format: ArchiveFormat;
}

/** What the file browser asks of the appliance (or of the demo world). */
export interface FlrClient {
  open(input: { restorePointId: string; repositoryId?: string; encryptionKey?: string }): Promise<FileSession>;
  /** The session's state; `background` marks a poll, which neither keeps the sign-in alive nor counts as a request. */
  get(sessionId: string, opts?: { background?: boolean }): Promise<FileSession>;
  list(opts?: { background?: boolean }): Promise<FileSession[]>;
  entries(sessionId: string, volume: string, path: string, cursor?: string | null): Promise<FileListing>;
  entry(sessionId: string, volume: string, path: string): Promise<FileDetails>;
  find(
    sessionId: string,
    input: { volume: string; path: string; pattern: string; caseSensitive: boolean },
    signal?: AbortSignal,
  ): Promise<FindResult>;
  size(sessionId: string, items: FileItem[], seconds: number, signal?: AbortSignal): Promise<SelectionSize>;
  download(
    sessionId: string,
    input: { items: FileItem[]; format?: ArchiveFormat; compression?: ZipCompression },
  ): Promise<DownloadLink>;
  close(sessionId: string): Promise<void>;
}
