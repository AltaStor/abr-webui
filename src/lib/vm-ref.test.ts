// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Two Proxmox VE clusters that both have a VM 100, and backups of one of them. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { setWorldMode, stopWorld, useWorldStore } from "@/store/world";
import type { VM } from "@/types";
import { FakeServer } from "../../test/server.ts";
import { jobCoversVm } from "./backup-copy";
import { findVm, isPointOf } from "./vm-ref";

before(async () => {
  new FakeServer();
  await setWorldMode("live");
});
after(stopWorld);

function vm100(environmentId: string): VM {
  const vm = findVm(useWorldStore.getState().vms, "100", environmentId);
  assert.ok(vm);
  return vm;
}

test("only the VM that was backed up counts as protected", () => {
  const [web, dns] = [vm100("inv-pve-b"), vm100("inv-pve-a")];
  assert.deepEqual([web.name, web.restorePointCount], ["web", 1]);
  assert.notEqual(web.protection, "unprotected");
  assert.deepEqual([dns.name, dns.restorePointCount, dns.protection, dns.lastBackupAt], ["dns", 0, "unprotected", null]);
});

test("a restore point and a job belong to the VM of their environment", () => {
  const world = useWorldStore.getState();
  const [web, dns] = [vm100("inv-pve-b"), vm100("inv-pve-a")];
  const point = world.restorePoints.find((p) => p.vmId === "100");
  const nightly = world.jobs.find((j) => j.name === "pve-b nightly");
  assert.ok(point && nightly);
  assert.deepEqual([isPointOf(point, web), isPointOf(point, dns)], [true, false]);
  assert.deepEqual([jobCoversVm(nightly, web, world), jobCoversVm(nightly, dns, world)], [true, false]);
});

test("a copy job covers the VMs its sources back up, not others of the same ID", () => {
  const world = useWorldStore.getState();
  const copy = world.jobs.find((j) => j.name === "copy monthly");
  const covered = world.vms.filter((vm) => copy && jobCoversVm(copy, vm, world)).map((vm) => vm.name);
  assert.deepEqual(covered, ["sql"]);
});
