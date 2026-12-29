import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
import { assemble, ownerConflict, requestsInput } from "./model.mjs";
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
    try {
      // Never allow inherited pairing variables to redirect local reads or writes.
      const childEnv = { ...process.env };
      for (const key of Object.keys(childEnv))
        if (/^ORCA_(ENVIRONMENT|PAIRING_CODE)$/i.test(key)) delete childEnv[key];
      const { stdout } = await execute(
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
    extend(count) {
      const waves = Math.ceil(count / concurrency);
      // Allow timer jitter between waves, even when every slot times out.
      const target = Math.min(ceiling, Date.now() + waves * (minimum + 200));
      if (minimum && target > this.cutoff) {
        this.cutoff = target;
        arm(target);
      }
    },
    deadline(left) {
      const now = Date.now();
      const remaining = this.cutoff - now;
      // At the hard cap, skip work we cannot give a full slot. The next
      // poll rotates the queue and retries it outside the complete cache.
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
    startIndex = new Map(),
    nextBatch = new Map(),
    unresolved = new Map(),
    catalogs = new Map(),
    cache = new Map();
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
    bot.id == null ? [envId, "name", bot.name] : [envId, "id", bot.id],
  );
  const version = item => Number(item.version ?? -1);
  function retainRequests(key, bot, partial) {
    const id = (i) => i.uid ?? i.id ?? i.number;
    const prior = partial ? unresolved.get(key) : null;
    if (prior) {
      const seen = new Map(bot.items.map((i, index) => [id(i), index]));
      for (const i of prior.requests) {
        const index = seen.get(id(i));
        if (index == null) bot.items.push(i);
        else if (version(bot.items[index]) < version(i)) bot.items[index] = i;
      }
    }
    const requests = bot.items.filter(requestsInput);
    // Keep only the count of conflicting requests, scoped to the original
    // Bot ID. A missing page cannot clear the warning or transfer ownership.
    const conflicts = bot.conflicts.length || prior?.conflicts || 0;
    if (requests.length || conflicts) unresolved.set(key, { requests, conflicts });
    else unresolved.delete(key);
  }
  // Refresh the oldest half early on large rosters. Count expired entries
  // against that allowance, but never defer cold reads or use expired data.
  function botQueue({ envId, rows = [] }, bots, fresh) {
    const now = Date.now();
    const start = startIndex.get(envId) || 0;
    // A runtime request can precede the corresponding item. A row name
    // only affects scheduling, never cache identity or ownership.
    const asking = new Set(rows.filter(r => r.isBot && r.bucket === "needs_you").map(r => r.name));
    const entries = bots.map((_, i) => {
      const bot = bots[(i + start) % bots.length];
      const key = identity(envId, bot);
      const saved = cache.get(key);
      const age = saved ? now - saved.at : Infinity;
      return { bot, key, saved, age, priority: unresolved.has(key) || asking.has(bot.name) };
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
      queue.push({ bot, items: false });
      if (fresh || !saved || age >= itemTTL || early.has(entry) || (priority && age >= 3000))
        queue.push({ bot, items: true, key: entry.key, priority });
      else bot.items = saved.items;
    }
    // Reserve the first slots for known questions while preserving the
    // rotated order of the remaining chat and item reads.
    const first = queue.filter(task => task.priority).slice(0, concurrency);
    return [...first, ...queue.filter(task => !first.includes(task))];
  }
  async function collect(host, signal, budget, fresh, diagnostics) {
    const { env, envId, alias, names = [] } = host;
    const failedChats = new Set(),
      failedItems = new Set();
    let directoryIncomplete = false;
    function record(source, error) {
      const code = error ? errorCode(error, "failed") : "incomplete";
      const { failures, sources } = diagnostics;
      failures[code] = (failures[code] || 0) + 1;
      sources[source] = (sources[source] || 0) + 1;
    }
    async function readSource(args, deadline = budget.cutoff) {
      signal.throwIfAborted();
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw cliError("cliTimeout");
      const control = new AbortController();
      const combined = AbortSignal.any([signal, control.signal]);
      const timer = setTimeout(() => control.abort(), remaining);
      const canceled = new Promise((_, reject) =>
        combined.addEventListener("abort", () => reject(combined.reason), {
          once: true,
        }),
      );
      try {
        const page = await Promise.race([
          call(envId, args, combined),
          canceled,
        ]);
        if (Date.now() >= deadline) throw cliError("cliTimeout");
        return page;
      } finally {
        clearTimeout(timer);
        control.abort();
      }
    }
    async function paged(field, args, deadline = budget.cutoff, bot) {
      const values = new Map(),
        cursors = new Set();
      let cursor,
        partial = false;
      try {
        do {
          const page = await readSource(
            cursor ? [...args, "--cursor=" + cursor] : args,
            deadline,
          );
          if (!Array.isArray(page?.[field])) throw cliError("cliWrong");
          for (const row of page[field]) {
            const id =
              field === "items"
                ? (row?.uid ?? row?.id ?? row?.number)
                : (row?.dispatchId ??
                  row?.taskId ??
                  row?.id ??
                  row?.orcaSessionId ??
                  row?.terminal ??
                  row?.terminalId);
            if (!(typeof id === "string" && id.trim()) && !Number.isSafeInteger(id)) {
              partial = true;
              continue;
            }
            if (bot && ownerConflict(bot, row)) {
              // Isolate foreign items before deduplication. They must not
              // replace or resolve a known request with the same UID.
              partial = true;
              if (requestsInput(row)) bot.conflicts.push(row);
              continue;
            }
            const previous = values.get(id);
            if (!previous || (bot && version(row) > version(previous)))
              values.set(id, row);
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
        } while (true);
      } catch (error) {
        signal.throwIfAborted();
        if (!cursors.size) throw error;
        return { [field]: [...values.values()], partial: true, error };
      }
      return { [field]: [...values.values()], partial };
    }
    async function fetchBots(directory) {
      signal.throwIfAborted();
      directoryIncomplete = incompleteSource(directory);
      const roster = directory.bots.filter((b) => {
        if (b?.client || b?.server) return false;
        if (typeof b?.name === "string" && b.name) return true;
        directoryIncomplete = true;
        return false;
      });
      const bots = roster.map(({ id, name }) => ({ id, name, chats: [], items: [], conflicts: [] }));
      if (!directoryIncomplete) {
        const present = new Set(bots.map(b => identity(envId, b)));
        for (const map of [unresolved, cache])
          for (const key of map.keys())
            if (JSON.parse(key)[0] === envId && !present.has(key)) map.delete(key);
      }
      // Limit actual child processes, including cold item lookups.
      const queue = botQueue(host, bots, fresh);
      const count = queue.length;
      budget.extend(count);
      let cursor = 0;
      async function next() {
        while (cursor < count) {
          signal.throwIfAborted();
          const deadline = budget.deadline(count - cursor);
          const { bot: b, items, key } = queue[cursor++];
          const failed = items ? failedItems : failedChats;
          try {
            const bot = "--bot=" + b.name;
            if (!items) {
              const page = await readSource(["bot", "chats", bot], deadline);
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
              const page = await paged(
                "items",
                ["bot", "item", "list", bot],
                deadline,
                b,
              );
              signal.throwIfAborted();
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
      if (failedChats.size || failedItems.size)
        startIndex.set(envId, ((startIndex.get(envId) || 0) + 1) % roster.length);
      for (const b of bots) b.chatsFailed = failedChats.has(b.name);
      return bots;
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
    const alerts = [];
    for (const bot of bots) {
      if (bot.conflicts.length || !failedItems.has(bot.name)) continue;
      const count = unresolved.get(identity(envId, bot))?.conflicts;
      if (count) alerts.push({ name: bot.name, conflict: true, input: { count, text: "" } });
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
    startIndex.delete(envId);
    nextBatch.delete(envId);
    catalogs.delete(envId);
    loadAvatars.cancel(envId);
    const job = pending.get(envId);
    pending.delete(envId);
    job?.control.abort();
    for (const key of cache.keys())
      if (JSON.parse(key)[0] === envId) cache.delete(key);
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
      collect(host, control.signal, budget, mode === true, diagnostics),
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
          if (job.again) return poll(host, job.again);
        }
      });
    return job.promise;
  }
  // Settings and chat closes invalidate work in flight, not evidence.
  poll.cancel = cancel;
  poll.forget = (envId) => {
    cancel(envId);
    for (const key of unresolved.keys())
      if (JSON.parse(key)[0] === envId) unresolved.delete(key);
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
