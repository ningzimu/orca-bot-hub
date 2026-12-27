import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { createHash } from "node:crypto";
import { assemble } from "./model.mjs";
import { messages } from "./i18n.mjs";
const exec = promisify(execFile);
const AVATAR_NAMES = ["avatar.png", "avatar.jpg", "avatar.jpeg", "avatar.webp"];
const MAX_AVATAR_BYTES = 2_000_000;
const MAX_INLINE_BYTES = 120_000;
const REMOTE_AVATAR_TTL = 5 * 60 * 1000;

function detectImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return "image/jpeg";
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  )
    return "image/webp";
  return null;
}

function shrinkAvatarBuffer(file, buf, mime) {
  if (buf.length <= MAX_INLINE_BYTES) return { buf, mime };
  if (process.platform === "darwin") {
    const dir = mkdtempSync(join(tmpdir(), "bot-hub-thumb-"));
    try {
      const out = join(dir, "thumb.jpg");
      execFileSync(
        "sips",
        [
          "-Z",
          "128",
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "82",
          file,
          "--out",
          out,
        ],
        {
          stdio: "ignore",
          timeout: 3000,
        },
      );
      const small = readFileSync(out);
      if (small.length > 0 && small.length <= MAX_INLINE_BYTES)
        return { buf: small, mime: "image/jpeg" };
    } catch {
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return buf.length <= MAX_INLINE_BYTES ? { buf, mime } : null;
}

function avatarEntry(buf, mime) {
  const url = "data:" + mime + ";base64," + buf.toString("base64");
  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 12);
  return { url, hash };
}

export function readLocalAvatar(botHome, cache = new Map()) {
  if (!botHome || typeof botHome !== "string") return null;
  for (const name of AVATAR_NAMES) {
    const file = join(botHome, name);
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size === 0 || st.size > MAX_AVATAR_BYTES) continue;
      const prev = cache.get(file);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size)
        return prev.url;
      const raw = readFileSync(file);
      const mime = detectImageMime(raw);
      if (!mime) continue;
      const shrunk = shrinkAvatarBuffer(file, raw, mime);
      if (!shrunk) continue;
      const { url } = avatarEntry(shrunk.buf, shrunk.mime);
      cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, url });
      return url;
    } catch {}
  }
  return null;
}

export function createAvatarLoader(signal, execute = exec) {
  const localCache = new Map();
  const remoteCache = new Map();
  const inFlight = new Map();
  const hosts = new Map();

  function drain(env, queue) {
    while (queue.active < 2 && queue.waiting.length) {
      const job = queue.waiting.shift();
      if (signal.aborted || job.control.signal.aborted) continue;
      queue.active++;
      fetchAvatar(env, job).finally(() => {
        if (inFlight.get(job.cacheKey) === job.control)
          inFlight.delete(job.cacheKey);
        queue.active--;
        drain(env, queue);
      });
    }
    if (!queue.active) hosts.delete(env);
  }

  function triggerRemoteFetch(env, botHome, cacheKey) {
    if (
      signal.aborted ||
      inFlight.has(cacheKey) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(env) ||
      !botHome ||
      typeof botHome !== "string"
    )
      return;
    const control = new AbortController();
    inFlight.set(cacheKey, control);
    const queue = hosts.get(env) || { active: 0, waiting: [] };
    hosts.set(env, queue);
    queue.waiting.push({ botHome, cacheKey, control });
    drain(env, queue);
  }

  async function fetchAvatar(env, { botHome, cacheKey, control }) {
    const requestSignal = AbortSignal.any([signal, control.signal]);
    const payload = Buffer.from(botHome, "utf8").toString("base64");
    const remoteCmd =
      "python3 -c 'import base64,os,subprocess,sys,tempfile;p=base64.b64decode(sys.argv[1]).decode();" +
      'f=next((os.path.join(p,n) for n in ("avatar.png","avatar.jpg","avatar.jpeg","avatar.webp") if os.path.isfile(os.path.join(p,n)) and 0<os.path.getsize(os.path.join(p,n))<=2000000),None);' +
      'b=None\nif f:\n raw=open(f,"rb").read()\n if len(raw)<=120000: b=raw\n else:\n  d=tempfile.mkdtemp();o=os.path.join(d,"t.jpg")\n  try:\n   subprocess.run(["sips","-Z","128","-s","format","jpeg","-s","formatOptions","82",f,"--out",o],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3)\n   if os.path.isfile(o): b=open(o,"rb").read()\n  except Exception: pass\n  finally:\n   try: os.remove(o)\n   except Exception: pass\n   try: os.rmdir(d)\n   except Exception: pass\nif b and len(b)<=120000: sys.stdout.write(base64.b64encode(b).decode())\' ' +
      payload;
    try {
      const { stdout } = await execute(
        "ssh",
        [
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=2",
          "-o",
          "StrictHostKeyChecking=yes",
          env,
          remoteCmd,
        ],
        { timeout: 5500, maxBuffer: 512 * 1024, signal: requestSignal },
      );
      if (requestSignal.aborted) return;
      const raw = (stdout || "").trim();
      let entry = null;
      if (raw) {
        const buf = Buffer.from(raw, "base64");
        const mime = detectImageMime(buf);
        if (mime && buf.length <= MAX_INLINE_BYTES)
          entry = avatarEntry(buf, mime);
      }
      remoteCache.set(cacheKey, { entry, at: Date.now() });
    } catch {
      if (requestSignal.aborted) return;
      // A transient SSH failure shouldn't replace an existing portrait.
      remoteCache.set(cacheKey, {
        entry: remoteCache.get(cacheKey)?.entry,
        at: Date.now(),
      });
    }
  }

  function loadAvatars(env, ps, envId, alias, settings) {
    const avatars = Object.create(null);
    const avatarHashes = Object.create(null);
    if (
      signal.aborted ||
      settings.preferCustomAvatar === false ||
      (env !== "local" &&
        (settings.fetchRemoteAvatars !== true ||
          !alias ||
          !envId ||
          envId === "local"))
    )
      return { avatars, avatarHashes };
    const worktrees = (ps?.worktrees || []).filter(
      (w) => !w.hostId?.startsWith("runtime:") && w.botHome && w.bot && w.path,
    );
    for (const w of worktrees) {
      if (env === "local") {
        const url = readLocalAvatar(w.path, localCache);
        if (url) {
          avatars[w.bot] = url;
          avatarHashes[w.bot] = createHash("sha256")
            .update(url)
            .digest("hex")
            .slice(0, 12);
        }
      } else {
        const key = JSON.stringify([envId, w.bot, w.path]);
        const cached = remoteCache.get(key);
        if (cached?.entry) {
          avatars[w.bot] = cached.entry.url;
          avatarHashes[w.bot] = cached.entry.hash;
        }
        if (!cached || Date.now() - cached.at >= REMOTE_AVATAR_TTL)
          triggerRemoteFetch(alias, w.path, key);
      }
    }
    return { avatars, avatarHashes };
  }
  loadAvatars.cancel = (envId) => {
    if (!envId || envId === "local") localCache.clear();
    for (const [key, controller] of inFlight) {
      if (envId && JSON.parse(key)[0] !== envId) continue;
      controller.abort();
      inFlight.delete(key);
    }
    for (const queue of hosts.values())
      queue.waiting = queue.waiting.filter(
        (job) => !job.control.signal.aborted,
      );
    for (const key of remoteCache.keys())
      if (!envId || JSON.parse(key)[0] === envId) remoteCache.delete(key);
  };
  signal.addEventListener("abort", () => loadAvatars.cancel(), { once: true });
  return loadAvatars;
}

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
    cache = new Map();
  const lifetime = new AbortController();
  const loadAvatars = createAvatarLoader(lifetime.signal);
  async function collect({ env, envId, alias }, signal, limit, fresh) {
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
    async function paged(field, args, deadline = cutoff) {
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
            if (!(typeof id === "string" && id) && !Number.isSafeInteger(id))
              throw cliError("cliWrong");
            if (!values.has(id)) values.set(id, row);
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
      directoryIncomplete = incompleteSource(directory);
      const roster = directory.bots.filter((b) => {
        if (b?.client || b?.server) return false;
        if (typeof b?.name === "string" && b.name) return true;
        directoryIncomplete = true;
        return false;
      });
      const bots = roster.map(({ name }) => ({ name, chats: [], items: [] }));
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
          const key = JSON.stringify([envId, b.id, b.name]);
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
    const [work, agents, directory, workers] = await Promise.allSettled([
      source("worktrees", "worktree", "ps", "--limit", "10000"),
      source("agents", "agent", "list"),
      source("bots", "bot", "list").then(fetchBots),
      env === "local"
        ? paged("workers", ["orchestration", "worker-list"])
        : null,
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
    const rosterPartial =
      directory.status === "rejected" ||
      directoryIncomplete ||
      failedChats.size > 0;
    const w = workers.value;
    const statusPartial =
      !work.value ||
      !agents.value ||
      incompleteSource(ps) ||
      incompleteSource(a);
    const rows = assemble(
      env,
      ps,
      a.agents,
      bots,
      w?.workers,
      envId,
      statusPartial,
      rosterPartial,
    );
    const { avatars, avatarHashes } = loadAvatars(
      env,
      ps,
      envId,
      alias,
      settings(),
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
      rows,
      at: Date.now(),
    };
  }
  function cancel(envId) {
    startIndex.delete(envId);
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
  poll.cancel = cancel;
  poll.cancelAvatars = loadAvatars.cancel;
  poll.dispose = () => {
    lifetime.abort();
    for (const id of pending.keys()) cancel(id);
  };
  return poll;
}
export const retryArgs = (id, lang = "en") => [
  "agent",
  "send",
  "orca_session_id:" + id,
  messages[lang].retryPrompt,
];
