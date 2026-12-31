// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { mayDo, type JobAction } from "@/lib/job-rights";
import type { JobType } from "@/types";

const ACTIONS: JobAction[] = ["run", "stop", "edit", "delete", "retention"];
const allowed = (grants: ReadonlySet<string> | "all", type: JobType) =>
  ACTIONS.filter((action) => mayDo(grants, action, type));

/** What the built-in roles hold of it (`python/srv/services/rbac.py`). */
const BACKUP_ADMINISTRATOR = new Set(["job.start", "session.stop", "job.edit", "job.delete", "job.retention"]);
const BACKUP_OPERATOR = new Set(["job.start", "session.stop"]);

describe("what a role may do to a job", () => {
  test("a Backup Administrator: everything, but nothing to a job whose backups hold a cluster's keys", () => {
    for (const type of ["backup", "backup-copy", "replication"] as const) {
      assert.deepEqual(allowed(BACKUP_ADMINISTRATOR, type), ACTIONS, type);
    }
    assert.deepEqual(allowed(BACKUP_ADMINISTRATOR, "inventory-backup"), []);
    // It runs and goes as any other; only its password takes the right to export.
    assert.deepEqual(allowed(BACKUP_ADMINISTRATOR, "config-backup"), ["run", "stop", "delete", "retention"]);
  });

  test("a Backup Operator starts and stops, but not such a job", () => {
    assert.deepEqual(allowed(BACKUP_OPERATOR, "backup"), ["run", "stop"]);
    assert.deepEqual(allowed(BACKUP_OPERATOR, "inventory-backup"), []);
  });

  test("the right to open inventory backups does not stand in for the others", () => {
    assert.deepEqual(allowed(new Set(["inventory_backup.open", "job.start"]), "inventory-backup"), ["run"]);
    assert.deepEqual(allowed("all", "inventory-backup"), ACTIONS);
  });
});
