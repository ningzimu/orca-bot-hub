// A fictional roster, frozen at one local wall-clock time. No host APIs.
import { sessionSummary } from "../../src/model.mjs";
import { messages } from "../../src/i18n.mjs";

export const now = new Date(2026, 4, 18, 10, 24, 0).getTime();

export function demo(lang = "en") {
  const zh = lang === "zh-CN";
  const home = messages[lang]?.mainChat ?? "Home";
  const hosts = [
    { env: "local", names: ["Atlas", "Nova", "Pulse", "Reed"] },
    {
      ...(zh ? { env: "studio", host: "工作室" } : { env: "Studio" }),
      names: ["Atlas", "Echo", "Fern", "Orbit"],
    },
  ].map(({ env, host = env, names }) => ({
    // The panel displays env and keys the tree and portraits by envId.
    env: host,
    names,
    envId: env,
    online: true,
    at: now,
  }));
  const [local, studio] = hosts;
  const rows = [];
  function session(host, name, bucket, title, reply, minutes, extra = {}) {
    const id = "demo-" + rows.length;
    const updated = now - minutes * 60000;
    rows.push({
      key: id,
      id,
      env: host.env,
      envId: host.envId,
      name,
      title,
      reply,
      bucket,
      isBot: true,
      home: title === home,
      canSend: true,
      updated,
      lastActivityAt: updated,
      ...(bucket === "working" && { started: updated }),
      ...extra,
    });
  }
  for (const h of hosts)
    for (const name of h.names) session(h, name, "idle", home, "", 60);
  session(
    local,
    "Atlas",
    "needs_you",
    zh ? "发布前核对清单" : "Release checklist",
    zh
      ? "先给测试组发哪一个构建版本？"
      : "Which build should we send to the testers?",
    2,
    {
      pinned: true, pinnedAt: now,
      openItems: [
        { number: 18, title: zh ? "选择测试版本" : "Choose a test build", status: "needs_you" },
        { number: 17, title: zh ? "确认发布窗口" : "Confirm release window", status: "needs_you" },
      ],
      input: { count: 2, text: zh ? "先给测试组发哪一个构建版本？" :
        "Which build should we send to the testers?" },
    },
  );
  session(
    studio,
    "Echo",
    "interrupted",
    zh ? "同步演示数据" : "Sync sample data",
    zh
      ? "拉取最后一批样本时连接中断"
      : "Connection lost while fetching the final batch.",
    6,
  );
  session(
    local,
    "Nova",
    "review",
    zh ? "导航图标更新" : "Navigation icons",
    zh
      ? "新版图标已就绪，方便抽空过目"
      : "The new icons are ready for a quick review.",
    9,
  );
  session(
    studio,
    "Atlas",
    "viewed",
    zh ? "周报整理" : "Weekly notes",
    zh
      ? "已合并三份文档中的本周进展"
      : "Merged the notes from three design reviews.",
    12,
  );
  session(
    local,
    "Pulse",
    "working",
    zh ? "运行回归测试" : "Run test suite",
    zh
      ? "正在检查窄屏下的快捷键响应"
      : "Checking keyboard shortcuts in the new sidebar.",
    4,
  );
  session(
    studio,
    "Fern",
    "idle",
    zh ? "补充双语文案" : "Update translations",
    zh ? "有两条提示词还需再润色一下" : "Two strings need a second look.",
    25,
    { snoozedUntil: now + 1800000 },
  );
  for (const [name, title, reply, branch, minutes] of [
    [
      "sample-api",
      zh ? "缓存淘汰策略" : "Cache policy",
      zh
        ? "正在对比不同缓存窗口的命中率"
        : "Comparing cache hit rates on sample requests.",
      "cache",
      8,
    ],
    [
      "sample-web",
      zh ? "搜索栏排版" : "Search layout",
      zh
        ? "正在核对小屏宽度下的布局表现"
        : "Checking the layout on smaller screens.",
      "search",
      14,
    ],
  ]) {
    session(local, name, "working", title, reply, minutes, {
      isBot: false,
      project: name,
      projectIcon: branch === "cache"
        ? { color: "#167361", symbol: "layers" }
        : { color: "#3b60b9", symbol: "code" },
      workspaceId: "demo-" + branch,
      worktree: branch,
      branch,
    });
  }
  return { lang, messages: messages[lang], hosts, ...sessionSummary(rows) };
}

// Simple geometric portraits drawn in the isolated demo frame only.
export function portraits(hosts) {
  const palette = [
    ["#f1dfff", "#763eba"],
    ["#fff1cf", "#e26b26"],
    ["#dbe7ff", "#385fd7"],
    ["#bfeae0", "#15756c"],
    ["#cceaff", "#007ea8"],
    ["#ffe2eb", "#d34471"],
    ["#e2f5c9", "#438445"],
    ["#ffe7c0", "#ad5c1c"],
  ];
  let index = 0;
  for (const host of hosts) {
    host.avatars = {};
    for (const name of host.names) {
      const i = index++;
      if (name === "Reed") continue; // Also show the built-in bot.
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext("2d");
      const [paper, ink] = palette[i];
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, 96, 96);
      ctx.translate(48, 48);
      ctx.fillStyle = ink;
      const petals = [6, 8, 4, 5, 5, 4, 7, 8][i];
      for (let k = 0; k < petals; k++) {
        ctx.rotate((2 * Math.PI) / petals);
        ctx.beginPath();
        ctx.ellipse(0, -19, 12, 18, i % 2 ? 0.58 : 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = paper;
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      ctx.fill();
      host.avatars[name] = canvas.toDataURL();
    }
  }
}
