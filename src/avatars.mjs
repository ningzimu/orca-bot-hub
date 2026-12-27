import { crc32 } from "node:zlib";
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assignedMascot, createPresets, digest } from "./mascots.mjs";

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

const validSize = (width, height) =>
  width > 0 && height > 0 && width * height <= 4_000_000;

// Without a native decoder, validate the image container before handing
// bytes to the panel. A file signature alone does not establish dimensions.
function validPng(b) {
  if (b.length < 57 || b.readUInt32BE(8) !== 13 || b.toString("ascii", 12, 16) !== "IHDR" ||
      !validSize(b.readUInt32BE(16), b.readUInt32BE(20))) return false;
  let data = false;
  for (let i = 8; i + 12 <= b.length;) {
    const length = b.readUInt32BE(i), end = i + 8 + length;
    if (end + 4 > b.length || crc32(b.subarray(i + 4, end)) !== b.readUInt32BE(end)) return false;
    const type = b.toString("ascii", i + 4, i + 8);
    if (type === "IHDR" && i !== 8) return false;
    if (type === "IDAT" && length) data = true;
    if (type === "IEND") return data && !length && end + 4 === b.length;
    i = end + 4;
  }
  return false;
}

function validJpeg(b) {
  if (b.readUInt16BE(b.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let i = 2; i + 4 <= b.length;) {
    if (b[i++] !== 0xff) return false;
    while (b[i] === 0xff) i++;
    if (i + 3 > b.length) return false;
    const marker = b[i++], length = b.readUInt16BE(i);
    if (length < 2 || i + length > b.length - 2) return false;
    if (marker === 0xda)
      return frame && length >= 8 && i + length < b.length - 2;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (frame || length < 11 || length !== 8 + 3 * b[i + 7] ||
          !validSize(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3))) return false;
      frame = true;
    }
    i += length;
  }
  return false;
}

function validWebp(b) {
  if (b.readUInt32LE(4) !== b.length - 8) return false;
  let frame = false;
  for (let i = 12; i < b.length;) {
    if (i + 8 > b.length) return false;
    const type = b.toString("ascii", i, i + 4);
    const length = b.readUInt32LE(i + 4), p = i + 8;
    i = p + length + (length & 1);
    if (i > b.length) return false;
    if (type === "VP8X") {
      if (length !== 10 || (b[p] & 2) ||
          !validSize(b.readUIntLE(p + 4, 3) + 1, b.readUIntLE(p + 7, 3) + 1)) return false;
    } else if (type === "VP8L") {
      if (frame || length <= 5 || b[p] !== 0x2f) return false;
      const size = b.readUInt32LE(p + 1);
      frame = validSize((size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1);
      if (!frame) return false;
    } else if (type === "VP8 ") {
      if (frame || length <= 10 || b.readUIntBE(p + 3, 3) !== 0x9d012a ||
          !validSize(b.readUInt16LE(p + 6) & 0x3fff, b.readUInt16LE(p + 8) & 0x3fff)) return false;
      frame = true;
    }
  }
  return frame;
}

// Keep encoded data in the bounded queue. Only the two active slots may
// allocate decoded buffers. Native codecs cannot always be interrupted, so
// abort detaches the caller immediately but does not recycle a busy slot.
function thumbnails({ Image = globalThis.Bun?.Image, platform = process.platform }) {
  const waiting = new Set();
  let active = 0, queuedBytes = 0;
  async function convert(source, signal) {
    if (signal.aborted) return null;
    const file = typeof source === "string";
    const bytes = file ? readFileSync(source) : Buffer.from(source.encoded, "base64");
    const type = mime(bytes);
    if (bytes.length > maxInput || !type ||
        (!file && ((source.type && type !== source.type) ||
          bytes.toString("base64") !== source.encoded))) return null;
    if (typeof Image === "function") {
      const result = await new Image(bytes, { maxPixels: 4_000_000 })
        .resize(128, 128, { fit: "inside" })
        .webp({ quality: 82 })
        .toBuffer();
      return signal.aborted ? null : inline(Buffer.from(result));
    }
    const valid = { "image/png": validPng, "image/jpeg": validJpeg, "image/webp": validWebp };
    if (!valid[type](bytes)) return null;
    if (bytes.length > 120_000 && platform === "darwin") {
      try { return inline(await jpeg(bytes, signal)); } catch {}
    }
    return inline(bytes);
  }
  function remove(job) {
    if (waiting.delete(job)) queuedBytes -= job.size;
  }
  function drain() {
    while (active < 2 && waiting.size) {
      const job = waiting.values().next().value;
      remove(job);
      active++;
      const result = convert(job.source, job.signal);
      job.source = null;
      result.catch(() => null).then(job.finish).finally(() => {
        active--;
        drain();
      });
    }
  }
  return (source, signal) => new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    const size = typeof source === "string" ? source.length : source.encoded.length;
    if (waiting.size >= 32 || queuedBytes + size > 8 * 1024 * 1024)
      return resolve(undefined);
    const job = { source, size, signal, finish(value) {
      signal.removeEventListener("abort", abort);
      resolve(value);
    } };
    function abort() {
      remove(job);
      job.source = null;
      job.finish(null);
    }
    signal.addEventListener("abort", abort, { once: true });
    waiting.add(job);
    queuedBytes += size;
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
      const image = await thumbnail({ encoded: match[2], type: match[1].toLowerCase() }, signal);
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
  const defaults = new Map();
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
          if (result === undefined) {
            // Backpressure is transient. Retry the file on the next poll.
            item.identity = null;
            break;
          }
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
        ? typeof data.image === "string" && await thumbnail({ encoded: data.image }, requestSignal)
        : presets(data);
      if (!requestSignal.aborted && portrait !== undefined)
        remoteCache.set(cacheKey, { entry: entry(portrait), at: Date.now() });
    } catch {
      if (requestSignal.aborted) return;
      remoteCache.set(cacheKey, {
        entry: remoteCache.get(cacheKey)?.entry,
        at: Date.now(),
      });
    }
  }

  async function loadAvatars(env, ps, envId, alias, settings, budget = Infinity, bots = []) {
    const avatars = Object.create(null);
    const avatarHashes = Object.create(null);
    const result = { avatars, avatarHashes };
    if (signal.aborted || settings.preferCustomAvatar === false ||
        (env !== "local" && (!envId || envId === "local"))) return result;
    // Paired bots need no SSH or Home path for locally assigned artwork.
    const identities = new Map(bots.map(b => [b.name, b.id]));
    const records = new Map(), keys = new Set();
    const token = local.signal;
    for (const w of ps?.worktrees || []) {
      if (w.hostId?.startsWith("runtime:") || !w.botHome || !w.bot) continue;
      if (!identities.get(w.bot)) identities.set(w.bot, w.botId);
      if (!w.path || typeof w.path !== "string") continue;
      const key = JSON.stringify([envId, w.bot, w.path, identities.get(w.bot)]);
      keys.add(key);
      if (env === "local") {
        try { records.set(w.bot, readLocal(key, w.path)); } catch { localCache.delete(key); }
      } else if (settings.fetchRemoteAvatars === true && alias) {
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
    const previous = defaults.get(envId);
    const next = new Map();
    for (const [name, id] of identities) {
      let selected = records.get(name)?.entry;
      if (!selected?.portrait.url && !selected?.portrait.emoji) {
        const prior = previous?.get(name);
        const identity = id || prior?.identity || name;
        selected = prior?.identity === identity ? prior.selected :
          entry(assignedMascot(presets, envId, identity));
        next.set(name, { identity, selected });
      }
      if (!selected) continue;
      avatars[name] = selected.portrait;
      avatarHashes[name] = selected.hash;
    }
    defaults.set(envId, next);
    return result;
  }
  loadAvatars.cancel = (envId) => {
    if (envId) defaults.delete(envId);
    else defaults.clear();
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
