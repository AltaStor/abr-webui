// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The edit of an S3 repository's connection: what is sent, and what is asked for first. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { s3Changes, s3DraftProblem, s3TestConfig, s3ToDraft } from "./s3";

const SAVED = {
  bucket: "backups",
  prefix: "abr",
  region: "eu-central-1",
  endpointUrl: "https://s3.example.com",
  accessKeyMasked: "AK****90",
  pathStyle: true,
  verifyTls: false,
};
const draft = (over = {}) => ({ ...s3ToDraft(SAVED), ...over });

test("an untouched form changes nothing", () => {
  assert.equal(s3Changes(draft(), SAVED), null);
  assert.equal(s3DraftProblem(draft(), { s3: SAVED, s3HasKeys: false }), null, "a rename needs no keys");
});

test("only what was typed is sent", () => {
  assert.deepEqual(s3Changes(draft({ secretKey: "s" }), SAVED), { secretKey: "s" });
  assert.deepEqual(s3Changes(draft({ endpointUrl: "https://new.example.com " }), SAVED), {
    endpointUrl: "https://new.example.com",
  });
  assert.deepEqual(s3Changes(draft({ endpointUrl: "" }), SAVED), { endpointUrl: "", pathStyle: false });
});

test("a repository without keys is asked for both", () => {
  const repo = { s3: { ...SAVED, accessKeyMasked: "" }, s3HasKeys: false };
  assert.equal(s3DraftProblem(draft({ accessKey: "AK" }), repo), "keys");
  assert.equal(s3DraftProblem(draft({ endpointUrl: "https://new.example.com" }), repo), "keys");
  assert.equal(s3DraftProblem(draft({ accessKey: "AK", secretKey: "s" }), repo), null);
});

test("a new access key needs its secret, a new secret does not need the key", () => {
  const repo = { s3: SAVED, s3HasKeys: true };
  assert.equal(s3DraftProblem(draft({ accessKey: "AK" }), repo), "secret");
  assert.equal(s3DraftProblem(draft({ secretKey: "s" }), repo), null);
  assert.equal(s3DraftProblem(draft({ endpointUrl: "s3.example.com" }), repo), "endpoint");
});

test("the test takes the saved connection with the typed keys", () => {
  assert.equal(s3TestConfig(draft({ secretKey: "s" }), SAVED), null);
  assert.deepEqual(s3TestConfig(draft({ accessKey: " AK ", secretKey: "s" }), SAVED), {
    bucket: "backups",
    prefix: "abr",
    region: "eu-central-1",
    endpointUrl: "https://s3.example.com",
    accessKey: "AK",
    secretKey: "s",
    pathStyle: true,
    verifyTls: false,
  });
});
