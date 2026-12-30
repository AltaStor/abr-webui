// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* How the world starts: which one, and what a server that is not there leads to. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import type { FakeServer as Server } from "../../test/server.ts";

// What a visit to a console once left in the demo world opens with. It is read as
// the console loads.
window.location.search = "?world=sim";
localStorage.setItem("basalt.world-mode", "sim");
const { startWorld, stopWorld, useWorldStore } = await import("@/store/world");
const { FakeServer } = await import("../../test/server.ts");

let server: Server;

beforeEach(() => {
  server = new FakeServer();
});
afterEach(() => {
  stopWorld();
});

const noServer = async (): Promise<Response> => {
  throw new TypeError("fetch failed");
};

describe("the start of the console", () => {
  test("a server that does not answer is said so, and its data loads when it is back", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const online = globalThis.fetch;
    globalThis.fetch = noServer;
    await startWorld();
    const { mode, ready, unanswered, vms } = useWorldStore.getState();
    assert.deepEqual({ mode, ready, unanswered, vms }, { mode: "live", ready: false, unanswered: true, vms: [] });

    globalThis.fetch = online;
    const loaded = new Promise<void>((resolve) => {
      const unsubscribe = useWorldStore.subscribe((state) => {
        if (!state.ready) return;
        unsubscribe();
        resolve();
      });
    });
    t.mock.timers.tick(10_000);
    await loaded;
    assert.equal(useWorldStore.getState().unanswered, false);
    assert.ok(useWorldStore.getState().vms.length > 0);
  });

  test("a proxy that answers for a server that is down is not the server", async () => {
    globalThis.fetch = async () => new Response("<h1>502 Bad Gateway</h1>", { status: 502 });
    await startWorld();
    assert.equal(useWorldStore.getState().unanswered, true);
  });

  test("a production build has no demo world to open", async () => {
    await startWorld();
    assert.equal(useWorldStore.getState().mode, "live");
    assert.ok(server.sent("GET", "/jobs").length > 0);
    assert.equal(localStorage.getItem("basalt.world-mode"), null);
  });
});
