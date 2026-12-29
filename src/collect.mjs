import { execFile } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  accessSync,
  constants,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { createAvatarLoader, createProjectCatalog } from "./avatars.mjs";
import {
  assemble, closeBlocked, dispatchTargets, itemId, ownerConflict, requestsInput, sessionId,
} from "./model.mjs";
import { messages } from "./i18n.mjs";
export { createAvatarLoader };
const exec = promisify(execFile);

function cliError(code) {
  return Object.assign(Error(messages.en[code]), { code });
}

function cleanPath(input, home, vars) {
  if (typeof input !== "string") throw cliError("cliPath");
  let file = input.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
  if (vars) {
    file = file.replace(/%([^%]+)%/g, (_, key) => {
      const value = vars.get(key.toUpperCase());
      if (!value) throw cliError("cliPath");
      return value;
    });
  }
  if (file.startsWith("~/") || (vars && file.startsWith("~\\")))
    file = home + file.slice(1);
  if (!file || /[\0\r\n]/.test(file)) throw cliError("cliPath");
  return vars ? win32.normalize(file) : file;
}

function windowsDefaults(vars, home, execPath, absolute) {
  const candidates = [];
  const add = (root, suffix) => {
    if (absolute(root)) candidates.push(win32.join(root, suffix));
  };
  const bundled = "resources/bin/orca.exe";
  add(vars.get("ORCA_APP_RESOURCES_PATH"), "bin/orca.exe");
  if (absolute(execPath)) {
    const dir = win32.dirname(execPath);
    const resources = dir.match(/^(.+[\\/]resources)(?:[\\/]|$)/i)?.[1];
    add(resources ?? win32.join(dir, "resources"), "bin/orca.exe");
  }
  add(home, ".orca/cli/bin/orca.exe");
  const local = vars.get("LOCALAPPDATA") || win32.join(home, "AppData/Local");
  add(local, "Programs/Orca/" + bundled);
  add(local, "Orca/" + bundled);
  add(vars.get("PROGRAMFILES"), "Orca/" + bundled);
  return candidates;
}

// Windows file names are case insensitive. An install root on PATH can
// resolve "orca.exe" to the desktop app, even when the CLI is absent.
function desktopApp(file, execPath, resources) {
  if (!/^orca\.exe$/i.test(win32.basename(file))) return false;
  const dir = win32.dirname(file);
  const key = (value) => win32.normalize(value).toLowerCase();
  return (
    /^orca$/i.test(win32.basename(dir)) ||
    (execPath && key(file) === key(execPath)) ||
    (resources && key(dir) === key(win32.dirname(resources)))
  );
}

// Only auto-discovered candidates can fall through. An explicit override
// must never silently dispatch an operation to another installation.
export function resolveCli(
  configured,
  {
    platform = process.platform,
    env = process.env,
    home = homedir(),
    execPath = process.execPath,
    check = (file) => {
      if (!statSync(file).isFile()) throw cliError("cliPath");
      accessSync(file, constants.X_OK);
      if (platform !== "win32" && platform !== "linux") return;
      const target = realpathSync.native(file);
      if (
        platform === "win32" &&
        /^orca\.exe$/i.test(win32.basename(target)) &&
        existsSync(win32.join(win32.dirname(target), "resources", "app.asar"))
      )
        throw cliError("cliWindows");
      return target;
    },
  } = {},
) {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const vars = windows
    ? new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]))
    : null;
  // A leading slash alone still depends on the current drive on Windows.
  const absolute = (file) =>
    !!file &&
    path.isAbsolute(file) &&
    (!windows || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(file));
  if (absolute(vars?.get("USERPROFILE"))) home = vars.get("USERPROFILE");
  const explicit = configured != null && configured !== "";
  const hint = vars?.get("ORCA_CLI_COMMAND") ?? env.ORCA_CLI_COMMAND;
  const chosen =
    explicit || hint
      ? cleanPath(explicit ? configured : hint, home, vars)
      : null;
  if (chosen && windows && !/\.exe$/i.test(chosen))
    throw cliError("cliWindows");
  const command = windows
    ? "orca.exe"
    : platform === "linux"
      ? "orca-ide"
      : "orca";
  if (chosen && !absolute(chosen) && (explicit || chosen !== command))
    throw cliError("cliPath");
  const onPath = (name) =>
    (env.PATH || env.Path || vars?.get("PATH") || "")
      .split(path.delimiter)
      .map((dir) => windows ? dir.trim().replace(/^"(.*)"$/, "$1") : dir)
      .filter(absolute)
      .map((dir) => path.join(dir, name));
  const mac = "Applications/Orca.app/Contents/Resources/bin/orca";
  const candidates = chosen
    ? absolute(chosen)
      ? [chosen]
      : onPath(chosen)
    : platform === "darwin"
      ? ["/" + mac, path.join(home, mac), ...onPath("orca")]
      : platform === "linux"
        ? [
            ...onPath("orca-ide"),
            path.join(home, ".local/bin/orca-ide"),
            path.join(home, ".orca/cli/bin/orca"),
          ]
        : windows
          ? [
              ...windowsDefaults(vars, home, execPath, absolute),
              ...onPath("orca.exe"),
            ]
          : [];
  const unsafe = (file) =>
    windows
      ? !/\.exe$/i.test(file) ||
        desktopApp(file, execPath, vars.get("ORCA_APP_RESOURCES_PATH"))
      : platform === "linux" &&
        /^\/(?:usr\/)?bin\/orca$/.test(posix.normalize(file));
  let failure;
  for (const file of new Set(candidates)) {
    try {
      if (unsafe(file)) continue;
      const target = check(file);
      if (typeof target === "string" && target !== file && unsafe(target))
        continue;
      return file;
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "cliWindows") failure = e;
    }
  }
  throw cliError(
    failure?.code === "EACCES"
      ? "cliDenied"
      : failure?.code === "EPERM"
        ? "cliBlocked"
        : chosen || failure
          ? "cliPath"
          : "cliMissing",
  );
}

const parseOutput = (stdout) =>
  JSON.parse(String(stdout).replace(/^\uFEFF/, ""));

export function cli(path, execute = exec) {
  return async (env, args, signal) => {
    const closing =
      args[0] === "bot" && args[1] === "chats" && args[2] === "close";
    const file = resolveCli(path);
    let operation;
    try {
      // Never allow inherited pairing variables to redirect local reads or writes.
      const childEnv = { ...process.env };
      for (const key of Object.keys(childEnv))
        if (/^ORCA_(ENVIRONMENT|PAIRING_CODE)$/i.test(key)) delete childEnv[key];
      operation = execute(
        file,
        [
          ...args,
          ...(env && env !== "local" ? ["--environment=" + env] : []),
          "--json",
        ],
        {
          env: childEnv,
          timeout: closing ? 30000 : env && env !== "local" ? 11000 : 6000,
          signal,
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      const { stdout } = await operation;
      let x;
      try {
        x = parseOutput(stdout);
      } catch {
        throw cliError("cliJson");
      }
      if (x?.ok === false) throw Object.assign(Error(), { stdout });
      if (x?.ok !== true || !x.result || typeof x.result !== "object")
        throw cliError("cliWrong");
      return x.result;
    } catch (e) {
      // execFile can reject on AbortError before the OS reaps its child.
      const child = operation?.child;
      if (signal?.aborted && child?.pid && child.exitCode == null && child.signalCode == null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => {
            child.off("close", closed);
            resolve();
          }, 250);
          function closed() {
            clearTimeout(timer);
            resolve();
          }
          child.once("close", closed);
        });
      }
      if (closing && !e.killed && !signal?.aborted) {
        // 1.4.321 exits 1 if even one chat was refused. Keep the receipt.
        let receipt;
        try {
          receipt = parseOutput(e.stdout);
        } catch {}
        if (e.code === 1 && receipt?.ok === true && receipt.result?.chats)
          return receipt.result;
        const reason = receipt?.error;
        const detail = reason
          ? [reason.code, reason.message].join(" ")
          : [e.stdout, e.stderr].join(" ");
        if (
          /incompatible_runtime|method_not_found|unknown[ _-](?:command|method)|not[ _-]supported|unsupported|cannot close chats yet/i.test(
            detail,
          )
        )
          throw Object.assign(cliError("cliUpgrade"), { unsupported: true });
        if (/Run this on the computer the bot lives on/i.test(detail))
          throw cliError("cliRemote");
      }
      if (e.code === "cliJson" || e.code === "cliWrong") throw e;
      throw cliError(
        e.killed || signal?.aborted
          ? "cliTimeout"
          : e.code === "ENOENT"
            ? "cliMissing"
            : e.code === "EACCES"
              ? "cliDenied"
              : e.code === "EPERM"
                ? "cliBlocked"
                : "cliRequest",
      );
    }
  };
}

export function validateEnvironments(list) {
  if (!Array.isArray(list)) throw cliError("cliWrong");
  const ids = new Set(["local"]);
  const groups = new Map();
  for (const entry of list) {
    const { id, name } = entry ?? {};
    if (
      ![id, name].every(
        (s) => typeof s === "string" && s.trim() && !/[\0\r\n]/.test(s),
      ) ||
      ids.has(id)
    )
      throw cliError("cliWrong");
    ids.add(id);
    const key = name.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  const reserved = new Set(["local", messages["zh-CN"].local]);
  const taken = new Set([...reserved, ...groups.keys()]);
  return list.map(({ name, id }) => {
    const key = name.trim().toLowerCase();
    if (groups.get(key).length === 1 && !reserved.has(key))
      return { name, id, alias: name };
    let length = 4;
    const peers = groups.get(key).filter((other) => other !== id);
    while (
      length < id.length &&
      peers.some((other) => other.slice(-length) === id.slice(-length))
    )
      length++;
    let display = name + " · " + id.slice(-length);
    while (taken.has(display.toLowerCase())) display += "·";
    taken.add(display.toLowerCase());
    // Duplicate aliases cannot identify an SSH destination safely.
    return { name: display, id, originalName: name };
  });
}

export function environments(list, settings) {
  const filter = String(settings.remoteEnvironmentsFilter || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (settings.includeRemoteEnvironments === false) return ["local"];
  const names = list
    .filter(
      (e) =>
        !filter.length ||
        filter.includes(e.name) ||
        filter.includes(e.originalName),
    )
    .map((e) => e.name)
    .filter(Boolean);
  return [...new Set(["local", ...names])];
}

function errorCode(error, fallback = "cliRequest") {
  const code = error?.code;
  if (error?.name === "AbortError" || error?.name === "TimeoutError" ||
      code === "ETIMEDOUT" || code === "ABORT_ERR")
    return "cliTimeout";
  return typeof code === "string" && code.startsWith("cli") && Object.hasOwn(messages.en, code)
    ? code
    : fallback;
}

const warned = (page) => !!(page.partial || page.truncated || page.warnings?.length);
export const incompleteSource = (page) => warned(page) || !!page.nextCursor;
const paginationHint =
  /^Showing \d+ of \d+ (?:Dispatches|[Ii]tems), newest first; more are on later pages\. Follow page\.nextCursor with --cursor\.$/;

const concurrency = 4;
const itemTTL = 10000;

// Start with the normal discovery deadline. Only once the directory and
// cache hits are known can we size the Bot queue and move the host watchdog.
function pollBudget(local, platform, override, control) {
  const started = Date.now();
  const base = override ?? (local ? 5500 : 12000);
  const data = Math.floor(base * 0.8);
  const reserve = base - data;
  const ceiling = started + (local ? 20000 : 30000) - reserve;
  const minimum = override != null ? 0 : platform === "win32" ? 1500 : 1100;
  let timer;
  function arm(cutoff) {
    clearTimeout(timer);
    timer = setTimeout(
      () => control.abort(cliError("cliTimeout")),
      cutoff + reserve - Date.now(),
    );
  }
  arm(started + data);
  return {
    cutoff: started + data,
    reserve,
    minimum,
    extend(count) {
      const waves = Math.ceil(count / concurrency);
      // Allow timer jitter between waves, even when every slot times out.
      const target = Math.min(ceiling, Date.now() + waves * (minimum + 200));
      if (minimum && target > this.cutoff) {
        this.cutoff = target;
        arm(target);
      }
    },
    continuation() {
      // A cursor page is a new CLI process. Give it its own time slice,
      // bounded by the same absolute host ceiling as the first wave.
      if (!minimum) return this.cutoff;
      const target = Math.min(ceiling, this.cutoff + minimum + 200);
      if (target > this.cutoff) {
        this.cutoff = target;
        arm(target);
      }
      return this.deadline(1);
    },
    deadline(left) {
      const now = Date.now();
      const remaining = this.cutoff - now;
      // At the hard cap, skip work we cannot give a full slot. The next
      // poll serves skipped reads first, outside the complete cache.
      if (remaining < minimum) return now;
      const share = Math.floor(remaining / Math.ceil(left / concurrency));
      return now + Math.min(data, Math.max(minimum, share));
    },
    clear() { clearTimeout(timer); },
  };
}

export function collector(
  call,
  emit,
  timeout,
  remoteTimeout,
  settings = () => ({}),
  platform = process.platform,
) {
  const pending = new Map(),
    serviced = new Map(),
    continuations = new Map(),
    active = new Map(),
    nextBatch = new Map(),
    unresolved = new Map(),
    catalogs = new Map(),
    cache = new Map();
  let sequence = 0;
  const lifetime = new AbortController();
  const projectCatalog = createProjectCatalog();
  const loadAvatars = createAvatarLoader(lifetime.signal, exec, {
    cliPath: () => {
      try { return resolveCli(settings().orcaCliPath); } catch { return null; }
    },
  });
  // A missing page is not evidence that an outstanding question was answered.
  // Keep positive observations separate from the complete 10 s list cache.
  const identity = (envId, bot) => JSON.stringify(
    (typeof bot.id === "string" && bot.id.trim()) || Number.isSafeInteger(bot.id)
      ? [envId, "id", bot.id] : [envId, "name", bot.name],
  );
  function version({ version: value }) {
    if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  function compareVersions(a, b) {
    const left = version(a), right = version(b);
    return left != null && right != null ? left - right : 0;
  }
  const unsettled = link => link?.kind === "dispatch" && link.settledAt == null;
  // The same precedence applies within a page walk and across incomplete
  // polls. Keep a question first, then evidence of an unsettled dispatch.
  function signalPriority(i) {
    if (requestsInput(i)) return 2;
    if (i.closedAt != null || !["working", "in_progress"].includes(i.status) ||
        !Array.isArray(i.links)) return 0;
    return i.links.some(unsettled) ? 1 : 0;
  }
  function mergeSignals(a, b) {
    const first = signalPriority(a), second = signalPriority(b);
    if (!first || first !== second) return second > first ? b : a;
    // An overlapping copy cannot supply a missing revision by inference.
    if (version(a) != null && version(b) == null) [a, b] = [b, a];
    if (first !== 1) return a;
    const targets = item => item[dispatchTargets] ?? [sessionId(item.chat?.id ?? item.chatId)];
    const ids = new Set([...targets(a), ...targets(b)]);
    if (ids.size > 1) return { ...a, [dispatchTargets]: ids };
    // The same ref may have a new latest worker. Keep both observations
    // without accumulating duplicate links on repeated partial walks.
    const links = new Map();
    for (const link of [...a.links, ...b.links]) {
      if (!unsettled(link)) continue;
      const key = JSON.stringify([link.ref, link.latest, link.state, link.terminalState]);
      const old = links.get(key);
      if (!old || (link.startedAt ?? Infinity) < (old.startedAt ?? Infinity)) links.set(key, link);
    }
    return { ...a, links: [...links.values()] };
  }
  function retainRequests(key, bot, partial) {
    const prior = partial ? unresolved.get(key) : null;
    if (prior) {
      const seen = new Map(bot.items.map((i, index) => [itemId(i), index]));
      for (const i of prior.requests) {
        const index = seen.get(itemId(i));
        if (index == null) {
          bot.items.push(i);
          continue;
        }
        const current = bot.items[index];
        // A complete legacy list may have no versions. After a conflicting
        // read even those signals need a complete walk or a newer revision.
        const order = compareVersions(current, i);
        if (order < 0) bot.items[index] = i;
        else if (!order && (current.version != null || i.version != null || prior.partial))
          bot.items[index] = mergeSignals(current, i);
      }
    }
    const requests = bot.items.filter(signalPriority);
    // Keep only counts for unidentifiable and conflicting requests. A
    // missing page cannot clear a warning or transfer ownership.
    const conflicts = bot.conflicts.length || prior?.conflicts || 0;
    const unidentified = bot.unidentified || prior?.unidentified || 0;
    if (requests.length || conflicts || unidentified)
      unresolved.set(key, { requests, conflicts, unidentified, partial });
    else unresolved.delete(key);
  }
  // Refresh the oldest half early on large rosters. Count expired entries
  // against that allowance, but never defer cold reads or use expired data.
  function botQueue({ envId, rows = [] }, bots, mode, reused) {
    const now = Date.now();
    // A runtime request can precede the corresponding item. A row name
    // only affects scheduling, never cache identity or ownership.
    const asking = new Set(rows.filter(r => r.isBot && r.bucket === "needs_you").map(r => r.name));
    const entries = bots.map(bot => {
      const key = identity(envId, bot);
      const saved = cache.get(key);
      const age = saved ? now - saved.at : Infinity;
      const priority = unresolved.has(key) || continuations.has(key) || asking.has(bot.name);
      return { bot, key, saved, age, priority };
    });
    const ordinary = entries.filter(e => !e.priority).sort((a, b) => b.age - a.age);
    const batch = bots.length > concurrency && now >= (nextBatch.get(envId) || 0)
      ? Math.ceil(ordinary.length / 2) : 0;
    const early = new Set(ordinary.slice(0, batch).filter(e => e.age >= 4000));
    // Multiple debounced events must not immediately take the other half.
    if (early.size) nextBatch.set(envId, now + 4000);
    const queue = [];
    for (const entry of entries) {
      const { bot, saved, age, priority } = entry;
      queue.push({ bot, items: false, key: entry.key });
      if (mode === true || !saved || age >= itemTTL || early.has(entry) ||
          (priority && (age >= 3000 || (mode === "event" && asking.has(bot.name)))))
        queue.push({ bot, items: true, key: entry.key, priority });
      else {
        reused.set(bot, saved);
        bot.items = saved.items;
      }
    }
    // A skipped read keeps its place ahead of serviced reads, independent
    // of directory order. Reserve at most half the first wave for priority
    // reads so even permanently stuck requests take turns.
    const last = task => serviced.get(task.key)?.[task.items ? "items" : "chats"] ?? 0;
    queue.sort((a, b) => last(a) - last(b));
    const first = queue.filter(task => task.priority).slice(0, concurrency / 2);
    return [...first, ...queue.filter(task => !first.includes(task))];
  }
  // Keep permits across timeouts, poll cancellation and replacement. The
  // caller may stop waiting before an aborted child has actually exited.
  async function botRead(envId, args, signal, started) {
    let slots = active.get(envId);
    while (slots?.size >= concurrency) {
      signal.throwIfAborted();
      let stop;
      const canceled = new Promise((_, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener("abort", stop, { once: true });
      });
      try {
        await Promise.race([...slots, canceled]);
      } finally {
        signal.removeEventListener("abort", stop);
      }
      slots = active.get(envId);
    }
    signal.throwIfAborted();
    if (!slots) active.set(envId, slots = new Set());
    let release;
    const permit = new Promise(resolve => { release = resolve; });
    slots.add(permit);
    let timer;
    const free = () => {
      if (!slots.delete(permit)) return;
      clearTimeout(timer);
      signal.removeEventListener("abort", reap);
      if (!slots.size) active.delete(envId);
      release();
    };
    // A non-cooperative adapter must not deadlock future polls. Scale the
    // grace period down only for explicitly short custom polling budgets.
    const grace = Math.min(300, Math.floor((timeout ?? 5500) / 3));
    const reap = () => { timer = setTimeout(free, grace); };
    signal.addEventListener("abort", reap, { once: true });
    try {
      started?.();
      return await call(envId, args, signal);
    } finally {
      free();
    }
  }

  async function readPages(field, read, signal, bot, resume) {
    const values = new Map(),
      cursors = new Set();
    let cursor,
      partial = false;
    try {
      do {
        const page = await read(cursor);
        if (!Array.isArray(page?.[field])) throw cliError("cliWrong");
        if (bot && typeof page.bot === "string" && page.bot !== bot.name)
          throw cliError("cliWrong");
        for (const row of page[field]) {
          const id =
            field === "items"
              ? itemId(row)
              : (row?.dispatchId ??
                row?.taskId ??
                row?.id ??
                row?.orcaSessionId ??
                row?.terminal ??
                row?.terminalId);
          // Check ownership even for malformed rows. Unidentified
          // questions cannot be merged with or attached to a known item.
          if (bot && row && ownerConflict(bot, row)) {
            partial = true;
            if (requestsInput(row)) bot.conflicts.push(row);
            continue;
          }
          if (!(typeof id === "string" && id.trim()) && !Number.isSafeInteger(id)) {
            partial = true;
            if (bot && row && requestsInput(row)) bot.unidentified++;
            continue;
          }
          const previous = values.get(id);
          if (!previous) {
            values.set(id, row);
            continue;
          }
          if (isDeepStrictEqual(previous, row)) continue;
          // Only two comparable versions establish which copy wins.
          // Ambiguous overlap cannot clear a request or authorize a send.
          const order = bot && compareVersions(row, previous);
          if (order) {
            if (order > 0) values.set(id, row);
            continue;
          }
          partial = true;
          if (bot) values.set(id, mergeSignals(previous, row));
        }
        cursor = page.nextCursor;
        const continuing = typeof cursor === "string" && cursor.trim() !== "";
        // Only the exact CLI hint is harmless when we follow its cursor.
        let { warnings } = page;
        if (continuing && Array.isArray(warnings))
          warnings = warnings.filter(
            (w) => typeof w !== "string" || !paginationHint.test(w),
          );
        partial ||= warned({ ...page, warnings });
        if (cursor == null || cursor === "") break;
        if (!continuing || cursors.has(cursor)) {
          partial = true;
          break;
        }
        cursors.add(cursor);
        // Always check the newest page first. If a previous walk hit the
        // host cap, also advance its unread tail. A skipped middle means
        // this walk cannot resolve gaps, populate the cache or allow pruning.
        if (resume && cursors.size === 1 && cursor !== resume) {
          cursor = resume;
          cursors.add(cursor);
          partial = true;
        }
      } while (true);
    } catch (error) {
      signal.throwIfAborted();
      if (!cursors.size) throw error;
      const retryCursor = errorCode(error) === "cliTimeout" && cursor !== resume ? cursor : undefined;
      return { [field]: [...values.values()], partial: true, error, retryCursor };
    }
    return { [field]: [...values.values()], partial };
  }
  async function collect(host, signal, budget, mode, diagnostics) {
    const { env, envId, alias, names = [] } = host;
    const failedChats = new Set(),
      failedItems = new Set(),
      reused = new Map();
    let directoryIncomplete = false;
    function record(source, error) {
      const code = error ? errorCode(error, "failed") : "incomplete";
      const { failures, sources } = diagnostics;
      failures[code] = (failures[code] || 0) + 1;
      sources[source] = (sources[source] || 0) + 1;
    }
    async function readSource(args, deadline = budget.cutoff, started) {
      signal.throwIfAborted();
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw cliError("cliTimeout");
      const control = new AbortController();
      const combined = AbortSignal.any([signal, control.signal]);
      let timer = setTimeout(() => control.abort(), remaining);
      function acquired() {
        // Waiting for a canceled predecessor to exit is not part of the
        // replacement process's startup allowance.
        const minimum = Date.now() + budget.minimum;
        if (minimum > budget.cutoff) throw cliError("cliTimeout");
        if (deadline < minimum) {
          deadline = minimum;
          clearTimeout(timer);
          timer = setTimeout(() => control.abort(), budget.minimum);
        }
        started?.();
      }
      const canceled = new Promise((_, reject) =>
        combined.addEventListener("abort", () => reject(combined.reason), {
          once: true,
        }),
      );
      try {
        const page = await Promise.race([
          args[0] === "bot" && args[1] !== "list"
            ? botRead(envId, args, combined, acquired)
            : call(envId, args, combined),
          canceled,
        ]);
        if (Date.now() >= deadline) throw cliError("cliTimeout");
        return page;
      } finally {
        clearTimeout(timer);
        control.abort();
      }
    }
    const paged = (field, args, deadline = budget.cutoff, bot, started, resume) =>
      readPages(field, cursor => readSource(
        cursor ? [...args, "--cursor=" + cursor] : args,
        cursor && bot ? budget.continuation() : deadline,
        cursor ? undefined : started,
      ), signal, bot, resume);
    async function fetchBots(directory) {
      signal.throwIfAborted();
      directoryIncomplete = incompleteSource(directory);
      const roster = directory.bots.filter((b) => {
        if (b?.client || b?.server) return false;
        if (typeof b?.name === "string" && b.name) return true;
        directoryIncomplete = true;
        return false;
      });
      const bots = roster.map(({ id, name }) => ({ id, name, chats: [], items: [], conflicts: [], unidentified: 0 }));
      if (!directoryIncomplete) {
        const present = new Set(bots.map(b => identity(envId, b)));
        for (const map of [unresolved, cache, serviced, continuations])
          for (const key of map.keys())
            if (JSON.parse(key)[0] === envId && !present.has(key)) map.delete(key);
      }
      // Limit actual child processes, including cold item lookups.
      await runQueue(botQueue(host, bots, mode, reused));
      for (const b of bots) b.chatsFailed = failedChats.has(b.name);
      return bots;
    }
    async function runQueue(queue) {
      const count = queue.length;
      budget.extend(count);
      let cursor = 0;
      async function next() {
        while (cursor < count) {
          signal.throwIfAborted();
          const deadline = budget.deadline(count - cursor);
          const { bot: b, items, key } = queue[cursor++];
          const failed = items ? failedItems : failedChats;
          const started = () => {
            const times = serviced.get(key) || {};
            times[items ? "items" : "chats"] = ++sequence;
            serviced.set(key, times);
          };
          try {
            const bot = "--bot=" + b.name;
            if (!items) {
              const page = await readSource(["bot", "chats", bot], deadline, started);
              if (
                !Array.isArray(page?.chats) ||
                page.chats.some((v) => typeof v?.id !== "string" || !v.id) ||
                (page.bot != null && page.bot !== b.name)
              )
                throw cliError("cliWrong");
              if (incompleteSource(page)) {
                failed.add(b.name);
                record("chats");
              }
              b.chats = page.chats;
            } else {
              cache.delete(key);
              reused.delete(b);
              b.items = [];
              const page = await paged(
                "items",
                ["bot", "item", "list", bot],
                deadline,
                b,
                started,
                continuations.get(key),
              );
              signal.throwIfAborted();
              if (page.retryCursor) continuations.set(key, page.retryCursor);
              else continuations.delete(key);
              b.items = page.items;
              if (page.partial) {
                failed.add(b.name);
                record("items", page.error);
              } else cache.set(key, { items: page.items, at: Date.now() });
            }
          } catch (error) {
            signal.throwIfAborted();
            failed.add(b.name);
            record(items ? "items" : "chats", error);
          }
          if (items) retainRequests(key, b, failed.has(b.name));
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, count) }, next));
      signal.throwIfAborted();
    }
    // Each source has its own deadline within the host budget, including
    // directory discovery. One stalled command must not erase other results.
    const source = async (field, ...args) => {
      const value = await readSource(args);
      if (
        !Array.isArray(value?.[field]) ||
        value[field].some(
          (row) =>
            !row ||
            typeof row !== "object" ||
            (row.hostId != null && typeof row.hostId !== "string") ||
            (field === "worktrees" &&
              row.agents != null &&
              (!Array.isArray(row.agents) ||
                row.agents.some(
                  (agent) => !agent || typeof agent !== "object",
                ))),
        )
      )
        throw cliError("cliWrong");
      return value;
    };
    const worktrees = source("worktrees", "worktree", "ps", "--limit", "10000");
    // Optional decoration cannot invalidate a healthy poll. Start as soon as
    // workspace IDs are known and bound both CLI and image decoding time.
    const catalog = worktrees.then(async (ps) => {
      if (!ps.worktrees.some((w) => w.repoId && !w.botHome && !w.hostId?.startsWith("runtime:")))
        return;
      const prior = catalogs.get(envId);
      if (prior && Date.now() - prior.at < 30000) return prior;
      const duration = Math.min(env === "local" ? 800 : 1800, budget.cutoff - Date.now());
      if (duration <= 0) return prior;
      const stop = new AbortController();
      const token = AbortSignal.any([signal, stop.signal]);
      const timer = setTimeout(() => stop.abort(), duration);
      let result = prior;
      try {
        const load = async () => {
          const page = await call(envId, ["repo", "list"], token);
          if (!Array.isArray(page?.repos) || incompleteSource(page)) return prior;
          return projectCatalog(page.repos, token);
        };
        result = await Promise.race([load(), new Promise((resolve) =>
          token.addEventListener("abort", () => resolve(prior), { once: true }))]);
      } catch {
        // Older CLIs can still use the project name from worktree ps.
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
      if (!signal.aborted) catalogs.set(envId, { ...result, at: Date.now() });
      return result;
    });
    const [work, agents, directory, workers, icons] = await Promise.allSettled([
      worktrees,
      source("agents", "agent", "list"),
      source("bots", "bot", "list").then(fetchBots),
      env === "local"
        ? paged("workers", ["orchestration", "worker-list"])
        : null,
      catalog,
    ]);
    signal.throwIfAborted();
    const errors = [];
    for (const [source, result] of Object.entries({ worktrees: work, agents, directory, workers })) {
      if (result.status === "rejected") {
        record(source, result.reason);
        errors.push(errorCode(result.reason));
      } else if (result === directory) {
        if (directoryIncomplete) record(source);
      } else if (result.value && incompleteSource(result.value)) {
        record(source, result === workers ? result.value.error : undefined);
      }
    }
    if ([work, agents, directory].every((x) => x.status === "rejected"))
      throw cliError(errors[0]);
    const ps = work.value || { worktrees: [] };
    const a = agents.value || { agents: [] };
    const bots = directory.value || [];
    const directoryPartial = directory.status === "rejected" || directoryIncomplete;
    const rosterPartial = directoryPartial || failedChats.size > 0;
    const w = workers.value;
    const statusPartial =
      !work.value ||
      !agents.value ||
      incompleteSource(ps) ||
      incompleteSource(a);
    const { avatars, avatarHashes } = await loadAvatars(
      env,
      ps,
      envId,
      alias,
      settings(),
      Math.min(200, budget.cutoff + Math.floor(budget.reserve * 0.75) - Date.now()),
      // Keep locally assigned portraits for chats retained during directory outages.
      directoryPartial ? [...names.map(name => ({ name })), ...bots] : bots,
    );
    signal.throwIfAborted();
    // A chat/agent change can precede the corresponding item. Validate
    // the affected cache hits before computing transitions or notifications.
    const changed = new Set();
    if (reused.size && host.rows) {
      const previous = new Map(host.rows.map(r => [r.key, r]));
      const observed = assemble(env, ps, a.agents, bots, w?.workers, envId, statusPartial, rosterPartial);
      for (const row of observed) {
        if (!row.isBot) continue;
        const old = previous.get(row.key);
        if (!old || old.state !== row.state || old.updated !== row.updated ||
            old.agentUpdated !== row.agentUpdated || old.reply !== row.reply || old.ask !== row.ask ||
            old.interrupted !== row.interrupted || old.outcome !== row.outcome ||
            (mode === "event" && old.bucket === "interrupted"))
          changed.add(row.name);
      }
    }
    // A slow roster, another page or a late avatar can age an otherwise
    // valid hit. Each entry leaves reused before its one catch-up attempt.
    while (reused.size) {
      const queue = [];
      for (const [bot, saved] of reused) {
        const key = identity(envId, bot);
        if (changed.has(bot.name) || cache.get(key) !== saved || Date.now() - saved.at >= itemTTL)
          queue.push({ bot, key, items: true });
      }
      if (!queue.length) break;
      await runQueue(queue);
    }
    for (const bot of bots) {
      const key = identity(envId, bot);
      const saved = cache.get(key);
      if (!saved || Date.now() - saved.at < itemTTL) continue;
      // Even a fresh read can age out before a very large poll completes.
      // Only affirmative safety evidence survives, never a complete list.
      cache.delete(key);
      failedItems.add(bot.name);
      record("items", cliError("cliTimeout"));
      bot.itemChatIds = bot.items.map(i => i.chat?.id ?? i.chatId).filter(Boolean);
      bot.items = [];
      retainRequests(key, bot, true);
    }
    const alerts = [];
    for (const bot of bots) {
      const known = unresolved.get(identity(envId, bot));
      if (known?.unidentified)
        alerts.push({ name: bot.name, unidentified: true, input: { count: known.unidentified, text: "" } });
      if (known?.conflicts && !bot.conflicts.length)
        alerts.push({ name: bot.name, conflict: true, input: { count: known.conflicts, text: "" } });
    }
    const rows = assemble(
      env,
      ps,
      a.agents,
      bots,
      w?.workers,
      envId,
      statusPartial,
      rosterPartial,
      alerts,
      env === "local" && (!w || w.partial),
    );
    signal.throwIfAborted();
    const projectImages = new Map();
    for (const row of rows) {
      if (row.isBot) continue;
      const repo = icons.value?.projects?.get(row.projectId);
      if (!repo) continue;
      if (repo.name) row.project = repo.name;
      row.projectIcon = repo.icon;
      if (repo.icon.hash)
        projectImages.set(repo.icon.hash, icons.value.images.get(repo.icon.hash));
    }
    diagnostics.unverifiedRows = rows.filter(r => r.stale || r.statusUnknown).length;
    return {
      env,
      envId,
      online: true,
      errors,
      diagnostics,
      directoryFailed: directory.status === "rejected",
      directoryIncomplete,
      statusPartial,
      projectCount: ps.worktrees.filter(
        (w) => !w.bot && !w.hostId?.startsWith("runtime:"),
      ).length,
      names: bots.map((b) => b.name),
      partial: !!(
        errors.length ||
        rosterPartial ||
        failedItems.size ||
        statusPartial ||
        diagnostics.unverifiedRows ||
        w?.partial
      ),
      failedChats: [...failedChats],
      failedItems: [...failedItems],
      failedBots: [...new Set([...failedChats, ...failedItems])],
      avatars,
      avatarHashes,
      projectImages,
      alerts,
      rows,
      at: Date.now(),
    };
  }
  function cancel(envId) {
    nextBatch.delete(envId);
    catalogs.delete(envId);
    loadAvatars.cancel(envId);
    const job = pending.get(envId);
    pending.delete(envId);
    job?.control.abort();
    for (const map of [cache, continuations])
      for (const key of map.keys())
        if (JSON.parse(key)[0] === envId) map.delete(key);
  }
  function poll(target, mode = false) {
    if (lifetime.signal.aborted) return;
    const host =
      typeof target === "string" ? { env: target, envId: target } : target;
    const { env, envId } = host;
    const existing = pending.get(envId);
    if (existing) {
      if (mode === true) existing.again = true;
      else if (mode === "event") existing.again ??= "event";
      return existing.promise;
    }
    const control = new AbortController(),
      job = { control };
    pending.set(envId, job);
    const local = env === "local";
    const budget = pollBudget(local, platform, local ? timeout : remoteTimeout ?? timeout, control);
    const diagnostics = { failures: {}, sources: {} };
    const aborted = new Promise((_, reject) =>
      control.signal.addEventListener(
        "abort",
        () => reject(control.signal.reason),
        { once: true },
      ),
    );
    job.promise = Promise.race([
      collect(host, control.signal, budget, mode, diagnostics),
      aborted,
    ])
      .catch((e) => {
        const error = errorCode(e);
        if (!Object.keys(diagnostics.failures).length) {
          diagnostics.failures[error] = 1;
          diagnostics.sources.host = 1;
        }
        return { env, envId, online: false, error, errors: [error], diagnostics };
      })
      .then((result) => {
        if (pending.get(envId) === job) return emit(result);
      })
      .finally(() => {
        budget.clear();
        control.abort();
        if (pending.get(envId) === job) {
          pending.delete(envId);
          // Each caller waits for its own round, never an unbounded chain
          // of event-driven follow-ups.
          if (job.again) poll(host, job.again);
        }
      });
    return job.promise;
  }
  // Use the same process slots for action preflights as for background reads.
  poll.actionCall = (envId, args, signal) =>
    args[0] === "bot" && args[1] === "chats" && args[2]?.startsWith("--bot=")
      ? botRead(envId, args, signal)
      : call(envId, args, signal);
  poll.canResume = async (row, chats, signal) => {
    const { env, envId, name, botId: id } = row;
    const limit = env === "local" ? 6000 : 11000;
    const token = AbortSignal.any([signal, AbortSignal.timeout(limit)]);
    const bot = { name, id, chats, conflicts: [], unidentified: 0 };
    const deadline = Date.now() + limit;
    const read = (args, execute) => cursor => {
      token.throwIfAborted();
      if (Date.now() >= deadline) throw cliError("cliTimeout");
      return execute(envId, cursor ? [...args, "--cursor=" + cursor] : args, token);
    };
    const page = await readPages("items", read(["bot", "item", "list", "--bot=" + name], botRead), token, bot);
    token.throwIfAborted();
    if (page.partial) return false;
    bot.items = page.items;
    const alerts = [];
    // Reuse the normal chat/Home routing and dispatch precedence. An
    // incomplete preflight cannot mutate the poll cache or clear evidence.
    // Start with the local worker list unverified. Only unsettled links
    // routed to the selected chat (including Home fallback) require a read.
    const target = page => assemble(env, { worktrees: [] }, [], [bot], page?.workers,
      envId, false, false, alerts, env === "local" && !page).filter(r => r.id === row.id);
    let rows = target();
    if (rows.length !== 1 || alerts.length || rows[0].input) return false;
    if (env === "local" && rows[0].dispatchUnknown) {
      const workers = await readPages("workers", read(["orchestration", "worker-list"], call), token);
      token.throwIfAborted();
      if (workers.partial) return false;
      rows = target(workers);
    }
    return rows.length === 1 && !rows[0].executing && !closeBlocked(rows[0]);
  };
  // Settings and chat closes invalidate work in flight, not evidence.
  poll.cancel = cancel;
  poll.forget = (envId) => {
    cancel(envId);
    for (const map of [unresolved, serviced])
      for (const key of map.keys())
        if (JSON.parse(key)[0] === envId) map.delete(key);
  };
  poll.cancelAvatars = loadAvatars.cancel;
  poll.dispose = () => {
    lifetime.abort();
    for (const id of pending.keys()) cancel(id);
    unresolved.clear();
  };
  return poll;
}
export const retryArgs = (id, lang = "en") => [
  "agent",
  "send",
  "orca_session_id:" + id,
  messages[lang].retryPrompt,
];
