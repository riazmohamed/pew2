/**
 * Readable titles for Teams Autopilot's coding sessions.
 *
 * Autopilot hands a task to OG Coder by opening a window in the task's
 * worktree and typing `/autopilot take <task id>`. OG Coder saves the
 * *expanded* command as the first message and titles the conversation with
 * its first 100 characters, so every one of them reads "## Command Template
 * # Autopilot, from the coding agent…" on the phone, and the task id falls
 * past the cut. The id is still in the saved conversation ("User request:
 * `take <id>`"), and Autopilot keeps each task's own title in
 * `~/.gg/teams-autopilot/tasks.json`, so the row can say what the work is.
 *
 * Best-effort throughout: any file that is missing or unreadable leaves the
 * agent's own title in place.
 */
import { createReadStream } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { createGunzip } from "node:zlib";
import { AUTOPILOT_TEMPLATE_PREFIX, asRecord, asString } from "@pew2/protocol";
import type { AgentSession } from "./connect.js";
import { encodeCwd } from "./ggcoder-history.js";

const TASK_ID = /\btake\s+`?(\d{8}-\d{6}-[0-9a-f]{6})\b/;
/**
 * The take request is the first user message, but OG Coder writes its own
 * setup entries before it (88 in one seen on 18 Nov), so the bound only stops
 * a conversation with no user message from being read to the end.
 */
const MAX_LINES = 500;

export interface AutopilotTitleOptions {
  sessionsRoot?: string;
  tasksFile?: string;
}

export function isAutopilotTemplateTitle(title: string | undefined): boolean {
  return (title ?? "").trimStart().startsWith(AUTOPILOT_TEMPLATE_PREFIX);
}

/** "Autopilot: <task title>", or the bare id when the task is no longer on file. */
export function autopilotTitle(taskId: string, taskTitle: string | undefined): string {
  const title = taskTitle?.replace(/\s+/g, " ").trim();
  return title ? `Autopilot: ${title}` : `Autopilot task ${taskId}`;
}

/** Rewrites, in place, the titles of sessions started by `/autopilot take`. */
export async function retitleAutopilotSessions(
  sessions: AgentSession[],
  options: AutopilotTitleOptions = {},
): Promise<void> {
  const targets = sessions.filter((session) => isAutopilotTemplateTitle(session.title));
  if (targets.length === 0) return;
  const sessionsRoot = options.sessionsRoot ?? path.join(homedir(), ".gg", "sessions");
  const tasks = await readTaskTitles(
    options.tasksFile ?? path.join(homedir(), ".gg", "teams-autopilot", "tasks.json"),
  );
  await Promise.all(
    targets.map(async (session) => {
      try {
        const taskId = await takenTaskId(session, sessionsRoot);
        if (taskId) session.title = autopilotTitle(taskId, tasks.get(taskId));
      } catch {
        // Keep the agent's title.
      }
    }),
  );
}

async function readTaskTitles(file: string): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  try {
    const parsed = asRecord(JSON.parse(await readFile(file, "utf8")));
    const tasks = parsed?.tasks;
    const list = Array.isArray(tasks) ? tasks : Object.values(asRecord(tasks) ?? {});
    for (const raw of list) {
      const task = asRecord(raw);
      const id = asString(task?.id);
      const title = asString(task?.title);
      if (id && title) titles.set(id, title);
    }
  } catch {
    // No Autopilot here, or its file is mid-write: ids alone will do.
  }
  return titles;
}

async function takenTaskId(
  session: AgentSession,
  sessionsRoot: string,
): Promise<string | undefined> {
  const directory = path.join(sessionsRoot, encodeCwd(session.cwd));
  const suffix = `_${session.sessionId.slice(0, 8)}.jsonl`;
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (!name.endsWith(suffix) && !name.endsWith(`${suffix}.gz`)) continue;
    const id = await firstTaskId(path.join(directory, name));
    if (id) return id;
  }
  return undefined;
}

async function firstTaskId(file: string): Promise<string | undefined> {
  const source = createReadStream(file);
  const input = file.endsWith(".gz") ? source.pipe(createGunzip()) : source;
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let read = 0;
  try {
    for await (const line of lines) {
      if (++read > MAX_LINES) break;
      let entry: Record<string, unknown> | undefined;
      try {
        entry = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      const message = asRecord(entry?.message);
      if (entry?.type !== "message" || message?.role !== "user") continue;
      const content = message.content;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((part) => asString(asRecord(part)?.text) ?? "").join(" ")
            : "";
      return TASK_ID.exec(text)?.[1];
    }
  } finally {
    lines.close();
    source.destroy();
  }
  return undefined;
}
