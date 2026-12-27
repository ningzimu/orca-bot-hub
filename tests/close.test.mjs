import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { closeChats } from "../src/close.mjs";
import { cli } from "../src/collect.mjs";
import { start } from "../src/worker.mjs";

const bot = "示例 Bot";
const chat = (id) => ({ id, lastActivityAt: 1, home: false });
const closed = (chatId) => ({ chatId, title: null, status: "closed" });
const response = (result) => ({ stdout: JSON.stringify({ ok: true, result }) });
const refused = (chatId, reason) => ({ chatId, status: "refused", reason });

// Only in-memory CLI doubles are used here, including for non-zero exit codes.
function fixture({
  remote = false,
  count = 1,
  reply,
  roster,
  flags,
  version = "1.4.321",
} = {}) {
  const env = remote ? "node-a" : "local",
    envId = remote ? "paired-id" : "local";
  const rows = Array.from({ length: count }, (_, i) => chat("side-" + i));
  const input = { envId, botName: bot, chatIds: rows.map((c) => c.id) };
  rows.push({ id: "home", home: true });
  const host = {
    env,
    envId,
    online: true,
    names: [bot],
    rows: rows.map((r) => ({ ...r, isBot: true, name: bot })),
  };
  const reads = [],
    writes = [],
    refreshes = [];
  const run = cli(process.execPath, async (_, args, options) => {
    if (args[0] === "status") {
      reads.push(args);
      return response({ runtime: { appVersion: version } });
    }
    if (args[2] === "--bot=" + bot) {
      reads.push(args);
      return response({ bot, chats: roster ?? rows, ...flags });
    }
    assert.equal(options.env.ORCA_ENVIRONMENT, undefined);
    assert.equal(options.env.ORCA_PAIRING_CODE, undefined);
    writes.push(args);
    const ids = args.slice(3, args.indexOf("--bot=" + bot));
    return reply ? reply(ids) : response({ bot, chats: ids.map(closed) });
  });
  return {
    host,
    input,
    reads,
    writes,
    refreshes,
    close: (override = {}) =>
      closeChats(
        [host],
        { ...input, ...override },
        run,
        (env) => refreshes.push(env),
        undefined,
        undefined,
        "zh-CN",
      ),
  };
}

test("local close omits environment, paired close uses the saved id, aliases deduplicate", async () => {
  for (const remote of [false, true]) {
    const f = fixture({ remote });
    const result = await f.close({
      chatIds: ["chat:orca_session_id:side-0", "side-0"],
    });
    assert.equal(result.ok, true);
    assert.equal(result.closedCount, 1);
    assert.deepEqual(f.writes, [
      [
        "bot",
        "chats",
        "close",
        "side-0",
        "--bot=" + bot,
        ...(remote ? ["--environment=paired-id"] : []),
        "--json",
      ],
    ]);
    assert.deepEqual(f.refreshes, [f.host.envId]);
  }
});

test("a partial fresh roster blocks both single close and batch cleanup", async () => {
  for (const flags of [{ partial: true }, { truncated: true }, { nextCursor: "more" }, { warnings: ["gap"] }]) {
    for (const days of [undefined, 3]) {
      const f = fixture({ flags });
      assert.equal((await f.close({ days })).ok, false);
      assert.equal(f.writes.length, 0);
    }
  }
});

test("201 chats are closed in 100/100/1 batches, refreshed once and counted exactly", async () => {
  const f = fixture({ count: 201 });
  const result = await f.close({
    envId: undefined,
    machineId: "local",
    days: 7,
  });
  assert.equal(result.closedCount, 201);
  assert.deepEqual(
    f.writes.map((a) => a.length - 5),
    [100, 100, 1],
  );
  assert.deepEqual(
    f.writes.flatMap((a) => a.slice(3, -2)),
    f.input.chatIds,
  );
  assert.equal(f.refreshes.length, 1);
});

test("invalid, foreign, ambiguous, offline and mixed Home targets fail before mutation", async () => {
  const f = fixture();
  for (const chatIds of [
    [],
    null,
    "side-0",
    [1],
    [""],
    ["--all"],
    ["unknown"],
    ["side-0", "chat:orca_session_id:home"],
  ])
    assert.equal((await f.close({ chatIds })).ok, false);
  for (const patch of [
    { envId: "node-a" },
    { machineId: "node-a" },
    { botName: "other" },
    { days: 0 },
  ])
    assert.equal((await f.close(patch)).ok, false);
  for (const patch of [
    { isBot: false },
    { item: true },
    { name: "other" },
    { home: undefined },
  ]) {
    const g = fixture();
    Object.assign(g.host.rows[0], patch);
    assert.equal((await g.close()).ok, false);
    assert.deepEqual(g.writes, []);
  }
  f.host.online = false;
  assert.equal((await f.close()).ok, false);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
  for (const patch of [
    { home: true },
    { home: undefined },
    { homeOf: "owner" },
  ]) {
    const g = fixture({ roster: [{ ...chat("side-0"), ...patch }] });
    assert.match((await g.close()).error, /主聊/);
    assert.deepEqual(g.writes, []);
  }
  const ambiguous = fixture({
    roster: [{ id: "chat:side-0", home: true }, chat("side-0")],
  });
  assert.match((await ambiguous.close()).error, /不唯一/);
  assert.deepEqual(ambiguous.writes, []);
});

test("bulk cleanup rechecks activity after confirmation and respects masked states", async () => {
  const f = fixture({
    count: 6,
    roster: [
      chat("side-0"),
      { ...chat("side-1"), lastActivityAt: Date.now() },
      { ...chat("side-2"), lastActivityAt: null },
      { ...chat("side-3"), closed: true },
      { ...chat("side-4"), state: "working" },
      chat("side-5"),
    ],
  });
  f.host.rows[5].state = "error";
  const result = await f.close({ days: 3 });
  assert.equal(result.skippedCount, 5);
  assert.equal(result.closedCount, 1);
  assert.deepEqual(f.writes[0].slice(3, -2), ["side-0"]);
});

test("Orca 1.4.321 exit 1 still delivers closed/refused/already-closed JSON", async () => {
  const f = fixture({
    count: 4,
    reply: (ids) => {
      throw {
        code: 1,
        ...response({
          bot,
          chats: [
            closed(ids[0]),
            refused(ids[1], "It has open items."),
            refused(
              ids[2],
              "It is working, has a message waiting, or waits for an answer.",
            ),
            { chatId: ids[3], status: "already-closed" },
          ],
        }),
      };
    },
  });
  assert.deepEqual(await f.close(), {
    ok: true,
    closedCount: 1,
    closedIds: ["side-0"],
    skippedCount: 3,
    skippedReasons: ["有未结事项", "正在工作或等待回复", "此前已关闭"],
    unsupportedRemote: false,
    error: null,
  });
});

test("old paired runtimes get the upgrade message before any close invocation", async () => {
  const f = fixture({ remote: true, version: "1.4.319" });
  const result = await f.close();
  assert.equal(result.unsupportedRemote, true);
  assert.match(result.error, /node-a.*1\.4\.321\+/);
  assert.deepEqual(f.reads, [["status", "--environment=paired-id", "--json"]]);
  assert.deepEqual(f.writes, []);
  for (const version of ["1.5.0", "2.0.0", "1.4.322"])
    assert.equal(
      (await fixture({ remote: true, version }).close()).closedCount,
      1,
    );
});

test("remote version errors are actionable, distinct from outages and never retried locally", async () => {
  for (const error of [
    {
      stdout: JSON.stringify({
        ok: false,
        error: { code: "incompatible_runtime" },
      }),
    },
    { stderr: "Unknown command: bot chats close" },
    { stderr: "not supported" },
    { stderr: "method_not_found" },
  ]) {
    const f = fixture({
      remote: true,
      reply: () => {
        throw error;
      },
    });
    const result = await f.close();
    assert.equal(result.ok, false);
    assert.equal(result.unsupportedRemote, true);
    assert.match(result.error, /node-a.*1\.4\.321\+/);
    assert.equal(f.writes.length, 1);
  }
  const f = fixture({
    remote: true,
    reply: () => {
      throw { stderr: "private data", killed: true };
    },
  });
  const result = await f.close();
  assert.equal(result.unsupportedRemote, false);
  assert.match(result.error, /超时/);
  assert.doesNotMatch(result.error, /private/);
});

test("a malformed later receipt stops the batch, preserves counts and forces refresh", async () => {
  const f = fixture({
    count: 201,
    reply: (ids) =>
      response({
        bot,
        chats: ids[0] === "side-0" ? ids.map(closed) : [closed("other")],
      }),
  });
  const result = await f.close();
  assert.equal(result.ok, false);
  assert.equal(result.closedCount, 100);
  assert.match(result.error, /回执/);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.refreshes, ["local"]);
});

test("worker RPC publishes fresh totals even when an old poll is in flight", async (t) => {
  const handlers = {},
    statuses = [];
  let visible = true,
    delay = false,
    release;
  const worker = start(
    {
      panels: { handle: (k, h) => (handlers[k] = h), post() {} },
      host: {
        call: async (op, value) => {
          if (op === "statusBar.update") statuses.push(value.text);
        },
      },
      commands: { register() {} },
      events: { on: () => ({ dispose() {} }) },
      settings: {
        get: async () => ({ language: "zh-CN" }),
        onDidChange: () => ({ dispose() {} }),
      },
      storage: { get: async () => [] },
    },
    () => async (env, args) => {
      if (!env) return { environments: [{ name: "node-a", id: "paired-id" }] };
      if (args[0] === "status") return { runtime: { appVersion: "1.4.321" } };
      if (args[2] === "close") {
        assert.equal(env, "paired-id");
        visible = false;
        return { bot, chats: [closed("side")] };
      }
      if (delay && env === "paired-id" && args[0] === "worktree") {
        delay = false;
        await new Promise((resolve) => (release = resolve));
      }
      return {
        bots: env === "local" ? [] : [{ name: bot }],
        bot,
        worktrees: [],
        agents: [],
        workers: [],
        items: [],
        chats: [
          { id: "home", home: true },
          ...(visible
            ? [{ ...chat("side"), unread: true, lastSaid: "ok" }]
            : []),
        ],
      };
    },
  );
  t.after(() => worker.dispose());
  await settle();
  const r = handlers.state().rows.find((r) => !r.home);
  assert.deepEqual(
    [r.envId, r.botName, r.chatId, r.isHome, r.lastActivityAt],
    ["paired-id", bot, "side", false, 1],
  );
  assert.equal(handlers.state().counts.review, 1);
  delay = true;
  handlers.refresh();
  await settle();
  const res = await handlers["bot.closeChats"]({
    envId: r.envId,
    machineId: r.env,
    botName: bot,
    chatIds: [r.chatId],
    activity: [r.lastActivityAt],
  });
  assert.equal(res.closedCount, 1);
  release();
  await settle();
  const next = handlers.state();
  assert.equal(next.counts.review, 0);
  assert.deepEqual(next.inboxIdle, []);
  assert.deepEqual(
    next.rows.map((r) => [r.id, !!r.rootOnly]),
    [["home", false]],
  );
  assert.match(statuses.at(-1), /待阅 0/);
});

test("later batches re-read only confirmed IDs and skip newly active chats, even before cutoff", async () => {
  const roster = Array.from({ length: 104 }, (_, i) => chat("side-" + i));
  let round = 0;
  const f = fixture({
    count: 104,
    roster,
    reply: (ids) => {
      if (!round++) {
        roster[100].lastActivityAt = Date.now();
        roster[101].lastActivityAt = 2;
        roster[102].state = "working";
        roster.push(chat("new"));
      }
      return response({ bot, chats: ids.map(closed) });
    },
  });
  const result = await f.close({ days: 3 });
  assert.equal(f.reads.length, 3);
  assert.equal(result.closedCount, 101);
  assert.equal(result.skippedCount, 3);
  assert.deepEqual(f.writes[1].slice(3, -2), ["side-103"]);
});

test("changed Home or ownership in a second batch and abort before write cannot close more chats", async () => {
  for (const change of ["home", "owner", "abort"]) {
    const f = fixture({ count: 101 });
    let reads = 0,
      writes = 0;
    const controller = new AbortController();
    const result = await closeChats(
      [f.host],
      f.input,
      async (_, args) => {
        if (args[0] === "status") return { runtime: { appVersion: "1.4.321" } };
        if (args[2] === "close") {
          writes++;
          return { bot, chats: args.slice(3, -1).map(closed) };
        }
        if (++reads === 2) {
          if (change === "home") f.host.rows[100].home = true;
          if (change === "abort") controller.abort();
        }
        return {
          bot: reads === 2 && change === "owner" ? "other" : bot,
          chats: f.host.rows,
        };
      },
      () => {},
      controller.signal,
    );
    assert.equal(writes, 1);
    assert.equal(result.closedIds.length, 100);
    assert.equal(result.ok, false);
  }
});

test("an activity timestamp captured in the dialog survives intervening panel refreshes", async () => {
  const f = fixture();
  const result = await f.close({ days: 3, activity: [2] });
  assert.equal(result.skippedCount, 1);
  assert.equal(f.writes.length, 0);
});

test("P1-06 single closes never submit for running or waiting chats, even when masked", async () => {
  for (const state of [
    "working",
    "needs_you",
    "waiting",
    "running",
    "permission",
    "blocked",
    "in_progress",
  ]) {
    for (const latest of [true, false]) {
      const f = fixture({
        roster: [{ ...chat("side-0"), ...(latest && { state }) }],
      });
      if (!latest) Object.assign(f.host.rows[0], { state, bucket: "idle" });
      const result = await f.close({ activity: [1] });
      assert.equal(f.writes.length, 0);
      assert.equal(result.skippedCount, 1);
    }
  }
});

test("P1-06 single close checks the activity at click, acceptance and final roster read", async () => {
  for (const [accepted, latest] of [
    [2, 2],
    [1, 2],
    [2, 1],
  ]) {
    const f = fixture({
      roster: [{ ...chat("side-0"), lastActivityAt: latest }],
    });
    f.host.rows[0].lastActivityAt = accepted;
    await f.close({ activity: [1] });
    assert.equal(f.writes.length, 0);
  }
});

test("P1-06 manual-only interrupted and undated side chats stay out of bulk cleanup", async () => {
  for (const extra of [{ state: "interrupted" }, { lastActivityAt: null }]) {
    const f = fixture({ roster: [{ ...chat("side-0"), ...extra }] });
    Object.assign(f.host.rows[0], extra);
    const activity = [f.host.rows[0].lastActivityAt];
    for (const days of [3, 7]) {
      await f.close({ days, activity });
      assert.equal(f.writes.length, 0);
    }
    assert.equal((await f.close({ activity })).closedCount, 1);
    assert.equal(f.writes.length, 1);
  }
});
