import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

// S2 is retired but still readable when explicitly selected.
const active = "A1 B1 D1 E1 F1 G1 H1 H2 I1 J1 K2 L2 M1 N1 O1 P3 Q1 R3 T1".split(" ");
const ids = new Set([...active, "S2"]);
// Soft swatches from Orca's avatar picker.
const colors = ["#b3dbf4", "#c9b8e8", "#f4c4cf", "#f8cfa8", "#f6e3a1", "#c5dfb5", "#b5e3d8"];
const maxAsset = 512 * 1024;

export function digest(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

// The choice depends only on identity. A damaged or incomplete catalog
// falls through to the next available face in the same fixed order.
export function assignedMascot(presets, envId, identity) {
  const seed = parseInt(digest(JSON.stringify([envId, identity])).slice(0, 8), 16);
  const avatarColor = colors[Math.floor(seed / active.length) % colors.length];
  for (let i = 0; i < active.length; i++) {
    const id = active[(seed + i) % active.length];
    const face = presets({ avatar: "mascot:" + id, avatarColor });
    if (face?.url) return { ...face, assigned: true };
  }
  return null;
}

function read(dir, name, limit) {
  const file = join(dir, name);
  const st = lstatSync(file);
  if (!st.isFile() || !st.size || st.size > limit) throw Error("Invalid asset");
  return readFileSync(file);
}

// Parse just the two literal forms in the renderer's asset tables. Never
// import a renderer chunk or resolve arbitrary URLs or paths from it.
function index(source) {
  const urls = new Map(), files = new Map();
  const declaration = /(?<![\w$])([\w$]+)\s*=\s*new URL\(\s*["'`]([\w-]+\.(?:webp|json))["'`]\s*,\s*import\.meta\.url\s*\)\.href/g;
  for (const [, key, file] of source.matchAll(declaration)) urls.set(key, file);
  const mapping = /\/bot-mascots\/((?:outfits\/(?:(?:small|large)\/)?)?[\w-]+\.(?:webp|json))["'`]\s*:\s*(?:([\w$]+)|["'`]data:image\/webp;base64,([\w+/=]+)["'`])\s*(?=[,}])/g;
  for (const [, path, key, inline] of source.matchAll(mapping)) {
    const file = urls.get(key);
    if (inline && path.endsWith(".webp")) files.set(path, Buffer.from(inline, "base64"));
    else if (file && file.endsWith(path.slice(path.lastIndexOf(".")))) files.set(path, file);
  }
  return files;
}

function catalog(dir, prefix) {
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !/^[\w-]+\.js$/.test(name)) continue;
    try {
      const files = index(read(dir, name, 1024 * 1024).toString());
      if (files.size) return files;
    } catch {}
  }
  return new Map();
}

function validRect(r, [w, h]) {
  return Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) &&
    r[0] >= 0 && r[1] >= 0 && r[2] > 0 && r[3] > 0 &&
    r[0] + r[2] <= w + 1e-6 && r[1] + r[3] <= h + 1e-6;
}

function library(dir, faces) {
  const cache = new Map();
  let outfits;
  function asset(key) {
    if (cache.has(key)) return cache.get(key);
    let value = null;
    try {
      const files = key.startsWith("outfits/")
        ? outfits ??= catalog(dir, "bot-mascot-look-")
        : faces;
      const ref = files.get(key);
      const bytes = typeof ref === "string" ? read(dir, ref, maxAsset) : ref;
      if (key.endsWith(".json")) {
        value = JSON.parse(bytes);
      } else if (bytes && bytes.length <= (files === faces ? 65536 : maxAsset) &&
          bytes.length >= 12 && bytes.readUInt32BE(0) === 0x52494646 && bytes.readUInt32BE(8) === 0x57454250) {
        value = { hash: digest(bytes), url: "data:image/webp;base64," + bytes.toString("base64") };
      }
    } catch {}
    cache.set(key, value);
    return value;
  }
  function variant(id, outfit, size, position) {
    const path = "outfits/" + size + "/" + outfit;
    const metadata = asset((size === "small" ? "outfits/" + outfit : path) + ".json");
    const layer = metadata?.layers?.[id], sheet = metadata?.sheet;
    if (!layer || !Array.isArray(sheet) || sheet.length !== 2 ||
        !sheet.every(n => Number.isInteger(n) && n > 0 && n <= 8192)) return;
    // Both resolutions use the small catalog's 128-unit placement.
    const at = position ?? layer.at;
    const { rect, faceRect } = layer;
    if (!validRect(at, [128, 128]) || !validRect(rect, sheet) ||
        (faceRect != null && !validRect(faceRect, sheet))) return;
    const image = asset(path + ".webp");
    if (image) return { image, sheet, rect, at, ...(faceRect && { faceRect }) };
  }
  return (id, dark, outfit) => {
    const base = asset(id + ".webp");
    if (!base) return;
    const rim = dark ? asset(id + "-rim.webp") : null;
    const small = typeof outfit === "string" && /^[a-z0-9-]{1,40}$/.test(outfit)
      ? variant(id, outfit, "small") : undefined;
    const large = small && variant(id, outfit, "large", small.at);
    return {
      url: base.url,
      ...(rim && { rim: rim.url }),
      ...(small && { small }),
      ...(large && { large }),
    };
  };
}

function findLibrary(resources, execPath, cliPath) {
  const roots = new Set([resources]);
  for (let file of [execPath, cliPath]) {
    if (!file || !isAbsolute(file)) continue;
    try { file = realpathSync(file); } catch {}
    if (/[\\/]runtime[\\/]bun-aot[\\/]orca-runtime(?:\.exe)?$/i.test(file))
      roots.add(dirname(dirname(dirname(file))));
    if (/[\\/]bin[\\/]orca(?:-ide|\.exe)?$/i.test(file))
      roots.add(dirname(dirname(file)));
  }
  for (const root of roots) {
    if (!root || !isAbsolute(root)) continue;
    const dir = join(root, "app.asar.unpacked", "out", "renderer", "assets");
    try {
      const faces = catalog(dir, "BotAvatar-");
      if (faces.size) return library(dir, faces);
    } catch {}
  }
  return () => undefined;
}

export function createPresets({
  resources = process.env.ORCA_APP_RESOURCES_PATH,
  execPath = process.execPath,
  cliPath,
} = {}) {
  let lookup;
  return ({ avatar, avatarColor, avatarOutfit }) => {
    if (typeof avatar !== "string" || !avatar || avatar.length > 128) return null;
    const color = typeof avatarColor === "string" && /^#[a-f\d]{6}$/i.test(avatarColor)
      ? avatarColor : "#b3dbf4";
    const [r, g, b] = [1, 3, 5].map(i => {
      const c = parseInt(color.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const dark = r * 0.2126 + g * 0.7152 + b * 0.0722 < 0.18;
    if (!avatar.startsWith("mascot:")) return { color, dark, emoji: avatar };
    const id = avatar.slice(7);
    if (!ids.has(id)) return null;
    lookup ??= findLibrary(resources, execPath, cliPath?.());
    return { color, dark, ...lookup(id, dark, avatarOutfit) };
  };
}
