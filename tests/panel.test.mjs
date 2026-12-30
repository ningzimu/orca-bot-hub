import { messages } from "../src/i18n.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { sessionSummary } from "../src/model.mjs";
import { start } from "../src/worker.mjs";
test("inbox, tree and courtyard with scoped search render untrusted names as text", async () => {
  const script = readFileSync(
    new URL("../panel/index.html", import.meta.url),
    "utf8",
  )
    .split("<script>")[1]
    .split("</script>")[0];
  const elements = new Map();
  const document = {
    querySelector(s) {
      if (!elements.has(s)) elements.set(s, { value: "", style: {} });
      return elements.get(s);
    },
    querySelectorAll: () => [],
  };
  const model = {
    messages:messages["zh-CN"], lang:"zh-CN",
    hosts: [{ env: "local", online: true, names: ["<Bot>"] }],
    rows: [
      {
        env: "local",
        name: "<Bot>",
        title: "Home",
        isBot: true,
        home: true,
        id: "a",
        bucket: "idle",
        related: true,
      },
      {
        env: "local",
        name: "worker",
        title: "task",
        delegatedFrom: "<Bot>",
        id: "b",
        bucket: "working",
        related: true,
      },
    ],
  };
  const ctx = {
    document,
    setInterval() {},
    window: { orca: { plugin: { request: async () => model, on() {} } } },
  };
  runInNewContext(script, ctx);
  await Promise.resolve();
  assert.ok(runInNewContext("mode === 3 && tabs.join() === '3,4,0'", ctx));
  assert.doesNotMatch(document.querySelector("main").innerHTML, /<Bot>/);
  runInNewContext("mode=0;render()", ctx);
  const html = () => document.querySelector("main").innerHTML;
  for (const sign of ["静思亭 · 待处理", "忘忧亭 · 已看", "中庭广场 · 工作中", "青青草坪 · 就绪"])
    assert.ok(html().includes(sign));
  for (const name of ["Atlas", "星河", "🤖"]) {
    ctx.person = { name, isBot: true };
    assert.match(runInNewContext("portrait(person)", ctx), /bot.svg/);
  }
  assert.match(html(), /project-badge/);
  assert.doesNotMatch(html(), /<Bot>/);
  for (const mode of [0, 3, 4]) {
    runInNewContext("mode=" + mode + ";$('#find').value='task';render()", ctx);
    assert.match(html(), /task/);
    assert.doesNotMatch(html(), /<Bot>|主对话/);
  }
  model.rows[0].bucket = "review";
  for (const mode of [0, 3, 4]) {
    runInNewContext("mode=" + mode + ";$('#find').value='';render()", ctx);
    assert.match(html(), /&lt;Bot&gt;/);
    assert.doesNotMatch(html(), /<Bot>/);
  }
  model.rows[0].bucket = "idle";
  model.hosts.push({ env: "node-a", online: true, names: ["Echo"] });
  model.rows.push({
    ...model.rows[0],
    name: "Echo",
    env: "node-a",
    id: "remote", bucket: "review",
  });
  for (const mode of [0, 3, 4]) {
    runInNewContext(
      "env='node-a';$('#find').value='';mode=" + mode + ";render()",
      ctx,
    );
    assert.match(html(), /bot.svg/);
    assert.doesNotMatch(html(), /project-badge/);
  }
  // A new Bot can have a custom portrait. An empty online host is still selectable.
  const fakePng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
  model.hosts.push({
    env: "node-b",
    online: true,
    names: [],
    avatars: {},
  });
  model.hosts[0].avatars = { 晨光: fakePng, Atlas: fakePng };
  model.rows.push({
    ...model.rows[0],
    env: "local",
    name: "晨光",
    id: "dawn",
  });
  runInNewContext("env='';mode=0;render()", ctx);
  assert.match(html(), /standee-frame/);
  assert.ok(html().includes(fakePng));
  assert.match(
    document.querySelector("#machines").innerHTML,
    /node-b/,
  );
  // The avatar setting applies to every view.
  ctx.xy = { env: "local", name: "Atlas", isBot: true };
  model.preferCustomAvatar = false;
  assert.doesNotMatch(runInNewContext("portrait(xy, true)", ctx), /standee-frame/);
  assert.match(runInNewContext("mode=TREE;portrait(xy)", ctx), /bot.svg/);
  model.preferCustomAvatar = true;
  runInNewContext("mode=0;render()", ctx);
  assert.match(runInNewContext("portrait(xy, true)", ctx), /standee-frame/);
  assert.equal(runInNewContext("label('node-b')", ctx), "node-b");
  // Status filtering and project visibility in the live tree.
  model.rows.push({
    env: "local",
    name: "sample-web",
    title: "fix-route",
    isBot: false,
    id: "wt1",
    bucket: "working",
    related: false,
  });
  runInNewContext(
    "mode=TREE;treeFilter='working';$('#find').value='';render()",
    ctx,
  );
  assert.match(html(), /sample-web/);
  assert.match(html(), /fix-route/);
  assert.doesNotMatch(html(), /主对话/);
  assert.match(document.querySelector("#summary").innerHTML, /working on/);
  runInNewContext("treeFilter='';render()", ctx);
  assert.match(html(), /主对话/);
  assert.doesNotMatch(html(), /<Bot>/);
});

function inboxContext() {
  const elements = new Map(),
    calls = [];
  const document = {
    querySelector(s) {
      if (!elements.has(s)) elements.set(s, { value: "", style: {} });
      return elements.get(s);
    },
    querySelectorAll: () => [],
  };
  const rows = [
    "needs_you",
    "review",
    "working",
    "viewed",
    "idle",
    "idle",
    "working",
  ].map((bucket, i) => ({
    key: String(i),
    id: String(i),
    title: "title" + i,
    name: "N" + i,
    env: "local",
    bucket,
    isBot: i % 2 === 0,
  }));
  rows[3].snoozedUntil = Date.now() + 60000;
  rows[4].home = true;
  rows[5].pinned = true;
  rows[6].delegatedFrom = "N0";
  const model = {
    messages:messages["zh-CN"], lang:"zh-CN",
    get counts() {
      return sessionSummary([...this.rows, ...(this.inboxIdle || [])]).counts;
    },
    hosts: [{ names: ["N0"], env: "local", online: true }],
    rows,
  };
  const ctx = {
    model,
    document,
    setInterval() {},
    setTimeout() {},
    clearTimeout() {},
    window: {
      orca: {
        plugin: {
          on() {},
          request: (k, p) => {
            calls.push(p);
            return new Promise((resolve) => {
              if (k === "act") resolve(null);
            });
          },
        },
      },
    },
  };
  const run = (code) => runInNewContext(code, ctx);
  run(
    readFileSync(new URL("../panel/index.html", import.meta.url), "utf8")
      .split("<script>")[1]
      .split("</script>")[0],
  );
  run("mode=3;render(model)");
  return { run, calls, html: () => document.querySelector("main").innerHTML };
}
test("the fallback Bot artwork fills a rounded tile without external assets", () => {
  const svg = readFileSync(new URL("../panel/assets/bot.svg", import.meta.url), "utf8");
  assert.match(svg, /viewBox="0 0 64 64"/);
  assert.match(svg, /<rect width="64" height="64" rx="19\.2"/);
  assert.doesNotMatch(svg, /<(?:image|script|foreignObject)\b|href=|url\((?!#)/i);
});

test("all three views share the assigned portrait and revert to the rounded Bot icon when disabled or unavailable", () => {
  const { run, html } = inboxContext();
  run(`
    model.rows = [{...model.rows[0], home:true}];
    model.hosts[0].avatarHashes = { N0: "choice" };
    cachePortrait("choice", { color:"#c5dfb5", assigned:true, url:"data:image/webp;base64,AAAA" });
  `);
  for (const view of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode=" + view + ";model.preferCustomAvatar=true;render(model)");
    assert.match(html(), /#c5dfb5.*data:image\/webp;base64,AAAA/s);
    run("model.preferCustomAvatar=false;render(model)");
    assert.match(html(), /src="\.\/assets\/bot\.svg"/);
    assert.doesNotMatch(html(), /data:image\/webp/);
  }
  run("model.hosts[0].avatarHashes={};model.preferCustomAvatar=true");
  for (const view of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode=" + view + ";render(model)");
    assert.match(html(), /src="\.\/assets\/bot\.svg"/);
  }
});

test("all views escape emoji text and refuse arbitrary CSS colors and external portrait URLs", () => {
  const { run, html } = inboxContext();
  run(`
    model.hosts[0].avatars = {
      N0: { color: "#112233", emoji: "<img onerror=bad>" },
      N2: { color: "red;background:url(bad)", url: "https://invalid.example/image" },
    };
  `);
  for (const view of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode=" + view + ";render(model)");
    assert.match(html(), /&lt;img onerror=bad&gt;/);
    assert.doesNotMatch(html(), /<img onerror|background:url\(bad\)|invalid\.example/);
  }
});

test("tree groups 6+4 dynamic portraits, main/folder chats, branches, counts and click targets", async () => {
  const { run, calls, html } = inboxContext();
  run(`
    mode = TREE;
    const namesByHost = [["Atlas","Nova","Pulse","Orion","Comet","Luna"],["Pixel","Echo","彗星","星河"]];
    model.hosts = namesByHost.map((names, i) => ({
      names, env: i ? "node-a" : "local", online: true,
      avatars: Object.fromEntries(names.map((n,j)=>[n,"data:image/png;base64,AA"+i+j]))
    }));
    model.rows = model.hosts.flatMap(h=>h.names.map(name=>({
      key: name, id: name, name, env:h.env, home:true, isBot:true, title:"Home",bucket:"idle"
    })));
    const side = { ...model.rows[6], home:false, id:"sub", key:"side", title:"<side>", bucket:"review" };
    const native = { key:"folder", env:"local", id:"native", name:"Notes", title:"随手记", workspaceId:"folder:1", bucket:"working" };
    model.rows.push(side, native,
      {...native,key:"project",name:"Project",project:"Repo",workspaceId:"main",title:"主目录",bucket:"needs_you"},
      {...native,key:"work",name:"fix",project:"Repo",worktree:"fix",workspaceId:"w",title:"支线任务"});
    model.inboxIdle = [{...side, title:"归档支线",key:"old",id:"old",bucket:"idle"}];
    render(model);
    function press(dataset, expanded = false) {
      const b = {dataset, getAttribute:()=>String(expanded),closest:()=>null};
      return document.onclick({target:{closest:s=>s.startsWith("button,")?b:null}});
    }
  `);
  assert.equal((html().match(/data:image\/png;base64,AA/g) || []).length, 10);
  assert.match(
    html(),
    /本机 · Bot[\s\S]*Luna[\s\S]*node-a · Bot[\s\S]*星河[\s\S]*本机 · 项目/,
  );
  assert.match(html(), /随手记/);
  assert.match(html(), /Repo[\s\S]*主目录[\s\S]*fix[\s\S]*支线任务/);
  assert.doesNotMatch(html(), /&lt;side&gt;|归档支线/);
  assert.match(
    run("$('#summary').innerHTML"),
    /待拍板 · 1.*工作中 · 2.*完工未读 · 1.*空闲 · 11/,
  );
  await run(
    'press({branch:JSON.stringify([false,"node-a","bot","Pixel"])})',
  );
  assert.match(html(), /&lt;side&gt;[\s\S]*归档支线/);
  assert.doesNotMatch(html(), /<side>/);
  run("model.rows.reverse();render(model)");
  await run('press({index:"0",key:"side"})');
  assert.equal(calls.at(-1).key, "side");
  assert.equal(calls.at(-1).op, "open");
  await run('press({treeStatus:"review"})');
  assert.match(html(), /&lt;side&gt;/);
  assert.doesNotMatch(html(), /归档支线|随手记|Luna/);
  await run('press({treeStatus:"review"})');
  run('$("#find").value="归档";render()');
  assert.match(html(), /归档支线/);
  assert.doesNotMatch(html(), /&lt;side&gt;|Luna/);
  run('$("#find").value="";scope="project";render()');
  assert.doesNotMatch(html(), /Pixel|Luna/);
  assert.match(html(), /随手记/);
});
test("inbox keeps active delegates visible and puts pinned, settled and snoozed rows in the right sections", () => {
  const { run, html } = inboxContext();
  const [top, dock] = html().split('<div class="inbox-dock">');
  assert.doesNotMatch(top, /data-fold|<section|title4|子任务/);
  assert.match(top, /t-pin[\s\S]*title5[\s\S]*title0[\s\S]*title1/);
  assert.doesNotMatch(dock, /title[0145]/);
  assert.match(
    dock,
    /工作中 · 2[\s\S]*title2[\s\S]*title6[\s\S]*稍后处理[\s\S]*title3[\s\S]*已搞定/,
  );
  assert.deepEqual([...dock.matchAll(/data-fold="(\w+)" aria-expanded="(\w+)"/g)].map(m => m.slice(1)),
    [["working", "true"], ["later", "true"], ["settled", "false"]]);
  run("Object.assign(model.rows[6], {bucket:'idle',settled:true});folded.delete('settled');render(model)");
  assert.match(html(), /已搞定[\s\S]*title6/);
  run(
    "Object.assign(model.rows[6], {bucket:'working',settled:false,snoozedUntil:Date.now()+60000});render(model)",
  );
  assert.match(html(), /稍后处理[\s\S]*title6/);
  run("model.rows[6].snoozedUntil=null;folded.add('settled');render(model)");
  run("scope='bot';render()");
  assert.doesNotMatch(html(), /title1/);
  run("scope='project';render()");
  assert.match(html(), /title1/);
  assert.doesNotMatch(html(), /title0/);
});
test("pinning moves a worker once without changing the total or overriding snooze and settle", () => {
  const { run, html } = inboxContext();
  run("Object.assign(model.rows[6], {pinned:true,pinnedAt:100});render(model)");
  assert.match(html(), /title6[\s\S]*title5[\s\S]*title0[\s\S]*工作中 · 2（置顶 1）[\s\S]*title2/);
  assert.equal(html().match(/data-key="6"/g).length, 1);
  assert.match(run("$('#summary').innerHTML"), /工作中 · 2/);
  run("model.rows[6].snoozedUntil=Date.now()+60000;render(model)");
  assert.match(html(), /工作中 · 1[\s\S]*稍后处理 · 2[\s\S]*title6/);
  run("Object.assign(model.rows[6], {bucket:'idle',snoozedUntil:null,settled:true});render(model)");
  assert.doesNotMatch(html(), /title6/);
  assert.match(html(), /已搞定 · 2/);
  run("Object.assign(model.rows[1], {pinned:true,pinnedAt:200});render(model)");
  assert.match(html(), /title1[\s\S]*title5[\s\S]*title0/);
});
test("inbox zero, empty filters and a flat active-only inbox have no empty shelves", () => {
  const { run, html } = inboxContext();
  run("const sample = model.rows;model.rows=sample.slice(2,5);render(model)");
  assert.match(html(), /Inbox Zero[\s\S]*inbox-dock[\s\S]*工作中[\s\S]*稍后处理[\s\S]*已搞定/);
  run("model.rows=[];render(model)");
  assert.match(html(), /暂无活跃会话/);
  assert.doesNotMatch(html(), /inbox-dock/);
  run("model.rows=sample.slice(0,2);render(model)");
  assert.doesNotMatch(html(), /inbox-dock|Inbox Zero|data-fold/);
  run("$('#find').value='absent';render()");
  assert.match(html(), /没有匹配的会话/);
  assert.doesNotMatch(html(), /Inbox Zero/);
});
test("shift guard locks only background moves for 500 ms", () => {
  const { run } = inboxContext();
  run(
    "const a=new Map([['a',5],['b',10]]),b=new Map([['a',10],['b',10]]);guard(a,b,1000)",
  );
  assert.equal(run("locks.get('a')"), 1500);
  assert.equal(run("locks.has('b')"), false);
  run("lastInput=1600;guard(b,a,1800)");
  assert.equal(run("locks.size"), 0);
});
test("settled pagination, search and zero state", () => {
  const { run, html } = inboxContext();
  run(
    "model.rows=Array.from({length:11},(_,i)=>({...model.rows[0],key:String(i),title:'closed'+i,bucket:'idle',settled:true}));render(model)",
  );
  assert.match(html(), /Inbox Zero/);
  assert.doesNotMatch(html(), /closed0/);
  run("folded.delete('settled');render()");
  assert.match(html(), /展开更多/);
  assert.doesNotMatch(html(), /closed10/);
  run("$('#find').value='   ';render()");
  assert.match(html(), /展开更多/);
  assert.doesNotMatch(html(), /closed10/);
  run("limit+=10;render()");
  assert.match(html(), /closed10/);
  run("$('#find').value='closed10';render()");
  assert.doesNotMatch(html(), /closed9/);
});
test("inbox left-click jumps directly and right-click menu aligns T3 actions", async () => {
  const { run, calls } = inboxContext();
  // Local Bot row left-click jumps directly via open
  await run("inboxClick(model.rows[0])");
  assert.equal(calls.at(-1).op, "open");
  // Remote Bot row left-click also jumps directly via open (no detail drawer)
  run("model.rows[0].env='node-a';render(model)");
  await run("inboxClick(model.rows[0])");
  assert.equal(calls.at(-1).op, "open");
  // Context menu renders T3-aligned navigation, triage and copy items without detail drawer
  run(
    "Object.assign(model.rows[0], {env:'local',bucket:'review',path:'/tmp/repo',branch:'main',reply:'done'});openCtx(model.rows[0], 20, 30)",
  );
  const menuHtml = run("$('#ctxmenu').innerHTML");
  assert.doesNotMatch(menuHtml, /查看详情/);
  for (const label of [
    "聚焦打开",
    "置顶",
    "搞定",
    "稍后处理",
    "复制会话 ID",
    "复制最新回复",
    "复制路径",
    "复制分支名",
  ])
    assert.ok(menuHtml.includes(label), "missing menu item: " + label);
});

test("quick actions and the context menu agree on triage across live and quiet shelves", () => {
  const { run, html } = inboxContext();
  const snoozedUntil = Date.now() + 3600000;
  for (const [state, actions] of [
    [{ bucket: "needs_you" }, ["pin"]],
    [{ bucket: "working" }, ["pin", "later"]],
    [{ bucket: "working", snoozedUntil }, ["pin", "wake"]],
    [{ bucket: "idle", snoozedUntil }, ["pin", "wake", "settle"]],
    [{ bucket: "idle", settled: true }, ["pin", "later", "unsettle"]],
    [{ bucket: "idle", reactivated: true }, ["pin", "later", "settle"]],
    ...["review", "viewed", "interrupted"].map(bucket => [
      { bucket }, ["pin", "later", "settle"],
    ]),
  ]) {
    const row = { key: "sample", id: "side", env: "local", isBot: true, home: false,
      name: "Alpha", title: "Sample", lastActivityAt: 1, ...state };
    run(`folded.clear(); model.rows=[${JSON.stringify(row)}]; render(model); openCtx(rows[0])`);
    const menu = run("$('#ctxmenu').innerHTML");
    assert.deepEqual([...html().matchAll(/data-action="(\w+)"/g)].map(m => m[1]), actions);
    for (const op of ["pin", "wake", "settle", "unsettle"])
      assert.equal(menu.includes(`data-ctx="${op}"`), actions.includes(op));
    assert.equal(menu.includes('class="ctx-snooze"'), actions.includes("later"));
    assert.equal((menu.match(/data-ctx="delay\d"/g) || []).length, actions.includes("later") ? 4 : 0);
    if (state.bucket === "working" || state.bucket === "needs_you") {
      assert.match(menu, /data-ctx="close" disabled/);
      assert.equal(run("oldChats(rows[0], 3).length"), 0);
    }
  }
});

test("working reminders send all four deadlines and wake against the running snapshot", async () => {
  const { run, calls, html } = inboxContext();
  const now = run("const now = Date.now(); Date.now = () => now; now");
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const deadlines = [now + 1800000, now + 3600000, now + 10800000, +tomorrow];
  for (const [i, until] of deadlines.entries()) {
    await run("inboxClick(model.rows[2], 'later')");
    assert.equal((html().match(/data-action="delay\d"/g) || []).length, 4);
    await run(`inboxClick(model.rows[2], 'delay${i}')`);
    assert.equal(calls.at(-1).op, "snooze");
    assert.equal(calls.at(-1).bucket, "working");
    assert.equal(calls.at(-1).until, until);
  }
  await run("model.rows[2].snoozedUntil=now+60000; render(model); inboxClick(model.rows[2], 'wake')");
  assert.equal(calls.at(-1).op, "snooze");
  assert.equal(calls.at(-1).bucket, "working");
  assert.equal(calls.at(-1).until, 0);
});

test("Working filter reveals exactly the pinned, docked and deferred workers, even after folds", async () => {
  const { run, html } = inboxContext();
  run(`
    const worker = model.rows[2], until = Date.now() + 1800000;
    model.rows = [
      worker,
      {...worker, key:"pin", title:"pinned", pinned:true, pinnedAt:2},
      {...worker, key:"later", title:"deferred", pinned:true, pinnedAt:3, snoozedUntil:until},
      {...worker, key:"quiet", title:"quiet", bucket:"idle", snoozedUntil:until},
      model.rows[0]
    ];
    function press(dataset) {
      const b = { dataset, closest:()=>null };
      return document.onclick({target:{closest:s=>s.startsWith("button,")?b:null}});
    }
    render(model);
  `);
  const header = () => run("$('#summary').innerHTML");
  const keys = () => [...html().matchAll(/class="thread working"[^>]+data-key="([^"]+)"/g)].map(m => m[1]);
  assert.match(header(), /工作中 · 3/);
  assert.match(html(), /▾ 工作中 · 2（置顶 1）<\/button>/);
  assert.doesNotMatch(html(), /匹配/);
  assert.deepEqual(keys(), ["pin", "2", "later"]);
  run("model.rows[1].pinned=false; render(model)");
  assert.match(html(), /▾ 工作中 · 2<\/button>[\s\S]*pinned/);
  run("model.rows[1].pinned=true; scope='bot'; render(model)");
  await run("press({fold:'working'})");
  await run("press({fold:'later'})");
  assert.deepEqual(keys(), ["pin"]);
  await run("press({treeStatus:'working'})");
  assert.match(header(), /working on.*工作中 · 3/);
  assert.deepEqual(keys(), ["pin", "2", "later"]);
  assert.match(html(), /▾ 工作中 · 2（置顶 1）[\s\S]*▾ 稍后处理 · 1[\s\S]*deferred/);
  assert.doesNotMatch(html(), /quiet|title0|匹配/);
  run("$('#find').value='title2'; render()");
  assert.match(header(), /工作中 · 1/);
  assert.match(html(), /▾ 工作中 · 2（匹配 1）<\/button>/);
  run("$('#find').value='deferred'; render()");
  assert.match(header(), /工作中 · 1/);
  assert.deepEqual(keys(), ["later"]);
  assert.match(html(), /inbox-dock flat[\s\S]*稍后处理 · 1[\s\S]*t-status working.*工作中.*⏰.*30分后/);
  assert.doesNotMatch(html(), /data-fold="working"|settled-row|Inbox Zero|没有匹配/);
});

test("snoozed side chats and projects retain elapsed time, group signals and courtyard positions", () => {
  const { run, html } = inboxContext();
  const started = Date.now() - 7 * 60000, snoozedUntil = started + 37 * 60000;
  const bot = { env: "local", name: "Alpha", isBot: true, bucket: "idle" };
  const active = { env: "local", bucket: "working", started, snoozedUntil, home: false };
  const snapshot = sessionSummary([
    { ...bot, key: "home", home: true },
    { ...bot, ...active, key: "side", title: "Long side chat" },
    { ...active, key: "project", name: "Sample", title: "Long project" },
  ]);
  run(`mode=TREE; treeExpansion.set(JSON.stringify([false,'local','bot','Alpha']),true);
    render({...model, ...${JSON.stringify(snapshot)}})`);
  const header = run("$('#summary').innerHTML");
  assert.match(header, /工作中 · 2.*空闲 · 1/);
  assert.equal((html().match(/<b class="working" title="工作中 · 1"/g) || []).length, 2);
  assert.equal((html().match(/class="leaf working"[^>]*title="[^"]*工作中 7分"/g) || []).length, 2);
  assert.doesNotMatch(html(), /30分后/);
  run("mode=COURTYARD;render()");
  assert.equal(run("$('#summary').innerHTML"), header);
  assert.match(html(), /中庭广场 · 工作中<b>2<\/b>/);
  assert.match(html(), /青青草坪 · 就绪<b>0<\/b>/);
  assert.equal((html().match(/class="pawn working"/g) || []).length, 2);
  assert.doesNotMatch(html(), /data-key="home"/);
  run("mode=INBOX;render()");
  assert.equal(run("$('#summary').innerHTML"), header);
  assert.match(html(), /稍后处理 · 2/);
  assert.doesNotMatch(html(), /data-fold="working"/);
});

test("only explicit side chats have close, only tree Bot groups have bulk cleanup", async () => {
  const { run } = inboxContext();
  run(`
    const side = {...model.rows[0], home:false, bucket:"interrupted", lastActivityAt:42};
    const ctx = r => { openCtx(r); return $("#ctxmenu").innerHTML; };
    const requests = [];
    api.request = async (k,p) => {
      requests.push([k,p]);
      return { ok:true,closedCount:1,skippedCount:0,skippedReasons:[] };
    };
    const pressCtx = ctx => document.onclick({target:{closest:s => s === "[data-ctx]" ? {dataset:{ctx}} : null}});
  `);
  for (const patch of ["home:true", "home:undefined", "isBot:false", "isBot:false,delegatedFrom:'A'"])
    assert.doesNotMatch(run("ctx({...side," + patch + "})"), /关闭旁聊|旧旁聊/);
  for (const mode of [3, 4]) {
    assert.match(run("mode=" + mode + ";ctx(side)"), /<hr><button[^>]*data-ctx="close".*关闭旁聊/);
    await run("pressCtx('close')");
    assert.equal(run("requests.at(-1)[0]"), "bot.closeChats");
    assert.equal(run("requests.at(-1)[1].chatIds.join()"), "0");
    assert.equal(run("requests.at(-1)[1].activity.join()"), "42");
    assert.equal(run("$('#toast').textContent"), "已关闭 1 条旁聊（历史已保留）");
  }
  const menu = run("openCtx({...side,home:true},1,2,true);$('#ctxmenu').innerHTML");
  assert.match(menu, /清理 3 天前旧旁聊.*清理 7 天前旧旁聊/);
  assert.doesNotMatch(menu, /关闭旁聊/);
});

test("3/7-day cutoffs include equality, exclude masked errors and never cross Bot or device", () => {
  const { run } = inboxContext();
  run(`
    const now = Date.now(), day = 86400000;
    const side = { id:"old", env:"local", name:"Bot", home:false, isBot:true, bucket:"idle", lastActivityAt:now-7*day };
    model.rows = [
      { ...side, id:"three", lastActivityAt:now-3*day },
      { ...side, id:"almost", lastActivityAt:now-3*day+1 },
      { ...side, id:"six", lastActivityAt:now-7*day+1, bucket:"viewed" },
      { ...side, home:true }, { ...side, name:"other" }, { ...side, env:"node-a" },
      { ...side, lastActivityAt:0 }, { ...side, lastActivityAt:null, updated:1 },
      { ...side, cleanupBlocked:true, settled:true }, { ...side, offline:true },
      ...["working","needs_you","error","interrupted"].map(bucket=>({...side,bucket}))
    ];
    model.inboxIdle = [side];
    const candidates = d => oldChats(side,d,now).map(r=>r.id).join(",");
  `);
  assert.equal(run("candidates(3)"), "three,six,old");
  assert.equal(run("candidates(7)"), "old");
});

test("cleanup cancels safely, freezes the confirmed list and explains partial/remote results", async () => {
  const { run } = inboxContext();
  run(`
    const dialog = $("#cleanup");
    dialog.showModal = () => dialog.open = true;
    dialog.close = () => dialog.open = false;
    const side = {...model.rows[0], name:"Bot", home:false, bucket:"idle", lastActivityAt:1};
    const requests = [];
    api.request = async (k,p) => {
      requests.push(p);
      return { ok:true,closedCount:1,skippedCount:1,skippedReasons:["有未结待办"] };
    };
    model.rows = [];
    askCleanup(side,7);
  `);
  assert.match(run("$('#toast').textContent"), /Bot 暂无 7 天前/);
  assert.ok(!run("dialog.open"));
  run("model.rows=[side,{...side,id:'second'}];askCleanup(side,7)");
  assert.equal(run("$('#cleanup-title').textContent"), "关闭 Bot 的 2 条 7 天前旧旁聊？");
  await run("document.onclick({target:{id:'cancel-cleanup'}})");
  assert.ok(!run("dialog.open"));
  run("askCleanup(side,7);document.onkeydown({key:'Escape', preventDefault(){}})");
  assert.equal(run("requests.length"), 0);
  assert.ok(!run("dialog.open"));
  run("askCleanup(side,3);model.rows.push({...side,id:'added'})");
  await run("document.onclick({target:{id:'confirm-cleanup'}})");
  assert.equal(run("requests.length"), 1);
  assert.equal(run("requests[0].chatIds.join()"), "0,second");
  assert.equal(run("requests[0].days"), 3);
  assert.match(run("$('#toast').textContent"), /已关闭 1 条旁聊，跳过 1 条（有未结待办）/);
  assert.equal(run("closeSummary({closedCount:0,skippedCount:1,skippedReasons:['正在工作或等待回复']})"),
    "未关闭：正在工作或等待回复");
  assert.match(run("closeSummary({unsupportedRemote:true,error:'node-a 需升级 Orca 至 1.4.321+'})"), /node-a 需升级/);
});

test("Inbox and courtyard dispatch the rendered chat key across hosts, delegates and refreshes", async () => {
  const { run, html, calls } = inboxContext();
  run(`
    model.rows = ["local", "node-a"].flatMap(env =>
      ["home", "a", "b", "child"].map((id, i) => ({
        key: env + "-" + id, name: "Bot", id, env, isBot: true, related: true,
        title: i === 0 ? "Home" : "same", shortId: i ? id : undefined,
        home: i === 0, bucket: "working", updated: i,
        ...(i === 3 ? {parent:"b", delegatedFrom:"Bot"} : {})
      }))
    );
    model.hosts.push({env:"node-a", online:true, names:["Bot"]});
    render(model);
    function click(key, index, action) {
      const owner = { dataset: { key } };
      const button = { dataset: { index, action },
        closest: (s) => s === "[data-key]" ? owner : null };
      return document.onclick({target:{closest:s=>s.startsWith("button,") ? button : null}});
    }
  `);
  const rendered = () =>
    new Map(
      Array.from(
        html().matchAll(/data-(?:index|pawn)="(\d+)" data-key="([^"]+)"/g),
        ([, index, key]) => [key, index],
      ),
    );
  for (const env of ["local", "node-a"]) {
    assert.ok(rendered().has(env + "-child"));
  }
  assert.match(html(), /b · same/);
  for (const mode of [3, 0]) {
    run(`mode=${mode};render()`);
    const entries = rendered();
    assert.equal(entries.size, 8);
    for (const [key, index] of entries) {
      assert.equal(run(`rows[${index}].key`), key);
      await run(`click("${key}", "${index}")`);
      assert.equal(calls.at(-1).op, "open");
      assert.equal(calls.at(-1).key, key);
    }
    const old = entries.get("local-b");
    run("model.rows.reverse(); render(model)");
    assert.notEqual(run(`rows[${old}].key`), "local-b");
    await run(`click("local-b", "${old}")`);
    assert.equal(calls.at(-1).key, "local-b");
    const count = calls.length;
    await run('click("gone", "0")');
    assert.equal(calls.length, count);
  }
});

test("only confirmed local focus marks reviewed, partial jumps explain the target", async () => {
  const { run } = inboxContext();
  run(`
    const sent = [];
    const target = { ...model.rows[1], isBot:true, env:"node-a", title:"same",reply:"<unsafe>" };
    let receipt = { remote:true, workspaceOpened:true, chatOpened:true,
      chatId:"abcdefgh-123", focusedLocal:false };
    api.request = async (_, p) => { sent.push(p); return receipt; };
  `);
  await run("openRow(target)");
  assert.match(
    run("$('#preview').innerHTML"),
    /same[\s\S]*&lt;unsafe&gt;[\s\S]*已切到 N1.*跨机子聊可在顶栏切换.*abcdefgh/,
  );
  assert.equal(run("sent.map(x=>x.op).join()"), "open");
  await run("receipt.focusedLocal=true; openRow(target)");
  assert.equal(run("sent.map(x=>x.op).join()"), "open,open,view");
  assert.equal(run("sent.at(-2).key"), run("target.key"));
});

test("paired project sessions show remote focus status in the preview bar without a bot chat hint", async () => {
  const { run } = inboxContext();
  run(`
    const target = {
      ...model.rows[1],
      isBot: false,
      env: "node-a",
      name: "demo-repo",
      title: "task",
      reply: "done",
      workspaceId: "repo-1::/srv/demo-repo",
    };
    let receipt = { remote: true, focusedRemote: true, focusedLocal: false, workspaceOpened: false, chatId: "" };
    api.request = async () => receipt;
  `);
  await run("openRow(target)");
  assert.equal(run("$('#preview').hidden"), false);
  assert.match(run("$('#preview').innerHTML"), /demo-repo.*task[\s\S]*远端已聚焦 demo-repo/);
  assert.doesNotMatch(run("$('#preview').innerHTML"), /跨机子聊可在顶栏切换/);
  assert.equal(run("$('#toast').hidden"), true);

  await run("receipt.focusedRemote = false; openRow(target)");
  assert.match(run("$('#preview').innerHTML"), /本机未确认切换/);
  assert.equal(run("$('#toast').hidden"), true);
});

test("rapid clicks dispatch immediately and stale replies cannot replace the highlight or preview", async () => {
  const { run } = inboxContext();
  run(`
    const sent = [];
    let finish;
    api.request = (_, p) => {
      sent.push(p.key);
      if (sent.length === 1) return new Promise(resolve => { finish = resolve; });
    };
    const first = openRow({...model.rows[0], env:"remote"});
  `);
  await Promise.resolve();
  run("const second = openRow(model.rows[2]), last = openRow(model.rows[4])");
  assert.equal(run("sent.join()"), "0,2,4");
  assert.equal(run("highlighted"), "4");
  await run("finish({workspaceOpened:true}); Promise.all([first,second,last])");
  assert.equal(run("highlighted"), "4");
  assert.equal(run("$('#preview').hidden"), true);
});

test("requests use the exact linked chat in every view, including same-title side chats", async () => {
  const { run, html } = inboxContext();
  run(`
    const envName = "node-c";
    const bot = {name:"Atlas", env:envName, bucket:"working", isBot:true, related:true};
    model.hosts.push({names:[bot.name],env:envName,online:true});
    model.rows = [
      {...bot, key:"home",id:"demoHome",home:true,title:"Home"},
      {...bot, key:"old",id:"demoOld1",shortId:"demoOld1",title:"Design"},
      {...bot, key:"side",id:"demoSide",shortId:"demoSide",title:"Design",bucket:"needs_you",
        input:{text:"Review draft?",count:2},reply:"Old reply"}
    ];
    const sent = [];
    api.request = async (_, p) => {
      sent.push(p);
      return {remote:true,workspaceOpened:true,chatOpened:true,focusedLocal:true};
    };
    render(model);
  `);
  assert.match(html(), /demoSide · Design/);
  assert.doesNotMatch(html(), /Old reply/);
  for (const view of ["INBOX", "TREE", "COURTYARD"]) {
    run('mode='+view+';$("#find").value="Review draft";render()');
    assert.equal(run("rows.length"), 1);
    assert.match(html(), /2 条待拍板 · Review draft/);
    await run("openRow(rows[0])");
    assert.equal(run("sent.at(-1).key"), "side");
  }
  run('$("#find").value="";mode=COURTYARD;render()');
  assert.equal((html().match(/data-pawn=/g) || []).length, 3);
  assert.equal(run("sent.map(p=>p.op).join()"), "open,open,open");
  assert.doesNotMatch(String(run("$('#toast').textContent")), /未确认本机标签/);
});

test("real worker status bar, shared header, inbox totals and visible rows agree on every turn", async (t) => {
  const handlers = {},
    { run, html } = inboxContext();
  let status,
    finished = false;
  const project = (repo, id, state = "done", bot = "A") => ({
    repo,
    bot,
    displayName: id,
    worktreeId: id,
    unread: true,
    agents: [
      {
        orcaSessionId: id,
        state,
        updatedAt: 10,
        lastAssistantMessage: "result",
      },
    ],
  });
  const worker = start(
    {
      panels: { handle: (key, fn) => (handlers[key] = fn), post() {} },
      commands: { register() {} },
      events: { on: () => ({ dispose() {} }) },
      host: {
        call: async (key, args) => {
          if (key === "statusBar.update") status = args.text;
        },
      },
      storage: { get: async () => [], set: async () => {} },
      settings: {
        get: async () => ({ language:"zh-CN" }),
        onDidChange: () => ({ dispose() {} }),
      },
    },
    () => async (env) => ({
      environments: [{ name: "node-a", id: "node-a" }],
      bots: [{ name: "A" }],
      agents: [],
      workers: [],
      items: [],
      chats: [
        {
          id: "main",
          home: true,
          state: env === "local" ? "working" : "waiting",
        },
      ],
      worktrees:
        env === "local"
          ? [
              project("sample-api", "p1"),
              project("sample-api", "p2"),
              project("sample-web", "p3"),
              project("native", "p4", "done", null),
              project("ordinary", "p5", finished ? "done" : "working", null),
              project("delegated", "p6", "working"),
              {
                ...project("old", "p7"),
                agents: [
                  {
                    orcaSessionId: "archived",
                    state: "done",
                    updatedAt: 1,
                    lastAssistantMessage: "stale-bug",
                  },
                  { orcaSessionId: "live", state: "working", updatedAt: 15 },
                ],
              },
            ]
          : [
              project("node-a", "p8"),
              {
                ...project("failed", "p9"),
                agents: [
                  {
                    orcaSessionId: "failed",
                    state: "done",
                    outcome: "failure",
                  },
                ],
              },
            ],
    }),
  );
  t.after(() => worker.dispose());
  async function check(review, working) {
    await new Promise((resolve) => setImmediate(resolve));
    const state = handlers.state();
    run(`mode=TREE;render(${JSON.stringify(state)})`);
    const header = run("$('#summary').innerHTML");
    run("mode=3;render()");
    assert.equal(run("$('#summary').innerHTML"), header);
    for (const [bucket, label, expected] of [
      ["review", "待阅", review],
      ["working", "工作中", working],
      ["needs_you", "待拍板", 1],
      ["interrupted", "异常", 1],
    ]) {
      const visible = [...html().matchAll(new RegExp(`class="thread ${bucket}"[^>]*title="[^"]+ · (\\d+)"`, "g"))];
      const tree = header
        .split(`data-tree-status="${bucket}"`)[1]
        .match(/<strong>(\d+)/)[1];
      const bar = status.split(label + " ")[1].match(/^\d+/)[0];
      assert.deepEqual(
        [+tree, visible.length, +bar, ...visible.map(m => +m[1])],
        Array(3 + expected).fill(expected),
        bucket,
      );
      if (bucket === "working")
        assert.ok(html().includes(`工作中 · ${expected}</button>`));
    }
    assert.match(html(), /sample-api/);
    assert.match(html(), /sample-web/);
    assert.doesNotMatch(html(), /stale-bug/);
    run("mode=0;render()");
    assert.equal(run("$('#summary').innerHTML"), header);
  }
  await check(5, 4);
  finished = true;
  handlers.refresh();
  await check(6, 3);
  const r = handlers.state().rows.find((r) => r.id === "p2");
  await handlers.act({ ...r, op: "snooze", until: Date.now() + 60000 });
  await check(5, 3);
  await handlers.act({ ...handlers.state().inboxIdle.find(x => x.key === r.key), op: "snooze", until: null });
  await check(6, 3);
  run(
    "mode=3;scope='project';$('#machines').onchange({target:{value:'local'}})",
  );
  assert.match(html(), /新完成 · 5/);
  assert.match(html(), /工作中 · 2/);
  assert.doesNotMatch(html(), /匹配/);
  assert.match(run("$('#summary').innerHTML"), /工作中 · 2.*完工未读 · 5/);
  assert.match(status, /待阅 6 · 工作中 3/);
});

test("inbox and paired chat preview strip Markdown before truncation and escape text", () => {
  const { run, html } = inboxContext();
  const reply =
    "### 1. **进度** [Issue #196](https://example.org/f(a))\n- [跟进](item:171) `OK` <script> https://example.org/end";
  run(
    `model.rows[1].reply=${JSON.stringify(
      reply,
    )};render(model);preview(model.rows[1], "已切换")`,
  );
  for (const view of [html(), run("$('#preview').innerHTML")]) {
    assert.match(view, /进度 Issue 196 跟进 OK &lt;script&gt;/);
    assert.doesNotMatch(view, /https:|item:171|\*\*|###|<script>|`OK`/);
  }
});

test("the shared toolbar only refreshes and both courtyard photos are lightweight JPEGs", () => {
  const panel = readFileSync(new URL("../panel/index.html", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../orca-plugin.json", import.meta.url)));
  const worker = readFileSync(new URL("../src/worker.mjs", import.meta.url), "utf8");
  const toolbar = panel.split("<header>")[1].split("<nav")[0];
  assert.deepEqual([...toolbar.matchAll(/<button id="([^"]+)"/g)].map(m => m[1]), ["refresh"]);
  assert.match(panel, /<button class="on">Inbox<\/button>\s*<button>Sessions<\/button>\s*<button>Courtyard<\/button>/);
  assert.doesNotMatch(panel + worker + JSON.stringify(manifest), /AudioContext|enableSound|["']sound["']|["']ping["']|🔊|🔇/);
  assert.ok(manifest.contributes.settings.some(s => s.key === "notifyOnDone"));
  for (const theme of ["light", "dark"]) {
    const asset = "assets/bg-courtyard-" + theme + ".jpg";
    const bytes = readFileSync(new URL("../panel/" + asset, import.meta.url));
    assert.ok(panel.includes(asset));
    assert.equal(bytes.readUInt16BE(), 0xffd8);
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
    assert.ok(bytes.length <= 400 * 1024);
  }
});

test("courtyard maps all six statuses, prioritizes distinct Bots and keeps batch targets across pages", async () => {
  const { run, html, calls } = inboxContext();
  run(`
    mode=0;
    window.innerWidth=630;
    window.innerHeight=889;
    model.rows = ["review","review","review","review","review","viewed","working","idle"]
      .map((bucket,i)=>({
        env: "local", title:"Home", name:["project","A","A","B","C","D","E","F"][i],
        home:true, isBot:i>0, id:String(i), key:"key"+i, updated:10-i, bucket
      }));
    render(model);
  `);
  assert.match(html(), /静思亭 · 待处理<b>5<\/b>/);
  assert.deepEqual([...html().matchAll(/data-pawn="\d+" data-key="key(\d+)"/g)].map(m => m[1]),
    ["1", "3", "4", "5", "6", "7"]);
  await run(`document.onclick({target:{closest:s=>s.startsWith("button,")
    ? {dataset:{zone:"pavilion",page:"1"},closest:()=>null} : null}})`);
  assert.match(html(), /data-key="key2"/);
  assert.match(html(), /data-key="key0"/);
  await run(`document.onclick({target:{closest:s=>s.startsWith("button,")
    ? {id:"readZone",dataset:{},closest:()=>null} : null}})`);
  assert.equal(calls.at(-1).op, "clearReviewAll");
  assert.deepEqual(Array.from(calls.at(-1).targets, t=>t.key), ["key0","key1","key2","key3","key4"]);
  run('model.rows[0].bucket="needs_you";model.rows[1].bucket="interrupted";zonePage.clear();render(model)');
  assert.match(html(), /静思亭 · 待处理<b>5<\/b>/);
  assert.match(html(), /class="pawn needs_you\b/);
  assert.match(html(), /class="pawn interrupted"/);
  assert.match(html(), /忘忧亭 · 已看<b>1<\/b>/);
  assert.match(html(), /中庭广场 · 工作中<b>1<\/b>/);
  assert.match(html(), /青青草坪 · 就绪<b>1<\/b>/);
});

test("crowded pavilion shows urgent turns and residents without a plaza task first", () => {
  const { run, html } = inboxContext();
  run(`
    mode=0;
    window.innerWidth=630;
    window.innerHeight=889;
    model.rows = ["needs_you","needs_you","review","review","working"].map((bucket,i)=>({
      env:"local", title:"Home", name:["A","B","C","D","C"][i],
      isBot:true, id:String(i), key:"test"+i, updated:10-i, bucket
    }));
    render(model);
  `);
  const keys = [...html().matchAll(/data-pawn="\d+" data-key="(test\d+)"/g)].map(m => m[1]);
  assert.deepEqual(keys, ["test0","test1","test3","test4"]);
});

test("F1 and U1 changing turn or state dismisses menus, Escape, outside and navigation close snooze",async()=>{
  const {run,html}=inboxContext();
  for (const patch of ["turn='new'","state='running'","bucket='working'","bucket='needs_you'"]) {
    await run("openCtx(model.rows[1]);inboxClick(model.rows[1],'later')");
    assert.match(html(),/class="times"[^>]*data-key="1"/);
    run("model.rows[1]."+patch+";render(model)");
    assert.equal(run("ctxRow"),null);
    assert.equal(run("menu"),"");
    assert.doesNotMatch(html(),/class="times"/);
  }
  await run("inboxClick(model.rows[1],'later')");
  assert.doesNotMatch(html(),/class="times"/);
  for(const close of ["document.onkeydown({key:'Escape'})","document.onclick({target:{closest:()=>null}})","resetView();render()"]){
    await run("inboxClick(model.rows[2],'later')");
    assert.match(html(),/class="times"/);
    await run(close);
    assert.equal(run("menu"),"");
    assert.doesNotMatch(html(),/class="times"/);
  }
});
test("A11 motion guard blocks the row and shortcut for the entire lock interval",async()=>{
  const {run,calls}=inboxContext();
  const pre=calls.length;
  run(`locks.set("0",Date.now()+500);
    function click(action){
      const b={dataset:{key:"0",index:"0",action},closest:()=>null};
      return document.onclick({target:{closest:s=>s==="button,[data-index]" ? b : null}});
    }`);
  await run("click()");
  await run("click('pin')");
  assert.equal(calls.length,pre);
  assert.ok(run("locks.has('0')"));
  await run("locks.set('0',Date.now()-1);click('pin')");
  assert.equal(calls.at(-1).op,"pin");
});

test("U5 and B1 filtered shelves rise without Zero and offline placeholders do not mask no matches",()=>{
  const {run,html}=inboxContext();
  for(const filter of ["treeFilter='working'","treeFilter='';$('#find').value='title4'"]){
    run(filter+";render()");
    assert.match(html(),/inbox-dock flat/);
    assert.doesNotMatch(html(),/Inbox Zero/);
  }
  run("mode=TREE;model.hosts.push({env:'offline',online:false,names:[]});$('#find').value='absent';render()");
  assert.match(html(),/没有匹配的会话/);
  run("mode=0;render()");
  assert.match(html(),/无匹配.*清除筛选/);
  run("document.onclick({target:{closest:s=>s==='button,[data-index]'?{id:'reset-filters',dataset:{},closest:()=>null}:null}})");
  assert.doesNotMatch(html(),/无匹配/);
});

test("B3 past snooze deadlines and short midnight crossings use meaningful labels",()=>{
  const {run}=inboxContext();
  run("const midnight=new Date(2026,1,1,23,59).getTime();Date.now=()=>midnight");
  assert.equal(run("rowTime({snoozedUntil:midnight-120000})"),"即将唤醒");
  assert.equal(run("rowTime({snoozedUntil:midnight+1800000})"),"30分后");
  assert.equal(run("rowTime({snoozedUntil:midnight+541*60000})"),"明早 09:00");
});

test("P4 panel joins only the current paged RPC and ignores a superseded page",async()=>{
  const {run,html}=inboxContext();
  run(`const raw=JSON.stringify({...model,rows:[{...model.rows[0],title:"新版本"}]});
    let release;
    api.request=async(method,p)=>method==="state"?{revision:8,chunks:2}:p.index?raw.slice(50):raw.slice(0,50);
    receive(null)`);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/新版本/);
  run(`api.request=async(method)=>method==="state"?{revision:9,chunks:1}:new Promise(done=>release=done);
    receive(null)`);
  await new Promise(resolve=>setImmediate(resolve));
  run("receive(model);release(raw)");
  await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(html(),/新版本/);
});

test("A12 Escape and local machine selection invalidate a pending paired focus ticket",async()=>{
  const {run}=inboxContext();
  run(`const sent=[];
    api.request=async(method,p)=>{if(method==='act') sent.push(p); if(p.op==='open') return new Promise(()=>{});};
    const remoteRow={...model.rows[0],env:'remote'};
    openRow(remoteRow);document.onkeydown({key:'Escape'});
    openRow(remoteRow);$('#machines').onchange({target:{value:'local'}})`);
  assert.equal(run("sent.map(p=>p.op).join()"),"open,cancelOpen,open,cancelOpen");
  assert.ok(run("sent[0].ticket===sent[1].ticket && sent[2].ticket===sent[3].ticket && sent[1].ticket!==sent[2].ticket"));
});

test("the lawn shows idle projects without bots in scope and keeps a mixed garden compact", () => {
  const { run, html } = inboxContext();
  run('mode=COURTYARD;model.hosts[0].names=[];model.rows=[];model.inboxIdle=[0,1].map(i=>({key:"p"+i,name:"Repo"+i,title:"Project"+i,env:"local",bucket:"idle"}));render(model)');
  const ready = (n) => {
    assert.equal(run("rows.length"), n);
    assert.equal((html().match(/data-pawn=/g) || []).length, n);
    assert.ok(html().includes(messages["zh-CN"].lawn + "<b>" + n + "</b>"));
    assert.doesNotMatch(html(), /garden-empty/);
  };
  ready(2);
  assert.match(html(), /Project0/);
  run('model.hosts.push({env:"other",names:["Demo"],online:true});model.rows.push({env:"other",isBot:true,home:true,bucket:"idle",key:"bot",name:"Demo"});render(model)');
  ready(1);
  assert.doesNotMatch(html(), /Project0/);
  assert.match(run("$('#summary').innerHTML"), /空闲 · 3/);
  run('env="local";render()');
  ready(2);
  run('env="";scope="project";render()');
  ready(2);
  run('scope="all";treeFilter="idle";render()');
  ready(3);
  run('treeFilter="";$("#find").value="Project1";render()');
  ready(1);
  assert.match(html(), /Project1/);
});

test("a saved host awaiting discovery never exposes local sessions or batch actions", () => {
  const { run, html } = inboxContext();
  run('model.filters={scope:"all",host:"paired"};model.pendingHost=true;render(model)');
  for (const mode of [3, 4, 0]) {
    run("mode=" + mode + ";render()");
    assert.equal(run("env"), "paired");
    assert.equal(run("rows.length"), 0);
    assert.equal(run("$('#machines').value"), "paired");
    assert.doesNotMatch(html(), /title0|readZone|retryZone|clearViewed/);
    assert.ok(html().includes(messages["zh-CN"].incomplete));
  }
  run('model.pendingHost=false;model.filters.host="all";render(model)');
  assert.ok(run("rows.length") > 0);
});

test("toolbar counts follow scope, stable host and search, independent of status and page", async () => {
  const { run } = inboxContext();
  run(`
    const select = (dataset) => document.onclick({target:{closest:s=>s.startsWith("button,")
      ? {dataset,closest:()=>null} : null}});
    const saved = [];
    api.request = async (method, value) => { if (method === "filters.set") saved.push(value) };
    model.hosts.push({ env:"Display", envId:"paired-id", online:true, names:["Atlas"] });
    const statuses = Object.keys(treeStates);
    model.rows = model.hosts.flatMap(h => statuses.flatMap((bucket, index) => [true,false].map(isBot => ({
      key: h.env + bucket + isBot, id:h.env + bucket + isBot,
      env:h.env,envId:device(h),bucket,
      isBot,
      title:index%2 ? "result" : "other",name:isBot ? "Atlas" : "Repo"
    }))));
    model.inboxIdle = model.rows.filter(r=>r.bucket === "idle");
    model.rows = model.rows.filter(r=>r.bucket !== "idle");
    render(model);
  `);
  const check = (expected) => {
    for (const mode of [3, 4, 0]) {
      run("mode=" + mode + ";render()");
      assert.deepEqual(
        [
          ...run("$('#summary').innerHTML").matchAll(
            /<strong>(\d+)<\/strong>/g,
          ),
        ].map((m) => Number(m[1])),
        expected,
      );
    }
  };
  check([4, 4, 4, 4, 4, 4]);
  for (const scope of ["bot", "project"]) {
    await run("select({scope:'" + scope + "'})");
    check([2, 2, 2, 2, 2, 2]);
    assert.equal(
      run("rows.every(r => !!r.isBot === (scope==='bot'))"),
      true,
    );
  }
  run("$('#machines').onchange({target:{value:'paired-id'}})");
  check([1, 1, 1, 1, 1, 1]);
  assert.equal(run("rows.every(r=>r.envId==='paired-id')"), true);
  for (const bucket of [
    "working",
    "review",
    "needs_you",
    "interrupted",
    "viewed",
    "idle",
  ]) {
    await run("select({treeStatus:'" + bucket + "'})");
    check([1, 1, 1, 1, 1, 1]);
    assert.equal(run("rows.length===1 && rows[0].bucket===treeFilter"), true);
  }
  run("$('#find').value='result';$('#find').oninput({})");
  check([0, 1, 0, 1, 0, 1]);
  assert.deepEqual(JSON.parse(run("JSON.stringify(saved)")), [
    { scope: "bots", host: "all" },
    { scope: "projects", host: "all" },
    { scope: "projects", host: "paired-id" },
  ]);
});

test("P1-02 an unverified flat chat stays visible but cannot resume from the panel or a stale menu", async (t) => {
  const { run, html } = inboxContext();
  const handlers = {}, commands = [], actions = [];
  let project = true, activity = 0;
  const worker = start(
    {
      panels: { handle: (key, fn) => (handlers[key] = fn), post() {} },
      commands: { register() {} },
      events: { on() {} },
      host: { call: async () => {} },
      settings: {
        get: async () => ({ language: "en", includeRemoteEnvironments: false }),
        onDidChange() {},
      },
      storage: { get: async () => null, set: async () => {} },
    },
    () => async (_, args) => {
      commands.push(args.slice(0, 2).join(" "));
      if (args[1] === "chats" && !activity) throw Error("no roster");
      return {
        worktrees: project ? [{ worktreeId: "folder:Atlas", agents: [] }] : [],
        agents: [{
          orcaSessionId: "demo", kind: "chat", workspace: "Atlas",
          worktreeId: "folder:Atlas", state: "done", updatedAt: 1,
          lastAssistantMessage: "API error",
        }],
        bots: [{ name: "Atlas" }], bot: "Atlas", items: [], workers: [],
        chats: [{ id: "demo", home: false, lastActivityAt: activity,
          lastSaid: activity === 1 ? "API error" : "new reply" }],
      };
    },
  );
  t.after(() => worker.dispose());
  run("api").request = async (method, input) => {
    if (method === "act") actions.push(input.op);
    return handlers[method](input);
  };
  const click = run(`(id, dataset = {}) => document.onclick({
    target: { closest: s => s.startsWith("button,") ? {id,dataset,closest:()=>null} : null }
  })`);
  const paint = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    run("render")(handlers.state());
  };
  await paint();
  assert.match(html(), /data-action="retry"/);
  run("openCtx(rows[0])");
  assert.match(run("$('#ctxmenu').innerHTML"), /data-ctx="retry"/);
  project = false;
  handlers.refresh();
  await paint();
  assert.ok(run("$('#ctxmenu').hidden"));
  for (const mode of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode=" + mode + ";render()");
    assert.equal(run("rows[0].id"), "demo");
    assert.ok(html().includes(messages.en.ownershipUnknown));
    assert.doesNotMatch(html(), /data-action="retry"/);
  }
  assert.match(html(), /id="retryZone" disabled/);
  await click("retryZone");
  run("mode=INBOX;render();openCtx(rows[0])");
  assert.doesNotMatch(run("$('#ctxmenu').innerHTML"), /data-ctx="retry"/);
  activity = 1;
  const staleClick = { index: "0", action: "retry" };
  await click("", staleClick);
  assert.deepEqual(actions, []);
  assert.ok(!commands.includes("agent send"));
  handlers.refresh();
  await paint();
  assert.match(html(), /data-action="retry"/);
  activity = 2;
  const before = commands.length;
  await click("", staleClick);
  assert.deepEqual(actions, ["retry"]);
  assert.deepEqual(commands.slice(before), ["agent list", "bot chats"]);
  assert.ok(run("$('#toast').textContent").includes(messages.en.botUpdated));
});

test("R2-P1-01 an online empty host keeps the three views, bulk actions and stored scope isolated", async (t) => {
  const { run, html } = inboxContext();
  const handlers = {}, writes = [], actions = [];
  const db = new Map([["filters.v1", { scope: "projects", host: "h2" }]]);
  let phase = "project", status;
  const worker = start(
    {
      panels: { handle: (key, fn) => (handlers[key] = fn), post() {} },
      commands: { register() {} },
      events: { on() {} },
      host: { call: async (key, args) => {
        if (key === "statusBar.update") status = args.text;
      } },
      settings: { get: async () => ({ language: "en" }), onDidChange() {} },
      storage: {
        get: async (key) => db.get(key),
        set: async (key, value) => {
          if (key === "filters.v1") writes.push(value);
          db.set(key, value);
        },
      },
    },
    () => async (id) => {
      const local = id === "local";
      const agents = local || phase === "project"
        ? [{ orcaSessionId: id + "-project", state: "working" }] : [];
      // Real retry and mark-read candidates on the other host expose a scope leak.
      const traps = local && phase !== "project";
      if (traps) agents.push({ orcaSessionId: "local-error", kind: "chat", state: "failed" });
      return {
        environments: [{ name: "Paired", id: "h2" }],
        worktrees: [{ displayName: id + "-repo", worktreeId: id, agents }],
        agents: [], workers: [], items: [],
        bots: traps || phase === "bot" ? [{ name: "Atlas" }] : [],
        chats: traps
          ? [{ id: "local-review", state: "done", unread: true, lastSaid: "Answer" }]
          : [{ id: "h2-bot", home: true, state: "working" }],
      };
    },
  );
  t.after(() => worker.dispose());
  run("api").request = async (method, input) => {
    if (method === "act") return actions.push(input);
    return handlers[method](input);
  };
  const click = run(`(id, dataset = {}) => document.onclick({
    target: { closest: s => s.startsWith("button,") ? {id,dataset,closest:()=>null} : null }
  })`);
  const check = async (scope, expected) => {
    await new Promise((resolve) => setImmediate(resolve));
    const state = handlers.state();
    const host = state.hosts.find((h) => h.envId === "h2");
    assert.ok(host.online && !host.partial && host.projectCount === 1);
    assert.deepEqual(state.filters, { scope, host: "h2" });
    assert.deepEqual(db.get("filters.v1"), state.filters);
    run("render")(state);
    for (const mode of ["INBOX", "TREE", "COURTYARD"]) {
      run("mode=" + mode + ";render()");
      assert.match(status, expected ? /Active 2/ : /Active 1/);
      assert.equal(run("$('#machines').hidden"), false);
      assert.equal(run("$('#machines').value"), "h2");
      assert.match(run("$('#machines').innerHTML"), /value="h2".*Paired/);
      assert.equal(run("rows.map(r => r.id).join()"), expected);
      assert.doesNotMatch(html(), /local-repo|local-error|local-review/);
      assert.deepEqual(
        [...run("$('#summary').innerHTML").matchAll(/<strong>(\d+)<\/strong>/g)].map(m => +m[1]),
        [0, 0, expected ? 1 : 0, 0, 0, 0],
      );
    }
    assert.doesNotMatch(html(), /id="(retryZone|readZone|clearViewed)"/);
    await click("retryZone");
    await click("readZone");
    await click("clearViewed");
    assert.deepEqual(actions.splice(0).map(a => [a.op, a.targets?.length]), [
      ["clearReviewAll", 0], ["clearViewedAll", 0],
    ]);
  };
  await check("projects", "h2-project");
  phase = "empty";
  handlers.refresh();
  await check("projects", "");
  assert.ok(handlers.state().rows.some(r => r.canSend && r.bucket === "interrupted"));
  assert.ok(handlers.state().rows.some(r => r.bucket === "review"));
  await click("", { scope: "bot" });
  await check("bots", "");
  phase = "bot";
  handlers.refresh();
  await check("bots", "h2-bot");
  assert.deepEqual(writes, [{ scope: "bots", host: "h2" }]);
});

test("a new panel restores only saved scope and stable ID, with safe fallback for removed or malformed hosts", () => {
  const { run } = inboxContext();
  run(`
    model.hosts.push({ env:"Renamed", envId:"paired-id", online:true, names:["A"] });
    model.rows.push({...model.rows[0],key:"remote",envId:"paired-id",env:"Renamed"});
    model.filters = {scope:"bots",host:"paired-id",search:"sensitive",status:"working"};
    render(model);
  `);
  assert.equal(
    run("scope+'|'+env+'|'+treeFilter+'|'+$('#find').value"),
    "bot|paired-id||",
  );
  assert.equal(run("rows.map(r=>r.key).join()"), "remote");
  assert.equal(run("$('#machines').value"), "paired-id");
  assert.equal(run("$('#machines').title"), "Renamed");
  run("model.hosts.pop();model.rows.pop();render(model)");
  assert.equal(run("env"), "");
  assert.ok(run("$('#machines').hidden && rows.length > 0"));
  run("model.filters={scope:'__proto__',host:['local']};render(model)");
  assert.equal(run("scope+'|'+env"), "all|");
});

test("P1-06 working and waiting side chats have a disabled close action, including masked rows", async () => {
  const { run, calls } = inboxContext();
  for (const props of [
    { bucket: "working" },
    { bucket: "needs_you" },
    { bucket: "idle", state: "waiting" },
    { bucket: "idle", closeBlocked: true },
  ]) {
    run(
      "openCtx({...model.rows[0],home:false,..." + JSON.stringify(props) + "})",
    );
    assert.match(run("$('#ctxmenu').innerHTML"), /data-ctx="close" disabled/);
    await run(
      "document.onclick({target:{closest:()=>({dataset:{ctx:'close'}})}})",
    );
  }
  assert.equal(calls.length, 1); // initial state request only
});

test("project names, symbols and safe image badges survive delegation in all views", async () => {
  const { run, html } = inboxContext();
  run(`
    const picture = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    const requests = [];
    api.request = async (method, params) => {
      requests.push(method);
      return { url: params.hash === "img" ? picture : "https://example.invalid/icon.png" };
    };
    model.rows = [
      { color:"#125566", symbol:"layers" }, { hash:"img" },
      { emoji:"🌱" }, { symbol:"unknown",color:"#335566" },
      { hash:"external", color:"red;background:url(bad)" }, {},
    ].map((projectIcon, i) => ({
      env:"local", key:"p"+i, id:"p"+i, project:"Example"+i, projectId:"r"+i,
      name:"agent", title:"Draft", related:true, delegatedFrom:"Bot", bucket:"working",
      workspaceId:"ws"+i, projectIcon,
    }));
    render(model);
  `);
  await new Promise(resolve => setImmediate(resolve));
  for (const view of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode="+view+";render()");
    for (let i = 0; i < 6; i++) assert.ok(html().includes("Example"+i));
    assert.match(html(), /project-badge.*#125566.*<svg/s);
    assert.match(html(), /data:image\/png;base64/);
    assert.match(html(), /🌱/);
    assert.match(html(), /#335566.*<b>E<\/b>/s);
    assert.doesNotMatch(html(), /https:|url\(bad\)|>协作任务<\/span>/);
    if (view === "COURTYARD") assert.equal((html().match(/data-pawn=/g) || []).length, 6);
  }
  assert.ok(run('requests.every(name => name==="projectIcon")'));
});

test("the plaza keeps the project on one line and a distinct task or worktree on the next", () => {
  const { run, html } = inboxContext();
  run(`
    mode = COURTYARD;
    const project = { env:"local", key:"p", project:"Example", worktree:"Feature",
      title:"Feature", bucket:"working", workspaceId:"w" };
    model.rows = [project];
    render(model);
  `);
  for (const [title, second] of [["Feature", "Feature"], ["Build", "Build"], ["Example", "Feature"]]) {
    run("project.title=" + JSON.stringify(title) + ";render(model)");
    assert.match(html(), /<bdi>Example<\/bdi>/);
    assert.ok(html().includes("<small>" + second + "</small>"));
    assert.match(html(), /class="figure"[^>]+title="[^"]*Feature/);
  }
  run("project.worktree='Example';render(model)");
  assert.doesNotMatch(html(), /<small>Example<\/small>/);
  run("project.worktree='Feature';project.bucket='idle';render(model)");
  assert.match(html(), /<bdi>Example · Feature<\/bdi>/);
});

test("the default lawn deduplicates by host and worktree without collapsing active sessions", () => {
  const { run, html } = inboxContext();
  run(`
    mode=COURTYARD;scope="project";
    model.hosts.push({env:"paired",names:[],online:true});
    const base = {env:"local",project:"Atlas",name:"ws",title:"Draft",workspaceId:"w",bucket:"idle"};
    model.rows = [
      {key:"old",related:true,workspaceId:"old"},
      {key:"closed",resting:true,workspaceId:"closed"},
      {key:"child",delegatedFrom:"Demo",workspaceId:"child"},
      {key:"ready",workspaceId:"free",updated:20}, {key:"dup",workspaceId:"free",updated:10},
      {key:"elsewhere",workspaceId:"free",env:"paired"}, {key:"busy"},
      {key:"active1",bucket:"working",related:true,resting:true}, {key:"active2",bucket:"working"},
    ].map(row=>({...base,...row}));
    render(model);
  `);
  assert.equal(run('rows.map(r=>r.key).sort().join()'), "active1,active2,elsewhere,ready");
  assert.match(html(), /青青草坪 · 就绪<b>2<\/b>/);
  assert.match(run("$('#summary').innerHTML"), /空闲 · 7/);
  assert.equal(run('treeFilter="idle";render();rows.length'), 7);
  assert.equal(run('treeFilter="";mode=TREE;render();rows.length'), 9);
  assert.equal(run('mode=COURTYARD;$("#find").value="Draft";render();rows.length'), 4);
});

test("changing machine or scope keeps Zero and counts only this view before a targeted search", () => {
  const { run, html } = inboxContext();
  run(`
    model.hosts.push({ env:"other", online:true, names:["Nova"] });
    const project = {env:"local",project:"Draft",bucket:"working",title:"Build"};
    model.rows=[
      {...project, key:"run"}, {...project, key:"later", snoozedUntil:Date.now()+60000},
      ...Array.from({length:21}, (_,i)=>({...project,key:"done"+i,bucket:"idle"})),
      {env:"other",key:"bot",isBot:true,name:"Nova",bucket:"working"}
    ];
  `);
  for (const filter of ["scope='project'", "scope='all';env='local'", "scope='project';env='local'"]) {
    run(filter + ";render(model)");
    assert.match(html(), /Inbox Zero[\s\S]*工作中 · 1[\s\S]*稍后处理 · 1[\s\S]*已搞定 · 21/);
    assert.doesNotMatch(html(), /inbox-dock flat|匹配|settled-row/);
  }
  run('treeFilter="idle";render()');
  assert.match(html(), /inbox-dock flat/);
  assert.doesNotMatch(html(), /Inbox Zero/);
  run('treeFilter="";$("#find").value="Build";render()');
  assert.match(html(), /inbox-dock flat/);
  assert.doesNotMatch(html(), /Inbox Zero/);
});

test("only Sessions discloses item labels, with chat-only counts and stable parent navigation", async () => {
  const { run, calls, html } = inboxContext();
  run(`
    const botRow = { name:"N0", isBot:true, env:"local", related:true };
    model.rows = [
      { ...botRow, key:"home", id:"h", home:true, bucket:"idle", openItems:[
        {number:21, title:"<Draft>", status:"planned"},
        {number:22, title:"Pending", status:"waiting"},
        {number:23, title:"Processing", status:"in_progress"}] },
      { ...botRow, key:"side", id:"s", title:"Design", bucket:"needs_you",
        input:{count:1,text:"Review?"}, openItems:[
          {number:24, title:"Decision", status:"needs_you"}] },
    ];
    function clickNode(dataset, expanded = false) {
      const b = {dataset, getAttribute:()=>String(expanded),closest:()=>null};
      return document.onclick({target:{closest:s=>s.startsWith("button,")?b:null}});
    }
    render(model);
  `);
  const stats = run("$('#summary').innerHTML");
  for (const view of ["INBOX", "COURTYARD", "TREE"]) {
    run("mode=" + view + ";render()");
    assert.equal(run("rows.length"), 2);
    assert.equal(run("$('#summary').innerHTML"), stats);
    if (view !== "TREE") assert.doesNotMatch(html(), /item-link|#2[1-4]|Decision|Pending|Processing|Draft/);
  }
  assert.match(html(), /主对话.*3 项.*Design.*1 项.*#24.*Decision.*待拍板/s);
  assert.doesNotMatch(html(), /item-count|>\d+ 项<\/button>/);
  assert.equal((html().match(/class="item-toggle"[^>]*aria-expanded="true"[^>]*><svg[^>]*class="chev"/g) || []).length, 2);
  assert.equal((html().match(/class="item-link /g) || []).length, 4);
  assert.equal((html().match(/data-key=/g) || []).length, 2);
  assert.match(html(), /#21.*&lt;Draft&gt;.*计划中.*#22.*等待中.*#23.*进行中/s);
  assert.doesNotMatch(html(), /<Draft>/);
  assert.equal(run("$('#summary').innerHTML"), stats);
  const parents = [...html().matchAll(/data-parent="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(parents, ["home", "home", "home", "side"]);
  run("model.rows.reverse();render(model)");
  for (const parent of parents) {
    await run(`clickNode({parent:${JSON.stringify(parent)}})`);
    assert.equal(calls.at(-1).key, parent);
    assert.equal(calls.at(-1).op, "open");
  }
  await run('clickNode({branch:JSON.stringify([false,"items","home"])}, true)');
  assert.doesNotMatch(html(), /#21|#22|#23/);
  assert.match(html(), /#24/);
  assert.equal(run("$('#summary').innerHTML"), stats);
  await run('clickNode({branch:JSON.stringify([false,"items","home"])})');
  assert.equal((html().match(/class="item-link /g) || []).length, 4);
});

test("A-P1-4 even quiet side chat items open by default and only manual choices persist", async () => {
  const { run, html } = inboxContext();
  run(`
    mode = TREE;
    const chat = { key:"s", name:"N0", env:"local", isBot:true, home:false, title:"Example" };
    function updateRequest(needed) {
      model.rows = [{ ...chat, bucket: needed ? "needs_you" : "idle",
        input: needed ? { count:1, text:"Check" } : null,
        openItems:[{ number:4, status:needed ? "needs_you" : "planned", title:"Sample" }] }];
      render(model);
    }
    function choose(parts, expanded) {
      const b = { dataset:{ branch:JSON.stringify([false,...parts]) },
        getAttribute:()=>String(expanded), closest:()=>null };
      return document.onclick({ target:{ closest:s=>s.startsWith("button,") ? b : null } });
    }
  `);
  for (const needed of [false, true, false, true]) {
    run("updateRequest(" + needed + ")");
    assert.match(html(), /class="chat-line"[^>]*><button class="item-toggle".*?<\/button><button class="leaf .*?item-link/s);
    assert.equal(run("treeExpansion.size"), 0);
  }
  await run('choose(["items","s"], true)');
  run("updateRequest(false);updateRequest(true)");
  assert.doesNotMatch(html(), /item-link/);
  assert.match(html(), /class="item-toggle"[^>]*aria-expanded="false"/);
  await run('choose(["items","s"], false)');
  run("updateRequest(false)");
  assert.match(html(), /item-link/);
  await run('choose(["local","bot","N0"], true)');
  run("updateRequest(false);updateRequest(true)");
  assert.doesNotMatch(html(), /item-toggle|item-link/);
  assert.equal(run("treeExpansion.size"), 2);
});

for (const language of ["en", "zh-CN"])
  test("worker and all views distinguish quiet gaps from actionable warnings in " + language, async t => {
    const { run, html } = inboxContext();
    const m = messages[language];
    const handlers = {};
    const bots = ["Alpha", "Beta", "Gamma"].map(name => ({ name }));
    let fault;
    const fail = code => { throw Object.assign(Error("private detail"), { code }); };
    const worker = start({
      panels: { handle: (key, fn) => (handlers[key] = fn), post() {} },
      commands: { register() {} },
      events: { on() {} },
      host: { call: async () => {} },
      storage: { get: async () => null, set: async () => {} },
      settings: {
        get: async () => ({ language, includeRemoteEnvironments: false, preferCustomAvatar: false }),
        onDidChange() {},
      },
    }, () => async (_, args) => {
      if (fault === "missing") fail("cliMissing");
      if (fault === "offline") fail("cliTimeout");
      if (fault === "directory" && args[0] === "bot" && args[1] === "list") fail("cliTimeout");
      const bot = args.at(-1).slice("--bot=".length);
      if (args[1] === "item" && bot === "Alpha") {
        if (fault === "denied") fail("cliDenied");
        if (fault === "partial") return { items: [], truncated: true };
        if (fault === "orphan") return { items: [{ uid: "q", status: "needs_you", title: "<demo>" }] };
      }
      if (args[1] === "chats") {
        if (fault === "many" && bot !== "Gamma" || fault === "one" && bot === "Alpha")
          fail("cliTimeout");
        const state = fault === "unknown" && bot === "Alpha" ? "unknown" : "working";
        return { chats: [{ id: bot, state, home: false, lastActivityAt: 1 }] };
      }
      return { bots, agents: [], workers: [], worktrees: [], items: [] };
    });
    t.after(() => worker.dispose());
    async function check(type, expected = "") {
      fault = type;
      if (type) handlers.refresh();
      await new Promise(resolve => setImmediate(resolve));
      const state = handlers.state();
      assert.doesNotMatch(JSON.stringify(state), /private detail/);
      for (const mode of ["INBOX", "TREE", "COURTYARD"]) {
        run("mode=" + mode);
        run("render")(state);
        assert.equal(html().includes('role="alert"'), !!expected, type);
        if (expected) assert.ok(html().includes(expected), type);
        else assert.equal(state.warning, "");
        assert.doesNotMatch(html(), /部分采集失败|<demo>/);
      }
      return state;
    }
    await check();
    for (const type of ["one", "partial", "unknown"]) {
      const state = await check(type);
      assert.ok(state.incomplete && state.hosts[0].partial);
      const row = state.rows.find(r => r.name === "Alpha");
      if (type !== "partial") assert.ok(row.offline && !row.canSend && row.closeBlocked);
      if (type === "one")
        assert.deepEqual(state.hosts[0].diagnostics, {
          sources: { chats: 1 }, failures: { cliTimeout: 1 }, unverifiedRows: 1, consecutive: 0,
        });
    }
    await check("many");
    await check("many");
    const repeated = await check("many", m.partial);
    assert.equal(repeated.hosts[0].diagnostics.failures.cliTimeout, 2);
    await check("recovered");
    await check("many");
    await check("denied", m.cliDenied);
    await check("directory", m.directoryFailed);
    await check("offline", m.offline);
    await check("missing", m.cliMissing);
    const orphan = await check("orphan", m.missingHome.replace("{n}", "1"));
    assert.ok(orphan.unassignedInput && html().includes("&lt;demo&gt;"));
    await check("recovered");
  });

test("A-P2-2 missing owner Home warns instead of displaying Inbox Zero", () => {
  const { run, html } = inboxContext();
  run(`
    model.rows = [{...model.rows[0], bucket:"idle", home:false}];
    model.warning = "Check Orca Items";
    model.unassignedInput = true;
    render(model);
  `);
  assert.match(html(), /Check Orca Items/);
  assert.doesNotMatch(html(), /Inbox Zero/);
  run("model.warning='';model.unassignedInput=false;render(model)");
  assert.match(html(), /Inbox Zero/);
});

test("B-P2-3 blank names and dark colors still yield a legible project badge", () => {
  const { run, html } = inboxContext();
  run(`
    model.rows = [{key:"p", env:"local", project:"  ", name:"  ", worktree:"  Demo  ",
      projectIcon:{color:"#101010"}, title:"Draft", bucket:"working"}];
    render(model);
  `);
  assert.equal(run("projectName(rows[0])"), "Demo");
  assert.match(html(), /project-badge edge .*#101010.*<b>D<\/b>/s);
  assert.equal(run('projectName({name:" "})'), messages["zh-CN"].project);
});

test("R2 P2-1 online cached rows are unverified, offline labels and time follow the selected host", () => {
  const { run, html } = inboxContext();
  run(`
    model.hosts = [{ env:"local", names:["N0"], online:true, partial:true, at:10000 },
      { env:"paired", names:["N1"], online:false, error:"Unavailable", at:4000 }];
    model.rows = [{ ...model.rows[0], home:true, stale:true, offline:true, bucket:"working" },
      { ...model.rows[0], name:"N1", key:"remote", env:"paired", offline:true }];
    env="local";render(model);
  `);
  for (const mode of ["INBOX", "TREE", "COURTYARD"]) {
    run("mode=" + mode + ";render()");
    assert.doesNotMatch(html(), /离线/);
    assert.ok(html().includes(messages["zh-CN"].unverified), mode);
    assert.notEqual(run("$('#live').className"), "online");
  }
  run('env="";mode=INBOX;render()');
  assert.equal(run("$('#live').title"), messages["zh-CN"].barOffline);
  assert.notEqual(run("$('#live').className"), "online");
  run('env="paired";mode=INBOX;render()');
  assert.match(html(), /离线/);
  assert.notEqual(run("$('#live').className"), "online");
  assert.match(run("$('#stamp').textContent"), /04$/);
  run('env="local";model.hosts[0].partial=false;model.rows[0].stale=model.rows[0].offline=false;render()');
  assert.equal(run("$('#live').className"), "online");
});
