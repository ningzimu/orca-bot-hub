// npm run demo [-- --locale en|zh-CN|all] — isolated Chromium, no CDP or Orca runtime.
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { demo, now, portraits } from "../tests/fixtures/demo.mjs";

const {
  values: { locale },
} = parseArgs({
  options: { locale: { type: "string", default: "all" } },
});
assert.ok(
  ["en", "zh-CN", "all"].includes(locale),
  "Expected --locale en|zh-CN|all",
);
const root = new URL("../", import.meta.url);
const chrome =
  process.env.CHROME ||
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "win32"
    ? "chrome.exe"
    : "google-chrome");
const tmp = mkdtempSync(join(tmpdir(), "hub-demo-"));
const panel = readFileSync(new URL("panel/index.html", root), "utf8");
const zhFonts =
  '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,BlinkMacSystemFont,system-ui,sans-serif';
const views = {
  inbox: {
    en: [
      "Inbox",
      "Pin the replies that need a decision.<br>Snooze the ones that can wait.",
    ],
    "zh-CN": ["收件箱", "置顶需要拍板的回复，<br>把不急的先暂缓。"],
  },
  tree: {
    en: [
      "Session tree",
      "Expand a chat to see its open items.<br>Pick a project to see its worktrees.",
    ],
    "zh-CN": ["会话树", "展开对话查看未完成事项，<br>展开项目直达每个工作树。"],
  },
  courtyard: {
    en: [
      "Courtyard",
      "See who needs input, who’s working<br>and who’s ready for the next task.",
    ],
    "zh-CN": ["庭院", "一眼看清谁在等你、<br>谁正在忙、谁随时待命。"],
  },
};
const viewNames = Object.keys(views);

function frame(view, menu, lang) {
  const html = panel
    // Freeze motion and remove the reserved gutter for hidden scrollbars.
    .replace(
      "</head>",
      `<style>:root{scrollbar-gutter:auto}
      *,*::before,*::after{animation:none!important;transition:none!important}
      html:lang(zh-CN) body{font-family:${zhFonts}}</style></head>`,
    )
    .replace(
      "<script>",
      `<script>
    Date.now = () => ${now};
    window.orca = {locale:"${lang}",plugin:{
      on(){},
      request(method) {
        if (method !== "state") throw Error("Demo access denied");
        return new Promise(() => {});
      }
    }};`,
    )
    .replace(
      "</body>",
      `<script>
      const sample = ${JSON.stringify(demo(lang)).replaceAll("<", "\\u003c")};
      (${portraits.toString()})(sample.hosts);
      mode = tabs[${viewNames.indexOf(view)}];
      for (const host of sample.hosts)
        treeExpansion.set(JSON.stringify([false,host.envId,"bot","Atlas"]),true);
      treeExpansion.set(JSON.stringify([false,"local","project","sample-web"]), false);
      render(sample);
      if (${menu}) {
        const echo = rows.find(r => r.name === "Echo" && r.bucket === "interrupted");
        // Fit the menu between Echo's badge and the first project summary.
        openCtx(echo, innerWidth - 218, ${lang === "zh-CN" ? 208 : 214});
      }
      document.body.dataset.ready = "yes";
    </script></body>`,
    );
  return `<section><iframe title="${views[view][lang][0]}" srcdoc="${html
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")}"></iframe></section>`;
}

function page(view, dark, lang) {
  const cover = view === "cover";
  const cards = cover ? viewNames : [view];
  const [title, description] = views[view]?.[lang] ?? [];
  const index = viewNames.indexOf(view) + 1;
  const credit = lang === "zh-CN" ? "演示数据" : "Demo data";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src file: blob: data:; frame-src 'self' file:; connect-src 'none'">
    <base href="${new URL("panel/", root)}">
    <style>
    *{box-sizing:border-box}
    body{margin:0;width:1600px;height:1000px;overflow:hidden;position:relative;
      font:500 24px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
      color:${dark ? "#f0f7f6" : "#162e35"};color-scheme:${
    dark ? "dark" : "light"
  };
      background:${
        dark
          ? "radial-gradient(ellipse at 86% 40%,#245250,transparent 61%),linear-gradient(130deg,#10181f,#152631)"
          : "radial-gradient(ellipse at 87% 37%,#c6e7dc,transparent 65%),linear-gradient(130deg,#f8f9f6,#d8e6ee)"
      };
      --tone:${dark ? "#92d7c5" : "#286557"}}
    .orbits{position:absolute;left:460px;top:-160px;width:1440px;height:1420px;
      transform:rotate(-24deg) scaleY(.8);opacity:.19;color:var(--tone)}
    .orbits i{position:absolute;border:1.6px solid;border-radius:50%}
    header,footer{position:absolute;left:106px;right:106px;display:flex;align-items:center;gap:17px}
    header{top:80px;font-size:30px;font-weight:650;letter-spacing:-1px}
    header img{width:56px;height:56px;border-radius:14px}
    header span{font-weight:400;opacity:.74}
    footer{bottom:80px;font-size:20px;opacity:.68;letter-spacing:.3px}
    footer:before,.cover small:before{content:"";width:9px;height:9px;border-radius:50%;background:currentColor}
    article{position:absolute;top:340px;left:106px;}
    .index{color:var(--tone);display:flex;align-items:center;gap:14px;font-size:20px;
      font-weight:650;letter-spacing:2.5px;font-variant-numeric:tabular-nums}
    .index:before{content:"";width:40px;height:3px;background:currentColor}
    h1{font-size:88px;line-height:1.12;letter-spacing:-2.6px;margin:22px 0 30px;font-weight:660}
    p{margin:0;font-size:29px;line-height:1.52;letter-spacing:-.15px;opacity:.78;font-weight:400}
    html:lang(zh-CN) body{font-family:${zhFonts}}
    html:lang(zh-CN) article{max-width:560px}
    html:lang(zh-CN) h1{font-size:80px;letter-spacing:0}
    html:lang(zh-CN) p{letter-spacing:0;line-height:1.6}
    main{position:absolute;right:142px;top:50px;display:flex;gap:32px}
    section{width:625px;height:900px;overflow:hidden;border-radius:22px;
      box-shadow:0 28px 66px -22px #061f3052,0 5px 16px #0d2e3d18,0 0 0 1px #527a792b}
    iframe{width:500px;height:720px;transform-origin:top left;transform:scale(1.25);border:0;display:block}
    .cover header{top:43px;left:66px;right:66px;font-size:42px;letter-spacing:-1.6px}
    .cover header img{width:64px;height:64px}
    .cover small{margin-left:auto;font-size:20px;color:var(--tone);letter-spacing:0;
      display:flex;align-items:center;gap:12px;font-weight:500}
    .cover main{left:65px;right:auto;top:148px;gap:30px}
    .cover section{width:470px;height:799px;border-radius:18px}
    .cover iframe{width:414px;height:704px;transform:scale(1.136)}
    </style></head><body class="${cover ? "cover" : ""}">
    <div class="orbits">${Array.from(
      { length: 9 },
      (_, i) => `<i style="inset:${i * 43}px"></i>`,
    ).join("")}</div>
    <header><img src="../assets/icon.png" alt=""><div>Bot Hub <span>for Orca</span></div>
      ${cover ? `<small>${credit}</small>` : ""}</header>
    ${
      cover
        ? ""
        : `<article><div class="index">0${index} / 03</div><h1>${title}</h1><p>${description}</p></article>
      <footer>${credit}</footer>`
    }
    <main>${cards.map((k) => frame(k, dark && k === "inbox", lang)).join("")}</main>
    <script>
    onload = () => {
      const frames = [...document.querySelectorAll("iframe")];
      const ready = frames.every(f => {
        const d = f.contentDocument;
        return d.body.dataset.ready && d.documentElement.lang === document.documentElement.lang &&
          d.querySelector(".thread,.tree-row,.stage") &&
          d.querySelector("#ctxmenu").hidden === ${!(dark && view === "inbox")} &&
          [...d.images].every(img => img.naturalWidth > 0) &&
          d.documentElement.scrollWidth === d.documentElement.clientWidth &&
          d.documentElement.scrollHeight <= d.documentElement.clientHeight + 1;
      });
      const copy = document.querySelector("article");
      if (copy) {
        const p = copy.querySelector("p");
        const twoLines = 2 * parseFloat(getComputedStyle(p).lineHeight);
        const panelLeft = document.querySelector("main").getBoundingClientRect().left;
        if (Math.abs(p.offsetHeight - twoLines) > 1 ||
            copy.getBoundingClientRect().right >= panelLeft) {
          document.body.dataset.failure = "caption overflow";
          return;
        }
      }
      if (ready) document.body.dataset.valid = "yes";
      else document.body.dataset.failure = frames.map(f => {
        const d = f.contentDocument;
        return [d.body.dataset.ready,d.documentElement.lang,d.querySelector("#ctxmenu").hidden,
          d.querySelector(".thread,.tree-row,.stage")?.className,
          d.documentElement.scrollWidth,d.documentElement.clientWidth,
          d.documentElement.scrollHeight,d.documentElement.clientHeight,
          [...d.images].filter(img=>!img.naturalWidth).length].join("/");
      }).join(",");
    };
    </script></body></html>`;
}

function verify(bytes, limit) {
  assert.ok(bytes.length <= limit);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
  // A single lossy VP8 chunk leaves no room for animation, EXIF, ICC or XMP.
  assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8 ");
  const size = bytes.readUInt32LE(16);
  assert.equal(bytes.length, 20 + size + (size % 2));
  assert.equal(bytes.readUInt16LE(26) & 0x3fff, 1600);
  assert.equal(bytes.readUInt16LE(28) & 0x3fff, 1000);
}

function generate(lang) {
  const dir = lang === "en" ? "docs" : "docs/zh-CN";
  mkdirSync(new URL(`${dir}/screenshots/`, root), { recursive: true });
  let total = 0;
  for (const view of ["cover", ...viewNames]) {
    for (const dark of view === "cover" ? [false] : [false, true]) {
      const path =
        view === "cover"
          ? `${dir}/cover.webp`
          : `${dir}/screenshots/${view}-${dark ? "dark" : "light"}.webp`;
      const file = join(tmp, "page.html"),
        png = join(tmp, "page.png"),
        webp = join(tmp, "page.webp");
      writeFileSync(file, page(view, dark, lang));
      const args = [
        "--headless",
        "--hide-scrollbars",
        "--disable-background-networking",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        "--user-data-dir=" + tmp,
        "--window-size=1600,1000",
        "--force-device-scale-factor=1",
        "--virtual-time-budget=1700",
        ...(dark ? ["--force-dark-mode"] : []),
        pathToFileURL(file).href,
      ];
      const options = {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 8e6,
        stdio: ["ignore", "pipe", "pipe"],
      };
      const html = execFileSync(chrome, ["--dump-dom", ...args], options);
      if (!html.includes('data-valid="yes"'))
        throw Error(
          path +
            " render incomplete " +
            html.match(/data-failure="[^"]*"/)?.[0],
        );
      execFileSync(chrome, ["--screenshot=" + png, ...args], options);
      execFileSync(
        "cwebp",
        [
          "-quiet",
          "-metadata",
          "none",
          "-sharp_yuv",
          "-q",
          view === "cover" ? "99" : "98",
          png,
          "-o",
          webp,
        ],
        options,
      );
      const bytes = readFileSync(webp);
      verify(bytes, (view === "cover" ? 1024 : 1536) * 1024);
      writeFileSync(fileURLToPath(new URL(path, root)), bytes);
      console.log(path, "1600 × 1000", bytes.length, "bytes");
      total += bytes.length;
    }
  }
  return total;
}

try {
  let total = 0;
  for (const lang of locale === "all" ? ["en", "zh-CN"] : [locale])
    total += generate(lang);
  assert.ok(total <= 8 * 1024 * 1024);
  console.log("Total", total, "bytes");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
