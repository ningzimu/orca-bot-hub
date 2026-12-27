import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPresets, digest } from "./mascots.mjs";

const exec = promisify(execFile);
const names = ["avatar.png", "avatar.jpg", "avatar.jpeg", "avatar.webp"];
const maxInput = 2 * 1024 * 1024;
const maxInline = 512 * 1024;
const maxConfig = 256 * 1024;
const remoteTTL = 5 * 60 * 1000;

function mime(bytes) {
  if (bytes.length < 12) return;
  if (bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a)
    return "image/png";
  if (bytes.readUIntBE(0, 3) === 0xffd8ff) return "image/jpeg";
  if (bytes.readUInt32BE(0) === 0x52494646 && bytes.readUInt32BE(8) === 0x57454250)
    return "image/webp";
}

async function jpeg(bytes, signal) {
  const dir = mkdtempSync(join(tmpdir(), "bot-hub-thumb-"));
  try {
    const input = join(dir, "input"), output = join(dir, "thumb.jpg");
    writeFileSync(input, bytes);
    await exec("sips", [
      "-Z", "128", "-s", "format", "jpeg", "-s", "formatOptions", "82",
      input, "--out", output,
    ], { timeout: 3000, signal });
    return readFileSync(output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function inline(bytes) {
  const type = mime(bytes);
  if (!type || bytes.length > maxInline) return null;
  return { url: "data:" + type + ";base64," + bytes.toString("base64") };
}

// One queue for local and paired uploads. Wait for a slot before reading
// local files, so a cold start doesn't hold every full-size image in memory.
function thumbnails({ Image = globalThis.Bun?.Image, platform = process.platform }) {
  const waiting = [];
  let active = 0;
  async function convert(source, signal) {
    if (signal.aborted) return null;
    const bytes = typeof source === "string" ? readFileSync(source) : source;
    if (bytes.length > maxInput || !mime(bytes)) return null;
    if (typeof Image === "function") {
      const result = await new Image(bytes, { maxPixels: 4_000_000 })
        .resize(128, 128, { fit: "inside" })
        .webp({ quality: 82 })
        .toBuffer();
      return inline(Buffer.from(result));
    }
    if (bytes.length > 120_000 && platform === "darwin") {
      try { return inline(await jpeg(bytes, signal)); } catch {}
    }
    return inline(bytes);
  }
  function drain() {
    while (active < 2 && waiting.length) {
      const { source, signal, resolve } = waiting.shift();
      active++;
      convert(source, signal).catch(() => null).then(resolve).finally(() => {
        active--;
        drain();
      });
    }
  }
  return (source, signal) => new Promise(resolve => {
    waiting.push({ source, signal, resolve });
    drain();
  });
}

// Only keep display metadata. Repo icons may be external URLs. Never resolve
// them, interpret paths or accept markup from a paired machine.
export function createProjectCatalog(options = {}) {
  const thumbnail = thumbnails({ platform: "", ...options });
  return async (repos, signal) => {
    const projects = new Map(), images = new Map();
    await Promise.all(repos.map(async (repo) => {
      if (!repo || typeof repo.id !== "string" || !repo.id ||
          repo.hostId?.startsWith("runtime:")) return;
      const icon = {}, source = repo.repoIcon;
      if (typeof repo.badgeColor === "string" && /^#[a-f0-9]{6}$/i.test(repo.badgeColor))
        icon.color = repo.badgeColor;
      const name = typeof repo.displayName === "string" && repo.displayName.trim();
      projects.set(repo.id, { name, icon });
      if (source?.type === "lucide" && typeof source.name === "string" &&
          /^[a-z-]{1,40}$/i.test(source.name))
        icon.symbol = source.name.toLowerCase().replaceAll("-", "");
      if (source?.type === "emoji") {
        const glyph = source.emoji ?? source.value;
        if (typeof glyph === "string" && glyph.length <= 32 &&
            /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]*$/u.test(glyph))
          icon.emoji = glyph;
      }
      if (source?.type !== "image" || typeof source.src !== "string" ||
          source.src.length > 4 * Math.ceil(maxInput / 3) + 32) return;
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z0-9+/]+={0,2})$/i.exec(source.src);
      if (!match) return;
      const bytes = Buffer.from(match[2], "base64");
      if (mime(bytes) !== match[1].toLowerCase() || bytes.toString("base64") !== match[2]) return;
      const image = await thumbnail(bytes, signal);
      if (!image || signal.aborted) return;
      icon.hash = "project:" + digest(image.url);
      images.set(icon.hash, image.url);
    }));
    return { projects, images };
  };
}

// Avoid sending unrelated bot settings across SSH. Only a base64-encoded
// directory argument is variable. Configured null never revives an old file.
const remoteRead = String.raw`import base64,json,os,sys
p=base64.b64decode(sys.argv[1]).decode()
def read(name,limit):
 f=os.path.join(p,name)
 if os.path.islink(f) or not os.path.isfile(f) or not 0<os.path.getsize(f)<=limit: return None
 with open(f,"rb") as source: return source.read(limit+1)
result={}
files=${JSON.stringify(names)}
if os.path.lexists(os.path.join(p,"bot.json")):
 data=json.loads(read("bot.json",${maxConfig}) or b"{}")
 result={k:data.get(k) for k in ("avatar","avatarColor","avatarOutfit")}
 a=result["avatar"]
 files=["avatar.png"] if isinstance(a,str) and a.startswith("upload:") and len(a)>7 else []
for name in files:
 raw=read(name,${maxInput})
 if raw and raw.startswith((b"\x89PNG",b"\xff\xd8\xff",b"RIFF")):
  result["image"]=base64.b64encode(raw).decode()
  break
print(json.dumps(result))`;

function entry(portrait) {
  if (!portrait) return null;
  const hash = digest(JSON.stringify(portrait, (k, v) => k === "image" ? v.hash : v));
  return { portrait, hash };
}

// Sprite sheets are shared across mascots, fetched separately and only
// at the requested resolution. No panel input is treated as a file path.
export function avatarReply(portrait, sheet) {
  if (!portrait) return { url: "" };
  const { small, large, ...base } = portrait;
  if (sheet) {
    const match = [small, large].find(layer => layer?.image.hash === sheet);
    return { url: match?.image.url || "" };
  }
  if (small) base.small = { ...small, image: small.image.hash };
  if (large) base.large = { ...large, image: large.image.hash };
  return base;
}

function stamp(file, limit) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || !st.size || st.size > limit) throw Error("Invalid avatar file");
  return [st.mtimeMs, st.ctimeMs, st.size].join("/");
}

export function createAvatarLoader(signal, execute = exec, options = {}) {
  let presets = createPresets(options);
  const thumbnail = thumbnails(options);
  const localCache = new Map();
  const remoteCache = new Map();
  const inFlight = new Map();
  const hosts = new Map();
  let local = new AbortController();

  function readLocal(key, home) {
    const config = join(home, "bot.json");
    const version = stamp(config, maxConfig);
    let cached = localCache.get(key);
    if (!cached || cached.version !== version) {
      const data = version ? JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")) : null;
      const upload = typeof data?.avatar === "string" && data.avatar.startsWith("upload:");
      // Ignore unrelated bot edits while still detecting a new upload whose
      // file size and timestamp happen to match the previous one.
      const revision = version && JSON.stringify([
        data?.avatar, data?.avatarRevision, data?.avatarRevisionEpoch,
        data?.avatarColor, data?.avatarOutfit,
      ]);
      if (cached?.revision === revision) {
        cached.version = version;
      } else {
        cached = { version, revision, files: names };
        if (version) {
          cached.files = upload && data.avatar.length > 7 ? ["avatar.png"] : [];
          if (!upload && data?.avatar) cached.entry = entry(presets(data));
        }
        localCache.set(key, cached);
      }
    }
    if (!cached.files.length) return cached;
    const files = [];
    for (const name of cached.files) {
      const file = join(home, name);
      try {
        const stampId = stamp(file, maxInput);
        if (stampId) files.push([file, stampId]);
      } catch {}
    }
    const identity = JSON.stringify(files);
    if (cached.identity !== identity) {
      const item = { ...cached, identity, entry: null };
      localCache.set(key, item);
      const token = local.signal;
      item.pending = (async () => {
        for (const [file] of files) {
          const result = await thumbnail(file, token);
          if (token.aborted || localCache.get(key) !== item) return;
          if (result) {
            item.entry = entry(result);
            break;
          }
        }
      })().finally(() => { item.pending = null; });
      return item;
    }
    return cached;
  }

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
    try {
      const { stdout } = await execute("ssh", [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=2",
        "-o", "StrictHostKeyChecking=yes", env,
        "python3 -c '" + remoteRead + "' " + payload,
      ], { timeout: 5500, maxBuffer: 3 * 1024 * 1024, signal: requestSignal });
      if (requestSignal.aborted) return;
      const data = JSON.parse(stdout || "{}");
      const avatar = data.avatar;
      const upload = typeof avatar === "string" && avatar.startsWith("upload:");
      const portrait = upload || !Object.hasOwn(data, "avatar")
        ? data.image && await thumbnail(Buffer.from(data.image, "base64"), requestSignal)
        : presets(data);
      if (!requestSignal.aborted)
        remoteCache.set(cacheKey, { entry: entry(portrait), at: Date.now() });
    } catch {
      if (requestSignal.aborted) return;
      remoteCache.set(cacheKey, {
        entry: remoteCache.get(cacheKey)?.entry,
        at: Date.now(),
      });
    }
  }

  async function loadAvatars(env, ps, envId, alias, settings, budget = Infinity) {
    const avatars = Object.create(null);
    const avatarHashes = Object.create(null);
    const result = { avatars, avatarHashes };
    if (signal.aborted || settings.preferCustomAvatar === false ||
        (env !== "local" && (settings.fetchRemoteAvatars !== true ||
          !alias || !envId || envId === "local"))) return result;
    const records = new Map(), keys = new Set();
    const token = local.signal;
    for (const w of ps?.worktrees || []) {
      if (w.hostId?.startsWith("runtime:") || !w.botHome || !w.bot ||
          !w.path || typeof w.path !== "string") continue;
      const key = JSON.stringify([envId, w.bot, w.path]);
      keys.add(key);
      if (env === "local") {
        try { records.set(w.bot, readLocal(key, w.path)); } catch { localCache.delete(key); }
      } else {
        const cached = remoteCache.get(key);
        if (cached) records.set(w.bot, cached);
        if (!cached || Date.now() - cached.at >= remoteTTL)
          triggerRemoteFetch(alias, w.path, key);
      }
    }
    if (env === "local") {
      for (const key of localCache.keys()) if (!keys.has(key)) localCache.delete(key);
      // Slow decoders must not turn a successful CLI poll into an offline host.
      const pending = [...records.values()].map(r => r.pending).filter(Boolean);
      if (pending.length && budget > 0) {
        let timer;
        const ready = Promise.allSettled(pending);
        if (!Number.isFinite(budget)) await ready;
        else await Promise.race([ready, new Promise(resolve => { timer = setTimeout(resolve, budget); })]);
        clearTimeout(timer);
      }
      if (token.aborted) return result;
    }
    for (const [name, record] of records) {
      if (!record.entry) continue;
      avatars[name] = record.entry.portrait;
      avatarHashes[name] = record.entry.hash;
    }
    return result;
  }
  loadAvatars.cancel = (envId) => {
    if (!envId || envId === "local") {
      local.abort();
      local = new AbortController();
      localCache.clear();
      presets = createPresets(options);
    }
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
