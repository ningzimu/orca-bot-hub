import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import { avatarReply, createAvatarLoader } from "../src/avatars.mjs";
import { createPresets } from "../src/mascots.mjs";

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "hub-avatars-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function loader(t, options, execute) {
  const stop = new AbortController();
  t.after(() => stop.abort());
  return createAvatarLoader(stop.signal, execute, { resources: "", execPath: "", ...options });
}
function home(path, bot = "Atlas") {
  return { botHome: true, path, bot };
}
const local = (load, ...worktrees) => load("local", { worktrees }, "local", "", {});
const config = (path, data) => writeFileSync(join(path, "bot.json"), JSON.stringify(data));
const pixel = Buffer.from("UklGRhoAAABXRUJQVlA4TA4AAAAvAAAAAAcQEf0PRET/Aw==", "base64");
const webp = suffix => Buffer.from("RIFF0000WEBP" + suffix);
const dataUrl = bytes => "data:image/webp;base64," + bytes.toString("base64");

// A synthetic 512px RGB upload. Use stored blocks to exceed the old limit.
function png(side = 512) {
  function chunk(type, data) {
    const buf = Buffer.alloc(data.length + 12);
    buf.writeUInt32BE(data.length);
    buf.write(type, 4);
    data.copy(buf, 8);
    buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
    return buf;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc(side * (side * 3 + 1)), { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("Windows uploads use two async WebP encoders, share pending and warm hits, and invalidate revisions", async t => {
  const dir = sandbox(t), bytes = png(), jobs = [];
  class Image {
    constructor(input, options) {
      jobs.push({ input, options, image: this });
    }
    resize(...args) { this.size = args; return this; }
    webp(options) { this.encoding = options; return this; }
    async toBuffer() {
      await flush();
      return webp("synthetic");
    }
  }
  const load = loader(t, { platform: "win32", Image });
  const bots = Array.from({ length: 5 }, (_, i) => {
    const path = join(dir, String(i));
    mkdirSync(path);
    writeFileSync(join(path, "avatar.png"), bytes);
    config(path, { avatar: "upload:a", avatarRevision: 1 });
    return home(path, "bot" + i);
  });
  const first = local(load, ...bots), pending = local(load, ...bots);
  assert.equal(jobs.length, 2);
  const result = await first;
  assert.deepEqual(result, await pending);
  assert.deepEqual(result, await local(load, ...bots));
  assert.equal(jobs.length, 5);
  assert.ok(jobs.every(({ input }) => input.equals(bytes) && input.length > 512 * 1024));
  for (const { options, image } of jobs) {
    assert.deepEqual(options, { maxPixels: 4_000_000 });
    assert.deepEqual(image.size, [128, 128, { fit: "inside" }]);
    assert.deepEqual(image.encoding, { quality: 82 });
  }
  assert.equal(Object.keys(result.avatars).length, 5);
  assert.equal(result.avatars.bot0.url, dataUrl(webp("synthetic")));
  const path = bots[0].path;
  for (const change of [
    { avatarRevision: 23 },
    { avatarRevision: 23, avatarRevisionEpoch: 1 },
    { avatar: "upload:next" },
  ]) {
    config(path, { avatar: "upload:a", ...change });
    await local(load, ...bots);
  }
  assert.equal(jobs.length, 8);
  writeFileSync(join(path, "avatar.png"), png(256));
  await local(load, ...bots);
  assert.equal(jobs.length, 9);
  writeFileSync(join(path, "avatar.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.equal((await local(load, ...bots)).avatars.bot0, undefined);
  assert.equal(jobs.length, 9);
});

test("without Bun a 120+ KB legacy avatar passes directly up to 512 KiB and stays below one RPC", async t => {
  const dir = sandbox(t), file = join(dir, "avatar.jpeg");
  for (const platform of ["win32", "linux"]) {
    const load = loader(t, { platform, Image: null });
    for (const size of [120001, 512 * 1024, 512 * 1024 + 1]) {
      const bytes = Buffer.alloc(size);
      // Synthetic single-component SOF, scan header, payload and EOI.
      bytes.write("ffd8ffc0000b080001000101011100ffda0008010100003f00", "hex");
      bytes.writeUInt16BE(0xffd9, size - 2);
      writeFileSync(file, bytes);
      const { avatars } = await local(load, home(dir));
      if (size > 512 * 1024) assert.equal(avatars.Atlas, undefined);
      else {
        assert.equal(avatars.Atlas.url, "data:image/jpeg;base64," + bytes.toString("base64"));
        assert.ok(JSON.stringify(avatarReply(avatars.Atlas)).length < 1024 * 1024);
      }
    }
  }
});

test("a stalled or rejected decoder cannot block the roster or repopulate a cancelled cache", async t => {
  const dir = sandbox(t), token = Promise.withResolvers();
  writeFileSync(join(dir, "avatar.png"), png());
  let starts = 0;
  class Image {
    constructor() { starts++; }
    resize() { return this; }
    webp() { return this; }
    toBuffer() { return starts === 1 ? token.promise : Promise.reject(Error("invalid")); }
  }
  const load = loader(t, { Image });
  const ps = { worktrees: [home(dir)] };
  await load("local", ps, "local", "", { preferCustomAvatar: false });
  assert.equal(starts, 0);
  const snapshot = await load("local", ps, "local", "", {}, 1);
  assert.equal(snapshot.avatars.Atlas, undefined);
  load.cancel("local");
  token.resolve(webp("late"));
  await flush();
  assert.equal((await local(load, home(dir))).avatars.Atlas, undefined);
  assert.equal(starts, 2);
});

function bundle(root) {
  const dir = join(root, "app.asar.unpacked", "out", "renderer", "assets");
  mkdirSync(dir, { recursive: true });
  const save = (name, text) => writeFileSync(join(dir, name), text);
  save("face-1.webp", webp("base"));
  save("BotAvatar-demo.js", `
    globalThis.__hubExecuted = true;
    throw Error("never run this chunk");
    var a=new URL("face-1.webp",import.meta.url).href;
    var b=new URL("../outside.webp",import.meta.url).href;
    var files={"../bot-mascots/A1.webp":a,"../bot-mascots/A1-rim.webp":"${dataUrl(webp("rim"))}",
      "../bot-mascots/B1.webp":b,"../bot-mascots/S2.webp":a};
  `);
  save("bot-mascot-look-demo.js", `
    globalThis.__hubExecuted = true;
    var s=new URL("s.webp",import.meta.url).href,l=new URL("l.webp",import.meta.url).href,
      x=new URL("s.json",import.meta.url).href,y=new URL("l.json",import.meta.url).href;
    var files={"../bot-mascots/outfits/small/reviewer.webp":s,
      "../bot-mascots/outfits/large/reviewer.webp":l,
      "../bot-mascots/outfits/reviewer.json":x,
      "../bot-mascots/outfits/large/reviewer.json":y};
  `);
  for (const size of ["s", "l"]) {
    save(size + ".webp", webp(size));
    save(size + ".json", JSON.stringify({
      sheet: [256, 256],
      layers: {
        A1: {
          at: size === "s" ? [32, 16, 64, 48] : undefined,
          faceRect: [8, 8, 64, 64],
          rect: [0, 80, size === "s" ? 40 : 120, 40],
          face: "<script>invalid</script>",
        },
        S2: { rect: [250, 0, 30, 10], at: [0, 0, 128, 128] },
      },
    }));
  }
  return dir;
}

test("static renderer lookup supports env, runtime and CLI paths without code execution or path traversal", t => {
  const root = sandbox(t);
  const dir = bundle(root);
  writeFileSync(join(dir, "..", "outside.webp"), webp("outside"));
  for (const options of [
    { resources: root },
    { execPath: join(root, "runtime", "bun-aot", "orca-runtime.exe") },
    { execPath: join(root, "runtime", "bun-aot", "orca-runtime") },
    { cliPath: () => join(root, "bin", "orca.exe") },
    { cliPath: () => join(root, "bin", "orca") },
  ]) {
    const presets = createPresets({ resources: "", execPath: "", ...options });
    const a = presets({ avatar: "mascot:A1", avatarColor: "#131313", avatarOutfit: "reviewer" });
    assert.equal(a.url, dataUrl(webp("base")));
    assert.equal(a.rim, dataUrl(webp("rim")));
    assert.equal(a.small.rect[2], 40);
    assert.equal(a.large.rect[2], 120);
    assert.deepEqual(a.large.at, a.small.at);
    assert.deepEqual(a.small.faceRect, [8, 8, 64, 64]);
    const reply = avatarReply(a);
    assert.doesNotMatch(JSON.stringify(reply), /script|outside/);
    assert.equal(avatarReply(a, reply.large.image).url, dataUrl(webp("l")));
    assert.equal(avatarReply(a, "wrong").url, "");
    assert.equal(presets({ avatar: "mascot:B1" }).url, undefined);
    const retired = presets({ avatar: "mascot:S2", avatarOutfit: "reviewer" });
    assert.equal(retired.url, a.url);
    assert.equal(retired.rim, undefined);
    assert.equal(retired.small, undefined);
    assert.equal(globalThis.__hubExecuted, undefined);
  }
});

test("bot.json controls uploads, raw emoji, presets and explicit reset even if a stale upload remains", async t => {
  const dir = sandbox(t);
  bundle(dir);
  const load = loader(t, { resources: dir, Image: null });
  const read = async data => {
    config(dir, data);
    return (await local(load, home(dir))).avatars.Atlas;
  };
  writeFileSync(join(dir, "avatar.png"), pixel);
  assert.equal((await read({ avatar: "upload:v2" })).url, dataUrl(pixel));
  assert.deepEqual(await read({ avatar: "🧑🏽‍💻", avatarColor: "#111111" }),
    { emoji: "🧑🏽‍💻", dark: true, color: "#111111" });
  const mascot = await read({ avatar: "mascot:A1", avatarOutfit: "reviewer", avatarColor: "red;" });
  assert.equal(mascot.color, "#b3dbf4");
  assert.equal(mascot.url, dataUrl(webp("base")));
  assert.ok(mascot.small && mascot.large);
  for (const avatar of [null, undefined, "upload:", "mascot:unknown"]) {
    const assigned = await read({ avatar });
    assert.equal(assigned.url, dataUrl(webp("base")));
    assert.ok(!assigned.small && !assigned.large);
  }
  writeFileSync(join(dir, "bot.json"), "broken");
  assert.equal((await local(load, home(dir))).avatars.Atlas.url, dataUrl(webp("base")));
});

const active = "A1 B1 D1 E1 F1 G1 H1 H2 I1 J1 K2 L2 M1 N1 O1 P3 Q1 R3 T1".split(" ");
const colors = ["#b3dbf4", "#c9b8e8", "#f4c4cf", "#f8cfa8", "#f6e3a1", "#c5dfb5", "#b5e3d8"];

function syntheticCatalog(root, ids = [...active, "S2"]) {
  const dir = bundle(root);
  const files = Object.fromEntries(ids.map(id => ["../bot-mascots/" + id + ".webp", dataUrl(webp(id))]));
  writeFileSync(join(dir, "BotAvatar-demo.js"), "const faces=" + JSON.stringify(files));
}

test("default portraits are stable by host and Bot ID, even without a Home or SSH", async t => {
  const resources = sandbox(t);
  syntheticCatalog(resources);
  let ssh = 0;
  const make = () => loader(t, { resources }, async () => { ssh++; return { stdout: "" }; });
  const load = make();
  const read = (loader, bots, envId = "paired") =>
    loader("node", {}, envId, "node", {}, Infinity, bots);
  const bots = Array.from({ length: 512 }, (_, i) => ({ id: "i" + i, name: "B" + i }));
  const first = await read(load, bots);
  assert.equal(Object.keys(first.avatars).length, bots.length);
  assert.deepEqual(new Set(Object.values(first.avatars).map(p => p.url)),
    new Set(active.map(id => dataUrl(webp(id)))));
  assert.deepEqual(new Set(Object.values(first.avatars).map(p => p.color)), new Set(colors));
  assert.deepEqual(await read(load, bots.toReversed()), first);
  assert.deepEqual(await read(make(), bots), first);
  const renamed = await read(load, [{ ...bots[0], name: "Changed" }]);
  assert.equal(renamed.avatarHashes.Changed, first.avatarHashes.B0);
  const second = await read(load, bots, "another");
  assert.notDeepEqual(second.avatarHashes, first.avatarHashes);
  const legacy = await read(load, [{ name: "B0" }], "legacy");
  assert.equal(legacy.avatarHashes.B0, (await read(make(), [{ name: "B0" }], "legacy")).avatarHashes.B0);
  assert.equal(ssh, 0);
});

test("SSH-off never uses cached remote uploads and explicit choices override automatic portraits", async t => {
  const resources = sandbox(t);
  syntheticCatalog(resources);
  let ssh = 0;
  const load = loader(t, { resources }, async () => {
    ssh++;
    return { stdout: JSON.stringify({ avatar: "🌱" }) };
  });
  const ps = { worktrees: [home(resources)] };
  const read = (settings, alias = "node") => load("node", ps, "remote", alias, settings);
  const first = await read({});
  assert.ok(first.avatars.Atlas.url);
  assert.deepEqual(await read({ fetchRemoteAvatars: true }, ""), first);
  assert.equal(ssh, 0);
  await read({ fetchRemoteAvatars: true });
  await flush();
  assert.equal((await read({ fetchRemoteAvatars: true })).avatars.Atlas.emoji, "🌱");
  assert.deepEqual(await read({}), first);
  const disabled = await read({ preferCustomAvatar: false, fetchRemoteAvatars: true });
  assert.deepEqual(Object.keys(disabled.avatarHashes), []);
  assert.equal(ssh, 1);
  config(resources, { avatar: "mascot:S2", avatarColor: "#123456" });
  const manual = (await local(load, home(resources))).avatars.Atlas;
  assert.equal(manual.url, dataUrl(webp("S2")));
  assert.equal(manual.color, "#123456");
});

test("no active artwork or disabled portrait setting leaves the rounded SVG fallback", async t => {
  const root = sandbox(t);
  syntheticCatalog(root, ["S2"]);
  for (const resources of [join(root, "absent"), root]) {
    const load = loader(t, { resources });
    assert.equal((await local(load, home(root))).avatars.Atlas, undefined);
  }
  const dir = sandbox(t);
  syntheticCatalog(dir);
  const load = loader(t, { resources: dir });
  assert.ok((await local(load, home(dir))).avatars.Atlas.url);
  const off = await load("local", { worktrees: [home(dir)] }, "local", "", { preferCustomAvatar: false });
  assert.equal(off.avatars.Atlas, undefined);
});

test("missing or malformed assets keep a colored fallback for all 20 mascot IDs", t => {
  const root = sandbox(t);
  const dir = bundle(root);
  writeFileSync(join(dir, "BotAvatar-demo.js"), "not a catalog");
  const ids = "A1 B1 D1 E1 F1 G1 H1 H2 I1 J1 K2 L2 M1 N1 O1 P3 Q1 R3 S2 T1".split(" ");
  for (const resources of [root, join(root, "absent")]) {
    const presets = createPresets({ resources, execPath: "" });
    for (const id of ids)
      assert.deepEqual(presets({ avatar: "mascot:" + id }), { color: "#b3dbf4", dark: false });
  }
});

test("opt-in SSH returns only avatar fields and uploads through the same thumbnail path", async t => {
  const dir = sandbox(t);
  bundle(dir);
  const answers = [
    { avatar: "mascot:A1", avatarOutfit: "reviewer" },
    { avatar: "🌱", avatarColor: "#202020" },
    { avatar: "upload:1", image: pixel.toString("base64") },
  ];
  const calls = [];
  const load = loader(t, { resources: dir, Image: null }, async (cmd, args) => {
    calls.push([cmd, args]);
    return { stdout: JSON.stringify(answers[calls.length - 1]) };
  });
  const ps = { worktrees: answers.map((_, i) => home("demo ' " + i, "Bot" + i)) };
  const read = () => load("paired", ps, "other", "paired", { fetchRemoteAvatars: true });
  await read();
  await flush();
  const { avatars } = await read();
  assert.equal(calls.length, 3);
  assert.ok(avatars.Bot0.small);
  assert.equal(avatars.Bot1.emoji, "🌱");
  assert.equal(avatars.Bot2.url, dataUrl(pixel));
  for (const [cmd, args] of calls) {
    assert.equal(cmd, "ssh");
    assert.doesNotMatch(args.at(-1), /demo '/);
    assert.match(args.at(-1), /"avatar","avatarColor","avatarOutfit"/);
  }
});

test("project icons only accept inline raster images, safe symbols and colors", async (t) => {
  const { createProjectCatalog } = await import("../src/avatars.mjs");
  t.mock.method(globalThis, "fetch", () => assert.fail("external image request"));
  const source = "data:image/png;base64," + png().toString("base64");
  const encodes = [];
  class Image {
    constructor(bytes) { assert.ok(bytes.equals(png())); }
    resize(...args) { encodes.push(args); return this; }
    webp() { return this; }
    toBuffer() { return webp("preview"); }
  }
  const icons = [
    { type: "image", src: source },
    { type: "image", src: "https://example.invalid/icon.png" },
    { type: "image", src: "data:image/svg+xml;base64,PHN2Zy8+" },
    { type: "image", src: source.replace("png", "jpeg") },
    { type: "image", src: "data:image/png;base64,ZmFrZQ==" },
    { type: "image", src: "file:///demo/icon.png" },
    { type: "image", src: source + "!" },
    { type: "lucide", name: "Layers" },
    { type: "lucide", name: "x\" onerror=bad" },
    { type: "emoji", value: "🌱" },
    { type: "emoji", value: "<script>" },
    null,
  ];
  const { projects, images } = await createProjectCatalog({ Image })(
    icons.map((repoIcon, i) => ({
      id: "r" + i, displayName: "Example", repoIcon,
      badgeColor: i === 1 ? "#123456" : "#000;url(bad)",
    })), new AbortController().signal,
  );
  assert.deepEqual(encodes, [[128, 128, { fit: "inside" }]]);
  assert.equal(images.size, 1);
  assert.equal(images.get(projects.get("r0").icon.hash), dataUrl(webp("preview")));
  assert.deepEqual(projects.get("r1").icon, { color: "#123456" });
  assert.deepEqual(projects.get("r7").icon, { symbol: "layers" });
  assert.deepEqual(projects.get("r9").icon, { emoji: "🌱" });
  for (const i of [2, 3, 4, 5, 6, 8, 10, 11])
    assert.deepEqual(projects.get("r" + i).icon, {});
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("A-P1-7 no decoder rejects incomplete containers and oversized frames", async () => {
  const { createProjectCatalog } = await import("../src/avatars.mjs");
  const one = png(1), huge = Buffer.from(one);
  huge.writeUInt32BE(9999, 16);
  huge.writeUInt32BE(9999, 20);
  huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29);
  const largeWebp = Buffer.from(pixel);
  largeWebp.writeUInt32LE(0x0fffffff, 21);
  const jpeg = Buffer.from("ffd8ffc0000b080001000101011100ffda0008010100003f0000ffd9", "hex");
  const largeJpeg = Buffer.from(jpeg);
  largeJpeg.writeUInt32BE(0x40004000, 7);
  const samples = [
    ["png", one], ["webp", pixel], ["jpeg", jpeg],
    ["png", one.subarray(0, 12)], ["png", one.subarray(0, -5)], ["png", huge],
    ["webp", pixel.subarray(0, -1)], ["webp", largeWebp],
    ["jpeg", jpeg.subarray(0, -2)], ["jpeg", largeJpeg],
  ];
  const { projects, images } = await createProjectCatalog({ Image: null })(
    samples.map(([type, bytes], i) => ({
      id: "r" + i, badgeColor: "#113355",
      repoIcon: { type: "image", src: "data:image/" + type + ";base64," + bytes.toString("base64") },
    })), new AbortController().signal);
  assert.equal(images.size, 3);
  for (const [i] of samples.entries()) {
    assert.equal(!!projects.get("r" + i).icon.hash, i < 3);
    assert.equal(projects.get("r" + i).icon.color, "#113355");
  }
});

test("A-P1-8 blocking codecs cannot retain aborted callers or unbounded queued images", async () => {
  const { createProjectCatalog } = await import("../src/avatars.mjs");
  const release = Promise.withResolvers();
  let starts = 0;
  class Image {
    resize() { return this; }
    webp() { return this; }
    toBuffer() { return ++starts <= 2 ? release.promise : pixel; }
  }
  const load = createProjectCatalog({ Image });
  const records = (bytes, n) => {
    const src = "data:image/png;base64," + bytes.toString("base64");
    return Array.from({ length: n }, (_, i) => ({ id:"r" + i, repoIcon: { type:"image", src } }));
  };
  const cancel = new AbortController();
  const pending = load(records(png(1), 80), cancel.signal);
  assert.equal(starts, 2);
  cancel.abort();
  assert.equal((await pending).images.size, 0);
  for (let i = 0; i < 3; i++) {
    const stop = new AbortController();
    const next = load(records(png(32), 40), stop.signal);
    stop.abort();
    assert.equal((await next).images.size, 0);
  }
  assert.equal(starts, 2);
  release.resolve(pixel);
  await flush();
  await load(records(png(1), 80), new AbortController().signal);
  assert.equal(starts, 2 + 2 + 32);
  const before = starts;
  const bytes = png();
  await load(records(bytes, 12), new AbortController().signal);
  assert.equal(starts - before, 2 + Math.floor(8 * 1024 * 1024 / bytes.toString("base64").length));
});
