import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { cli, collector, createAvatarLoader } from "../src/collect.mjs";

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
        const reason = fault === "timeout" ? "cliTimeout" : fault === "throw" ? "failed" : "incomplete";
        assert.deepEqual(result.diagnostics.failures, { [reason]: 1 });
        assert.deepEqual(result.diagnostics.sources, { [field]: 1 });
        f.recover();
        const full = await f.read();
        assert.equal(full.partial, false);
        assert.deepEqual(full.diagnostics.failures, {});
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

const roster = (size) => Array.from({ length: size }, (_, i) => ({ name: "Bot" + i }));

for (const [platform, delay] of [["win32", 1500], ["linux", 1100]])
  test(platform + " allows a slow directory and seven waves for 14 cold bots", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    let calls = 0, active = 0, peak = 0;
    const poll = collector(async (_, args) => {
      calls++;
      const bot = args.find(a => a.startsWith("--bot="));
      if (bot) peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, delay));
      if (bot) active--;
      return { ...empty, bots: roster(14), chats: [{ id: bot, home: true }] };
    }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), platform);
    t.after(() => poll.dispose());
    const read = poll("local");
    for (let wave = 0; wave < 8; wave++) {
      assert.equal(poll("local"), read);
      t.mock.timers.tick(delay);
      await flush();
    }
    const h = await read;
    assert.ok(h.online && !h.partial);
    assert.equal(h.rows.length, 14);
    assert.equal(calls, 32);
    assert.equal(peak, 4);
  });

test("the Windows watchdog counts four warm waves instead of eight cold waves", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let hung = false, items = 0;
  const poll = collector(async (_, args) => {
    if (args[1] === "item") items++;
    if (hung && args[1] === "chats") return new Promise(() => {});
    return { ...empty, bots: roster(16) };
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "win32");
  t.after(() => poll.dispose());
  await poll("local");
  hung = true;
  const started = Date.now();
  const read = poll("local");
  await flush();
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(1700);
    await flush();
  }
  const result = await read;
  assert.equal(items, 16);
  assert.ok(result.online && result.partial);
  assert.equal(result.at - started, 6800);
  assert.equal(result.diagnostics.sources.chats, 16);
});

test("large hung rosters stop at the host cap without launching tiny tail reads", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const durations = [];
  const poll = collector(async (_, args, signal) => {
    if (!args.at(-1).startsWith("--bot=")) return { ...empty, bots: roster(50) };
    const start = Date.now();
    signal.addEventListener("abort", () => durations.push(Date.now() - start));
    return new Promise(() => {});
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "win32");
  t.after(() => poll.dispose());
  for (const [host, cap] of [["local", 20000], ["paired", 30000]]) {
    durations.length = 0;
    const start = Date.now();
    const read = poll(host);
    await flush();
    for (let elapsed = 0; elapsed < cap; elapsed += 100) {
      t.mock.timers.tick(100);
      await flush();
    }
    const h = await read;
    assert.ok(h.online && h.partial && h.at - start <= cap);
    assert.equal(h.diagnostics.failures.cliTimeout, 100);
    assert.ok(durations.length >= 4 && durations.length < 100);
    assert.ok(durations.every(ms => ms >= 1500));
  }
});

test("stagger complete item reads, prioritize requests and retry failed pages immediately", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const calls = [];
  let fault = false;
  const priority = "--bot=Bot14";
  const poll = collector(async (_, args) => {
    const bot = args.at(-1);
    if (bot.startsWith("--bot=")) calls.push([args[1], bot]);
    if (args[1] === "item" && bot === priority) {
      if (fault) throw Object.assign(Error("private content"), { code: "cliTimeout" });
      return { items: [{ uid: "q", status: "needs_you" }] };
    }
    return { ...empty, bots: roster(15), chats: [{ id: bot, home: true }] };
  }, h => h);
  t.after(() => poll.dispose());
  async function read(after, fresh = false) {
    calls.length = 0;
    t.mock.timers.tick(after);
    const h = await poll("local", fresh);
    assert.equal(h.rows.filter(r => r.input).length, 1);
    assert.equal(h.rows.find(r => r.input).name, "Bot14");
    assert.equal(calls.filter(([k]) => k === "chats").length, 15);
    return calls.filter(([k]) => k === "item").map(([, id]) => id);
  }
  assert.equal((await read(0)).length, 15);
  assert.deepEqual(await read(350, "event"), []);
  const first = await read(4650);
  assert.deepEqual(calls[0], ["item", priority]);
  assert.equal(first.length, 8);
  assert.deepEqual(await read(350, "event"), []);
  const second = await read(4650);
  assert.equal(second.length, 8);
  assert.equal(new Set([...first, ...second]).size, 15);
  fault = true;
  assert.deepEqual(await read(3000), [priority]);
  fault = false;
  assert.deepEqual(await read(0), [priority]);
  assert.equal((await read(0, true)).length, 15);
  assert.deepEqual(calls[0], ["item", priority]);
  // No valid cache remains after a long pause.
  assert.equal((await read(11000)).length, 15);
});

test("in-flight events coalesce and never downgrade a queued manual refresh", async t => {
  let directory = 0, items = 0;
  const releases = [];
  const poll = collector(async (_, args) => {
    if (args[0] === "bot" && args[1] === "list") {
      directory++;
      await new Promise(resolve => releases.push(resolve));
    }
    if (args[1] === "item") items++;
    return empty;
  }, h => h);
  t.after(() => poll.dispose());
  const read = poll("local");
  for (const mode of ["event", true, "event", true]) assert.equal(poll("local", mode), read);
  assert.equal(directory, 1);
  releases.shift()();
  await flush();
  assert.equal(directory, 2);
  releases.shift()();
  await read;
  await flush(); // The queued manual round settles independently.
  assert.equal(items, 2);
  assert.equal(directory, 2);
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

async function timedPoll(t, poll, target = "local", mode = true, max = 20500) {
  let result;
  const read = poll(target, mode).then(h => { result = h; });
  await flush();
  for (let elapsed = 0; !result && elapsed < max; elapsed += 50) {
    t.mock.timers.tick(50);
    await flush();
  }
  assert.ok(result, "poll must settle inside its host budget");
  await read;
  return result;
}

test("R2 P0-1 a priority bot can reach a request beyond its initial wave on every poll", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const bots = roster(14);
  const host = { env: "local", envId: "local", rows: [{ isBot: true, name: "Bot0", bucket: "needs_you" }] };
  const poll = collector(async (_, args) => {
    if (args[1] === "item" && args.includes("--bot=Bot0")) {
      await new Promise(resolve => setTimeout(resolve, 700));
      if (!args.includes("--cursor=next")) return { items: [], nextCursor: "next" };
      return { items: [{ number: 5, status: "needs_you" }] };
    }
    return { ...empty, bots, chats: [{ id: args.at(-1), home: true }] };
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "linux");
  t.after(() => poll.dispose());
  const totals = [];
  for (let i = 0; i < 20; i++) {
    const h = await timedPoll(t, poll, host);
    totals.push(h.rows.find(r => r.name === "Bot0")?.input?.count || 0);
  }
  assert.deepEqual(totals, Array(20).fill(1));
});

for (const rotate of [false, true])
  test("R2 P1-1 stable debt reaches all 50 bots despite roster rotation " + rotate, async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const bots = roster(50).map((b, i) => ({ ...b, id: "id" + i }));
    const coverage = new Set();
    const poll = collector(async (_, args) => {
      if (args.at(-1).startsWith("--bot=")) {
        await new Promise(resolve => setTimeout(resolve, 1400));
        coverage.add(args[1] + args.at(-1));
      }
      return { ...empty, bots };
    }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "win32");
    t.after(() => poll.dispose());
    for (let i = 0; i < 3; i++) {
      const h = await timedPoll(t, poll);
      assert.ok(h.online && h.partial);
      if (rotate) bots.unshift(bots.pop());
    }
    assert.equal(coverage.size, 100);
  });

test("R2 P1-2 a warm cache that expires during the queue cannot be published as current", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let slow = false;
  const poll = collector(async (_, args) => {
    if (slow && args[1] === "chats") await new Promise(resolve => setTimeout(resolve, 1200));
    return { ...empty, bots: roster(16), chats: [{ id: args.at(-1), home: true }],
      items: [{ uid: "q", status: slow ? "needs_you" : "planned", title: slow ? "new" : "expired" }] };
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "win32");
  t.after(() => poll.dispose());
  await poll("local");
  t.mock.timers.tick(9000);
  slow = true;
  const h = await timedPoll(t, poll, "local", false);
  assert.equal(h.rows.filter(r => r.input).length, 16);
  assert.doesNotMatch(JSON.stringify(h.rows), /expired/);
});

test("R2 P1-3 canceled reads hold their slots until the delayed process exit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let active = 0, peak = 0;
  const poll = collector(async (_, args, signal) => {
    if (args.at(-1).startsWith("--bot=")) {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => signal.addEventListener("abort", () => setTimeout(resolve, 100)));
      active--;
    }
    return { ...empty, bots: roster(12) };
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "win32");
  t.after(() => poll.dispose());
  for (let i = 0; i < 2; i++) assert.ok((await timedPoll(t, poll)).partial);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(active, 0);
  assert.equal(peak, 4);
});

test("R2 P1-4 a continuous event stream settles each completed poll independently", async t => {
  let published = 0, settled = 0;
  const gates = [];
  const poll = collector(async (_, args) => {
    if (args[0] === "bot" && args[1] === "list") await new Promise(resolve => gates.push(resolve));
    return empty;
  }, () => published++);
  t.after(() => poll.dispose());
  const done = [];
  poll("local");
  for (let i = 0; i < 100; i++) {
    poll("local", "event").then(() => settled++);
    gates.shift()();
    await flush();
    done.push(settled);
  }
  assert.equal(published, 100);
  assert.deepEqual(done, Array.from({ length: 100 }, (_, i) => i + 1));
});

test("R2 P0-1 deep backlogs advance across the host cap without caching a skipped prefix", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let slow = true, calls = 0;
  const poll = collector(async (_, args) => {
    if (args[1] !== "item") return { ...empty, bots: roster(1), chats: [{ id: "home", home: true }] };
    calls++;
    const n = Number(args.find(a => a.startsWith("--cursor="))?.slice(9) || 1);
    if (slow) await new Promise(resolve => setTimeout(resolve, 900));
    return n < 27 ? { items: [], nextCursor: String(n + 1) } :
      { items: slow ? [{ number: 27, status: "needs_you" }] : [] };
  }, h => h, undefined, undefined, () => ({ preferCustomAvatar: false }), "linux");
  t.after(() => poll.dispose());
  const first = await timedPoll(t, poll);
  assert.ok(first.partial && !first.rows[0].input);
  const second = await timedPoll(t, poll, "local", false);
  assert.ok(second.partial && second.rows[0].input);
  slow = false;
  calls = 0;
  const third = await timedPoll(t, poll, "local", false);
  assert.equal(calls, 27);
  assert.ok(!third.partial && !third.rows[0].input);
});

test("R2 P1-3 an early execFile rejection retains its slot until close or the cleanup deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const closes of [true, false]) {
    const child = Object.assign(new EventEmitter(), { pid: 1 });
    const exec = cli(process.execPath, (_, args, { signal }) => {
      const operation = new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)));
      return Object.assign(operation, { child });
    });
    const controller = new AbortController();
    let error;
    const pending = exec("local", ["bot", "chats", "--bot=A"], controller.signal)
      .catch(e => { error = e; });
    controller.abort();
    await flush();
    t.mock.timers.tick(100);
    await flush();
    assert.equal(error, undefined);
    if (closes) child.emit("close");
    else t.mock.timers.tick(150);
    await pending;
    assert.equal(error.code, "cliTimeout");
    assert.equal(child.listenerCount("close"), 0);
  }
});
