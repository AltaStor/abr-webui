// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { test } from "node:test";
import assert from "node:assert/strict";
import { dropInputOfOthers, dropKeptInput, keepInput, keptInput } from "./kept-input";

test("the input is there for the same user on the same page only", () => {
  keepInput("u1", "/jobs/new/backup", { name: "Nightly" });
  assert.deepEqual(keptInput("u1", "/jobs/new/backup"), { name: "Nightly" });
  assert.equal(keptInput("u1", "/jobs/7/edit"), null);
  assert.equal(keptInput("u2", "/jobs/new/backup"), null);
  assert.equal(keptInput(undefined, "/jobs/new/backup"), null);
  dropKeptInput();
  assert.equal(keptInput("u1", "/jobs/new/backup"), null);
});

test("a sign-in by another user drops the input for good", () => {
  keepInput("u1", "/jobs/new/backup", { name: "Nightly" });
  dropInputOfOthers("u1");
  assert.deepEqual(keptInput("u1", "/jobs/new/backup"), { name: "Nightly" });
  dropInputOfOthers("u2");
  assert.equal(keptInput("u1", "/jobs/new/backup"), null);
});
