// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the console does with the server's answers: the store as the pages use
 * it, against a server that answers as the real one. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { apiErrorMessage, getSession, isCertificateRefusal } from "@/services/api.http";
import { startWorld, stopWorld, useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { FakeServer, refusal } from "../../test/server.ts";

let server: FakeServer;

before(async () => {
  server = new FakeServer();
  await startWorld();
});
beforeEach(() => {
  server.answers.clear();
  server.calls = [];
});
after(stopWorld);

function firstJob(type: BackupJob["type"]): BackupJob {
  const job = useWorldStore.getState().jobs.find((j) => j.type === type && j.state !== "running");
  assert.ok(job, type);
  return job;
}

describe("the states the server reports", () => {
  const powerOf = (environmentId: string, id: string) =>
    useWorldStore.getState().vms.find((vm) => vm.environmentId === environmentId && vm.id === id)?.powerState;

  test("hosts: only one that answered is online, and one nothing is said of is unknown", () => {
    const hosts = useWorldStore.getState().hosts;
    assert.deepEqual(Object.fromEntries(hosts.map((host) => [host.name, host.status])), {
      HV1: "online",
      HV2: "disconnected",
      "pve-a1": "online",
      "pve-b1": "disconnected",
      esx1: "online",
      esx2: "maintenance",
      esx3: "disconnected",
      esx4: "unknown",
    });
  });

  test("a paused or saved VM is not a stopped one, on any platform", () => {
    const hyperv = "6e1b8f0e-0000-4000-8000-00000000000";
    const vsphere = "4221aaaa-0000-4000-8000-00000000000";
    assert.deepEqual([1, 2, 3, 4].map((n) => powerOf("inv-hv", `${hyperv}${n}`)), ["running", "paused", "suspended", "stopped"]);
    assert.deepEqual([1, 2, 3].map((n) => powerOf("inv-vc", `${vsphere}${n}`)), ["running", "stopped", "suspended"]);
    assert.deepEqual([powerOf("inv-pve-a", "100"), powerOf("inv-pve-a", "101"), powerOf("inv-pve-b", "102")], ["running", "paused", "stopped"]);
  });

  test("a rebuild that ended with warnings is a finished rebuild, not a queued backup", () => {
    const rebuild = useWorldStore.getState().sessions.find((s) => s.type === "repository-rebuild");
    assert.equal(rebuild?.status, "warning");
    assert.equal(rebuild?.jobName, "Rebuild · Repo One");
    assert.equal(rebuild?.jobId, "");
    assert.equal(rebuild?.repositoryId, server.named("/repositories", "Repo One").id);
  });

  test("a state this console does not know is over, not queued", async () => {
    const session = { ...server.list("/sessions")[0], id: "from-the-future", state: "half-done" };
    server.on("GET /sessions/from-the-future", () => session);
    assert.equal((await getSession("from-the-future")).status, "unknown");
  });
});

describe("starting a job", () => {
  test("two clicks are one start", async () => {
    const job = firstJob("backup");
    server.on(`POST /jobs/${job.id}/start`, () => ({ items: [{ id: "session-1" }] }));
    const { runJob } = useWorldStore.getState();
    const runs = Promise.all([runJob(job.id), runJob(job.id)]);
    assert.deepEqual(useWorldStore.getState().startingJobIds, [job.id]);
    assert.deepEqual(await runs, [
      { sessionId: "session-1", message: null },
      { sessionId: "session-1", message: null },
    ]);
    assert.deepEqual(useWorldStore.getState().startingJobIds, []);
    assert.equal(server.sent("POST").length, 1);
  });

  test("a refused start gives the server's reason, and the job can be started again", async () => {
    const job = firstJob("backup");
    const path = `POST /jobs/${job.id}/start`;
    server.on(path, () => refusal(409, "job_already_running", "Job Nightly is still running"));
    const { runJob } = useWorldStore.getState();
    assert.deepEqual(await runJob(job.id), { sessionId: null, message: "Job Nightly is still running" });
    assert.deepEqual(useWorldStore.getState().startingJobIds, []);
    server.on(path, () => ({ items: [{ id: "session-2" }] }));
    assert.equal((await runJob(job.id)).sessionId, "session-2");
  });
});

describe("restoring to a new location", () => {
  test("a failed read of the hosts and datastores is an error, not an empty list", async () => {
    server.on("GET /restore/context", () => refusal(502, "inventory_unavailable", "vcenter-01 did not answer"));
    await assert.rejects(
      useWorldStore.getState().getRestorePlacementOptions("point-1"),
      (err) => apiErrorMessage(err) === "vcenter-01 did not answer",
    );
  });
});

describe("adding an environment", () => {
  const input = {
    name: "lab",
    type: "vcenter" as const,
    endpoint: "vcenter.lab.example",
    username: "administrator@vsphere.local",
    password: "secret",
    insecure: false,
  };

  test("a certificate the server does not trust is told from a host that does not answer", async () => {
    const { createEnvironment } = useWorldStore.getState();
    for (const [reason, expected] of [["certificate", true], ["unreachable", false]] as const) {
      server.on("POST /inventories", () => refusal(422, "inventory_unreachable", "no", { reason }));
      await assert.rejects(createEnvironment(input), (err) => isCertificateRefusal(err) === expected);
    }
    assert.deepEqual(server.sent("POST", "/inventories").map((call) => call.body?.insecure), [false, false]);
  });
});
