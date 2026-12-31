// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Signing in and out: what ends a session, and what it leaves in the browser. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { saveIdleTimeout, savedIdleTimeout } from "@/lib/idle-timeout";
import { queryClient } from "@/lib/query";
import { getSystemClock } from "@/services/api.http";
import { useAuthStore } from "@/store/auth";
import { useEventAlertsStore } from "@/store/notifications.local";
import { startWorld, stopWorld } from "@/store/world";
import type { Alert } from "@/types";
import { FakeServer, refusal } from "../../test/server.ts";

let server: FakeServer;
const auth = () => useAuthStore.getState();
const bell = () => useEventAlertsStore.getState().alerts.map((a) => a.id);
const alert = (id: string) => ({ id, createdAt: "2026-12-30T10:00:00Z", read: false }) as Alert;

const account = (id: string) => ({ id, name: id, role: "administrator", password_policy_exempt: false });
const signIn = async (id: string) => {
  server.on("POST /auth/login", () => ({
    token: `token-${id}`,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    user: account(id),
  }));
  assert.equal(await auth().login(id, "right"), true);
};

before(async () => {
  server = new FakeServer();
  await startWorld();
});
beforeEach(() => signIn("anna"));
after(stopWorld);

test("a wrong current password is told and does not end the session", async () => {
  server.on("POST /auth/change-password", () => refusal(401, "invalid_credentials", "Current password is incorrect."));
  assert.equal(await auth().changePassword("wrong", "a-new-password"), false);
  assert.equal(auth().status, "signed-in");
  assert.equal(auth().error, "Current password is incorrect.");
});

test("a session the server dropped is over", async () => {
  server.on("GET /system/clock", () => refusal(401, "unauthorized"));
  await assert.rejects(getSystemClock());
  assert.equal(auth().status, "signed-out");
  assert.equal(auth().signOutNotice?.reason, "ended");
});

test("signing out does not wait for the server, which is told with the session's token", async () => {
  server.on("POST /auth/logout", () => new Promise(() => undefined));
  queryClient.setQueryData(["users"], ["anna", "ben"]);
  await auth().logout();
  assert.equal(auth().status, "signed-out");
  assert.equal(auth().signOutNotice, null);
  assert.equal(queryClient.getQueryData(["users"]), undefined);
  assert.equal(server.sent("POST", "/auth/logout").at(-1)?.headers.authorization, "Bearer token-anna");
});

test("a late refusal of the last session leaves the new one alone", async () => {
  let answer!: (late: Response) => void;
  server.on("GET /system/clock", () => new Promise((resolve) => (answer = resolve)));
  const late = getSystemClock();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await auth().logout();
  await signIn("ben");
  answer(refusal(401, "unauthorized"));
  await assert.rejects(late);
  assert.equal(auth().status, "signed-in");
});

test("the bell is the user's own", async () => {
  useEventAlertsStore.getState().raise(alert("run-1"));
  await auth().logout();
  assert.deepEqual(bell(), []);
  await signIn("ben");
  assert.deepEqual(bell(), []);
  useEventAlertsStore.getState().raise(alert("run-2"));
  await signIn("anna");
  assert.deepEqual(bell(), ["run-1"]);
});

test("a session the computer's clock calls over is used until the server says so", async () => {
  // The computer is hours ahead: by its clock the stored session ran out.
  const stored = { ...JSON.parse(sessionStorage.getItem("basalt.session")!), expiresAt: new Date(Date.now() - 3_600_000).toISOString() };
  sessionStorage.setItem("basalt.session", JSON.stringify(stored));
  auth().adoptUser({ ...auth().user!, name: "Anna B." });
  assert.equal(auth().user?.name, "Anna B.");
  assert.equal(JSON.parse(sessionStorage.getItem("basalt.session")!).user.name, "Anna B.");
  assert.equal(auth().status, "signed-in");
});

test("an inactivity timeout the server refuses does not keep anyone out", async () => {
  await auth().logout();
  saveIdleTimeout("anna", 7200);
  server.on("POST /auth/login", ({ body }) =>
    (body as { duration_seconds?: number }).duration_seconds
      ? refusal(422, "invalid_session_duration", "Session duration must be between 300 and 3600 seconds.")
      : { token: "token", expires_at: new Date(Date.now() + 1_800_000).toISOString(), user: account("anna") },
  );
  assert.equal(await auth().login("anna", "right", savedIdleTimeout("anna")), true);
  assert.equal(auth().idleTimeoutSec, 1800);
  assert.equal(savedIdleTimeout("anna"), undefined);
});
