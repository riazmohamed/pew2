import { createReadStream, readFileSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { asRecord, asString } from "@pew2/protocol";
import { promisify } from "node:util";
import { createGunzip, gunzip } from "node:zlib";
import type { AgentSession } from "./connect.js";
import { historyImages, historyToolImages } from "../images.js";
import { historyThoughts } from "./history-content.js";

const gunzipAsync = promisify(gunzip);

interface StoredMessage {
  parentId: string | null;
  role?: "user" | "assistant";
  hasText: boolean;
}

/** GG Coder's stable cwd-to-directory encoding, shared by every persisted session. */
export function encodeCwd(cwd: string): string {
  return cwd
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/i, "")
    .replace(/[\\/]/g, "_")
    .replace(/[<>:"|?*]/g, "")
    .replace(/^_/, "");
}

function hasVisibleText(content: unknown): boolean {
  if (typeof content === "string") return content.length > 0;
  if (!Array.isArray(content)) return false;
  return content.some(
    (block) =>
      (block as { type?: string; text?: string })?.type === "text" &&
      ((block as { text?: string }).text?.length ?? 0) > 0,
  );
}

/**
 * The conversation's messages, root first, as ids. GG Coder writes one
 * conversation two ways: its terminal appends messages with no `parentId` and
 * never moves the header's `leafId`, while `AgentSession` (the desktop app, and
 * `ogcoder acp`, which pew2 runs) links each one and moves the leaf. A chat that
 * went terminal → phone → terminal had a leaf in the middle, a chain starting
 * at the phone's first message and the terminal's later work linked to
 * nothing, so the phone showed only the middle (8 Dec). Same two rules as
 * OG Coder's own `SessionManager.getBranch`:
 * - a leaf followed only by unlinked messages is stale: start at the last;
 * - an unlinked message continues to the message before it in the file.
 * A file only `AgentSession` wrote walks exactly as before.
 */
export function messageLineage(
  order: readonly string[],
  parentOf: (id: string) => string | null | undefined,
  leafId: string | undefined,
): string[] {
  const at = new Map(order.map((id, i) => [id, i]));
  let cursor: string | undefined = leafId ?? order.at(-1);
  const leafAt = leafId === undefined ? undefined : at.get(leafId);
  if (leafAt !== undefined) {
    const after = order.slice(leafAt + 1);
    if (after.length > 0 && after.every((id) => parentOf(id) === null)) cursor = after.at(-1);
  }
  const lineage: string[] = [];
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor) && at.has(cursor)) {
    visited.add(cursor);
    lineage.push(cursor);
    const parent = parentOf(cursor);
    const index = at.get(cursor)!;
    cursor = parent ?? (index > 0 ? order[index - 1] : undefined);
  }
  return lineage.reverse();
}

async function countFile(filePath: string, expectedSessionId: string): Promise<number | undefined> {
  const source = createReadStream(filePath);
  const input = filePath.endsWith(".gz") ? source.pipe(createGunzip()) : source;
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const messages = new Map<string, StoredMessage>();
  let sessionId: string | undefined;
  let leafId: string | undefined;

  try {
    for await (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = asRecord(parsed);
      if (entry?.type === "session") {
        sessionId = asString(entry.id);
        leafId = asString(entry.leafId);
      } else if (entry?.type === "message" && typeof entry.id === "string") {
        const message = asRecord(entry.message);
        messages.set(entry.id, {
          parentId: typeof entry.parentId === "string" ? entry.parentId : null,
          role:
            message?.role === "user" || message?.role === "assistant" ? message.role : undefined,
          hasText: hasVisibleText(message?.content),
        });
      }
    }
  } finally {
    lines.close();
  }

  if (sessionId !== expectedSessionId) return undefined;
  const lineage = messageLineage(
    [...messages.keys()],
    (id) => messages.get(id)?.parentId,
    leafId,
  ).map((id) => messages.get(id)!);

  let count = 0;
  let previousRole: StoredMessage["role"];
  for (const message of lineage) {
    if (!message.role || !message.hasText) continue;
    if (message.role !== previousRole) count += 1;
    previousRole = message.role;
  }
  return count;
}

async function countSession(
  session: AgentSession,
  sessionsRoot: string,
): Promise<number | undefined> {
  const directory = path.join(sessionsRoot, encodeCwd(session.cwd));
  const suffix = `_${session.sessionId.slice(0, 8)}.jsonl`;
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return undefined;
  }
  // Archival leaves a tiny `.jsonl` redirect beside `.jsonl.gz`. Try both: the
  // full session id in the header also rejects an eight-character prefix clash.
  const candidates = names.filter(
    (entry) => entry.endsWith(suffix) || entry.endsWith(`${suffix}.gz`),
  );
  for (const name of candidates) {
    const count = await countFile(path.join(directory, name), session.sessionId);
    if (count !== undefined) return count;
  }
  return undefined;
}

/**
 * Fill counts for GG Coder releases that predate ACP `_meta.messageCount`.
 *
 * Loading hundreds of sessions serially over ACP takes minutes. GG Coder's JSONL
 * store is local to the daemon, so bounded parallel reads produce the same rows
 * its ACP replay would render without opening or mutating any conversation.
 */
export async function hydrateGgCoderMessageCounts(
  sessions: AgentSession[],
  sessionsRoot = path.join(homedir(), ".gg", "sessions"),
): Promise<void> {
  const pending = sessions.filter((session) => session.messageCount === undefined);
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const session = pending[next++];
      if (!session) return;
      try {
        const count = await countSession(session, sessionsRoot);
        if (count !== undefined) session.messageCount = count;
      } catch {
        // ACP replay below remains the compatibility fallback for raced/corrupt files.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(12, pending.length) }, worker));
}

/** A `session/update` payload, or one of Ken's persisted verdicts (`kind: "autopilot"`). */
export type GgCoderDisplayUpdate = Record<string, unknown> | KenMarker;

interface DisplayStoredMessage {
  parentId: string | null;
  role?: "user" | "assistant" | "tool" | "system";
  content: unknown;
  provenance?: { kind?: string; visibility?: "transcript" | "hidden" | "summary" };
  /** Ken's (Autopilot) verdicts that sit just before this message on screen. */
  markersBefore?: KenMarker[];
}

/**
 * One of Ken's Autopilot verdicts, as GG Coder persists it: a `custom` entry
 * of kind `autopilot_marker`, off the message DAG, anchored by
 * `afterMessageCount` (non-system messages already on disk when it was
 * written). Replayed as the same `{ kind: "autopilot" }` event the live cycle
 * logs, so a reopened conversation shows the same Ken bubbles.
 */
export interface KenMarker {
  kind: "autopilot";
  phase: "prompted" | "done" | "human" | "capped" | "plan_accepted";
  reason?: string;
  body?: string;
}

const MARKER_PHASES: Record<string, KenMarker["phase"]> = {
  prompted: "prompted",
  done: "done",
  human: "human",
  capped: "capped",
  // The desktop's name for the moment Ken approved a plan.
  plan_approved: "plan_accepted",
};

function readMarker(data: unknown): (KenMarker & { afterMessageCount: number }) | undefined {
  const p = data as {
    version?: unknown;
    phase?: unknown;
    reason?: unknown;
    body?: unknown;
    afterMessageCount?: unknown;
  } | null;
  if (p?.version !== 1 || typeof p.phase !== "string") return undefined;
  const phase = MARKER_PHASES[p.phase];
  if (!phase) return undefined;
  return {
    kind: "autopilot",
    phase,
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
    ...(typeof p.body === "string" ? { body: p.body } : {}),
    afterMessageCount: typeof p.afterMessageCount === "number" ? p.afterMessageCount : 0,
  };
}

interface DisplayCheckpoint {
  header: {
    id: string;
    conversationId?: string;
    parentSessionId?: string;
    leafId?: string;
  };
  messages: DisplayStoredMessage[];
  /** Markers anchored after the last message. */
  trailing: KenMarker[];
  path: string;
}

async function readCheckpoint(filePath: string): Promise<DisplayCheckpoint | undefined> {
  const bytes = await readFile(filePath);
  const text = filePath.endsWith(".gz")
    ? (await gunzipAsync(bytes)).toString("utf8")
    : bytes.toString("utf8");
  let header: DisplayCheckpoint["header"] | undefined;
  const messages = new Map<string, DisplayStoredMessage>();
  // File order of messages and Ken markers: a marker's anchor can only be
  // trusted up to where it was actually written (GG Coder's resolveAnchor).
  const order: (
    { message: string; system: boolean } | { marker: KenMarker & { afterMessageCount: number } }
  )[] = [];

  for (const line of text.split("\n")) {
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const entry = asRecord(parsed);
    if (entry?.type === "session" && typeof entry.id === "string") {
      header = {
        id: entry.id,
        conversationId: typeof entry.conversationId === "string" ? entry.conversationId : undefined,
        parentSessionId:
          typeof entry.parentSessionId === "string" ? entry.parentSessionId : undefined,
        leafId: typeof entry.leafId === "string" ? entry.leafId : undefined,
      };
    } else if (entry?.type === "message" && typeof entry.id === "string") {
      const message = asRecord(entry.message);
      order.push({ message: entry.id, system: message?.role === "system" });
      messages.set(entry.id, {
        parentId: typeof entry.parentId === "string" ? entry.parentId : null,
        // Kept as written, like `content`: the readers below compare these to
        // the values they expect, so an unfamiliar one simply matches nothing.
        role: asString(message?.role) as DisplayStoredMessage["role"],
        content: message?.content,
        provenance: asRecord(message?.provenance) as DisplayStoredMessage["provenance"],
      });
    } else if (entry?.type === "custom" && entry.kind === "autopilot_marker") {
      const marker = readMarker(entry.data);
      if (marker) order.push({ marker });
    }
  }
  if (!header) return undefined;

  const lineageIds = messageLineage(
    order.flatMap((item) => ("message" in item ? [item.message] : [])),
    (id) => messages.get(id)?.parentId,
    header.leafId,
  );
  const visited = new Set(lineageIds);
  const lineage = lineageIds.map((id) => messages.get(id)!);

  // Place each marker before the message that follows its anchor. Anchors
  // count on-branch, non-system messages; a stale anchor (above where the
  // marker was written) is clamped down, one past the end is dropped, and
  // exact duplicates from old re-persist paths are kept once.
  const nonSystem = lineage.filter((message) => message.role !== "system");
  const trailing: KenMarker[] = [];
  const seen = new Set<string>();
  let onBranchSoFar = 0;
  for (const item of order) {
    if ("message" in item) {
      if (!item.system && visited.has(item.message)) onBranchSoFar += 1;
      continue;
    }
    const { afterMessageCount, ...marker } = item.marker;
    const anchor = Math.min(afterMessageCount, onBranchSoFar);
    if (anchor > nonSystem.length) continue;
    const key = JSON.stringify([marker.phase, anchor, marker.reason ?? null, marker.body ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    const target = nonSystem[anchor];
    if (target) (target.markersBefore ??= []).push(marker);
    else trailing.push(marker);
  }
  return { header, messages: lineage, trailing, path: filePath };
}

async function findCheckpoint(
  sessionId: string,
  directory: string,
  expectedConversationId?: string,
): Promise<DisplayCheckpoint | undefined> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return undefined;
  }
  const suffix = `_${sessionId.slice(0, 8)}.jsonl`;
  // Prefer the archive when both it and a tiny redirect file exist.
  const candidates = names
    .filter((name) => name.endsWith(suffix) || name.endsWith(`${suffix}.gz`))
    .sort((left, right) => Number(right.endsWith(".gz")) - Number(left.endsWith(".gz")));
  for (const name of candidates) {
    try {
      const checkpoint = await readCheckpoint(path.join(directory, name));
      if (
        checkpoint?.header.id === sessionId &&
        (!expectedConversationId ||
          (checkpoint.header.conversationId ?? checkpoint.header.id) === expectedConversationId)
      ) {
        return checkpoint;
      }
    } catch {
      // A raced or corrupt candidate does not prevent trying its archive twin.
    }
  }
  return undefined;
}

async function findCheckpointAcrossRoot(
  sessionId: string,
  sessionsRoot: string,
  expectedConversationId: string,
  skipDirectory: string,
): Promise<DisplayCheckpoint | undefined> {
  let entries;
  try {
    entries = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return undefined;
  }
  // Cross-workspace compaction is unusual; search directories concurrently only
  // when the parent was not beside its child.
  const matches = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(sessionsRoot, entry.name))
      .filter((directory) => directory !== skipDirectory)
      .map((directory) => findCheckpoint(sessionId, directory, expectedConversationId)),
  );
  return matches.find((checkpoint) => checkpoint !== undefined);
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) =>
      (part as { type?: string })?.type === "text" &&
      typeof (part as { text?: unknown })?.text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join("\n");
}

function visibility(message: DisplayStoredMessage): "transcript" | "hidden" | "summary" {
  if (message.provenance?.visibility) return message.provenance.visibility;
  if (message.role === "system") return "hidden";
  const text = messageText(message.content);
  if (message.role === "user" && text.startsWith("[Previous conversation summary]")) {
    return "summary";
  }
  if (
    message.role === "assistant" &&
    text.startsWith("I have the full context from the summary above")
  ) {
    return "hidden";
  }
  return "transcript";
}

function canonicalValue(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\r\n?/g, "\n").trimEnd();
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalValue(entry)]),
    );
  }
  return value;
}

function reconstructCheckpoints(checkpoints: DisplayCheckpoint[]): {
  transcript: DisplayStoredMessage[];
  trailing: KenMarker[];
} {
  const transcript: DisplayStoredMessage[] = [];
  let trailing: KenMarker[] = [];
  const transcriptKeys: string[] = [];
  for (let index = 0; index < checkpoints.length; index += 1) {
    const checkpoint = checkpoints[index]!;
    const parent = checkpoints[index - 1];
    const parentAvailable =
      parent !== undefined && checkpoint.header.parentSessionId === parent.header.id;
    // A message that is not shown hands its Ken markers to the next one that
    // is (or to the end), so a verdict next to a hidden automation turn stays.
    const messages: DisplayStoredMessage[] = [];
    let carried: KenMarker[] = [];
    for (const message of checkpoint.messages) {
      const state = visibility(message);
      const shown = state !== "hidden" && !(state === "summary" && parentAvailable);
      const markers = [...carried, ...(message.markersBefore ?? [])];
      if (!shown) {
        carried = markers;
        continue;
      }
      carried = [];
      messages.push(
        markers.length > 0
          ? { ...message, markersBefore: markers }
          : { ...message, markersBefore: undefined },
      );
    }
    const checkpointTrailing = [...carried, ...checkpoint.trailing];
    const keys = messages.map((message) =>
      JSON.stringify(
        canonicalValue({
          role: message.role,
          content: message.content,
          provenance: message.provenance ?? null,
        }),
      ),
    );

    let overlap = Math.min(transcriptKeys.length, keys.length);
    while (overlap > 0) {
      const start = transcriptKeys.length - overlap;
      if (keys.slice(0, overlap).every((key, offset) => transcriptKeys[start + offset] === key)) {
        break;
      }
      overlap -= 1;
    }
    // The overlap is the parent's copy of the same turns, markers included
    // (compaction re-persists them), so the parent's copies are the ones kept.
    // A parent's trailing markers belong before this checkpoint's first new
    // message.
    const fresh = messages.slice(overlap);
    if (trailing.length > 0 && fresh[0]) {
      fresh[0] = { ...fresh[0], markersBefore: [...trailing, ...(fresh[0].markersBefore ?? [])] };
      trailing = [];
    }
    transcript.push(...fresh);
    transcriptKeys.push(...keys.slice(overlap));
    if (fresh.length > 0 || index === 0) trailing = [...trailing, ...checkpointTrailing];
  }
  return { transcript, trailing };
}

/**
 * Read GG Coder's display transcript directly so UI paint does not wait for its
 * machine-wide ACP checkpoint scan. The live ACP process still loads in parallel
 * and remains authoritative for prompts and subsequent updates.
 */
export async function loadGgCoderDisplayHistory(
  sessionId: string,
  cwd: string,
  sessionsRoot = path.join(homedir(), ".gg", "sessions"),
): Promise<GgCoderDisplayUpdate[] | undefined> {
  const directory = path.join(sessionsRoot, encodeCwd(cwd));
  const newest = await findCheckpoint(sessionId, directory);
  if (!newest) return undefined;
  const conversationId = newest.header.conversationId ?? newest.header.id;
  const checkpoints = [newest];
  const visited = new Set([newest.header.id]);
  let current = newest;

  while (current.header.parentSessionId && !visited.has(current.header.parentSessionId)) {
    const parentId = current.header.parentSessionId;
    const parent =
      (await findCheckpoint(parentId, directory, conversationId)) ??
      (await findCheckpointAcrossRoot(parentId, sessionsRoot, conversationId, directory));
    if (!parent) break;
    visited.add(parent.header.id);
    checkpoints.unshift(parent);
    current = parent;
  }

  const updates: GgCoderDisplayUpdate[] = [];
  const assetDirs = checkpoints.map((checkpoint) => assetDirFor(checkpoint.path));
  const { transcript, trailing } = reconstructCheckpoints(checkpoints);
  let carried: KenMarker[] = [];
  for (const message of transcript) {
    // Ken's verdicts are not session/update frames: they go out as the same
    // `{ kind: "autopilot" }` event the live cycle logs (see Daemon.connectSession).
    const markers = [...carried, ...(message.markersBefore ?? [])];
    if (message.provenance?.kind === "automation" || message.provenance?.kind === "notification") {
      carried = markers;
      continue;
    }
    carried = [];
    updates.push(...markers);
    // Titles and outcomes only: a reopened chat shows what the agent did
    // between its replies, without a whole history's tool output on the wire.
    updates.push(...messageDisplayUpdates(message, { assetDirs, tools: "titles" }));
  }
  updates.push(...carried, ...trailing);
  return updates;
}

/** Largest picture read back from OG Coder's asset folder, as for attachments. */
const MAX_ASSET_BYTES = 8 * 1024 * 1024;

/** OG Coder keeps a conversation's pictures in `<file without .jsonl>.assets/`. */
export function assetDirFor(file: string): string {
  return `${file.replace(/\.jsonl(\.gz)?$/, "")}.assets`;
}

/**
 * Reads a `gg-session-asset:v1:<sha256>` marker back into base64, from the
 * first folder that has it. Only a bare hex name is looked up, so a marker can
 * never name a path; anything missing or oversized is left out.
 */
function assetResolver(dirs: string[]): (data: string) => string | undefined {
  return (data) => {
    const sha = /^gg-session-asset:v\d+:([0-9a-f]{64})$/.exec(data)?.[1];
    if (!sha) return undefined;
    for (const dir of dirs) {
      try {
        const file = path.join(dir, sha);
        if (statSync(file).size > MAX_ASSET_BYTES) return undefined;
        return readFileSync(file).toString("base64");
      } catch {
        // Not in this checkpoint's folder; try the next.
      }
    }
    return undefined;
  };
}

/**
 * One stored message as the display updates history renders it.
 *
 * Shared by the history load above and the live mirror of a native OG Coder
 * window (`ggcoder-mirror.ts`), so a message reads the same either way.
 * `tools` adds ACP `tool_call` / `tool_call_update` frames. The live path
 * sends them whole, where they drive the phone's activity line. History sends
 * `"titles"`: each tool's title, kind and outcome, for the tool line the phone
 * draws between two replies, and none of the input or output.
 */
export function messageDisplayUpdates(
  message: {
    role?: string;
    content: unknown;
    provenance?: { kind?: string; visibility?: "transcript" | "hidden" | "summary" };
  },
  options: {
    tools?: boolean | "titles";
    assetDirs?: string[];
    /**
     * Keep GG Coder's `[DONE:n]` plan-step markers in agent text. Only the
     * live mirror wants them (it ticks the plan's steps off and strips them
     * itself); everywhere else they are hidden, as GG Coder hides them.
     */
    keepDoneMarkers?: boolean;
  } = {},
): Record<string, unknown>[] {
  const resolveData = options.assetDirs?.length ? assetResolver(options.assetDirs) : undefined;
  // ACP updates only: Ken's markers are placed by the history loop around these.
  const updates: Record<string, unknown>[] = [];
  if (message.provenance?.kind === "automation" || message.provenance?.kind === "notification") {
    return updates;
  }
  if (message.role === "tool") {
    if (options.tools && Array.isArray(message.content)) {
      for (const block of message.content as {
        type?: string;
        toolCallId?: unknown;
        isError?: unknown;
      }[]) {
        if (block?.type === "tool_result" && typeof block.toolCallId === "string") {
          // The output too, as GG Coder's own ACP sends it, so the phone shows
          // what the step did, not just that it finished (29 Oct).
          const output =
            options.tools === "titles"
              ? ""
              : clipToolOutput(messageText((block as { content?: unknown }).content));
          updates.push({
            sessionUpdate: "tool_call_update",
            toolCallId: block.toolCallId,
            status: block.isError === true ? "failed" : "completed",
            ...(output && {
              content: [{ type: "content", content: { type: "text", text: output } }],
            }),
          });
        }
      }
    }
    const images = [
      ...historyImages(message.content, resolveData),
      ...historyToolImages(message.content, resolveData),
    ];
    if (images.length > 0) {
      updates.push({ sessionUpdate: "agent_message_chunk", content: images });
    }
    return updates;
  }
  if (message.role === "user") {
    const text = messageText(message.content).trim();
    const images = historyImages(message.content, resolveData);
    // A pasted screenshot may be the whole message, so both are checked.
    if (text || images.length > 0) {
      updates.push({
        sessionUpdate: "user_message_chunk",
        content: images.length > 0 ? [{ type: "text", text }, ...images] : { type: "text", text },
      });
    }
    return updates;
  }
  if (message.role === "assistant") {
    const thought = historyThoughts(message.content);
    if (thought) {
      updates.push({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: thought },
      });
    }
    const said = messageText(message.content);
    const text = options.keepDoneMarkers ? said : stripPlanMarkers(said);
    const images = historyImages(message.content, resolveData);
    if (text || images.length > 0) {
      updates.push({
        sessionUpdate: "agent_message_chunk",
        content: images.length > 0 ? [{ type: "text", text }, ...images] : { type: "text", text },
      });
    }
    if (options.tools && Array.isArray(message.content)) {
      for (const block of message.content as {
        type?: string;
        id?: unknown;
        name?: unknown;
        args?: unknown;
      }[]) {
        if (block?.type === "tool_call" && typeof block.id === "string") {
          const name = typeof block.name === "string" ? block.name : "tool";
          const args =
            block.args && typeof block.args === "object"
              ? (block.args as Record<string, unknown>)
              : {};
          // The same title and kind GG Coder's ACP gives a tool ("bash(npm
          // test)", not "bash"), so a mirrored window reads like the laptop.
          updates.push({
            sessionUpdate: "tool_call",
            toolCallId: block.id,
            title: toolTitle(name, args),
            name,
            kind: TOOL_KINDS[name] ?? "other",
            status: "in_progress",
            ...(options.tools !== "titles" && { rawInput: block.args }),
          });
        }
      }
    }
  }
  return updates;
}

/** Agent text without GG Coder's `[DONE:n]` step markers (ggcoder utils/plan-steps.ts). */
function stripPlanMarkers(text: string): string {
  if (!text.includes("[DONE:")) return text;
  return text
    .replace(/\[DONE:\d+\]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** GG Coder tool name -> ACP ToolKind (ggcoder modes/acp-mode.ts TOOL_KINDS). */
const TOOL_KINDS: Record<string, string> = {
  read: "read",
  ls: "read",
  find: "read",
  grep: "search",
  web_search: "search",
  edit: "edit",
  write: "edit",
  bash: "execute",
  screenshot: "execute",
  web_fetch: "fetch",
  source_path: "fetch",
  subagent: "think",
  spawn_agent: "think",
  enter_plan: "switch_mode",
  exit_plan: "switch_mode",
};

/**
 * A one-line tool title, as GG Coder's ACP builds it (acp-mode.ts toolTitle):
 * the tool and its first string argument (the command, path or query),
 * clipped for a phone.
 */
export function toolTitle(name: string, args: Record<string, unknown>): string {
  for (const value of Object.values(args)) {
    if (typeof value !== "string" || value.length === 0) continue;
    const flat = value.replace(/\s+/g, " ").trim();
    const clipped = flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
    return `${name}(${clipped})`;
  }
  return name;
}

/** Tool output kept for the phone: enough to read, not a whole build log. */
const TOOL_OUTPUT_MAX = 16_000;

function clipToolOutput(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TOOL_OUTPUT_MAX
    ? `${trimmed.slice(0, TOOL_OUTPUT_MAX)}\n… (${trimmed.length - TOOL_OUTPUT_MAX} more characters)`
    : trimmed;
}

/** Whether a stored message is shown in a transcript at all. */
export function isTranscriptMessage(message: {
  role?: string;
  content: unknown;
  provenance?: { kind?: string; visibility?: "transcript" | "hidden" | "summary" };
}): boolean {
  return visibility(message as DisplayStoredMessage) === "transcript";
}
