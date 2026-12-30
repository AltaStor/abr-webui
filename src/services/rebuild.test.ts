// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Following a rebuild that runs on the server: only its session says how it
 * went, not a read of the session that failed. */
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { apiErrorMessage, ConnectionLostError, followRebuild } from "@/services/api.http";
import { FakeServer } from "../../test/server.ts";

const READ = "GET /sessions/rebuild-1";
const report = { repository_id: "repo-1", session_id: "rebuild-1", dry_run: false, sessions_found: 3 };

let server: FakeServer;
beforeEach(() => {
  server = new FakeServer();
});

/** Gives the answers one after the other, and the last one from then on. */
function answers(...list: (() => unknown)[]): void {
  server.on(READ, () => (list.length > 1 ? list.shift()! : list[0])());
}
const running = () => ({ state: "running" });
const noAnswer = () => {
  throw new TypeError("Failed to fetch");
};
const badGateway = () => new Response("<html>", { status: 502 });

describe("following a rebuild", () => {
  test("goes on after a break of the connection", async () => {
    answers(running, noAnswer, badGateway, noAnswer, running, noAnswer, () => ({ state: "completed", rebuild: report }));
    assert.equal((await followRebuild("rebuild-1", 0)).sessionId, "rebuild-1");
    assert.equal(server.sent("GET").length, 7);
  });

  test("a server that stays away is a lost connection, not a failed rebuild", async () => {
    answers(running, noAnswer);
    await assert.rejects(followRebuild("rebuild-1", 0), ConnectionLostError);
  });

  test("a rebuild that failed gives the server's reason", async () => {
    answers(() => ({ state: "failed", message: "Repository Repo One is not mounted" }));
    await assert.rejects(
      followRebuild("rebuild-1", 0),
      (err) => apiErrorMessage(err) === "Repository Repo One is not mounted",
    );
  });

  test("ends in every state in which the session is over", async () => {
    answers(() => ({ state: "completed_with_warnings", rebuild: report }));
    assert.ok(await followRebuild("rebuild-1", 0));
    for (const state of ["completed", "stopped", "canceled", "half-done"]) {
      answers(() => ({ state, rebuild: null }));
      await assert.rejects(followRebuild("rebuild-1", 0), (err) => Boolean(apiErrorMessage(err)), state);
    }
  });
});
