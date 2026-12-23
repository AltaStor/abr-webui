// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { test } from "node:test";

import { findVms } from "./vm-search.ts";

const vms = Array.from({ length: 205 }, (_, n) => ({ name: `app-${n + 1}`, guestOs: n % 2 ? "Debian" : "Windows" }));
const names = (search: string, list = vms) => findVms(list, search, 80).shown.map((vm) => vm.name);

test("a VM past the limit is found by its name", () => {
  assert.deepEqual(names("app-81"), ["app-81"]);
  assert.deepEqual(names("APP-205"), ["app-205"]);
});

test("without a search the first ones are offered, with the number of all", () => {
  const { shown, total } = findVms(vms, "", 80);
  assert.deepEqual([shown.length, shown[0].name, shown[79].name, total], [80, "app-1", "app-80", 205]);
});

test("the VM of that very name comes before the others that hold it, then the names that start with it", () => {
  const many = [...vms.map((vm) => ({ ...vm, name: `old-${vm.name}` })), { name: "app-1-copy", guestOs: "" }, { name: "app-1", guestOs: "" }];
  assert.deepEqual(names("app-1", many).slice(0, 3), ["app-1", "app-1-copy", "old-app-1"]);
});

test("the guest system is searched too, and all matches are counted", () => {
  const { shown, total } = findVms(vms, "debian", 80);
  assert.deepEqual([shown.length, total], [80, 102]);
});
