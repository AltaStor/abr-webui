// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Environment, Host, VM } from "@/types";
import { buildTree, collectVmKeys, findNode } from "./topology";

const environment = { id: "env", name: "Lab", hypervisor: "vmware" } as Environment;
const host = (id: string) => ({ id, name: id, environmentId: "env", cluster: "Standalone", status: "online" }) as Host;
const vm = (id: string, hostId: string) => ({ id, name: id, environmentId: "env", hostId, protection: "unprotected" }) as VM;

test("a node chosen before a scan holds what the scan found", () => {
  const before = buildTree([environment], [], []);
  const chosen = findNode(before, "env")!.key;
  assert.deepEqual(collectVmKeys(findNode(before, chosen)!), []);

  const hosts = [host("esx1"), host("esx2")];
  const scanned = buildTree([environment], hosts, [vm("a", "esx1"), vm("b", "esx1")]);
  assert.deepEqual(collectVmKeys(findNode(scanned, chosen)!), ["env/a", "env/b"]);

  // A VM that moved off the chosen host is no longer among its VMs.
  const moved = buildTree([environment], hosts, [vm("a", "esx1"), vm("b", "esx2")]);
  assert.deepEqual(collectVmKeys(findNode(moved, "esx1")!), ["env/a"]);
  assert.equal(findNode(buildTree([], [], []), chosen), null);
});
