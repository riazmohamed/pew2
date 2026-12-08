/**
 * Has an OG Coder conversation moved on since pew2's own agent last wrote it?
 *
 * pew2 keeps a conversation's agent loaded for a while after the phone last
 * used it, and a reopen reuses that process instead of starting a second one
 * on the same file. But the same conversation can be carried on meanwhile in
 * the `ogcoder` terminal or the GG Coder app, which append to the same
 * `.jsonl` (or, after a compaction, start a new one under the same
 * conversation id). The loaded agent never sees that: the phone was shown the
 * old history, and a prompt sent from it ran on the old history and branched
 * the conversation away from the work done at the desk (8 Dec).
 *
 * So the daemon notes the file's state whenever its own agent goes quiet, and
 * checks it before reusing that agent. Any doubt reads as "not moved", which
 * is exactly the old behaviour.
 */
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { encodeCwd } from "./ggcoder-history.js";

export interface ConversationStamp {
  /** The project's folder under `~/.gg/sessions`. */
  directory: string;
  /** The conversation's own file name in it. */
  file: string;
  mtimeMs: number;
  size: number;
  /** Shared by every file of this conversation, compactions included. */
  conversationId: string;
  /** When the stamp was taken; a newer file in the folder may be a continuation. */
  takenAt: number;
}

const HEADER_BYTES = 4096;

async function readHeader(file: string): Promise<Record<string, unknown> | undefined> {
  let handle;
  try {
    handle = await open(file, "r");
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    const line = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0] ?? "";
    const parsed: unknown = JSON.parse(line);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function conversationOf(header: Record<string, unknown> | undefined): string | undefined {
  if (header?.type !== "session") return undefined;
  const id = header.conversationId ?? header.id;
  return typeof id === "string" ? id : undefined;
}

/** The conversation's file as it stands now, or undefined when it cannot be found. */
export async function stampGgCoderConversation(
  agentSessionId: string,
  cwd: string,
  sessionsRoot = path.join(homedir(), ".gg", "sessions"),
  now = Date.now(),
): Promise<ConversationStamp | undefined> {
  const directory = path.join(sessionsRoot, encodeCwd(cwd));
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return undefined;
  }
  // Plain `.jsonl` only: a cold `.jsonl.gz` is not being written to.
  const suffix = `_${agentSessionId.slice(0, 8)}.jsonl`;
  for (const file of names.filter((name) => name.endsWith(suffix))) {
    const header = await readHeader(path.join(directory, file));
    if (header?.id !== agentSessionId) continue;
    const conversationId = conversationOf(header);
    if (!conversationId) continue;
    try {
      const info = await stat(path.join(directory, file));
      return {
        directory,
        file,
        mtimeMs: info.mtimeMs,
        size: info.size,
        conversationId,
        takenAt: now,
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Whether anything wrote to this conversation since the stamp: its own file
 * changed, or a newer file in the folder belongs to the same conversation (a
 * compaction at the desk starts one).
 */
export async function ggCoderConversationMoved(stamp: ConversationStamp): Promise<boolean> {
  try {
    const own = await stat(path.join(stamp.directory, stamp.file));
    if (own.mtimeMs !== stamp.mtimeMs || own.size !== stamp.size) return true;
  } catch {
    // Gone: archived or moved. Nothing here says it moved on.
    return false;
  }
  let names: string[];
  try {
    names = await readdir(stamp.directory);
  } catch {
    return false;
  }
  for (const name of names) {
    if (name === stamp.file || !name.endsWith(".jsonl")) continue;
    const file = path.join(stamp.directory, name);
    try {
      if ((await stat(file)).mtimeMs <= stamp.takenAt) continue;
    } catch {
      continue;
    }
    if (conversationOf(await readHeader(file)) === stamp.conversationId) return true;
  }
  return false;
}
