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

function errorCode(error) {
  if (error?.name === "AbortError") return "cliTimeout";
  return /^cli/.test(error?.code) && Object.hasOwn(messages.en, error.code)
    ? error.code
    : "cliRequest";
}

const warned = (page) => !!(page.partial || page.truncated || page.warnings?.length);
export const incompleteSource = (page) => warned(page) || !!page.nextCursor;
const paginationHint =
  /^Showing \d+ of \d+ (?:Dispatches|[Ii]tems), newest first; more are on later pages\. Follow page\.nextCursor with --cursor\.$/;

export function collector(
  call,
  emit,
  timeout,
  remoteTimeout,
  settings = () => ({}),
) {
  const pending = new Map(),
    startIndex = new Map(),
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
    if (partial && unresolved.has(key)) {
      const seen = new Map(bot.items.map((i, index) => [id(i), index]));
      for (const i of unresolved.get(key)) {
        const index = seen.get(id(i));
        if (index == null) bot.items.push(i);
        else if (version(bot.items[index]) < version(i)) bot.items[index] = i;
      }
    }
    const requests = bot.items.filter(requestsInput);
    if (requests.length) unresolved.set(key, requests);
    else unresolved.delete(key);
  }
  async function collect({ env, envId, alias, names = [] }, signal, limit, fresh) {
    const failedChats = new Set(),
      failedItems = new Set();
    let directoryIncomplete = false;
    // A hung Bot must lose its own slot before the whole host times out.
    const cutoff = Date.now() + Math.floor(limit * 0.8);
    async function readSource(args, deadline = cutoff) {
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
    async function paged(field, args, deadline = cutoff, bot) {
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
        partial = true;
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
      const start = startIndex.get(envId) || 0;
      const count = roster.length * 2;
      let cursor = 0;
      async function next() {
        while (cursor < count) {
          signal.throwIfAborted();
          const task = cursor++,
            index = (start + (task >> 1)) % roster.length,
            b = roster[index];
          const key = identity(envId, b);
          const items = task % 2 === 1;
          const failed = items ? failedItems : failedChats;
          // Reserve time for later waves. Rotate after failures so a long
          // roster cannot strand the same tail across consecutive polls.
          const now = Date.now();
          const waves = Math.min(4, Math.ceil((count - task) / 4));
          const deadline = now + Math.floor((cutoff - now) / waves);
          try {
            const bot = "--bot=" + b.name;
            const saved = items && !fresh && cache.get(key);
            if (!items) {
              const page = await readSource(["bot", "chats", bot], deadline);
              if (
                !Array.isArray(page?.chats) ||
                page.chats.some((v) => typeof v?.id !== "string" || !v.id) ||
                (page.bot != null && page.bot !== b.name)
              )
                throw cliError("cliWrong");
              if (incompleteSource(page)) failed.add(b.name);
              bots[index].chats = page.chats;
            } else if (saved && now - saved.at < 10000) {
              bots[index].items = saved.items;
            } else {
              cache.delete(key);
              const page = await paged(
                "items",
                ["bot", "item", "list", bot],
                deadline,
                bots[index],
              );
              signal.throwIfAborted();
              bots[index].items = page.items;
              if (page.partial) failed.add(b.name);
              else cache.set(key, { items: page.items, at: Date.now() });
            }
          } catch {
            signal.throwIfAborted();
            failed.add(b.name);
          }
          if (items) retainRequests(key, bots[index], failed.has(b.name));
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, count) }, next));
      signal.throwIfAborted();
      if (failedChats.size || failedItems.size)
        startIndex.set(envId, (start + 1) % roster.length);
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
      const budget = Math.min(env === "local" ? 800 : 1800, cutoff - Date.now());
      if (budget <= 0) return prior;
      const stop = new AbortController();
      const token = AbortSignal.any([signal, stop.signal]);
      const timer = setTimeout(() => stop.abort(), budget);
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
    const errors = [work, agents, directory, workers]
      .filter((x) => x.status === "rejected")
      .map((x) => errorCode(x.reason));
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
      Math.min(200, cutoff + Math.floor(limit * 0.15) - Date.now()),
      // Keep locally assigned portraits for chats retained during directory outages.
      directoryPartial ? [...names.map(name => ({ name })), ...bots] : bots,
    );
    return {
      env,
      envId,
      online: true,
      errors,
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
        rows.some((r) => r.stale || r.statusUnknown) ||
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
    catalogs.delete(envId);
    loadAvatars.cancel(envId);
    const job = pending.get(envId);
    pending.delete(envId);
    job?.control.abort();
    for (const key of cache.keys())
      if (JSON.parse(key)[0] === envId) cache.delete(key);
  }
  function poll(target, fresh = false) {
    if (lifetime.signal.aborted) return;
    const host =
      typeof target === "string" ? { env: target, envId: target } : target;
    const { env, envId } = host;
    const existing = pending.get(envId);
    if (existing) {
      if (fresh === true) existing.again = true;
      return existing.promise;
    }
    const control = new AbortController(),
      job = { control };
    pending.set(envId, job);
    const limit =
      env === "local" ? (timeout ?? 5500) : (remoteTimeout ?? timeout ?? 12000);
    const timer = setTimeout(
      () => control.abort(cliError("cliTimeout")),
      limit,
    );
    const aborted = new Promise((_, reject) =>
      control.signal.addEventListener(
        "abort",
        () => reject(control.signal.reason),
        { once: true },
      ),
    );
    job.promise = Promise.race([
      collect(host, control.signal, limit, fresh === true),
      aborted,
    ])
      .catch((e) => ({
        env,
        envId,
        online: false,
        error: errorCode(e),
        errors: [errorCode(e)],
      }))
      .then((result) => {
        if (pending.get(envId) === job) return emit(result);
      })
      .finally(() => {
        clearTimeout(timer);
        control.abort();
        if (pending.get(envId) === job) {
          pending.delete(envId);
          if (job.again) return poll(host, true);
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
