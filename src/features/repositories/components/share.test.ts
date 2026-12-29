// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  draftToShare,
  formatUnc,
  lacksS3Keys,
  reachableFromHyperV,
  reachableFromPve,
  shareDraftChanged,
  shareDraftProblem,
  shareToDraft,
} from "./share.ts";

const saved = { server: "fs01", share: "backups/abr/daily", username: "CORP\\abr", hostUsername: null };

test("a folder inside the share is shown with backslashes, whichever way it is stored", () => {
  assert.equal(formatUnc(saved), "\\\\fs01\\backups\\abr\\daily");
  assert.equal(formatUnc({ ...saved, share: "backups\\abr\\daily" }), "\\\\fs01\\backups\\abr\\daily");
  assert.equal(formatUnc({ ...saved, share: "backups" }), "\\\\fs01\\backups");
});

test("an untouched share is not a change, nor is its path with the other slashes", () => {
  const draft = shareToDraft(saved);
  assert.equal(shareDraftChanged(draft, saved), false);
  assert.equal(shareDraftChanged({ ...draft, unc: "//fs01/backups/abr/daily" }, saved), false);
});

test("a new account or password keeps the share as it is stored", () => {
  const draft = { ...shareToDraft(saved), username: "CORP\\other", password: "secret" };
  assert.equal(shareDraftChanged(draft, saved), true);
  assert.deepEqual(draftToShare(draft, saved), {
    server: "fs01",
    share: "backups/abr/daily",
    username: "CORP\\other",
    password: "secret",
  });
});

test("only a share the server mounts itself needs an account", () => {
  const draft = { ...shareToDraft(null), unc: "\\\\fs01\\backups" };
  assert.equal(shareDraftProblem(draft), null);
  assert.equal(shareDraftProblem(draft, null, true), "accountRequired");
  assert.equal(shareDraftProblem({ ...draft, username: "abr" }, null, true), "password");
  assert.equal(shareDraftProblem({ ...draft, username: "abr", password: "secret" }, null, true), null);
  assert.equal(shareDraftProblem(shareToDraft(saved), saved, true), null);
});

test("another folder is a change", () => {
  const draft = { ...shareToDraft(saved), unc: "\\\\fs01\\backups\\abr\\weekly" };
  assert.equal(shareDraftChanged(draft, saved), true);
  assert.equal(draftToShare(draft, saved)?.share, "backups\\abr\\weekly");
});

test("only an S3 repository known to have no keys lacks them", () => {
  assert.equal(lacksS3Keys({ type: "object-lock-s3", s3HasKeys: false }), true);
  assert.equal(lacksS3Keys({ type: "object-lock-s3", s3HasKeys: true }), false);
  assert.equal(lacksS3Keys({ type: "object-lock-s3" }), false);
  assert.equal(lacksS3Keys({ type: "smb" }), false);
});

test("the hosts of every platform reach S3, and an SMB share they have an account for", () => {
  for (const reachable of [reachableFromHyperV, reachableFromPve]) {
    assert.equal(reachable({ type: "object-lock-s3" }), true);
    assert.equal(reachable({ type: "smb", share: saved }), true);
    assert.equal(reachable({ type: "smb", share: { ...saved, username: null } }), false);
    assert.equal(reachable({ type: "local" }), false);
  }
});
