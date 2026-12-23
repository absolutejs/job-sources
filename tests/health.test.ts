import { beforeEach, expect, test } from "bun:test";
import { createJobSource } from "../src";
import { clearJobSourcesHealthLog, createJobSourcesHealthChecks } from "../src/health";
import { jobSourcesHealthEvents } from "../src/healthLog";

const events = () => jobSourcesHealthEvents("boards").map(({ key, kind }) => [key, kind]);
const board = { provider: "greenhouse", board: "example" } as const;
const list = (fetch: (url: string, init: RequestInit) => Promise<Response>, timeoutMs?: number) =>
  createJobSource({ fetch, timeoutMs }).list(board);
const hang = (_url: string, init: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
  );

beforeEach(clearJobSourcesHealthLog);

test("each list records its provider's outcome", async () => {
  const cases: [(url: string, init: RequestInit) => Promise<Response>, string][] = [
    [async () => new Response("PRIVATE", { status: 503 }), "down"],
    [async () => new Response("", { status: 429 }), "busy"],
    [async () => new Response("", { status: 404 }), "rejected"],
    [async () => new Response("<html>"), "protocol"],
    [
      async () => {
        throw new TypeError("fetch failed");
      },
      "down",
    ],
  ];
  for (const [fetch, kind] of cases) {
    clearJobSourcesHealthLog();
    expect((await list(fetch)).status).toBe("failed");
    expect(events()).toEqual([["greenhouse", kind]]);
  }
  clearJobSourcesHealthLog();
  expect((await list(async () => Response.json({ jobs: [] }))).status).toBe("complete");
  expect(events()).toEqual([["greenhouse", "success"]]);
});

test("our deadline is a timeout, the caller's cancel isn't recorded", async () => {
  const timedOut = await createJobSource({ fetch: hang, timeoutMs: 20000 }).list(board, AbortSignal.timeout(5));
  // A signal that's the caller's own, even one that fires on a timer, is a cancel.
  expect(timedOut.issues[0]?.code).toBe("cancelled");
  expect(events()).toEqual([]);
});

test("a stalled provider times out and fails the check after repeats", async () => {
  const source = createJobSource({ fetch: hang, timeoutMs: 20000 });
  const deadline = AbortSignal.timeout;
  AbortSignal.timeout = () => deadline.call(AbortSignal, 5);
  try {
    for (let i = 0; i < 3; i++) {
      const result = await source.list(board);
      expect(result.issues[0]?.code).toBe("timeout");
    }
  } finally {
    AbortSignal.timeout = deadline;
  }
  const [found] = createJobSourcesHealthChecks({ graceMs: 0 });
  const result = await found!.check();
  expect(result.status).toBe("fail");
  expect(result.message).toContain("in a row: it doesn't answer in time");
  expect(result.observed?.failing).toEqual(["greenhouse"]);
});
