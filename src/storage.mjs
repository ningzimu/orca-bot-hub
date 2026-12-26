import { deflateSync, inflateSync } from "node:zlib";
import { labels } from "./model.mjs";

const validTime = (x) =>
  Number.isSafeInteger(x) && x > 0 && x <= 8640000000000000;
const fingerprint = (x) => typeof x === "string" && /^[a-f0-9]{20}$/.test(x);
const validName = (x) => typeof x === "string" && x.trim().length > 0;
const maxRaw = 8 * 1024 * 1024;

export const filterKey = "filters.v1";
export function normalizeFilters(value) {
  const scope = ["all", "bots", "projects"].includes(value?.scope)
    ? value.scope
    : "all";
  const host = value?.host;
  return {
    scope,
    host:
      typeof host === "string" &&
      host.trim() &&
      host.length <= 512 &&
      !/[\0\r\n]/.test(host)
        ? host
        : "all",
  };
}

function rowKey(key) {
  if (typeof key !== "string") return;
  try {
    const k = JSON.parse(key);
    if (
      Array.isArray(k) &&
      k.length === 4 &&
      validName(k[0]) &&
      validName(k[1]) &&
      ["item", "chat"].includes(k[2]) &&
      (validName(k[3]) || Number.isSafeInteger(k[3]))
    )
      return k;
  } catch {}
}

export function deviceOf(key) {
  return rowKey(key)?.[0];
}

function normalize(entries, marks) {
  const map = new Map();
  if (!Array.isArray(entries)) return map;
  for (const pair of entries) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [key, value] = pair;
    const id = rowKey(key);
    if (
      !id ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value)
    )
      continue;
    const validTurn = (turn) =>
      fingerprint(turn) ||
      (id[2] === "item" && typeof turn === "string" && /^item:[a-f0-9]{20}$/.test(turn));
    const out = {};
    if (marks) {
      if (!validTurn(value.turn) || !fingerprint(value.reply)) continue;
      if (value.dismissed === true) {
        out.dismissed = true;
        out.bucket = "idle";
      } else if (value.bucket === "viewed" && validTime(value.viewedAt)) {
        out.bucket = "viewed";
        out.viewedAt = value.viewedAt;
        out.away = validTime(value.away) ? value.away : null;
      } else continue;
      out.turn = value.turn;
      out.reply = value.reply;
      if (typeof value.failed === "boolean") out.failed = value.failed;
    } else {
      if (validTime(value.pinnedAt)) out.pinnedAt = value.pinnedAt;
      if (validTurn(value.activeTurn)) out.activeTurn = value.activeTurn;
      if (validTime(value.snoozedUntil) && validTurn(value.snoozedTurn)) {
        out.snoozedUntil = value.snoozedUntil;
        out.snoozedTurn = value.snoozedTurn;
      } else if (validTurn(value.settledTurn)) {
        out.settledTurn = value.settledTurn;
        if (value.dismissedHere === true) out.dismissedHere = true;
      }
      if (
        (out.settledTurn || out.snoozedUntil) &&
        typeof value.bucket === "string" &&
        Object.hasOwn(labels, value.bucket)
      )
        out.bucket = value.bucket;
      if (!Object.keys(out).length) continue;
    }
    if (validTime(value.missingSince)) out.missingSince = value.missingSince;
    map.set(key, out);
  }
  return map;
}

export async function loadInbox(storage) {
  let saved = await storage.get("inbox.v2");
  if (saved?.compressed && typeof saved.compressed === "string")
    saved = JSON.parse(
      inflateSync(Buffer.from(saved.compressed, "base64"), {
        maxOutputLength: maxRaw,
      }),
    );
  const [marks, triage] =
    saved?.version === 2
      ? [saved.marks, saved.triage]
      : await Promise.all(["marks", "triage"].map((key) => storage.get(key)));
  return { history: normalize(marks, true), triage: normalize(triage, false) };
}

// Commit both maps under one key. A failed write leaves the last complete
// generation readable, even when an action changed both maps.
export function packInbox(history, triage) {
  const value = {
    version: 2,
    marks: [...normalize([...history], true)],
    triage: [...triage],
  };
  const raw = JSON.stringify(value);
  const bytes = Buffer.byteLength(raw);
  if (bytes < 220000) return JSON.parse(raw);
  if (bytes <= maxRaw) {
    const compressed = deflateSync(raw).toString("base64");
    if (compressed.length < 240000) return { compressed };
  }
  throw Object.assign(Error("STORAGE_QUOTA_EXCEEDED"), {
    code: "STORAGE_QUOTA_EXCEEDED",
  });
}

export function pruneMissing(map, envId, current, now) {
  let changed = false;
  for (const [key, value] of map) {
    if (current.has(key)) {
      if (value.missingSince) {
        delete value.missingSince;
        changed = true;
      }
      continue;
    }
    if (deviceOf(key) !== envId) continue;
    if (value.snoozedUntil <= now) {
      delete value.snoozedUntil;
      delete value.snoozedTurn;
      delete value.bucket;
      delete value.activeTurn;
      changed = true;
    }
    if (
      !value.pinnedAt &&
      !value.activeTurn &&
      !value.snoozedUntil &&
      !value.settledTurn &&
      !value.dismissed &&
      value.bucket !== "viewed"
    ) {
      map.delete(key);
    } else if (!value.missingSince) {
      value.missingSince = now;
      changed = true;
    } else if (
      now - value.missingSince >= 7 * 86400000 &&
      !(value.snoozedUntil > now)
    ) {
      map.delete(key);
      changed = true;
    }
  }
  return changed;
}
