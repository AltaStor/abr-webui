// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the console does with the server's answers: the store as the pages use
 * it, against a server that answers as the real one. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { apiErrorMessage, isCertificateRefusal } from "@/services/api.http";
import { setWorldMode, stopWorld, useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { FakeServer, refusal } from "../../test/server.ts";

let server: FakeServer;

before(async () => {
  server = new FakeServer();
  await setWorldMode("live");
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
