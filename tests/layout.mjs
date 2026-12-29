import { messages } from "../src/i18n.mjs";
// Offline regression. Run the real panel in isolated headless Chrome, without a CDP port.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { publicBucket, sessionSummary, labels } from "../src/model.mjs";

function exercise() {
  const hosts = [
    {
      env: "local",
      names: ["Bot A", "Bot B", "Pulse", "Orion", "Comet", "Luna"],
    },
    { env: "node-a", names: ["Bot C", "Bot D", "Bot E", "Bot F"] },
  ].map((h) => ({ ...h, online: true, at: 1798000000000 }));
  const bots = hosts.flatMap((h) =>
    h.names.map((name) => ({
      env: h.env,
      id: name,
      key: name,
      name,
      home: true,
      isBot: true,
      title: "Home",
      bucket: "idle",
      updated: 1,
    })),
  );
  const projects = Array.from({ length: 36 }, (_, i) => ({
    key: "p" + i,
    id: "p" + i,
    env: "local",
    name: "project " + i,
    project: "project " + i,
    title: "native chat " + i,
    bucket: "working",
    updated: 100 - i,
  }));
  function push(round) {
    const rows = [...bots, ...projects].map((r, i) => ({
      ...r,
      updated: round % 2 ? i : 100 - i,
      bucket:
        i < 10
          ? i === 3 && round % 2
            ? "needs_you"
            : "idle"
          : round % 2
            ? ["idle", "review", "viewed", "interrupted"][i % 4]
            : "working",
    }));
    const next = hosts.map((h) => ({
      ...h,
      at: h.at + 1000 * round,
      avatars:
        round % 2
          ? {
              Pulse:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            }
          : {},
    }));
    rows.push({
      ...bots[0],
      home: false,
      key: "child",
      id: "child",
      title: "child",
    });
    render({
      hosts: next,
      ...sessionSummary(round % 2 ? rows.reverse() : rows),
    });
  }
  const box = (el) => el.getBoundingClientRect();
  const rect = (el) => {
    const { x, y, width, height } = box(el);
    return [x, y, width, height];
  };
  const delta = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const nav = document.querySelectorAll("nav button");
  if (
    mode !== 3 ||
    !nav[0].classList.contains("on") ||
    [...nav].map((b) => b.textContent).join() !==
      [ui.inbox, ui.sessions, ui.courtyard].join()
  )
    throw Error("wrong starting tab");
  nav[1].click();
  push(0);
  const project = document.querySelector(".repo");
  project.focus({ preventScroll: true });
  window.scrollTo(0, 155);
  const scroll = window.scrollY;
  const header = rect(document.querySelector("header"));
  const positions = () =>
    new Map(
      [
        ...document.querySelectorAll(
          ".tree-row .bot-link, .tree .repo, .tree .leaf, #summary button",
        ),
      ].map((el) => [
        el.dataset.key || el.dataset.branch || el.dataset.treeStatus,
        { node: el, at: rect(el) },
      ]),
    );
  const initial = positions();
  const result = {
    width: innerWidth,
    theme: matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
    height: header[3],
    rounds: 20,
    headerShift: 0,
    listShift: 0,
    buttonShift: 0,
    overflow: 0,
    scrollShift: 0,
    lostFocus: 0,
    replaced: 0,
    tabShift: 0,
    avatarShift: 0,
    avatarErrors: 0,
    dockErrors: 0,
    missing: 0,
    overlaps: 0,
    outside: 0,
    clipped: 0,
    stampGapError: 0,
    overlayShift: 0,
    overlayErrors: 0,
    auditErrors: 0,
    filterErrors: 0,
  };
  const summary = {
    minGap: Infinity,
    maxGap: -Infinity,
    centerOffset: 0,
    rowSpread: 0,
    labelSpread: 0,
  };
  const spread = (values) => Math.max(...values) - Math.min(...values);
  function checkSummary() {
    const strip = box(document.querySelector("#summary"));
    const items = document.querySelectorAll("#summary button");
    if (items.length !== 6) result.missing++;
    const rowY = [],
      labelY = [];
    const column = strip.width / 6;
    items.forEach((button, i) => {
      const cell = box(button);
      const dot = box(button.querySelector(".signal"));
      const value = box(button.querySelector("strong"));
      const label = box(button.querySelector(".caption"));
      const gap = value.left - dot.right;
      const center = (dot.left + value.right) / 2;
      const labelCenter = (label.left + label.right) / 2;
      summary.minGap = Math.min(summary.minGap, gap);
      summary.maxGap = Math.max(summary.maxGap, gap);
      summary.centerOffset = Math.max(
        summary.centerOffset,
        Math.abs(center - labelCenter),
      );
      rowY.push(dot.y + dot.height / 2, value.y + value.height / 2);
      labelY.push(label.y + label.height / 2);
      if (
        Math.abs(cell.width - column) > 0.05 ||
        Math.abs(labelCenter - (strip.left + (i + 0.5) * column)) > 1
      )
        result.outside++;
      if (label.width > cell.width + 0.1 || label.height > 16) result.clipped++;
      if (
        !dot.width ||
        !value.width ||
        !label.width ||
        value.bottom > label.top + 1 ||
        button.scrollWidth > button.clientWidth ||
        button.scrollHeight > button.clientHeight
      )
        result.clipped++;
    });
    summary.rowSpread = Math.max(summary.rowSpread, spread(rowY));
    summary.labelSpread = Math.max(summary.labelSpread, spread(labelY));
  }
  for (let round = 1; round <= result.rounds; round++) {
    push(round);
    checkSummary();
    result.headerShift = Math.max(
      result.headerShift,
      delta(header, rect(document.querySelector("header"))),
    );
    result.overflow = Math.max(
      result.overflow,
      document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    result.scrollShift = Math.max(
      result.scrollShift,
      Math.abs(window.scrollY - scroll),
    );
    if (document.activeElement !== project) result.lostFocus++;
    const current = positions();
    for (const [key, { node, at }] of initial) {
      const next = current.get(key);
      if (next?.node !== node) result.replaced++;
      if (!next) continue;
      const field = node.dataset.treeStatus ? "buttonShift" : "listShift";
      result[field] = Math.max(result[field], delta(at, next.at));
    }
  }
  window.scrollTo(0, 0);
  const controls = () =>
    Array.from(
      document.querySelectorAll(
        "header, nav, nav button, #live, #stamp, #refresh, #scope, #scope > *, #summary, #summary button",
      ),
    );
  const origin = controls().map((node) => ({ node, at: rect(node) }));
  const buttons = document.querySelectorAll("nav button");
  const checkTab = (tab) => {
    // Counts can change on refresh, but switching views must not move their contents.
    const parts = document.querySelectorAll(
      "#summary .signal, #summary strong, #summary .caption",
    );
    const before = Array.from(parts, rect);
    buttons[tab].click();
    checkSummary();
    parts.forEach((el, i) => {
      result.tabShift = Math.max(result.tabShift, delta(before[i], rect(el)));
    });
    const current = controls();
    const [stampX, , stampWidth] = rect(document.querySelector("#stamp"));
    const gap =
      rect(document.querySelector("#refresh"))[0] - stampX - stampWidth;
    result.stampGapError = Math.max(result.stampGapError, Math.abs(gap - 4));
    if (
      document.querySelectorAll("header > .row:first-child button").length !==
        1 ||
      [...buttons].some(
        (b) =>
          b.scrollWidth > b.clientWidth ||
          b.scrollHeight > b.clientHeight ||
          getComputedStyle(b).whiteSpace !== "nowrap",
      )
    )
      result.missing++;
    if (
      !buttons[tab].classList.contains("on") ||
      current.length !== origin.length
    )
      result.missing++;
    origin.forEach(({ node, at }, i) => {
      if (node !== current[i]) result.replaced++;
      result.tabShift = Math.max(result.tabShift, delta(at, rect(node)));
    });
    result.overflow = Math.max(
      result.overflow,
      document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    if (tab === 1) {
      const all = [...document.querySelectorAll(".tree-row")];
      if (
        all.length !== 10 ||
        !document.querySelector("button.disclose") ||
        !document.querySelector("span.disclose")
      )
        result.missing++;
      for (const selector of [".t-ava", ".tree-label", ".disclose"]) {
        const x = all.map((r) => rect(r.querySelector(selector))[0]);
        if (selector !== ".disclose") {
          const peers = [...document.querySelectorAll(".tree section > .repo " + selector)];
          if (!peers.length) result.missing++;
          x.push(...peers.map(el => box(el).left));
        }
        result.avatarShift = Math.max(
          result.avatarShift,
          Math.max(...x) - Math.min(...x),
        );
      }
    } else if (tab === 0) {
      if (
        document.querySelectorAll(".inbox-top > .thread").length !== 2 ||
        !document.querySelector(".inbox-dock .working .thread") ||
        !document.querySelector(".inbox-dock .settled > button")
      )
        result.missing++;
    } else if (!document.querySelector(".stage")) result.missing++;
  };
  for (let round = 0; round < 5; round++) {
    const few = [
      ...bots,
      {
        ...bots[0],
        home: false,
        key: "child",
        id: "child",
        title: "child",
        bucket: "review",
      },
      { ...projects[0], bucket: "needs_you" },
      { ...projects[1], bucket: "working", delegatedFrom: bots[0].name },
    ];
    render({ hosts, ...sessionSummary(round % 2 ? few.reverse() : few) });
    for (const tab of [1, 0, 2, 0, 1]) checkTab(tab);
  }
  for (const button of document.querySelectorAll("#summary button")) {
    button.querySelector("strong").click();
    if (!button.classList.contains("on")) result.missing++;
    checkSummary();
    button.querySelector(".signal").click();
    if (button.classList.contains("on")) result.missing++;
  }
  // Right-click at the lower right, including a filtered tree without its Home row.
  const child = {
    ...bots[0],
    key: "child",
    id: "child",
    title: "child",
    home: false,
    lastActivityAt: 1,
    bucket: "review",
    path: "/path",
    branch: "main",
    reply: "reply",
  };
  render({ hosts, ...sessionSummary([...bots, child]) });
  function context(target) {
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: innerWidth - 1,
        clientY: innerHeight - 1,
      }),
    );
  }
  function overlays(target, group) {
    const baseline = [
      ...controls(),
      document.querySelector("main"),
      target,
    ].map((node) => [node, rect(node)]);
    function check(selector) {
      const el = document.querySelector(selector);
      const { left, top, right, bottom, height } = box(el);
      if (
        !height ||
        left < 0 ||
        top < 0 ||
        right > document.documentElement.clientWidth ||
        bottom > innerHeight ||
        el.scrollWidth > el.clientWidth
      )
        result.overlayErrors++;
      for (const [node, before] of baseline)
        result.overlayShift = Math.max(
          result.overlayShift,
          delta(before, rect(node)),
        );
    }
    const menu = document.querySelector("#ctxmenu");
    context(target);
    check("#ctxmenu");
    const options = menu.querySelectorAll("button:enabled");
    if (document.activeElement !== options[0]) result.overlayErrors++;
    for (const [key, index] of [
      ["ArrowDown", 1],
      ["ArrowUp", 0],
      ["ArrowUp", options.length - 1],
    ])
      if (options.length > 1) {
        menu.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key }),
        );
        if (document.activeElement !== options[index]) result.overlayErrors++;
      }
    if (
      !!menu.querySelector('[data-ctx="close"]') === group ||
      !!menu.querySelector('[data-ctx="cleanup7"]') !== group
    )
      result.overlayErrors++;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    if (!menu.hidden || document.activeElement !== target)
      result.overlayErrors++;
    context(target);
    document.body.click();
    if (!menu.hidden) result.overlayErrors++;
    if (group) {
      context(target);
      menu.querySelector('[data-ctx="cleanup3"]').click();
      check("#cleanup");
      if (getComputedStyle(document.documentElement).overflowY !== "hidden")
        result.overlayErrors++;
      if (
        result.theme === "dark" &&
        getComputedStyle(document.querySelector("#cleanup"), "::backdrop")
          .backgroundColor !== "rgba(0, 0, 0, 0.62)"
      )
        result.overlayErrors++;
      if (
        !document
          .querySelector("#cleanup-title")
          .textContent.includes(
            lang === "en" ? "older than 3 days" : "1 条 3 天前",
          )
      )
        result.overlayErrors++;
      document.querySelector("#cancel-cleanup").click();
      if (document.querySelector("#cleanup").open) result.overlayErrors++;
    }
    toast(
      closeSummary({
        closedCount: 8,
        skippedCount: 1,
        skippedReasons: [ui.openItems],
      }),
    );
    check("#toast");
    if (box(document.querySelector("#toast")).top !== 122)
      result.overlayErrors++;
    document.querySelector("#toast").hidden = true;
  }
  overlays(document.querySelector(".bot-link"), true);
  document.querySelector("button.disclose").click();
  overlays(document.querySelector(".leaf"), false);
  document.querySelector('[data-tree-status="review"]').click();
  overlays(document.querySelector(".bot-link"), true);
  // Make the filtered tree change twice, forcing the real keyed DOM diff.
  const mainLink = document.querySelector(".bot-link"),
    disclosure = document.querySelector(".disclose");
  for (let count = 2; count <= 3; count++) {
    const list = Array.from({ length: count }, (_, i) => ({
      ...child,
      key: "test" + i,
      title: "极长的支线标题".repeat(60),
    }));
    render({ hosts, ...sessionSummary([...bots, ...list]) });
    const leaf = document.querySelector(".leaf .tree-label");
    if (
      document.querySelector(".bot-link") !== mainLink ||
      document.querySelector(".disclose") !== disclosure ||
      box(mainLink).width < 150 ||
      box(disclosure).width !== 23 ||
      box(leaf).height > 34 ||
      !["flex-start", "flow-start"].includes(
        getComputedStyle(leaf.parentElement).alignItems,
      ) ||
      getComputedStyle(leaf.nextElementSibling).maxWidth !== "64px"
    )
      result.auditErrors++;
  }
  document.querySelector('[data-tree-status="review"]').click();
  const multi = ["working", "needs_you", "interrupted", "review"].flatMap(
    (bucket) =>
      Array.from({ length: 11 }, (_, i) => ({
        ...child,
        key: bucket + i,
        bucket,
      })),
  );
  render({
    hosts,
    ...sessionSummary([
      { ...bots[0], name: "非常长的测试机器人名称" },
      ...multi.map((r) => ({ ...r, name: "非常长的测试机器人名称" })),
    ]),
  });
  const label = document.querySelector(".bot-link .tree-label");
  if (
    innerWidth <= 340 &&
    (box(label).width < 52 ||
      box(document.querySelector("#find")).width < 70 ||
      box(document.querySelector(".bot-link .hint")).width !== 0 ||
      document.documentElement.scrollWidth >
        document.documentElement.clientWidth)
  )
    result.auditErrors++;
  for (const button of document.querySelectorAll("#summary button")) {
    button.click();
    if (!getComputedStyle(button).boxShadow.includes("inset"))
      result.auditErrors++;
    button.click();
  }
  const find = document.querySelector("#find");
  find.dispatchEvent(new CompositionEvent("compositionstart"));
  find.value = "不存在";
  find.dispatchEvent(new InputEvent("input", { isComposing: true }));
  render({ hosts, ...sessionSummary([child]) });
  if (!document.querySelector(".bot-link")) result.auditErrors++;
  find.dispatchEvent(new CompositionEvent("compositionend"));
  if (!document.querySelector(".tree .empty")) result.auditErrors++;
  find.value = "";
  find.dispatchEvent(new Event("input"));
  render({ hosts, ...sessionSummary([...bots, child]) });
  buttons[0].click();
  overlays(document.querySelector(".thread"), false);
  const focusRow = document.querySelector(".thread");
  let clicks = 0;
  focusRow.addEventListener("click", (e) => {
    e.stopPropagation();
    clicks++;
  });
  for (const key of ["Enter", " "])
    focusRow.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
  focusRow
    .querySelector("button")
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  if (focusRow.tabIndex !== 0 || clicks !== 2) result.auditErrors++;
  const question = {
    ...child, bucket: "needs_you", reply: "Old answer",
    input: { count: 3, text: "Review draft? ".repeat(20) },
  };
  render({ hosts, ...sessionSummary([question]) });
  const questionRow = document.querySelector(".inbox-top .thread");
  if (!questionRow?.textContent.includes(ui.multipleInputs.replace("{n}", "3")) ||
      !questionRow.textContent.includes("Review draft?") ||
      questionRow.textContent.includes("Old answer") ||
      questionRow.querySelector('[data-action="settle"],[data-action="later"]') ||
      questionRow.scrollWidth > questionRow.clientWidth) result.auditErrors++;
  context(questionRow);
  if (document.querySelector('#ctxmenu [data-ctx="settle"],#ctxmenu .ctx-snooze'))
    result.overlayErrors++;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  const summaryBeforeItems = document.querySelector("#summary").textContent;
  const childItems = ["planned", "waiting", "in_progress", "needs_you"].map((status, i) =>
    ({ status, number: 1000 + i, title: "Example long title ".repeat(12) }));
  const quietChat = { ...child, openItems: childItems.slice(0, 3) };
  const withRequest = { ...question, openItems: childItems.slice(3) };
  const renderBranches = row => render({ hosts, ...sessionSummary([
    { ...bots[0], openItems: childItems.slice(0, 3) }, row,
    { ...child, key: "plain", title: "No items" },
    { ...projects[0], worktree: "Feature", workspaceId: "feature" },
  ]) });
  renderBranches(withRequest);
  const withHome = document.querySelector("#summary").textContent;
  if (withHome === summaryBeforeItems || document.querySelector(".item-link")) result.auditErrors++;
  buttons[1].click();
  const expanded = () => document.querySelectorAll(".item-link");
  const toggles = document.querySelectorAll(".chat-line .item-toggle");
  const chats = [...document.querySelectorAll(".chat-line")];
  const worktree = document.querySelector(".tree .branch > .repo");
  if (toggles.length !== 2 || chats.length !== 3 || expanded().length !== 4 ||
      document.querySelector(".item-count") || !worktree ||
      [...toggles].some(t => t.getAttribute("aria-expanded") !== "true" || t.textContent ||
        t.nextElementSibling?.classList.contains("leaf") !== true)) result.auditErrors++;
  // Each guide starts at the center of its parent arrow on both sides of the tree.
  const center = el => box(el).left + box(el).width / 2;
  for (const parents of [
    [document.querySelector(".tree-row"), document.querySelector(".tree section > .repo")],
    [worktree, ...chats.filter(line => line.querySelector(".item-toggle"))],
  ]) {
    const arrows = parents.map(p => p.querySelector(".chev"));
    if (spread(arrows.map(center)) > .01) result.auditErrors++;
    for (const [i, parent] of parents.entries()) {
      const guide = parent.nextElementSibling;
      const arrow = arrows[i];
      if (!guide.classList.contains("branch") ||
          Math.abs(center(arrow) - box(guide).left - .5) > .01 ||
          Math.abs(box(guide).top - box(parent).bottom) > .01 ||
          box(arrow).width !== 12 || box(arrow).height !== 12) result.auditErrors++;
    }
  }
  for (const selector of [".leaf .signal", ".leaf .tree-label"])
    if (spread(chats.map(line => box(line.querySelector(selector)).left)) > .01) result.auditErrors++;
  if (box(worktree.querySelector(".tree-label")).left !== box(chats[0].querySelector(".signal")).left)
    result.auditErrors++;
  context(toggles[1]);
  if (document.querySelector("#ctxmenu").hidden || ctxRow?.key !== question.key)
    result.overlayErrors++;
  closeCtx();
  context(expanded()[0]);
  if (!document.querySelector("#ctxmenu").hidden) result.overlayErrors++;
  if (document.querySelectorAll(".tree [data-key]").length !== 4 ||
      document.querySelector("#summary").textContent !== withHome) result.auditErrors++;
  for (const item of expanded()) {
    const parent = item.parentNode.previousElementSibling.querySelector(".leaf");
    const status = item.querySelector(".item-status");
    const number = item.querySelector(".item-num");
    if (box(number).left !== box(worktree.nextElementSibling.querySelector(".signal")).left ||
        number.scrollWidth > number.clientWidth || getComputedStyle(item).fontSize !== "11px")
      result.auditErrors++;
    if (box(number).left <= box(parent).left || item.scrollWidth > item.clientWidth ||
        box(item).right > innerWidth || box(item.querySelector(".tree-label")).width < 20 ||
        status.scrollWidth > status.clientWidth || item.dataset.parent !== parent.dataset.key ||
        !item.title.includes(status.textContent)) result.auditErrors++;
  }
  // A manual fold survives refreshes and changes of urgency. Siblings stay open.
  toggles[1].click();
  for (const row of [quietChat, withRequest]) {
    renderBranches(row);
    if (expanded().length !== 3 || toggles[1].getAttribute("aria-expanded") !== "false" ||
        !toggles[1].isConnected) result.auditErrors++;
  }
  toggles[1].click();
  renderBranches(withRequest);
  if (expanded().length !== 4 || toggles[1].getAttribute("aria-expanded") !== "true")
    result.auditErrors++;
  buttons[2].click();
  if (expanded().length || document.querySelector("#summary").textContent !== withHome)
    result.auditErrors++;
  buttons[0].click();
  const picture = "data:image/png;base64," + "AAAA".repeat(40000);
  const portraits = [
    {
      ...hosts[0],
      avatars: { "Bot A": picture },
      avatarHashes: { "Bot A": "big" },
    },
  ];
  const hundred = Array.from({ length: 100 }, (_, i) => ({
    ...child,
    key: "child" + i,
  }));
  render({ hosts: portraits, ...sessionSummary(hundred) });
  if (!document.querySelector("#machines").hidden) result.auditErrors++;
  const singleHostWidth = box(find).width;
  const imgs = [...document.querySelectorAll(".thread img")];
  if (
    imgs.length !== 100 ||
    !imgs[0].src.startsWith("blob:") ||
    new Set(imgs.map((img) => img.src)).size !== 1 ||
    document.querySelector("main").innerHTML.length > 250000
  )
    result.auditErrors++;
  imgs[0].dispatchEvent(new Event("error"));
  if (!imgs[0].src.endsWith("bot.svg")) result.auditErrors++;
  render({ hosts, ...sessionSummary([projects[0]]) });
  if (avatarCache.has("big") || box(find).width >= singleHostWidth)
    result.auditErrors++;
  document.querySelector('[data-tree-status="working"]').click();
  if (
    document.querySelector("main .zero") ||
    !document.querySelector(".inbox-dock.flat") ||
    box(document.querySelector(".shelf")).top > 140
  )
    result.auditErrors++;
  document.querySelector('[data-tree-status="working"]').click();
  // Persistent machine and scope changes keep all bottom shelves docked.
  render({ hosts, ...sessionSummary([
    projects[0], { ...projects[1], bucket: "idle" },
    { ...bots[6], bucket: "working" },
    { ...projects[2], bucket: "idle", snoozedUntil: Date.now() + 3600000 },
  ]) });
  for (const filter of ["device", "kind", "search"]) {
    if (filter === "device") {
      const machines = document.querySelector("#machines");
      machines.value = "local";
      machines.dispatchEvent(new Event("change"));
    } else if (filter === "kind")
      document.querySelector('[data-scope="project"]').click();
    else {
      find.value = "native";
      find.dispatchEvent(new Event("input"));
    }
    const shelf = document.querySelector(".inbox-dock .shelf");
    const zero = document.querySelector("main .zero");
    const flat = document.querySelector(".inbox-dock.flat");
    if (filter === "search") {
      if (!shelf || box(shelf).top > 140 || zero || !flat) result.dockErrors++;
    } else if (flat || !zero || !shelf || box(shelf).top - box(zero).bottom < 80 ||
        Math.abs(innerHeight - box(document.querySelector(".settled")).bottom - 8) > 1 ||
        !shelf.firstElementChild.textContent.endsWith(ui.running + " · 1") ||
        document.querySelector(".settled .thread")) result.dockErrors++;
    env = find.value = "";
    scope = "all";
    render();
  }
  const active = [
    { ...bots[0], bucket: "review", pinned: true, pinnedAt: 1 },
    { ...bots[1], bucket: "needs_you" },
  ];
  const later = { ...bots[2], snoozedUntil: Date.now() + 3600000 };
  // Exercise the real status click and keyed DOM updates with all three
  // placements of running work, including a snoozed pin on a narrow screen.
  const background = { ...projects[2], pinned: true, started: Date.now() - 420000,
    snoozedUntil: later.snoozedUntil };
  render({ hosts, ...sessionSummary([
    projects[0], { ...projects[1], pinned: true }, background, later, active[1],
  ]) });
  const workingTile = document.querySelector('[data-tree-status="working"]');
  workingTile.click();
  const deferred = document.querySelector(".later .thread.working");
  if (
    workingTile.querySelector("strong").textContent !== "3" ||
    document.querySelectorAll(".thread").length !== 3 ||
    !document.querySelector(".inbox-top .thread.working .t-pin") ||
    !document.querySelector(".shelf.working .thread.working") ||
    !deferred?.querySelector('[data-action="wake"]') ||
    document.querySelector('[data-action="settle"]') ||
    deferred.scrollWidth > deferred.clientWidth ||
    box(deferred.querySelector(".t-status.snoozed")).top >=
      box(deferred.querySelector(".t-status.working")).bottom ||
    !deferred.querySelector(".t-status.snoozed").textContent.includes("60")
  )
    result.dockErrors++;
  workingTile.click();
  const dock = { working: projects[0], later, settled: bots[3] };
  const root = document.scrollingElement;
  function checkInbox(top, keys, extra = []) {
    const bottom = keys.map((key) => dock[key]);
    bottom.push(...extra);
    render({ hosts, ...sessionSummary([...top, ...bottom]) });
    window.scrollTo(0, 0);
    const first = document.querySelector(".inbox-top");
    const shelves = [...document.querySelectorAll(".inbox-dock > .shelf")];
    if (
      shelves.map((el) => el.dataset.node).join() !== keys.join() ||
      first.querySelector("button[data-fold]") ||
      first.querySelectorAll(".thread").length !== top.length ||
      !!first.querySelector(".zero") !== !top.length ||
      box(first).top - header[3] > 10 ||
      (top.length && first.querySelector(".thread").dataset.key !== bots[0].key)
    )
      result.dockErrors++;
    const rows = [
      ...document.querySelectorAll(
        "main .thread, .inbox-top .zero, .shelf > button",
      ),
    ];
    if (
      rows.filter((el) => el.matches(".thread")).length !==
      top.length + bottom.length - Number(keys.includes("settled"))
    )
      result.missing++;
    let end = header[3];
    for (const row of rows) {
      const bounds = box(row);
      if (bounds.top < end) result.overlaps++;
      if (
        bounds.height <= 0 ||
        bounds.left < 0 ||
        bounds.right > root.clientWidth ||
        row.scrollWidth > row.clientWidth ||
        row.scrollHeight > row.clientHeight + 1
      )
        result.clipped++;
      end = bounds.bottom;
    }
    const gap = box(shelves[0]).top - box(first).bottom;
    for (let i = 1; i < shelves.length; i++) {
      const between =
        box(shelves[i].firstElementChild).top - box(shelves[i - 1]).bottom;
      if (between < 1 || between > 12) result.dockErrors++;
    }
    if (extra.length) {
      if (gap < 12 || gap > 13 || end <= innerHeight) result.dockErrors++;
      window.scrollTo(0, root.scrollHeight);
      if (
        scrollY <= 0 ||
        delta(header, rect(document.querySelector("header"))) ||
        Math.abs(box(rows.at(-1)).bottom + scrollY - end) > 1
      )
        result.dockErrors++;
    } else if (gap < 80 || root.scrollHeight !== root.clientHeight) {
      result.dockErrors++;
    }
    if (Math.abs(innerHeight - box(rows.at(-1)).bottom - 8) > 1)
      result.dockErrors++;
    result.overflow = Math.max(
      result.overflow,
      root.scrollWidth - root.clientWidth,
    );
    window.scrollTo(0, 0);
  }
  // Every non-empty subset must dock, with and without active rows.
  for (let mask = 1; mask < 8; mask++) {
    const keys = Object.keys(dock).filter((_, i) => mask & (1 << i));
    checkInbox(active, keys);
    checkInbox([], keys);
  }
  // Folding and expanding a shelf must redistribute the space immediately.
  for (const key of Object.keys(dock)) {
    for (let click = 0; click < 2; click++) {
      document.querySelector(`[data-fold="${key}"]`).click();
      const shelf = document.querySelector(".shelf." + key);
      const expanded = key === "settled" ? !click : !!click;
      if (
        shelf.firstElementChild.getAttribute("aria-expanded") !==
          String(expanded) ||
        !!shelf.querySelector(".thread") !== expanded ||
        root.scrollHeight !== root.clientHeight ||
        Math.abs(
          box(document.querySelector(".shelf:last-child")).bottom -
            innerHeight +
            8,
        ) > 1
      )
        result.dockErrors++;
    }
  }
  checkInbox(active, Object.keys(dock), projects.slice(1));
  const reviews = projects.map((r) => ({
    ...r,
    key: "done-" + r.key,
    bucket: "review",
  }));
  checkInbox([...active, ...reviews], Object.keys(dock), projects.slice(1));
  const pinned = document.querySelector(".thread:has(.t-pin)");
  if (
    !pinned ||
    Math.abs(
      box(pinned.querySelector(".t-title strong")).left -
        box(pinned.querySelector(".t-sub small")).left,
    ) > 0.1
  )
    result.auditErrors++;
  const touch = [...document.styleSheets[0].cssRules].find(
    (rule) => rule.conditionText === "(hover: none)",
  );
  if (!touch) result.auditErrors++;
  else {
    touch.media.mediaText = "all";
    if (getComputedStyle(pinned.querySelector(".quick")).display !== "flex")
      result.auditErrors++;
    touch.media.mediaText = "(hover: none)";
  }
  // Independent bounds from the photos, in percent of the uncropped 2:3 stage.
  const floors = {
    pavilion: [11, 41, 16, 26],
    terrace: [59, 89, 20, 26],
    plaza: [16, 84, 31, 62],
    lawn: [16, 84, 69, 90],
  };
  const checkGarden = () => {
    const stage = document.querySelector(".stage");
    const theme = matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
    if (
      !getComputedStyle(stage).backgroundImage.includes(
        "bg-courtyard-" + theme + ".jpg",
      )
    )
      result.missing++;
    const [x, y, w, h] = rect(stage);
    if (!w || Math.abs(h - 1.5 * w) > 0.05) result.missing++;
    const boxes = [];
    function record(el, [left, right, top, bottom]) {
      const [a, b, width, height] = rect(el);
      if (width <= 0 || height <= 0) result.missing++;
      const end = a + width,
        base = b + height;
      const outside = Math.max(
        x + (w * left) / 100 - a,
        end - x - (w * right) / 100,
        y + (h * top) / 100 - b,
        base - y - (h * bottom) / 100,
      );
      // Blink rounds fractional grid coordinates to 1/64 CSS pixel.
      if (outside > 0.05) result.outside++;
      for (const [l, t, r, d] of boxes)
        if (a < r && end > l && b < d && base > t) result.overlaps++;
      boxes.push([a, b, end, base]);
    }
    for (const sign of stage.querySelectorAll(".sign,.actions button"))
      record(sign, [0, 100, 0, 100]);
    if (stage.querySelectorAll(".sign").length !== 4) result.missing++;
    for (const [zone, bounds] of Object.entries(floors)) {
      const pawns = stage.querySelectorAll(".zone." + zone + " .pawn");
      const total = Number(
        stage.querySelector(".sign." + zone + " b").textContent,
      );
      if (total && !pawns.length) result.missing++;
      for (const pawn of pawns) {
        for (const selector of [".figure > :first-child", ".tag"])
          record(pawn.querySelector(selector), bounds);
        const label = pawn.querySelector(".tag span");
        const tag = box(label.parentElement);
        const line = box(label);
        const font = parseFloat(getComputedStyle(label).fontSize);
        // Even a crowded nameplate must leave vertical space for CJK glyphs.
        if (line.height < 1.35 * font ||
            Math.min(line.top - tag.top, tag.bottom - line.bottom) < 1.5 ||
            label.scrollHeight > label.clientHeight + 1)
          result.clipped++;
        for (const el of pawn.querySelectorAll(".tick,small"))
          if (el.getBoundingClientRect().width) record(el, bounds);
      }
    }
  };
  buttons[2].click();
  // Synthetic sheets with different crop positions exercise the real panel
  // at both sides of the physical-pixel threshold. No app assets are used.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#c39167";
  ctx.fillRect(0, 0, 64, 64);
  const bitmap = canvas.toDataURL();
  const dressed = bots.slice(0, 2).map((bot, i) => ({
    ...bot, bucket: i ? "viewed" : "review",
  }));
  const tiles = [{
    ...hosts[0],
    avatarHashes: { "Bot A": "face", "Bot B": "emoji" },
  }];
  cachePortrait("face", {
    color: "#101010", url: bitmap, rim: bitmap,
    small: { image: "small", sheet: [64, 64], faceRect: [0, 0, 32, 32],
      at: [32, 16, 64, 48], rect: [16, 32, 16, 16] },
    large: { image: "large", sheet: [64, 64], faceRect: [0, 0, 32, 32],
      at: [32, 16, 64, 48], rect: [32, 32, 32, 24] },
  });
  cachePortrait("emoji", { color: "#111111", dark: true, emoji: "🌱" });
  for (const key of ["small", "large"]) sheetCache.set(key, asBlob(bitmap));
  render({ hosts: tiles, ...sessionSummary(dressed) });
  for (const tab of [0, 1, 2]) {
    buttons[tab].click();
    if (tab === 2) checkGarden();
    const tile = document.querySelector(".portrait:has(.base)");
    const glyph = document.querySelector(".portrait.edge .glyph");
    if (!tile || !glyph || glyph.textContent !== "🌱") throw Error("avatar missing on tab " + tab);
    const [x, y, w, h] = rect(tile);
    if (w <= 0 || w !== h || !tile.querySelector(".rim-layer") ||
        getComputedStyle(tile).overflow !== "hidden" ||
        getComputedStyle(tile.querySelector(".base")).visibility !== "hidden" ||
        delta(rect(tile.querySelector(".face")), [x, y, w, h]) > 0.05 ||
        box(glyph).height > box(glyph.parentElement).height + 1 ||
        document.documentElement.scrollWidth > document.documentElement.clientWidth)
      result.avatarErrors++;
    for (const pixels of [96, 97]) {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: pixels / w });
      paintOutfits();
      const outfit = tile.querySelector(".outfit");
      const image = outfit.querySelector("img");
      const expected = pixels > 96 ? "large" : "small";
      if (image.src !== sheetCache.get(expected) ||
          getComputedStyle(outfit).overflow !== "hidden" ||
          delta(rect(outfit), [x + w / 4, y + h / 8, w / 2, h * 3 / 8]) > 0.05 ||
          Math.abs(box(image).width - w * (pixels > 96 ? 1 : 2)) > 0.1)
        result.avatarErrors++;
    }
    delete window.devicePixelRatio;
  }
  // A default Bot, upload, dressed portrait, emoji and project share one silhouette.
  tiles[0].avatarHashes.Orion = "upload";
  cachePortrait("upload", bitmap);
  render({ hosts: tiles, ...sessionSummary([
    ...bots.slice(0, 4).map(r => ({ ...r, bucket: "working" })),
    { ...projects[0], worktree: "Build", title: "Build", workspaceId: "build" },
  ]) });
  for (const tab of [0, 1, 2]) {
    buttons[tab].click();
    const frames = [...document.querySelectorAll(tab === 2 ? ".figure > :first-child" : ".t-ava")];
    if (frames.length !== 5 || !frames.some(f => f.getAttribute("src")?.endsWith("bot.svg")) ||
        !frames.some(f => f.classList.contains("project-badge")) ||
        frames.some(f => getComputedStyle(f).borderRadius !== "30%" || box(f).width !== box(f).height) ||
        // Adjacent grid tracks can differ by one Blink layout unit.
        spread(frames.map(f => box(f).width)) > 1 / 64) result.avatarErrors++;
    if (tab === 2) {
      const card = document.querySelector(".plaza .figure:has(.project-badge)");
      if (card.querySelector(".tag").textContent !== projects[0].project ||
          card.querySelector("small").textContent !== "Build") result.auditErrors++;
    }
  }
  render({ hosts, ...sessionSummary(dressed) });
  if (sheetCache.size || avatarCache.size) result.avatarErrors++;
  const roster = bots.map((r, i) => ({
    ...r,
    name: [
      "Atlas",
      "Nova",
      "Pulse",
      "Orion",
      "Comet",
      "Luna",
      "Echo",
      "Pixel",
      "彗星",
      "星河",
    ][i],
  }));
  for (const count of [6, 7, 8, 9, 10]) {
    render({ hosts, ...sessionSummary(roster.slice(0, count)) });
    checkGarden();
    if (document.querySelectorAll(".lawn .pawn").length !== count)
      result.missing++;
    for (const name of document.querySelectorAll(".lawn .tag span")) {
      const text = document.createRange();
      text.selectNodeContents(name);
      if (
        text.getBoundingClientRect().width > rect(name)[2] + 0.05 ||
        name.scrollHeight > name.clientHeight + 1
      )
        result.clipped++;
    }
  }
  // Simultaneous updates, then flood every area and exercise all paging controls.
  const crowded = [
    "needs_you",
    "interrupted",
    "review",
    "viewed",
    "working",
    "idle",
  ].flatMap((bucket, k) =>
    Array.from({ length: [1, 1, 2, 3, 13, 11][k] }, (_, i) => ({
      ...roster[i % roster.length],
      key: bucket + i,
      name: "长名字的伙伴 " + k + "-" + i,
      title: "very long title ".repeat(10),
      offline: i % 2 === 0,
      bucket,
    })),
  );
  render({ hosts, ...sessionSummary(crowded) });
  const seen = new Set();
  for (let i = 0; i < 4; i++) {
    checkGarden();
    document
      .querySelectorAll(".pawn")
      .forEach((el) => seen.add(el.dataset.key));
    for (const zone of Object.keys(floors))
      document.querySelector('[data-zone="' + zone + '"]').click();
  }
  if (seen.size !== crowded.length) result.missing++;
  for (const bucket of ["review", "viewed", "working", "idle"]) {
    render({ hosts, ...sessionSummary([{ ...roster[0], bucket }]) });
    checkGarden();
    if (
      document
        .querySelector(".pawn")
        .getAnimations({ subtree: true })
        .some((a) =>
          ["top", "left", "transform"].includes(a.transitionProperty),
        )
    )
      result.missing++;
  }
  const many = Array.from({ length: 33 }, (_, i) => ({
    ...roster[0],
    key: "many" + i,
    bucket: i % 2 ? "review" : "interrupted",
  }));
  zonePage.set("pavilion", 9);
  render({
    hosts,
    ...sessionSummary([
      ...many,
      ...crowded.filter((r) => r.bucket === "viewed"),
    ]),
  });
  checkGarden();
  const tick = document.querySelector(".tick");
  if (
    !tick ||
    tick.getAttribute("aria-label") !== ui.clear ||
    box(tick).width - 2 * parseFloat(getComputedStyle(tick, "::before").left) <
      20
  )
    result.auditErrors++;
  // Counters describe the same matching set on every tab, even when the
  // courtyard hides idle children or a selected status hides other buckets.
  const paired = { ...hosts[1], envId: "stable" };
  const sample = [...bots, projects[0], projects[1], child].map((r, i) => ({
    ...r,
    envId: r.env === "local" ? "local" : paired.envId,
    bucket: Object.keys(treeStates)[i % 6],
    title: i % 2 ? "one" : "two",
  }));
  const snapshot = { hosts: [hosts[0], paired], ...sessionSummary(sample) };
  env = treeFilter = find.value = "";
  scope = "all";
  render(snapshot);
  const machines = document.querySelector("#machines");
  const verify = (expected) => {
    for (const tab of [0, 1, 2]) {
      const before = controls().map(rect);
      buttons[tab].click();
      controls().forEach((el, i) => {
        result.tabShift = Math.max(result.tabShift, delta(rect(el), before[i]));
      });
      checkSummary();
      for (const el of document.querySelectorAll("#summary button")) {
        if (
          Number(el.querySelector("strong").textContent) !==
          expected.filter((r) => r.bucket === el.dataset.treeStatus).length
        )
          result.filterErrors++;
      }
    }
  };
  verify(sample);
  const working = document.querySelector('[data-tree-status="working"]');
  working.click();
  verify(sample);
  working.click();
  document.querySelector('[data-scope="project"]').click();
  verify(sample.filter((r) => !r.isBot));
  document.querySelector('[data-scope="bot"]').click();
  verify(sample.filter((r) => r.isBot));
  machines.value = "stable";
  machines.dispatchEvent(new Event("change"));
  const remote = sample.filter((r) => r.envId === "stable" && r.isBot);
  verify(remote);
  find.value = "one";
  find.dispatchEvent(new Event("input"));
  verify(remote.filter((r) => r.title === "one"));
  find.value = "";
  savingFilters = 0; // the layout bridge has no persistent backend
  render({ ...snapshot, filters: { scope: "bots", host: "stable" } });
  if (machines.value !== "stable" || scope !== "bot") result.filterErrors++;
  verify(remote);
  render({
    hosts: [hosts[0], { ...paired, names: [] }],
    ...sessionSummary(sample.filter((r) => r.envId === "local")),
    filters: { scope: "bots", host: "stable" },
  });
  verify([]);
  if (machines.hidden || machines.value !== "stable" || rows.length ||
      document.querySelector("#readZone, #retryZone, #clearViewed"))
    result.filterErrors++;
  render({ ...snapshot, filters: { scope: "bots", host: "stable" } });
  verify(remote);
  render({ ...snapshot, filters: { scope: "invalid", host: "gone" } });
  if (machines.value || scope !== "all") result.filterErrors++;
  verify(sample);
  const quiet = projects.slice(0, 2).map((r, i) => ({
    ...r, bucket: "idle", workspaceId: "ws" + i,
    project: i ? "B" : "A very long sample project ".repeat(5),
    projectIcon: { color: "#14746f", symbol: i ? "unknown" : "layers" },
  }));
  quiet.push({ ...quiet[0], key: "duplicate" },
    { ...quiet[1], workspaceId: "old", key: "prior", related: true },
    { ...quiet[0], workspaceId: "inactive", key: "rest", resting: true });
  for (const withBots of [false, true]) {
    render({
      hosts: [{ ...hosts[0], names: withBots ? hosts[0].names : [] }],
      filters: { host: "all", scope: withBots ? "projects" : "all" },
      ...sessionSummary(withBots ? [bots[0], ...quiet] : quiet),
    });
    checkGarden();
    const lawn = document.querySelectorAll(".lawn .figure");
    if (lawn.length !== 2 || document.querySelector(".garden-empty") ||
        !lawn[0]?.querySelector(".project-badge svg") ||
        !lawn[1]?.querySelector(".project-badge b")) result.filterErrors++;
    for (const [i, button] of lawn.entries()) {
      const label = button.querySelector(".tag span");
      const inner = label.querySelector("bdi");
      const motions = () => inner.getAnimations();
      const expected = i || matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1;
      if (motions().length || !button.title.includes(quiet[i].project) ||
          getComputedStyle(label).textOverflow !== "ellipsis") result.auditErrors++;
      for (const [enter, leave] of [["pointerover", "pointerout"], ["focusin", "focusout"]]) {
        button.dispatchEvent(new Event(enter, { bubbles: true }));
        if (motions().length !== expected) result.auditErrors++;
        if (expected) {
          const first = motions()[0];
          const frames = first.effect.getKeyframes();
          if (frames.length !== 4 || !frames[2].transform.includes("translateX(-") ||
              frames.some(f => f.textIndent)) result.auditErrors++;
          render();
          if (motions()[0] !== first) result.auditErrors++;
          // A changed width and a renamed session must both recompute travel.
          label.style.maxWidth = "22px";
          window.onresize();
          const second = motions()[0];
          if (!second || second === first) result.auditErrors++;
          const original = quiet[i].project;
          quiet[i].project = original + "extended";
          render();
          if (!motions().length || motions()[0] === second) result.auditErrors++;
          quiet[i].project = original;
          label.style.removeProperty("max-width");
          render();
          const matches = button.matches;
          button.matches = selector => selector === (leave === "pointerout" ? ":focus-visible" : ":hover");
          const held = motions()[0];
          button.dispatchEvent(new Event(leave, { bubbles: true }));
          if (motions()[0] !== held) result.auditErrors++;
          button.matches = matches;
          Object.defineProperty(reducedMotion, "matches", { configurable: true, value: true });
          reducedMotion.dispatchEvent(new Event("change"));
          if (motions().length || getComputedStyle(label).textOverflow !== "ellipsis") result.auditErrors++;
          delete reducedMotion.matches;
          reducedMotion.dispatchEvent(new Event("change"));
          if (!motions().length) result.auditErrors++;
        }
        button.dispatchEvent(new Event(leave, { bubbles: true }));
        if (expected) {
          const back = motions()[0];
          if (back?.effect.getTiming().duration !== 180) result.auditErrors++;
          back?.finish();
          back?.onfinish?.();
        }
        if (motions().length || getComputedStyle(label).textOverflow !== "ellipsis") result.auditErrors++;
      }
    }
    document.querySelector('[data-tree-status="idle"]').click();
    if (document.querySelectorAll(".lawn .pawn").length !== 5) result.filterErrors++;
    document.querySelector('[data-tree-status="idle"]').click();
  }
  savingFilters = 0;
  const gap = { hosts: [{ ...hosts[0], partial: true }], ...sessionSummary(bots.slice(0, 6)),
    filters: { scope: "all", host: "all" }, incomplete: true };
  for (const tab of buttons) {
    tab.click();
    render(gap);
    if (document.querySelector('main > [role="alert"]')) result.auditErrors++;
    const warning = [ui.local, ui.partial, ui.cliTimeout].join(" · ");
    render({ ...gap, warning });
    const banner = document.querySelector('main > [role="alert"]');
    if (!banner || banner.textContent !== warning || !banner.clientHeight ||
        banner.scrollWidth > banner.clientWidth || document.documentElement.scrollWidth > innerWidth)
      result.clipped++;
    const live = document.querySelector("#live");
    const main = document.querySelector("main");
    const working = { ...bots[0], bucket: "working" };
    for (const flag of ["stale", "statusUnknown"]) {
      render({ ...gap, ...sessionSummary([{ ...working, offline: true, [flag]: true }]) });
      if (main.querySelector('[role="alert"], .tree-group .online') ||
          live.classList.contains("online") || live.title !== ui.verifying ||
          !main.innerHTML.includes(ui.unverified) || main.innerHTML.includes(ui.offline))
        result.auditErrors++;
      if (document.documentElement.scrollWidth > innerWidth) result.clipped++;
    }
    render({ hosts: [{ ...hosts[0], online: false, error: ui.unreachable }],
      ...sessionSummary([{ ...working, offline: true, stale: true }]) });
    if (live.classList.contains("online") || live.title !== ui.offline ||
        !main.innerHTML.includes(ui.offline)) result.auditErrors++;
    render({ hosts: [hosts[0]], ...sessionSummary([working]) });
    if (!live.classList.contains("online") || live.title !== ui.online ||
        main.innerHTML.includes(ui.unverified) || main.innerHTML.includes(ui.offline))
      result.auditErrors++;
  }
  render({ hosts: [{ env: "local", names: [], online: false }],
    rows: [], cliMissing: true, incomplete: true });
  for (const tab of buttons) {
    tab.click();
    const card = document.querySelector(".cli-help");
    if (!card || !card.querySelector("#cli-refresh") ||
        card.scrollWidth > card.clientWidth ||
        document.documentElement.scrollWidth > innerWidth)
      result.clipped++;
  }
  return { ...result, summary };
}

const chrome =
  process.env.CHROME ||
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "win32"
      ? "chrome.exe"
      : "google-chrome");
const temp = mkdtempSync(join(tmpdir(), "bot-hub-layout-"));
try {
  for (const locale of ["en", "zh-CN"]) {
    const panel = readFileSync(
      new URL("../panel/index.html", import.meta.url),
      "utf8",
    )
      .replace(
        "<script>",
        "<script>window.orca={plugin:{on(){},request(){return new Promise(()=>{})}}};",
      )
      .replace(
        "</body>",
        `<script>setLanguage("${locale}",${JSON.stringify(
          messages[locale],
        )});const labels=${JSON.stringify(
          labels,
        )};${publicBucket.toString()};${sessionSummary.toString()};window.exercise = ${exercise.toString()}</script></body>`,
      );
    const widths = [280, 300, 320, 340, 341, 360, 420, 540, 645, 960];
    const frames = widths.map(
      (width) =>
        `<iframe width="${width}" height="${Math.max(
          640,
          width * 1.4 + 116,
        )}" srcdoc="${panel
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")}"></iframe>`,
    );
    const file = join(temp, "test.html");
    writeFileSync(
      file,
      `<!doctype html><base href="${new URL(
        "../panel/",
        import.meta.url,
      )}"><body>${frames.join("")}<script>
    onload=()=>{
      try { const results=Array.from(document.querySelectorAll("iframe"),f=>f.contentWindow.exercise());
      document.body.textContent=JSON.stringify(results); } catch(e) { document.body.textContent=e.stack; }
    };
  </script>`,
    );
    for (const scheme of ["light", "dark"]) {
      const html = execFileSync(
        chrome,
        [
          "--headless",
          ...(scheme === "dark" ? ["--force-dark-mode"] : []),
          "--disable-background-networking",
          "--disable-extensions",
          "--no-first-run",
          "--no-default-browser-check",
          "--user-data-dir=" + temp,
          "--dump-dom",
          pathToFileURL(file).href,
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 20000,
          maxBuffer: 4e6,
        },
      );
      if (!html.includes("<body>[")) console.error(html.slice(-700));
      const results = JSON.parse(
        html.match(/<body>(\[.*\])<\/body>/)?.[1] || "[]",
      );
      console.log(locale, scheme);
      console.table(
        results.map(({ summary, ...rest }) => ({ ...rest, ...summary })),
      );
      assert.equal(results.length, widths.length);
      assert.deepEqual(
        results.map((x) => x.width),
        widths,
      );
      for (const {
        width,
        height,
        rounds,
        theme,
        summary,
        ...errors
      } of results) {
        assert.equal(theme, scheme);
        const { minGap, maxGap, centerOffset, rowSpread, labelSpread } =
          summary;
        assert.ok(
          minGap === 5 &&
            maxGap === 5 &&
            centerOffset <= 2 &&
            rowSpread <= 1 &&
            labelSpread <= 1,
          `misaligned stats at ${theme} ${width}px: ${JSON.stringify(summary)}`,
        );
        assert.ok(
          height === 116 &&
            rounds &&
            Object.values(errors).every((v) => v === 0),
          "unstable width " + width,
        );
      }
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
