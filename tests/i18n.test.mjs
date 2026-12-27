import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate as flush } from "node:timers/promises";
import { messages, language, truncate } from "../src/i18n.mjs";
import { start } from "../src/worker.mjs";
import { retryArgs } from "../src/collect.mjs";
import { demo } from "./fixtures/demo.mjs";

const html = readFileSync(
  new URL("../panel/index.html", import.meta.url),
  "utf8",
);
const script = html.split("<script>")[1].split("</script>")[0];
const han = /\p{Script=Han}/u;
const tokens = (s) => s.match(/\{\w+\}/g)?.sort() ?? [];

test("dictionaries have identical keys, nonempty values and matching placeholders in both languages", () => {
  const { en, "zh-CN": zh } = messages;
  assert.deepEqual(Object.keys(en), Object.keys(zh));
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value?.trim() && zh[key]?.trim(), key);
    assert.doesNotMatch(value, han, key);
    assert.deepEqual(tokens(value), tokens(zh[key]), key);
  }
  for (const [, key] of script.matchAll(/\bui\.(\w+)/g))
    assert.ok(Object.hasOwn(en, key), key);
  assert.doesNotMatch(html, han);
  for (const file of ["worker", "close", "storage"])
    assert.doesNotMatch(
      readFileSync(new URL("../src/" + file + ".mjs", import.meta.url), "utf8"),
      han,
    );
});

test("every translation has a runtime consumer and the retired drawer leaves no entry points", () => {
  const runtime = [
    html,
    ...["worker", "model", "collect", "close"].map((name) =>
      readFileSync(new URL("../src/" + name + ".mjs", import.meta.url), "utf8"),
    ),
  ].join("\n");
  for (const key of Object.keys(messages.en))
    assert.ok(
      runtime.includes(JSON.stringify(key)) ||
        new RegExp("\\." + key + "\\b").test(runtime),
      key,
    );
  assert.doesNotMatch(
    html,
    /<aside|function (?:show|advance|renderMd|renderInlineMd)\(/,
  );
  assert.doesNotMatch(runtime, /"agent",\s*"read"|op === "detail"/);
});

test("auto normalizes host locales, explicit settings win, resume prompts are localized", () => {
  for (const locale of ["zh-TW", "ZH-hant", "zh", "zh_CN"])
    assert.equal(language("auto", locale), "zh-CN");
  for (const locale of ["fr", undefined, null, "en-US"])
    assert.equal(language(undefined, locale), "en");
  for (const lang of ["en", "zh-CN"]) {
    assert.equal(language(lang, lang === "en" ? "zh" : "en"), lang);
    assert.equal(retryArgs("chat", lang).at(-1), messages[lang].retryPrompt);
  }
  assert.doesNotMatch(retryArgs("chat").at(-1), han);
  assert.equal(truncate("a🧑🏽‍💻b", 2), "a🧑🏽‍💻");
});

function panel(lang) {
  const elements = new Map(),
    tabs = Array.from({ length: 3 }, () => ({ setAttribute() {} })),
    requests = [];
  const querySelector = (s) => {
    if (!elements.has(s))
      elements.set(s, {
        value: "",
        style: {},
        dataset: {},
        showModal() {},
        close() {},
        setAttribute(k, v) {
          this[k] = v;
        },
      });
    return elements.get(s);
  };
  const document = {
    documentElement: {},
    querySelector,
    querySelectorAll: (s) => (s === "nav button" ? tabs : []),
  };
  const model = demo(lang);
  const ctx = {
    document,
    model,
    window: {
      orca: {
        locale: lang,
        plugin: {
          on() {},
          request(method, payload) {
            requests.push([method, payload]);
            if (method === "state") return Promise.resolve(model);
            return Promise.resolve({});
          },
        },
      },
    },
    setTimeout() {},
    clearTimeout() {},
    setInterval() {},
  };
  const run = (code) => runInNewContext(code, ctx);
  run(script);
  return { run, model, tabs, requests, document, get: querySelector };
}

for (const lang of ["en", "zh-CN"])
  test("CLI help and loading override empty filters in all three views in " + lang, async () => {
    const { run, model, requests, get } = panel(lang);
    await flush();
    const m = messages[lang];
    model.rows = model.inboxIdle = [];
    model.hosts = [{ env: "local", names: [] }];
    model.filters = { scope: "projects", host: "local" };
    for (const mode of [3, 4, 0]) {
      model.loading = true;
      model.cliMissing = false;
      run("mode=" + mode + ";render(model)");
      assert.ok(get("main").innerHTML.includes(m.loading));
      assert.ok(!get("main").innerHTML.includes(m.incomplete));
      model.loading = false;
      model.cliMissing = true;
      run("render(model)");
      const html = get("main").innerHTML;
      for (const text of [
        m.cliMissing, "Settings → Plugins → Bot Hub for Orca", "orcaCliPath",
        "resources\\bin\\orca.exe", "Orca.app", "~/.local/bin/orca-ide", m.refresh,
      ]) assert.ok(html.includes(text), text);
      assert.ok(!html.includes(m.incomplete) && !html.includes(m.noMatch));
      await run('document.onclick({target:{closest:s=>s.startsWith("button,")?{id:"cli-refresh",dataset:{},closest:()=>null}:null}})');
      assert.equal(requests.at(-1)[0], "refresh");
    }
    model.inboxIdle = [{ key: "cached", name: "Demo", bucket: "idle", env: "local", offline: true }];
    run("render(model)");
    assert.doesNotMatch(get("main").innerHTML, /cli-help/);
    assert.match(get("main").innerHTML, /data-pawn/);
  });

for (const lang of ["en", "zh-CN"])
  test(
    "real panel renders " + lang + " views, overlays, times and empty states",
    async () => {
      const { run, model, tabs, requests, document, get } = panel(lang);
      await flush();
      const m = messages[lang];
      assert.equal(requests[0][1].locale, lang);
      assert.equal(document.documentElement.lang, lang);
      assert.deepEqual(
        tabs.map((x) => x.textContent),
        [m.inbox, m.sessions, m.courtyard],
      );
      assert.equal(tabs[0].className, "on");
      const check = (text) => {
        if (lang === "en") assert.doesNotMatch(text, han);
        assert.doesNotMatch(text, /\{[a-z]+\}|undefined|\[object Object\]/);
      };
      for (const mode of [3, 4, 0]) {
        run("mode=" + mode + ";render()");
        check(get("main").innerHTML);
        check(get("#summary").innerHTML);
      }
      run("mode=3;render();openCtx(rows[0])");
      check(get("#ctxmenu").innerHTML);
      assert.ok(get("#ctxmenu").innerHTML.includes(m.copyId));
      run(
        "model.rows.find(r=>r.bucket==='review').lastActivityAt=1;askCleanup(model.rows.find(r=>r.bucket==='review'),3)",
      );
      check(get("#cleanup-title").textContent);
      check(run("closeSummary({closedCount:2,skippedCount:1})"));
      await run("copyText('sensitive-path-or-chat')");
      assert.equal(get("#toast").textContent, m.copyFailed);
      assert.equal(
        run("rowTime({snoozedUntil:Date.now()+1800000})"),
        lang === "en" ? "in 30m" : "30分后",
      );
      assert.equal(
        run("[relative(60000),relative(3600000),relative(86400000)].join()"),
        lang === "en" ? "1m,1h,1d" : "1分,1时,1天",
      );
      run(`model.inboxIdle.push({id:"plan",key:"plan",name:"Atlas",env:"local",item:true,
        state:"planned",planned:true,title:"Plan check",bucket:"idle"});
        mode=TREE;$("#find").value="Plan check";render(model)`);
      assert.ok(get("main").innerHTML.includes(m.planned));
      run(`const plan = model.inboxIdle.at(-1);
        Object.assign(plan, {state:"waiting",planned:false,ask:"Await review"});
        render(model)`);
      assert.ok(get("main").innerHTML.includes(m.itemWaiting));
      run("mode=INBOX;render(model);openCtx(plan)");
      assert.ok(get("main").innerHTML.includes(m.itemWaiting));
      assert.ok(get("main").innerHTML.includes("Await review"));
      assert.ok(get("main").innerHTML.includes(`title="${m.dismissItem}"`));
      assert.ok(get("#ctxmenu").innerHTML.includes(m.dismissItem));
      assert.ok(!get("#ctxmenu").innerHTML.includes(m.copyReply));
      run("plan.settled=true;render(model);openCtx(plan)");
      assert.ok(get("main").innerHTML.includes(`title="${m.restoreItem}"`));
      assert.ok(get("#ctxmenu").innerHTML.includes(m.restoreItem));
      run('$("#find").value="";mode=INBOX;render(model)');
      assert.equal(
        run('snippetOf("a".repeat(87)+"👩🏿‍🔬end")'),
        "a".repeat(87) + "👩🏿‍🔬",
      );
      assert.equal(get("#machines").hidden, false);
      model.hosts = [{ env: "local", online: true, names: [] }];
      model.rows = model.inboxIdle = [];
      run("render(model)");
      assert.equal(get("#machines").hidden, true);
      assert.ok(get("main").innerHTML.includes(m.empty));
      model.hosts[0].projectCount = 1;
      run("render(model)");
      assert.ok(get("main").innerHTML.includes(m.noSessions));
      model.hosts[0].partial = true;
      run("render(model)");
      assert.ok(get("main").innerHTML.includes(m.incomplete));
      assert.doesNotMatch(get("main").innerHTML, /Inbox Zero/);
      model.rows = [
        {
          env: "local",
          bucket: "working",
          title: "demo",
          name: "Nova",
          key: "x",
        },
      ];
      run("render(model)");
      assert.doesNotMatch(get("main").innerHTML, /Inbox Zero/);
      assert.match(get("main").innerHTML, /Nova/);
    },
  );

test("worker remembers host locale, switches settings, keeps status short and hides notification details", async (t) => {
  const db = new Map(),
    handlers = {},
    statuses = [],
    notices = [];
  let configure,
    setting = "auto",
    state = "working";
  const api = {
    panels: {
      handle: (k, v) => {
        handlers[k] = v;
      },
      post() {},
    },
    storage: { get: async (k) => db.get(k), set: async (k, v) => db.set(k, v) },
    host: {
      call: async (k, v) => {
        (k === "notifications.show" ? notices : statuses).push(v);
      },
    },
    settings: {
      get: async () => ({
        language: setting,
        notifyOnNeedsYou: true,
        hideNotificationDetails: true,
        includeRemoteEnvironments: false,
      }),
      onDidChange: (fn) => {
        configure = fn;
      },
    },
    events: { on() {} },
    commands: { register() {} },
  };
  const run = () => async () => ({
    bots: [{ name: "PrivateBot" }],
    worktrees: [],
    agents: [],
    workers: [],
    items: [],
    chats: [
      {
        id: "demo",
        title: "Private title",
        state,
        home: false,
        lastSaid: "private text",
      },
    ],
  });
  const first = start(api, run);
  t.after(() => first.dispose());
  await flush();
  assert.equal(handlers.state().lang, "en");
  assert.equal(handlers.state({ locale: "zh-HK" }).lang, "zh-CN");
  await flush();
  assert.equal(db.get("locale"), "zh-CN");
  assert.match(statuses.at(-1).text, han);
  state = "failed";
  handlers.refresh();
  await flush();
  assert.deepEqual(notices, [
    {
      title: "中断",
      body: messages["zh-CN"].notificationCount,
    },
  ]);
  await first.dispose();
  const restarted = start(api, run);
  t.after(() => restarted.dispose());
  await flush();
  assert.equal(handlers.state().lang, "zh-CN");
  setting = "en";
  await configure();
  await flush();
  assert.equal(handlers.state({ locale: "zh-CN" }).lang, "en");
  assert.doesNotMatch(statuses.at(-1).text + statuses.at(-1).tooltip, han);
  assert.ok(statuses.every((s) => s.text.length <= 64));
});
