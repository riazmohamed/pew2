import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { AgentSession } from "./connect.js";
import { encodeCwd } from "./ggcoder-history.js";
import { autopilotTitle, retitleAutopilotSessions } from "./autopilot-titles.js";

const TEMPLATE =
  "## Command Template # Autopilot, from the coding agent The autopilot watches Teams and email and ans";

function transcript(id: string, request: string): string {
  const lines = [
    { type: "session", id },
    // OG Coder writes setup entries before the first message.
    ...Array.from({ length: 90 }, () => ({ type: "custom", kind: "x" })),
    {
      type: "message",
      id: "m1",
      parentId: null,
      message: {
        role: "user",
        content: `## Command Template\n\nUser request:\n\n\`${request}\`\n`,
      },
    },
  ];
  return lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-autopilot-"));
  const sessionsRoot = path.join(root, "sessions");
  const cwd = "/Users/me/fms/.worktrees/20261216-170132-7d1f92";
  const dir = path.join(sessionsRoot, encodeCwd(cwd));
  await mkdir(dir, { recursive: true });
  const tasksFile = path.join(root, "tasks.json");
  await writeFile(
    tasksFile,
    JSON.stringify({ tasks: [{ id: "20261216-162507-d22379", title: "Verizon France  Ayvens" }] }),
  );
  return { sessionsRoot, tasksFile, cwd, dir };
}

test("an Autopilot session is named after its task, read from a plain or an archived transcript", async () => {
  const { sessionsRoot, tasksFile, cwd, dir } = await fixture();
  await writeFile(
    path.join(dir, "2026-12-16T10-00-00-000Z_aaaaaaaa.jsonl"),
    transcript("aaaaaaaa-1", "take 20261216-162507-d22379"),
  );
  // Archived: a redirect beside the gzip, as OG Coder leaves it.
  await writeFile(
    path.join(dir, "2026-12-16T11-00-00-000Z_bbbbbbbb.jsonl"),
    JSON.stringify({ type: "gg_session_redirect", version: 1 }) + "\n",
  );
  await writeFile(
    path.join(dir, "2026-12-16T11-00-00-000Z_bbbbbbbb.jsonl.gz"),
    gzipSync(transcript("bbbbbbbb-1", "take 20261201-085811-1aa15c")),
  );
  const sessions: AgentSession[] = [
    { sessionId: "aaaaaaaa-1", cwd, title: TEMPLATE },
    { sessionId: "bbbbbbbb-1", cwd, title: TEMPLATE },
    { sessionId: "cccccccc-1", cwd, title: "fix the upload" },
  ];

  await retitleAutopilotSessions(sessions, { sessionsRoot, tasksFile });

  expect(sessions.map((s) => s.title)).toEqual([
    "Autopilot: Verizon France Ayvens",
    // No longer in tasks.json: the id still says which task it was.
    "Autopilot task 20261201-085811-1aa15c",
    "fix the upload",
  ]);
});

test("a missing transcript or tasks file leaves the agent's title", async () => {
  const { sessionsRoot, cwd } = await fixture();
  const sessions: AgentSession[] = [{ sessionId: "dddddddd-1", cwd, title: TEMPLATE }];
  await retitleAutopilotSessions(sessions, { sessionsRoot, tasksFile: "/nowhere/tasks.json" });
  expect(sessions[0]?.title).toBe(TEMPLATE);
});

test("the title reads as the task, on one line", () => {
  expect(autopilotTitle("x", " Xerox:\n finish set-up ")).toBe("Autopilot: Xerox: finish set-up");
  expect(autopilotTitle("20261216-162507-d22379", undefined)).toBe(
    "Autopilot task 20261216-162507-d22379",
  );
});
