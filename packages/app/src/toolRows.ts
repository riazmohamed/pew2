/**
 * Tool work as a row of the transcript.
 *
 * The live strip under the title (`activity.ts`) says what the agent is doing
 * now and forgets it when the turn ends. This is the same work kept where it
 * happened: one quiet line between two pieces of prose, "Ran 2 commands · read
 * 3 files", that opens the tool sheet for that run.
 *
 * Pure and React-free, like `chunks.ts`: the placement rule and the wording
 * are the parts worth testing, and one definition serves the live path, replay
 * and background chats, so a chat reads the same however it was loaded.
 */
import {
  newToolRun,
  patchToolRun,
  type ToolContent,
  type ToolKind,
  type ToolPatch,
  type ToolRun,
} from "./activity";
import { isEmptyTurn } from "./chunks";
import type { Turn } from "./daemonTypes";

/**
 * Output kept per tool in the transcript.
 *
 * Far below the live sheet's own limit, because these rows stay for the life
 * of the conversation and every conversation holds its own. Enough to read
 * what a step did; the live sheet still has the whole of it while the turn is
 * the current one (`sheetTools`).
 */
export const ROW_OUTPUT_MAX = 8_000;

function clipContent(content: ToolContent[] | undefined): ToolContent[] | undefined {
  if (!content) return content;
  let left = ROW_OUTPUT_MAX;
  const cut = (text: string, limit: number): string => {
    const room = Math.max(0, Math.min(limit, left));
    if (text.length <= room) {
      left -= text.length;
      return text;
    }
    left -= room;
    return `${text.slice(0, room)}\n… (${text.length - room} more characters)`;
  };
  return content.map((block) => {
    if (block.type === "content") return { ...block, text: cut(block.text, left) };
    if (block.type === "diff") {
      // Both sides to the same length, so the part that is kept still lines up
      // as a diff rather than reading as one file replacing a shorter one.
      const half = Math.floor(left / 2);
      return { ...block, oldText: cut(block.oldText, half), newText: cut(block.newText, half) };
    }
    return block;
  });
}

function clipPatch(patch: ToolPatch): ToolPatch {
  return patch.content ? { ...patch, content: clipContent(patch.content) } : patch;
}

/**
 * The open row of one kind in the stretch since the last piece of prose.
 *
 * Between two pieces of prose there is at most one Thought row and one tool
 * line. A thinking model alternates reasoning and tools many times before it
 * says anything, and a row per switch would read Thought, tools, Thought,
 * tools down the screen; this is what folds that into one of each.
 *
 * Whitespace an agent emits between steps draws nothing, so it does not count
 * as prose here either.
 */
export function openRow(turns: readonly Turn[], role: "thought" | "tools"): number {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    if (turn.role === role) return index;
    if (turn.role === "thought" || turn.role === "tools") continue;
    if (turn.role === "agent" && isEmptyTurn(turn)) continue;
    return -1;
  }
  return -1;
}

/**
 * Apply one tool call or update to a working copy of a transcript.
 *
 * An update goes to the tool it names wherever that row now sits: a command
 * often finishes after the agent has started talking again, and its result
 * belongs with the call, not in a second line under the prose. A tool not seen
 * before joins the tool line open in this stretch, or starts one.
 *
 * @returns whether anything changed, so a caller can skip the render.
 */
export function applyToolPatch(turns: Turn[], key: string, patch: ToolPatch): boolean {
  const clipped = clipPatch(patch);
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const row = turns[index]!;
    if (row.role !== "tools" || !row.tools) continue;
    const at = row.tools.findIndex((tool) => tool.id === patch.id);
    if (at < 0) continue;
    const next = patchToolRun(row.tools[at]!, clipped);
    if (next === row.tools[at]) return false;
    const tools = [...row.tools];
    tools[at] = next;
    turns[index] = { ...row, tools };
    return true;
  }

  const tool = newToolRun(clipped);
  const open = openRow(turns, "tools");
  if (open >= 0) {
    const row = turns[open]!;
    turns[open] = { ...row, tools: [...(row.tools ?? []), tool] };
  } else {
    turns.push({ id: key, role: "tools", text: "", tools: [tool] });
  }
  return true;
}

/**
 * The newest row that is something said, stepping over tool lines.
 *
 * Several rules ask "what was the last thing in this chat": whether the turn
 * failed, whether the agent is answering, what to pulse for. A tool line is
 * work, not a message, and those rules predate it, so they read through this
 * and behave as they did before tool lines existed.
 */
export function lastSpoken<T extends { role: string }>(turns: readonly T[]): T | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index]!.role !== "tools") return turns[index];
  }
  return undefined;
}

/** How many rows are messages, for a count that says "messages". */
export function messageRows(turns: readonly unknown[]): number {
  let count = 0;
  for (const turn of turns) {
    if ((turn as { role?: unknown } | null)?.role !== "tools") count += 1;
  }
  return count;
}

const isRunning = (tool: ToolRun) => tool.status === "pending" || tool.status === "in_progress";

/**
 * The tool line that is still running, if the turn is.
 *
 * Only the newest line since the last prompt. A tool in an older turn that
 * never reported an end (a cancelled run, a history file that stops short) is
 * not running now, whatever its status says.
 */
export function liveToolRowKey(turns: readonly Turn[], working: boolean): string | undefined {
  if (!working) return undefined;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    if (turn.role === "user") return undefined;
    if (turn.role !== "tools") continue;
    return turn.tools?.some(isRunning) ? (turn.key ?? turn.id) : undefined;
  }
  return undefined;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * What a line counts, in the order it says it. Deleting and moving a file are
 * edits to the project, the same family the receipt's verb uses.
 */
const GROUPS: {
  kinds: ToolKind[];
  done: (count: number) => string;
  live: (count: number) => string;
}[] = [
  {
    kinds: ["execute"],
    done: (n) => `ran ${plural(n, "command", "commands")}`,
    live: (n) => plural(n, "command", "commands"),
  },
  {
    kinds: ["read"],
    done: (n) => `read ${plural(n, "file", "files")}`,
    live: (n) => `${plural(n, "file", "files")} read`,
  },
  {
    kinds: ["edit", "delete", "move"],
    done: (n) => `edited ${plural(n, "file", "files")}`,
    live: (n) => `${plural(n, "file", "files")} edited`,
  },
  {
    kinds: ["search"],
    done: (n) => plural(n, "search", "searches"),
    live: (n) => plural(n, "search", "searches"),
  },
  {
    kinds: ["fetch"],
    done: (n) => plural(n, "fetch", "fetches"),
    live: (n) => plural(n, "fetch", "fetches"),
  },
];

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A run of tools as one line: "Ran 2 commands · read 3 files · 1 failed".
 *
 * Counts are tool calls, as the agent reported them. While the run is live the
 * line leads with "Running…" and the same counts, so it does not claim "ran"
 * for a command that has not come back.
 */
export function toolSummary(tools: readonly ToolRun[], live = false): string {
  const parts: string[] = [];
  let counted = 0;
  for (const group of GROUPS) {
    const count = tools.filter((tool) => group.kinds.includes(tool.kind)).length;
    if (count === 0) continue;
    counted += count;
    parts.push(live ? group.live(count) : group.done(count));
  }
  const rest = tools.length - counted;
  if (rest > 0) {
    // "Other" only when there is something for it to be other than.
    const noun = plural(
      rest,
      counted > 0 ? "other tool" : "tool",
      counted > 0 ? "other tools" : "tools",
    );
    parts.push(live || counted > 0 ? noun : `used ${noun}`);
  }
  const failed = tools.filter((tool) => tool.status === "failed").length;
  if (failed > 0) parts.push(`${failed} failed`);
  if (live) return ["Running…", ...parts].join(" · ");
  return parts.length > 0 ? capitalise(parts.join(" · ")) : "Worked";
}

/**
 * The tools a line opens in the sheet.
 *
 * The row holds a cut copy of each tool's output. While the turn is the
 * current one the live fold (or its receipt) still has the whole of it, so the
 * sheet shows that copy where there is one and the row's own where there is
 * not: an old turn, a reopened chat.
 */
export function sheetTools(
  row: readonly ToolRun[],
  ...full: (readonly ToolRun[] | undefined)[]
): readonly ToolRun[] {
  const byId = new Map<string, ToolRun>();
  for (const source of full) for (const tool of source ?? []) byId.set(tool.id, tool);
  if (byId.size === 0) return row;
  return row.map((tool) => byId.get(tool.id) ?? tool);
}
