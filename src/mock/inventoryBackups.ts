// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The demo world's inventory backups (ABR-813): an inventory-backup job of the
 * Proxmox VE "Migration Cluster" with two backups in the File Server Share, and
 * an older backup in S3 made by another server, of an inventory the catalog no
 * longer holds, so it asks for a password. A backup is an entry in memory: its
 * members, guide and download are made up from the cluster's names.
 */
import { nextFullBackupRun } from "@/lib/schedule";
import { INVENTORY_BACKUP_KEEP, INVENTORY_BACKUP_MIN_PASSWORD, inventoryBackupScopeSummary } from "@/lib/inventory-backup";
import { displayTimeZone } from "@/lib/time";
import type {
  BackupJob,
  Environment,
  FullBackupSchedule,
  InventoryBackup,
  InventoryBackupChange,
  InventoryBackupCheck,
  InventoryBackupDiff,
  InventoryBackupFiles,
  InventoryBackupGuide,
  InventoryBackupGuideRequest,
  InventoryBackupJobInput,
  InventoryBackupList,
  InventoryBackupMember,
  InventoryBackupRef,
  InventoryBackupResult,
  InventoryBackupSettings,
  Repository,
  Schedule,
  Session,
  VM,
} from "@/types";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const DEMO_SERVER_ID = "7c1f6a52-0d1e-4f0b-9a37-5b8e2c94d610";
const OTHER_SERVER_ID = "e3b0c442-98fc-4c14-9afb-f4c8996fb924";
const DEMO_VERSION = "26.12";
const PVE_VERSION = "8.2.4";

const INVENTORY_ID = "env-prox";
const INVENTORY_NAME = "Migration Cluster";
const CLUSTER = "pve-mig";
const NODES = ["pve-node-prox-01", "pve-node-prox-02"];
const JOB_REPOSITORY = { id: "repo-smb", name: "File Server Share" };
const JOB_LOCATION = "\\\\fs01.corp.local\\abr-backups";

/** The inventory an older server backed up, which this catalog never held. */
const GONE_INVENTORY = { id: "3f9d2c1a-77b4-4e0e-8a55-0c6f1e2b9d41", name: "Lab Cluster", cluster: "pve-lab", nodes: ["pve-lab-01"] };
const GONE_REPOSITORY = { id: "repo-objlock", name: "S3 (Wasabi)" };

export type SimOutcome<T> = { ok: true; value: T } | { ok: false; message: string; code: string | null };

/* ------------------------------- the job -------------------------------- */

/** The plain schedule the calendar and filters read. */
function plainSchedule(schedule: FullBackupSchedule | null): Schedule {
  switch (schedule?.frequency) {
    case "weekly":
      return { frequency: "weekly", atTime: schedule.atTime, daysOfWeek: schedule.daysOfWeek, timezone: schedule.timezone };
    case "periodic":
      return { frequency: "hourly", everyHours: Math.max(1, Math.round((schedule.everyMinutes ?? 60) / 60)) };
    case "monthly":
    case "cron":
      return { frequency: "custom", atTime: schedule.atTime, cron: schedule.cron, timezone: schedule.timezone };
    default:
      return { frequency: "daily", atTime: schedule?.atTime ?? "02:00", timezone: schedule?.timezone };
  }
}

const nextRun = (schedule: FullBackupSchedule | null, enabled: boolean) =>
  schedule && enabled
    ? (nextFullBackupRun({ ...schedule, enabled, timezone: schedule.timezone || displayTimeZone() }, new Date())?.toISOString() ??
      null)
    : null;

/** The job's record with these settings, as the appliance answers it. */
export function demoInventoryJob(
  base: Pick<BackupJob, "id" | "name" | "description" | "createdAt"> & Partial<BackupJob>,
  settings: InventoryBackupSettings,
  enabled: boolean,
): BackupJob {
  return {
    vmIds: [],
    retention: { keepDays: 0 },
    options: { appAware: false, encryption: true, compression: 0, dedup: false },
    lastStatus: null,
    lastRunAt: null,
    successRate: null,
    recentRuns: [],
    accent: "violet",
    ...base,
    type: "inventory-backup",
    scopeSummary: inventoryBackupScopeSummary(settings),
    repositoryId: settings.repositories[0]?.id ?? "",
    schedule: plainSchedule(settings.schedule),
    manual: settings.schedule ? undefined : true,
    nextRunAt: nextRun(settings.schedule, enabled),
    state: enabled ? (base.state === "running" ? "running" : "idle") : "disabled",
    lastRun: null,
    inventoryBackup: settings,
  };
}

/** Takes a form's input into a job's settings, as the appliance does: what a
 *  change leaves out stays, and a new job without repositories takes those of
 *  the inventory's backup jobs. */
export function demoInventorySettings(
  input: Partial<InventoryBackupJobInput>,
  world: {
    repositories: readonly Repository[];
    environments: readonly Environment[];
    jobs: readonly BackupJob[];
    vms: readonly VM[];
  },
  previous?: InventoryBackupSettings,
): InventoryBackupSettings {
  const named = (id: string) => ({ id, name: world.repositories.find((r) => r.id === id)?.name ?? null });
  const inventory = previous?.inventory ?? {
    id: input.inventoryId ?? null,
    name: world.environments.find((e) => e.id === input.inventoryId)?.name ?? null,
  };
  const ofInventory = () => {
    const vms = new Set(world.vms.filter((v) => v.environmentId === inventory.id).map((v) => v.id));
    const used = world.jobs.filter((j) => j.type === "backup" && j.vmIds.some((id) => vms.has(id)));
    return [...new Set(used.map((j) => j.repositoryId))].map(named);
  };
  return {
    inventory,
    repositories: input.repositoryIds?.length
      ? input.repositoryIds.map(named)
      : (previous?.repositories ?? ofInventory()),
    passwordSet: Boolean(input.password) || Boolean(previous?.passwordSet),
    recoveryKey: input.recoveryKey === undefined ? Boolean(previous?.recoveryKey) : input.recoveryKey,
    keep: input.keep ?? previous?.keep ?? INVENTORY_BACKUP_KEEP.default,
    schedule: input.schedule === undefined ? (previous?.schedule ?? null) : input.schedule,
    lastResults: previous?.lastResults ?? [],
  };
}

/** A recovery key as the appliance shows it: abrk1- and groups of base32. */
export function demoRecoveryKey(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const group = () => Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  return `abrk1-${Array.from({ length: 8 }, group).join("-")}`;
}

const objectName = (inventoryId: string, at: string) =>
  `abr-inventory-${inventoryId}-${at.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;

/** The seeded job: two runs stored a backup each in the File Server Share. */
export function seedInventoryJob(): BackupJob {
  const at = ago(5);
  const name = objectName(INVENTORY_ID, at);
  return demoInventoryJob(
    {
      id: "job-inventory-pve",
      name: "Migration Cluster configuration",
      description: "Cluster settings, node network and keys of pve-mig.",
      createdAt: ago(3 * 24),
      lastStatus: "success",
      lastRunAt: at,
      successRate: 100,
      recentRuns: ["success", "success"],
    },
    {
      inventory: { id: INVENTORY_ID, name: INVENTORY_NAME },
      repositories: [JOB_REPOSITORY],
      passwordSet: true,
      recoveryKey: true,
      keep: INVENTORY_BACKUP_KEEP.default,
      schedule: { frequency: "daily", atTime: "02:00", enabled: true, daysOfWeek: [], dayOfMonth: 1 },
      lastResults: [
        {
          repositoryId: JOB_REPOSITORY.id,
          repositoryName: JOB_REPOSITORY.name,
          ok: true,
          message: null,
          name,
          location: `${JOB_LOCATION}\\${name}.abrm`,
          sizeBytes: 1_284_311,
          objectLock: false,
          removed: [],
          held: [],
          warnings: [],
          createdAt: at,
          at,
        },
      ],
    },
    true,
  );
}

/** The seeded job's two runs, newest first. */
export function seedInventorySessions(job: BackupJob): Session[] {
  return [5, 29].map((hours, index) => {
    const startedAt = ago(hours);
    return {
      id: `sess-inventory-${index + 1}`,
      jobId: job.id,
      jobName: job.name,
      type: "inventory-backup",
      status: "success",
      backupType: "full",
      typeUnknown: true,
      startedAt,
      finishedAt: new Date(new Date(startedAt).getTime() + 41_000).toISOString(),
      durationSec: 41,
      progress: 100,
      processedGB: 0,
      transferredGB: 0,
      noByteCounters: true,
      throughputMBps: 0,
      vmCount: 0,
      vmResults: [],
      outcome: `Inventory backup of ${INVENTORY_NAME} stored in 1 of 1 repositories: ${JOB_REPOSITORY.name}`,
      triggeredBy: index === 0 ? "schedule" : "manual",
    };
  });
}

/* ------------------------------ the backups ------------------------------ */

interface HeldBackup {
  backup: InventoryBackup;
  members: InventoryBackupMember[];
  /** Which demo variant its files are: the newer one has an extra storage and a guest. */
  generation: number;
  /** Opens with any password: this server's own job password otherwise. */
  needsPassword: boolean;
}

const file = (path: string, size: number, extra: Partial<InventoryBackupMember> = {}): InventoryBackupMember => ({
  path,
  type: "file",
  size,
  link: null,
  mode: 0o640,
  uid: 0,
  gid: 33,
  mtime: Math.floor(Date.now() / 1000) - 86_400 * 9,
  how: "restore",
  secret: false,
  ...extra,
});

/** What a Proxmox VE backup holds, by the real member names. */
function pveMembers(nodes: string[], generation: number): InventoryBackupMember[] {
  const secret = { secret: true, mode: 0o600, gid: 0 };
  const members: InventoryBackupMember[] = [
    file("cluster/config.db", 98_304, { ...secret, how: "reference" }),
    file("cluster/corosync/authkey", 256, { ...secret, mode: 0o400 }),
    file("cluster/corosync/corosync.conf", 512 + nodes.length * 96, { gid: 0, mode: 0o644 }),
    file("cluster/pve/corosync.conf", 512 + nodes.length * 96),
    file("cluster/pve/datacenter.cfg", 84),
    file("cluster/pve/storage.cfg", generation > 1 ? 412 : 318),
    file("cluster/pve/user.cfg", 236),
    file("cluster/pve/jobs.cfg", 128),
    file("cluster/pve/ha/resources.cfg", 64),
    file("cluster/pve/ha/groups.cfg", 72),
    file("cluster/pve/firewall/cluster.fw", 190),
    file("cluster/pve/sdn/zones.cfg", 44),
    file("cluster/pve/sdn/vnets.cfg", 52),
    file("cluster/pve/pve-root-ca.pem", 2_017),
    file("cluster/pve/priv/authkey.key", 1_675, secret),
    file("cluster/pve/priv/pve-root-ca.key", 3_243, secret),
    file("cluster/pve/priv/shadow.cfg", 104, secret),
    file("cluster/pve/priv/token.cfg", generation > 1 ? 156 : 78, secret),
    {
      ...file("cluster/pve/local", 0),
      type: "link",
      link: `nodes/${nodes[0]}`,
      mode: 0o777,
    },
  ];
  nodes.forEach((node, index) => {
    const guests = index === 0 ? [101, 102, ...(generation > 1 ? [105] : [])] : [103, 104];
    for (const id of guests) members.push(file(`cluster/pve/nodes/${node}/qemu-server/${id}.conf`, 420 + id));
    members.push(
      file(`cluster/pve/nodes/${node}/pve-ssl.pem`, 1_850),
      file(`cluster/pve/nodes/${node}/pve-ssl.key`, 1_704, secret),
      file(`nodes/${node}/report.json`, 18_220 + generation * 37, { how: "reference", gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/hostname`, node.length + 1, { gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/hosts`, 312, { gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/hostid`, 4, { gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/network/interfaces`, 688, { gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/fstab`, 245, { gid: 0, mode: 0o644 }),
      file(`nodes/${node}/files/etc/ssh/ssh_host_ed25519_key`, 411, { ...secret }),
      file(`nodes/${node}/files/root/.ssh/id_rsa`, 2_602, { ...secret }),
      file(`nodes/${node}/files/root/.ssh/authorized_keys`, 1_148, { gid: 0, mode: 0o600 }),
    );
  });
  return members;
}

function makeBackup(
  repository: { id: string; name: string },
  location: string,
  inventory: { id: string; name: string; cluster: string; nodes: string[] },
  createdAt: string,
  generation: number,
  options: { thisServer: boolean; inCatalog: boolean; partial?: boolean; recoveryKey?: boolean },
): HeldBackup {
  const name = objectName(inventory.id, createdAt);
  const members = pveMembers(inventory.nodes, generation);
  const contentBytes = members.reduce((sum, m) => sum + m.size, 0);
  const answered = options.partial ? inventory.nodes.slice(0, -1) : inventory.nodes;
  return {
    generation,
    needsPassword: !options.thisServer,
    members: options.partial ? members.filter((m) => !m.path.startsWith(`nodes/${inventory.nodes.at(-1)}/`)) : members,
    backup: {
      repositoryId: repository.id,
      repositoryName: repository.name,
      name,
      location: `${location}${location.startsWith("s3://") ? "/" : "\\"}${name}.abrm`,
      inventoryId: inventory.id,
      inventoryName: inventory.name,
      catalogInventoryName: options.inCatalog ? inventory.name : null,
      inventoryInCatalog: options.inCatalog,
      createdAt,
      platform: "proxmox-ve",
      platformVersion: PVE_VERSION,
      productVersion: DEMO_VERSION,
      serverId: options.thisServer ? DEMO_SERVER_ID : OTHER_SERVER_ID,
      thisServer: options.thisServer,
      clusterName: inventory.cluster,
      nodeNames: inventory.nodes,
      parts: ["cluster", ...answered.map((n) => `nodes/${n}`)],
      counts: {
        files: members.filter((m) => m.type === "file").length,
        links: members.filter((m) => m.type === "link").length,
        guests: members.filter((m) => /\/qemu-server\/\d+\.conf$/.test(m.path)).length,
        nodes: answered.length,
      },
      contentBytes,
      archiveBytes: Math.round(contentBytes * 0.31),
      partial: Boolean(options.partial),
      opensWith: options.recoveryKey === false ? ["password"] : ["password", "recovery_key"],
      error: null,
    },
  };
}

/** The demo's changed lines of storage.cfg between the two generations. */
const STORAGE_DIFF = [
  "--- cluster/pve/storage.cfg",
  "+++ cluster/pve/storage.cfg",
  "@@ -14,3 +14,9 @@",
  " \tcontent images,rootdir",
  " \tsparse 1",
  " ",
  "+nfs: iso-share",
  "+\texport /srv/iso",
  "+\tpath /mnt/pve/iso-share",
  "+\tserver 10.40.0.20",
  "+\tcontent iso,vztmpl",
  "+",
];

/** The members that change on every run, as the appliance's Proxmox VE provider names them. */
const EACH_RUN = /^(?:nodes\/[^/]+\/report\.(?:json|txt)|cluster\/pve\/(?:nodes\/[^/]+\/lrm_status|ha\/manager_status))$/;

/** The demo's changed lines of a node's report, which are left out unless asked for by path. */
const reportDiff = (path: string) => [
  `--- a/${path}`,
  `+++ b/${path}`,
  "@@ -3,7 +3,7 @@",
  '   "node": {',
  '     "kernel": "6.8.12-4-pve",',
  '-    "uptime": 1893204,',
  '-    "loadavg": ["0.42", "0.51", "0.48"],',
  '+    "uptime": 1979611,',
  '+    "loadavg": ["0.37", "0.44", "0.46"],',
  '     "cpus": 32',
  "   },",
];

/** The backups each repository holds, and what reads and changes them. */
export function createSimInventoryBackups() {
  const prox = { id: INVENTORY_ID, name: INVENTORY_NAME, cluster: CLUSTER, nodes: NODES };
  const held: HeldBackup[] = [
    makeBackup(JOB_REPOSITORY, JOB_LOCATION, prox, ago(5), 2, { thisServer: true, inCatalog: true }),
    makeBackup(JOB_REPOSITORY, JOB_LOCATION, prox, ago(29), 1, { thisServer: true, inCatalog: true }),
    makeBackup(GONE_REPOSITORY, "s3://altastor-eu", GONE_INVENTORY, ago(24 * 47), 1, {
      thisServer: false,
      inCatalog: false,
      partial: false,
      recoveryKey: false,
    }),
  ];

  const find = (ref: InventoryBackupRef) =>
    held.find((h) => h.backup.repositoryId === ref.repositoryId && h.backup.name === ref.name);

  /** The appliance's answer to a secret: none for this server's backups, any
   *  of 8 characters or a recovery key for the other's. */
  const open = (ref: InventoryBackupRef, password: string | null): SimOutcome<HeldBackup> => {
    const found = find(ref);
    if (!found) return { ok: false, code: "inventory_backup_not_found", message: `Inventory backup ${ref.name} not found` };
    if (!found.needsPassword) return { ok: true, value: found };
    if (!password) {
      return {
        ok: false,
        code: "password_required",
        message: `Inventory backup ${ref.name} was made by another server: give its password or recovery key`,
      };
    }
    if (password.length < INVENTORY_BACKUP_MIN_PASSWORD && !password.startsWith("abrk1-")) {
      return { ok: false, code: "wrong_password", message: "The password or recovery key does not open this backup" };
    }
    return { ok: true, value: found };
  };
  const openedWith = (found: HeldBackup, password: string | null) =>
    !found.needsPassword && !password ? "job_password" : password?.startsWith("abrk1-") ? "recovery_key" : "password";

  const list = (filter: { inventoryId?: string; repositoryId?: string }): InventoryBackupList => {
    const items = held
      .map((h) => h.backup)
      .filter((b) => (!filter.inventoryId || b.inventoryId === filter.inventoryId) && (!filter.repositoryId || b.repositoryId === filter.repositoryId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const looked = filter.repositoryId
      ? [filter.repositoryId]
      : [...new Set(held.map((h) => h.backup.repositoryId))];
    return {
      items,
      repositories: looked.map((id) => ({
        id,
        name: held.find((h) => h.backup.repositoryId === id)?.backup.repositoryName ?? null,
        ok: true,
        backups: held.filter((h) => h.backup.repositoryId === id).length,
        error: null,
      })),
    };
  };

  const verify = (ref: InventoryBackupRef, password: string | null): SimOutcome<InventoryBackupCheck> => {
    const opened = open(ref, password);
    if (!opened.ok) return opened;
    const { members, backup } = opened.value;
    return {
      ok: true,
      value: {
        result: "ok",
        problems: [],
        openedWith: openedWith(opened.value, password),
        files: members.filter((m) => m.type === "file").length,
        links: members.filter((m) => m.type === "link").length,
        bytes: backup.contentBytes,
        partial: backup.partial,
        warnings: backup.partial ? [`Node ${backup.nodeNames.at(-1)} did not answer: its files are not in this backup`] : [],
      },
    };
  };

  const files = (ref: InventoryBackupRef, password: string | null): SimOutcome<InventoryBackupFiles> => {
    const opened = open(ref, password);
    if (!opened.ok) return opened;
    const { backup, members } = opened.value;
    return {
      ok: true,
      value: {
        openedWith: openedWith(opened.value, password),
        items: members,
        manifest: {
          cluster: { name: backup.clusterName, taken_from: backup.nodeNames[0], quorate: true },
          outcomes: [
            { node: backup.nodeNames[0], part: "cluster", status: "ok" },
            ...backup.nodeNames.map((node) => ({ node, part: `nodes/${node}`, status: "ok" })),
          ],
          versions: Object.fromEntries(backup.nodeNames.map((node) => [node, PVE_VERSION])),
          skipped: [{ path: "/etc/pve/firewall/backup-old.fw", reason: "larger than 8 MiB", node: backup.nodeNames[0] }],
        },
      },
    };
  };

  /** The demo download: a text file standing in for the tar.gz, which says what a real one holds. */
  const extract = (
    ref: InventoryBackupRef,
    password: string | null,
    paths?: string[],
  ): SimOutcome<{ filename: string; blob: Blob }> => {
    const opened = open(ref, password);
    if (!opened.ok) return opened;
    const chosen = opened.value.members.filter(
      (m) => !paths?.length || paths.some((p) => m.path === p || m.path.startsWith(`${p.replace(/\/$/, "")}/`)),
    );
    const text = [
      "Demo mode: a real server sends a tar.gz with these members, in clear.",
      "",
      ...chosen.map((m) => `${m.type === "link" ? `${m.path} -> ${m.link}` : m.path}\t${m.size}`),
      "",
    ].join("\n");
    return { ok: true, value: { filename: `${ref.name}.txt`, blob: new Blob([text], { type: "text/plain" }) } };
  };

  const diff = (
    ref: InventoryBackupRef,
    password: string | null,
    other?: { name: string; repositoryId: string; password?: string | null },
    paths?: string[],
  ): SimOutcome<InventoryBackupDiff> => {
    const opened = open(ref, password);
    if (!opened.ok) return opened;
    const one = opened.value;
    let two: HeldBackup | undefined;
    if (other) {
      const second = open({ repositoryId: other.repositoryId, name: other.name }, other.password ?? password);
      if (!second.ok) return second;
      two = second.value;
    } else {
      two = held
        .filter(
          (h) =>
            h.backup.repositoryId === one.backup.repositoryId &&
            h.backup.inventoryId === one.backup.inventoryId &&
            h.backup.createdAt < one.backup.createdAt,
        )
        .sort((a, b) => b.backup.createdAt.localeCompare(a.backup.createdAt))[0];
      if (!two) {
        return {
          ok: false,
          code: "no_earlier_backup",
          message: `Repository ${one.backup.repositoryName} holds no backup of the inventory before ${one.backup.name}`,
        };
      }
    }
    const [older, newer] = one.backup.createdAt < two.backup.createdAt ? [one, two] : [two, one];
    const wanted = (paths ?? []).map((p) => p.trim().replace(/^\/+|\/+$/g, ""));
    const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
    const unmatched = wanted.filter((p) => ![...older.members, ...newer.members].some((m) => under(m.path, p)));
    if (unmatched.length) {
      return { ok: false, code: "invalid_argument", message: `Nothing in the backup is under ${unmatched.join(", ")}` };
    }
    const chosen = (h: HeldBackup) =>
      new Map(h.members.filter((m) => !wanted.length || wanted.some((p) => under(m.path, p))).map((m) => [m.path, m]));
    const before = chosen(older);
    const after = chosen(newer);
    const changed: InventoryBackupChange[] = [];
    let unchanged = 0;
    for (const [path, member] of after) {
      const was = before.get(path);
      if (!was) continue;
      if (was.size === member.size && !EACH_RUN.test(path)) {
        unchanged += 1;
        continue;
      }
      const eachRun = EACH_RUN.test(path);
      const leftOut = eachRun && !wanted.length;
      changed.push({
        path,
        what: ["content"],
        secret: member.secret,
        sizes: member.secret ? null : [was.size, member.size],
        links: null,
        modes: null,
        owners: null,
        eachRun,
        diff:
          member.secret || leftOut
            ? null
            : eachRun
              ? reportDiff(path)
              : path === "cluster/pve/storage.cfg" && newer.generation > older.generation
                ? STORAGE_DIFF
                : null,
        diffNote: leftOut ? "changes on every run, lines left out" : eachRun ? "JSON, compared laid out over lines" : null,
      });
    }
    const side = (h: HeldBackup) => ({
      repositoryId: h.backup.repositoryId,
      repositoryName: h.backup.repositoryName,
      name: h.backup.name,
      createdAt: h.backup.createdAt,
    });
    return {
      ok: true,
      value: {
        from: side(older),
        to: side(newer),
        added: [...after.values()].filter((m) => !before.has(m.path)).map((m) => ({ path: m.path, secret: m.secret })),
        removed: [...before.values()].filter((m) => !after.has(m.path)).map((m) => ({ path: m.path, secret: m.secret })),
        changed,
        unchanged,
      },
    };
  };

  const guide = (
    ref: InventoryBackupRef,
    password: string | null,
    ask: InventoryBackupGuideRequest,
  ): SimOutcome<InventoryBackupGuide> => {
    const opened = open(ref, password);
    if (!opened.ok) return opened;
    const { backup } = opened.value;
    const nodes = backup.nodeNames;
    if ((ask.failure === "node" && !ask.node && nodes.length > 1) || (ask.node && !nodes.includes(ask.node))) {
      return {
        ok: false,
        code: "invalid_argument",
        message: ask.node ? `The backup holds no node ${ask.node}` : `Name the node: ${nodes.join(", ")}`,
      };
    }
    return { ok: true, value: demoGuide(backup, ask, openedWith(opened.value, password)) };
  };

  /** A run of the job: a new backup in each repository, the oldest beyond `keep` removed. */
  const run = (job: BackupJob): InventoryBackupResult[] => {
    const settings = job.inventoryBackup;
    if (!settings) return [];
    const at = new Date().toISOString();
    return settings.repositories.map((repository) => {
      const made = makeBackup(
        { id: repository.id, name: repository.name ?? repository.id },
        repository.id === JOB_REPOSITORY.id ? JOB_LOCATION : `/var/lib/abr/${repository.id}`,
        {
          id: settings.inventory.id ?? INVENTORY_ID,
          name: settings.inventory.name ?? INVENTORY_NAME,
          cluster: CLUSTER,
          nodes: NODES,
        },
        at,
        2,
        { thisServer: true, inCatalog: true, recoveryKey: settings.recoveryKey },
      );
      held.unshift(made);
      const ofIt = held
        .filter((h) => h.backup.repositoryId === repository.id && h.backup.inventoryId === made.backup.inventoryId)
        .sort((a, b) => b.backup.createdAt.localeCompare(a.backup.createdAt));
      const removed = ofIt.slice(settings.keep);
      for (const gone of removed) held.splice(held.indexOf(gone), 1);
      return {
        repositoryId: repository.id,
        repositoryName: repository.name,
        ok: true,
        message: null,
        name: made.backup.name,
        location: made.backup.location,
        sizeBytes: made.backup.archiveBytes,
        objectLock: false,
        removed: removed.map((h) => h.backup.name),
        held: [],
        warnings: [],
        createdAt: at,
        at,
      };
    });
  };

  return { list, verify, files, extract, diff, guide, run };
}

/* -------------------------------- guides --------------------------------- */

const FAILURES = [
  { id: "node", title: "A node is lost, the cluster runs", needs: ["node"], optional: [] },
  { id: "cluster", title: "The whole cluster or a single node is lost", needs: [], optional: [] },
  { id: "file", title: "A setting or a guest configuration was changed or deleted", needs: [], optional: ["path"] },
  { id: "database", title: "The cluster database of a node is damaged", needs: [], optional: ["node"] },
];

function demoGuide(
  backup: InventoryBackup,
  ask: InventoryBackupGuideRequest,
  openedWith: InventoryBackupGuide["openedWith"],
): InventoryBackupGuide {
  const node = ask.node ?? backup.nodeNames[0];
  const archive = `/root/${backup.name}.tar.gz`;
  const failure = FAILURES.find((f) => f.id === ask.failure) ?? FAILURES[0];
  const addressOf = (name: string) => `10.40.0.${11 + backup.nodeNames.indexOf(name)}`;
  const facts = [
    {
      title: "Cluster",
      facts: [
        { label: "Name", value: backup.clusterName ?? "—" },
        { label: "Nodes", value: backup.nodeNames.join("\n") },
        { label: "Proxmox VE", value: backup.platformVersion ?? "—" },
        { label: "Backup made", value: `${backup.createdAt.slice(0, 16).replace("T", " ")} UTC` },
      ],
    },
    ...backup.nodeNames.map((name) => ({
      title: `Node ${name}`,
      facts: [
        { label: "Address", value: addressOf(name) },
        { label: "Root file system", value: "ZFS (rpool)" },
        { label: "Network", value: "vmbr0 on eno1, 10.40.0.0/24" },
      ],
    })),
  ];
  const fetchStep = {
    title: "Download the backup's files to the node",
    where: "This web console",
    text: [
      "Open the backup's Files tab and download every file. Copy the archive to the node as root, for example with scp.",
      "The archive holds the cluster's keys in clear: delete it when you are done.",
    ],
    commands: [`scp ${backup.name}.tar.gz root@${addressOf(node)}:/root/`],
  };
  const stepsByFailure: Record<string, InventoryBackupGuide["steps"]> = {
    node: [
      {
        title: "Install Proxmox VE on the new machine",
        where: `New ${node}`,
        text: [
          `Install Proxmox VE ${backup.platformVersion} with the same host name, ${node}, and address, ${addressOf(node)}.`,
          "Do not join it to the cluster yet.",
        ],
        commands: [],
      },
      fetchStep,
      {
        title: "Remove the lost node from the cluster",
        where: backup.nodeNames.find((n) => n !== node) ?? "Another node",
        text: ["The cluster still lists the lost node. Remove it, and its key, before the new one joins."],
        commands: [
          `pvecm delnode ${node}`,
          `# The node's folder in /etc/pve stays: keep its guest configurations\nls /etc/pve/nodes/${node}/qemu-server/`,
        ],
      },
      {
        title: "Put the node's own files back",
        where: `New ${node}`,
        text: ["Its network, hosts and SSH files come from the backup; the rest is new."],
        commands: [
          "mkdir -p /root/abr-restore",
          `tar -xzf ${archive} -C /root/abr-restore nodes/${node}/files`,
          `cp /root/abr-restore/nodes/${node}/files/etc/network/interfaces /etc/network/interfaces`,
          `cp /root/abr-restore/nodes/${node}/files/etc/hosts /etc/hosts`,
          "ifreload -a",
        ],
      },
      {
        title: "Join the cluster",
        where: `New ${node}`,
        text: ["Join through a node that runs."],
        commands: [`pvecm add ${addressOf(backup.nodeNames.find((n) => n !== node) ?? node)} --link0 ${addressOf(node)}`],
      },
    ],
    cluster: [
      {
        title: "Install Proxmox VE on every node",
        where: backup.nodeNames.join(", "),
        text: [`Use version ${backup.platformVersion} and the names and addresses under Facts.`],
        commands: [],
      },
      fetchStep,
      {
        title: "Create the cluster again",
        where: node,
        text: [`Name it ${backup.clusterName}, as before, so that the storage and guest settings fit.`],
        commands: [`pvecm create ${backup.clusterName} --link0 ${addressOf(node)}`],
      },
      {
        title: "Put the cluster's settings back",
        where: node,
        text: ["Storage, users, HA, firewall and SDN come back through Proxmox's own files in /etc/pve."],
        commands: [
          "mkdir -p /root/pve-tree",
          `tar -xzf ${archive} --strip-components=2 -C /root/pve-tree cluster/pve`,
          "cp /root/pve-tree/storage.cfg /root/pve-tree/user.cfg /root/pve-tree/datacenter.cfg /etc/pve/",
          "cp -r /root/pve-tree/firewall /root/pve-tree/sdn /root/pve-tree/ha /etc/pve/",
          "pvesh set /cluster/sdn",
        ],
      },
      {
        title: "Join the other nodes",
        where: backup.nodeNames.slice(1).join(", ") || node,
        text: ["On each other node, once it is installed."],
        commands: backup.nodeNames.slice(1).map((n) => `pvecm add ${addressOf(node)} --link0 ${addressOf(n)}`),
      },
    ],
    file: [
      fetchStep,
      {
        title: "Compare the file with the current one",
        where: node,
        text: [
          ask.path
            ? `The backup's ${ask.path} is compared with the one on the node before anything changes.`
            : "Find the file in the backup's Files tab; the guide for a file names the command that puts it back.",
        ],
        commands: ask.path
          ? [
              `tar -xzf ${archive} -C /root/abr-restore ${ask.path}`,
              `diff -u /etc/pve/${ask.path.replace(/^cluster\/pve\//, "")} /root/abr-restore/${ask.path}`,
            ]
          : [],
      },
      {
        title: "Put it back",
        where: node,
        text: ["A file goes into /etc/pve only when Proxmox has no command for the setting."],
        commands: ask.path
          ? [`cp /root/abr-restore/${ask.path} /etc/pve/${ask.path.replace(/^cluster\/pve\//, "")}`]
          : ["# Choose a file first"],
      },
    ],
    database: [
      fetchStep,
      {
        title: "Stop the cluster file system",
        where: node,
        text: ["The node leaves the cluster's file system while its database is replaced."],
        commands: ["systemctl stop pve-cluster corosync", "mkdir -p /root/pve-cluster-before", "mv /var/lib/pve-cluster/config.db* /root/pve-cluster-before/"],
      },
      {
        title: "Put the database copy back",
        where: node,
        text: ["The backup's copy was checked when it was made."],
        commands: [
          `tar -xzf ${archive} -C /root/abr-restore cluster/config.db`,
          "install -m 0600 /root/abr-restore/cluster/config.db /var/lib/pve-cluster/config.db",
          "systemctl start corosync pve-cluster",
          "pvecm status",
        ],
      },
    ],
  };
  const steps = stepsByFailure[failure.id];
  const summary = [
    `${failure.title}: ${backup.clusterName}, from the backup of ${backup.createdAt.slice(0, 16).replace("T", " ")} UTC.`,
    "Follow the steps in order; each says where it runs.",
  ];
  const warnings = [
    "The archive you download holds the cluster's keys in clear. Keep it on the node only while you need it.",
    ...(failure.id === "cluster" ? ["Guests' disks are not in this backup: restore them from the VM backups."] : []),
  ];
  const text = [
    failure.title.toUpperCase(),
    "",
    ...summary,
    "",
    ...facts.flatMap((g) => [g.title, ...g.facts.map((f) => `  ${f.label}: ${f.value.replace(/\n/g, ", ")}`), ""]),
    ...warnings.map((w) => `! ${w}`),
    "",
    ...steps.flatMap((s, i) => [
      `${i + 1}. ${s.title}${s.where ? ` (${s.where})` : ""}`,
      ...s.text.map((t) => `   ${t}`),
      ...s.commands.map((c) => c.split("\n").map((l) => `   $ ${l}`).join("\n")),
      "",
    ]),
  ].join("\n");
  return { openedWith, failure: failure.id, title: failure.title, summary, facts, warnings, steps, failures: FAILURES, text };
}
