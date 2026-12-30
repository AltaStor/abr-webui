// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A job opened in the form and saved again, from the server's answer to the
 * request the server gets back. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { setWorldMode, stopWorld, useWorldStore } from "@/store/world";
import type { BackupJob } from "@/types";
import { FakeServer, type Dict } from "../../../test/server.ts";
import { copySettingsOf, formOf, jobPatch, jobScope, type FormExtras, type FormState, type JobTypeChoice } from "./job-form";

let server: FakeServer;

before(async () => {
  server = new FakeServer();
  await setWorldMode("live");
});
after(stopWorld);

function jobNamed(name: string): BackupJob {
  const job = useWorldStore.getState().jobs.find((j) => j.name === name);
  assert.ok(job, name);
  return job;
}

/** The jobs this form edits: backup, backup copy and replication. */
function formJobs(): BackupJob[] {
  const jobs = useWorldStore.getState().jobs.filter((j) => j.type !== "config-backup");
  assert.ok(jobs.length > 20);
  return jobs;
}

/** The form's own part of a save, for a job nobody has touched. */
function untouched(job: BackupJob, form: FormState): FormExtras & { job: BackupJob } {
  const { vms, jobs, repositories, environments } = useWorldStore.getState();
  const scope = job.type === "backup" ? jobScope(job, vms) : [];
  const repl = job.replication;
  return {
    kind: job.type as JobTypeChoice,
    job,
    name: job.name,
    scope,
    copiedVmIds: job.type === "backup-copy" ? job.vmIds : [],
    quiesceFailure: job.options.onQuiesceFailure,
    proxmox: scope.some((vm) => environments.find((e) => e.id === vm.environmentId)?.hypervisor === "proxmox"),
    copy: job.type === "backup-copy" ? copySettingsOf(form, jobs, repositories) : undefined,
    replication: repl
      ? {
          sourceJobId: form.sourceJobId,
          sourceVmId: repl.sourceVm?.id,
          targetEnvironmentId: form.targetEnvironmentId,
          targetHost: form.targetHostId,
          targetDatastore: form.targetDatastoreId,
          networkMap: repl.networkMap,
          replicaName: form.replicaName,
          runAfterSource: form.runAfterSource,
          startPointId: form.startPointId || null,
          scheduled: form.replScheduled,
          placementLocked: false,
        }
      : undefined,
    replicationRepositoryId: job.repositoryId,
  };
}

/** Saves the job after `edit` and gives what the server got. */
async function save(
  job: BackupJob,
  edit: (form: FormState) => Partial<FormState> = () => ({}),
  extras: Partial<FormExtras> = {},
): Promise<Dict | undefined> {
  server.calls = [];
  server.on(`PATCH /jobs/${job.id}`, () => server.named("/jobs", job.name));
  const opened = formOf(job);
  const form = { ...opened, ...edit(opened) };
  await useWorldStore.getState().updateJob(job.id, jobPatch(form, { ...untouched(job, form), ...extras }), job);
  const sent = server.sent("PATCH");
  assert.ok(sent.length <= 1);
  return sent[0]?.body;
}

describe("a job saved without a change", () => {
  test("sends nothing, whatever its kind, schedule and platform", async () => {
    for (const job of formJobs()) {
      assert.equal(await save(job), undefined, job.name);
    }
  });
});

describe("a renamed job", () => {
  test("sends its name alone, whatever its kind, schedule and platform", async () => {
    for (const job of formJobs()) {
      assert.deepEqual(await save(job, undefined, { name: "Renamed" }), { name: "Renamed" }, job.name);
    }
  });
});

describe("the schedule", () => {
  const schedule = async (name: string, edit: Partial<FormState>) => (await save(jobNamed(name), () => edit))?.schedule;

  test("goes out as picked", async () => {
    assert.deepEqual(await schedule("monthly", { preset: "daily", atTime: "05:00" }), {
      schedule_type: "daily",
      start_time: "05:00",
      timezone: "UTC",
    });
    assert.deepEqual(await schedule("pve-b nightly", { preset: "every4h" }), {
      schedule_type: "periodic",
      interval_minutes: 240,
      timezone: "UTC",
    });
  });

  test("keeps its interval, days and expression when only its zone moves", async () => {
    const scheduled = formJobs().filter((job) => server.named("/jobs", job.name).schedule);
    assert.ok(scheduled.length > 15);
    for (const job of scheduled) {
      const { type, time, days, every: _every, enabled, ...rest } = server.named("/jobs", job.name).schedule as Dict;
      const inWeekOrder = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
      assert.deepEqual(
        await schedule(job.name, { timezone: "Asia/Tokyo" }),
        {
          schedule_type: type,
          ...(time ? { start_time: time } : {}),
          ...(days ? { weekdays: inWeekOrder.filter((day) => (days as string[]).includes(day)) } : {}),
          ...rest,
          timezone: "Asia/Tokyo",
          ...(enabled ? {} : { enabled: false }),
        },
        job.name,
      );
    }
  });

  test("of a disabled job goes out switched off", async () => {
    assert.deepEqual(await schedule("disabled", { atTime: "05:00" }), {
      schedule_type: "daily",
      start_time: "05:00",
      timezone: "UTC",
      enabled: false,
    });
  });

  test("taken away is null", async () => {
    assert.equal(await schedule("cron", { preset: "manual" }), null);
  });
});

describe("the VMs", () => {
  const vm = (environmentId: string, name: string) => {
    const found = useWorldStore.getState().vms.find((v) => v.environmentId === environmentId && v.name === name);
    assert.ok(found, name);
    return found;
  };

  test("of two clusters with the same IDs stay apart", async () => {
    const job = jobNamed("pve-b nightly");
    assert.deepEqual(
      jobScope(job, useWorldStore.getState().vms).map((v) => v.name),
      ["web"],
    );
    assert.deepEqual(await save(job, undefined, { scope: [vm("inv-pve-b", "web"), vm("inv-pve-b", "db")] }), {
      vms: ["100", "102"],
    });
    assert.deepEqual(await save(job, undefined, { scope: [vm("inv-pve-a", "dns")] }), {
      vms: ["100"],
      inventory_id: "inv-pve-a",
    });
  });

  test("the inventory no longer has are named, and stay until taken out", async () => {
    const job = jobNamed("vm gone");
    const { vms } = useWorldStore.getState();
    assert.deepEqual(
      jobScope(job, vms).map((v) => v.name),
      ["new", "app"],
    );
    assert.deepEqual(await save(job, undefined, { scope: [vm("inv-vc", "app")] }), { vms: [vm("inv-vc", "app").id] });
  });
});

describe("the quiescing fallback", () => {
  test("shown is the server's, also when the job never set one", () => {
    assert.equal(jobNamed("weekly in tallinn").options.onQuiesceFailure, "crash_consistent");
    assert.equal(jobNamed("hyper-v chosen").options.onQuiesceFailure, "fail");
    assert.equal(jobNamed("every hour").options.onQuiesceFailure, "fail");
  });

  test("goes out once changed", async () => {
    assert.deepEqual(await save(jobNamed("weekly in tallinn"), undefined, { quiesceFailure: "fail" }), {
      task_parameters: { on_quiesce_failure: "fail" },
    });
  });
});
