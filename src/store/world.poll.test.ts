// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* How the live world keeps up with the server: what it asks for and when, what
 * it does with an error, and with a change made while it reads. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { jobRuns } from "@/lib/job-runs";
import { hasRead } from "@/store/selectors";
import { startWorld, stopWorld, useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { type Dict, FakeServer, refusal } from "../../test/server.ts";

let server: FakeServer;
const world = () => useWorldStore.getState();
const idleJob = (): BackupJob => world().jobs.find((j) => j.type === "backup" && j.state === "idle")!;
const stateOf = (id: string) => world().jobs.find((j) => j.id === id)?.state;
const asked = () => server.sent("GET").map((call) => call.path);

/** Lets everything that waits for an answer get it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
}
/** The time until the next poll of an idle console passes, and the poll is over. */
async function nextPoll(ms = 8_000): Promise<void> {
  mock.timers.tick(ms);
  await settle();
}
function showTab(shown: boolean): void {
  Object.assign(document, { hidden: !shown });
  document.dispatchEvent(new Event("visibilitychange"));
}
/** No run is going, so the console polls at its slow pace. */
function endRuns(): void {
  for (const session of server.list("/sessions")) {
    if (session.state !== "running" && session.state !== "queued") continue;
    Object.assign(session, { state: "completed", finished_at: session.started_at });
  }
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  server = new FakeServer();
  endRuns();
});
afterEach(() => {
  stopWorld();
  showTab(true);
  mock.timers.reset();
});

describe("what a poll asks for", () => {
  test("each list once, and the inventory and the backups only when they may have changed", async () => {
    await startWorld();
    const lists = ["/auth/me", "/dashboard/summary", "/inventories", "/jobs", "/repositories", "/sessions"];
    assert.deepEqual(asked().sort(), [...lists, "/backups", "/inventories/vms/tree"].sort());

    server.calls = [];
    await nextPoll();
    assert.deepEqual(asked().sort(), lists);

    // A run that ended may have written a restore point.
    server.list("/sessions").unshift({ ...server.list("/sessions")[0], id: "a-new-run", state: "completed" });
    server.calls = [];
    await nextPoll();
    assert.equal(asked().filter((path) => path === "/backups").length, 1);

    // Without any reason, once a minute.
    server.calls = [];
    for (let i = 0; i < 8; i++) await nextPoll();
    assert.equal(asked().filter((path) => path === "/inventories/vms/tree").length, 1);
  });

  test("the log only of the run on the screen", async () => {
    const [one, two] = server.list("/sessions");
    for (const session of [one, two]) {
      session.state = "running";
      server.on(`GET /sessions/${session.id}/log`, () => ({
        logs: [{ timestamp: "2026-12-30T10:00:00Z", level: "info", message: `log of ${session.id}` }],
      }));
    }
    await startWorld();
    await nextPoll();
    const logs = () => asked().filter((path) => path.endsWith("/log"));
    assert.deepEqual(logs(), []);

    const close = world().watchLog(String(one.id));
    await settle();
    assert.equal(world().liveLogs[String(one.id)].length, 1);
    await nextPoll();
    assert.deepEqual(logs(), [`/sessions/${one.id}/log`, `/sessions/${one.id}/log`]);

    close();
    assert.deepEqual(world().liveLogs, {});
    server.calls = [];
    await nextPoll();
    assert.deepEqual(logs(), []);
  });

  test("the whole log of a watched run once it is over, and then no more", async () => {
    const session = server.list("/sessions")[0];
    const id = String(session.id);
    session.state = "running";
    let written = 900;
    server.on(`GET /sessions/${id}/log`, () => ({
      logs: Array.from({ length: written }, (_, i) => ({ timestamp: "2026-12-30T10:00:00Z", level: "info", message: `line ${i}` })),
    }));
    await startWorld();
    const close = world().watchLog(id);
    await settle();
    assert.equal(world().liveLogs[id].length, 400);

    // The server writes the last lines in the step in which it ends the run.
    session.state = "failed";
    written = 901;
    await nextPoll();
    assert.equal(world().liveLogs[id].length, 901);
    assert.equal(world().liveLogs[id].at(-1)?.message, "line 900");

    server.calls = [];
    await nextPoll();
    assert.deepEqual(asked().filter((path) => path.endsWith("/log")), []);
    close();
    assert.deepEqual(world().liveLogs, {});
  });

  test("nothing from a hidden tab, and everything at once when it is shown again", async () => {
    await startWorld();
    showTab(false);
    server.calls = [];
    for (let i = 0; i < 5; i++) await nextPoll();
    assert.deepEqual(asked(), []);
    showTab(true);
    await settle();
    assert.ok(asked().includes("/jobs"));
  });

  test("nothing the role does not allow", async () => {
    const me = server.world["/auth/me"];
    me.permissions = ["inventory.view", "job.view", "session.view"];
    await startWorld();
    assert.deepEqual(asked().sort(), ["/auth/me", "/inventories", "/inventories/vms/tree", "/jobs", "/sessions"]);
    // Their protection is not known; they are not unprotected.
    assert.ok(world().vms.length > 0);
    assert.deepEqual([...new Set(world().vms.map((vm) => vm.protection))], ["unknown"]);
    assert.deepEqual(world().failedReads, []);
  });
});

const LISTS = ["environments", "hosts", "vms", "jobs", "sessions", "restorePoints", "repositories", "alerts"] as const;

describe("what a poll draws", () => {
  test("nothing when nothing changed", async () => {
    await startWorld();
    await nextPoll();
    const before = world();
    for (let i = 0; i < 8; i++) await nextPoll(); // the inventory and the backups too
    for (const list of LISTS) {
      assert.ok(before[list].length > 0, list);
      assert.equal(world()[list], before[list], list);
    }
    assert.equal(world().revision, before.revision);
  });

  test("only the entry that changed", async () => {
    await startWorld();
    await nextPoll();
    const { jobs, repositories, revision } = world();
    server.list("/jobs").find((job) => job.id === jobs[1].id)!.name = "renamed with the CLI";
    await nextPoll();
    assert.equal(world().jobs[1].name, "renamed with the CLI");
    assert.deepEqual(world().jobs.map((job, i) => job === jobs[i]), jobs.map((_, i) => i !== 1));
    assert.equal(world().repositories, repositories);
    assert.equal(world().revision, revision + 1);
  });

  test("entries that moved are the same ones", async () => {
    await startWorld();
    const [first] = world().sessions;
    server.list("/sessions").unshift({ ...server.list("/sessions")[0], id: "a-new-run", started_at: new Date().toISOString() });
    await nextPoll();
    assert.equal(world().sessions[0].id, "a-new-run");
    assert.equal(world().sessions[1], first);
  });
});

describe("a run with more VMs than a page has sessions", () => {
  const VMS = 150;
  const job = () => server.named("/jobs", "pve-b nightly");
  /** Starts a run of the job, a session for each VM. */
  function startRun(id: string, state = "running"): Dict[] {
    const started = new Date().toISOString();
    const sessions = Array.from({ length: VMS }, (_, i) => ({
      id: `${id}-${i}`,
      run_id: id,
      type: "backup",
      state,
      job: { id: job().id, name: job().name },
      vm_id: String(i),
      vm_name: `vm-${i}`,
      started_at: started,
      finished_at: state === "completed" ? started : null,
      resolved_backup_type: "Incremental",
    }));
    server.list("/sessions").unshift(...sessions);
    const vms = sessions.map((x) => ({ vm_id: x.vm_id, vm_name: x.vm_name, result: "running", session_ids: [x.id] }));
    job().last_run = { id, result: state === "completed" ? "success" : "running", started_at: started, vm_count: VMS, vms };
    return sessions;
  }
  const end = (sessions: Dict[]) => {
    for (const session of sessions) Object.assign(session, { state: "completed", finished_at: new Date().toISOString() });
    Object.assign(job().last_run as Dict, { result: "success", finished_at: new Date().toISOString() });
  };
  const open = () => world().sessions.filter((session) => session.status === "running").length;

  test("is read whole, also by a console opened in the middle of it", async () => {
    startRun("big");
    await startWorld();
    assert.equal(open(), VMS);
  });

  test("ends in the console, also when newer sessions push it off the page", async () => {
    await startWorld();
    const big = startRun("big");
    await nextPoll();
    assert.equal(open(), VMS);
    startRun("newer", "completed");
    end(big);
    await nextPoll();
    assert.equal(open(), 0);
    // And from now on only the newest page is read.
    server.calls = [];
    await nextPoll();
    assert.deepEqual(server.sent("GET", "/sessions").map(({ query }) => query.toString()), ["limit=100&offset=0"]);
  });

  test("leaves no gap after many sessions between two polls", async () => {
    await startWorld();
    const [before] = world().sessions;
    startRun("one", "completed");
    startRun("two", "completed");
    await nextPoll();
    const ids = world().sessions.map((session) => session.id);
    assert.equal(ids.length, new Set(ids).size);
    assert.equal(ids.indexOf(before.id), 2 * VMS);
  });

  test("Load older goes on where the page ended", async () => {
    startRun("oldest", "completed");
    mock.timers.setTime(Date.now() + 60_000);
    startRun("newest", "completed");
    await startWorld();
    assert.equal(world().sessions.length, 100);
    for (let i = 0; world().sessionsHasMore && i < 10; i++) await world().loadOlderSessions();
    assert.equal(world().sessions.length, server.list("/sessions").length);
  });

  test("the job's own history has whole runs only, however much the console has loaded", async () => {
    for (let i = 0; i < 4; i++) {
      startRun(`run-${i}`, "completed");
      mock.timers.setTime(Date.now() + 60_000);
    }
    await startWorld();
    const history = await world().readJobHistory(String(job().id));
    assert.equal(history.complete, false);
    assert.deepEqual(
      jobRuns(history.sessions).map((run) => [run.id, run.vmCount]),
      [["run-3", VMS], ["run-2", VMS], ["run-1", VMS]],
    );
  });
});

test("a session that is still going and has no run is read by itself, until the server has it no more", async () => {
  await startWorld();
  const restore = { ...server.list("/sessions").find((x) => x.type === "restore")!, id: "restore", run_id: null, state: "running" };
  server.list("/sessions").unshift(restore);
  await nextPoll();
  const page = Array.from({ length: 120 }, (_, i) => ({ ...restore, id: `verify-${i}`, type: "verify", state: "completed" }));
  server.list("/sessions").unshift(...page);
  await nextPoll();
  assert.equal(world().sessions.find((x) => x.id === "restore")?.status, "running");
  server.list("/sessions").splice(server.list("/sessions").indexOf(restore), 1);
  await nextPoll();
  assert.equal(world().sessions.some((x) => x.id === "restore"), false);
});

test("an alert is as old as when the console first saw it", async () => {
  await startWorld();
  const seen = world().alerts.map((alert) => alert.createdAt);
  assert.ok(seen.length > 0);
  await nextPoll();
  assert.deepEqual(world().alerts.map((alert) => alert.createdAt), seen);
});

describe("a list the server cannot give", () => {
  const broken = () => refusal(500, "runtime_error", "the catalog is locked");

  test("at the start: the rest loads, the page of that list goes on loading, and it comes later", async () => {
    server.on("GET /jobs", broken);
    await startWorld();
    assert.equal(world().mode, "live");
    assert.deepEqual(world().failedReads, [{ list: "jobs", message: "the catalog is locked", neverRead: true }]);
    assert.equal(world().connected, true);
    assert.equal(hasRead("jobs")(world()), false);
    assert.equal(hasRead("inventory", "backups")(world()), true);

    server.answers.clear();
    await nextPoll();
    assert.deepEqual(world().failedReads, []);
    assert.ok(hasRead("jobs")(world()) && world().jobs.length > 0);
  });

  test("later: what was read before stays, with the protection of the VMs", async () => {
    await startWorld();
    const { vms, hosts, restorePoints, repositories } = world();
    assert.ok(vms.some((vm) => vm.protection !== "unprotected"));
    for (const path of ["/inventories/vms/tree", "/backups", "/repositories"]) server.on(`GET ${path}`, broken);
    await nextPoll(61_000);
    assert.deepEqual(world().failedReads.map((read) => [read.list, read.neverRead]).sort(), [
      ["backups", false],
      ["inventory", false],
      ["repositories", false],
    ]);
    assert.deepEqual(
      { vms: world().vms, hosts: world().hosts, restorePoints: world().restorePoints, repositories: world().repositories },
      { vms, hosts, restorePoints, repositories },
    );
    assert.equal(world().connected, true);
  });

  test("no answer at all is a lost connection, until the server is back", async () => {
    await startWorld();
    const online = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await nextPoll();
    assert.deepEqual([world().connected, world().ready, world().failedReads], [false, true, []]);
    assert.ok(world().jobs.length > 0);
    globalThis.fetch = online;
    await nextPoll();
    assert.deepEqual([world().connected, world().failedReads], [true, []]);
  });
});

describe("a change made while the console reads", () => {
  /** The next read of `path` answers with what was there when it began, once
   *  `during` is over. */
  function slowly(path: string, during: () => Promise<unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      server.on(`GET ${path}`, async () => {
        server.answers.delete(`GET ${path}`);
        const before = structuredClone(server.world[path]);
        await during().then(resolve as () => void, reject);
        return before;
      });
    });
  }

  test("a job that is switched off stays off", async () => {
    await startWorld();
    const { id } = idleJob();
    server.on(`PATCH /jobs/${id}`, (call) =>
      Object.assign(server.list("/jobs").find((j) => j.id === id) as Dict, call.body, { status: "disabled" }),
    );
    const states: string[] = [];
    let unsubscribe = () => {};
    const changed = slowly("/jobs", async () => {
      await world().setJobEnabled(id, false);
      unsubscribe = useWorldStore.subscribe(() => void states.push(String(stateOf(id))));
    });
    await nextPoll();
    await changed;
    await settle();
    unsubscribe();
        assert.deepEqual([...new Set(states)], ["disabled"]);
  });

  test("a deleted repository stays away", async () => {
    await startWorld();
    const { id } = world().repositories[0];
    server.on(`DELETE /repositories/${id}`, () => {
      const all = server.list("/repositories");
      all.splice(all.findIndex((r) => r.id === id), 1);
      return {};
    });
    const changed = slowly("/repositories", () => world().deleteRepository(id));
    await nextPoll();
    await changed;
    await settle();
    assert.equal(world().repositories.some((r) => r.id === id), false);
  });

  test("what the server made of a start is read right after it", async () => {
    await startWorld();
    const { id } = idleJob();
    server.on(`POST /jobs/${id}/start`, () => ({ items: [{ id: "started" }] }));
    server.calls = [];
    await world().runJob(id);
    assert.equal(stateOf(id), "running");
    await settle();
    assert.ok(asked().includes("/sessions"));
  });
});
