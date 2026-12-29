import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import activate, { start, deactivate, openTarget } from "../src/worker.mjs";
import { cli, collector } from "../src/collect.mjs";
import {
  assemble,
  interrupted,
  transition,
  sessionSummary,
  triageState,
} from "../src/model.mjs";
import { loadInbox, packInbox } from "../src/storage.mjs";
import { messages } from "../src/i18n.mjs";

const side = {
  id: "chat1",
  home: false,
  title: "Side",
  state: "done",
  lastActivityAt: 1,
  lastSaid: "OK",
  unread: true,
};
const localKey = JSON.stringify(["local", "A", "chat", "chat1"]);
const remote = (id) => ({ environments: [{ name: "node-a", id }] });
const empty = () => ({
  bots: [],
  worktrees: [],
  agents: [],
  workers: [],
  chats: [],
  items: [],
});
function setup(t, overrides = {}) {
  const rpc = {},
    events = {},
    posts = [],
    calls = [],
    writes = [],
    hostCalls = [];
  const fixture = {
    db: new Map(),
    discovery: { environments: [] },
    chats: [{ ...side }],
    ...overrides,
  };
  const api = {
    panels: {
      handle: (key, fn) => {
        rpc[key] = fn;
      },
      post: (name, data) => posts.push(data),
    },
    commands: { register() {} },
    events: {
      on: (key, fn) => {
        events[key] = fn;
        return { dispose: () => delete events[key] };
      },
    },
    host: {
      call: async (name, args) => {
        hostCalls.push([name, args]);
        return { opened: true };
      },
    },
    settings: {
      get: async () =>
        fixture.readSettings
          ? fixture.readSettings()
          : { language: "zh-CN", pollIntervalSeconds: 60, notifyOnDone: true, notifyOnNeedsYou: true },
      onDidChange(fn) {
        fixture.configure = fn;
        return { dispose() {} };
      },
    },
    storage: {
      get: async (key) => fixture.db.get(key),
      set: async (key, value) => {
        if (fixture.fail) throw Error("quota");
        writes.push([key, value]);
        fixture.db.set(key, value);
      },
    },
  };
  function launch() {
    const w = start(api, () => async (id, args, signal) => {
      calls.push({ id, args, signal });
      if (!id)
        return fixture.discover ? fixture.discover(signal) : fixture.discovery;
      if (args[0] === "status") return { runtime: { appVersion: "1.4.321" } };
      const result = await fixture.intercept?.(id, args, signal);
      if (result !== undefined) return result;
      return {
        ...empty(),
        bot: "A",
        bots: [{ name: "A" }],
        chats: fixture.chats,
      };
    });
    t.after(() => w.dispose());
    return w;
  }
  return Object.assign(fixture, {
    rpc,
    events,
    posts,
    calls,
    writes,
    hostCalls,
    notices: () =>
      hostCalls
        .filter(([op]) => op === "notifications.show")
        .map(([, data]) => data),
    api,
    launch,
    row: (id = "chat1", env = "local") =>
      [...rpc.state().rows, ...rpc.state().inboxIdle].find(
        (r) => r.env === env && r.id === id,
      ),
    refresh: async () => {
      rpc.refresh();
      await flush();
    },
    worker: launch(),
  });
}

test("P0-2 malformed storage entries are contained, valid siblings restore and refresh", async (t) => {
  const cases = [
    [{}, [null]],
    [[null, {}], [[localKey, null]]],
    [null, 42],
    [[[localKey, { bucket: "viewed", turn: 3 }]], [[localKey, []]]],
  ];
  for (const [marks, triage] of cases) {
    const f = setup(t, {
      db: new Map([
        ["marks", marks],
        ["triage", triage],
      ]),
    });
    await flush();
    assert.equal(f.row().bucket, "review");
    await f.refresh();
    assert.equal(f.row().pinned, false);
  }
  const db = new Map([
    [
      "triage",
      [
        null,
        [
          localKey,
          {
            pinnedAt: 1,
            snoozedUntil: "forever",
            settledTurn: true,
            unknown: 1,
          },
        ],
      ],
    ],
  ]);
  const f = setup(t, { db });
  await flush();
  assert.equal(f.row().pinned, true);
  assert.equal(f.row().bucket, "review");
  db.get = () => {
    throw Error("storage unavailable");
  };
  f.launch();
  await flush();
  assert.match(f.rpc.state().warning, /读取失败/);
  assert.equal(f.row().bucket, "review");
});

test("P0-3 invalid discovery is atomic, preserves the old machine and later recovers", async (t) => {
  const f = setup(t, { discovery: remote("one") });
  await flush();
  for (const dirty of [
    {},
    null,
    { environments: null },
    { environments: [null] },
    remote(""),
    { environments: [{ name: "node-a", id: "other" }, {}] },
    { environments: [{ name: 3, id: "two" }] },
  ]) {
    f.discovery = dirty;
    await f.refresh();
    assert.equal(f.row("chat1", "node-a").envId, "one");
    assert.match(f.rpc.state().warning, /发现失败/);
  }
  f.discovery = remote("two");
  await f.refresh();
  assert.equal(f.row("chat1", "node-a").envId, "two");
  assert.equal(f.rpc.state().warning, "");
});

test("incomplete discovery cannot replace machines or widen a saved scope", async (t) => {
  const choice = { scope: "projects", host: "one" };
  const f = setup(t, {
    discovery: remote("one"),
    db: new Map([["filters.v1", choice]]),
  });
  await flush();
  for (const flag of [
    { partial: true }, { truncated: true }, { nextCursor: "more" }, { warnings: ["gap"] },
  ]) {
    f.discovery = { ...remote("other"), ...flag };
    await f.refresh();
    const state = f.rpc.state();
    assert.ok(state.incomplete);
    assert.equal(state.warning, messages["zh-CN"].discoveryCached);
    assert.deepEqual(state.filters, choice);
    assert.deepEqual(f.db.get("filters.v1"), choice);
    assert.equal(f.row("chat1", "node-a").envId, "one");
    assert.ok(!f.calls.some(({ id }) => id === "other"));
  }
  f.discovery = { environments: [] };
  await f.refresh();
  assert.deepEqual(f.rpc.state().filters, { ...choice, host: "all" });
  assert.equal(f.rpc.state().warning, "");
});

test("cold truncated discovery keeps the saved machine inert during scope changes", async (t) => {
  const choice = { scope: "bots", host: "paired" };
  const f = setup(t, {
    discovery: { ...remote("other"), truncated: true },
    db: new Map([["filters.v1", choice]]),
  });
  await flush();
  assert.equal(f.rpc.state().pendingHost, true);
  assert.deepEqual(f.rpc.state().filters, choice);
  const updated = { ...choice, scope: "projects" };
  await f.rpc["filters.set"](updated);
  assert.deepEqual(f.db.get("filters.v1"), updated);
  assert.ok(!f.calls.some(({ id }) => id && id !== "local"));
  f.discovery = remote("paired");
  await f.refresh();
  assert.equal(f.rpc.state().pendingHost, false);
  assert.deepEqual(f.rpc.state().filters, updated);
  assert.equal(f.row("chat1", "node-a").envId, "paired");
});

test("cold discovery failure never claims a cached list and CLI recovery clears the hint", async (t) => {
  for (const language of ["en", "zh-CN"]) {
    const f = setup(t, {
      readSettings: () => ({ language }),
      discovery: { ...remote("other"), partial: true },
      intercept() { throw Object.assign(Error(), { code: "cliMissing" }); },
    });
    await flush();
    const state = f.rpc.state();
    assert.equal(state.cliMissing, true);
    assert.equal(state.loading, false);
    assert.equal(state.hosts.length, 1);
    assert.equal(state.rows.length, 0);
    assert.ok(state.warning.includes(messages[language].discoveryFailed));
    assert.doesNotMatch(state.warning, /keeping|previous|last list|保留上次/i);
    f.intercept = null;
    f.discovery = { environments: [] };
    await f.refresh();
    assert.equal(f.rpc.state().cliMissing, false);
    assert.equal(f.rpc.state().warning, "");
    assert.ok(f.row());
  }
});

test("the 900 ms merge deadline never reports a pending first poll as offline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const pending = Promise.withResolvers();
  const f = setup(t, { intercept: () => pending.promise });
  await flush();
  t.mock.timers.tick(901);
  await flush();
  const state = f.posts.at(-1);
  assert.equal(state.loading, true);
  assert.equal(state.incomplete, false);
  assert.equal(state.warning, "");
  assert.ok(!f.hostCalls.at(-1)[1].text.includes(messages["zh-CN"].barOffline));
  pending.resolve(empty());
  await flush();
  assert.equal(f.rpc.state().loading, false);
  assert.equal(f.rpc.state().incomplete, false);
});

test("late discovery publishes a terminal state after an empty local poll", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const pending = Promise.withResolvers();
  const f = setup(t, { intercept: empty, discover: () => pending.promise });
  await flush();
  t.mock.timers.tick(901);
  await flush();
  assert.equal(f.posts.at(-1).loading, true);
  pending.resolve({ environments: [], truncated: true });
  await flush();
  assert.equal(f.posts.at(-1).loading, false);
  assert.equal(f.posts.at(-1).warning, messages["zh-CN"].discoveryFailed);
  assert.equal(f.rpc.state().incomplete, true);
});

test("F1 old snooze/done actions cannot hide a new turn or same-turn hand-raise", async (t) => {
  const f = setup(t, { chats: [{ ...side, state: "working" }] });
  await flush();
  const old = f.row();
  f.chats[0].state = "waiting";
  await f.refresh();
  assert.equal(f.row().turn, old.turn);
  for (const op of ["snooze", "settle", "done"]) {
    for (const row of [old, { ...f.row(), turn: "stale" }, { key: old.key }])
      await assert.rejects(
        f.rpc.act({ ...row, op, until: Date.now() + 60000 }),
        /更新/,
      );
  }
  assert.equal(f.row().bucket, "needs_you");
});

test("current and concurrent RPCs cannot settle live work or defer input, even via done", async (t) => {
  const f = setup(t, { chats: [{ ...side, state: "working" }] });
  await flush();
  const until = Date.now() + 60000;
  async function rejectActions(ops) {
    const row = f.row(), writes = f.writes.length, posts = f.posts.length;
    await Promise.all(ops.map(op =>
      assert.rejects(f.rpc.act({ ...row, op, until }), {
        message: op === "snooze" ? "待拍板时无法暂缓" : "正在工作或等待回复",
      }),
    ));
    assert.deepEqual(f.row(), row);
    assert.equal(f.writes.length, writes);
    assert.equal(f.posts.length, posts);
  }
  await rejectActions(["settle", "done"]);
  await f.rpc.act({ ...f.row(), op: "snooze", until });
  assert.equal(f.row().bucket, "working");
  assert.equal(f.row().snoozedUntil, until);
  await rejectActions(["settle", "done"]);
  await assert.rejects(f.rpc.act({ ...f.row(), bucket: "idle", op: "settle" }), /更新/);
  await f.rpc.act({ ...f.row(), op: "snooze", until: 0 });
  assert.equal(f.row().snoozedUntil, null);
  f.chats[0].state = "waiting";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  await rejectActions(["settle", "done", "snooze"]);
  await f.rpc.act({ ...f.row(), op: "pin" });
  assert.ok(f.row().pinned);
  await f.rpc.act({ ...f.row(), op: "pin" });
  assert.ok(!f.row().pinned);
});

test("startup repairs forbidden marks for the same bucket and turn and persists once", async (t) => {
  const chats = ["working", "waiting", "needs_you"].map((state, i) => ({
    ...side, id: "saved" + i, state,
  }));
  const rows = assemble("local", { worktrees: [] }, [], [{ name: "A", chats, items: [] }]);
  const triage = rows.map((row, i) => {
    const { bucket, turn } = transition(row);
    const mark = i === 2
      ? { snoozedUntil: Date.now() + 60000, snoozedTurn: turn }
      : { settledTurn: turn, dismissedHere: true };
    return [row.key, { pinnedAt: 42, bucket, ...mark }];
  });
  const db = new Map([["inbox.v2", { version: 2, triage, marks: [] }]]);
  const f = setup(t, { chats, db });
  await flush();
  assert.equal(f.rpc.state().counts.working, 1);
  assert.equal(f.rpc.state().counts.needs_you, 2);
  for (const { id, key } of rows) {
    const r = f.row(id);
    assert.ok(r.pinned && !r.settled && !r.snoozedUntil);
    assert.deepEqual(new Map(db.get("inbox.v2").triage).get(key), {
      pinnedAt: 42, activeTurn: r.turn,
    });
  }
  await f.refresh();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.notices(), []);
});

test("snoozed work keeps its global status, active Bot and both side-chat close guards", async (t) => {
  const f = setup(t, { chats: [
    { id: "home", home: true, state: "idle" },
    { ...side, state: "working" },
  ] });
  await flush();
  const before = f.rpc.state();
  const bar = () => f.hostCalls.findLast(([op]) => op === "statusBar.update")[1].text;
  assert.match(bar(), /工作中 1/);
  const until = Date.now() + 3600000;
  await f.rpc.act({ ...f.row(), op: "snooze", until });
  await f.refresh();
  assert.deepEqual(f.rpc.state().counts, before.counts);
  assert.match(bar(), /工作中 1/);
  assert.equal(f.row().bucket, "working");
  assert.equal(f.row().snoozedUntil, until);
  assert.ok(f.row("home").rootOnly);
  assert.ok(f.row().closeBlocked && f.row().cleanupBlocked);
  for (const days of [undefined, 3, 7]) {
    const result = await f.rpc["bot.closeChats"]({
      botName: "A", envId: "local", chatIds: [side.id], activity: [side.lastActivityAt], days,
    });
    assert.equal(result.skippedCount, 1);
    assert.equal(result.closedCount, 0);
    await flush();
  }
  assert.ok(!f.calls.some(({ args }) => args[2] === "close"));
  f.chats[1].state = "done";
  await f.refresh();
  assert.equal(f.row().bucket, "idle");
  assert.equal(f.row().snoozedUntil, until);
  assert.ok(!f.row("home").rootOnly);
  assert.match(bar(), /工作中 0/);
  assert.deepEqual(f.notices(), []);
  await f.rpc.act({ ...f.row(), op: "settle" });
  assert.ok(f.row().settled && !f.row().snoozedUntil);
});

function itemHub(t, items, db = new Map()) {
  return setup(t, {
    db,
    chats: [{ id: "home", home: true, lastSaid: "Chat reply", state: "done" }],
    intercept(_, args) {
      if (args[1] === "item") {
        assert.equal(args[2], "list");
        return { items };
      }
      if (args[0] === "agent" && this.chats.length)
        return { agents: [{ orcaSessionId: "home", lastAssistantMessage: "API error: chat only" }] };
      if (args[2] === "open")
        return { chatId: args[3], bot: "A", focused: true };
    },
  });
}

test("quiet ledgers leave settled and snoozed conversations alone across restarts", async (t) => {
  const items = ["planned", "waiting", "in_progress"].map(status => ({
    uid: status, status, title: "Quiet draft", chat: { id: "home" },
  }));
  const f = itemHub(t, items);
  await flush();
  const initial = f.row("home");
  await f.rpc.act({ ...initial, op: "pin" });
  await f.rpc.act({ ...initial, op: "settle" });
  for (const i of items) Object.assign(i, { updatedAt: 100, version: 2, lastEventId: "next" });
  await f.refresh();
  assert.equal(f.rpc.state().counts.idle, 1);
  const { openItems, ...chat } = f.row("home");
  assert.equal(openItems.length, 3);
  assert.doesNotMatch(JSON.stringify(chat), /Quiet draft/);
  assert.equal(f.row("home").turn, initial.turn);
  assert.ok(f.row("home").settled);
  const saved = f.db.get("inbox.v2");
  const old = JSON.stringify(["local", "A", "item", "home"]);
  saved.triage.push([old, { pinnedAt: 1, settledTurn: "item:" + "a".repeat(20) }]);
  saved.marks.push([old, { dismissed: true, turn: initial.turn, reply: initial.turn }]);
  await f.worker.dispose();
  f.launch();
  await flush();
  assert.ok(f.row("home").pinned && f.row("home").settled);
  const loaded = await loadInbox(f.api.storage);
  assert.ok(!loaded.triage.has(old) && !loaded.history.has(old));
  const until = Date.now() + 60000;
  await f.rpc.act({ ...f.row("home"), op: "snooze", until });
  await f.refresh();
  assert.equal(f.row("home").snoozedUntil, until);
  assert.equal(f.db.get("inbox.v2").triage.length, 1);
  assert.deepEqual(f.notices(), []);
});

for (const op of ["settle", "snooze"]) {
  test("requests wake " + op + " and stay protected until all are resolved", async (t) => {
    const items = [];
    const f = itemHub(t, items);
    await flush();
    const initial = f.row("home");
    await f.rpc.act({ ...initial, op, until: Date.now() + 60000 });
    items.push(
      { uid: "a", status: "needs_you", updatedAt: 10, title: "First", chat: { id: "home" } },
      { uid: "b", status: "needs-you", updatedAt: 20, title: "Next", question: { text: "Ready?" },
        chat: { id: "chat:orca_session_id:home" } },
    );
    await f.refresh();
    const urgent = f.row("home");
    assert.equal(urgent.bucket, "needs_you");
    assert.ok(!urgent.snoozedUntil && !urgent.settled && urgent.closeBlocked);
    assert.equal(urgent.input.text, "Ready?");
    assert.equal(urgent.input.count, 2);
    assert.equal(urgent.reply, "Chat reply");
    assert.equal(f.rpc.state().counts.needs_you, 1);
    assert.equal(f.rpc.state().rows.length, 1);
    assert.match(f.hostCalls.filter(([k]) => k === "statusBar.update").at(-1)[1].text, /待拍板 1/);
    assert.equal(f.notices().length, 1);
    assert.equal(f.notices()[0].body, messages["zh-CN"].notificationChat);
    for (const action of ["settle", "done", "snooze"]) {
      await assert.rejects(f.rpc.act({ ...urgent, op: action, until: Date.now() + 60000 }));
      await assert.rejects(f.rpc.act({ ...initial, op: action, until: Date.now() + 60000 }));
    }
    await f.rpc.act({ ...urgent, op: "pin" });
    items.reverse();
    await f.refresh();
    assert.equal(f.row("home").turn, urgent.turn);
    items[1].lastEventId = "change";
    await f.refresh();
    assert.notEqual(f.row("home").turn, urgent.turn);
    items[0].status = "done";
    await f.refresh();
    assert.equal(f.row("home").bucket, "needs_you");
    assert.equal(f.row("home").input.text, "First");
    assert.equal(f.row("home").input.count, 1);
    items[1].closedAt = 42;
    await f.refresh();
    assert.equal(f.row("home").bucket, "idle");
    assert.ok(!f.row("home").input && f.row("home").pinned);
    assert.equal(f.notices().length, 1);
    assert.ok(f.calls.every(({ args }) => args[1] !== "item" || args[2] === "list"));
  });
}

test("closed and missing targets reach Home, no Home leaves a warning without a fake session", async (t) => {
  const items = [
    { uid: "a", status: "needs_you", chat: { id: "gone" }, title: "Approve draft" },
    { uid: "b", status: "needs_you" },
  ];
  const f = itemHub(t, items);
  f.chats.push({ id: "gone", closed: true });
  await flush();
  assert.equal(f.row("home").input.count, 2);
  assert.equal(f.rpc.state().counts.needs_you, 1);
  assert.ok((await f.rpc.act({ ...f.row("home"), op: "open" })).focusedLocal);
  assert.equal(f.calls.at(-1).args[3], "home");
  f.chats.length = 0;
  await f.refresh();
  assert.match(f.rpc.state().warning, /2 条待拍板.*Approve draft/);
  assert.match(f.hostCalls.filter(([k]) => k === "statusBar.update").at(-1)[1].text, /⚠/);
  assert.equal(f.rpc.state().counts.needs_you, 0);
  items.length = 0;
  await f.refresh();
  assert.equal(f.rpc.state().warning, "");
});

test("partial item pages preserve outstanding questions until a complete read", async (t) => {
  let page = { items: [{ id: "i", status: "needs_you", chat: { id: side.id } }] };
  const f = setup(t, { intercept(_, args) {
    if (args[1] === "item") return page;
  } });
  await flush();
  assert.equal(f.row().bucket, "needs_you");
  page = { items: [], warnings: ["incomplete"] };
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  assert.ok(f.rpc.state().incomplete);
  page = { items: [] };
  await f.refresh();
  assert.equal(f.row().bucket, "review");
});

test("an active linked execution supersedes an old error, then restores the chat", async (t) => {
  const link = { kind: "dispatch", ref: "run", state: "working" };
  const item = { uid: "job", status: "in_progress", chat: { id: "home" }, links: [link] };
  const f = itemHub(t, [item]);
  f.chats[0].state = "failed";
  await flush();
  assert.equal(f.row("home").bucket, "working");
  await assert.rejects(f.rpc.act({ ...f.row("home"), op: "settle" }));
  item.status = "needs_you";
  await f.refresh();
  assert.equal(f.row("home").bucket, "needs_you");
  link.settledAt = 30;
  item.status = "waiting";
  await f.refresh();
  assert.equal(f.row("home").bucket, "interrupted");
});

test("F2 envId scopes cache, stale polls, triage, item lookup and navigation across a same-name rebind", async (t) => {
  const slow = Promise.withResolvers();
  let block = false;
  const f = setup(t, {
    discovery: remote("old"),
    intercept: async (id, args) => {
      if (block && id === "old" && args[0] === "worktree") await slow.promise;
      if (args[1] === "item")
        return {
          items: [
            {
              uid: "i",
              number: 1,
              status: "needs-you",
              title: id,
              chat: { id: "chat:orca_session_id:chat1" },
            },
          ],
        };
      if (args[2] === "open")
        return { chatId: "chat1", bot: "A", focused: true };
    },
  });
  await flush();
  const old = f.row("chat1", "node-a");
  await f.rpc.act({ ...old, op: "pin" });
  block = true;
  f.discovery = remote("new");
  await f.refresh();
  assert.equal(f.row("chat1", "node-a").pinned, false);
  const item = f.row("chat1", "node-a");
  assert.equal(item.input.text, "new");
  assert.equal(item.bucket, "needs_you");
  assert.equal(f.row("chat1", "node-a").reply, "OK");
  assert.equal(item.chatId, "chat1");
  assert.equal(item.envId, "new");
  await assert.rejects(f.rpc.act({ ...old, op: "open" }), /变化/);
  await f.rpc.act({
    ...item,
    op: "open",
  });
  assert.equal(f.calls.at(-1).id, "new");
  slow.resolve();
  await flush();
  assert.equal(f.row("chat1", "node-a").envId, "new");
  assert.equal(f.rpc.avatar({ envId: "old", name: "A" }).url, "");
});

test("F3 explicit, batch and auto-expiry clear active turns and persist together", async (t) => {
  const f = setup(t);
  await flush();
  for (const op of ["clear", "clearReviewAll", "clearViewedAll", "expiry"]) {
    f.chats[0].lastActivityAt++;
    await f.refresh();
    await f.rpc.act({ ...f.row(), op: "unsettle" });
    assert.ok(f.row().reactivated);
    if (op === "clearViewedAll" || op === "expiry") {
      await f.rpc.act({ ...f.row(), op: "view" });
      assert.equal(f.row().reactivated, false);
      await f.rpc.act({ ...f.row(), op: "unsettle" });
    }
    if (op === "expiry") {
      const now = Date.now();
      const clock = t.mock.method(Date, "now", () => now + 181000);
      await f.refresh();
      clock.mock.restore();
    } else await f.rpc.act({ ...f.row(), op, targets: [f.row()] });
    assert.equal(f.row().reactivated, false);
    assert.equal(f.row().bucket, "idle");
    const saved = f.db.get("inbox.v2");
    assert.equal(saved.triage.length, 0);
    assert.equal(saved.marks[0][1].dismissed, true);
  }
});

test("F4 explicit errors wake settled turns while silence, cancellation and dismiss stay quiet", () => {
  for (const state of ["failed", "interrupted", "error"]) {
    const row = { state, reply: "plain" };
    assert.equal(interrupted(row), true);
    assert.equal(interrupted({ ...row, reply: "NO_REPLY" }), false);
    assert.equal(interrupted({ ...row, outcome: "cancelled" }), false);
    const settled = transition(
      { ...row, state: "done", unread: true },
      undefined,
      1,
      "clear",
    );
    const failed = transition(row, settled);
    assert.equal(failed.bucket, "interrupted");
    assert.equal(
      triageState(failed, { settledTurn: failed.turn, bucket: "idle" })
        .settledTurn,
      undefined,
    );
    assert.equal(
      transition(row, transition(row, failed, 2, "clear")).bucket,
      "idle",
    );
  }
});

test("F5 exact handles win before one-to-one workspace matching across working aliases", () => {
  const agents = ["working", "in_progress", "running"].map((state, i) => ({
    state,
    paneKey: "p" + i,
    terminalId: "term_" + i,
  }));
  const workers = [
    {},
    { terminal: "term_0" },
    { terminalId: "term_0" },
    { terminal: "orca_session_id:p1" },
  ].map((w) => ({ ...w, workspace: "w", liveness: "live" }));
  const rows = assemble(
    "local",
    { worktrees: [{ worktreeId: "w", agents }] },
    [],
    [],
    workers,
  );
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.related && transition(r).bucket === "working"));
});

test("F6 overlapping close calls are exclusive, confirmed IDs disappear before refresh and only their marks are removed", async (t) => {
  const pause = Promise.withResolvers(),
    poll = Promise.withResolvers();
  const f = setup(t, { chats: [side, { ...side, id: "other" }] });
  await flush();
  const old = f.row();
  for (const r of [old, f.row("other")]) {
    await f.rpc.act({ ...r, op: "pin" });
    await f.rpc.act({ ...r, op: "clear" });
  }
  let writes = 0;
  f.intercept = async (_, args) => {
    if (args[2] === "close") {
      writes++;
      await pause.promise;
      return {
        bot: "A",
        chats: [
          { chatId: "chat1", status: "closed" },
          { chatId: "other", status: "refused" },
        ],
      };
    }
    if (args[0] === "worktree") await poll.promise;
  };
  const input = {
    envId: "local",
    botName: "A",
    chatIds: ["chat1", "other"],
    activity: [1, 1],
  };
  const close = f.rpc["bot.closeChats"](input);
  await flush();
  assert.equal(
    (
      await f.rpc["bot.closeChats"]({
        ...input,
        chatIds: ["chat:chat1"],
        activity: [1],
      })
    ).ok,
    false,
  );
  assert.equal(writes, 1);
  pause.resolve();
  assert.deepEqual((await close).closedIds, ["chat1"]);
  await assert.rejects(f.rpc.act({ ...old, op: "open" }), /变化/);
  assert.equal(f.row(), undefined);
  for (const field of ["marks", "triage"])
    assert.deepEqual(
      f.db.get("inbox.v2")[field].map(([key]) => key),
      [f.row("other").key],
    );
  poll.resolve();
});

test("P1 lifecycle deactivation, caller abort and shutdown suppress pending writes", async (t) => {
  const pending = Promise.withResolvers();
  const f = setup(t, { chats: [{ ...side, state: "failed" }] });
  await flush();
  const signals = [];
  f.intercept = async (_, args, signal) => {
    if (args[0] === "agent") {
      signals.push(signal);
      await pending.promise;
      return {
        agents: [{ kind: "chat", orcaSessionId: "chat1", state: "failed" }],
      };
    }
  };
  const controller = new AbortController();
  const retry = f.rpc.act(
    { ...f.row(), op: "retry" },
    { signal: controller.signal },
  );
  await flush();
  controller.abort();
  assert.ok(signals[0].aborted);
  pending.resolve();
  await assert.rejects(retry);
  assert.equal(
    f.calls.some((c) => c.args[1] === "send"),
    false,
  );
  await f.worker.dispose();
  assert.deepEqual(f.events, {});
  await assert.rejects(f.rpc.act({ ...f.row(), op: "pin" }));
  assert.equal(f.writes.length, 0);
  // Block startup before the default worker could invoke the real CLI.
  f.api.storage.get = () => new Promise(() => {});
  activate(f.api);
  assert.equal(Object.keys(f.events).length, 4);
  await deactivate();
  assert.equal(Object.keys(f.events).length, 0);
});

test("P2 cold Bot fan-out is bounded and one failure does not mark a machine offline", async () => {
  let live = 0,
    peak = 0;
  const poll = collector(
    async (_, args) => {
      if (args[0] === "bot" && args[1] === "list")
        return {
          bots: Array.from({ length: 30 }, (_, i) => ({ name: "A" + i })),
        };
      if (args[0] !== "bot") return empty();
      peak = Math.max(++live, peak);
      await flush();
      live--;
      if (args.at(-1) === "--bot=A2") throw Error("unavailable");
      return { chats: [side], items: [] };
    },
    (h) => h,
  );
  const h = await poll("local");
  assert.ok(peak <= 4 && peak > 1);
  assert.ok(h.online && h.partial);
  assert.deepEqual(h.failedBots, ["A2"]);
  assert.equal(h.rows.length, 29);
});

test("P3 orphan GC needs complete online census, expires once and never affects another host", async (t) => {
  const old = Date.now() - 8 * 86400000;
  const foreign = JSON.stringify(["foreign", "A", "chat", "chat1"]);
  const expired = JSON.stringify(["local", "A", "chat", "old"]);
  const mark = transition({ ...side, reply: "OK" }, undefined, 1, "clear");
  const db = new Map([
    [
      "triage",
      [
        [localKey, { pinnedAt: 1, missingSince: old }],
        [foreign, { pinnedAt: 1, missingSince: old }],
        [expired, { snoozedUntil: 1, snoozedTurn: mark.turn }],
      ],
    ],
    ["marks", [[localKey, { ...mark, missingSince: old }]]],
  ]);
  let fault = "worktree";
  const f = setup(t, {
    db,
    chats: [],
    intercept: (_, args) => {
      if (args[0] === fault || args[1] === fault) throw Error("fail");
    },
  });
  await flush();
  fault = "chats";
  await f.refresh();
  assert.equal(f.writes.length, 0);
  fault = null;
  await f.refresh();
  assert.deepEqual(
    db.get("inbox.v2").triage.map(([key]) => key),
    [foreign],
  );
  assert.equal(db.get("inbox.v2").marks.length, 0);
  const n = f.posts.length;
  await f.refresh();
  assert.equal(f.writes.length, 1);
  assert.equal(f.posts.length, n + 1);
});

test("P3 failed commit leaves both sides intact, warns, retries and round-trips compressed data", async (t) => {
  const f = setup(t);
  await flush();
  await f.rpc.act({ ...f.row(), op: "pin" });
  const saved = f.db.get("inbox.v2");
  f.fail = true;
  await f.rpc.act({ ...f.row(), op: "settle" });
  assert.match(f.rpc.state().warning, /保存失败/);
  assert.equal(f.db.get("inbox.v2"), saved);
  f.fail = false;
  await f.refresh();
  assert.equal(f.rpc.state().warning, "");
  assert.equal(f.db.get("inbox.v2").marks.length, 1);
  const big = new Map(
    Array.from({ length: 6000 }, (_, i) => [
      JSON.stringify(["local", "A", "chat", i]),
      { pinnedAt: 1 },
    ]),
  );
  const packed = packInbox(new Map(), big);
  assert.ok(
    packed.compressed && Buffer.byteLength(JSON.stringify(packed)) < 256 * 1024,
  );
  assert.equal((await loadInbox({ get: () => packed })).triage.size, 6000);
  assert.throws(
    () =>
      packInbox(
        new Map(),
        new Map([[randomBytes(300000).toString("hex"), {}]]),
      ),
    { code: "STORAGE_QUOTA_EXCEEDED" },
  );
});

test("P4 RPC chunks stay under 1 MiB and join exactly across emoji, escapes and stale generations", async (t) => {
  const huge = '🪐"\\\n'.repeat(240000);
  const f = setup(t, { chats: [{ ...side, lastSaid: huge }] });
  await flush();
  assert.equal(f.posts.at(-1), null);
  const meta = f.rpc.state();
  assert.ok(meta.chunks > 1);
  const raw = Array.from({ length: meta.chunks }, (_, index) => {
    const part = f.rpc["state.chunk"]({ ...meta, index });
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 1024 * 1024);
    return part;
  }).join("");
  assert.equal(JSON.parse(raw).rows[0].reply, huge);
  await f.refresh();
  await f.refresh();
  assert.throws(() => f.rpc["state.chunk"]({ ...meta, index: 0 }), /已更新/);
});

test("S1 dynamic double-dash values remain a single CLI option, unsafe IDs never reach CLI", async () => {
  const argv = [];
  const call = cli(process.execPath, async (_, args) => {
    argv.push(args);
    return {
      stdout: JSON.stringify({
        ok: true,
        result: { chatId: "x", bot: "--other", focused: true },
      }),
    };
  });
  const row = {
    env: "node-a",
    envId: "--evil",
    name: "--other",
    isBot: true,
    id: "chat:orca_session_id:x",
  };
  await openTarget(row, {}, call);
  assert.deepEqual(argv[0], [
    "bot",
    "chats",
    "open",
    "x",
    "--bot=--other",
    "--focus",
    "--environment=--evil",
    "--json",
  ]);
  for (const id of ["--all", "a b", "chat:--help", 1, "orca_session_id:"])
    await assert.rejects(
      openTarget({ ...row, id, workspaceId: "not-opened" }, {}, call),
      /Invalid/,
    );
  assert.equal(argv.length, 1);
});

test("A10 concurrent manual refresh and event request a single trailing collection", async (t) => {
  const blocker = Promise.withResolvers();
  let polls = 0;
  const f = setup(t, {
    intercept: async (_, args) => {
      if (args[0] === "worktree" && ++polls === 1) await blocker.promise;
    },
  });
  await flush();
  f.rpc.refresh();
  f.rpc.refresh();
  f.events["agent.status.changed"]();
  await new Promise((resolve) => setTimeout(resolve, 380));
  blocker.resolve();
  await flush();
  assert.equal(polls, 2);
});

test("A12 canceling the right navigation ticket prevents late paired workspace fallback", async (t) => {
  const blocker = Promise.withResolvers();
  const f = setup(t, {
    discovery: remote("id"),
    intercept: async (_, args) => {
      if (args[0] === "worktree")
        return {
          worktrees: [{ bot: "A", botHome: true, worktreeId: "folder:a" }],
        };
      if (args[2] === "open") return blocker.promise;
    },
  });
  await flush();
  const task = f.rpc.act({
    ...f.row("chat1", "node-a"),
    op: "open",
    ticket: 8,
  });
  await f.rpc.act({ op: "cancelOpen", ticket: 8 });
  blocker.resolve({ chatId: "chat1", focused: false });
  await assert.rejects(task);
  assert.equal(
    f.hostCalls.some(([method]) => method === "workspace.open"),
    false,
  );
});

test("A13 a project sharing a Bot name consumes no standee without delegation", () => {
  const home = {
    name: "A",
    home: true,
    isBot: true,
    env: "local",
    bucket: "idle",
  };
  const project = { name: "A", env: "local", bucket: "working" };
  assert.equal(sessionSummary([home, project]).rows[0].rootOnly, undefined);
  assert.equal(
    sessionSummary([home, { ...project, delegatedFrom: "A" }]).rows[0].rootOnly,
    true,
  );
});

test("A15 undoing settle restores retry for exactly the failed turn it dismissed", async (t) => {
  const f = setup(t, { chats: [{ ...side, state: "interrupted" }] });
  await flush();
  await f.rpc.act({ ...f.row(), op: "settle" });
  assert.ok(f.row().settled);
  f.worker.dispose();
  f.launch();
  await flush();
  await f.rpc.act({ ...f.row(), op: "unsettle" });
  assert.equal(f.row().bucket, "interrupted");
  assert.ok(f.row().canSend);
  assert.equal(f.db.get("inbox.v2").marks.length, 0);
  await f.rpc.act({ ...f.row(), op: "clear" });
  await f.rpc.act({ ...f.row(), op: "settle" });
  await f.rpc.act({ ...f.row(), op: "unsettle" });
  assert.equal(f.row().bucket, "idle");
});

test("a hung Bot times out locally, aborts its read and retains healthy Bot rows", async () => {
  let hung;
  const poll = collector(
    async (_, args, signal) => {
      if (args.at(-1) === "--bot=stuck" && args[1] === "chats") {
        hung = signal;
        return new Promise(() => {});
      }
      return {
        ...empty(),
        bots: [{ name: "ok" }, { name: "stuck" }],
        chats: [side],
      };
    },
    (x) => x,
    250,
  );
  const host = await poll("local");
  assert.ok(hung.aborted && host.online && host.partial);
  assert.deepEqual(
    host.rows.map((r) => r.name),
    ["ok"],
  );
});

test("the agent list, pane and worker alias the same terminal exactly once", () => {
  const common = { terminalId: "term_same", state: "working" };
  const rows = assemble(
    "local",
    { worktrees: [{ worktreeId: "w", agents: [{ ...common, paneKey: "p" }] }] },
    [{ ...common, orcaSessionId: "s" }],
    [],
    [{ terminal: "term_same", liveness: "live", workspace: "w" }],
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ["s"],
  );
  assert.ok(rows[0].related);
});

test("A14 both ID formats link the request and preserve the live reply", () => {
  for (const id of ["x", "chat:orca_session_id:x"]) {
    const rows = assemble(
      "local",
      { worktrees: [] },
      [{ orcaSessionId: "x", lastAssistantMessage: "Chat update" }],
      [
        {
          name: "A",
          chats: [{ id: "x" }],
          items: [{ number: 1, status: "needs-you", chat: { id }, question: "Approve?" }],
        },
      ],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "x");
    assert.equal(rows[0].reply, "Chat update");
    assert.equal(rows[0].input.text, "Approve?");
  }
});

test("portrait RPC keeps bytes out of state and rejects stale hashes, disabled settings and failed reads", async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "hub-rpc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const update = avatar => writeFileSync(join(dir, "bot.json"), JSON.stringify({ avatar }));
  update("🌱");
  const f = setup(t, {
    intercept(_, args) {
      if (args[0] === "worktree")
        return { worktrees: [{ bot: "A", botHome: true, path: dir }] };
    },
  });
  await flush();
  const host = f.rpc.state().hosts[0];
  const params = { envId: "local", name: "A", hash: host.avatarHashes.A };
  assert.ok(params.hash);
  assert.equal(host.avatars, undefined);
  assert.doesNotMatch(JSON.stringify(host), /🌱|data:image/);
  assert.equal(f.rpc.avatar(params).emoji, "🌱");
  update("🌤️");
  await f.refresh();
  assert.deepEqual(f.rpc.avatar(params), { url: "" });
  delete params.hash;
  assert.equal(f.rpc.avatar(params).emoji, "🌤️");
  for (const setting of [{ preferCustomAvatar: false }, null]) {
    f.readSettings = () => setting;
    await f.configure();
    await flush();
    assert.deepEqual(f.rpc.avatar(params), { url: "" });
  }
});

test("paired defaults reach the panel by hash with SSH off and respect the avatar switch", async t => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "hub-defaults-"));
  const dir = join(root, "app.asar.unpacked", "out", "renderer", "assets");
  mkdirSync(dir, { recursive: true });
  const url = "data:image/webp;base64," + Buffer.from("RIFF0000WEBPsynthetic").toString("base64");
  writeFileSync(join(dir, "BotAvatar-demo.js"), 'var files={"../bot-mascots/A1.webp":"' + url + '"}');
  const original = process.env.ORCA_APP_RESOURCES_PATH;
  t.after(() => {
    if (original === undefined) delete process.env.ORCA_APP_RESOURCES_PATH;
    else process.env.ORCA_APP_RESOURCES_PATH = original;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.ORCA_APP_RESOURCES_PATH = root;
  let name = "Atlas", unavailable = false, settings = { fetchRemoteAvatars: false };
  const f = setup(t, {
    readSettings: () => settings,
    discovery: remote("paired"),
    intercept(env, args) {
      if (env !== "paired" || args[0] !== "bot") return;
      if (args[1] === "list" && unavailable) throw Error("no directory");
      if (args[1] === "list") return { bots: [{ name, id: "stable" }] };
      if (args[1] === "chats") return { bot: name, chats: [side] };
    },
  });
  await flush();
  const remoteHost = () => f.rpc.state().hosts.find(h => h.envId === "paired");
  const hash = remoteHost().avatarHashes.Atlas;
  const request = () => f.rpc.avatar({ envId: "paired", name, hash });
  assert.ok(hash);
  assert.equal(request().url, url);
  assert.doesNotMatch(JSON.stringify(remoteHost()), /data:image/);
  name = "Renamed";
  await f.refresh();
  assert.equal(remoteHost().avatarHashes[name], hash);
  assert.equal(request().url, url);
  assert.deepEqual(f.rpc.avatar({ envId: "paired", name, hash: "stale" }), { url: "" });
  unavailable = true;
  await f.refresh();
  assert.equal(remoteHost().directoryFailed, true);
  assert.equal(remoteHost().avatarHashes[name], hash);
  assert.equal(request().url, url);
  unavailable = false;
  settings = { preferCustomAvatar: false };
  await f.configure();
  await flush();
  assert.deepEqual(remoteHost().avatarHashes, {});
  assert.deepEqual(request(), { url: "" });
  settings = {};
  await f.configure();
  await flush();
  assert.equal(remoteHost().avatarHashes[name], hash);
  assert.equal(request().url, url);
});

test("desktop alerts default to silent and each saved opt-in works independently", async (t) => {
  for (const [state, key] of [
    ["done", "notifyOnDone"],
    ["failed", "notifyOnNeedsYou"],
    ["needs_you", "notifyOnNeedsYou"],
  ]) {
    for (const flags of [{}, { notifyOnDone: true }, { notifyOnNeedsYou: true }]) {
      const f = setup(t, {
        chats: [{ ...side, state: "working" }],
        readSettings: () => flags,
      });
      await flush();
      f.chats[0].state = state;
      await f.refresh();
      assert.equal(f.notices().length, flags[key] ? 1 : 0);
      await f.worker.dispose();
    }
  }
});

const privateSettings = {
  notifyOnNeedsYou: true,
  notifyOnDone: true,
  includeRemoteEnvironments: false,
  hideNotificationDetails: true,
};
const hidden = (title) => ({ title, body: messages.en.notificationCount });

test("P0-01 initial failure gates manual, event and timer reads until a silent recovery", async (t) => {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval", "Date"],
    now: Date.now(),
  });
  let reads = 0,
    ready = false;
  const f = setup(t, {
    discovery: remote("paired"),
    chats: [{ ...side, state: "working" }],
    readSettings() {
      reads++;
      if (!ready) throw Error("offline");
      return privateSettings;
    },
  });
  await flush();
  assert.equal(f.rpc.state().warning, messages.en.settingsFailed);
  assert.ok(f.rpc.state().incomplete);
  f.chats[0].state = "failed";
  await f.refresh();
  assert.equal(reads, 2);
  f.events["agent.status.changed"]();
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(reads, 2);
  assert.deepEqual(f.rpc.avatar({ envId: "paired", name: "A" }), { url: "" });
  assert.equal(f.rpc.state().warning, messages.en.settingsFailed);
  assert.deepEqual(f.notices(), []);
  assert.equal(f.calls.length, 0);
  ready = true;
  t.mock.timers.tick(1);
  await flush();
  assert.equal(reads, 3);
  assert.ok(f.calls.length && f.calls.every((c) => c.id === "local"));
  assert.equal(f.row().bucket, "interrupted");
  assert.equal(f.rpc.state().warning, "");
  assert.deepEqual(f.notices(), []);
  f.chats[0].state = "needs_you";
  await f.refresh();
  assert.deepEqual(f.notices(), [hidden(messages.en.notificationInput)]);
});

test("P0-01 invalid settings fail closed after a successful poll and refresh retries immediately", async (t) => {
  const f = setup(t, { readSettings: () => privateSettings });
  await flush();
  f.calls.length = 0;
  for (const value of [
    null,
    [],
    "error",
    { hideNotificationDetails: "true" },
    { notifyOnDone: 1 },
    { notifyOnNeedsYou: "true" },
  ]) {
    f.readSettings = () => value;
    await f.configure();
    assert.equal(f.rpc.state().warning, messages.en.settingsFailed);
    assert.equal(f.rpc.state().hosts.length, 0);
    assert.equal(f.rpc.state().preferCustomAvatar, false);
    assert.equal(f.calls.length, 0);
  }
  f.chats[0].state = "failed";
  f.readSettings = () => privateSettings;
  await f.refresh();
  assert.equal(f.rpc.state().warning, "");
  assert.equal(f.row().bucket, "interrupted");
  assert.deepEqual(f.notices(), []);
});

test("P0-01 late permissive settings cannot override new privacy settings", async (t) => {
  const f = setup(t, { chats: [{ ...side, state: "working" }] });
  await flush();
  const old = Promise.withResolvers(),
    recent = Promise.withResolvers();
  f.calls.length = 0;
  f.readSettings = () => old.promise;
  const first = f.configure();
  f.readSettings = () => recent.promise;
  const second = f.configure();
  f.events["workspace.changed"]();
  await flush();
  assert.equal(f.calls.length, 0);
  recent.resolve(privateSettings);
  await second;
  await flush();
  old.resolve({
    hideNotificationDetails: false,
    includeRemoteEnvironments: true,
  });
  await first;
  f.chats[0].state = "failed";
  await f.refresh();
  assert.ok(f.calls.every((c) => c.id === "local"));
  assert.deepEqual(f.notices(), [hidden(messages.en.interrupted)]);
});

for (const policy of [
  { includeRemoteEnvironments: false },
  { remoteEnvironmentsFilter: "other" },
])
  test(
    "P0-01 aborts pending hosts and stale discovery on " +
      Object.keys(policy)[0],
    async (t) => {
      const f = setup(t, { discovery: remote("paired") });
      await flush();
      assert.equal(f.row("chat1", "node-a").envId, "paired");
      const slow = Promise.withResolvers(),
        discovery = Promise.withResolvers();
      let pollSignal, discoverySignal;
      f.discover = (signal) => {
        discoverySignal = signal;
        return discovery.promise;
      };
      f.intercept = (env, args, signal) => {
        if (env === "paired" && args[1] === "chats") {
          pollSignal = signal;
          return slow.promise;
        }
      };
      await f.refresh();
      assert.ok(!pollSignal.aborted && !discoverySignal.aborted);
      f.readSettings = () => policy;
      f.discover = null;
      await f.configure();
      assert.ok(pollSignal.aborted && discoverySignal.aborted);
      f.calls.length = 0;
      slow.resolve({ chats: [{ ...side, state: "failed" }] });
      discovery.resolve({
        environments: [{ name: "other", id: "unexpected" }],
      });
      await flush();
      assert.deepEqual(
        f.rpc.state().hosts.map((h) => h.envId),
        ["local"],
      );
      assert.ok(f.calls.every((c) => c.id === "local" || !c.id));
      assert.deepEqual(f.notices(), []);
    },
  );

async function assertReadOnly(f, row) {
  assert.ok(row.isBot && row.offline && !row.canSend);
  for (const op of ["open", "retry"])
    await assert.rejects(f.rpc.act({ ...row, op }));
  const res = await f.rpc["bot.closeChats"]({
    envId: row.envId,
    botName: row.name,
    chatIds: [row.id],
    activity: [row.lastActivityAt],
  });
  assert.equal(res.closedCount, 0);
  assert.equal(
    f.calls.filter(
      ({ args }) => args[1] === "send" || ["open", "close"].includes(args[2]),
    ).length,
    0,
  );
  assert.ok(
    !f.hostCalls.some(([op]) => ["workspace.open", "terminal.focus"].includes(op)),
  );
}

test("a quiet partial keeps cached and unverified chats read-only and preserves requests", async t => {
  let fault;
  const f = setup(t, {
    intercept(_, args) {
      if (args[1] === fault) throw Object.assign(Error("private detail"), { code: "cliTimeout" });
      if (args[1] === "item")
        return { items: [{ uid: "q", status: "needs_you", chatId: side.id }] };
      if (args[1] === "chats" && fault === "unknown")
        return { chats: [{ ...side, state: "unknown" }] };
    },
  });
  await flush();
  for (fault of ["item", "unknown", "chats"]) {
    await f.refresh();
    const state = f.rpc.state();
    assert.ok(state.incomplete && state.hosts[0].partial);
    const row = f.row();
    if (fault === "chats") {
      // No matching chat or Home. Only the orphan warning can show the request.
      assert.ok(row.stale && state.unassignedInput);
      assert.ok(state.warning.includes("待拍板"));
      assert.ok(!state.warning.includes(messages["zh-CN"].partial));
    } else {
      assert.equal(state.warning, "");
      assert.equal(row.bucket, "needs_you");
      assert.equal(row.closeBlocked, true);
      assert.equal(state.counts.needs_you, 1);
    }
    if (fault !== "item") {
      await assertReadOnly(f, row);
      await assert.rejects(f.rpc.act({ ...row, op: "pin", value: true }));
    }
    assert.deepEqual(f.notices(), []);
    fault = null;
    await f.refresh();
    assert.equal(f.rpc.state().warning, "");
    assert.equal(f.row().bucket, "needs_you");
  }
});

test("host failure streaks count completed polls, reset on recovery and exclude minor gaps", async t => {
  let affected = "local", fault = "directory";
  const f = setup(t, {
    discovery: remote("r"),
    intercept(id, args) {
      if (id !== affected) return;
      if (args[0] === "bot" && args[1] === "list" && fault === "directory")
        return { bots: [{ name: "A" }], nextCursor: "more" };
      if (args[0] === "agent" && fault === "status")
        return { agents: [], truncated: true };
      if (args[1] === "worker-list" && fault === "workers")
        return { workers: [], warnings: ["private detail"] };
    },
  });
  await flush();
  const state = f.rpc.state;
  const streak = () => state().hosts.find(h => h.envId === affected).diagnostics.consecutive;
  assert.equal(streak(), 1);
  await f.refresh();
  assert.equal(state().warning, "");
  assert.equal(streak(), 2);
  await f.rpc["filters.set"]({ scope: "bots", host: "local" });
  assert.equal(streak(), 2);
  await f.refresh();
  assert.equal(state().warning, "本机 · " + messages["zh-CN"].partial);
  affected = "r";
  fault = "status";
  for (const count of [1, 2, 3]) {
    await f.refresh();
    assert.equal(streak(), count);
    assert.equal(state().warning, count < 3 ? "" : "node-a · " + messages["zh-CN"].partial);
  }
  affected = "local";
  fault = "workers";
  for (let i = 0; i < 4; i++) {
    await f.refresh();
    assert.ok(state().incomplete);
    assert.equal(streak(), 0);
    assert.equal(state().warning, "");
    assert.doesNotMatch(JSON.stringify(state().hosts[0].diagnostics), /private detail/);
  }
});

test("an owner conflict remains visible across a failed follow-up lookup", async t => {
  let lookup = "conflict";
  const f = setup(t, {
    intercept(_, args) {
      if (args[0] !== "bot") return;
      if (args[1] === "list") return { bots: [{ name: "A", id: "a" }] };
      if (args[1] === "item") {
        if (lookup === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
        return { items: lookup === "conflict" ?
          [{ uid: "q", status: "needs_you", owner: { botId: "b" } }] : [] };
      }
    },
  });
  await flush();
  assert.match(f.rpc.state().warning, /归属不一致/);
  lookup = "timeout";
  await f.refresh();
  assert.match(f.rpc.state().warning, /归属不一致/);
  lookup = "resolved";
  await f.refresh();
  assert.equal(f.rpc.state().warning, "");
});

test("debounced workspace changes refresh chats without flushing complete items", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = setup(t);
  await flush();
  f.calls.length = 0;
  f.events["agent.status.changed"]();
  f.events["workspace.changed"]();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(f.calls.filter(({args}) => args[1] === "chats").length, 1);
  assert.equal(f.calls.filter(({args}) => args[1] === "item").length, 0);
  f.chats[0].state = "needs_you";
  await f.refresh();
  assert.equal(f.calls.filter(({args}) => args[1] === "item").length, 1);
  assert.equal(f.row().bucket, "needs_you");
  t.mock.timers.tick(3000);
  f.events["agent.status.changed"]();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(f.calls.filter(({args}) => args[1] === "item").length, 2);
});

// The agent list can include a tab that the simultaneous worktree snapshot omits.
function coldBot(t, { home = true, item = false, project = false } = {}) {
  const agent = {
    orcaSessionId: "orca_session_id:demo",
    kind: "chat",
    state: "done",
    updatedAt: 1,
    lastAssistantMessage: "API error",
    workspace: "Atlas",
    worktreeId: "folder:Atlas",
  };
  return setup(t, {
    fault: "chats",
    intercept(_, args) {
      if (args[0] === "worktree") {
        if (this.worktrees) return { worktrees: this.worktrees };
        if (!home) throw Error("no worktrees");
        const worktrees = [
          {
            worktreeId: agent.worktreeId,
            botHome: true,
            bot: "Atlas",
            displayName: "Atlas",
            agents: [],
          },
        ];
        if (project)
          worktrees.push({ worktreeId: "repo", displayName: "Atlas", agents: [] });
        return { worktrees };
      }
      if (args[0] === "agent") {
        const agents = [agent];
        if (project)
          agents.push({ ...agent, worktreeId: "repo", orcaSessionId: "project" });
        return { agents };
      }
      if (args[0] !== "bot") return;
      if (args[1] === this.fault) throw Error("missing roster");
      if (args[1] === "list") return { bots: [{ name: "Atlas" }] };
      if (args[1] === "item")
        return {
          items: item
            ? [{ uid: "i", status: "working", chat: { id: "chat:orca_session_id:demo" } }]
            : [],
        };
      return {
        bot: "Atlas",
        chats: [{ ...side, id: "demo", lastSaid: agent.lastAssistantMessage }],
      };
    },
  });
}

const agentSends = (f) => f.calls.filter(({ args }) => args[1] === "send");
const atlasProject = {
  worktreeId: "folder:Atlas",
  displayName: "Atlas",
  agents: [],
};

async function assertUnverified(f) {
  const row = f.row("demo");
  assert.equal(row.bucket, "interrupted");
  assert.ok(!row.isBot && !row.offline && !row.statusUnknown);
  // A stale panel cannot assert permission by replaying a previously enabled button.
  await assert.rejects(
    f.rpc.act({ ...row, op: "retry", ownershipUnknown: false, canSend: true }),
    { message: messages["zh-CN"].ownershipUnknown },
  );
  assert.equal(agentSends(f).length, 0);
  assert.ok(row.ownershipUnknown && row.incomplete && !row.canSend);
}

for (const [source, worktrees, fault] of [
  ["worktree ps and chats failed", undefined, "chats"],
  ["worktree ps returned no rows", [], "chats"],
  ["only an unrelated namesake and a remote mirror", [
    { ...atlasProject, worktreeId: "other" },
    { ...atlasProject, hostId: "runtime:mirror" },
  ], "chats"],
  ["worktree ps and bot list failed", undefined, "list"],
])
  test("P1-02 unverified flat chat cannot resume when " + source, async (t) => {
    const f = coldBot(t, { home: false });
    f.worktrees = worktrees;
    f.fault = fault;
    await flush();
    await assertUnverified(f);
  });

test("P1-02 incomplete directory or any partial chat roster blocks only unverified retries", async (t) => {
  const f = coldBot(t, { home: false });
  const base = f.intercept;
  let directory, chats;
  f.intercept = (id, args) => {
    if (args[0] === "bot" && args[1] === "list")
      return { bots: [{ name: "Other" }], ...directory };
    if (args[1] === "chats") return { bot: "Other", chats: [], ...chats };
    return base.call(f, id, args);
  };
  await flush();
  for (const flag of [{ partial: true }, { truncated: true }, { warnings: ["partial"] }, { nextCursor: "more" }]) {
    for ([directory, chats] of [[flag, {}], [{}, flag]]) {
      await f.refresh();
      await assertUnverified(f);
    }
  }
  directory = chats = {};
  f.fault = "item";
  await f.refresh();
  const row = f.row("demo");
  assert.ok(f.rpc.state().incomplete && !row.ownershipUnknown && row.canSend);
  await f.rpc.act({ ...row, op: "retry" });
  assert.equal(agentSends(f).length, 1);
});

test("partial chat and directory snapshots preserve prior data and lock operations until recovery", async (t) => {
  const f = setup(t);
  await flush();
  const before = f.row();
  await f.rpc.act({ ...before, op: "pin", value: true });
  for (const [source, value] of [
    ["chats", { chats: [{ ...side, lastSaid: "incomplete", state: "working" }] }],
    ["chats", { chats: [] }],
    ["list", { bots: [] }],
  ]) {
    f.intercept = (_, args) =>
      args[0] === "bot" && args[1] === source ? { ...value, partial: true } : undefined;
    await f.refresh();
    assert.ok(f.rpc.state().incomplete);
    assert.equal(f.rpc.state().rows.length, 1);
    const row = f.row();
    assert.ok(row.stale && row.pinned);
    assert.equal(row.bucket, before.bucket);
    assert.equal(row.reply, before.reply);
    await assertReadOnly(f, row);
  }
  f.intercept = null;
  await f.refresh();
  assert.ok(f.row().pinned && !f.row().offline && f.row().canSend);
  assert.equal(f.rpc.state().incomplete, false);
});

test("a partial retry preflight cannot send to a previously verified chat", async (t) => {
  const f = coldBot(t);
  f.fault = null;
  await flush();
  const row = f.row("demo");
  assert.ok(row.canSend && row.bucket === "interrupted");
  const base = f.intercept;
  for (const source of ["agent", "bot"]) {
    f.intercept = (id, args) => ({
      ...base.call(f, id, args),
      partial: args[0] === source,
    });
    await assert.rejects(f.rpc.act({ ...row, op: "retry" }));
    assert.equal(agentSends(f).length, 0);
  }
  f.intercept = base;
  await f.rpc.act({ ...row, op: "retry" });
  assert.equal(agentSends(f).length, 1);
});

test("P1-02 restored Bot ownership requires a fresh activity check before sending", async (t) => {
  const f = coldBot(t, { home: false });
  await flush();
  f.fault = null;
  // The source recovers before the panel gets a new snapshot.
  await assertUnverified(f);
  await f.refresh();
  const row = f.row("demo");
  assert.ok(row.isBot && row.canSend && !row.ownershipUnknown);
  const base = f.intercept;
  f.intercept = (id, args) => args[1] === "chats"
    ? { bot: "Atlas", chats: [{ ...side, id: "demo", lastActivityAt: 2, lastSaid: "new reply" }] }
    : base.call(f, id, args);
  const before = f.calls.length;
  await assert.rejects(f.rpc.act({ ...row, op: "retry" }), /Bot 对话已更新/);
  assert.deepEqual(
    f.calls.slice(before).map(({ args }) => args.slice(0, 2).join(" ")),
    ["agent list", "bot chats"],
  );
  assert.equal(agentSends(f).length, 0);
});

test("P1-02 a matching independent worktree restores a namesake without caching a Bot owner", async (t) => {
  const f = coldBot(t, { home: false });
  await flush();
  await assertUnverified(f);
  f.worktrees = [atlasProject];
  await f.refresh();
  const row = f.row("demo");
  assert.ok(!row.isBot && row.canSend && !row.ownershipUnknown);
  await f.rpc.act({ ...row, op: "retry" });
  assert.equal(agentSends(f).length, 1);
  assert.equal(agentSends(f)[0].args[2], "orca_session_id:demo");
});

test("P1-02 an in-flight project retry stops when a poll loses ownership evidence", async (t) => {
  const f = coldBot(t, { home: false });
  f.worktrees = [atlasProject];
  await flush();
  const base = f.intercept;
  const pending = Promise.withResolvers();
  f.intercept = (id, args) => {
    if (args[0] === "agent") {
      f.intercept = base;
      return pending.promise;
    }
    return base.call(f, id, args);
  };
  const retry = f.rpc.act({ ...f.row("demo"), op: "retry" });
  await flush();
  f.worktrees = [];
  await f.refresh();
  pending.resolve(base.call(f, "local", ["agent", "list"]));
  await assert.rejects(retry);
  assert.equal(agentSends(f).length, 0);
});

for (const [source, options, fault] of [
  ["a Bot home without embedded tabs", {}, "chats"],
  ["a Bot home without a directory", {}, "list"],
  ["only the linked item when worktree ps fails", { home: false, item: true }, "chats"],
  ["both home and item evidence", { item: true }, "chats"],
])
  test("P1-02 cold start protects a flat agent using " + source, async (t) => {
    const f = coldBot(t, options);
    f.fault = fault;
    await flush();
    const board = f.rpc.state();
    assert.ok(board.incomplete);
    const chats = [...board.rows, ...board.inboxIdle];
    assert.deepEqual(chats.map((r) => r.id), ["demo"]);
    await assertReadOnly(f, chats[0]);
    assert.equal(chats[0].name, "Atlas");
    if (options.item) assert.equal(f.row("i"), undefined);
  });

test("P1-02 a recovered roster replaces the inferred row and rechecks the Bot before retry", async (t) => {
  const f = coldBot(t, { item: true });
  await flush();
  const previous = f.row("demo");
  await assertReadOnly(f, previous);
  f.fault = null;
  await f.refresh();
  const board = f.rpc.state();
  const chats = [...board.rows, ...board.inboxIdle];
  assert.equal(chats.length, 1);
  const [row] = chats;
  assert.equal(row.key, previous.key);
  assert.ok(row.isBot && !row.offline && row.canSend && !board.incomplete);
  assert.equal(row.bucket, "interrupted");
  const before = f.calls.length;
  await f.rpc.act({ ...row, op: "retry" });
  assert.deepEqual(
    f.calls.slice(before).map(({ args }) => args.slice(0, 2).join(" ")),
    ["agent list", "bot chats", "bot item", "agent send"],
  );
});

test("P1-02 a separate project sharing the Bot display name remains actionable", async (t) => {
  const f = coldBot(t, { project: true, item: true });
  await flush();
  await assertReadOnly(f, f.row("demo"));
  const row = f.row("project");
  assert.ok(!row.isBot && row.canSend && !row.offline);
  assert.equal(row.name, "Atlas");
  await f.rpc.act({ ...row, op: "retry" });
  const sends = f.calls.filter(({ args }) => args[1] === "send");
  assert.equal(sends.length, 1);
  assert.ok(sends[0].args.includes("orca_session_id:project"));
});

test("P1-02 conflicting home and item evidence stays read-only until one roster verifies the chat", async (t) => {
  const f = coldBot(t);
  const base = f.intercept;
  let verified = false;
  f.intercept = (id, args) => {
    if (args[0] === "bot" && args[1] === "list")
      return { bots: [{ name: "Atlas" }, { name: "Echo" }] };
    if (args.includes("--bot=Echo")) {
      if (args[1] === "item")
        return { items: [{ uid: "i", status: "working", chat: { id: "demo" } }] };
      if (verified)
        return { bot: "Echo", chats: [{ ...side, id: "demo" }] };
    }
    return base.call(f, id, args);
  };
  const chats = () => {
    const board = f.rpc.state();
    return [...board.rows, ...board.inboxIdle];
  };
  await flush();
  assert.equal(chats().length, 1);
  await assertReadOnly(f, chats()[0]);
  verified = true;
  await f.refresh();
  assert.deepEqual(chats().map((r) => [r.name, r.offline]), [["Echo", false]]);
});

for (const [folder, cold] of [
  ["A", false],
  ["Bot folder", false],
  ["Bot home", true],
])
  test(
    "P1-02 protects Bot identity in " +
      folder +
      " across chat failures and recovery",
    async (t) => {
      let fault = cold;
      const agent = {
        orcaSessionId: "orca_session_id:chat1",
        kind: "chat",
        state: "done",
        interrupted: true,
      };
      const f = setup(t, {
        intercept(_, args) {
          if (args[0] === "worktree")
            return {
              worktrees: [
                {
                  displayName: folder,
                  ...(cold && { botHome: true, bot: "A" }),
                  agents: [agent],
                },
              ],
            };
          if (args[0] === "agent")
            return { agents: [{ ...agent, orcaSessionId: "chat1" }] };
          if (fault && args[1] === "chats") throw Error("unavailable");
        },
      });
      await flush();
      if (!cold) {
        assert.equal(f.row().bucket, "interrupted");
        fault = true;
        await f.refresh();
      }
      const board = f.rpc.state();
      assert.deepEqual(board.hosts[0].failedChats, ["A"]);
      assert.deepEqual(board.hosts[0].failedItems, []);
      assert.deepEqual(
        [...board.rows, ...board.inboxIdle].map((r) => r.id),
        ["chat1"],
      );
      assert.equal(f.row().name, "A");
      await assertReadOnly(f, f.row());
      await f.refresh();
      await assertReadOnly(f, f.row());
      fault = false;
      await f.refresh();
      assert.equal(f.row().offline, false);
      assert.equal(f.row().bucket, "interrupted");
      assert.ok(f.row().canSend);
      await f.rpc.act({ ...f.row(), op: "retry" });
      assert.equal(f.calls.filter(({ args }) => args[1] === "send").length, 1);
    },
  );

test("P1-02 items alone can fail without locking a verified chat", async (t) => {
  let broken = false;
  const f = setup(t, {
    intercept(_, args) {
      if (args[1] === "item") {
        if (broken) throw Error("items failed");
        return { items: [{ uid: "i", status: "working", number: 1 }] };
      }
      if (args[2] === "open")
        return { chatId: side.id, bot: "A", focused: true };
      if (args[2] === "close")
        return { bot: "A", chats: [{ chatId: side.id, status: "closed" }] };
    },
  });
  await flush();
  broken = true;
  await f.refresh();
  const host = f.rpc.state().hosts[0];
  assert.deepEqual(host.failedItems, ["A"]);
  assert.deepEqual(host.failedChats, []);
  assert.ok(host.partial && !f.row("i"));
  assert.equal(f.row().offline, false);
  assert.ok((await f.rpc.act({ ...f.row(), op: "open" })).focusedLocal);
  assert.equal(
    (
      await f.rpc["bot.closeChats"]({
        envId: "local",
        botName: "A",
        chatIds: [side.id],
        activity: [side.lastActivityAt],
      })
    ).closedCount,
    1,
  );
});

test("P1-03 absent state is not completion, recovery reports exactly one finish", async (t) => {
  let state = "working";
  const f = setup(t, {
    chats: [{ id: side.id, title: "T1", home: false, lastActivityAt: 1 }],
    intercept(_, args) {
      if (!state && ["agent", "worktree"].includes(args[0]))
        throw Error("missing state");
      if (args[0] === "agent")
        return { agents: [{ orcaSessionId: side.id, kind: "chat", state }] };
    },
  });
  await flush();
  assert.equal(f.row().bucket, "working");
  state = null;
  await f.refresh();
  assert.ok(f.rpc.state().incomplete && f.row().statusUnknown);
  assert.equal(f.row().bucket, "working");
  assert.equal(f.row().state, "working");
  await assertReadOnly(f, f.row());
  assert.deepEqual(f.notices(), []);
  state = "done";
  await f.refresh();
  await f.refresh();
  assert.ok(!f.row().offline && !f.row().statusUnknown);
  assert.equal(f.row().bucket, "review");
  assert.equal(f.notices().length, 1);
  assert.deepEqual(f.notices()[0], { title: "A · 完成", body: "T1" });
});

test("P1-03 a surviving runtime source keeps its own rows actionable", async (t) => {
  const f = setup(t, {
    chats: [{ id: side.id }, { id: "other" }],
    intercept(_, args) {
      if (args[0] === "worktree") throw Error("missing");
      if (args[0] === "agent")
        return { agents: [{ orcaSessionId: side.id, state: "working" }] };
    },
  });
  await flush();
  assert.equal(f.row().bucket, "working");
  assert.ok(!f.row().offline && f.row().canSend);
  assert.ok(f.row("other").offline && f.row("other").statusUnknown);
  assert.equal(f.row("other").state, "unknown");
});

test("snoozed work wakes immediately on input or interruption with short, privacy-aware notifications", async (t) => {
  for (const [language, state, status, suffix, count] of [
    ["en", "waiting", "Needs you", " (node-a)", "1 session"],
    ["zh-CN", "failed", "中断", "（node-a）", "1 个会话"],
  ]) {
    for (const hideNotificationDetails of [false, true]) {
      const f = setup(t, {
        discovery: remote("paired"),
        chats: [{ ...side, state: "working" }],
        readSettings: () => ({ language, hideNotificationDetails, notifyOnNeedsYou: true }),
      });
      await flush();
      for (const r of f.rpc.state().rows) {
        await f.rpc.act({ ...r, op: "snooze", until: Date.now() + 3600000 });
      }
      assert.equal(f.rpc.state().rows.length, 2);
      assert.ok(f.rpc.state().rows.every(r => r.snoozedUntil));
      f.chats[0].state = state;
      await f.refresh();
      assert.ok(f.rpc.state().rows.every(r => !r.snoozedUntil));
      const expected = ["", suffix].map(host => hideNotificationDetails
        ? { title: status, body: count }
        : { title: "A · " + status + host, body: "Side" });
      assert.deepEqual(f.notices().sort((a, b) => a.title.length - b.title.length), expected);
    }
  }
});

test("P1-08 a snoozed completion never consumes the next hand-raise's cooldown", async (t) => {
  for (const state of ["failed", "needs_you"]) {
    const f = setup(t, { chats: [{ ...side, state: "working" }] });
    await flush();
    await f.rpc.act({ ...f.row(), op: "snooze", until: Date.now() + 3600000 });
    f.chats[0].state = "done";
    await f.refresh();
    assert.ok(f.row().snoozedUntil);
    assert.deepEqual(f.notices(), []);
    f.chats[0].state = state;
    await f.refresh();
    assert.equal(f.row().snoozedUntil, null);
    assert.equal(
      f.row().bucket,
      state === "failed" ? "interrupted" : "needs_you",
    );
    assert.equal(f.notices().length, 1);
  }
});

test("a deadline restores running work without resetting its clock or suppressing the next completion", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = setup(t, { chats: [{ ...side, state: "working" }] });
  await flush();
  const { started } = f.row();
  await f.rpc.act({ ...f.row(), op: "snooze", until: Date.now() + 60000 });
  t.mock.timers.tick(60000);
  await f.refresh();
  assert.equal(f.row().started, started);
  assert.equal(f.row().bucket, "working");
  assert.equal(f.row().snoozedUntil, null);
  assert.deepEqual(f.notices(), []);
  f.chats[0].state = "done";
  await f.refresh();
  assert.deepEqual(f.notices(), [{ title: "A · 完成", body: "Side" }]);
});

test("P1-08 an expired snooze restores the row without replaying the completion", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = setup(t, { chats: [{ ...side, state: "working" }] });
  await flush();
  await f.rpc.act({ ...f.row(), op: "snooze", until: Date.now() + 1000 });
  f.chats[0].state = "done";
  await f.refresh();
  t.mock.timers.tick(1000);
  await f.refresh();
  assert.equal(f.row().snoozedUntil, null);
  assert.equal(f.row().bucket, "review");
  assert.deepEqual(f.notices(), []);
});

test("P2-03 the retired detail operation cannot read a transcript", async (t) => {
  const f = setup(t);
  await flush();
  await f.rpc.act({ ...f.row(), op: "detail" });
  assert.equal(f.calls.filter(({ args }) => args[1] === "read").length, 0);
});

test("filters.v1 restores only the two whitelisted fields across worker restarts and host renames", async (t) => {
  const f = setup(t, { discovery: remote("stable") });
  await flush();
  const choice = { scope: "projects", host: "stable" };
  await f.rpc["filters.set"]({
    ...choice,
    search: "private",
    treeFilter: "review",
  });
  assert.deepEqual(f.db.get("filters.v1"), choice);
  assert.deepEqual(f.rpc.state().filters, choice);
  assert.equal(f.rpc.state().hosts.length, 2);
  await f.worker.dispose();
  f.discovery = { environments: [{ name: "renamed", id: "stable" }] };
  f.launch();
  await flush();
  assert.deepEqual(f.rpc.state().filters, choice);
  assert.equal(f.rpc.state().hosts[1].env, "renamed");
  await f.rpc["filters.set"]({ scope: "bots", host: "local" });
  await f.rpc["filters.set"]({ scope: "all", host: "all" });
  assert.deepEqual(f.db.get("filters.v1"), { scope: "all", host: "all" });
});

test("filters.v1 rejects invalid input and cannot pin the panel to a corrupted or unknown ID", async (t) => {
  for (const input of [
    null,
    {},
    [],
    { scope: "bot", host: 1 },
    { scope: "__proto__", host: "nonexistent" },
  ]) {
    const db = new Map([["filters.v1", input]]);
    const f = setup(t, { db });
    await flush();
    assert.deepEqual(f.rpc.state().filters, { scope: "all", host: "all" });
    const writes = f.writes.length; // a removed host may already have been cleared
    await assert.rejects(f.rpc["filters.set"](input));
    await assert.rejects(
      f.rpc["filters.set"]({ scope: "bots", host: "nonexistent" }),
    );
    assert.equal(f.writes.length, writes);
    await f.worker.dispose();
  }
});

test("temporary discovery errors preserve saved filters but unpairing and local-only settings reset the host", async (t) => {
  for (const unpair of [true, false]) {
    const choice = { scope: "bots", host: "stable" };
    const f = setup(t, {
      discovery: remote("stable"),
      db: new Map([["filters.v1", choice]]),
    });
    await flush();
    f.discovery = {};
    await f.refresh();
    assert.deepEqual(f.rpc.state().filters, choice);
    if (unpair) {
      f.discovery = remote("different");
      await f.refresh();
    } else {
      f.readSettings = () => privateSettings;
      await f.configure();
      await flush();
    }
    const expected = { scope: "bots", host: "all" };
    assert.deepEqual(f.db.get("filters.v1"), expected);
    assert.deepEqual(f.rpc.state().filters, expected);
    assert.equal(f.rpc.state().rows.length, unpair ? 2 : 1);
  }
});

test("P1-05 a failed second page cannot prune seven-day orphan marks for items or workers", async (t) => {
  for (const source of ["item", "worker-list"]) {
    const key = JSON.stringify([
      "local",
      "A",
      "chat",
      "late",
    ]);
    const db = new Map([
      [
        "triage",
        [[key, { pinnedAt: 1, missingSince: Date.now() - 8 * 86400000 }]],
      ],
    ]);
    let broken = true;
    const f = setup(t, {
      db,
      intercept(_, args) {
        if (!broken && source === "item" && args[1] === "chats")
          return { chats: [{ id: "late", home: true }] };
        if (args[1] !== source) return;
        if (args.at(-1) !== "--cursor=page2")
          return { items: [], workers: [], nextCursor: "page2" };
        if (broken) throw Error("page two failed");
        return {
          items: [{ uid: "late", number: 51, status: "working" }],
          workers: [{ dispatchId: "late", workspace: "w", agent: "A", liveness: "live" }],
        };
      },
    });
    await flush();
    assert.equal(f.rpc.state().hosts[0].partial, true);
    assert.equal(f.writes.length, 0);
    broken = false;
    await f.refresh();
    assert.equal(f.rpc.state().hosts[0].partial, false);
    assert.ok(f.row("late").pinned);
    assert.deepEqual(db.get("inbox.v2").triage, [[key, { pinnedAt: 1 }]]);
  }
});

test("P0-01 a partial first poll after settings recovery does not replay an old finish", async (t) => {
  let broken = false;
  const f = setup(t, {
    chats: [{ ...side, state: "working" }],
    intercept(_, args) {
      if (broken && args[1] === "chats") throw Error("offline");
    },
  });
  await flush();
  f.readSettings = () => null;
  await f.configure();
  broken = true;
  f.chats[0].state = "done";
  f.readSettings = () => privateSettings;
  await f.configure();
  await flush();
  assert.ok(f.row().offline);
  broken = false;
  await f.refresh();
  assert.equal(f.row().bucket, "review");
  assert.deepEqual(f.notices(), []);
  f.chats[0].state = "failed";
  await f.refresh();
  assert.deepEqual(f.notices(), [hidden(messages.en.interrupted)]);
});

test("P1-02 a renamed host cannot turn its cached Bot into a project or lock a local namesake", async (t) => {
  let fail = false;
  const f = setup(t, {
    discovery: remote("stable"),
    intercept(env, args) {
      if (args[0] === "agent")
        return {
          agents: [
            {
              orcaSessionId: side.id,
              kind: "chat",
              state: "failed",
              workspace: "Other",
            },
          ],
        };
      if (fail && env === "stable" && args[1] === "chats")
        throw Error("broken");
    },
  });
  await flush();
  fail = true;
  f.discovery = { environments: [{ name: "Renamed", id: "stable" }] };
  await f.refresh();
  await assertReadOnly(f, f.row(side.id, "Renamed"));
  assert.ok(f.row().isBot && f.row().canSend && !f.row().offline);
});

test("P1-06 a missing or superseded panel activity snapshot cannot authorize a single close", async (t) => {
  const f = setup(t);
  await flush();
  const input = { envId: "local", botName: "A", chatIds: [side.id] };
  const activity = [f.row().lastActivityAt];
  f.chats[0].lastActivityAt++;
  await f.refresh();
  for (const value of [input, { ...input, activity }])
    assert.equal((await f.rpc["bot.closeChats"](value)).closedCount, 0);
  assert.equal(f.calls.filter((c) => c.args[2] === "close").length, 0);
});

test("P2-04 unnamed projects and workers follow the current locale without changing their keys", async (t) => {
  const f = setup(t, {
    chats: [],
    intercept(_, args) {
      if (args[0] === "agent")
        return { agents: [{ orcaSessionId: "unnamed", state: "working" }] };
      if (args[0] === "orchestration")
        return {
          workers: [{ dispatchId: "new", workspace: "w", state: "working", liveness: "live" }],
        };
    },
  });
  await flush();
  const keys = f.rpc.state().rows.map((r) => r.key);
  assert.equal(f.row("unnamed").name, messages["zh-CN"].project);
  assert.equal(f.row("new").title, messages["zh-CN"].dispatching);
  f.readSettings = () => ({ language: "en" });
  await f.configure();
  await flush();
  assert.equal(f.row("unnamed").title, messages.en.session);
  assert.equal(f.row("new").name, messages.en.project);
  assert.deepEqual(
    f.rpc.state().rows.map((r) => r.key),
    keys,
  );
});

test("P1-02 a gap in live tabs and roster does not revoke Bot ownership", async (t) => {
  const f = setup(t);
  await flush();
  f.chats = [];
  await f.refresh();
  assert.equal(f.row(), undefined);
  f.intercept = (_, args) => {
    if (args[1] === "chats") throw Error("missing");
    if (args[0] === "agent")
      return {
        agents: [
          {
            orcaSessionId: "chat:orca_session_id:chat1",
            kind: "chat",
            state: "failed",
            workspace: "Folder",
          },
        ],
      };
  };
  await f.refresh();
  assert.equal(f.row().key, localKey);
  await assertReadOnly(f, f.row());
});

test("repo metadata is host-scoped, cached and served by hash outside snapshots", async (t) => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const f = setup(t, {
    chats: [], discovery: remote("second"),
    intercept(id, args) {
      if (args[0] === "worktree") return { worktrees: [{
        repoId: "r", repo: "Fallback", displayName: "Branch", worktreeId: "w",
        workspaceKind: "git", agents: [{ orcaSessionId: "p", state: "working" }],
      }] };
      if (args[0] === "repo") return { repos: [{
        id: "r", displayName: id === "local" ? "Example" : "Alternate",
        repoIcon: { type: "image", src: id === "local" ? png : "https://example.invalid/icon.png" },
        badgeColor: "#274782", upstream: "omit-this-field",
      }] };
    },
  });
  await flush();
  await f.refresh();
  const local = f.row("p"), remoteRow = f.row("p", "node-a");
  assert.equal(local.project, "Example");
  assert.equal(local.worktree, "Branch");
  assert.equal(remoteRow.project, "Alternate");
  assert.deepEqual(remoteRow.projectIcon, { color: "#274782" });
  const hash = local.projectIcon.hash;
  assert.ok(hash);
  assert.equal(f.rpc.projectIcon({ envId: "local", hash }).url, png);
  assert.equal(f.rpc.projectIcon({ envId: "second", hash }).url, "");
  assert.equal(f.rpc.projectIcon({ envId: "local", hash: "old" }).url, "");
  assert.doesNotMatch(JSON.stringify(f.rpc.state()), /base64|example\.invalid|omit-this-field/);
  assert.equal(f.calls.filter(({ args }) => args[0] === "repo").length, 2);
  f.readSettings = () => null;
  await f.configure();
  assert.equal(f.rpc.projectIcon({ envId: "local", hash }).url, "");
});

test("a closed target with a cached agent cannot count its question twice", async (t) => {
  const f = setup(t, {
    chats: [{ id: "home", home: true }, { ...side, unread: false }],
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat" }] };
      if (args[1] === "item") return { items: [
        { uid: "q", status: "needs_you", title: "Confirm?", chat: { id: side.id } },
      ] };
    },
  });
  await flush();
  assert.equal(f.row().bucket, "needs_you");
  f.chats.pop();
  await f.refresh();
  assert.equal(f.row("home").bucket, "needs_you");
  assert.equal(f.rpc.state().counts.needs_you, 1);
  assert.ok(f.row().offline && !f.row().input && !f.row().openItems);
  assert.equal(f.row("home").openItems.length, 1);
});

test("repo metadata failure preserves native workspace fallback and history uses exact worker IDs", async (t) => {
  const f = setup(t, {
    chats: [],
    intercept(_, args) {
      if (args[0] === "repo") throw Error("metadata unavailable");
      if (args[0] === "worktree") return { worktrees: [{
        repoId: "r", repo: "Fallback", worktreeId: "w",
        agents: ["prior", "current"].map(orcaSessionId => ({ orcaSessionId, state: "done" })),
      }] };
      if (args[0] === "orchestration") return { workers: [
        { dispatchId: "prior-run", terminal: "orca_session_id:prior", state: "succeeded",
          workspace: "w", terminalState: "reclaimable", liveness: "live" },
      ] };
    },
  });
  await flush();
  assert.ok(!f.rpc.state().incomplete);
  assert.equal(f.row("current").project, "Fallback");
  assert.equal(f.row("prior").related, true);
  assert.equal(f.row("current").related, false);
});

test("verified item signals survive a runtime gap without enabling navigation or faking a completion", async (t) => {
  let missing = false;
  const item = { uid: "run", status: "planned", chat: { id: side.id },
    links: [{ kind: "dispatch", state: "working" }] };
  const f = setup(t, {
    chats: [{ ...side, unread: false }],
    intercept(_, args) {
      if (missing && ["worktree", "agent"].includes(args[0])) throw Error("runtime missing");
      if (args[1] === "item") return { items: [item] };
    },
  });
  await flush();
  assert.equal(f.row().bucket, "idle");
  missing = true;
  item.status = "in_progress";
  await f.refresh();
  assert.ok(f.row().statusUnknown && f.row().offline && !f.row().canSend);
  assert.equal(f.row().bucket, "working");
  item.status = "needs_you";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  await assert.rejects(f.rpc.act({ ...f.row(), op: "open" }));
  item.status = "waiting";
  missing = false;
  await f.refresh();
  assert.equal(f.row().bucket, "idle");
  assert.equal(f.notices().length, 1);
});

for (const event of ["settings", "unrelated close", "rename"])
  test("A-P0-1 unanswered requests survive " + event + " and an incomplete next page", async t => {
    let name = "Atlas", page = { items: [{ uid: "q", status: "needs_you", title: "Pick one" }] };
    const f = setup(t, {
      chats: [{ id: "home", home: true }, side],
      intercept(_, args) {
        if (args[0] === "bot" && args[1] === "list") return { bots: [{ id: "one", name }] };
        if (args[1] === "item") return page;
        if (args[2] === "close") {
          this.chats = this.chats.slice(0, 1);
          return { bot: name, chats: [{ chatId: side.id, status: "closed" }] };
        }
        if (args[1] === "chats") return { bot: name, chats: this.chats };
      },
    });
    await flush();
    assert.equal(f.row("home").bucket, "needs_you");
    page = { items: [], partial: true };
    if (event === "settings") await f.configure();
    if (event === "unrelated close") {
      const result = await f.rpc["bot.closeChats"]({
        envId: "local", botName: name, chatIds: [side.id], activity: [1],
      });
      assert.equal(result.closedCount, 1);
    }
    if (event === "rename") name = "Nova";
    await f.refresh();
    const home = f.row("home");
    assert.equal(home.name, name);
    assert.equal(home.bucket, "needs_you");
    for (const op of ["snooze", "settle", "done"])
      await assert.rejects(f.rpc.act({ ...home, op, until: Date.now() + 60000 }));
    page = { items: [] };
    await f.refresh();
    assert.equal(f.row("home").bucket, "idle");
  });

test("A-P0-1 hiding a host preserves its pending requests until discovery confirms removal", async t => {
  let enabled = true, partial = false;
  const f = setup(t, {
    discovery: remote("second"),
    chats: [{ id: "home", home: true }],
    readSettings: () => ({ includeRemoteEnvironments: enabled }),
    intercept(id, args) {
      if (id === "second" && args[1] === "item")
        return partial ? { items: [], partial } : { items: [{ uid: "q", status: "needs_you" }] };
    },
  });
  await flush();
  const home = () => f.row("home", "node-a");
  assert.equal(home().bucket, "needs_you");
  enabled = false;
  await f.configure();
  await flush();
  assert.equal(home(), undefined);
  partial = enabled = true;
  await f.configure();
  await flush();
  assert.equal(home().bucket, "needs_you");
  f.discovery = { environments: [] };
  await f.refresh();
  assert.equal(home(), undefined);
  f.discovery = remote("second");
  await f.refresh();
  assert.equal(home().bucket, "idle");
});

for (const end of [{ status: "done" }, { status: "needs_you", closedAt: 1 }])
  test("A-P0-2 terminal evidence protects flat Bot chats from project retry " + end.status, async t => {
    const f = setup(t, { intercept(_, args) {
      if (args[1] === "chats") throw Error("unavailable");
      if (args[1] === "item") return { items: [{ uid: "past", chat: { id: side.id }, ...end }] };
      if (args[0] === "worktree") return { worktrees: [{ worktreeId: "w", displayName: "Draft" }] };
      if (args[0] === "agent") return { agents: [
        { kind: "chat", state: "failed", orcaSessionId: side.id, worktreeId: "w" },
      ] };
    } });
    await flush();
    const row = f.row();
    await assert.rejects(f.rpc.act({ ...row, op: "retry", canSend: true }));
    assert.equal(agentSends(f).length, 0);
    assert.ok(row.isBot && row.stale && !row.canSend && !row.openItems && !row.input);
    assert.equal(f.rpc.state().counts.needs_you, 0);
  });

test("A-P1-1 renewed dispatch uses latest for liveness and consumes its worker only once", () => {
  const bot = { name: "Atlas", chats: [side], items: [{
    status: "in_progress", chatId: side.id,
    links: [{ kind: "dispatch", ref: "first", latest: "renewal", state: "working" }],
  }] };
  const worker = { dispatchId: "renewal", liveness: "live", workspace: "w" };
  const old = { ...worker, dispatchId: "first", state: "succeeded" };
  for (const workers of [[old, worker], [worker], [old, { ...worker, state: "succeeded" }]]) {
    const rows = assemble("local", { worktrees: [] }, [], [bot], workers);
    assert.equal(rows.length, 1);
    assert.equal(transition(rows[0]).bucket, workers.at(-1).state ? "review" : "working");
  }
});

test("A-P1-2 member Home cannot absorb owner requests, ambiguous legacy Homes warn", () => {
  const member = { id: "member", home: true, homeOf: "member" };
  const owner = { id: "owner", home: true, homeOf: "owner" };
  for (const chats of [[member, owner], [member], [{ id:"a", home:true }, { id:"b", home:true }]]) {
    const alerts = [];
    const rows = assemble("local", { worktrees: [] }, [], [{
      name: "Atlas", chats, items: [{ uid: "x", status: "needs_you", chatId: "gone" }],
    }], [], "local", false, false, alerts);
    assert.ok(rows.every(r => r.home));
    assert.ok(!rows[0].input && !rows[0].openItems);
    assert.equal(alerts.length, chats.includes(owner) ? 0 : 1);
    if (chats.includes(owner)) assert.ok(rows[1].ownerHome && rows[1].input);
  }
});

test("A-P1-3 transferring a live run to Home removes the stale side chat overlay", async t => {
  const f = setup(t, { chats: [{ id: "h", home: true }, { ...side, unread: false }],
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat" }] };
      if (args[1] === "item") return { items: [{ uid: "run", chatId: side.id,
        status: "working", links: [{ kind: "dispatch", state: "working" }] }] };
    },
  });
  await flush();
  assert.equal(f.row().bucket, "working");
  f.chats.pop();
  for (let i = 0; i < 2; i++) {
    await f.refresh();
    assert.equal(f.rpc.state().counts.working, 1);
    assert.equal(f.row("h").bucket, "working");
    assert.ok(f.row().stale && !f.row().executing && !f.row().canSend);
  }
});

test("A-P1-5 flat delegates and unavailable worktrees never reappear as ready", async t => {
  let state = "embedded";
  const agent = { orcaSessionId:"prior", worktreeId:"w", state:"done", kind:"chat" };
  const f = setup(t, { chats: [], intercept(_, args) {
    if (args[0] === "agent") return { agents: [agent] };
    if (args[0] === "worktree") {
      if (state === "missing") throw Error("offline");
      return { worktrees: [{ worktreeId:"w", status:"active",
        workspaceStatus:state === "completed" ? "completed" : "in-progress",
        bot: state === "flat" || state === "embedded" ? "Atlas" : null,
        agents: state === "embedded" ? [agent] : [],
      }] };
    }
  } });
  await flush();
  assert.equal(f.row("prior").related, true);
  state = "flat";
  await f.refresh();
  assert.equal(f.row("prior").delegatedFrom, "Atlas");
  for (state of ["completed", "missing", "ready"]) {
    await f.refresh();
    assert.equal(!!f.row("prior").resting, state !== "ready");
  }
});

for (const op of ["settle", "view"])
  test("A-P1-6 " + op + " survives a restart underneath a request", async t => {
    let items = [];
    const f = setup(t, { intercept(_, args) {
      if (args[1] === "item") return { items };
    } });
    await flush();
    await f.rpc.act({ ...f.row(), op });
    const saved = f.db.get("inbox.v2").marks;
    assert.equal(saved.length, 1);
    items = [{ uid: "q", chatId: side.id, status: "needs_you" }];
    await f.refresh();
    assert.ok(!f.row().settled && f.row().bucket === "needs_you");
    await f.rpc.act({ ...f.row(), op: "pin" });
    assert.deepEqual(f.db.get("inbox.v2").marks, saved);
    await f.worker.dispose();
    items = [];
    f.launch();
    await flush();
    assert.equal(f.row().bucket, op === "view" ? "viewed" : "idle");
    assert.ok(f.row().pinned);
  });

test("A-P1-9 foreign owner is isolated from Home and retried outside the complete cache", async t => {
  let reads = 0;
  const poll = collector(async (_, args) => {
    if (args[1] === "item") return { items: [{ uid: "request", status: "needs_you",
      title: "Foreign title", owner: { botId: ++reads === 1 ? "other" : "one" } }] };
    return { ...empty(), bots: [{ id: "one", name: "Atlas" }], chats: [{ id:"home", home:true }] };
  }, x => x);
  t.after(() => poll.dispose());
  const first = await poll("local");
  assert.ok(first.partial && first.alerts[0].conflict && !first.rows[0].openItems && !first.rows[0].input);
  assert.equal(first.alerts[0].input.text, "");
  const recovered = await poll("local");
  assert.ok(!recovered.partial && recovered.rows[0].input && !recovered.alerts.length);
  assert.equal(reads, 2);
});

test("A-P1-10 another Bot with a verified matching ID cannot erase a partial request", async t => {
  let partial = true;
  const f = setup(t, { intercept(_, args) {
    if (args[0] !== "bot") return;
    if (args[1] === "list") return { bots: [{name:"A"}, {name:"B"}] };
    const b = args.includes("--bot=B");
    if (args[1] === "item") return { items: b ? [
      { uid:"q", status:"needs_you", chatId:side.id },
    ] : [] };
    return { chats: [side], bot: b ? "B" : "A", partial:b && partial };
  } });
  await flush();
  for (partial of [true, false, true]) {
    await f.refresh();
    const state = f.rpc.state();
    const b = state.rows.find(r => r.name === "B");
    assert.equal(state.counts.needs_you, 1);
    assert.ok(b.input && b.openItems.length === 1 && b.bucket === "needs_you");
    assert.ok(state.rows.every(r => r.ownershipUnknown && !r.canSend));
    if (partial) await assertReadOnly(f, b);
  }
});

test("R2 P0-2 a debounced runtime change rechecks the affected bot before notifying or retrying", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let state = "needs_you";
  const f = setup(t, {
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat", state }] };
      if (args[0] !== "bot") return;
      if (args[1] === "list") return { bots: [{ name: "A" }, { name: "B" }] };
      if (args.at(-1) === "--bot=B") return { items: [], chats: [{ ...side, id: "other" }] };
      if (args[1] === "item") return { items: state === "failed" ?
        [{ uid: "q", chatId: side.id, status: "needs_you" }] : [] };
    },
  });
  await flush();
  f.calls.length = 0;
  state = "failed";
  f.events["agent.status.changed"]();
  t.mock.timers.tick(350);
  await flush();
  await f.rpc.act({ ...f.row(), op: "retry" }).catch(() => {});
  assert.equal(agentSends(f).length, 0);
  assert.equal(f.row().bucket, "needs_you");
  assert.equal(f.calls.filter(c => c.args[1] === "item" && c.args.at(-1) === "--bot=B").length, 0);
  assert.ok(f.notices().every(n => !n.title.includes("中断")));
});

test("R2 P0-2 fresh paginated item preflight fences a retry on a previously interrupted chat", async t => {
  let mode = "clear";
  const f = setup(t, {
    chats: [{ ...side, state: "failed" }],
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat", state: "failed" }] };
      if (args[1] !== "item" || mode === "clear") return;
      if (mode === "error") throw Error("unavailable");
      if (mode === "partial") return { items: [], partial: true };
      if (!args.includes("--cursor=p2")) return { items: [], nextCursor: "p2" };
      return { items: [{ number: 1, chatId: side.id, status: mode, links: [{ kind: "dispatch", state: "working" }] }] };
    },
  });
  await flush();
  const row = f.row();
  for (mode of ["needs_you", "in_progress", "partial", "error"]) {
    await assert.rejects(f.rpc.act({ ...row, op: "retry" }));
    assert.equal(agentSends(f).length, 0);
  }
  mode = "clear";
  await f.rpc.act({ ...row, op: "retry" });
  assert.equal(agentSends(f).length, 1);
});

test("R2 P0-2 a dispatch remains protected during item timeouts until verified resolution", async t => {
  let mode = "active";
  const f = setup(t, {
    chats: [{ ...side, state: "failed" }],
    intercept(_, args) {
      if (args[1] !== "item") return;
      if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
      return { items: mode === "active" ? [{ uid: "run", status: "working", chatId: side.id,
        links: [{ kind: "dispatch", state: "working" }] }] : [], partial: mode === "gap" };
    },
  });
  await flush();
  for (mode of ["timeout", "gap", "timeout"]) {
    await f.refresh();
    assert.equal(f.row().bucket, "working");
    assert.ok(f.row().closeBlocked && f.row().cleanupBlocked);
    await assert.rejects(f.rpc.act({ ...f.row(), op: "retry" }));
    assert.equal(f.notices().length, 0);
  }
  mode = "resolved";
  await f.refresh();
  assert.equal(f.row().bucket, "interrupted");
  assert.equal(f.notices().length, 1);
});

test("R2 P0-3 host rename preserves orphan requests and consecutive gaps by machine ID", async t => {
  let gap = false;
  const f = setup(t, {
    discovery: remote("stable"),
    intercept(id, args) {
      if (id !== "stable") return;
      if (gap && args[0] === "bot" && args[1] === "list") return { bots: [], truncated: true };
      if (args[1] === "item") return { items: [{ uid: "q", status: "needs_you", title: "Choose" }] };
    },
  });
  await flush();
  gap = true;
  await f.refresh();
  await f.refresh();
  f.discovery = { environments: [{ id: "stable", name: "Renamed" }] };
  await f.refresh();
  const state = f.rpc.state();
  assert.ok(state.unassignedInput);
  assert.match(state.warning, /Renamed.*Choose/);
  assert.equal(state.hosts.find(h => h.envId === "stable").diagnostics.consecutive, 3);
  assert.ok(state.warning.includes(messages["zh-CN"].partial));
});

test("R2 P0-4 empty UIDs fall back to numbers and preserve distinct pending items across gaps", async t => {
  let items = [1, 2].map(number => ({ uid: " ", number, status: "needs_you", chatId: side.id }));
  const f = setup(t, { intercept(_, args) {
    if (args[1] === "item") return { items, partial: items.length !== 2 };
  } });
  await flush();
  assert.equal(f.row().input?.count, 2);
  items = [{ number: 1, status: "done" }];
  await f.refresh();
  assert.deepEqual(f.row().openItems.map(i => i.number), [2]);
  assert.equal(f.row().bucket, "needs_you");
});

test("R2 P0-4 unidentifiable and conflicting requests remain separate alerts outside sessions", async t => {
  let mode = "invalid";
  const f = setup(t, { intercept(_, args) {
    if (args[0] === "bot" && args[1] === "list") return { bots: [{ name: "A", id: "a" }] };
    if (args[1] === "item") return { items: mode === "invalid" ? [
      { uid: "", status: "needs_you", owner: { botId: "b" }, title: "Foreign" },
      { uid: " ", number: {}, status: "needs_you", chatId: side.id, title: "Unidentified" },
    ] : [], partial: mode === "gap" };
  } });
  await flush();
  for (mode of ["invalid", "gap"]) {
    await f.refresh();
    const state = f.rpc.state();
    assert.ok(state.unassignedInput && state.incomplete);
    assert.match(state.warning, /归属不一致/);
    assert.match(state.warning, /标识/);
    assert.doesNotMatch(state.warning, /Foreign|Unidentified/);
    assert.equal(state.counts.needs_you, 0);
  }
  mode = "clear";
  await f.refresh();
  assert.equal(f.rpc.state().warning, "");
});

test("R2 P1-5 inferred names cannot dilute a failed directory's sole listed bot", async t => {
  const f = setup(t, { intercept(_, args) {
    if (args[0] === "worktree") return { worktrees: [
      { botHome: true, bot: "Old", agents: [{ orcaSessionId: "ghost", kind: "chat", state: "done" }] },
    ] };
    if (args[1] === "chats") throw Object.assign(Error(), { code: "cliTimeout" });
  } });
  await flush();
  await f.refresh();
  await f.refresh();
  assert.ok(f.rpc.state().hosts[0].names.includes("Old"));
  assert.ok(f.rpc.state().warning.includes(messages["zh-CN"].partial));
});

test("R2 P1-5 changing settings language preserves the current machine's failure streak", async t => {
  let language = "en";
  const f = setup(t, {
    readSettings: () => ({ language, includeRemoteEnvironments: false }),
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [], partial: true };
    },
  });
  await flush();
  await f.refresh();
  language = "zh-CN";
  await f.configure();
  await flush();
  assert.equal(f.rpc.state().hosts[0].diagnostics.consecutive, 3);
  assert.ok(f.rpc.state().warning.includes(messages[language].partial));
  const tooltip = () => f.hostCalls.findLast(([op]) => op === "statusBar.update")[1].tooltip;
  assert.ok(tooltip().includes(messages[language].verifying));
  f.intercept = null;
  await f.refresh();
  assert.equal(f.rpc.state().hosts[0].diagnostics.consecutive, 0);
  assert.ok(tooltip().includes(messages[language].online));
});

test("R2 P0-2 a linked dispatch without inline state requires verified worker liveness", async t => {
  let mode = "clear";
  const f = setup(t, {
    chats: [{ ...side, state: "failed" }],
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat", state: "failed" }] };
      if (mode === "clear") return;
      if (args[1] === "item") return { items: [{ number: 1, chatId: side.id, status: "working",
        links: [{ kind: "dispatch", latest: "active" }] }] };
      if (args[1] === "worker-list") {
        if (mode === "gap") return { workers: [], partial: true };
        if (!args.includes("--cursor=next")) return { workers: [], nextCursor: "next" };
        return { workers: [{ dispatchId: "active", liveness: "live", state: mode }] };
      }
    },
  });
  await flush();
  const row = f.row();
  mode = "working";
  await assert.rejects(f.rpc.act({ ...row, op: "retry" }));
  assert.equal(agentSends(f).length, 0);
  await f.refresh();
  assert.equal(f.row().bucket, "working");
  mode = "gap";
  await f.refresh();
  assert.equal(f.row().bucket, "working");
  assert.ok(f.row().closeBlocked);
  mode = "succeeded";
  await f.refresh();
  assert.equal(f.row().bucket, "interrupted");
  await f.rpc.act({ ...f.row(), op: "retry" });
  assert.equal(agentSends(f).length, 1);
});

test("R2 P0-2 an item timeout cannot suppress a confirmed runtime request or permit a premature retry", async t => {
  let state = "working", gap = false;
  const f = setup(t, {
    intercept(_, args) {
      if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat", state }] };
      if (gap && args[1] === "item") throw Object.assign(Error(), { code: "cliTimeout" });
    },
  });
  await flush();
  state = "needs_you";
  gap = true;
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  assert.equal(f.notices().length, 1);
  state = "failed";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  assert.ok(f.row().closeBlocked && !f.row().canSend);
  await assert.rejects(f.rpc.act({ ...f.row(), op: "retry" }));
  assert.equal(agentSends(f).length, 0);
  gap = false;
  await f.refresh();
  assert.equal(f.row().bucket, "interrupted");
});

function failedChat(t, read) {
  return setup(t, {
    chats: [{ ...side, state: "failed" }],
    intercept(_, args) {
      if (args[0] === "agent" && args[1] === "list")
        return { agents: [{ orcaSessionId: side.id, kind: "chat", state: "failed" }] };
      return read(args);
    },
  });
}

for (const state of ["failed", "unknown"])
  test("R2-P0-1 retry verifies the latest dispatch even with inline state " + state, async t => {
    let mode = "before";
    const f = failedChat(t, args => {
      if (mode === "before") return;
      if (args[1] === "item") return { items: [{
        uid: "job", status: "working", chatId: side.id,
        links: [{ kind: "dispatch", ref: "old", latest: "new", state }],
      }] };
      if (args[1] === "worker-list") {
        if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
        if (!args.includes("--cursor=more")) return {
          workers: [{ dispatchId: "old", state: "failed", liveness: "live" }], nextCursor: "more",
        };
        if (mode === "partial") return { workers: [], partial: true };
        if (mode === "uncertain") return { workers: [{ dispatchId: "new", liveness: "unknown" }] };
        return { workers: [{ dispatchId: "new", state: mode, liveness: "live" }] };
      }
    });
    await flush();
    const retry = { ...f.row(), op: "retry" };
    for (mode of ["working", "partial", "timeout", "uncertain"]) {
      await f.rpc.act(retry).catch(() => {});
      assert.equal(agentSends(f).length, 0);
    }
    assert.equal(f.calls.filter(c => c.args.includes("--cursor=more")).length, 3);
    mode = "working";
    await f.refresh();
    assert.equal(f.row().bucket, "working");
    for (mode of ["timeout", "partial", "uncertain"]) {
      await f.refresh();
      assert.equal(f.row().bucket, "working");
      assert.ok(f.row().closeBlocked && f.row().cleanupBlocked);
      await assertReadOnly(f, f.row());
    }
    assert.equal(f.notices().length, 0);
    mode = "succeeded";
    await f.refresh();
    assert.equal(f.row().bucket, "interrupted");
    await f.rpc.act({ ...f.row(), op: "retry" });
    assert.equal(agentSends(f).length, 1);
  });

test("R2-P0-1 settled or unrelated links do not require a worker lookup for retry", async t => {
  const f = failedChat(t, args => {
    if (args[1] === "chats") return { chats: [{ ...side, state: "failed" }, { id: "home", home: true }] };
    if (args[1] === "item") return { items: [
      { uid: "open", status: "working", chatId: "gone", links: [{ kind: "dispatch", latest: "new" }] },
      { uid: "old", status: "working", chatId: side.id, links: [{ kind: "dispatch", settledAt: 2 }] },
    ] };
  });
  await flush();
  f.calls.length = 0;
  await f.rpc.act({ ...f.row(), op: "retry" });
  assert.equal(agentSends(f).length, 1);
  assert.ok(!f.calls.some(c => c.args[1] === "worker-list"));
});

test("R2-P0-2 string UIDs, fallback numbers and legacy IDs cannot erase a request", async t => {
  let mode = "before";
  const f = failedChat(t, args => {
    if (mode === "before" || args[1] !== "item") return;
    if (args.includes("--cursor=next")) return { items: [
      { uid: "", number: 7, chatId: side.id, status: "needs_you", version: 1 },
      { id: "7", chatId: side.id, status: "needs_you", version: 1 },
    ] };
    return { items: [{ uid: "7", status: "done", version: 2 }],
      nextCursor: mode === "full" ? "next" : null, partial: mode === "gap" };
  });
  await flush();
  mode = "full";
  await f.rpc.act({ ...f.row(), op: "retry" }).catch(() => {});
  assert.equal(agentSends(f).length, 0);
  for (mode of ["full", "gap"]) {
    await f.refresh();
    assert.equal(f.row().input?.count, 2);
    assert.equal(f.row().bucket, "needs_you");
    assert.equal(f.rpc.state().incomplete, mode === "gap");
  }
  mode = "resolved";
  await f.refresh();
  assert.equal(f.row().bucket, "interrupted");
});

test("R2-P0-2 contradictory copies of one version block a send in either page order", async t => {
  let records = [];
  const f = failedChat(t, args => {
    if (args[1] === "item") return { items: records };
  });
  await flush();
  records = ["done", "needs_you"].map(status => ({ number: 7, chatId: side.id, status, version: 2 }));
  await f.rpc.act({ ...f.row(), op: "retry" }).catch(() => {});
  assert.equal(agentSends(f).length, 0);
  for (let i = 0; i < 2; i++) {
    await f.refresh();
    assert.ok(f.rpc.state().incomplete && !f.row().canSend);
    assert.equal(f.row().input?.count, 1);
    records.reverse();
  }
  delete records[1].version;
  await f.refresh();
  assert.ok(f.rpc.state().incomplete && f.row().input);
  records[1].version = 2;
  records[0].version++;
  await f.refresh();
  assert.ok(!f.rpc.state().incomplete && !f.row().input);
});

test("R2-P1-1 an unverified dispatch is read-only even on the first poll", async t => {
  let active = true;
  const f = setup(t, {
    intercept(_, args) {
      if (args[1] === "item") return { items: active ? [{
        uid: "job", status: "working", chatId: side.id, links: [{ kind: "dispatch", ref: "run" }],
      }] : [] };
      if (args[2] === "close") return { bot: "A", chats: [{ chatId: side.id, status: "closed" }] };
    },
  });
  await flush();
  for (let i = 0; i < 2; i++) {
    const row = f.row(), state = f.rpc.state();
    assert.ok(row.dispatchUnknown && row.statusUnknown && row.incomplete && row.closeBlocked && row.cleanupBlocked);
    assert.ok(state.incomplete && state.hosts[0].online && state.hosts[0].partial);
    assert.equal(state.hosts[0].diagnostics.unverifiedRows, 1);
    await assertReadOnly(f, row);
    await f.refresh();
  }
  active = false;
  await f.refresh();
  assert.ok(!f.rpc.state().incomplete && !f.row().offline && !f.row().closeBlocked);
});

for (const state of ["failed", "done"])
  test("R2-P1-2 confirm a " + state + " notification once after item timeouts", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    let gap = false;
    const f = setup(t, {
      chats: [{ ...side, state: "working" }],
      intercept(_, args) {
        if (args[1] === "item" && gap) throw Object.assign(Error(), { code: "cliTimeout" });
      },
    });
    await flush();
    f.chats[0].state = state;
    gap = true;
    await f.refresh();
    await f.refresh();
    assert.deepEqual(f.notices(), []);
    gap = false;
    await f.refresh();
    const title = state === "failed" ? "A · 中断" : "A · 完成";
    assert.deepEqual(f.notices(), [{ title, body: "Side" }]);
    t.mock.timers.tick(31000);
    await f.refresh();
    assert.equal(f.notices().length, 1);
  });

test("R2-P1-1 an unresolved dispatch never hides a verified request from the runtime", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = setup(t, {
    chats: [{ ...side, state: "working" }],
    intercept(_, args) {
      if (args[1] === "item" && this.chats[0].state !== "working")
        return { items: [{ number: 1, status: "working", chatId: side.id,
          links: [{ kind: "dispatch", latest: "unknown" }] }] };
    },
  });
  await flush();
  f.chats[0].state = "needs_you";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  assert.equal(f.notices().length, 1);
  await assertReadOnly(f, f.row());
  await flush();
  t.mock.timers.tick(31000);
  f.chats[0].state = "failed";
  f.chats[0].lastActivityAt++;
  await f.refresh();
  assert.equal(f.notices().length, 1);
});

test("R2-P1-2 a pending completion expires on a changed turn, a read or a confirmed request", async t => {
  for (const change of ["different turn", "view", "request", "snooze", "settings"]) {
    let gap = false;
    const f = setup(t, {
      chats: [{ ...side, state: "working" }],
      intercept(_, args) {
        if (args[1] === "item" && gap) return { items: [], partial: true };
      },
    });
    await flush();
    if (change === "snooze") await f.rpc.act({ ...f.row(), op: "snooze", until: Date.now() + 60000 });
    gap = true;
    f.chats[0].state = "done";
    await f.refresh();
    assert.deepEqual(f.notices(), []);
    if (change === "different turn") f.chats[0].lastActivityAt++;
    if (change === "view") await f.rpc.act({ ...f.row(), op: "view" });
    if (change === "request") f.chats[0].state = "needs_you";
    gap = false;
    if (change === "settings") await f.configure();
    await f.refresh();
    await f.refresh();
    assert.deepEqual(f.notices().map(n => n.title), change === "request" ? ["A · 待拍板"] : [], change);
  }
});

async function assertCloseProtected(f) {
  const result = await f.rpc["bot.closeChats"]({
    envId: "local", botName: "A", chatIds: [side.id], activity: [side.lastActivityAt],
  });
  assert.equal(result.closedCount, 0);
  assert.ok(!f.calls.some(({ args }) => args[2] === "close"));
  await flush();
  assert.ok(f.row().closeBlocked && f.row().cleanupBlocked);
}

test("R3-P0-1 a missing tail cannot resolve the same revision of a pending request", async t => {
  let mode = "conflict", version = 2, tailVersion = 2;
  const item = { number: 7, chatId: side.id };
  const f = setup(t, { intercept(_, args) {
    if (args[2] === "close") return { bot: "A", chats: [{ chatId: side.id, status: "closed" }] };
    if (args[1] !== "item") return;
    if (!args.includes("--cursor=tail")) return {
      items: [{ ...item, version, status: "done" }], nextCursor: "tail",
    };
    if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
    return { items: mode === "conflict" ? [{ ...item, version: tailVersion, status: "needs_you" }] : [] };
  } });
  await flush();
  assert.equal(f.row().input?.count, 1);
  mode = "timeout";
  for (version of ["2", 1, undefined]) {
    await f.refresh();
    await assertCloseProtected(f);
    assert.equal(f.row().bucket, "needs_you");
    assert.equal(f.rpc.state().counts.needs_you, 1);
  }
  version = 3;
  await f.refresh();
  assert.ok(f.rpc.state().incomplete && !f.row().input && !f.row().closeBlocked);
  version = 2;
  mode = "conflict";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
  mode = "complete";
  await f.refresh();
  assert.ok(!f.rpc.state().incomplete && !f.row().input && !f.row().closeBlocked);

  // Even a legacy unversioned conflict cannot be resolved by losing a page.
  version = tailVersion = undefined;
  mode = "conflict";
  await f.refresh();
  mode = "timeout";
  await f.refresh();
  assert.equal(f.row().bucket, "needs_you");
});

test("R3-P1-1 an active dispatch beats a conflicting terminal item in either page order", async t => {
  for (const reverse of [false, true]) {
    const item = { number: 7, version: 2, chatId: side.id };
    const records = [
      { ...item, status: "done" },
      { ...item, status: "working", links: [{ kind: "dispatch", latest: "run" }] },
    ];
    if (reverse) records.reverse();
    const f = setup(t, { intercept(_, args) {
      if (args[1] === "item") return args.includes("--cursor=tail")
        ? { items: [records[1]] } : { items: [records[0]], nextCursor: "tail" };
      if (args[1] === "worker-list") return { workers: [{ dispatchId: "run", liveness: "live" }] };
      if (args[2] === "close") return { bot: "A", chats: [{ chatId: side.id, status: "closed" }] };
    } });
    await flush();
    await assertCloseProtected(f);
    assert.equal(f.row().bucket, "working");
    assert.ok(f.rpc.state().incomplete && !f.row().canSend);
    records.find(r => r.status === "done").version++;
    await f.refresh();
    assert.ok(!f.rpc.state().incomplete && !f.row().closeBlocked);
  }
});

test("R3-P1-2 a missing dispatch locks actions without masking a verified run or its completion", async t => {
  for (const active of ["working", "running", "in_progress"]) {
    let state = "idle";
    const f = setup(t, {
      chats: [{ ...side, unread: false }],
      intercept(_, args) {
        if (args[0] === "agent") return { agents: [{ orcaSessionId: side.id, kind: "chat", state }] };
        if (args[1] === "item" && state === active) return { items: [
          { uid: "job", status: "working", chatId: side.id, links: [{ kind: "dispatch", ref: "run" }] },
        ] };
      },
    });
    await flush();
    assert.equal(f.row().bucket, "idle");
    state = active;
    await f.refresh();
    assert.equal(f.row().bucket, "working");
    assert.equal(f.rpc.state().counts.working, 1);
    assert.ok(f.row().dispatchUnknown && f.row().statusUnknown && f.row().closeBlocked);
    await assertReadOnly(f, f.row());
    await flush();
    assert.equal(f.notices().length, 0);
    state = "done";
    await f.refresh();
    await f.refresh();
    assert.deepEqual(f.notices().map(n => n.title), ["A · 完成"]);
  }
});

test("R3-P1-3 a cancelled or superseded completion cannot consume the next request's cooldown", async t => {
  for (const state of ["cancelled", "canceled", "cancellation", "stopped"]) {
    let gap = false;
    const f = setup(t, {
      chats: [{ ...side, state: "working" }],
      intercept(_, args) {
        if (gap && args[1] === "item") throw Object.assign(Error(), { code: "cliTimeout" });
      },
    });
    await flush();
    f.chats[0].state = "done";
    gap = true;
    await f.refresh();
    const turn = f.row().turn;
    assert.equal(f.notices().length, 0);
    f.chats[0].state = state;
    if (state === "canceled") {
      // A cancellation seen during the gap must discard the pending notice.
      await f.refresh();
      f.chats[0].state = "done";
    }
    gap = false;
    await f.refresh();
    assert.equal(f.row().turn, turn);
    assert.deepEqual(f.notices(), [], state);
    f.chats[0].state = "needs_you";
    await f.refresh();
    assert.deepEqual(f.notices().map(n => n.title), ["A · 待拍板"]);
  }
});

test("R4 a versioned first page cannot resolve a conflicting request without a comparable revision", async t => {
  for (const version of [undefined, null, "", " ", false, "invalid"]) {
    let mode = "conflict";
    const item = { number: 7, chatId: side.id };
    const f = setup(t, { intercept(_, args) {
      if (args[1] !== "item") return;
      if (mode === "overlap") return { partial: true, items: [{ ...item, status: "needs_you", version: 1 }] };
      if (!args.includes("--cursor=tail")) return {
        items: [{ ...item, status: "done", version: 2 }], nextCursor: "tail",
      };
      if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
      return { items: mode === "complete" ? [] : [{ ...item, status: "needs_you", version }] };
    } });
    await flush();
    assert.equal(f.row().input?.count, 1);
    mode = "timeout";
    await f.refresh();
    await assertCloseProtected(f);
    assert.equal(f.row().bucket, "needs_you");
    assert.equal(f.row().input?.count, 1);
    mode = "overlap";
    await f.refresh();
    mode = "timeout";
    await f.refresh();
    assert.equal(f.row().input?.count, 1);
    mode = "complete";
    await f.refresh();
    assert.ok(!f.rpc.state().incomplete && !f.row().input && !f.row().closeBlocked);
  }
});

test("R4 tied working copies preserve a live successor in either page order and across a missing tail", async t => {
  for (const reverse of [false, true]) {
    const item = { number: 7, version: 2, chatId: side.id, status: "working" };
    const previous = { ...item, links: [{ kind: "dispatch", ref: "old" }] };
    const renewed = { ...item, links: [{ kind: "dispatch", ref: "old", latest: "new" }] };
    let mode = "conflict";
    const f = setup(t, { intercept(_, args) {
      if (args[1] === "worker-list") return { workers: [
        { dispatchId: "old", state: "succeeded" }, { dispatchId: "new", liveness: "live" },
      ] };
      if (args[1] !== "item") return;
      if (mode === "complete") return { items: [previous] };
      if (!args.includes("--cursor=tail")) return {
        items: [mode === "conflict" && reverse ? renewed : previous], nextCursor: "tail",
      };
      if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
      return { items: [reverse ? previous : renewed] };
    } });
    await flush();
    for (mode of ["conflict", "timeout"]) {
      await f.refresh();
      assert.equal(f.row().bucket, "working");
      assert.equal(f.row().openItems.length, 1);
      assert.ok(f.rpc.state().incomplete && !f.row().canSend);
      await assertCloseProtected(f);
    }
    mode = "complete";
    await f.refresh();
    assert.ok(!f.rpc.state().incomplete && !f.row().closeBlocked);

    // Do not attribute the successor to the wrong chat on conflicting targets.
    renewed.chatId = "other";
    f.chats.push({ ...side, id: "other" });
    for (mode of ["conflict", "timeout"]) {
      await f.refresh();
      for (const id of [side.id, "other"])
        assert.ok(f.row(id).dispatchUnknown && f.row(id).closeBlocked && !f.row(id).canSend);
    }
  }
});

test("R4 explicit cancellation during a dispatch gap drops a pending completion without using cooldown", async t => {
  for (const change of [{ state: "cancelled" }, { outcome: "cancellation" }, {}]) {
    let mode = "complete";
    const f = setup(t, {
      chats: [{ ...side, state: "working" }],
      intercept(_, args) {
        if (args[1] !== "item") return;
        if (mode === "timeout") throw Object.assign(Error(), { code: "cliTimeout" });
        if (mode === "unknown") return { items: [
          { number: 7, status: "working", chatId: side.id, links: [{ kind: "dispatch", ref: "missing" }] },
        ] };
      },
    });
    await flush();
    mode = "timeout";
    f.chats[0].state = "done";
    await f.refresh();
    const turn = f.row().turn;
    mode = "unknown";
    f.chats[0] = { ...side, ...change };
    await f.refresh();
    assert.ok(f.row().dispatchUnknown && f.row().closeBlocked);
    assert.deepEqual(f.notices(), []);
    mode = "complete";
    f.chats[0] = { ...side };
    await f.refresh();
    await f.refresh();
    assert.equal(f.row().turn, turn);
    if (!change.state && !change.outcome) {
      assert.deepEqual(f.notices().map(n => n.title), ["A · 完成"]);
      continue;
    }
    assert.deepEqual(f.notices(), []);
    f.chats[0].state = "needs_you";
    await f.refresh();
    assert.deepEqual(f.notices().map(n => n.title), ["A · 待拍板"]);
  }
});
