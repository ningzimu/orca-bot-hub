import { createHash } from "node:crypto";
import { messages } from "./i18n.mjs";
export const labels = {
  interrupted: "error",
  needs_you: "barInput",
  review: "barUnread",
  viewed: "read",
  working: "barWorking",
  idle: "idle",
};
export const machine = (n, lang = "en") =>
  n === "local" ? messages[lang].local : n;
const hash = (s) =>
  createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 20);
export const sessionId = (id) =>
  typeof id === "string"
    ? id.replace(/^(?:chat:)?(?:orca_session_id:)?/i, "")
    : "";
export const validChatId = (id) => /^\w[\w-]*$/.test(id);

export function interrupted(r) {
  // Item text describes the task. Only an explicit failure is an error.
  if (r.item) return ["failed", "error", "interrupted"].includes(r.state);
  const msg = String(r.reply || "").trim();
  if (
    msg === "NO_REPLY" ||
    /^(cancellation|cancelled|canceled)$/.test(r.outcome) ||
    /^(cancellation|cancelled|canceled)$/.test(r.state) ||
    /^(working|running|in_progress|blocked|waiting|permission|needs_you|needs-you)$/.test(
      r.state,
    )
  )
    return false;
  return !!(
    r.interrupted ||
    ["failed", "error", "interrupted"].includes(r.state) ||
    ["failure", "failed", "interruption", "interrupted"].includes(r.outcome) ||
    /^(?:⚠️?\s*)?(?:api error|model error|request failed|rate limit exceeded|模型调用失败|接口报错|stream disconnected|error:|HTTP [45]\d\d\b)/i.test(
      msg,
    ) ||
    (r.isBot &&
      !r.home &&
      r.ask &&
      !msg &&
      r.state === "done" &&
      r.outcome !== "success")
  );
}
export const canSettle = (r) =>
  r.bucket !== "working" && r.bucket !== "needs_you";
export const canSnooze = (r) => r.bucket !== "needs_you";

// Fresh CLI roster entries may only have a runtime state, without a bucket.
export function closeBlocked(r) {
  return !!(
    r.stale ||
    r.statusUnknown ||
    ["working", "needs_you"].includes(r.bucket) ||
    /^(working|running|in_progress|blocked|waiting|permission|needs_you|needs-you)$/.test(
      r.state,
    )
  );
}
export function cleanupBlocked(r) {
  return (
    closeBlocked(r) ||
    ["error", "interrupted"].includes(r.bucket) ||
    ["failed", "error", "interrupted"].includes(r.state) ||
    interrupted(r)
  );
}
export function transition(r, old = {}, now = Date.now(), action) {
  const reply = hash(r.reply || "");
  const turn = r.item
    ? "item:" + hash([r.state, r.title, r.version, r.lastEventId, r.ask, r.itemDetails])
    : hash([r.ask, r.reply, r.outcome, r.interrupted, r.version, r.updated]);
  const same = turn === old.turn;
  const failed = interrupted(r);
  const dismissed =
    same &&
    old.dismissed &&
    old.bucket !== "working" &&
    (!failed || old.failed !== false);
  const message = String(r.reply ?? "").trim();
  const visible =
    message !== "NO_REPLY" &&
    !["cancellation", "cancelled", "canceled"].includes(r.outcome) &&
    !["cancellation", "cancelled", "canceled"].includes(r.state);
  const finished =
    old.bucket === "working" &&
    ["done", "completed", "idle"].includes(r.state) &&
    !r.item &&
    visible;
  let bucket = "idle",
    viewedAt = old.viewedAt,
    away = r.active ? null : (old.away ?? now);
  if (failed && !dismissed) bucket = "interrupted";
  else if (
    (!r.item && r.state === "waiting") ||
    ["blocked", "permission", "needs_you", "needs-you"].includes(r.state)
  )
    bucket = "needs_you";
  else if (["working", "running", "in_progress"].includes(r.state))
    bucket = "working";
  else if (
    !dismissed &&
    !r.item &&
    (finished ||
      (visible &&
        message &&
        (r.unread === true ||
          (old.reply && old.reply !== reply && r.unread !== false))) ||
      ((old.bucket === "review" || old.bucket === "viewed") &&
        old.reply === reply))
  ) {
    bucket = "review";
    if (
      action === "view" ||
      r.unread === false ||
      (old.bucket === "viewed" && same)
    ) {
      bucket = "viewed";
      if (old.bucket !== "viewed" || !same) {
        viewedAt = now;
        away = r.active ? null : now;
      }
      if (now - viewedAt >= 180000 || (away != null && now - away >= 45000))
        action = "clear";
    }
  }
  const clear =
    action === "clear" && ["review", "viewed", "interrupted"].includes(bucket);
  return {
    bucket: clear ? "idle" : bucket,
    reply,
    turn,
    dismissed: clear || !!dismissed,
    failed,
    viewedAt,
    away,
    finished,
    started:
      bucket === "working"
        ? old.bucket === "working"
          ? old.started
          : r.start || now
        : null,
  };
}
export function notice(r, s, old, settings, now, baseline, lang = "en") {
  const m = messages[lang];
  if (baseline || now - (old?.notified ?? -Infinity) < 30000) return;
  let title;
  if (
    ["interrupted", "needs_you"].includes(s.bucket) &&
    settings.notifyOnNeedsYou !== false &&
    (s.bucket !== old?.bucket || s.turn !== old?.turn)
  )
    title = s.bucket === "interrupted"
      ? m.notificationInterrupted
      : m.notificationInput;
  if (
    s.finished &&
    ["review", "viewed"].includes(s.bucket) &&
    r.isBot &&
    !r.delegatedFrom &&
    settings.notifyOnDone !== false
  )
    title = m.notificationDone;
  if (!title || settings.hideNotificationDetails === true) return title;
  const host = !r.env || r.env === "local"
    ? ""
    : m.notificationHost.replace("{host}", () => r.env);
  return `${r.name?.trim() || m.worker} · ${title}${host}`;
}
// Only explicit dispatch links belong to this item. A shared chat, workspace
// or bot can have many unrelated runs. Prefer active work over past failures.
function itemProgress(i, need) {
  const workers = (Array.isArray(i.links) ? i.links : [])
    .filter((link) => link?.kind === "dispatch")
    .sort((a, b) =>
      (b.settledAt || b.startedAt || 0) - (a.settledAt || a.startedAt || 0) ||
      String(a.ref).localeCompare(String(b.ref)),
    );
  const input = workers.find((w) => ["needs_you", "needs-you"].includes(w.state));
  const running = workers.find((w) => w.state === "working");
  let state = i.status;
  if (need || input) state = "needs_you";
  else if (running || ["working", "in_progress"].includes(i.status))
    state = "working";
  else if (workers[0]?.state === "failed") state = "failed";

  const worker = input || running || (state === "failed" ? workers[0] : null);
  const question = i.question;
  const ask = [
    question?.text, question?.body, question?.gist, question,
    worker?.reason, worker?.report?.subject, worker?.title,
    i.wait?.text, i.description, i.descriptionSnippet, i.doneMeans,
  ].find((text) => typeof text === "string" && text.trim());
  return {
    state,
    ask,
    version: i.version,
    // The list reports comment events by ID, without their message bodies.
    lastEventId: i.lastEventId,
    // Keep changes behind the visible summary detectable without exposing
    // complete worker reports, chat metadata or polling timestamps.
    itemDetails: hash([
      i.status, i.description ?? i.descriptionSnippet, i.doneMeans, i.wait?.text,
      question?.eventId, question?.partiallyAnswered,
      workers.map((w) => [w.ref, w.latest, w.state]),
    ]),
  };
}

// Compare Windows paths consistently even when the worker runs on a Unix
// host. Keep opaque IDs, literal Unix backslashes and launch targets intact.
function worktreeKey(value) {
  return typeof value === "string" && /(?:^|::|^folder:)(?:[a-z]:[\\/]|\\\\)/i.test(value)
    ? value.replaceAll("\\", "/")
    : value;
}

export function assemble(
  env,
  ps,
  agents,
  bots,
  workers = [],
  envId = env,
  statusPartial = false,
  rosterPartial = bots.some((b) => b.chatsFailed),
) {
  const rows = [],
    live = new Map(),
    names = new Map(),
    botWorkspaces = new Map(),
    homesById = new Map(),
    projectWorktreeIds = new Set(),
    itemOwners = new Map(),
    used = new Set();
  const explicitUnread = new Set();
  for (const b of bots)
    for (const c of b.chats) {
      names.set(sessionId(c.id), b.name);
      if (c.unread === true) explicitUnread.add(sessionId(c.id));
    }
  // Even an explicitly scoped ps can contain mirrors of paired hosts.
  const owned = (row) => !row.hostId?.startsWith("runtime:");
  const worktrees = ps.worktrees.filter(owned);
  const mainPaths = new Set(
    worktrees
      .filter((w) => w.isMainWorktree && w.path)
      .map((w) => worktreeKey(w.path)),
  );
  const terminals = new Map();
  const handle = (a) =>
    a.terminalId || (a.address?.startsWith("term_") ? a.address : null);
  for (const a of agents.filter(owned)) {
    const id = sessionId(a.orcaSessionId || a.paneKey);
    if (handle(a) && id) terminals.set(handle(a), id);
    // Only worktree ps can supply an embedded tab's parent.
    if (id) live.set(id, { ...a, w: undefined });
  }
  for (const w of worktrees) {
    if (w.botHome && w.worktreeId) {
      homesById.set(worktreeKey(w.worktreeId), w);
      if (w.bot) botWorkspaces.set(w.bot, w.worktreeId);
    } else if (typeof w.worktreeId === "string" && w.worktreeId.trim()) {
      projectWorktreeIds.add(worktreeKey(w.worktreeId));
    }
    // A workspace dot belongs to one completion, not every tab in the folder.
    const hasTabDot = w.agents?.some(
      (a) =>
        a.unread ||
        live.get(sessionId(a.orcaSessionId))?.unread ||
        explicitUnread.has(sessionId(a.orcaSessionId)),
    );
    // A newer running tab can own the workspace dot. Never walk backwards
    // to an unrelated historical answer just because it has finished.
    const timestamp = (a) => a.updatedAt || a.stateStartedAt || 0;
    const latest =
      w.unread &&
      !hasTabDot &&
      (w.agents || []).reduce(
        (best, a) => (!best || timestamp(a) > timestamp(best) ? a : best),
        null,
      );
    const completed =
      latest && ["done", "completed", "idle"].includes(latest.state);
    for (const a of w.agents || []) {
      const alias = terminals.get(handle(a));
      const id = sessionId(a.orcaSessionId || alias || a.paneKey);
      const prior = live.get(id) || live.get(alias);
      if (alias && alias !== id && !prior?.orcaSessionId) live.delete(alias);
      if (handle(a) && id) terminals.set(handle(a), id);
      const unread =
        a.unread ??
        prior?.unread ??
        (w.unread == null ? undefined : a === latest && completed);
      live.set(id, {
        ...prior,
        ...a,
        state: a.state || prior?.state,
        w,
        unread,
      });
    }
  }
  function add(r) {
    const workspaceKey = worktreeKey(r.workspaceId);
    rows.push({
      ...r,
      ...(workspaceKey !== r.workspaceId && { workspaceKey }),
      env,
      envId,
      key: JSON.stringify([
        envId,
        (r.isBot || r.item ? r.name : worktreeKey(r.name)) || r.id,
        r.item ? "item" : "chat",
        r.id,
      ]),
    });
  }
  function chat(id, name, c = {}, isBot = false, shortId, stale = false) {
    const a = live.get(id) || {},
      w = a.w || {};
    const state = a.state || c.state;
    // A chat roster is not a substitute for the runtime when a source failed.
    const statusUnknown = (!a.state && statusPartial) || state === "unknown";
    // A flat agent's state and display name do not establish project ownership.
    // Only an embedded tab or a matching project ID from this host's ps can.
    const ownershipUnknown =
      rosterPartial &&
      !isBot &&
      a.kind === "chat" &&
      !a.w &&
      !projectWorktreeIds.has(worktreeKey(a.worktreeId));
    const title = c.home
      ? ""
      : c.title ||
        a.conversationName ||
        a.title ||
        a.taskTitle ||
        a.displayName ||
        w.displayName ||
        name;
    const parent = c.home
      ? null
      : c.delegatedFromSessionId ||
        a.delegatedFromSessionId ||
        a.parentPaneKey?.match(
          /(?:structured-agent-session-|orca_session_id:)([a-f0-9-]{36})/i,
        )?.[1] ||
        (a.prompt || "").match(
          /(?:coordinator's Orca session ID is:|[Ff]rom[: ])\s*orca_session_id:([\w-]+)/i,
        )?.[1];
    const source = bots.find(
      (b) =>
        typeof title === "string" &&
        (title.startsWith(b.name + ":") || title.startsWith(b.name + "：")),
    );
    const delegatedFrom =
      c.delegatedFrom ||
      a.delegatedFrom ||
      (c.home
        ? null
        : names.get(parent) ||
          parent ||
          source?.name ||
          (!isBot && w.bot) ||
          null);
    add({
      id,
      name,
      title,
      isBot,
      home: c.homeOf != null ? true : c.home,
      ...(isBot && { lastActivityAt: c.lastActivityAt ?? null }),
      shortId,
      delegatedFrom,
      parent,
      related: isBot || !!delegatedFrom,
      workspaceId:
        (isBot && botWorkspaces.get(name)) ||
        (env === "local" &&
          !isBot &&
          w.identity?.key &&
          !w.worktreeId?.startsWith("folder:") &&
          "identity:" + w.identity.key) ||
        w.worktreeId ||
        a.worktreeId ||
        null,
      terminalId: handle(a),
      paneKey: a.paneKey || null,
      project: w.repo || a.repo || w.displayName || a.workspace,
      projectId: w.repoId,
      worktree:
        w.workspaceKind === "git" && !w.isMainWorktree && !mainPaths.has(worktreeKey(w.path))
          ? w.displayName || w.branch
          : undefined,
      path: w.path || a.cwd || "",
      branch: w.branch || "",
      active: w.isActive,
      unread: c.unread ?? a.unread,
      state: statusUnknown ? "unknown" : state || "idle",
      ...(statusUnknown && { statusUnknown }),
      ...(ownershipUnknown && { ownershipUnknown }),
      ...(stale && { stale }),
      outcome: a.mainAgent?.outcome || a.outcome || c.outcome,
      interrupted: a.interrupted || c.interrupted,
      ask: c.lastAsked || a.prompt || "",
      reply: c.lastSaid ?? a.lastAssistantMessage ?? "",
      updated: c.lastActivityAt || a.updatedAt || a.stateStartedAt,
      start: a.stateStartedAt,
      agentUpdated: a.updatedAt,
      canSend:
        !stale && !statusUnknown && !ownershipUnknown && (isBot || a.kind === "chat"),
    });
    used.add(id);
  }
  for (const b of bots) {
    const open = b.chats.filter((c) => !c.closed);
    const titles = new Set(),
      duplicates = new Set();
    for (const c of open) {
      if (titles.has(c.title)) duplicates.add(c.title);
      titles.add(c.title);
    }
    for (const c of open) {
      const ambiguous = !c.home && (!c.title || duplicates.has(c.title));
      const id = sessionId(c.id);
      chat(
        id,
        b.name,
        c,
        true,
        ambiguous ? id.slice(0, 8) : undefined,
        b.chatsFailed,
      );
    }
    for (const i of b.items) {
      const chatId = sessionId(i.chat?.id);
      if (chatId) itemOwners.set(chatId, b.name);
      if (
        i.closedAt != null ||
        ["closed", "done", "canceled", "cancelled"].includes(i.status)
      )
        continue;
      const need =
        ["needs-you", "needs_you"].includes(i.status) ||
        i.assignee?.kind === "owner";
      if (
        !need &&
        !["planned", "working", "waiting", "in_progress"].includes(i.status)
      )
        continue;
      add({
        id: i.uid ?? i.id ?? i.number,
        item: true,
        ...(b.chatsFailed && i.chat?.id && { stale: true }),
        ...(i.status === "planned" && { planned: true }),
        chatId: chatId || undefined,
        chatTitle: i.chat?.title,
        workspaceId: botWorkspaces.get(b.name) || null,
        name: b.name,
        title: [i.number != null && "#" + i.number, i.title]
          .filter(Boolean)
          .join(" · "),
        ...itemProgress(i, need),
        related: true,
        updated: i.updatedAt,
        start: i.createdAt,
      });
    }
  }
  for (const [id, a] of live) {
    if (!id || used.has(id) || names.has(id)) continue;
    // The flat agent list can lead the embedded tabs. Neither a Bot home
    // nor an item link can authorize actions without a matching chat roster.
    const home = a.w?.botHome ? a.w : homesById.get(worktreeKey(a.worktreeId));
    const linked = itemOwners.get(id);
    const unverifiedBot = !!(home || linked);
    const name =
      home?.bot || linked || a.w?.displayName || a.workspace || a.agent || "";
    chat(id, name, {}, unverifiedBot, undefined, unverifiedBot);
  }
  // Reserve exact handles first. Otherwise a sibling without a handle could
  // consume the only pane that identifies a later dispatch.
  const handles = new Map(),
    candidates = new Set(),
    unmatched = [];
  for (const row of rows) {
    if (row.item) continue;
    for (const id of [row.id, row.terminalId, row.paneKey])
      if (id) handles.set(sessionId(id), row);
    if (!row.isBot && ["working", "running", "in_progress"].includes(row.state))
      candidates.add(row);
  }
  const seen = new Set();
  for (const w of workers) {
    if (
      w.liveness !== "live" ||
      ["succeeded", "failed", "abandoned", "stopped"].includes(w.state) ||
      w.terminalState === "reclaimable"
    )
      continue;
    const ids = [w.terminal, w.terminalId, w.orcaSessionId]
      .map(sessionId)
      .filter(Boolean);
    if (ids.some((id) => seen.has(id))) continue;
    for (const id of ids) seen.add(id);
    const pane = ids.map((id) => handles.get(id)).find(Boolean);
    if (pane) {
      pane.related = true;
      candidates.delete(pane);
    } else unmatched.push(w);
  }
  for (const w of unmatched) {
    const workspace = worktreeKey(w.workspace);
    const pane =
      workspace &&
      [...candidates].find(
        (p) =>
          (p.workspaceKey ?? p.workspaceId) === workspace ||
          worktreeKey(live.get(p.id)?.w?.worktreeId) === workspace,
      );
    if (pane) {
      pane.related = true;
      candidates.delete(pane);
      continue;
    }
    add({
      id:
        w.dispatchId ??
        w.taskId ??
        w.id ??
        w.orcaSessionId ??
        w.terminal ??
        w.terminalId,
      name: w.agent || "",
      dispatching: true,
      workspaceId: w.workspace,
      related: true,
      state: "working",
    });
  }
  return rows;
}

// Quiet replies and errors, but keep live work visible outside its Inbox shelf.
// Action receipts must match the same projection as the panel snapshot.
export function publicBucket(bucket, snoozedUntil, settled) {
  if (bucket === "working" || bucket === "needs_you") return bucket;
  return snoozedUntil || settled ? "idle" : bucket;
}

export function sessionSummary(sessions) {
  const counts = Object.fromEntries(Object.keys(labels).map((k) => [k, 0]));
  const rows = [],
    inboxIdle = [],
    active = new Set();
  const botKey = (env, name) => JSON.stringify([env, name]);
  for (const source of sessions) {
    const bucket = publicBucket(
      source.bucket,
      source.snoozedUntil,
      source.settled,
    );
    const row = bucket === source.bucket ? source : { ...source, bucket };
    counts[row.bucket]++;
    if (row.bucket !== "idle") {
      if (row.isBot || row.item)
        active.add(botKey(row.envId ?? row.env, row.name));
      if (row.delegatedFrom)
        active.add(botKey(row.envId ?? row.env, row.delegatedFrom));
    }
    if (row.bucket === "idle" && !row.home) inboxIdle.push(row);
    else rows.push(row);
  }
  // The courtyard draws one idle standee per Bot without an active conversation.
  for (const [i, row] of rows.entries())
    if (
      row.home &&
      row.bucket === "idle" &&
      active.has(botKey(row.envId ?? row.env, row.name))
    )
      rows[i] = { ...row, rootOnly: true };
  return { counts, rows, inboxIdle };
}

// Mirrors T3 threadSettled: background completions stay snoozed until deadline;
// only deadline or a new hand-raise (needs_you / interrupted) wakes early.
export function triageState(r, previous = {}, now = Date.now(), action = {}) {
  const t = { ...previous };
  // Legacy hashes mixed chat replies with item data. Rebase once on the
  // first verified quiet observation; never suppress work, input or errors.
  if (r.item && r.bucket === "idle" && /^[a-f0-9]{20}$/.test(t.settledTurn))
    t.settledTurn = r.turn;
  const entered = t.bucket !== r.bucket;
  const wake = () => {
    delete t.snoozedUntil;
    delete t.snoozedTurn;
    t.activeTurn = r.turn;
  };
  if (t.activeTurn !== r.turn) delete t.activeTurn;
  if (
    t.snoozedUntil &&
    (now >= t.snoozedUntil ||
      !canSnooze(r) ||
      (r.bucket === "interrupted" &&
        (entered || t.snoozedTurn !== r.turn)))
  )
    wake();
  if (
    t.settledTurn &&
    (t.settledTurn !== r.turn ||
      !canSettle(r) ||
      (entered && r.bucket === "interrupted"))
  ) {
    delete t.settledTurn;
    t.activeTurn = r.turn;
  }
  switch (action.op) {
    case "view":
    case "clear":
      delete t.activeTurn;
      break;
    case "pin":
      if (action.value ?? !t.pinnedAt) t.pinnedAt ??= now;
      else delete t.pinnedAt;
      break;
    case "snooze":
      if (!canSnooze(r)) break;
      wake();
      delete t.settledTurn;
      if (action.until > now) {
        t.snoozedUntil = action.until;
        t.snoozedTurn = r.turn;
      }
      break;
    case "settle":
      if (!canSettle(r)) break;
      wake();
      delete t.activeTurn;
      t.settledTurn = r.turn;
      if (action.dismissedHere) t.dismissedHere = true;
      break;
    case "unsettle":
      delete t.settledTurn;
      t.activeTurn = r.turn;
      break;
  }
  if (!t.settledTurn) delete t.dismissedHere;
  if (t.snoozedUntil || t.settledTurn) t.bucket = r.bucket;
  else delete t.bucket;
  return t;
}
