import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { collector, createAvatarLoader } from "../src/collect.mjs";

const empty = {
  worktrees: [],
  agents: [],
  bots: [{ name: "Atlas" }],
  chats: [],
  items: [],
  workers: [],
};

function pages(t, field, fault, timeout) {
  const calls = [];
  const row = (n) =>
    field === "items"
      ? { uid: "i" + n, number: n, status: "working", title: "Item " + n }
      : {
          dispatchId: "w" + n,
          liveness: "live",
          state: "working",
          agent: "worker" + n,
        };
  const poll = collector(
    async (_, args) => {
      if (args[1] !== (field === "items" ? "item" : "worker-list"))
        return empty;
      calls.push(args);
      if (!args.at(-1).startsWith("--cursor="))
        return {
          [field]: Array.from({ length: 50 }, (_, i) => row(i + 1)),
          nextCursor: "123:50",
        };
      if (fault === "throw") throw Error("page failed");
      if (fault === "timeout") return new Promise(() => {});
      return {
        [field]: [row(50), row(51)],
        ...(fault === "repeat" && { nextCursor: "123:50" }),
        ...(fault === "warning" && { warnings: ["incomplete"] }),
        ...(fault === "truncated" && { truncated: true }),
      };
    },
    (result) => result,
    timeout,
  );
  t.after(() => poll.dispose());
  return {
    calls,
    read: (fresh = false) => poll("local", fresh),
    recover: () => {
      fault = null;
    },
  };
}

for (const field of ["items", "workers"]) {
  test(
    "P1-05 " +
      field +
      " returns unique IDs through page 2 and caches complete items only",
    async (t) => {
      const f = pages(t, field);
      const result = await f.read();
      assert.equal(result.partial, false);
      assert.equal(result.rows.length, 51);
      assert.equal(result.rows.at(-1).id, field === "items" ? "i51" : "w51");
      assert.equal(f.calls[1].at(-1), "--cursor=123:50");
      assert.equal((await f.read()).rows.length, 51);
      assert.equal(f.calls.length, field === "items" ? 2 : 4);
    },
  );
  for (const fault of ["throw", "repeat", "warning", "truncated", "timeout"])
    test(
      "P1-05 " + field + " partial page is never cached on " + fault,
      async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
        const f = pages(t, field, fault, 250);
        const read = f.read();
        await flush();
        t.mock.timers.tick(200);
        const result = await read;
        assert.ok(result.online && result.partial);
        assert.equal(f.calls.length, 2);
        assert.equal(
          result.rows.length,
          ["throw", "timeout"].includes(fault) ? 50 : 51,
        );
        assert.deepEqual(
          result.failedItems,
          field === "items" ? ["Atlas"] : [],
        );
        f.recover();
        const full = await f.read();
        assert.equal(full.partial, false);
        assert.equal(full.rows.length, 51);
        assert.equal(f.calls.length, 4);
      },
    );
}

test("P2-01 four hung reads on A and B release their slots in time for C", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const hung = [];
  const poll = collector(
    async (_, args, signal) => {
      const bot = args.at(-1);
      if (bot === "--bot=A" || bot === "--bot=B") {
        hung.push(signal);
        return new Promise(() => {});
      }
      if (bot === "--bot=C")
        return {
          chats: [{ id: "healthy" }],
          items: [{ number: 1, status: "working" }],
        };
      return { ...empty, bots: ["A", "B", "C"].map((name) => ({ name })) };
    },
    (result) => result,
    150,
  );
  t.after(() => poll.dispose());
  for (let i = 0; i < 2; i++) {
    const read = poll("local", true);
    for (let elapsed = 0; elapsed < 150; elapsed += 10) {
      await flush();
      t.mock.timers.tick(10);
    }
    const host = await read;
    assert.ok(host.online && host.partial);
    assert.deepEqual(
      host.rows.map((r) => r.id),
      ["healthy", 1],
    );
    assert.deepEqual(host.failedBots.sort(), ["A", "B"]);
    assert.ok(hung.every((signal) => signal.aborted));
  }
  assert.equal(hung.length, 8);
});

const portraits = {
  worktrees: Array.from({ length: 100 }, (_, i) => ({
    botHome: true,
    bot: "Bot" + i,
    path: "/demo/" + i,
  })),
};

test("P2-01 remote portraits are off by default and run two at a time per host when enabled", async () => {
  const stop = new AbortController();
  const active = new Map(),
    peak = new Map();
  let started = 0;
  const load = createAvatarLoader(stop.signal, async (command, args) => {
    assert.equal(command, "ssh");
    const host = args.at(-2);
    started++;
    const count = (active.get(host) || 0) + 1;
    active.set(host, count);
    peak.set(host, Math.max(peak.get(host) || 0, count));
    await flush();
    active.set(host, active.get(host) - 1);
    return { stdout: "" };
  });
  const request = (id, opts) => load(id, portraits, id, id, opts);
  request("paired", {});
  request("paired", { fetchRemoteAvatars: false });
  assert.equal(started, 0);
  for (const host of ["paired", "other"]) {
    request(host, { fetchRemoteAvatars: true });
    request(host, { fetchRemoteAvatars: true });
  }
  assert.equal(started, 4);
  for (let i = 0; i < 55; i++) await flush();
  assert.equal(started, 200);
  assert.deepEqual([...peak.values()], [2, 2]);
  assert.deepEqual([...active.values()], [0, 0]);
  request("paired", { fetchRemoteAvatars: true });
  assert.equal(started, 200);
  stop.abort();
});

test("P2-01 host cancellation and shutdown abort both active SSH calls and discard the queue", async () => {
  for (const shutdown of [true, false]) {
    const stop = new AbortController();
    const started = [];
    const load = createAvatarLoader(stop.signal, async (_, __, { signal }) => {
      started.push(signal);
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
      return { stdout: "" };
    });
    load("paired", portraits, "paired", "paired", { fetchRemoteAvatars: true });
    if (shutdown) stop.abort();
    else load.cancel("paired");
    await flush();
    assert.equal(started.length, 2);
    assert.ok(started.every((s) => s.aborted));
    stop.abort();
  }
});
