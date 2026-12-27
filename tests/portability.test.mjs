import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import {
  cli,
  collector,
  createAvatarLoader,
  environments,
  resolveCli,
  validateEnvironments,
} from "../src/collect.mjs";
import { closeChats } from "../src/close.mjs";

const fail = (code) => {
  throw Object.assign(Error("private path"), { code });
};
const simulated = (platform, allowed, env = {}) => ({
  platform,
  home: platform === "win32" ? "C:\\Demo" : "/demo",
  env,
  check(file) {
    if (!allowed.includes(file)) fail("ENOENT");
  },
});

test("CLI paths are executable files, explicit settings precede instance hints and never silently fall through", async () => {
  const bundled = "/Applications/Orca.app/Contents/Resources/bin/orca";
  const custom = "/demo/My Apps/orca";
  const options = simulated("darwin", [custom, "/instance", bundled], {
    ORCA_CLI_COMMAND: "/instance",
  });
  assert.equal(resolveCli(custom, options), custom);
  assert.equal(resolveCli("", options), "/instance");
  assert.equal(resolveCli(null, simulated("darwin", [bundled])), bundled);
  assert.equal(
    resolveCli("", simulated("darwin", ["/demo" + bundled])),
    "/demo" + bundled,
  );
  for (const input of [
    "orca",
    "orca --json",
    "/instance --json",
    " ",
    "/instance\0",
  ]) {
    assert.throws(() => resolveCli(input, options), { code: "cliPath" });
  }
  assert.throws(() => resolveCli(".", options), { code: "cliPath" });
  assert.throws(() => resolveCli(process.cwd()), { code: "cliPath" });
  for (const [code, expected] of [
    ["EACCES", "cliDenied"],
    ["EPERM", "cliBlocked"],
  ]) {
    assert.throws(
      () =>
        resolveCli(custom, {
          ...options,
          check() {
            fail(code);
          },
        }),
      { code: expected },
    );
    await assert.rejects(
      cli(process.execPath, async () => fail(code))("local", ["status"]),
      { code: expected },
    );
  }
});

test("Linux auto discovery never invokes the screen reader and Windows requires a native executable", () => {
  const ide = "/bin/orca-ide",
    fallback = "/demo/.orca/cli/bin/orca";
  const linux = (allowed) =>
    simulated("linux", allowed, { PATH: "/bin:/usr/bin" });
  assert.equal(resolveCli(null, linux([ide, fallback])), ide);
  assert.equal(resolveCli(null, linux([fallback])), fallback);
  assert.throws(() => resolveCli("", linux(["/usr/bin/orca"])), {
    code: "cliMissing",
  });
  const exe = "C:\\Apps\\orca.exe",
    path = "C:\\Tools\\orca.exe";
  const win = simulated("win32", [exe, path], {
    Path: "C:\\Tools",
    ORCA_CLI_COMMAND: exe,
  });
  assert.equal(resolveCli("", win), exe);
  assert.equal(resolveCli("", { ...win, env: { Path: "C:\\Tools" } }), path);
  for (const suffix of ["cmd", "BAT"]) {
    const batch = "C:\\Apps\\orca." + suffix;
    assert.throws(() => resolveCli(batch, win), { code: "cliWindows" });
    assert.throws(
      () => resolveCli("", { ...win, env: { ORCA_CLI_COMMAND: batch } }),
      { code: "cliWindows" },
    );
  }
});

test("Windows prefers the active bundle, profile, user and system installs, then PATH", () => {
  const all = [
    "D:\\Active\\resources\\bin\\orca.exe",
    "D:\\Portable\\resources\\bin\\orca.exe",
    "C:\\Profile\\.orca\\cli\\bin\\orca.exe",
    "C:\\Data\\Programs\\Orca\\resources\\bin\\orca.exe",
    "C:\\Data\\Orca\\resources\\bin\\orca.exe",
    "C:\\Program Files\\Orca\\resources\\bin\\orca.exe",
    "D:\\Tools\\orca.exe",
  ];
  const env = {
    ORCA_APP_RESOURCES_PATH: "D:\\Active\\resources",
    USERPROFILE: "C:\\Profile",
    LocalAppData: "C:\\Data",
    ProgramFiles: "C:\\Program Files",
    Path: 'relative;D:\\Active;D:\\Portable;C:\\Data\\Orca;"D:\\Tools"',
  };
  const gui = ["D:\\Active\\orca.exe", "D:\\Portable\\orca.exe", "C:\\Data\\Orca\\orca.exe"];
  const options = (allowed) => ({
    ...simulated("win32", [...gui, ...allowed], env),
    execPath: "D:\\Portable\\Orca.exe",
  });
  for (const [i, expected] of all.entries())
    assert.equal(resolveCli("", options(all.slice(i))), expected);
  assert.equal(resolveCli("", {
    ...options(all.slice(1)), execPath: "D:\\Portable\\resources\\runtime\\node.exe",
  }), all[1]);
  const perUser = "C:\\Demo\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe";
  assert.equal(resolveCli("", simulated("win32", [perUser])), perUser);
  assert.throws(() => resolveCli("", options([])), { code: "cliMissing" });
  for (const app of gui)
    assert.throws(() => resolveCli(app, options(all)), { code: "cliPath" });
  const win = options(all);
  win.env.ORCA_CLI_COMMAND = all[6];
  assert.equal(resolveCli(null, win), all[6]);
  assert.equal(resolveCli(all[2], win), all[2]);
  win.env.ORCA_CLI_COMMAND = gui[1];
  assert.throws(() => resolveCli("", win), { code: "cliPath" });
  assert.throws(() => resolveCli("", {
    ...options(all), env: {}, check: () => "C:\\Data\\Orca\\Orca.exe",
  }), { code: "cliMissing" });
});

test("manual paths expand only home and Windows variables and fail closed", () => {
  const file = "C:\\Demo\\Tools & Apps\\orca.exe";
  const win = simulated("win32", [file], {
    USERPROFILE: "C:\\Demo",
    ORCA_CLI_COMMAND: file,
  });
  for (const path of [
    '  "%userprofile%\\Tools & Apps\\orca.exe" ',
    " '~\\Tools & Apps\\orca.exe' ",
    " ~/Tools & Apps/orca.exe ",
    ' "C:\\Demo\\Tools & Apps\\orca.exe" ',
  ]) assert.equal(resolveCli(path, win), file);
  for (const path of [
    '"%USERPROFILE%\\orca.CMD"',
    "'~\\orca.bat'",
    "C:\\demo\\orca.exe --json",
  ]) assert.throws(() => resolveCli(path, win), { code: "cliWindows" });
  for (const path of [
    "%UNKNOWN%\\orca.exe",
    "\\orca.exe",
    "C:orca.exe",
    '""',
    "$(command)\\orca.exe",
    "C:\\missing\\orca.exe",
  ]) assert.throws(() => resolveCli(path, win), { code: "cliPath" });
  const linux = simulated("linux", ["/demo/My Apps/orca-ide"]);
  assert.equal(resolveCli("  '~/My Apps/orca-ide'  ", linux), "/demo/My Apps/orca-ide");
});

test("Linux finds a user-local IDE outside PATH and excludes screen reader aliases", () => {
  const ide = "/demo/.local/bin/orca-ide";
  const linux = simulated("linux", [ide, "/usr/bin/orca", "/bin/orca"]);
  assert.equal(resolveCli("", linux), ide);
  for (const reader of ["/usr/bin/orca", "/bin/orca"]) {
    assert.throws(() => resolveCli(reader, linux), { code: "cliPath" });
    assert.throws(() => resolveCli("", { ...linux, check: () => reader }),
      { code: "cliMissing" });
  }
});

test("one UTF-8 BOM is accepted for normal output and nonzero close receipts", async () => {
  const result = { chats: [{ chatId: "demo", status: "refused" }] };
  const stdout = "\uFEFF" + JSON.stringify({ ok: true, result });
  const run = cli(process.execPath, async (_, args) => {
    if (args[2] === "close") throw Object.assign(Error(), { code: 1, stdout });
    return { stdout };
  });
  assert.deepEqual(await run("local", ["bot", "chats"]), result);
  assert.deepEqual(await run("local", ["bot", "chats", "close", "demo"]), result);
});

test("wrong programs and invalid JSON return safe error categories", async () => {
  for (const [stdout, code] of [
    ["private host and stderr", "cliJson"],
    ["{}", "cliWrong"],
    ['{"ok":true,"result":null}', "cliWrong"],
    ['{"ok":false,"error":{"message":"private"}}', "cliRequest"],
  ]) {
    const run = cli(process.execPath, async () => ({ stdout }));
    await assert.rejects(
      run("local", ["status"]),
      (e) => e.code === code && !e.message.includes("private"),
    );
  }
});

test("duplicate machine labels have unique ID suffixes, routing uses IDs and ambiguous aliases never use SSH", () => {
  const list = validateEnvironments([
    { id: "alpha-0000", name: "node-a" },
    { id: "beta-0000", name: "node-a" },
    { id: "third", name: "node-b" },
    { id: "fourth", name: "Local" },
  ]);
  assert.equal(new Set(list.map((h) => h.name)).size, 4);
  assert.equal(list[2].name, "node-b");
  assert.equal(list[0].alias, undefined);
  assert.equal(list[1].alias, undefined);
  assert.match(list[0].name, /^node-a · .*0000$/);
  assert.match(list[3].name, /Local · /);
  assert.deepEqual(environments(list, { remoteEnvironmentsFilter: "node-a" }), [
    "local",
    list[0].name,
    list[1].name,
  ]);
  assert.throws(() =>
    validateEnvironments([
      { id: "same", name: "a" },
      { id: "same", name: "b" },
    ]),
  );
});

test("a failed, malformed or hung bot directory cannot discard project sessions", async () => {
  for (const fault of ["fail", "invalid", "stalled"]) {
    let result;
    const poll = collector(
      async (_, args) => {
        if (args[0] === "bot") {
          if (fault === "fail") throw Error("private detail");
          if (fault === "invalid") return { bots: null };
          return new Promise(() => {});
        }
        return {
          workers: [],
          agents: [],
          worktrees: [
            {
              repo: "sample-web",
              worktreeId: "web",
              displayName: "web",
              agents: [{ orcaSessionId: "tab", state: "working" }],
            },
          ],
        };
      },
      (h) => {
        result = h;
      },
      150,
    );
    await poll("local");
    poll.dispose();
    assert.equal(result.online, true);
    assert.equal(result.partial, true);
    assert.equal(result.directoryFailed, true);
    assert.equal(result.projectCount, 1);
    assert.equal(result.rows[0].id, "tab");
    assert.doesNotMatch(JSON.stringify(result), /private detail/);
  }
});

test("avatar SSH is opt-in, needs a valid unambiguous pairing, and is independent from local custom portraits", async () => {
  const calls = [];
  const stop = new AbortController();
  const load = createAvatarLoader(stop.signal, async (...args) => {
    calls.push(args);
    return { stdout: "" };
  });
  const ps = {
    worktrees: [{ botHome: true, bot: "Atlas", path: "/demo/home" }],
  };
  const request = (options, alias = "node-a", id = "remote") =>
    load("node-a", ps, id, alias, options);
  request({});
  request({ fetchRemoteAvatars: false, preferCustomAvatar: true });
  const enabled = { fetchRemoteAvatars: true };
  request(enabled, "-bad");
  request(enabled, "node-a", "local");
  request(enabled, "");
  request({ ...enabled, preferCustomAvatar: false });
  assert.equal(calls.length, 0);
  request(enabled);
  request(enabled);
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "ssh");
  assert.ok(calls[0][1].includes("StrictHostKeyChecking=yes"));
  assert.ok(calls[0][1].includes("BatchMode=yes"));
  assert.equal(calls[0][1].at(-2), "node-a");
  stop.abort();
});

test("local and paired close require known supported versions on both ends", async () => {
  for (const remote of [true, false])
    for (const version of [undefined, "unknown", "1.4.320", "1.4.321-beta.1"]) {
      const host = {
        online: true,
        env: remote ? "node-a" : "local",
        envId: remote ? "paired" : "local",
        names: ["Atlas"],
        rows: [{ id: "side", home: false, name: "Atlas", isBot: true }],
      };
      for (const old of new Set([host.envId, "local"])) {
        const calls = [];
        const result = await closeChats(
          [host],
          { envId: host.envId, botName: "Atlas", chatIds: ["side"] },
          async (env, args) => {
            calls.push([env, args]);
            return {
              runtime: { appVersion: env === old ? version : "1.4.321" },
            };
          },
          () => assert.fail("unexpected refresh"),
        );
        assert.equal(result.ok, false);
        assert.match(result.error, /1\.4\.321\+/);
        assert.ok(calls.every(([, args]) => args.join() === "status"));
        assert.equal(calls[0][0], host.envId);
      }
    }
});

test("public manifest and runtime assets match the three-view distribution", () => {
  const read = (path) =>
    readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const manifest = JSON.parse(read("orca-plugin.json"));
  const pkg = JSON.parse(read("package.json"));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.repository, pkg.repository);
  assert.equal(manifest.publisher, undefined);
  assert.equal(manifest.capabilities.length, 6);
  const settings = Object.fromEntries(
    manifest.contributes.settings.map((s) => [s.key, s.default]),
  );
  assert.equal(settings.notifyOnNeedsYou, false);
  assert.equal(settings.notifyOnDone, false);
  assert.equal(settings.fetchRemoteAvatars, false);
  assert.equal(settings.hideNotificationDetails, false);
  assert.equal(settings.language, "auto");
  const panel = read("panel/index.html");
  assert.doesNotMatch(
    panel,
    /bespokeFile|assets\/chars|function (?:board|graph)\(|#(?:statusFilters|tools|query)\b/,
  );
  for (const asset of ["bot", "terminal"]) {
    const svg = read("panel/assets/" + asset + ".svg");
    assert.doesNotMatch(svg, /href=|<script|<image|<text/);
    assert.ok(panel.includes(asset + ".svg"));
  }
  assert.equal(manifest.screenshots.length, 6);
});

test("removing a pairing cancels its in-flight avatar read and forgets its cache", async () => {
  const requested = [];
  const stop = new AbortController();
  const load = createAvatarLoader(stop.signal, async (_, args, { signal }) => {
    requested.push(signal);
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
    return { stdout: "" };
  });
  const ps = {
    worktrees: [{ botHome: true, bot: "Atlas", path: "/demo/home" }],
  };
  const request = () =>
    load("node-a", ps, "paired", "node-a", { fetchRemoteAvatars: true });
  request();
  load.cancel("paired");
  assert.equal(requested[0].aborted, true);
  await flush();
  request();
  assert.equal(requested.length, 2);
  stop.abort();
});
