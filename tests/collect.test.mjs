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

const hints = {
  workers:
    "Showing 100 of 284 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.",
  items:
    "Showing 50 of 125 items, newest first; more are on later pages. Follow page.nextCursor with --cursor.",
};

function pages(t, field, fault, timeout) {
  const calls = [];
  const row = (n) =>
    field === "items"
      ? { uid: "i" + n, number: n, status: "needs_you", title: "Item " + n }
      : {
          dispatchId: "w" + n, workspace: "project-" + n,
          liveness: "live",
          state: "working",
          agent: "worker" + n,
        };
  const poll = collector(
    async (_, args) => {
      if (args[1] !== (field === "items" ? "item" : "worker-list"))
        return field === "items" ? { ...empty, chats: [{ id: "h", home: true }] } : empty;
      calls.push(args);
      if (!args.at(-1).startsWith("--cursor=")) {
        const first = {
          [field]: Array.from({ length: 50 }, (_, i) => row(i + 1)),
          nextCursor: "123:50",
        };
        if (fault && fault !== "warning" && fault !== "truncated")
          first.warnings = [hints[field]];
        if (fault === "mixed warnings")
          first.warnings.push("Some records are unavailable");
        if (fault === "embedded hint")
          first.warnings = ["Read failed. " + hints[field]];
        if (fault === "truncated with hint") first.truncated = true;
        if (fault === "partial with hint") first.partial = true;
        return first;
      }
      if (fault === "throw") throw Error("page failed");
      if (fault === "timeout") return new Promise(() => {});
      return {
        [field]: [row(50), row(51)],
        ...(fault === "repeat" && { nextCursor: "123:50" }),
        ...(fault === "warning" && { warnings: ["incomplete"] }),
        ...(fault === "last-page hint" && { warnings: [hints[field]] }),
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
  const sizeOf = (result) => {
    if (field !== "items") return result.rows.length;
    assert.equal(result.rows.length, 1);
    return result.rows[0].input.count;
  };
  test(field + " complete after two pagination hints", async (t) => {
    const items = field === "items";
    const size = items ? 50 : 100;
    const total = items ? 125 : 284;
    const calls = [];
    const poll = collector(
      async (_, args) => {
        if (args[1] !== (items ? "item" : "worker-list"))
          return items ? { ...empty, chats: [{ id: "h", home: true }] } : empty;
        const cursor = args.find((arg) => arg.startsWith("--cursor="));
        calls.push(cursor);
        const offset = cursor ? Number(cursor.slice("--cursor=".length)) : 0;
        const count = Math.min(size, total - offset);
        const page = {
          [field]: Array.from({ length: count }, (_, i) =>
            items
              ? { number: offset + i + 1, status: "needs_you" }
              : { dispatchId: "w" + (offset + i + 1), workspace: "project-" + (offset + i + 1), liveness: "live" },
          ),
        };
        if (offset + count < total) {
          page.nextCursor = String(offset + count);
          page.warnings = [hints[field]];
        }
        return page;
      },
      (result) => result,
    );
    t.after(() => poll.dispose());
    const result = await poll("local");
    assert.deepEqual(calls, [
      undefined,
      "--cursor=" + size,
      "--cursor=" + 2 * size,
    ]);
    assert.equal(sizeOf(result), total);
    assert.equal(result.rows.at(-1).id, items ? "h" : "w" + total);
    assert.equal(result.partial, false);
    assert.equal(sizeOf(await poll("local")), total);
    assert.equal(calls.length, items ? 3 : 6);
  });

  test(
    "P1-05 " +
      field +
      " returns unique IDs through page 2 and caches complete items only",
    async (t) => {
      const f = pages(t, field);
      const result = await f.read();
      assert.equal(result.partial, false);
      assert.equal(sizeOf(result), 51);
      assert.equal(result.rows.at(-1).id, field === "items" ? "h" : "w51");
      assert.equal(f.calls[1].at(-1), "--cursor=123:50");
      assert.equal(sizeOf(await f.read()), 51);
      assert.equal(f.calls.length, field === "items" ? 2 : 4);
    },
  );
  for (const fault of [
    "throw",
    "repeat",
    "warning",
    "truncated",
    "timeout",
    "mixed warnings",
    "embedded hint",
    "truncated with hint",
    "partial with hint",
    "last-page hint",
  ])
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
          sizeOf(result),
          ["throw", "timeout"].includes(fault) ? 50 : 51,
        );
        assert.deepEqual(
          result.failedItems,
          field === "items" ? ["Atlas"] : [],
        );
        f.recover();
        const full = await f.read();
        assert.equal(full.partial, false);
        assert.equal(sizeOf(full), 51);
        assert.equal(f.calls.length, 4);
      },
    );
}

test("a hint without a usable cursor is still a warning", async (t) => {
  for (const nextCursor of ["", "  ", 42]) {
    let calls = 0;
    const poll = collector(
      async (_, args) => {
        if (args[1] !== "worker-list") return empty;
        calls++;
        return { workers: [], warnings: [hints.workers], nextCursor };
      },
      (result) => result,
    );
    t.after(() => poll.dispose());
    assert.equal((await poll("local")).partial, true);
    assert.equal(calls, 1);
  }
});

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
          items: [{ number: 1, status: "working", chatId: "healthy" }],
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
      ["healthy"],
    );
    assert.deepEqual(host.rows[0].openItems, [{ number: 1, title: "", status: "in_progress" }]);
    assert.ok(!host.rows[0].input && !host.rows[0].executing);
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

test("A-P2-1 later higher versions win even beside invalid item records", async t => {
  const poll = collector(async (_, args) => {
    if (args[1] !== "item") return { ...empty, chats: [{ id:"home", home:true }] };
    if (args.includes("--cursor=more")) return { items: [
      { uid:"q", status:"needs_you", version:2 }, { uid:"resolved", status:"planned", version:"9" },
    ] };
    return { items: [null, { bad:true }, { uid:"q", status:"planned", version:1 },
      { uid:"resolved", status:"done", version:"10" }, { uid:"valid", status:"needs_you" }],
      nextCursor:"more" };
  }, result => result);
  t.after(() => poll.dispose());
  const result = await poll("local");
  assert.ok(result.partial);
  assert.equal(result.rows[0].input.count, 2);
  assert.equal(result.rows[0].openItems.length, 2);
});

test("A-P0-1 only confirmed removal or replacement forgets unanswered requests", async t => {
  let bots = [{ id:"a", name:"Atlas" }], partial = false;
  const poll = collector(async (_, args) => {
    if (args[1] === "item") return partial ? { items:[], partial } :
      { items:[{ uid:"q", status:"needs_you" }] };
    return { ...empty, bots, chats:[{ id:"h", home:true }] };
  }, result => result);
  t.after(() => poll.dispose());
  for (const removal of ["bot", "host", "replacement"]) {
    partial = false;
    await poll("local", true);
    partial = true;
    poll.cancel("local");
    assert.ok((await poll("local")).rows[0].input);
    if (removal === "host") poll.forget("local");
    else {
      bots = removal === "bot" ? [] : [{ id:"b", name:"Atlas" }];
      await poll("local");
      bots = [{ id:"a", name:"Atlas" }];
    }
    assert.ok(!(await poll("local")).rows[0].input);
  }
});
