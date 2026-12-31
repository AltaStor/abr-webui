// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the console says of jobs that did not start. */
import assert from "node:assert/strict";
import { test } from "node:test";

import i18n, { loadTexts } from "@/i18n";
import { runsRefusedReason } from "./lib";

const refused = (name: string, message: string | null, state: "idle" | "disabled" = "idle") => ({
  job: { name, state, type: "backup" as const },
  run: { sessionId: null, message },
});

test("each reason is given once, after its jobs", async () => {
  await i18n.changeLanguage("en");
  await loadTexts(["jobs"]);
  assert.equal(
    runsRefusedReason([
      refused("Nightly", "The repository is full"),
      refused("Weekly", null, "disabled"),
      refused("SQL", "The repository is full"),
    ]),
    "Nightly, SQL: The repository is full\nWeekly: The job is disabled — enable it to run it.",
  );
});

test("a long selection names the first five", () => {
  const text = runsRefusedReason(Array.from({ length: 8 }, (_, i) => refused(`Job ${i + 1}`, "No answer")));
  assert.equal(text, "Job 1, Job 2, Job 3, Job 4, Job 5: No answer\n3 more did not start.");
});
