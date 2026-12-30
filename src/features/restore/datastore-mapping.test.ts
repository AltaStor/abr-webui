// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Which source datastore's target is sent as the default of a restore. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { RestoreSourceDisk } from "@/types";
import { defaultTargetGroup, sourceDatastoreGroups } from "./datastore-mapping";

const disk = (id: string, sourceDatastore: string | null) => ({ id, sourceDatastore }) as RestoreSourceDisk;

test("disks without a recorded datastore take the default, wherever they stand", () => {
  const groups = sourceDatastoreGroups([disk("a", "ds-01"), disk("b", null), disk("c", "ds-02")]);
  assert.equal(defaultTargetGroup(groups)?.name, "");
  assert.equal(defaultTargetGroup(groups)?.disks[0].id, "b");
});

test("the first datastore is the default when all are recorded", () => {
  assert.equal(defaultTargetGroup(sourceDatastoreGroups([disk("a", "ds-01"), disk("b", "ds-02")]))?.name, "ds-01");
  assert.equal(defaultTargetGroup([]), undefined);
});
