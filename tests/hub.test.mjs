import test from "node:test";
import assert from "node:assert/strict";
import { assemble, interrupted, transition, notice } from "../src/model.mjs";
import { collector, environments, retryArgs } from "../src/collect.mjs";
const root = {
  env: "node-a",
  id: "a",
  name: "Bot",
  isBot: true,
  ask: "问题",
  reply: "回答",
  state: "done",
  unread: true,
};
const running = transition({ ...root, state: "working" }, undefined, 0);
const done = transition(root, running, 1000);
test("per-machine discovery, filtering and identical worktree/session IDs", () => {
  const list = [{ name: "node-a" }, { name: "node-b" }];
  assert.deepEqual(environments(list, {}), ["local", "node-a", "node-b"]);
  assert.deepEqual(
    environments(list, { remoteEnvironmentsFilter: " node-a,missing " }),
    ["local", "node-a"],
  );
  assert.deepEqual(environments(list, { includeRemoteEnvironments: false }), [
    "local",
  ]);
  const rows = ["local", "node-a"].flatMap((env) =>
    assemble(
      env,
      {
        worktrees: [
          {
            worktreeId: "same",
            agents: [{ orcaSessionId: "a", state: "working" }],
          },
        ],
      },
      [],
      [{ name: "Bot", chats: [root], items: [] }],
    ),
  );
  assert.notEqual(rows[0].key, rows[1].key);
  assert.ok(
    rows.every((r) => r.workspaceId === "same" && r.state === "working"),
  );
});
test("a hung machine never blocks publishing others, items cached", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const results = [],
    items = [];
  const read = async (env, args) => {
    if (env === "stuck") return new Promise(() => {});
    if (args.includes("item")) items.push(env);
    return {
      worktrees: [],
      agents: [],
      workers: [],
      bots: [{ name: "bot" }],
      chats: [],
      items: [],
    };
  };
  const poll = collector(read, (x) => results.push(x), 50);
  const slow = poll("stuck");
  await Promise.all([poll("local"), poll("node-a")]);
  assert.equal(results.length, 2);
  assert.ok(results.every((h) => h.online));
  await poll("node-a");
  assert.equal(items.length, 2);
  t.mock.timers.tick(50);
  await slow;
  assert.equal(results.at(-1).online, false);
});
test("review, view, leave for 45s, clear without bouncing", () => {
  assert.equal(done.bucket, "review");
  const viewed = transition(
    { ...root, unread: false, active: true },
    done,
    2000,
  );
  assert.equal(viewed.bucket, "viewed");
  const away = transition(root, viewed, 5000);
  assert.equal(transition(root, away, 49999).bucket, "viewed");
  const clear = transition(root, away, 50000);
  assert.equal(clear.bucket, "idle");
  assert.equal(transition(root, clear, 60000).bucket, "idle");
  assert.equal(
    transition({ ...root, reply: "new" }, clear, 70000).bucket,
    "review",
  );
});
test("panel view and active 3 minute expiry", () => {
  const active = { ...root, active: true };
  const s = transition(active, done, 100, "view");
  assert.equal(transition(active, s, 180099).bucket, "viewed");
  assert.equal(transition(active, s, 180100).bucket, "idle");
});
test("only root completion, never bootstrap, worker or child", () => {
  assert.equal(
    notice(root, done, running, { notifyOnDone: true }, 1000, false),
    "Bot · Done (node-a)",
  );
  assert.equal(notice(root, done, running, { notifyOnDone: true }, 1000, true), undefined);
  for (const child of [{ delegatedFrom: "Alice" }, { isBot: false }])
    assert.equal(
      notice({ ...root, ...child }, done, running, { notifyOnDone: true }, 1000, false),
      undefined,
    );
  assert.equal(
    notice(root, done, running, { notifyOnDone: false }, 1000, false),
    undefined,
  );
});
test("ignore interruption per turn and exclude deliberate silence", () => {
  for (const patch of [
    { reply: "" },
    { interrupted: true },
    { outcome: "failure" },
    { outcome: "interruption" },
    { reply: "API error: failed" },
  ])
    assert.ok(interrupted({ ...root, ...patch }));
  for (const patch of [
    { reply: "NO_REPLY", interrupted: true },
    { outcome: "cancellation", interrupted: true },
    { home: true, reply: "" },
    { state: "working", reply: "" },
  ])
    assert.ok(!interrupted({ ...root, ...patch }));
  const bad = { ...root, interrupted: true };
  const ignored = transition(bad, transition(bad), 20, "clear");
  assert.equal(transition(bad, ignored, 30).bucket, "idle");
  assert.equal(
    transition({ ...bad, updated: 40 }, ignored, 40).bucket,
    "interrupted",
  );
});
test("open owner items survive closed tabs, active workers deduplicated", () => {
  const rows = assemble(
    "local",
    {
      worktrees: [
        {
          worktreeId: "w",
          bot: "Bot",
          agents: [{ orcaSessionId: "worker", state: "working" }],
        },
      ],
    },
    [],
    [
      {
        name: "Bot",
        chats: [{ id: "home", home: true }, { closed: true, id: "c" }],
        items: [
          {
            uid: "1",
            chat: { id: "c" },
            assignee: { kind: "owner" },
            question: "确认？",
          },
          { uid: "2", status: "needs-you" },
          { uid: "3", status: "waiting" },
          { uid: "4", closedAt: 1, status: "needs-you" },
        ],
      },
    ],
    [{ workspace: "w", liveness: "live" }],
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].input.count, 2);
  assert.equal(rows[0].input.text, "确认？");
  assert.deepEqual(
    rows.map((x) => transition(x).bucket),
    ["needs_you", "working"],
  );
});
test("local/remote alerts, cooldown and exact retry address", () => {
  for (const state of ["permission", "waiting", "blocked", "done"]) {
    const r = { ...root, env: "local", state, interrupted: state === "done" };
    const s = transition(r);
    const status = state === "done" ? "Interrupted" : "Needs you";
    assert.equal(notice(r, s, null, { notifyOnNeedsYou: true }, 0, false), "Bot · " + status);
    assert.equal(notice(r, s, { notified: 0 }, { notifyOnNeedsYou: true }, 29999, false), undefined);
    assert.equal(
      notice(root, s, { notified: 0 }, { notifyOnNeedsYou: true }, 30000, false),
      "Bot · " + status + " (node-a)",
    );
  }
  assert.deepEqual(retryArgs("abc").slice(0, 3), [
    "agent",
    "send",
    "orca_session_id:abc",
  ]);
});
import {
  start,
  openTarget,
  notificationBody,
  resolvePluginKey,
} from "../src/worker.mjs";
import { setImmediate as settle } from "node:timers/promises";
test("worker keeps remote cache, scopes actions and rejects stale or duplicate retry", async (t) => {
  const handles = {},
    alerts = [],
    writes = [],
    calls = [];
  let offline = false,
    state = "blocked",
    at = 10;
  const api = {
    panels: { handle: (k, f) => (handles[k] = f), post() {} },
    commands: { register() {} },
    events: { on: () => ({ dispose() {} }) },
    host: {
      call: async (k, p) => {
        if (k === "notifications.show") alerts.push(p.title);
      },
    },
    storage: { get: async () => [], set: async (k, v) => writes.push(v) },
    settings: { get: async () => ({ language: "zh-CN", notifyOnNeedsYou: true }), onDidChange: () => ({ dispose() {} }) },
  };
  const worker = start(api, () => async (env, args) => {
    calls.push([env, ...args]);
    if (!env) return { environments: [{ name: "node-a", id: "node-a" }] };
    if (env === "node-a" && offline) throw Error("offline");
    if (args[2] === "open") return { chatId: args[3], bot: "Bot", focused: false };
    return {
      bots: env === "node-a" ? [{ name: "Bot" }] : [],
      worktrees: [],
      workers: [],
      items: [],
      agents: [
        {
          orcaSessionId: "a",
          kind: "chat",
          state: env === "node-a" ? state : "idle",
        },
      ],
      chats: [
        {
          id: "a",
          lastActivityAt: at,
          lastSaid: "API error",
          lastAsked: "question",
        },
      ],
    };
  });
  t.after(() => worker.dispose());
  await settle();
  assert.deepEqual(alerts, []);
  offline = true;
  handles.refresh();
  await settle();
  const row = handles.state().rows.find((r) => r.env === "node-a");
  assert.ok(row.offline);
  await assert.rejects(handles.act({ ...row, op: "open" }), /不可达/);
  offline = false;
  state = "done";
  handles.refresh();
  await settle();
  assert.deepEqual(alerts, ["Bot · 中断（node-a）"]);
  handles.refresh();
  await settle();
  assert.equal(alerts.length, 1);
  const current = handles.state().rows.find((r) => r.env === "node-a");
  await handles.act({ ...current, op: "open" });
  assert.deepEqual(calls.at(-1), [
    "node-a",
    "bot",
    "chats",
    "open",
    "a",
    "--bot=Bot",
    "--focus",
  ]);
  at++;
  await assert.rejects(handles.act({ ...current, op: "retry" }), /已更新/);
  at--;
  await handles.act({ ...current, op: "retry" });
  await assert.rejects(handles.act({ ...current, op: "retry" }));
  assert.equal(
    calls.filter((c) => c[2] === "send" && c[0] === "node-a").length,
    1,
  );
  assert.equal(writes.length, 1);
  assert.ok(!JSON.stringify(writes).includes("question"));
});
test("ps nested outcomes and parent pane delegation survive assembly", () => {
  const rows = assemble(
    "node-a",
    {
      worktrees: [
        {
          agents: [
            {
              orcaSessionId: "child",
              parentPaneKey:
                "structured-agent-session-12345678-1234-1234-1234-123456789abc:p",
              state: "done",
              mainAgent: { outcome: "cancellation" },
              interrupted: true,
            },
          ],
        },
      ],
    },
    [],
    [
      {
        name: "A",
        chats: [{ id: "12345678-1234-1234-1234-123456789abc", home: true }],
        items: [],
      },
      { name: "B", chats: [{ id: "child", lastAsked: "question" }], items: [] },
    ],
  );
  assert.equal(rows[1].delegatedFrom, "A");
  assert.equal(transition(rows[1], running).bucket, "idle");
});
test("exclude runtime mirrors from a scoped host without losing the original", () => {
  const mirror = {
    hostId: "runtime:node-a",
    orcaSessionId: "x",
    state: "working",
  };
  const ps = { worktrees: [{ hostId: mirror.hostId, agents: [mirror] }] };
  assert.equal(assemble("local", ps, [mirror], []).length, 0);
  assert.equal(
    assemble("node-a", ps, [{ ...mirror, hostId: "local" }], []).length,
    1,
  );
});

test("roster includes the calling Bot even when otherBots excludes it", async () => {
  const calls = [];
  let release;
  const worktrees = new Promise((resolve) => {
    release = resolve;
  });
  const poll = collector(
    async (env, args) => {
      calls.push(args);
      if (args[0] === "worktree") return worktrees;
      if (args.join(" ") === "bot list")
        return {
          bots: [
            { name: "Atlas" },
            { name: "Nova" },
            { name: "其他服务器", server: {} },
            { name: "其他客户端", client: {} },
          ],
        };
      return { agents: [], workers: [], chats: [], items: [] };
    },
    (result) => result,
  );
  const job = poll("local");
  await settle();
  const queried = calls.filter((a) => a[1] === "chats").map((a) => a.at(-1).slice(6));
  release({ worktrees: [], otherBots: [{ name: "Nova" }] });
  assert.deepEqual((await job).names, ["Atlas", "Nova"]);
  assert.deepEqual(queried, ["Atlas", "Nova"]);
});
test("notification titles use short localized states and only identify remote hosts", () => {
  for (const [lang, suffix, fallback, statuses] of [
    ["en", " (studio)", "Worker", ["Done", "Needs you", "Interrupted"]],
    ["zh-CN", "（studio）", "协作任务", ["完成", "待拍板", "中断"]],
  ]) {
    for (const [i, state] of ["done", "waiting", "failed"].entries()) {
      for (const env of ["local", "studio"]) {
        const r = { ...root, state, name: "Alpha", env, title: "Private" };
        const s = transition(r, running);
        const title = (name, hideNotificationDetails = false) =>
          notice({ ...r, name }, s, running, { notifyOnDone: true, notifyOnNeedsYou: true, hideNotificationDetails }, 1000, false, lang);
        const expected = statuses[i] + (env === "local" ? "" : suffix);
        assert.equal(title(r.name), "Alpha · " + expected);
        assert.equal(title(""), fallback + " · " + expected);
        assert.equal(title(r.name, true), statuses[i]);
      }
    }
  }
});
test("notification bodies use short fallbacks, respect privacy and keep 48 whole graphemes", () => {
  const row = { ask: "private", reply: "private" };
  for (const [lang, home, count] of [
    ["en", "Home chat", "1 session"],
    ["zh-CN", "主聊", "1 个会话"],
  ]) {
    for (const patch of [{}, { title: " Home " }, { home: true, title: "Private" }]) {
      const chat = { ...row, ...patch };
      assert.equal(notificationBody(chat, lang), home);
      assert.equal(notificationBody({ ...chat, input: { text: "Private" } }, lang), home);
      assert.equal(notificationBody(chat, lang, true), count);
    }
    const side = { ...row, title: "  标题" + "👩‍💻".repeat(60) };
    assert.equal(notificationBody(side, lang), "标题" + "👩‍💻".repeat(46));
    assert.equal(notificationBody(side, lang, true), count);
  }
});
test("development and installed plugin keys", () => {
  assert.equal(
    resolvePluginKey("file:///workspace/orca-bot-hub/src/worker.mjs"),
    "local.bot-hub",
  );
  assert.equal(
    resolvePluginKey(
      "file:///Application%20Support/orca/plugins/team-name.bot-hub/hash/src/worker.mjs",
    ),
    "team-name.bot-hub",
  );
});
test("workspace and agent events coalesce locally, open refreshes all hosts", async (t) => {
  const events = new Map(),
    commands = {},
    calls = [];
  const api = {
    events: {
      on(key, handler) {
        events.set(key, handler);
        return { dispose: () => events.delete(key) };
      },
    },
    commands: { register: (k, f) => (commands[k] = f) },
    panels: { handle() {}, post() {} },
    host: { call: async () => {} },
    storage: { get: async () => [] },
    settings: { get: async () => ({language:"zh-CN"}), onDidChange: () => ({ dispose() {} }) },
  };
  const worker = start(api, () => async (env, args) => {
    calls.push([env, ...args]);
    return {
      environments: [{ name: "node-a", id: "node-a" }],
      bots: [],
      worktrees: [],
      agents: [],
      workers: [],
    };
  });
  t.after(() => worker.dispose());
  await settle();
  assert.deepEqual(
    [...events.keys()],
    [
      "agent.status.changed",
      "workspace.changed",
      "workspace.created",
      "workspace.removed",
    ],
  );
  calls.length = 0;
  for (const listener of events.values()) listener();
  assert.equal(calls.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 420));
  assert.deepEqual(
    calls.filter((c) => c[1] === "bot"),
    [["local", "bot", "list"]],
  );
  assert.ok(calls.every((c) => c[0] === "local"));
  calls.length = 0;
  await commands["hub.open"]();
  assert.deepEqual(
    calls.find((c) => c[1] === "plugin"),
    ["local", "plugin", "open", "local.bot-hub", "--panel", "hub"],
  );
  assert.deepEqual(
    calls.filter((c) => c[1] === "worktree").map((c) => c[0]),
    ["local", "node-a"],
  );
  assert.equal(typeof commands["hub.refresh"], "function");
  worker.dispose();
  assert.equal(events.size, 0);
});

test("clearReviewAll and clearViewedAll persist only matching current turns", async (t) => {
  const handlers = {},
    writes = [];
  let done = false;
  const api = {
    panels: { handle: (k, f) => (handlers[k] = f), post() {} },
    commands: { register() {} },
    events: { on: () => ({ dispose() {} }) },
    host: { call: async () => {} },
    storage: { get: async () => [], set: async (k, v) => writes.push([k, v]) },
    settings: {
      get: async () => ({ includeRemoteEnvironments: false }),
      onDidChange: () => ({ dispose() {} }),
    },
  };
  const worker = start(api, () => async () => ({
    bots: [{ name: "Atlas" }],
    worktrees: [],
    workers: [],
    agents: [],
    items: [],
    chats: ["a", "b", "c", "bad", "need"].map((id) => ({
      id,
      home: true,
      unread: true,
      state:
        id === "need"
          ? "waiting"
          : id === "bad"
          ? "failed"
          : done
          ? "done"
          : "working",
      lastSaid: id === "bad" ? "API error" : "ok",
    })),
  }));
  t.after(() => worker.dispose());
  await settle();
  done = true;
  handlers.refresh();
  await settle();
  const rows = () => handlers.state().rows;
  const buckets = () => rows().map((r) => r.bucket);
  assert.deepEqual(buckets(), [
    "review",
    "review",
    "review",
    "interrupted",
    "needs_you",
  ]);
  await handlers.act({ ...rows()[0], op: "view" });
  await handlers.act({
    op: "clearReviewAll",
    targets: [rows()[1], { ...rows()[2], turn: "stale" }],
  });
  assert.deepEqual(buckets(), [
    "viewed",
    "idle",
    "review",
    "interrupted",
    "needs_you",
  ]);
  await handlers.act({ op: "clearReviewAll" });
  assert.deepEqual(buckets(), [
    "viewed",
    "idle",
    "idle",
    "interrupted",
    "needs_you",
  ]);
  await handlers.act({ op: "clearViewedAll" });
  assert.deepEqual(buckets(), [
    "idle",
    "idle",
    "idle",
    "interrupted",
    "needs_you",
  ]);
  assert.equal(writes.length, 4);
  const [key, { marks }] = writes.at(-1);
  assert.equal(key, "inbox.v2");
  assert.equal(marks.length, 3);
  assert.ok(marks.every(([, s]) => s.dismissed));
});

test("local avatar loader validates magic bytes, caches by mtime and ignores invalid files", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createAvatarLoader } = await import("../src/collect.mjs");
  const dir = mkdtempSync(join(tmpdir(), "bot-hub-avatar-"));
  try {
    const load = createAvatarLoader(new AbortController().signal, undefined, { Image: null, resources: "", execPath: "" });
    const ps = { worktrees: [{ bot: "Atlas", botHome: true, path: dir }] };
    const read = async () => (await load("local", ps, "local", "", {})).avatars.Atlas?.url ?? null;
    assert.equal(await read(), null);
    writeFileSync(join(dir, "avatar.png"), "not-a-png");
    assert.equal(await read(), null);
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    writeFileSync(join(dir, "avatar.png"), pngBytes);
    const first = await read();
    assert.equal(first, "data:image/png;base64," + pngBytes.toString("base64"));
    assert.equal(await read(), first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { sessionSummary, triageState } from "../src/model.mjs";
test("triage enforces live status independently of pinning or the current shelf", () => {
  for (const bucket of ["working", "needs_you", "review", "viewed", "interrupted", "idle"]) {
    const r = { bucket, turn: "one" };
    const apply = (t, op) => triageState(r, t, 10, { op, until: 100 });
    const pinned = apply({}, "pin");
    const later = apply(pinned, "snooze");
    const settled = apply(pinned, "settle");
    assert.equal(pinned.pinnedAt, 10);
    assert.equal(!!later.snoozedUntil, bucket !== "needs_you");
    assert.equal(!!settled.settledTurn, !["working", "needs_you"].includes(bucket));
    assert.deepEqual(apply(later, "settle"), bucket === "working" ? later : settled);
    assert.deepEqual(apply(settled, "snooze"), later);
    for (const mark of [pinned, later, settled]) {
      assert.equal(mark.pinnedAt, 10);
      const unpinned = apply(mark, "pin");
      assert.equal(unpinned.pinnedAt, undefined);
      assert.deepEqual(apply(unpinned, "pin"), mark);
    }
    if (settled.settledTurn) {
      const reopened = apply(settled, "unsettle");
      assert.equal(reopened.settledTurn, undefined);
      assert.equal(reopened.activeTurn, r.turn);
    }
  }
});
test("snooze stays quiet on background completion and wakes on deadline or new hand-raise", () => {
  const r = { turn: "1", bucket: "review" };
  const t = triageState(r, {}, 10, { op: "snooze", until: 100 });
  assert.equal(triageState(r, t, 99).snoozedUntil, 100);
  // T3 semantics: a normal background completion does not break snooze early
  for (const bucket of ["working", "review", "viewed", "idle"])
    assert.equal(
      triageState({ ...r, turn: "2", bucket }, t, 20).snoozedUntil,
      100,
    );
  assert.equal(triageState(r, t, 100).snoozedUntil, undefined);
  for (const change of [
    { bucket: "needs_you" },
    { bucket: "interrupted" },
    { turn: "2", bucket: "needs_you" },
  ]) {
    assert.equal(
      triageState({ ...r, ...change }, t, 20).snoozedUntil,
      undefined,
    );
  }
  const settled = triageState(r, t, 20, { op: "settle" });
  for (const change of [
    { turn: "2" },
    { bucket: "needs_you" },
    { bucket: "working" },
  ]) {
    assert.equal(
      triageState({ ...r, ...change }, settled, 30).settledTurn,
      undefined,
    );
  }
});
test("workspace dots never skip a newer active tab to resurrect a historical project", () => {
  const ago = Date.now() - 2 * 86400000;
  const old = {
    orcaSessionId: "old",
    state: "done",
    updatedAt: ago,
    lastAssistantMessage: "old result",
  };
  const fresh = {
    orcaSessionId: "new",
    updatedAt: Date.now(),
    state: "working",
  };
  const buckets = (agents) =>
    assemble("local", { worktrees: [{ unread: true, agents }] }, [], []).map(
      (row) => transition(row).bucket,
    );
  assert.deepEqual(buckets([old, fresh]), ["idle", "working"]);
  assert.deepEqual(buckets([{ ...fresh, state: "waiting" }, old]), [
    "needs_you",
    "idle",
  ]);
  assert.deepEqual(buckets([{ ...old, unread: true }, fresh]), [
    "review",
    "working",
  ]);
  assert.deepEqual(
    buckets([old, { ...fresh, state: "done", lastAssistantMessage: "new" }]),
    ["idle", "review"],
  );
  // A real unread project does not expire just because it was completed yesterday.
  assert.deepEqual(buckets([old]), ["review"]);
});
test("the summary quiets triaged replies and errors but keeps snoozed work active", () => {
  const rows = [
    { bucket: "review", delegatedFrom: "A", pinned: true },
    { bucket: "review", snoozedUntil: 100 },
    { bucket: "interrupted", settled: true },
    { bucket: "viewed", snoozedUntil: 100 },
    { bucket: "working", snoozedUntil: 100, started: 20, delegatedFrom: "B" },
    { bucket: "idle", home: true, isBot: true, name: "B" },
  ];
  const result = sessionSummary(rows);
  assert.equal(result.counts.review, 1);
  assert.equal(result.counts.working, 1);
  assert.equal(result.counts.idle, 4);
  assert.equal(result.counts.interrupted, 0);
  assert.equal(result.counts.viewed, 0);
  assert.equal(result.inboxIdle.length, 3);
  assert.deepEqual(result.rows[1], rows[4]);
  assert.equal(result.rows[2].rootOnly, true);
  delete rows[1].snoozedUntil;
  delete rows[2].settled;
  delete rows[3].snoozedUntil;
  delete rows[4].snoozedUntil;
  const { counts } = sessionSummary(rows);
  assert.equal(counts.review, 2);
  assert.equal(counts.interrupted, 1);
  assert.equal(counts.viewed, 1);
  assert.equal(counts.working, 1);
});
test("worker restores pin, snooze and settle alongside legacy marks", async (t) => {
  const db = new Map(),
    handlers = {};
  const launch = () =>
    start(
      {
        panels: { handle: (k, f) => (handlers[k] = f), post() {} },
        commands: { register() {} },
        events: { on: () => ({ dispose() {} }) },
        host: { call: async () => {} },
        storage: {
          get: async (k) => db.get(k),
          set: async (k, v) => db.set(k, v),
        },
        settings: {
          get: async () => ({ includeRemoteEnvironments: false }),
          onDidChange: () => ({ dispose() {} }),
        },
      },
      () => async () => ({
        bots: [{ name: "A" }],
        worktrees: [],
        workers: [],
        agents: [],
        items: [],
        chats: ["a", "b"].map((id) => ({
          id,
          home: true,
          state: "failed",
          lastSaid: "API error",
        })),
      }),
    );
  let worker = launch();
  t.after(() => worker.dispose());
  await settle();
  const [a, b] = handlers.state().rows;
  await handlers.act({ ...a, op: "pin" });
  await handlers.act({ ...a, op: "settle" });
  const until = Date.now() + 60000;
  await handlers.act({ ...b, op: "snooze", until });
  worker.dispose();
  worker = launch();
  await settle();
  const [x, y] = handlers.state().rows;
  assert.ok(x.pinned && x.pinnedAt && x.settled);
  assert.equal(x.bucket, "idle");
  assert.equal(y.snoozedUntil, until);
  await handlers.act({ ...x, op: "unsettle" });
  await handlers.act({ ...x, op: "pin" });
  await handlers.act({ ...y, op: "snooze", until: null });
  const [u, v] = handlers.state().rows;
  assert.ok(u.reactivated && !u.settled && !u.pinned);
  assert.equal(v.snoozedUntil, null);
});
test("same Bot Home, duplicate titles, folded chats and requests route by host and chat id", async () => {
  const calls = [];
  const host = {
    async call(method, params) {
      if (method === "workspace.open") {
        assert.equal(params.workspaceId, "folder:bot");
        return { opened: true };
      }
      assert.fail("unexpected host call: " + method);
    },
  };
  const keys = new Set();
  for (const env of ["local", "node-a", "node-c"]) {
    const rows = assemble(
      env,
      {
        worktrees: [
          { worktreeId: "folder:bot", bot: "Bot", botHome: true },
          {
            worktreeId: "project",
            bot: "Bot",
            agents: [
              {
                orcaSessionId: "b",
                terminalId: "wrong",
                paneKey: "wrong-pane",
              },
            ],
          },
        ],
      },
      [],
      [
        {
          name: "Bot",
          chats: [
            { id: "home", home: true },
            { id: "a", title: "same" },
            { id: "b", title: "same" },
            { id: "child", delegatedFromSessionId: "b" },
          ],
          items: [
            {
              uid: "b",
              status: "needs_you",
              chat: { id: "chat:orca_session_id:a" },
            },
            { uid: "none", status: "waiting" },
          ],
        },
      ],
    );
    assert.equal(rows[3].parent, "b");
    assert.equal(rows[1].input.count, 1);
    assert.deepEqual(
      rows.slice(1, 4).map((r) => r.shortId),
      ["a", "b", "child"],
    );
    for (const [i, row] of rows.entries()) {
      keys.add(row.key);
      const expected = ["home", "a", "b", "child"][i];
      const res = await openTarget(row, host, async (machine, args) => {
        calls.push([machine, ...args]);
        return { chatId: args[3], sessionId: args[3], bot: "Bot", focused: true };
      });
      assert.equal(res.focusedLocal, !!expected && env === "local");
      assert.equal(res.focusedRemote, !!expected && env !== "local");
      assert.equal(res.workspaceOpened, !expected);
      if (expected)
        assert.deepEqual(calls.pop(), [
          env,
          "bot",
          "chats",
          "open",
          expected,
          "--bot=Bot",
          "--focus",
        ]);
      assert.deepEqual(calls, []);
    }
  }
  assert.equal(keys.size, 12);
});

test("a workspace, wrong receipt or missing focus acknowledgement never proves chat focus", async () => {
  const row = { ...root, env: "local", workspaceId: "folder:bot" };
  const host = {
    async call() {
      return { agents: [] };
    },
  };
  for (const receipt of [
    { focused: true },
    { focused: true, chatId: "other", sessionId: "a", bot: "Bot" },
    { focused: true, chatId: "a" },
    { focused: true, chatId: "a", bot: "other" },
  ])
    await assert.rejects(
      openTarget(row, host, async () => receipt),
      /receipt/,
    );
  for (const focused of [false, undefined]) {
    const res = await openTarget(row, host, async () => ({
      chatId: "a",
      bot: "Bot",
      focused,
    }));
    assert.equal(res.focusedLocal, false);
    assert.equal(res.chatOpened, true);
  }
  const remote = await openTarget(
    { ...row, env: "node-a" },
    {
      async call(method) {
        return method === "workspace.open" ? { opened: true } : undefined;
      },
    },
    async () => {
      throw Error("请求超时");
    },
  );
  assert.equal(remote.workspaceOpened, true);
  assert.equal(remote.focusedLocal, false);
  assert.equal(remote.chatOpened, false);
  assert.match(remote.chatError, /超时/);
});

test("Home and side chats use one focused CLI call, with no host probes", async () => {
  for (const home of [true, false]) {
    const row = { ...root, home, env: "local", workspaceId: "folder:bot" };
    const log = [];
    const result = await openTarget(
      row,
      { call: (name) => log.push(name) },
      async (env, args) => {
        log.push([env, ...args]);
        return { chatId: "chat:orca_session_id:a", bot: "Bot", focused: true };
      },
    );
    assert.deepEqual(log, [
      ["local", "bot", "chats", "open", "a", "--bot=Bot", "--focus"],
    ]);
    assert.ok(result.focusedLocal);
    assert.equal(result.workspaceOpened, false);
  }
});

test("paired chat opens first, then falls back exactly once to its raw folder", async () => {
  for (const focused of [false, undefined, true]) {
    const events = [];
    const row = { ...root, workspaceId: "folder:original" };
    const res = await openTarget(
      row,
      {
        async call(name, args) {
          events.push([name, args]);
          return { opened: true };
        },
      },
      async (env, args, signal) => {
        assert.ok(signal instanceof AbortSignal);
        events.push([env, ...args]);
        return { chatId: "a", bot: "Bot", focused };
      },
    );
    const expected = [
      ["node-a", "bot", "chats", "open", "a", "--bot=Bot", "--focus"],
    ];
    if (!focused)
      expected.push(["workspace.open", { workspaceId: "folder:original" }]);
    assert.deepEqual(events, expected);
    assert.equal(res.workspaceOpened, !focused);
    assert.equal(res.focusedLocal, false);
  }
});

test("paired bot chat keeps chatOpened when local folder mirror is unavailable", async () => {
  const events = [];
  const res = await openTarget(
    { ...root, env: "node-a", envId: "env-a", workspaceId: "folder:remote-bot" },
    {
      async call(name, args) {
        events.push([name, args]);
        throw Error("This window does not list that folder.");
      },
    },
    async (env, args) => {
      events.push([env, ...args]);
      return { chatId: "a", bot: "Bot", focused: false };
    },
  );
  assert.deepEqual(events, [
    ["env-a", "bot", "chats", "open", "a", "--bot=Bot", "--focus"],
    ["workspace.open", { workspaceId: "folder:remote-bot" }],
  ]);
  assert.equal(res.chatOpened, true);
  assert.equal(res.focusedRemote, false);
  assert.equal(res.workspaceOpened, false);
});

test("paired project sessions activate on their paired host without calling local workspace.open", async () => {
  const calls = [];
  const noLocalHost = {
    async call(method) {
      assert.fail("unexpected local host call: " + method);
    },
  };
  const chatRow = {
    env: "node-a",
    envId: "env-a",
    isBot: false,
    id: "session-1",
    name: "demo-repo",
    workspaceId: "repo-1::/srv/demo-repo",
    terminalId: null,
  };
  const requested = await openTarget(chatRow, noLocalHost, async (env, args) => {
    calls.push([env, ...args]);
    return { activated: true, hostWindow: "requested" };
  });
  assert.equal(requested.focusedRemote, true);
  assert.equal(requested.focusedLocal, false);
  assert.equal(requested.workspaceOpened, false);

  const headless = await openTarget(
    { ...chatRow, workspaceId: "identity:wt2:remote:1" },
    noLocalHost,
    async (env, args) => {
      calls.push([env, ...args]);
      return { activated: true, hostWindow: "none" };
    },
  );
  assert.equal(headless.focusedRemote, false);
  assert.equal(headless.workspaceOpened, false);

  const termRow = { ...chatRow, terminalId: "term_remote_1" };
  const switched = await openTarget(termRow, noLocalHost, async (env, args) => {
    calls.push([env, ...args]);
    return { focus: { navigated: true } };
  });
  assert.equal(switched.focusedRemote, true);

  const fallback = await openTarget(termRow, noLocalHost, async (env, args) => {
    calls.push([env, ...args]);
    if (args[0] === "terminal") return { focus: { navigated: false } };
    return { activated: true, hostWindow: "requested" };
  });
  assert.equal(fallback.focusedRemote, true);

  assert.deepEqual(calls, [
    ["env-a", "worktree", "activate", "--worktree=id:repo-1::/srv/demo-repo"],
    ["env-a", "worktree", "activate", "--worktree=identity:wt2:remote:1"],
    ["env-a", "terminal", "switch", "--terminal=term_remote_1"],
    ["env-a", "terminal", "switch", "--terminal=term_remote_1"],
    ["env-a", "worktree", "activate", "--worktree=id:repo-1::/srv/demo-repo"],
  ]);
});

test("a superseded paired reply cannot steal the new workspace", async () => {
  const control = new AbortController();
  const calls = [];
  const job = openTarget(
    { ...root, workspaceId: "folder:x" },
    { call: (name) => calls.push(name) },
    async () => ({ chatId: "a", focused: false }),
    control.signal,
  );
  control.abort();
  await assert.rejects(job, { name: "AbortError" });
  assert.deepEqual(calls, []);
});

test("Windows separators match main paths, bot homes and live dispatches without rewriting open targets", async () => {
  const path = "D:\\Demo\\Main";
  const id = "demo::" + path;
  const homeId = "folder:D:\\Demo\\Home";
  const rows = assemble(
    "local",
    { worktrees: [
      { path: "D:/Demo/Main", isMainWorktree: true },
      {
        path, worktreeId: id, workspaceKind: "git", displayName: path,
        agents: [{ orcaSessionId: "tab", state: "working" }],
      },
      { worktreeId: homeId, botHome: true, bot: "Demo" },
      { path: "/demo/a/b", isMainWorktree: true },
      {
        path: "/demo/a\\b", workspaceKind: "git", displayName: "separate",
        agents: [{ orcaSessionId: "unix" }],
      },
    ] },
    [{ orcaSessionId: "side", kind: "chat", worktreeId: "folder:D:/Demo/Home" }],
    [],
    [{ dispatchId: "dispatch", liveness: "live", workspace: "demo::D:/Demo/Main" }],
  );
  assert.equal(rows.length, 3);
  const tab = rows.find((r) => r.id === "tab");
  assert.ok(tab.related && !tab.worktree);
  assert.equal(tab.path, path);
  assert.equal(tab.workspaceKey, "demo::D:/Demo/Main");
  assert.equal(JSON.parse(tab.key)[1], "D:/Demo/Main");
  assert.equal(rows.find((r) => r.id === "unix").worktree, "separate");
  const side = rows.find((r) => r.id === "side");
  assert.ok(side.isBot && side.stale && !side.canSend);
  assert.equal(side.workspaceId, homeId);
  await openTarget(tab, {
    async call(method, args) {
      assert.equal(method, "workspace.open");
      assert.equal(args.workspaceId, id);
      return { opened: true };
    },
  });
});

test("native folder chats, main checkouts and terminal panes use their own targets", async () => {
  const rows = assemble(
    "local",
    {
      worktrees: [
        {
          worktreeId: "folder:one",
          workspaceKind: "folder-workspace",
          repo: "Notes",
          agents: [
            {
              orcaSessionId: "a",
              conversationName: "native",
              address: "orca_session_id:a",
            },
          ],
        },
        {
          worktreeId: "main",
          workspaceKind: "git",
          isMainWorktree: true,
          repo: "Repo",
          path: "/main",
          identity: { key: "real" },
          agents: [{ orcaSessionId: "b", address: "term_b" }],
        },
        {
          worktreeId: "alias",
          workspaceKind: "git",
          repo: "Repo",
          path: "/main",
          displayName: "generated",
          agents: [{ orcaSessionId: "c" }],
        },
        {
          worktreeId: "w",
          workspaceKind: "git",
          repo: "Repo",
          path: "/w",
          displayName: "feature",
          agents: [{ orcaSessionId: "d", terminalId: "term_d" }],
        },
      ],
    },
    [],
    [],
  );
  assert.deepEqual(
    rows.map((r) => r.worktree),
    [undefined, undefined, undefined, "feature"],
  );
  assert.equal(rows[0].title, "native");
  assert.equal(rows[0].project, "Notes");
  const events = [];
  const host = {
    async call(method, args) {
      events.push([method, args]);
      return { opened: true, focused: args.terminalId === "term_d" };
    },
  };
  for (const r of rows)
    await openTarget(r, host, () => assert.fail("unexpected CLI"));
  assert.deepEqual(events, [
    ["workspace.open", { workspaceId: "folder:one" }],
    ["terminal.focus", { terminalId: "term_b" }],
    ["workspace.open", { workspaceId: "identity:real" }],
    ["workspace.open", { workspaceId: "alias" }],
    ["terminal.focus", { terminalId: "term_d" }],
  ]);
});

test("dynamic 6+4 roster, raw folders, per-Bot state and first snapshot unread counts", async () => {
  const roster = {
    local: ["Atlas", "Nova", "Pulse", "Orion", "Comet", "Luna"],
    "node-a": ["Pixel", "Echo", "彗星", "星河"],
  };
  const poll = collector(
    async (env, args) => {
      const names = roster[env];
      if (args[0] === "worktree") {
        assert.ok(!args.includes("--since"));
        return {
          worktrees: names.map((bot) => ({
            bot,
            botHome: true,
            worktreeId: "folder:" + bot,
            unread: true,
            agents: [
              { orcaSessionId: bot + "-old", state: "done", updatedAt: 10 },
              { orcaSessionId: bot, state: "done", updatedAt: 20 },
            ],
          })),
        };
      }
      if (args[1] === "chats") {
        const bot = args.at(-1).slice(6);
        return {
          chats: [
            { id: bot, home: true, lastSaid: "answer" },
            { id: bot + "-old", title: "older", lastSaid: "prior" },
            { id: bot + "-live", title: "live", state: "working" },
          ],
        };
      }
      return {
        bots: [
          ...names.map((name) => ({ name })),
          { name: "mirror", client: true },
        ],
        agents: [],
        workers: [],
        items: [{ number: 1, status: "needs-you", chat: { id: args.at(-1).slice(6) + "-old" } }],
      };
    },
    (x) => x,
  );
  const hosts = await Promise.all(Object.keys(roster).map(poll));
  for (const h of hosts) {
    assert.deepEqual(h.names, roster[h.env]);
    for (const name of h.names) {
      const items = h.rows.filter((r) => r.name === name);
      assert.ok(items.every((r) => r.workspaceId === "folder:" + name));
      assert.deepEqual(
        items.map((r) => transition(r).bucket),
        ["review", "needs_you", "working"],
      );
    }
  }
  assert.equal(
    hosts
      .flatMap((h) => h.rows)
      .filter((r) => transition(r).bucket === "review").length,
    10,
  );
});

test("explicit unread signals win and a new turn with an identical answer re-enters review", () => {
  const first = transition(root);
  assert.equal(first.bucket, "review");
  const viewed = transition(root, first, 1, "view");
  assert.equal(transition(root, viewed, 2).bucket, "viewed");
  assert.equal(transition({ ...root, updated: 2 }, viewed, 3).bucket, "review");
  for (const reply of ["", "NO_REPLY", "  "])
    assert.notEqual(
      transition({ ...root, home: true, reply }).bucket,
      "review",
    );
  assert.equal(transition({ ...root, unread: false }).bucket, "idle");
  assert.equal(transition({ ...root, outcome: "cancellation" }).bucket, "idle");
  assert.equal(transition({ ...root, state: "needs_you" }).bucket, "needs_you");
});

test("an explicit tab dot owns its workspace dot and a reclaimable dispatch is not running", () => {
  const agents = ["a", "b"].map((orcaSessionId, i) => ({
    orcaSessionId,
    state: "done",
    updatedAt: i + 1,
  }));
  const rows = assemble(
    "local",
    { worktrees: [{ unread: true, agents }] },
    [],
    [
      {
        name: "Any",
        chats: [
          { id: "a", unread: true, lastSaid: "first" },
          { id: "b", lastSaid: "second" },
        ],
        items: [],
      },
    ],
    [{ state: "succeeded", liveness: "live", terminalState: "reclaimable" }],
  );
  assert.deepEqual(
    rows.map((r) => transition(r).bucket),
    ["review", "idle"],
  );
});

test("each refresh posts a complete snapshot, retaining the previous board while a host is pending", async (t) => {
  const handlers = {},
    posts = [],
    status = [];
  let release;
  const worker = start(
    {
      panels: {
        handle: (k, f) => (handlers[k] = f),
        post: (k, data) => posts.push(data),
      },
      commands: { register() {} },
      events: { on: () => ({ dispose() {} }) },
      storage: { get: async () => [] },
      settings: {
        get: async () => ({}),
        onDidChange: () => ({ dispose() {} }),
      },
      host: { call: async (name) => status.push(name) },
    },
    () => async (env, args) => {
      if (!env) return { environments: [{ name: "node-a", id: "node-a" }] };
      if (env === "node-a" && args[0] === "worktree")
        await new Promise((resolve) => (release = resolve));
      return {
        bots: [{ name: env }],
        worktrees: [],
        agents: [],
        workers: [],
        chats: [{ id: "abc", home: true }],
        items: [],
      };
    },
  );
  t.after(() => worker.dispose());
  await settle();
  assert.equal(posts.length, 0);
  release();
  await settle();
  assert.equal(posts.length, 1);
  assert.deepEqual(
    posts[0].rows.map((r) => r.env),
    ["local", "node-a"],
  );
  handlers.refresh();
  await settle();
  assert.equal(handlers.state(), posts[0]);
  release();
  await settle();
  assert.equal(posts.length, 2);
  assert.deepEqual(status, ["statusBar.update"]);
});

test("static items, edits, stale links and closed requests never change a chat turn", () => {
  const chat = { id: "side", home: false, title: "Design", lastSaid: "OK" };
  const row = (items) => assemble("local", { worktrees: [] }, [], [
    { name: "Atlas", chats: [chat], items },
  ])[0];
  const original = row([]);
  const quiet = transition(original);
  const mark = triageState(quiet, {}, 1, { op: "settle" });
  const dispatch = { kind: "dispatch", ref: "run", state: "working" };
  for (const patch of [
    ...["planned", "waiting", "done", "closed", "canceled", "cancelled"]
      .map(status => ({ status, assignee: { kind: "owner" }, links: [dispatch] })),
    { status: "needs_you", closedAt: 1 },
    { status: "in_progress" }, { status: "working" },
    { status: "in_progress", links: [{ ...dispatch, settledAt: 2 }] },
    { status: "in_progress", links: [{ ...dispatch, state: "failed" }] },
    { status: "in_progress", links: [{ ...dispatch, kind: "url" }] },
  ]) {
    const r = row([{ uid: "i", title: "API error: draft", updatedAt: 12, version: 7,
      question: "Example?", chat: { id: "side" }, ...patch }]);
    const { openItems, ...chatOnly } = r;
    assert.deepEqual(chatOnly, original);
    assert.deepEqual(triageState(transition(r), mark, 2), mark);
  }
});

test("one active execution per linked conversation, no synthetic completion when it stops", () => {
  const link = { kind: "dispatch", ref: "run", state: "working", startedAt: 42 };
  const worker = { dispatchId: "run", workspace: "w", liveness: "live" };
  const rows = (status, links, workers = []) => assemble("local", { worktrees: [] }, [], [{
    name: "Atlas", chats: [{ id: "s" }], items: [{ status, chat: { id: "s" }, links }],
  }], workers);
  for (const status of ["working", "in_progress"]) {
    for (const list of [rows(status, [link]), rows(status, [{...link, state: undefined}], [worker])]) {
      assert.equal(list.length, 1);
      const running = transition(list[0]);
      assert.equal(running.bucket, "working");
      assert.equal(running.started, 42);
      const stopped = transition(rows("waiting", [link])[0], running);
      assert.equal(stopped.bucket, "idle");
      assert.equal(stopped.finished, false);
    }
    const stale = rows(status, [link], [{ ...worker, terminalState: "reclaimable" }]);
    assert.equal(transition(stale[0]).bucket, "idle");
  }
});

test("requests stay within their host and bot, even for matching IDs and closed targets", () => {
  const bot = name => ({ name, chats: [{ id: "home", home: true }, { id: "s", home: false }], items: [] });
  const a = bot("Atlas"), b = bot("Nova");
  a.items.push({ uid: "i", status: "needs_you", chat: { id: "s" }, title: "Draft" });
  b.items.push({ uid: "i", status: "needs-you", chat: { id: "gone" }, title: "Review" });
  const local = assemble("local", { worktrees: [] }, [], [a, b]);
  const other = assemble("paired", { worktrees: [] }, [], [bot("Atlas")]);
  assert.deepEqual([...local, ...other].map(r => r.input?.text),
    [undefined, "Draft", "Review", undefined, undefined, undefined]);
  assert.equal(new Set([...local, ...other].map(r => r.key)).size, 6);
});

for (const env of ["local", "paired"])
  test("P1-07 /clear preserves the verified root on " + env, async () => {
    const row = { env, id: "root", isBot: true, name: "Atlas" };
    const host = { call: () => assert.fail("no workspace fallback") };
    const focus = env === "local" ? "focusedLocal" : "focusedRemote";
    const receipt = {
      chatId: "root",
      sessionId: "successor",
      bot: "Atlas",
      focused: true,
    };
    for (const result of [
      receipt,
      { sessionId: "orca_session_id:root", bot: "Atlas", focused: true },
    ]) {
      const opened = await openTarget(
        { ...row, workspaceId: "folder" },
        host,
        async () => result,
      );
      assert.ok(opened[focus] && opened.chatOpened && !opened.workspaceOpened);
      assert.equal(opened.chatId, "root");
    }
    for (const result of [
      null,
      {},
      { ...receipt, chatId: "other", sessionId: "root" },
      { ...receipt, bot: "other" },
      { ...receipt, chatId: "", sessionId: "root" },
      { sessionId: "successor", bot: "Atlas", focused: true },
    ])
      await assert.rejects(
        openTarget(row, host, async () => result),
        /receipt/,
      );
    for (const focused of [false, undefined, "true"])
      assert.equal(
        (await openTarget(row, host, async () => ({ ...receipt, focused })))[
          focus
        ],
        false,
      );
  });

test("sleeping or completed workspaces are not ready, embedded and flat sessions still report activity", () => {
  for (const patch of [{ status: "inactive" }, { workspaceStatus: "completed" }, { status: "active", workspaceStatus: "in-progress" }]) {
    const rows = assemble("local", { worktrees: [{
      ...patch, repoId: "r", worktreeId: "w", displayName: "Draft",
      agents: [{ orcaSessionId: "active", state: "working" }],
    }] }, [{ orcaSessionId: "flat", state: "done", worktreeId: "w" }], []);
    const embedded = rows.find(r => r.id === "active"), flat = rows.find(r => r.id === "flat");
    assert.equal(!!flat.resting, patch.status !== "active");
    assert.equal(flat.resting, embedded.resting);
    assert.equal(transition(embedded).bucket, "working");
    assert.equal(transition(flat).bucket, "idle");
  }
});

test("Sessions keeps open item labels under the right chat and orphans under Home", () => {
  const items = [
    { number: 1, title: "Plan", status: "planned", chat: { id: "closed" } },
    { number: 2, title: "Wait", status: "waiting" },
    { number: 3, title: "Run", status: "working", chatId: "side" },
    { number: 4, title: "Choose", status: "needs-you", chat: { id: "side" } },
    { number: 5, title: "Done", status: "done" },
    { number: 6, title: "Old", status: "needs_you", closedAt: 1 },
    { number: 7, title: "Skip", status: "cancelled" },
  ].map(i => ({ ...i, description: "private details", links: [{ kind: "url" }] }));
  const rows = assemble("local", { worktrees: [] }, [], [{
    name: "Atlas", items, chats: [
      { id: "home", home: true }, { id: "side" }, { id: "closed", closed: true },
    ],
  }]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].openItems, [
    { number: 1, title: "Plan", status: "planned" },
    { number: 2, title: "Wait", status: "waiting" },
  ]);
  assert.deepEqual(rows[1].openItems, [
    { number: 3, title: "Run", status: "in_progress" },
    { number: 4, title: "Choose", status: "needs_you" },
  ]);
  assert.deepEqual(rows.map(r => transition(r).bucket), ["idle", "needs_you"]);
});
