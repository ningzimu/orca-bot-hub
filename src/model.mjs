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

export const cancelled = r =>
  /^(cancellation|cancelled|canceled)$/.test(r.outcome) ||
  /^(cancellation|cancelled|canceled)$/.test(r.state);

export function interrupted(r) {
  const msg = String(r.reply || "").trim();
  if (
    msg === "NO_REPLY" ||
    cancelled(r) ||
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
    r.dispatchUnknown ||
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
const runtimeRequest = state =>
  ["waiting", "blocked", "permission", "needs_you", "needs-you"].includes(state);

const runtimeWorking = state => ["working", "running", "in_progress"].includes(state);

// An unverified dispatch locks actions without masking positive runtime
// evidence. An incomplete chat roster still takes precedence.
export function keepPriorStatus(r) {
  const confirmed = r.dispatchUnknown && (runtimeRequest(r.state) || runtimeWorking(r.state));
  return r.stale || (r.statusUnknown && !confirmed);
}

export function transition(r, old = {}, now = Date.now(), action) {
  // Track the chat underneath temporary signals. Resolving a request or
  // losing a dispatch must not manufacture a new reply or a completion.
  const previous = old.chat ?? old;
  const chat = keepPriorStatus(r) && previous.bucket
    ? { ...previous, finished: false }
    : chatTransition(r, previous, now, action);
  if (!r.input && (!r.executing || chat.bucket === "needs_you")) return chat;
  const bucket = r.input ? "needs_you" : "working";
  return {
    ...chat,
    chat,
    bucket,
    turn: r.input ? hash([chat.turn, r.input.digest]) : chat.turn,
    started: r.input ? null : chat.started || r.executing.since || old.started || now,
    dismissed: false,
    finished: false,
  };
}

function visibleReply(r) {
  const message = String(r.reply ?? "").trim();
  if (message === "NO_REPLY" || cancelled(r)) return null;
  return message;
}
function visibleCompletion(r, message = visibleReply(r)) {
  return message !== null && ["done", "completed", "idle"].includes(r.state);
}

function chatTransition(r, old, now, action) {
  const reply = hash(r.reply || "");
  const turn = hash([r.ask, r.reply, r.outcome, r.interrupted, r.version, r.updated]);
  const same = turn === old.turn;
  const failed = interrupted(r);
  const dismissed =
    same &&
    old.dismissed &&
    old.bucket !== "working" &&
    (!failed || old.failed !== false);
  const message = visibleReply(r);
  const finished = old.bucket === "working" && visibleCompletion(r, message);
  let bucket = "idle",
    viewedAt = old.viewedAt,
    away = r.active ? null : (old.away ?? now);
  if (failed && !dismissed) bucket = "interrupted";
  else if (runtimeRequest(r.state)) bucket = "needs_you";
  else if (runtimeWorking(r.state)) bucket = "working";
  else if (
    !dismissed &&
    (finished ||
      (message &&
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
  const pending = old?.pendingNotice && s.turn === old.turn && s.bucket === old.bucket;
  let title;
  if (
    ["interrupted", "needs_you"].includes(s.bucket) &&
    settings.notifyOnNeedsYou === true &&
    (pending || s.bucket !== old?.bucket || s.turn !== old?.turn)
  )
    title = s.bucket === "interrupted"
      ? m.notificationInterrupted
      : m.notificationInput;
  if (
    (s.finished || (pending && visibleCompletion(r))) &&
    ["review", "viewed"].includes(s.bucket) &&
    r.isBot &&
    !r.delegatedFrom &&
    settings.notifyOnDone === true
  )
    title = m.notificationDone;
  if (!title || settings.hideNotificationDetails === true) return title;
  const host = !r.env || r.env === "local"
    ? ""
    : m.notificationHost.replace("{host}", () => r.env);
  return `${r.name?.trim() || m.worker} · ${title}${host}`;
}
function finishedWorker(w) {
  return ["succeeded", "failed", "abandoned", "stopped", "done", "completed", "canceled", "cancelled"].includes(w.state) ||
    ["reclaimable", "released"].includes(w.terminalState);
}
function liveWorker(w) {
  return w.liveness === "live" && !finishedWorker(w);
}

export function requestsInput(item) {
  if (item.closedAt != null) return false;
  // Older responses sometimes only supply an assignee. An explicit status
  // always wins, including planned, waiting and terminal states.
  return ["needs_you", "needs-you"].includes(item.status) ||
    (item.status == null && item.assignee?.kind === "owner");
}

export function ownerConflict(bot, item) {
  const owner = item.owner?.botId;
  return bot.id != null && owner != null && owner !== bot.id;
}

export function itemId(item) {
  const valid = id => typeof id === "string" ? id.trim() :
    Number.isSafeInteger(id) ? String(id) : "";
  const n = item?.number;
  const number = (Number.isSafeInteger(n) && n >= 0) || (typeof n === "string" && /^\d+$/.test(n));
  const uid = valid(item?.uid), id = valid(item?.id);
  if (uid) return "uid:" + uid;
  if (number) return "num:" + n;
  return id && "id:" + id;
}

function inputSummary(items) {
  const time = (i) => i.updatedAt || i.lastActivityAt || i.createdAt || 0;
  const latest = items.reduce((a, b) => time(b) > time(a) ? b : a);
  const q = latest.question;
  const text = [q?.text, q?.body, q?.gist, q, latest.title]
    .find((v) => typeof v === "string" && v.trim())?.trim() || "";
  return {
    count: items.length,
    text,
    updated: time(latest),
    // Detect changes to any request without exposing the item's full history.
    digest: hash(items.map((i) => hash([
      itemId(i), i.version, i.lastEventId, i.title, i.question,
      i.description ?? i.descriptionSnippet, time(i),
    ])).sort()),
  };
}

// Internal marker for ambiguous routing. Never trust a CLI field for it.
export const dispatchTargets = Symbol();

function lockDispatch(row) {
  row.dispatchUnknown = row.statusUnknown = true;
  row.canSend = false;
}

// Called once per bot on one host. Never infer an execution link from a
// shared workspace, chat title or bot name.
function attachSignals(bot, chats, dispatches, linked, alerts, itemOwners, workersIncomplete) {
  const home = [...chats.values()].find((r) => r.ownerHome);
  const requests = new Map(), conflicts = [...(bot.conflicts || [])];
  // A list that aged out during this poll can still prevent misattribution.
  for (const id of bot.itemChatIds || []) itemOwners.set(sessionId(id), bot.name);
  for (const i of bot.items) {
    if (ownerConflict(bot, i)) {
      if (requestsInput(i)) conflicts.push(i);
      continue;
    }
    if (i[dispatchTargets]) {
      for (const id of i[dispatchTargets]) {
        if (id) itemOwners.set(id, bot.name);
        const row = chats.get(id) ?? home;
        if (row) lockDispatch(row);
      }
      continue;
    }
    // Closed items still prove Bot attribution. They never supply a
    // display label, state signal or retry authorization.
    const chatId = sessionId(i.chat?.id ?? i.chatId);
    if (chatId) itemOwners.set(chatId, bot.name);
    if (i.closedAt != null) continue;
    const status = requestsInput(i) ? "needs_you" :
      i.status === "working" ? "in_progress" : i.status;
    if (!["needs_you", "in_progress", "waiting", "planned"].includes(status)) continue;
    const row = chats.get(chatId) ?? home;
    // These are labels for the Sessions tree only. They never acquire a
    // session key, triage record, notification or navigation target of their own.
    if (row) {
      (row.openItems ??= []).push({
        number: Number.isSafeInteger(i.number) || (typeof i.number === "string" && /^\d+$/.test(i.number))
          ? i.number : null,
        title: typeof i.title === "string" ? i.title.trim() : "",
        status,
      });
    }
    if (status === "needs_you") {
      if (!requests.has(row)) requests.set(row, []);
      requests.get(row).push(i);
    }
    if (!row || status !== "in_progress") continue;
    for (const link of Array.isArray(i.links) ? i.links : []) {
      if (link?.kind !== "dispatch" || link.settledAt != null) continue;
      const worker = dispatches.get(link.latest || link.ref);
      const running = worker ? liveWorker(worker) : runtimeWorking(link.state);
      // Inline state can describe a previous run. An unsettled link needs
      // its latest worker, even if the original dispatch reported failure.
      const finished = worker ? finishedWorker(worker) :
        link.latest == null && finishedWorker(link);
      if (workersIncomplete || (!running && !finished)) lockDispatch(row);
      if (!running) continue;
      if (worker) linked.add(worker);
      const since = link.startedAt || i.updatedAt || i.createdAt;
      if (!row.executing || since < row.executing.since)
        row.executing = { since };
    }
  }
  if (conflicts.length) alerts.push({ name: bot.name, conflict: true, input: { count: conflicts.length, text: "" } });
  for (const [row, items] of requests) {
    const input = inputSummary(items);
    if (row) row.input = input;
    else alerts.push({ name: bot.name, input });
  }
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
  alerts = [],
  workersIncomplete = false,
) {
  const rows = [],
    live = new Map(),
    names = new Map(),
    botWorkspaces = new Map(),
    homesById = new Map(),
    projectWorktrees = new Map(),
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
      projectWorktrees.set(worktreeKey(w.worktreeId), w);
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
    const workspaceKey = worktreeKey(r.workspaceKey ?? r.workspaceId);
    const row = {
      ...r,
      ...(workspaceKey !== r.workspaceId && { workspaceKey }),
      env,
      envId,
      key: JSON.stringify([
        envId,
        (r.isBot ? r.name : worktreeKey(r.name)) || r.id,
        "chat",
        r.id,
      ]),
    };
    rows.push(row);
    return row;
  }
  function chat(id, name, c = {}, isBot = false, shortId, stale = false) {
    const a = live.get(id) || {},
      w = a.w || {};
    const project = a.w || projectWorktrees.get(worktreeKey(a.worktreeId)) || {};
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
      !projectWorktrees.has(worktreeKey(a.worktreeId));
    const title = c.ownerHome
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
          (!isBot && project.bot) ||
          null);
    const row = add({
      id,
      name,
      title,
      isBot,
      home: c.homeOf != null || c.ownerHome ? true : c.home,
      ...(isBot && { ownerHome: !!c.ownerHome, inferred: !c.id }),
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
      project: project.repo || a.repo || project.displayName || a.workspace,
      projectId: project.repoId || a.repoId,
      ...(!isBot && w.identity?.key && w.worktreeId && { workspaceKey: w.worktreeId }),
      ...(!isBot && (!project.status || !project.workspaceStatus ||
        project.status === "inactive" || project.workspaceStatus === "completed") &&
        { resting: true }),
      worktree:
        project.workspaceKind === "git" && !project.isMainWorktree && !mainPaths.has(worktreeKey(project.path))
          ? project.displayName || project.branch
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
    return row;
  }
  const dispatches = new Map(workers.filter((w) => w.dispatchId).map((w) => [w.dispatchId, w]));
  const linked = new Set();
  for (const b of bots) {
    const chats = new Map();
    const open = b.chats.filter((c) => !c.closed && c.closedAt == null);
    // A member Home is protected from closing, but never owns orphan
    // requests. Older rosters may only identify Home by a boolean.
    const owners = open.filter(c => c.homeOf === "owner" || (c.homeOf == null && c.ownerHome));
    const legacy = open.filter(c => c.home === true && c.homeOf == null && c.ownerHome == null);
    const owner = owners.length === 1 ? owners[0] :
      !owners.length && legacy.length === 1 ? legacy[0] : null;
    const titles = new Set(),
      duplicates = new Set();
    for (const c of open) {
      if (titles.has(c.title)) duplicates.add(c.title);
      titles.add(c.title);
    }
    for (const c of open) {
      const ambiguous = !c.home && (!c.title || duplicates.has(c.title));
      const id = sessionId(c.id);
      const row = chat(
        id,
        b.name,
        { ...c, ownerHome: c === owner },
        true,
        ambiguous ? id.slice(0, 8) : undefined,
        b.chatsFailed,
      );
      if (b.id != null) row.botId = b.id;
      chats.set(id, row);
    }
    attachSignals(b, chats, dispatches, linked, alerts, itemOwners, workersIncomplete);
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
    for (const id of [row.id, row.terminalId, row.paneKey])
      if (id) handles.set(sessionId(id), row);
    if (!row.isBot && ["working", "running", "in_progress"].includes(row.state))
      candidates.add(row);
  }
  const seen = new Set();
  for (const w of workers) {
    const ids = [w.terminal, w.terminalId, w.orcaSessionId]
      .map(sessionId)
      .filter(Boolean);
    const pane = ids.map((id) => handles.get(id)).find(Boolean);
    if (!liveWorker(w)) {
      // Historical dispatches only identify their own session. A recycled
      // terminal or a shared workspace may already belong to another chat.
      const id = sessionId(w.orcaSessionId ||
        (typeof w.terminal === "string" && /^(?:chat:)?orca_session_id:/.test(w.terminal) && w.terminal));
      if (id && handles.get(id)?.id === id) handles.get(id).related = true;
      continue;
    }
    if (ids.some((id) => seen.has(id))) continue;
    for (const id of ids) seen.add(id);
    if (pane) {
      pane.related = true;
      candidates.delete(pane);
    } else if (!linked.has(w) && w.workspace) unmatched.push(w);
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
    const project = projectWorktrees.get(workspace);
    if (homesById.has(workspace)) continue;
    add({
      projectId: project?.repoId,
      project: project?.repo || project?.displayName || w.repo,
      worktree: project && !project.isMainWorktree ? project.displayName : undefined,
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
      if (row.isBot)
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
