// Anonymous counts by default. --remote collects each paired host. --names also prints host and Bot names.
import { cli, collector, validateEnvironments } from "../src/collect.mjs";

const args = new Set(process.argv.slice(2));
if ([...args].some((a) => !["--remote", "--names"].includes(a))) {
  console.error("Usage: npm run smoke -- [--remote] [--names]");
  process.exit(2);
}
const run = cli();
const hosts = [{ env: "local", envId: "local" }];
if (args.has("--remote")) {
  try {
    const list = validateEnvironments(
      (await run(null, ["environment", "list"])).environments,
    );
    for (const { name, id } of list) hosts.push({ env: name, envId: id });
  } catch (error) {
    console.error(error.code || "discoveryFailed");
    process.exitCode = 1;
  }
}
const poll = collector(
  run,
  (h) => {
    if (h.partial || !h.online) process.exitCode = 1;
    console.log(
      JSON.stringify({
        online: h.online,
        partial: !!h.partial,
        bots: h.names?.length ?? 0,
        sessions: h.rows?.length ?? 0,
        failedBots: h.failedBots?.length ?? 0,
        errors: h.errors,
        diagnostics: h.diagnostics,
        ...(args.has("--names") && { host: h.env, names: h.names }),
      }),
    );
  },
  undefined,
  undefined,
  () => ({ preferCustomAvatar: false }),
);
await Promise.all(hosts.map((h) => poll(h)));
poll.dispose();
