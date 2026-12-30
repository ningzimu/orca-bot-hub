import { language, messages, truncate } from "./i18n.mjs";
import {
  cli,
  collector,
  environments,
  incompleteSource,
  retryArgs,
  validateEnvironments,
} from "./collect.mjs";
import { avatarReply } from "./avatars.mjs";
import { closeChats } from "./close.mjs";
import {
  cancelled,
  canSettle,
  canSnooze,
  cleanupBlocked,
  closeBlocked,
  keepPriorStatus,
  publicBucket,
  sessionId,
  validChatId,
  sessionSummary,
  triageState,
  transition,
  notice,
  labels,
  machine,
} from "./model.mjs";
import {
  filterKey,
  normalizeFilters,
  loadInbox,
  packInbox,
  pruneMissing,
} from "./storage.mjs";
const json = (value) => JSON.parse(JSON.stringify(value ?? null));
export function resolvePluginKey(url = import.meta.url) {
  // Installed workers live in plugins/<publisher.id>/<hash>/src/.
  const parts = new URL(url).pathname.split("/");
  const index = parts.lastIndexOf("plugins");
  const key = parts[index + 1];
  return index >= 0 && /^[a-z0-9_-]+\.bot-hub$/i.test(key)
    ? key
    : "local.bot-hub";
}

export function notificationBody(row, lang = "en", hide = false) {
  const m = messages[lang];
  if (hide) return m.notificationCount;
  const title = row.title?.trim();
  if (!title || row.home || title === "Home")
    return m.notificationChat;
  return truncate(title, 48);
}

function worktreeSelector(id) {
  if (typeof id !== "string" || !id) return "";
  return /^(?:identity|id|folder):/.test(id) ? id : "id:" + id;
}

// Only the originating desktop can confirm a local tab. A paired host can
// acknowledge its own focus, or let us reveal its folder in this window.
export async function openTarget(r, host, call, signal, lang = "en") {
  const m = messages[lang];
  signal?.throwIfAborted();
  const remote = r.env !== "local";
  const chatId = sessionId(r.isBot ? r.id : null);
  const result = {
    env: r.env,
    remote,
    chatId,
    focusedLocal: false,
    workspaceOpened: false,
    chatOpened: false,
    focusedRemote: false,
  };
  if (r.isBot && !validChatId(chatId))
    throw Error(m.invalidChat);
  if (chatId) {
    try {
      const timeout = remote ? AbortSignal.timeout(1200) : null;
      const receipt = await call(
        r.envId ?? r.env,
        ["bot", "chats", "open", chatId, "--bot=" + r.name, "--focus"],
        timeout && signal
          ? AbortSignal.any([timeout, signal])
          : timeout || signal,
      );
      signal?.throwIfAborted();
      // /clear preserves the chat root but opens a successor session.
      const root =
        receipt && Object.hasOwn(receipt, "chatId")
          ? receipt.chatId
          : receipt?.sessionId;
      if (sessionId(root) !== chatId || receipt.bot !== r.name)
        throw Error(m.openMismatch);
      result.chatOpened = true;
      if (remote) result.focusedRemote = receipt.focused === true;
      else result.focusedLocal = receipt.focused === true;
    } catch (e) {
      if (!remote || !r.workspaceId) throw e;
      result.chatError = e.message;
    }
    if (!remote || result.focusedRemote || !r.workspaceId) return result;
  } else if (!r.isBot && r.terminalId) {
    if (remote) {
      try {
        const res = await call(
          r.envId ?? r.env,
          ["terminal", "switch", "--terminal=" + r.terminalId],
          signal,
        );
        signal?.throwIfAborted();
        result.focusedRemote = res?.focus?.navigated === true;
        if (result.focusedRemote || !r.workspaceId) return result;
      } catch (e) {
        signal?.throwIfAborted();
        if (!r.workspaceId) throw e;
      }
    } else {
      try {
        const res = await host.call(
          "terminal.focus",
          {
            terminalId: r.terminalId,
          },
          { signal },
        );
        result.focusedLocal = res?.focused === true;
        if (result.focusedLocal) return result;
      } catch (e) {
        if (!r.workspaceId) throw e;
      }
    }
  }

  // A slower paired request must not steal focus back from a newer click.
  signal?.throwIfAborted();
  const workspaceId = r.workspaceId;
  if (!workspaceId) throw Error(m.noTarget);
  if (remote && !r.isBot && !workspaceId.startsWith("folder:")) {
    const res = await call(
      r.envId ?? r.env,
      ["worktree", "activate", "--worktree=" + worktreeSelector(workspaceId)],
      signal,
    );
    signal?.throwIfAborted();
    if (res?.activated !== true) throw Error(m.workspaceFailed);
    result.focusedRemote =
      res.hostWindow !== "none" && res.hostWindow !== "unavailable";
    return result;
  }
  try {
    const res = await host.call("workspace.open", { workspaceId }, { signal });
    if (res?.opened !== true) throw Error(m.workspaceFailed);
    result.workspaceOpened = true;
    return result;
  } catch (e) {
    signal?.throwIfAborted();
    // A paired bot chat already opened remotely should not fail just because
    // its folder workspace is not mirrored in the local Orca window.
    if (remote && result.chatOpened) return result;
    throw e;
  }
}

let active;
export default function activate(orca) {
  active?.dispose();
  return (active = start(orca));
}
export async function deactivate() {
  const current = active;
  active = undefined;
  await current?.dispose();
}

function validSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const valid = (keys, type) =>
    keys.every(
      (key) => !Object.hasOwn(value, key) || typeof value[key] === type,
    );
  return (
    valid(
      [
        "includeRemoteEnvironments",
        "preferCustomAvatar",
        "fetchRemoteAvatars",
        "hideNotificationDetails",
        "notifyOnDone",
        "notifyOnNeedsYou",
      ],
      "boolean",
    ) &&
    valid(["remoteEnvironmentsFilter", "orcaCliPath", "language"], "string") &&
    (!Object.hasOwn(value, "pollIntervalSeconds") ||
      Number.isFinite(value.pollIntervalSeconds))
  );
}

// A display name can change or collide with a project. Match ownership by
// normalized session ID *within this host* before considering mutable row keys.
function mergeRows(host, result, history) {
  const previous = new Map(host.rows.map((r) => [r.key, r]));
  // Keep only identity across a gap in both the roster and the live tabs.
  // Full rows are retained only while they are visible or degraded.
  const verified = new Set();
  for (const r of result.rows) {
    if (!r.isBot) continue;
    const id = sessionId(r.id);
    if (!r.stale) verified.add(id);
    if (!r.stale || !host.owners.has(id)) host.owners.set(id, r.name);
  }
  const pending = new Map();
  const rows = result.rows.filter((row) => {
    if (row.dispatching || (row.isBot && !row.stale)) return true;
    const id = sessionId(row.id);
    // Only inferred tabs can be superseded by another Bot's verified
    // session ID. A partial roster still identifies its own Bot.
    if (row.isBot && !row.inferred) {
      if (!previous.get(row.key)?.isBot) return true;
      pending.set(row.key, row);
      return false;
    }
    if (verified.has(id)) return false;
    const name = host.owners.get(id);
    if (!name) return true;
    const key = JSON.stringify([host.envId, name, "chat", id]);
    if (previous.get(key)?.isBot) {
      pending.set(key, row);
      return false;
    }
    Object.assign(row, { name, key, isBot: true, inferred: true, stale: true });
    delete row.ownershipUnknown;
    result.partial = true;
    return true;
  });
  const keys = new Set(rows.map((r) => r.key));
  for (const r of host.rows) {
    if (keys.has(r.key)) continue;
    // A verified chat supersedes a cached inference even if its Bot name changed.
    if ((!r.isBot || r.inferred) && !r.dispatching && !pending.has(r.key) &&
        verified.has(sessionId(r.id))) continue;
    const unavailable =
      r.isBot &&
      (result.directoryFailed ||
        (result.directoryIncomplete && !result.names.includes(r.name)) ||
        result.failedChats.includes(r.name));
    if (
      unavailable ||
      pending.has(r.key) ||
      (result.statusPartial && !r.isBot && !r.dispatching)
    ) {
      const cached = { ...r, stale: true, canSend: false };
      // Questions can move to Home while a closed tab still appears in
      // agent list. Never count the stale projection a second time.
      if (r.isBot && result.names.includes(r.name)) {
        cached.openItems = pending.get(r.key)?.openItems;
        cached.input = pending.get(r.key)?.input;
        cached.executing = pending.get(r.key)?.executing;
      }
      rows.push(cached);
      result.partial = true;
    }
  }
  // Retry targets a bare session ID. It is unsafe when two Bot rosters
  // claim that ID, even though each roster can still display its own items.
  const claims = new Map();
  for (const r of rows) {
    const old = previous.get(r.key);
    if (r.isBot && !r.dispatching) {
      const other = claims.get(r.id);
      if (other && other.name !== r.name) {
        r.ownershipUnknown = other.ownershipUnknown = true;
        r.canSend = other.canSend = false;
      } else claims.set(r.id, r);
      if (result.failedItems.includes(r.name) || r.dispatchUnknown) {
        r.itemsUnknown = true;
        r.canSend = false;
        if (old && old.botId === r.botId && !r.input) {
          // Neither an item timeout nor a partial page can end a known
          // dispatch or turn a request into an actionable interruption.
          if (old.executing) r.executing ??= old.executing;
          if (old.bucket === "needs_you" && !old.input) r.statusUnknown = true;
        }
      }
    }
    if (!keepPriorStatus(r)) continue;
    if (r.input || r.executing) {
      // A verified signal remains visible even when navigation is unsafe.
      r.canSend = false;
      continue;
    }
    if (!r.isBot) r.resting = true;
    if (old) {
      const prior = old.input || old.executing ? history.get(r.key)?.chat ?? old : old;
      for (const field of ["bucket", "started", "turn"]) r[field] = prior[field];
      // During a dispatch gap keep the displayed bucket, without turning
      // an old request into a fresh runtime signal on a different turn.
      if (!r.dispatchUnknown) r.state = old.state;
    } else {
      r.bucket = "idle";
      r.turn = transition(r).turn;
    }
    r.canSend = false;
  }
  result.rows = rows;
  if (result.directoryFailed || result.directoryIncomplete) {
    for (const alert of host.alerts || [])
      if (!result.names.includes(alert.name)) result.alerts.push(alert);
    for (const name of host.names) {
      if (result.names.includes(name)) continue;
      result.names.push(name);
      result.failedBots.push(name);
      result.failedChats.push(name);
    }
  }
  for (const row of rows)
    if (row.isBot && row.stale && !result.names.includes(row.name))
      result.names.push(row.name);
  return keys;
}

// Advance once per completed host poll. Rendering, changing filters and
// re-reading a snapshot cannot turn one slow poll into a persistent outage.
function trackFailures(streaks, result, listed, failed) {
  const d = result.diagnostics;
  // Include cached rows restored by mergeRows, which the collector cannot see.
  let unknown = 0;
  d.unverifiedRows = 0;
  for (const row of result.rows) {
    if (row.statusUnknown) unknown++;
    if (row.stale || row.statusUnknown) d.unverifiedRows++;
  }
  const widespread = (count, total) => count >= 2 || (count > 0 && count === total);
  const affected = result.directoryFailed || result.directoryIncomplete ||
    result.statusPartial || widespread(failed, listed) ||
    widespread(unknown, result.rows.length);
  d.consecutive = affected ? (streaks.get(result.envId) || 0) + 1 : 0;
  streaks.set(result.envId, d.consecutive);
}

function collectionWarning(h, lang) {
  if (h.online == null) return "";
  const m = messages[lang];
  const failures = h.diagnostics.failures;
  const explicit = failures.cliMissing ? "cliMissing" :
    Object.keys(failures).find(code => code.startsWith("cli") && code !== "cliTimeout");
  const reason = !h.online ? m.offline :
    h.directoryFailed ? m.directoryFailed :
    h.diagnostics.consecutive >= 3 ? m.partial : "";
  if (!reason && !explicit) return "";
  const detail = explicit || h.error || (failures.cliTimeout && "cliTimeout");
  return [machine(h.env, lang), reason, m[detail]].filter(Boolean).join(" · ");
}

export function start(orca, run = cli) {
  let settings,
    filters = normalizeFilters(),
    filterWarning = "",
    generation = 0,
    configured,
    settingsWarning = "",
    retryTimer,
    retryDelay = 1000,
    hosts = [],
    list = [],
    last = 0,
    discovery,
    discoveryFailed = false,
    timer,
    batch,
    published,
    previousStatus,
    navigation,
    disposed = false,
    warning = "",
    storageWarning = "",
    saving = Promise.resolve(),
    writable = true,
    loaded = false,
    dirty = false,
    revision = 0;
  const history = new Map(),
    streaks = new Map(),
    baselines = new WeakMap(),
    triage = new Map(),
    sending = new Set(),
    closing = new Set();
  const lifetime = new AbortController();
  const pages = new Map();
  let locale;
  const lang = () => language(settings?.language, locale);
  const translate = (key) => messages[lang()][key];
  const call = async (env, args, signal = lifetime.signal) => {
    if (!configured) throw Error(translate("settingsFailed"));
    signal = AbortSignal.any([signal, configured.signal]);
    signal.throwIfAborted();
    try {
      return await run(settings.orcaCliPath)(env, args, signal);
    } catch (e) {
      if (e.code?.startsWith?.("cli") && translate(e.code))
        e.message = translate(e.code);
      throw e;
    }
  };
  const combined = (signal) =>
    signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
  function step(r, baseline, action) {
    const old = history.get(r.key),
      now = Date.now();
    const s = transition(r, old, now, action);
    const before = old?.chat ?? old, after = s.chat ?? s;
    if (
      (before?.dismissed || before?.bucket === "viewed" ||
        after.dismissed || after.bucket === "viewed") &&
      (before?.dismissed !== after.dismissed ||
        before?.bucket !== after.bucket ||
        before?.turn !== after.turn ||
        before?.away !== after.away ||
        before?.viewedAt !== after.viewedAt)
    )
      dirty = true;
    r.bucket = s.bucket;
    r.started = s.started;
    r.turn = s.turn;
    if (
      action === "clear" ||
      action === "view" ||
      (s.dismissed && !old?.dismissed)
    )
      reconcile(r, { op: action || "clear" });
    if (!action) reconcile(r);
    const snoozed = triage.get(r.key)?.snoozedUntil > now;
    // Defer only an otherwise eligible notice, keeping no message content.
    // Recovery must confirm the same turn and bucket before consuming cooldown.
    const title = configured && notice(r, s, old, settings, now, baseline || !!action || snoozed, lang());
    const pendingNotice = !!(title && r.itemsUnknown && s.bucket !== "needs_you");
    const notified = title && !pendingNotice ? now : old?.notified;
    history.set(r.key, { ...s, pendingNotice, notified });
    if (title && !pendingNotice) {
      const { signal } = configured;
      orca.host
        .call(
          "notifications.show",
          {
            title,
            body: notificationBody(
              r,
              lang(),
              settings.hideNotificationDetails === true,
            ),
          },
          { signal },
        )
        .catch(() => {
          if (!signal.aborted) warning = "notifyFailed";
        });
    }
  }
  function reconcile(r, action) {
    const old = triage.get(r.key);
    if (!old && !action) return false;
    const t = triageState(r, old, Date.now(), action);
    if (Object.keys(t).length) triage.set(r.key, t);
    else triage.delete(r.key);
    if (JSON.stringify(old || {}) !== JSON.stringify(t)) dirty = true;
  }
  function persist(signal = lifetime.signal) {
    if (!dirty || disposed || !loaded || !writable) return saving;
    dirty = false;
    saving = saving.then(async () => {
      if (signal.aborted || disposed) {
        dirty = true;
        return;
      }
      try {
        const value = packInbox(history, triage);
        signal.throwIfAborted();
        await orca.storage.set("inbox.v2", value);
        if (storageWarning) {
          storageWarning = "";
          publish();
        }
      } catch {
        dirty = true;
        if (!disposed && !storageWarning) {
          storageWarning = "saveFailed";
          publish();
        }
      }
    });
    return saving;
  }
  // Paired bots can use local artwork without permission to read their SSH
  // portraits. Check the worker's own record for both hashes and image bytes.
  function canShowAvatar(envId, portrait) {
    return configured && settings.preferCustomAvatar !== false &&
      (envId === "local" || settings.fetchRemoteAvatars === true || portrait?.assigned === true);
  }
  function snapshot() {
    const flags = (r) => {
      const t = triage.get(r.key) || {};
      return {
        pinned: !!t.pinnedAt,
        pinnedAt: t.pinnedAt ?? null,
        snoozedUntil: t.snoozedUntil ?? null,
        settled: !!t.settledTurn,
        reactivated: !!t.activeTurn,
      };
    };
    const visible = configured ? hosts : [];
    // Keep a saved selection inert across a cold or incomplete discovery.
    // Never use the stored ID to start a poll before the host is confirmed.
    const pendingHost =
      configured && filters.host !== "all" &&
      !visible.some((h) => h.envId === filters.host);
    const cliMissing = visible.some(
      (h) => h.envId === "local" && h.diagnostics?.failures.cliMissing,
    );
    const sessions = visible.flatMap((h) =>
      h.rows.map((r) => ({
        ...r,
        ...flags(r),
        ...(!r.name && { name: r.project || translate(r.isBot ? "worker" : "project") }),
        ...(!r.title && {
          title: translate(r.home ? "home" : "session"),
        }),
        ...(r.dispatching && { title: translate("dispatching") }),
        offline: !h.online || !!r.stale || !!r.statusUnknown,
        ...((r.stale || r.statusUnknown || r.ownershipUnknown) && {
          incomplete: true,
        }),
        ...(r.isBot && {
          botName: r.name,
          chatId: r.id,
          isHome: r.home,
          envId: h.envId,
          closeBlocked: closeBlocked(r),
          cleanupBlocked: cleanupBlocked(r),
        }),
      })),
    );
    return json({
      lang: lang(),
      filters: { scope: filters.scope, host: configured ? filters.host : "all" },
      pendingHost: !!pendingHost,
      messages: messages[lang()],
      hosts: visible.map(
        ({ rows, alerts, avatars, projectImages, lifetime, alias, owners, ...h }) => ({
          ...h,
          error: h.error ? translate(h.error) : "",
          avatarHashes: Object.fromEntries(Object.entries(h.avatarHashes || {})
            .filter(([name]) => canShowAvatar(h.envId, avatars?.[name]))),
        }),
      ),
      ...sessionSummary(sessions),
      cliMissing,
      loading: visible.some((h) => h.online == null) || (!!discovery && !last),
      preferCustomAvatar: !!configured && settings.preferCustomAvatar !== false,
      incomplete:
        !configured ||
        discoveryFailed ||
        hosts.some((h) => h.online === false || h.partial),
      unassignedInput: visible.some(h => h.alerts?.length),
      warning: [
        translate(settingsWarning),
        discoveryFailed &&
          translate(list.length ? "discoveryCached" : "discoveryFailed"),
        translate(warning),
        translate(filterWarning),
        translate(storageWarning),
        ...visible.flatMap((h) => (h.alerts || []).map(({ name, input, conflict, unidentified }) =>
          [machine(h.env, lang()), name, translate(conflict ? "itemOwnerMismatch" :
            unidentified ? "unidentifiedInput" : "missingHome").replace("{n}", input.count),
            truncate(input.text, 88)].filter(Boolean).join(" · "),
        )),
        ...visible.map(h => collectionWarning(h, lang())),
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  function prepareSnapshot() {
    const data = snapshot();
    const raw = JSON.stringify(data),
      bytes = Buffer.byteLength(raw);
    if (bytes > 900000) {
      const chunks = [];
      // Even fully escaped text fits under the 1 MiB response limit.
      for (let i = 0; i < raw.length; i += 180000)
        chunks.push(raw.slice(i, i + 180000));
      pages.set(++revision, chunks);
      if (pages.size > 2) pages.delete(pages.keys().next().value);
      published = { revision, chunks: chunks.length };
    } else published = data;
    return { data, bytes };
  }
  function publish() {
    if (disposed) return;
    const visible = configured ? hosts : [];
    const { data, bytes } = prepareSnapshot();
    orca.panels.post("state", bytes < 250000 ? data : null);
    const counts = ["interrupted", "needs_you", "review", "working"].map(
      (k) => [translate(labels[k]), data.counts[k]],
    );
    const text = truncate(
      (visible.some((h) => h.alerts?.length) ? "⚠ " : "") +
        counts.map((x) => x.join(" ")).join(" · ") +
        (visible.some((h) => h.online === false) ? " · " + translate("barOffline") : ""),
      64,
    );
    const status = {
      id: "hub-status",
      visible: true,
      text,
      tooltip: truncate(
        visible
          .filter(
            (h) =>
              h.env === "local" ||
              !h.online ||
              h.names.length > 0 ||
              h.rows.length > 0,
          )
          .map(
            (h) =>
              machine(h.env, lang()) +
              " · " +
              h.names.length +
              " " +
              translate(h.names.length === 1 ? "oneBot" : "bot") +
              " · " +
              (h.online
                ? translate(h.partial ? "verifying" : "online")
                : h.error
                  ? translate("unreachable")
                  : translate("connecting")),
          )
          .join("\n"),
        256,
      ),
    };
    const identity = JSON.stringify(status);
    if (identity !== previousStatus) {
      previousStatus = identity;
      orca.host
        .call("statusBar.update", status, { signal: lifetime.signal })
        .catch(() => {
          previousStatus = null;
        });
    }
  }
  const poll = collector(
    call,
    (result) => {
      const h = hosts.find((x) => x.envId === result.envId);
      if (!h || disposed || !configured) return;
      if (result.online) {
        // mergeRows appends inferred and previously visible names.
        const listed = result.names.length, failed = result.failedBots.length;
        const keys = mergeRows(h, result, history);
        trackFailures(streaks, result, listed, failed);
        if (!result.partial) {
          for (const map of [history, triage])
            if (pruneMissing(map, h.envId, keys, result.at)) dirty = true;
        }
        // A partial first poll may not have reached all rows yet. Silence
        // each first observation until the first complete census.
        if (!h.at) baselines.set(h, new Set());
        const baseline = baselines.get(h);
        for (const r of result.rows) {
          if (keepPriorStatus(r) && !r.input && !r.executing) {
            // Cancellation invalidates a deferred notice even when we
            // cannot advance the turn until a dispatch is verified.
            if (!r.stale && cancelled(r)) {
              const old = history.get(r.key);
              if (old?.pendingNotice) old.pendingNotice = false;
            }
            continue;
          }
          step(r, baseline && !baseline.has(r.key));
          baseline?.add(r.key);
        }
        if (!result.partial) baselines.delete(h);
        h.error = "";
        persist();
      }
      Object.assign(h, result);
      if (!batch) publish();
    },
    undefined,
    undefined,
    () => settings,
  );

  function saveFilters(value) {
    filters = value;
    saving = saving.then(async () => {
      try {
        await orca.storage.set(filterKey, value);
        if (filterWarning) {
          filterWarning = "";
          publish();
        }
      } catch {
        filterWarning = "filterSaveFailed";
        publish();
      }
    });
    return saving;
  }
  function sync(confirmed = false) {
    const names = environments(list, settings);
    const next = names.map((env) => {
      const entry = list.find((e) => e.name === env);
      const envId = entry?.id ?? "local";
      const prior = hosts.find((h) => h.envId === envId);
      if (prior?.env === env) return prior;
      return {
        env,
        envId,
        alias: entry?.alias,
        owners: prior?.owners ?? new Map(),
        names: prior?.names ?? [],
        alerts: prior?.alerts ?? [],
        diagnostics: prior?.diagnostics,
        rows: prior?.rows.map((r) => ({ ...r, env })) ?? [],
        lifetime: new AbortController(),
      };
    });
    for (const h of hosts)
      if (!next.includes(h)) {
        h.lifetime.abort();
        poll.cancel(h.envId);
      }
    hosts = next;
    // A missing host is authoritative only after discovery, or in local mode.
    if (
      (confirmed || settings.includeRemoteEnvironments === false) &&
      filters.host !== "all" &&
      !hosts.some((h) => h.envId === filters.host)
    )
      saveFilters({ scope: filters.scope, host: "all" });
  }
  function refresh(fresh = false) {
    if (disposed || !loaded) return;
    if (!configured) {
      if (fresh === true) return configure();
      return;
    }
    const { signal } = configured;
    sync();
    const jobs = hosts.map((h) => poll(h, fresh === true));
    if (batch) clearTimeout(batch.timer);
    const current = (batch = {});
    if (
      (fresh === true || Date.now() - last > 30000) &&
      settings.includeRemoteEnvironments !== false
    ) {
      if (!discovery)
        discovery = Promise.resolve()
          .then(() => call(null, ["environment", "list"], signal))
          .then(async (x) => {
            if (signal.aborted) return;
            if (!x || incompleteSource(x)) throw Error("INCOMPLETE_DISCOVERY");
            const candidate = validateEnvironments(x?.environments);
            const existing = new Set(hosts);
            // Scope and settings can hide a machine without unpairing it.
            const paired = new Set(candidate.map(e => e.id));
            for (const previous of list)
              if (!paired.has(previous.id)) {
                poll.forget(previous.id);
                streaks.delete(previous.id);
              }
            list = candidate;
            last = Date.now();
            discoveryFailed = false;
            warning = "";
            sync(true);
            await Promise.all(
              hosts.filter((h) => !existing.has(h)).map((h) => poll(h)),
            );
          })
          .catch(() => {
            if (!signal.aborted) discoveryFailed = true;
          })
          .finally(() => {
            if (signal.aborted) return;
            discovery = null;
            // Discovery may settle after the initial merge window and all polls.
            if (!batch) publish();
          });
      jobs.push(discovery);
    }
    function flush() {
      if (batch !== current) return;
      clearTimeout(current.timer);
      batch = null;
      publish();
    }
    current.timer = setTimeout(flush, 900);
    Promise.allSettled(jobs).then(flush);
  }
  function resolve(key) {
    const r = hosts.flatMap((h) => h.rows).find((x) => x.key === key);
    if (!r) throw Error(translate("changed"));
    return r;
  }
  function save(signal) {
    publish();
    return persist(signal);
  }
  async function action(
    {
      key,
      op,
      turn,
      targets,
      until,
      value,
      state,
      bucket,
      ticket,
    },
    signal = lifetime.signal,
  ) {
    signal.throwIfAborted();
    if (op === "cancelOpen") {
      if (navigation && navigation.ticket === ticket) navigation.abort();
      return;
    }
    if (!configured) throw Error(translate("settingsFailed"));
    if (op === "clearReviewAll" || op === "clearViewedAll") {
      const bucket = op === "clearReviewAll" ? "review" : "viewed";
      // A filtered panel sends exactly the turns visible at click time.
      const scope = targets && new Map(targets.map((t) => [t.key, t.turn]));
      for (const h of hosts)
        for (const row of h.rows) {
          if (
            !row.stale &&
            !row.statusUnknown &&
            row.bucket === bucket &&
            (!scope || scope.get(row.key) === row.turn)
          )
            step(row, true, "clear");
        }
      return save(signal);
    }
    const r = resolve(key);
    const h = hosts.find((h) => h.envId === r.envId);
    if (r.stale || r.statusUnknown) throw Error(translate("stale"));
    signal = AbortSignal.any([signal, h.lifetime.signal]);
    if (op === "done") op = "settle";
    const t = triage.get(key);
    const visibleBucket = publicBucket(r.bucket, t?.snoozedUntil, t?.settledTurn);
    if (
      (["settle", "snooze", "unsettle"].includes(op) &&
        (turn !== r.turn || state !== r.state || bucket !== visibleBucket)) ||
      (turn && turn !== r.turn && ["clear", "retry", "view"].includes(op))
    )
      throw Error(translate("turnChanged"));
    if (["pin", "settle", "snooze", "unsettle"].includes(op)) {
      // Authorize against the live row before clearing history or saving flags.
      if (op === "settle" && !canSettle(r)) throw Error(translate("busy"));
      if (op === "snooze" && !canSnooze(r))
        throw Error(translate("snoozeBlocked"));
      if (op === "snooze" && until !== null && !Number.isSafeInteger(until))
        throw Error(translate("invalidTime"));
      const dismissedHere =
        op === "settle" &&
        ["review", "viewed", "interrupted"].includes(r.bucket);
      if (dismissedHere) step(r, true, "clear");
      if (op === "unsettle" && t?.dismissedHere && t.settledTurn === r.turn) {
        const mark = history.get(key);
        if (mark?.turn === r.turn && mark.dismissed) {
          mark.dismissed = false;
          dirty = true;
          step(r, true);
        }
      }
      reconcile(r, { op, until, value, dismissedHere });
      return save(signal);
    }
    const id = r.id;
    if (op === "clear" || op === "view") {
      if (op === "view" && r.bucket !== "review") return;
      step(r, true, op);
      return save(signal);
    }
    if (!h.online) throw Error(translate("stale"));
    if (op === "open") {
      navigation?.abort();
      const current = (navigation = new AbortController());
      current.ticket = ticket;
      const started = performance.now();
      try {
        const result = await openTarget(
          r,
          orca.host,
          call,
          AbortSignal.any([current.signal, signal]),
          lang(),
        );
        return {
          ok: true,
          ...result,
          elapsedMs: Math.round(performance.now() - started),
        };
      } finally {
        if (current === navigation) navigation = null;
      }
    }
    if (op === "retry") {
      if (r.ownershipUnknown) throw Error(translate("ownershipUnknown"));
      if (
        !r.canSend ||
        r.bucket !== "interrupted" ||
        sending.has(key) ||
        turn !== r.turn
      )
        throw Error(translate("retryFailed"));
      sending.add(key);
      try {
        const live = await call(r.envId, ["agent", "list"], signal);
        if (incompleteSource(live)) throw Error(translate("notSent"));
        const a = live.agents.find(
          (x) => sessionId(x.orcaSessionId) === id && x.kind === "chat",
        );
        if (r.isBot) {
          const roster = await poll.actionCall(
            r.envId,
            ["bot", "chats", "--bot=" + r.name],
            signal,
          );
          const chat = roster.chats.find(
            (c) => sessionId(c.id) === id && !c.closed && c.closedAt == null,
          );
          if (
            (roster.bot != null && roster.bot !== r.name) ||
            incompleteSource(roster) ||
            !chat ||
            chat.lastActivityAt !== r.updated ||
            (chat.lastSaid != null && chat.lastSaid !== r.reply)
          )
            throw Error(translate("botUpdated"));
          if (!await poll.canResume(r, roster.chats, signal).catch(() => false))
            throw Error(translate("notSent"));
        }
        const current = resolve(key);
        if (
          !a ||
          !h.online ||
          current.ownershipUnknown ||
          !current.canSend ||
          current.isBot !== r.isBot ||
          current.botId !== r.botId ||
          (!r.isBot && a.updatedAt !== r.agentUpdated) ||
          !["done", "idle", "failed", "interrupted"].includes(a.state) ||
          current.turn !== turn ||
          current.bucket !== "interrupted"
        )
          throw Error(translate("notSent"));
        try {
          await call(r.envId, retryArgs(id, lang()), signal);
        } catch {
          throw Error(translate("retryUnknown"));
        }
        signal.throwIfAborted();
        if (resolve(key).turn === turn)
          await action({ key, op: "clear", turn }, signal).catch(() => {
            warning = "sent";
          });
      } finally {
        sending.delete(key);
      }
    }
  }
  const subscriptions = [];
  const handle = (name, fn) => subscriptions.push(orca.panels.handle(name, fn));
  handle("filters.set", async (input) => {
    const value = normalizeFilters(input);
    if (
      !configured ||
      value.scope !== input?.scope ||
      value.host !== input?.host ||
      (value.host !== "all" && value.host !== filters.host &&
        !hosts.some((h) => h.envId === value.host))
    )
      throw Error(translate("hostChanged"));
    const write = saveFilters(value);
    publish();
    await write;
    return true;
  });
  handle("state", (request) => {
    const requested = request?.locale;
    if (
      typeof requested === "string" &&
      requested &&
      language("auto", requested) !== locale
    ) {
      locale = language("auto", requested);
      const value = locale;
      saving = saving
        .then(() => orca.storage.set("locale", value))
        .catch(() => {
          storageWarning = "saveFailed";
          publish();
        });
      publish();
    }
    if (!published) prepareSnapshot();
    return published;
  });
  handle("state.chunk", ({ revision, index }) => {
    const chunk = pages.get(revision)?.[index];
    if (!Number.isSafeInteger(index) || typeof chunk !== "string")
      throw Error(translate("snapshotChanged"));
    return chunk;
  });
  handle("projectIcon", ({ envId, hash } = {}) => {
    const host = configured && hosts.find((h) => h.envId === envId);
    return { url: host?.projectImages?.get(hash) || "" };
  });
  handle("avatar", ({ envId, name, hash, sheet } = {}) => {
    const host = hosts.find((h) => h.envId === envId);
    if (!host?.avatars || !Object.hasOwn(host.avatars, name) ||
        !canShowAvatar(envId, host.avatars[name]) ||
        (hash && host.avatarHashes[name] !== hash)) return { url: "" };
    return avatarReply(host.avatars[name], sheet);
  });
  handle("act", async (p, { signal } = {}) =>
    json(await action(p, combined(signal))),
  );
  handle("bot.closeChats", async (input, { signal } = {}) => {
    const host = hosts.find(
      (h) => h.envId === (input?.envId ?? input?.machineId),
    );
    const ids = Array.isArray(input?.chatIds)
      ? input.chatIds.map(sessionId)
      : [];
    const keys = ids.map((id) =>
      JSON.stringify([host?.envId, input.botName, id]),
    );
    if (
      !configured ||
      !Array.isArray(input?.activity) ||
      keys.some((key) => closing.has(key)) ||
      host?.failedChats?.includes(input?.botName) ||
      host?.directoryFailed
    )
      return {
        ok: false,
        closedCount: 0,
        closedIds: [],
        skippedCount: 0,
        error: translate("closeLocked"),
      };
    const abort = host
      ? AbortSignal.any([combined(signal), host.lifetime.signal])
      : combined(signal);
    // A concurrent poll can remove a row while the close receipt is in flight.
    // Keep its exact key until we know which IDs the host actually closed.
    const originalKeys = new Map(
      host?.rows
        .filter((r) => r.isBot && r.name === input.botName)
        .map((r) => [sessionId(r.id), r.key]),
    );
    for (const key of keys) closing.add(key);
    try {
      const result = await closeChats(
        hosts,
        input,
        poll.actionCall,
        () => {
          if (!abort.aborted && configured && hosts.includes(host))
            poll(host, true);
        },
        abort,
        (h, bot, closed) => {
          if (abort.aborted || !configured || !hosts.includes(h)) return;
          poll.cancel(h.envId);
          const removed = new Set(closed);
          for (const id of removed) {
            history.delete(originalKeys.get(id));
            triage.delete(originalKeys.get(id));
          }
          h.rows = h.rows.filter((r) => {
            if (
              !r.isBot ||
              r.name !== bot ||
              !removed.has(sessionId(r.id))
            )
              return true;
            history.delete(r.key);
            triage.delete(r.key);
            return false;
          });
          dirty = true;
          save(abort);
        },
        lang(),
      );
      await saving;
      return result;
    } finally {
      for (const key of keys) closing.delete(key);
    }
  });
  handle("refresh", () => {
    refresh(true);
    return true;
  });
  subscriptions.push(
    orca.commands.register("hub.refresh", () => refresh(true)),
  );
  subscriptions.push(
    orca.commands.register("hub.open", async () => {
      await refresh(true);
      if (!configured) return;
      await call("local", [
        "plugin",
        "open",
        resolvePluginKey(),
        "--panel",
        "hub",
      ]);
    }),
  );
  let debounce;
  function scheduleLocal() {
    if (disposed || !configured) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (!disposed && loaded && configured) {
        const local = hosts.find(h => h.envId === "local");
        if (local) poll(local, "event");
      }
    }, 350);
  }
  subscriptions.push(
    ...[
      "agent.status.changed",
      "workspace.changed",
      "workspace.created",
      "workspace.removed",
    ].map((event) => orca.events.on(event, scheduleLocal)),
  );

  async function configure() {
    if (disposed || !loaded) return;
    const seq = ++generation;
    // Fence every refresh path before awaiting the host, including work that
    // started under a more permissive policy. Only the newest read can resume.
    clearInterval(timer);
    clearTimeout(retryTimer);
    clearTimeout(debounce);
    clearTimeout(batch?.timer);
    batch = discovery = null;
    configured?.abort();
    configured = null;
    pages.clear();
    for (const h of hosts) {
      h.lifetime.abort();
      poll.cancel(h.envId);
      h.at = 0;
      h.online = undefined;
      h.error = "";
      h.diagnostics = undefined;
      h.projectImages = undefined;
      h.avatars = {};
      h.avatarHashes = {};
    }
    if (hosts.length) publish();
    try {
      const candidate = await orca.settings.get();
      if (disposed || seq !== generation) return;
      if (!validSettings(candidate)) throw Error("INVALID_SETTINGS");
      settings = { ...candidate };
    } catch {
      if (disposed || seq !== generation) return;
      settingsWarning = "settingsFailed";
      retryTimer = setTimeout(configure, retryDelay);
      retryDelay = Math.min(60000, retryDelay * 2);
      publish();
      return;
    }
    configured = new AbortController();
    for (const h of hosts) h.lifetime = new AbortController();
    retryDelay = 1000;
    settingsWarning = warning = "";
    discoveryFailed = false;
    last = 0;
    refresh();
    timer = setInterval(
      refresh,
      1000 * Math.min(60, Math.max(3, settings.pollIntervalSeconds || 5)),
    );
  }
  const subscription = orca.settings.onDidChange(configure);
  async function initialize() {
    try {
      filters = normalizeFilters(await orca.storage.get(filterKey));
    } catch {
      filterWarning = "filterReadFailed";
    }
    try {
      const cached = await orca.storage.get("locale").catch(() => null);
      if (!locale && (cached === "zh-CN" || cached === "en")) locale = cached;
      const saved = await loadInbox(orca.storage);
      for (const [k, s] of saved.triage) triage.set(k, s);
      for (const [k, s] of saved.history) history.set(k, s);
    } catch {
      writable = false;
      storageWarning = "readFailed";
    }
    if (disposed) return;
    loaded = true;
    await configure();
  }
  initialize().catch(() => {
    warning = "initFailed";
    publish();
  });
  return {
    dispose() {
      if (disposed) return saving;
      disposed = true;
      configured?.abort();
      lifetime.abort();
      navigation?.abort();
      poll.dispose();
      clearInterval(timer);
      clearTimeout(retryTimer);
      clearTimeout(batch?.timer);
      clearTimeout(debounce);
      for (const listener of subscriptions) listener?.dispose?.();
      subscription?.dispose?.();
      return saving;
    },
  };
}
