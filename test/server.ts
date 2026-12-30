// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A server for tests: it answers what the real one answered for the catalog of
 * test/answers/make.py, and notes what it was asked. */
import { setAuthToken } from "@/services/api.http";
import world from "./answers/world.json";

export interface Call {
  method: string;
  /** Without "/api/v1" and the query. */
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

type Answer = (call: Call) => unknown;

export type Dict = Record<string, unknown>;

/** An answer that is an error, as the server words one. */
export function refusal(status: number, code: string, message = code, details?: Dict): Response {
  return new Response(JSON.stringify({ error: { code, message, details } }), { status });
}

export class FakeServer {
  calls: Call[] = [];
  /** Answers by "METHOD /path" that go before the recorded ones. */
  readonly answers = new Map<string, Answer>();
  /** Its state, one list per path; a test changes it as another user would. */
  readonly world = structuredClone(world) as unknown as Record<string, Dict>;

  /** Takes the place of the network, with somebody signed in. */
  constructor() {
    setAuthToken("test-session");
    globalThis.fetch = (input, init) => this.answer(String(input), init);
  }

  on(call: string, answer: Answer): void {
    this.answers.set(call, answer);
  }

  list(path: string): Dict[] {
    return Object.values(this.world[path]).find(Array.isArray) as Dict[];
  }

  named(path: string, name: string): Dict {
    const found = this.list(path).find((item) => item.name === name);
    if (!found) throw new Error(`no ${name} in ${path}`);
    return found;
  }

  sent(method: string, path?: string): Call[] {
    return this.calls.filter((call) => call.method === method && (!path || call.path === path));
  }

  private async answer(address: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(address, "https://backup.example");
    const call: Call = {
      method: init.method ?? "GET",
      path: url.pathname.replace("/api/v1", ""),
      query: url.searchParams,
      body: typeof init.body === "string" ? (JSON.parse(init.body) as Dict) : undefined,
      headers: init.headers as Record<string, string>,
    };
    this.calls.push(call);
    const own = this.answers.get(`${call.method} ${call.path}`);
    // Like a real one, it does not answer within the same turn.
    await new Promise((resolve) => setImmediate(resolve));
    init.signal?.throwIfAborted();
    const answer = own ? await own(call) : this.recorded(call);
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer));
  }

  /** GET /sessions: newest first, by the filters the console uses. */
  private sessions({ query }: Call): Dict {
    const [run, job] = [query.get("run_id"), query.get("job")];
    const found = this.list("/sessions").filter(
      (session) => (!run || session.run_id === run) && (!job || (session.job as Dict | null)?.name === job),
    );
    const offset = Number(query.get("offset") ?? 0);
    const items = found.slice(offset, offset + Number(query.get("limit") ?? found.length));
    return { items, total: found.length };
  }

  private recorded(call: Call): unknown {
    const [, collection, id] = call.path.split("/");
    if (call.method === "GET" && call.path === "/sessions") return this.sessions(call);
    if (call.method === "GET" && this.world[call.path]) return this.world[call.path];
    const item = this.world[`/${collection}`] && this.list(`/${collection}`).find((one) => one.id === id);
    if (item) return item;
    return refusal(404, "not_found");
  }
}
