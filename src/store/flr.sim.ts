// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * File-level restore in the demo world (ABR-735): sessions that open in stages,
 * a Linux point (ext4 on LVM with /, /boot, /home and /var, and a ZFS pool
 * member on a second disk that cannot be read; a swap area is not listed, as
 * the server lists none, ABR-846) and a Windows point (C:, D: and a BitLocker
 * E: that stays locked), a folder of
 * more than 1,000 entries in each, a session from S3 that runs without KVM, one
 * with a download running, and one of another user for the administrator's
 * view. Downloads hand out a small text file naming what a real archive would
 * hold, since there is nothing to archive.
 */
import { ApiError } from "@/services/api.http";
import { useAuthStore } from "@/store/auth";
import { useWorldStore } from "@/store/world";
import { seededRandom } from "@/lib/utils";
import type {
  DownloadLink,
  FileDetails,
  FileEntry,
  FileItem,
  FileMatch,
  FileSession,
  FileSessionStage,
  FileUserRef,
  FileVolume,
  FlrClient,
} from "@/types/flr";

/* ------------------------------- file trees ------------------------------- */

interface SimFile {
  kind: "file";
  size: number;
  mtime: number;
  mode: number;
  uid: number;
  link?: string;
  unreadableName?: boolean;
}
interface SimFolder {
  kind: "folder";
  mtime: number;
  mode: number;
  uid: number;
  children: Map<string, SimNode>;
}
type SimNode = SimFile | SimFolder;

const DAY = 86_400_000;

function tree(spec: Record<string, unknown>, at: number, uid = 0): SimFolder {
  const folder: SimFolder = { kind: "folder", mtime: at, mode: 0o755, uid, children: new Map() };
  let i = 0;
  for (const [name, value] of Object.entries(spec)) {
    i += 1;
    const mtime = at - i * 3_600_000;
    if (typeof value === "number") folder.children.set(name, { kind: "file", size: value, mtime, mode: 0o644, uid });
    else if (typeof value === "string") folder.children.set(name, { kind: "file", size: value.length, mtime, mode: 0o777, uid, link: value });
    else if (value instanceof Map) folder.children.set(name, { kind: "folder", mtime, mode: 0o755, uid, children: value as Map<string, SimNode> });
    else folder.children.set(name, tree(value as Record<string, unknown>, mtime, uid));
  }
  return folder;
}

/** A folder of `count` files, more than one page of the appliance's 1,000. */
function manyFiles(prefix: string, ext: string, count: number, at: number, uid: number, seed: number): SimFolder {
  const rand = seededRandom(seed);
  const children = new Map<string, SimNode>();
  for (let i = 1; i <= count; i++) {
    children.set(`${prefix}${String(i).padStart(5, "0")}.${ext}`, {
      kind: "file",
      size: Math.round(400_000 + rand() * 4_000_000),
      mtime: at - (count - i) * 3_600_000,
      mode: 0o644,
      uid,
    });
  }
  return { kind: "folder", mtime: at, mode: 0o755, uid, children };
}

function linuxVolumes(at: number): { volumes: FileVolume[]; roots: Map<string, SimFolder> } {
  const root = tree(
    {
      bin: "usr/bin",
      boot: {},
      etc: {
        hostname: 9,
        hosts: 221,
        fstab: 612,
        passwd: 1_830,
        shadow: 1_011,
        "os-release": 382,
        ssh: { sshd_config: 3_264, "ssh_host_ed25519_key.pub": 93 },
        nginx: {
          "nginx.conf": 1_482,
          "sites-available": { default: 2_412, "app.conf": 1_204 },
          "sites-enabled": { "app.conf": "../sites-available/app.conf" },
        },
        cron_d: { "logrotate": 201 },
      },
      home: {},
      opt: { app: { "config.yml": 2_048, releases: { "2026.11.3": { "app.jar": 48_300_000 }, "2026.12.1": { "app.jar": 49_100_000 } } } },
      root: { ".bashrc": 3_106, ".ssh": { authorized_keys: 571 } },
      srv: {},
      tmp: {},
      usr: { bin: { bash: 1_446_024, python3: 6_890_080, nginx: 1_310_000 }, lib: {}, share: { doc: {} } },
      var: {},
    },
    at,
  );
  const home = tree(
    {
      alice: {
        ".bashrc": 3_771,
        Documents: { "report-2026-q3.pdf": 2_411_520, "notes.txt": 4_096, "budget.ods": 88_310 },
        projects: { website: { "index.html": 12_044, "style.css": 8_210 } },
      },
      bob: { ".profile": 807, "deploy.sh": 2_380 },
    },
    at,
    1000,
  );
  const alice = home.children.get("alice") as SimFolder;
  alice.children.set("photos", manyFiles("IMG_", "jpg", 1_840, at, 1000, 11));
  // A name that is not UTF-8: the appliance shows it with replacement characters.
  alice.children.set("caf�-menu.txt", { kind: "file", size: 1_204, mtime: at - DAY, mode: 0o644, uid: 1000, unreadableName: true });
  const varVolume = tree(
    {
      log: { syslog: 4_812_300, "auth.log": 210_400, nginx: { "access.log": 18_204_000, "error.log": 92_100 } },
      lib: { postgresql: { "16": { main: { PG_VERSION: 3, "postgresql.auto.conf": 88 } } } },
      backups: { "db-2026-12-07.sql.gz": 412_000_000 },
    },
    at,
  );
  const boot = tree({ "vmlinuz-6.12.0-amd64": 11_200_000, "initrd.img-6.12.0-amd64": 64_300_000, grub: { "grub.cfg": 7_811 } }, at);
  return {
    volumes: [
      { id: "v1", device: "/dev/sda1", type: "ext4", label: null, size: 1 << 30, used: 180 << 20, state: "mounted", reason: null, mountpoint: "/boot", drive: null, subvolume: null, os: "os1" },
      { id: "v2", device: "/dev/vg0/root", type: "ext4", label: null, size: 40 * (1 << 30), used: 9 * (1 << 30), state: "mounted", reason: null, mountpoint: "/", drive: null, subvolume: null, os: "os1" },
      { id: "v3", device: "/dev/vg0/home", type: "ext4", label: null, size: 100 * (1 << 30), used: 34 * (1 << 30), state: "mounted", reason: null, mountpoint: "/home", drive: null, subvolume: null, os: "os1" },
      { id: "v4", device: "/dev/vg0/var", type: "xfs", label: null, size: 60 * (1 << 30), used: 21 * (1 << 30), state: "mounted", reason: null, mountpoint: "/var", drive: null, subvolume: null, os: "os1" },
      // The server's own reason for a ZFS pool member (flr/worker.py UNSUPPORTED_TYPES).
      { id: "v5", device: "/dev/sdb1", type: "zfs_member", label: "tank", size: 200 * (1 << 30), used: null, state: "unsupported", reason: "a ZFS pool member, which libguestfs cannot read", mountpoint: null, drive: null, subvolume: null, os: null },
    ],
    roots: new Map([["v1", boot], ["v2", root], ["v3", home], ["v4", varVolume]]),
  };
}

function windowsVolumes(at: number): { volumes: FileVolume[]; roots: Map<string, SimFolder> } {
  const c = tree(
    {
      "Program Files": { "Microsoft SQL Server": { "MSSQL16.MSSQLSERVER": { MSSQL: { Binn: { "sqlservr.exe": 512_000_000 } } } } },
      "Program Files (x86)": {},
      ProgramData: {},
      Users: {
        Administrator: {
          Desktop: { "runbook.txt": 3_401 },
          Documents: { "Budget 2026.xlsx": 284_100, "Network diagram.vsdx": 1_204_500, "Contracts": { "2026-supplier.pdf": 3_480_000 } },
          Downloads: { "SQLServer2022-x64.iso": 1_495_000_000 },
        },
        Public: { Documents: {} },
      },
      Windows: { System32: { drivers: { etc: { hosts: 824 } }, config: {} }, Temp: {} },
      inetpub: { wwwroot: { "index.html": 703, "web.config": 1_120 } },
      "pagefile.sys": 4_294_967_296,
    },
    at,
  );
  const d = tree(
    {
      Shares: { Finance: { "Q4 forecast.xlsx": 512_300, Invoices: { "INV-2026-1187.pdf": 188_000 } }, HR: { "Handbook.docx": 920_400 } },
      SQL: { Backups: { "erp_full_2026-12-07.bak": 18_400_000_000 } },
      Archive: {},
    },
    at,
  );
  (d.children.get("Archive") as SimFolder).children.set("Scans", manyFiles("scan-", "pdf", 1_250, at, 0, 23));
  const reserved = tree({ Boot: { BCD: 32_768 }, bootmgr: 413_738 }, at);
  return {
    volumes: [
      { id: "v1", device: "/dev/sda1", type: "ntfs", label: "System Reserved", size: 500 << 20, used: 31 << 20, state: "mounted", reason: null, mountpoint: null, drive: null, subvolume: null, os: "os1" },
      { id: "v2", device: "/dev/sda2", type: "ntfs", label: null, size: 127 * (1 << 30), used: 61 * (1 << 30), state: "mounted", reason: null, mountpoint: null, drive: "C", subvolume: null, os: "os1" },
      { id: "v3", device: "/dev/sdb1", type: "ntfs", label: "Data", size: 500 * (1 << 30), used: 212 * (1 << 30), state: "mounted", reason: null, mountpoint: null, drive: "D", subvolume: null, os: "os1" },
      { id: "v4", device: "/dev/sdc1", type: "BitLocker", label: "Vault", size: 200 * (1 << 30), used: null, state: "locked", reason: "a BitLocker encrypted volume, which is not opened in this release", mountpoint: null, drive: "E", subvolume: null, os: "os1" },
    ],
    roots: new Map([["v1", reserved], ["v2", c], ["v3", d]]),
  };
}

/* -------------------------------- sessions -------------------------------- */

interface SimSession {
  id: string;
  owner: FileUserRef;
  vmId: string | null;
  vmName: string;
  restorePointId: string;
  pointCreatedAt: string;
  repositoryName: string | null;
  windows: boolean;
  kvm: boolean;
  openedAt: number;
  /** Milliseconds from opening to ready. */
  openMs: number;
  lastRequestAt: number;
  closedAt: number | null;
  closedWhy: string | null;
  volumes: FileVolume[];
  roots: Map<string, SimFolder>;
  download: { startedAt: number; user: FileUserRef; filename: string; format: string; items: number; bytes: number } | null;
}

const IDLE_MINUTES = 30;
const LIFETIME_HOURS = 8;
const PER_USER = 2;
const PER_SERVER = 4;
/** Bytes a demo download makes per second. */
const DOWNLOAD_RATE = 90_000_000;

const sessions = new Map<string, SimSession>();
let seeded = false;
let counter = 0;

function me(): FileUserRef {
  const user = useAuthStore.getState().user;
  return { id: user?.id ?? "admin", name: user?.name ?? "admin" };
}

function refuse(status: number, code: string, message: string, details?: Record<string, unknown>): never {
  throw new ApiError(status, { error: { code, message, ...(details ? { details } : {}) } });
}

function newSession(point: { id: string; vmId: string; vmName: string; createdAt: string; repositoryId: string }, owner: FileUserRef, at: number): SimSession {
  const world = useWorldStore.getState();
  const vm = world.vms.find((v) => v.id === point.vmId);
  const repository = world.repositories.find((r) => r.id === point.repositoryId);
  const windows = vm?.osFamily === "windows";
  // Points read from S3 come from a server without KVM here: slower to open.
  const kvm = repository?.type !== "object-lock-s3";
  const fs = (windows ? windowsVolumes : linuxVolumes)(new Date(point.createdAt).getTime());
  counter += 1;
  return {
    id: `flr-${Date.now().toString(36)}-${counter}`,
    owner,
    vmId: point.vmId,
    vmName: vm?.name ?? point.vmName,
    restorePointId: point.id,
    pointCreatedAt: point.createdAt,
    repositoryName: repository?.name ?? null,
    windows,
    kvm,
    openedAt: at,
    openMs: kvm ? 4_500 : 11_000,
    lastRequestAt: at,
    closedAt: null,
    closedWhy: null,
    ...fs,
    download: null,
  };
}

/** A session with a download running and one of another user, so the offline mode shows both. */
function seed(): void {
  if (seeded) return;
  const world = useWorldStore.getState();
  if (world.restorePoints.length === 0) return;
  seeded = true;
  const byOs = (windows: boolean) =>
    world.restorePoints.find((p) => {
      const vm = world.vms.find((v) => v.id === p.vmId);
      return vm && (vm.osFamily === "windows") === windows;
    });
  const now = Date.now();
  const linuxPoint = byOs(false);
  const windowsPoint = byOs(true);
  if (linuxPoint) {
    const busy = newSession(linuxPoint, me(), now - 25 * 60_000);
    busy.lastRequestAt = now - 40_000;
    busy.download = {
      startedAt: now - 40_000,
      user: busy.owner,
      filename: `${busy.vmName}-var-log.tar.gz`,
      format: "tar.gz",
      items: 2,
      bytes: 9_400_000_000,
    };
    sessions.set(busy.id, busy);
  }
  if (windowsPoint) {
    const other = newSession(windowsPoint, { id: "r.silver", name: "r.silver" }, now - 70 * 60_000);
    other.lastRequestAt = now - 6 * 60_000;
    other.kvm = false;
    sessions.set(other.id, other);
  }
}

function stageOf(s: SimSession, now: number): FileSessionStage | null {
  const share = (now - s.openedAt) / s.openMs;
  if (share >= 1) return null;
  return share < 0.2 ? "disks" : share < 0.5 ? "launch" : share < 0.75 ? "inspect" : "mount";
}

/** Closes a session whose idle time or lifetime ran out, and ends a download that is done. */
function settle(s: SimSession, now: number): void {
  if (s.download) {
    const made = ((now - s.download.startedAt) / 1000) * DOWNLOAD_RATE;
    if (made >= s.download.bytes) {
      s.lastRequestAt = s.download.startedAt + (s.download.bytes / DOWNLOAD_RATE) * 1000;
      s.download = null;
    }
  }
  if (s.closedAt) return;
  if (now - s.openedAt > LIFETIME_HOURS * 3_600_000) {
    s.closedAt = s.openedAt + LIFETIME_HOURS * 3_600_000;
    s.closedWhy = `Closed after its lifetime of ${LIFETIME_HOURS} hours`;
  } else if (!s.download && now - s.lastRequestAt > IDLE_MINUTES * 60_000) {
    s.closedAt = s.lastRequestAt + IDLE_MINUTES * 60_000;
    s.closedWhy = `Closed after ${IDLE_MINUTES} minutes without a request`;
  }
}

function view(s: SimSession): FileSession {
  const now = Date.now();
  settle(s, now);
  const stage = stageOf(s, now);
  const state = s.closedAt ? "ended" : stage ? "starting" : "ready";
  const made = s.download ? Math.min(s.download.bytes, ((now - s.download.startedAt) / 1000) * DOWNLOAD_RATE) : 0;
  return {
    id: s.id,
    state,
    stage,
    vmId: s.vmId,
    vmName: s.vmName,
    restorePointId: s.restorePointId,
    pointCreatedAt: s.pointCreatedAt,
    repositoryName: s.repositoryName,
    owner: s.owner,
    os:
      state === "starting"
        ? []
        : [
            s.windows
              ? { id: "os1", type: "windows", distro: "windows", product: "Windows Server 2022 Standard", version: "10.0", hostname: s.vmName.toUpperCase(), arch: "x86_64" }
              : { id: "os1", type: "linux", distro: "debian", product: "Debian GNU/Linux 12 (bookworm)", version: "12.8", hostname: s.vmName.toLowerCase(), arch: "x86_64" },
          ],
    volumes: state === "starting" ? [] : s.volumes,
    kvm: s.kvm,
    readySeconds: state === "starting" ? null : Math.round(s.openMs / 100) / 10,
    idleMinutes: IDLE_MINUTES,
    lifetimeHours: LIFETIME_HOURS,
    busy: s.download
      ? {
          request: "download",
          startedAt: new Date(s.download.startedAt).toISOString(),
          user: s.download.user,
          seconds: null,
          filename: s.download.filename,
          format: s.download.format,
          items: s.download.items,
          bytes: Math.round(made),
        }
      : null,
    openedAt: new Date(s.openedAt).toISOString(),
    finishedAt: s.closedAt ? new Date(s.closedAt).toISOString() : null,
    message: s.closedAt ? s.closedWhy : stage ? "Opening the restore point" : `Ready: ${s.volumes.filter((v) => v.state === "mounted").length} of ${s.volumes.length} volume(s) can be read`,
    errors: [],
  };
}

function visible(s: SimSession): boolean {
  const user = me();
  const role = useAuthStore.getState().user?.role;
  return s.owner.id === user.id || role == null || role === "administrator";
}

/** The session for a request that counts towards its idle time. */
function using(sessionId: string, opts: { download?: boolean } = {}): SimSession {
  seed();
  const s = sessions.get(sessionId);
  if (!s || !visible(s)) refuse(404, "flr_session_not_found", "File-level restore session not found");
  const v = view(s);
  if (v.state === "ended") refuse(410, "flr_session_ended", `The session has ended: ${s.closedWhy ?? "closed"}`);
  if (v.state === "starting") refuse(409, "flr_session_not_ready", "The session is still opening its restore point; try again shortly");
  if (v.busy) {
    refuse(
      409,
      "flr_session_busy",
      `The session is busy with a download of ${v.busy.filename} by ${v.busy.user?.name ?? "someone"}, started ${v.busy.startedAt}: try again when it ends`,
      { busy: { request: "download", filename: v.busy.filename, user: v.busy.user, started_at: v.busy.startedAt, bytes: v.busy.bytes } },
    );
  }
  if (!opts.download) s.lastRequestAt = Date.now();
  return s;
}

function node(s: SimSession, volume: string, path: string): SimNode {
  const vol = s.volumes.find((v) => v.id === volume);
  if (!vol) refuse(404, "flr_volume_not_found", `Volume ${volume} is not in this session`);
  const root = s.roots.get(volume);
  if (!root || vol.state !== "mounted") refuse(409, "flr_volume_unreadable", vol.reason ?? `Volume ${volume} cannot be read`);
  let current: SimNode = root;
  for (const part of path.split("/").filter(Boolean)) {
    if (current.kind !== "folder") refuse(422, "flr_not_a_folder", `${path} is not a folder`);
    const next = current.children.get(part);
    if (!next) refuse(404, "flr_path_not_found", `${path} is not in volume ${volume}`);
    current = next;
  }
  return current;
}

function entryOf(name: string, n: SimNode): FileEntry {
  const isLink = n.kind === "file" && !!n.link;
  return {
    name,
    type: n.kind === "folder" ? "folder" : isLink ? "link" : "file",
    size: n.kind === "file" ? n.size : 4096,
    mode: n.mode,
    uid: n.uid,
    gid: n.uid,
    mtime: n.mtime,
    atime: n.mtime + 3_600_000,
    ctime: n.mtime,
    link: n.kind === "file" ? (n.link ?? null) : null,
    unreadableName: n.kind === "file" && !!n.unreadableName,
  };
}

const join = (path: string, name: string) => `${path.replace(/\/+$/, "")}/${name}`;

function walk(n: SimNode, path: string, visit: (path: string, name: string, n: SimNode) => boolean): void {
  if (n.kind !== "folder") return;
  for (const [name, child] of n.children) {
    const childPath = join(path, name);
    if (!visit(childPath, name, child)) return;
    walk(child, childPath, visit);
  }
}

function globRegex(pattern: string, caseSensitive: boolean): RegExp {
  const wild = /[*?[]/.test(pattern);
  const body = pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(wild ? `^${body}$` : body, caseSensitive ? "" : "i");
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const flrSim: FlrClient = {
  async open({ restorePointId, repositoryId }) {
    seed();
    const world = useWorldStore.getState();
    const point = world.restorePoints.find((p) => p.id === restorePointId);
    if (!point) refuse(404, "restore_point_not_found", `Restore point ${restorePointId} not found`);
    const owner = me();
    const open = [...sessions.values()].filter((s) => view(s).state !== "ended");
    if (open.filter((s) => s.owner.id === owner.id).length >= PER_USER)
      refuse(409, "flr_session_limit", `You have ${PER_USER} open file-level restore sessions, the most one user may have: close one and try again`);
    if (open.length >= PER_SERVER)
      refuse(409, "flr_session_limit", `The server has ${PER_SERVER} open file-level restore sessions, the most it serves at once: close one and try again`);
    const s = newSession({ ...point, repositoryId: repositoryId ?? point.repositoryId }, owner, Date.now());
    sessions.set(s.id, s);
    await delay(250);
    return view(s);
  },
  async get(sessionId) {
    seed();
    const s = sessions.get(sessionId);
    if (!s || !visible(s)) refuse(404, "flr_session_not_found", "File-level restore session not found");
    return view(s);
  },
  async list() {
    seed();
    return [...sessions.values()]
      .filter(visible)
      .map(view)
      .filter((s) => s.state !== "ended")
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  },
  async entries(sessionId, volume, path, cursor) {
    const s = using(sessionId);
    const n = node(s, volume, path);
    if (n.kind !== "folder") refuse(422, "flr_not_a_folder", `${path} is not a folder`);
    const all = [...n.children.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const start = Number(cursor ?? 0) || 0;
    const page = all.slice(start, start + 1000);
    await delay(page.length > 200 ? 350 : 120);
    return {
      volume,
      path,
      total: all.length,
      entries: page.map(([name, child]) => entryOf(name, child)),
      nextCursor: start + 1000 < all.length ? String(start + 1000) : null,
    };
  },
  async entry(sessionId, volume, path) {
    const s = using(sessionId);
    const n = node(s, volume, path);
    const name = path.split("/").filter(Boolean).pop() ?? "/";
    await delay(100);
    const details: FileDetails = {
      ...entryOf(name, n),
      volume,
      path,
      nlink: n.kind === "folder" ? 2 + [...n.children.values()].filter((c) => c.kind === "folder").length : 1,
      inode: 1000 + (path.length * 7919) % 900_000,
      xattrs: s.windows ? [] : n.kind === "file" && path.startsWith("/etc") ? [{ name: "security.selinux", size: 27, value: btoa("system_u:object_r:etc_t:s0") }] : [],
      acl: s.windows ? null : n.kind === "folder" && path.startsWith("/srv") ? { access: "user::rwx\ngroup::r-x\nother::r-x", default: "user::rwx\ngroup::r-x\nother::---" } : null,
      entries: n.kind === "folder" ? n.children.size : null,
    };
    return details;
  },
  async find(sessionId, { volume, path, pattern, caseSensitive }) {
    const s = using(sessionId);
    const start = node(s, volume, path);
    const re = globRegex(pattern, caseSensitive);
    const matches: FileMatch[] = [];
    let folders = 1;
    let truncated: "results" | null = null;
    walk(start, path === "/" ? "" : path, (childPath, name, child) => {
      if (child.kind === "folder") folders += 1;
      if (re.test(name)) {
        if (matches.length >= 1000) {
          truncated = "results";
          return false;
        }
        matches.push({ ...entryOf(name, child), path: childPath });
      }
      return true;
    });
    await delay(600);
    return { volume, path, matches, truncated, folders, unreadable: 0 };
  },
  async size(sessionId, items) {
    const s = using(sessionId);
    const total = { files: 0, folders: 0, links: 0, others: 0, bytes: 0, unreadable: 0, complete: true };
    const count = (n: SimNode) => {
      if (n.kind === "folder") total.folders += 1;
      else if (n.link) total.links += 1;
      else {
        total.files += 1;
        total.bytes += n.size;
      }
    };
    for (const item of items) {
      const n = node(s, item.volume, item.path);
      count(n);
      walk(n, item.path, (_p, _name, child) => {
        count(child);
        return true;
      });
    }
    await delay(300);
    return total;
  },
  async download(sessionId, { items, format }) {
    const s = using(sessionId, { download: true });
    const resolved = items.map((item: FileItem) => ({ item, n: node(s, item.volume, item.path) }));
    const allWindows = items.every((item) => !!s.volumes.find((v) => v.id === item.volume)?.drive);
    const chosen = format ?? (allWindows ? "zip" : "tar.gz");
    let bytes = 0;
    for (const { n } of resolved) {
      if (n.kind === "file") bytes += n.size;
      walk(n, "", (_p, _name, child) => {
        if (child.kind === "file") bytes += child.size;
        return true;
      });
    }
    const base = items.length === 1 ? items[0].path.split("/").filter(Boolean).pop() || s.vmName : s.vmName;
    const filename = `${base}.${chosen}`;
    s.download = { startedAt: Date.now(), user: me(), filename, format: chosen, items: items.length, bytes: Math.max(bytes, 1) };
    s.lastRequestAt = Date.now();
    const text = [
      "AltaStor demo world: a real backup server streams this download as an archive.",
      `${filename} would hold, from ${s.vmName}:`,
      ...items.map((item) => `  ${s.volumes.find((v) => v.id === item.volume)?.drive ? `${s.volumes.find((v) => v.id === item.volume)?.drive}:` : ""}${item.path} (volume ${item.volume})`),
      "",
    ].join("\n");
    const link: DownloadLink = {
      url: URL.createObjectURL(new Blob([text], { type: "text/plain" })),
      filename: `${filename}.txt`,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      format: chosen,
    };
    return link;
  },
  async close(sessionId) {
    seed();
    const s = sessions.get(sessionId);
    if (!s || !visible(s)) refuse(404, "flr_session_not_found", "File-level restore session not found");
    if (!s.closedAt) {
      s.closedAt = Date.now();
      s.closedWhy = "Closed by its user";
      s.download = null;
    }
  },
};
