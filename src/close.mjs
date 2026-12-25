import { messages } from "./i18n.mjs";
import {
  cleanupBlocked,
  closeBlocked,
  machine,
  sessionId as idOf,
  validChatId,
} from "./model.mjs";

export function canClose(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return (
    major > 1 || (major === 1 && (minor > 4 || (minor === 4 && patch >= 321)))
  );
}

function reasonText({ status, reason = "" }, m) {
  if (status === "already-closed") return m.already;
  if (/home chat/i.test(reason)) return m.homeProtected;
  if (/open items/i.test(reason)) return m.openItems;
  if (/running workers|unread mail/i.test(reason)) return m.hasWorkers;
  if (/cannot tell/i.test(reason)) return m.unknownWork;
  if (/working|waits for/i.test(reason)) return m.busy;
  if (/looking at|has it open/i.test(reason)) return m.viewing;
  if (/automation/i.test(reason)) return m.automation;
  if (/another app/i.test(reason)) return m.external;
  if (/group chat/i.test(reason)) return m.group;
  if (/teammate/i.test(reason)) return m.teammate;
  if (/worker/i.test(reason)) return m.workerChat;
  if (/asking from/i.test(reason)) return m.current;
  if (/changed|no such chat/i.test(reason)) return m.chatChanged;
  return m.protectedChat;
}

export async function closeChats(
  hosts,
  input,
  call,
  refresh,
  signal,
  onClosed = () => {},
  lang = "en",
) {
  const m = messages[lang];
  const result = {
    ok: false,
    closedCount: 0,
    closedIds: [],
    skippedCount: 0,
    skippedReasons: [],
    unsupportedRemote: false,
    error: null,
  };
  const fail = (error) => ({ ...result, error });
  const { envId, machineId, botName, chatIds, days, activity } = input ?? {};
  const host = hosts.find((h) => h.envId === (envId ?? machineId));
  if (
    !host?.online ||
    (machineId != null && machineId !== host.env && machineId !== host.envId)
  )
    return fail(m.hostChanged);
  if (
    !botName ||
    !host.names.includes(botName) ||
    !Array.isArray(chatIds) ||
    !chatIds.length ||
    (activity != null &&
      (!Array.isArray(activity) || activity.length !== chatIds.length)) ||
    (days != null && ![3, 7].includes(days))
  )
    return fail(m.invalidBot);
  const ids = [...new Set(chatIds.map(idOf))];
  const confirmed =
    activity && new Map(chatIds.map((id, i) => [idOf(id), activity[i]]));
  const known = new Map(
    host.rows
      .filter((r) => r.isBot && !r.item && r.name === botName)
      .map((r) => [idOf(r.id), r]),
  );
  if (ids.some((id) => !validChatId(id) || known.get(id)?.home !== false))
    return fail(m.unsafe);

  const unsupported = () => {
    result.unsupportedRemote = host.env !== "local";
    return fail(machine(host.env, lang) + " · " + m.cliUpgrade);
  };
  const skip = (reason) => {
    result.skippedCount++;
    if (!result.skippedReasons.includes(reason))
      result.skippedReasons.push(reason);
  };
  let attempted = false;
  try {
    signal?.throwIfAborted();
    // The installed CLI and the actual target must both support close.
    const targets = new Set([host.envId, "local"]);
    for (const target of targets) {
      const status = await call(target, ["status"], signal);
      if (!canClose(status?.runtime?.appVersion)) return unsupported();
    }
    // Freeze the confirmed IDs, but re-read ownership and activity for each
    // batch. A previous CLI call may have taken up to thirty seconds.
    for (let i = 0; i < ids.length; i += 100) {
      signal?.throwIfAborted();
      const roster = await call(
        host.envId,
        ["bot", "chats", "--bot=" + botName],
        signal,
      );
      if (
        roster?.bot !== botName ||
        !Array.isArray(roster.chats) ||
        roster.truncated ||
        roster.nextCursor ||
        roster.warnings?.length
      )
        return fail(m.botChanged);
      if (
        !host.online ||
        host.directoryFailed ||
        host.failedChats?.includes(botName)
      )
        return fail(m.unavailable);
      const current = new Map(roster.chats.map((c) => [idOf(c.id), c]));
      if (current.size !== roster.chats.length) return fail(m.duplicates);
      const latest = new Map(
        host.rows
          .filter((r) => r.isBot && !r.item && r.name === botName)
          .map((r) => [idOf(r.id), r]),
      );
      const batch = [];
      for (const id of ids.slice(i, i + 100)) {
        const chat = current.get(id),
          row = latest.get(id);
        if (chat && (chat.home !== false || chat.homeOf != null))
          return fail(m.unsafe);
        if (!chat || chat.closed || !row || row.home !== false) skip(m.removed);
        else if (
          (confirmed && (chat.lastActivityAt ?? null) !== confirmed.get(id)) ||
          (chat.lastActivityAt ?? null) !==
            (known.get(id).lastActivityAt ?? null) ||
          row.lastActivityAt !== known.get(id).lastActivityAt ||
          [known.get(id), row, chat].some(
            days || ids.length > 1 ? cleanupBlocked : closeBlocked,
          ) ||
          ((days || ids.length > 1) &&
            (!Number.isSafeInteger(chat.lastActivityAt) ||
              chat.lastActivityAt <= 0 ||
              (days && Date.now() - chat.lastActivityAt < days * 86400000)))
        )
          skip(m.recent);
        else batch.push(id);
      }
      if (!batch.length) continue;
      signal?.throwIfAborted();
      attempted = true;
      const receipt = await call(
        host.envId,
        ["bot", "chats", "close", ...batch, "--bot=" + botName],
        signal,
      );
      const expected = new Set(batch.map(idOf));
      if (
        receipt?.bot !== botName ||
        !Array.isArray(receipt.chats) ||
        receipt.chats.length !== batch.length ||
        receipt.chats.some(
          (c) =>
            !expected.delete(idOf(c?.chatId)) ||
            !["closed", "refused", "already-closed"].includes(c.status),
        )
      )
        return fail(m.badReceipt);
      const closed = [];
      for (const chat of receipt.chats) {
        if (chat.status === "closed") closed.push(idOf(chat.chatId));
        else skip(reasonText(chat, m));
      }
      result.closedIds.push(...closed);
      result.closedCount += closed.length;
      if (closed.length) onClosed(host, botName, closed);
    }
    result.ok = true;
    return result;
  } catch (e) {
    if (
      e.unsupported ||
      /unknown command|not supported|incompatible_runtime|method_not_found/i.test(
        e.message,
      )
    )
      return unsupported();
    return fail(signal?.aborted ? m.aborted : m[e.code] || m.closeFailed);
  } finally {
    if (attempted || result.skippedCount) refresh(host.envId);
  }
}
