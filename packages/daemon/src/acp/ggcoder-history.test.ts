import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSession } from "./connect";
import {
  assetDirFor,
  encodeCwd,
  hydrateGgCoderMessageCounts,
  loadGgCoderDisplayHistory,
  messageDisplayUpdates,
  messageLineage,
} from "./ggcoder-history";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("counts the unopened GG Coder lineage exactly as ACP replay renders it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-gg-history-"));
  roots.push(root);
  const cwd = "/Users/test/my-project";
  const directory = path.join(root, "Users_test_my-project");
  await mkdir(directory, { recursive: true });
  const sessionId = "12345678-1234-1234-1234-123456789abc";
  const entries = [
    { type: "session", id: sessionId, cwd, leafId: "a3" },
    { type: "message", id: "u1", parentId: null, message: { role: "user", content: "Question" } },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      message: { role: "assistant", content: [{ type: "text", text: "Working" }] },
    },
    {
      type: "message",
      id: "tool",
      parentId: "a1",
      message: { role: "tool", content: [{ type: "tool_result", content: "done" }] },
    },
    {
      type: "message",
      id: "a2",
      parentId: "tool",
      message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
    },
    {
      type: "message",
      id: "abandoned",
      parentId: "u1",
      message: { role: "assistant", content: "Not on the active branch" },
    },
    { type: "message", id: "u2", parentId: "a2", message: { role: "user", content: "Thanks" } },
    {
      type: "message",
      id: "a3",
      parentId: "u2",
      message: { role: "assistant", content: "Any time" },
    },
  ];
  await writeFile(
    path.join(directory, `2026-07-31T12-00-00-000Z_${sessionId.slice(0, 8)}.jsonl`),
    `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
  );
  const sessions: AgentSession[] = [{ sessionId, cwd, title: "Stored session" }];

  await hydrateGgCoderMessageCounts(sessions, root);

  // a1 and a2 coalesce because invisible tool updates do not create a row.
  expect(sessions[0]!.messageCount).toBe(4);
});

test("loads a compacted GG Coder chain locally without the child summary or overlap", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-gg-display-"));
  roots.push(root);
  const cwd = "/Users/test/my-project";
  const directory = path.join(root, "Users_test_my-project");
  await mkdir(directory, { recursive: true });
  const parentId = "aaaaaaaa-1234-1234-1234-123456789abc";
  const childId = "bbbbbbbb-1234-1234-1234-123456789abc";
  const conversationId = parentId;
  const parentMessages = [
    { type: "message", id: "u1", parentId: null, message: { role: "user", content: "First" } },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      message: { role: "assistant", content: "Answer" },
    },
  ];
  await writeFile(
    path.join(directory, `parent_${parentId.slice(0, 8)}.jsonl`),
    [{ type: "session", id: parentId, conversationId, cwd, leafId: "a1" }, ...parentMessages]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );
  await writeFile(
    path.join(directory, `child_${childId.slice(0, 8)}.jsonl`),
    [
      {
        type: "session",
        id: childId,
        conversationId,
        parentSessionId: parentId,
        cwd,
        leafId: "a2",
      },
      {
        type: "message",
        id: "summary",
        parentId: null,
        message: { role: "user", content: "[Previous conversation summary]\nOld context" },
      },
      {
        type: "message",
        id: "u1-copy",
        parentId: "summary",
        message: { role: "user", content: "First" },
      },
      {
        type: "message",
        id: "a1-copy",
        parentId: "u1-copy",
        message: { role: "assistant", content: "Answer" },
      },
      {
        type: "message",
        id: "u2",
        parentId: "a1-copy",
        message: { role: "user", content: "Second" },
      },
      {
        type: "message",
        id: "a2",
        parentId: "u2",
        message: { role: "assistant", content: "Done" },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );

  const updates = await loadGgCoderDisplayHistory(childId, cwd, root);
  expect(updates).toEqual([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "First" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer" } },
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Second" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } },
  ]);
});

test("a picture OG Coder stored beside the conversation is read back from its asset folder", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pew2-assets-"));
  const file = path.join(dir, "2026-10-14T08-29-49-779Z_43c774b7.jsonl");
  const sha = "b".repeat(64);
  await mkdir(assetDirFor(file), { recursive: true });
  await writeFile(path.join(assetDirFor(file), sha), Buffer.from("PNGDATA"));
  const message = {
    role: "user",
    content: [
      { type: "text", text: "look" },
      { type: "image", mediaType: "image/png", data: `gg-session-asset:v1:${sha}` },
      { type: "image", mediaType: "image/png", data: `gg-session-asset:v1:${"c".repeat(64)}` },
    ],
  };
  const updates = messageDisplayUpdates(message, { assetDirs: [assetDirFor(file)] });
  const content = (updates[0] as { content: unknown[] }).content;
  // The one on disk comes back as bytes; the missing one is left out, not broken.
  expect(content).toEqual([
    { type: "text", text: "look" },
    { type: "image", mimeType: "image/png", data: Buffer.from("PNGDATA").toString("base64") },
  ]);
  expect(assetDirFor(file)).toBe(path.join(dir, "2026-10-14T08-29-49-779Z_43c774b7.assets"));
});

test("replays Ken's persisted Autopilot verdicts where they were written", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-gg-ken-"));
  roots.push(root);
  const cwd = "/Users/test/ken-project";
  const directory = path.join(root, "Users_test_ken-project");
  await mkdir(directory, { recursive: true });
  const id = "cccccccc-1234-1234-1234-123456789abc";
  const marker = (
    phase: string,
    afterMessageCount: number,
    extra: Record<string, string> = {},
  ) => ({
    type: "custom",
    kind: "autopilot_marker",
    parentId: null,
    data: { version: 1, phase, afterMessageCount, ...extra },
  });
  const hidden = { source: "runtime", kind: "automation", visibility: "hidden" };
  await writeFile(
    path.join(directory, `s_${id.slice(0, 8)}.jsonl`),
    [
      { type: "session", id, cwd, leafId: "a2" },
      { type: "message", id: "u1", parentId: null, message: { role: "user", content: "Build it" } },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        message: { role: "assistant", content: "Built" },
      },
      marker("prompted", 2, { body: "Add a test" }),
      // Same payload re-persisted by an old path: kept once.
      marker("prompted", 2, { body: "Add a test" }),
      {
        type: "message",
        id: "u2",
        parentId: "a1",
        message: { role: "user", content: "[injected]", provenance: hidden },
      },
      {
        type: "message",
        id: "a2",
        parentId: "u2",
        message: { role: "assistant", content: "Tested" },
      },
      // Anchor past what was on disk when written: clamped to 4.
      marker("done", 9),
      // A desktop-only phase name maps onto the wire's.
      marker("plan_approved", 4, { reason: "solid" }),
      // Unknown phases are ignored.
      marker("mystery", 1),
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );

  const updates = await loadGgCoderDisplayHistory(id, cwd, root);
  expect(updates).toEqual([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Build it" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Built" } },
    { kind: "autopilot", phase: "prompted", body: "Add a test" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Tested" } },
    { kind: "autopilot", phase: "done" },
    { kind: "autopilot", phase: "plan_accepted", reason: "solid" },
  ]);
});

test("mirrored tool steps read like the laptop: title with the command, kind, and output", async () => {
  const { messageDisplayUpdates, toolTitle } = await import("./ggcoder-history");
  const call = messageDisplayUpdates(
    {
      role: "assistant",
      content: [
        { type: "tool_call", id: "t1", name: "bash", args: { command: "npm   test\n  --silent" } },
        { type: "tool_call", id: "t2", name: "read", args: { file_path: "src/a.ts" } },
      ],
    },
    { tools: true },
  );
  expect(call).toEqual([
    expect.objectContaining({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "bash(npm test --silent)",
      name: "bash",
      kind: "execute",
    }),
    expect.objectContaining({ toolCallId: "t2", title: "read(src/a.ts)", kind: "read" }),
  ]);
  const result = messageDisplayUpdates(
    {
      role: "tool",
      content: [{ type: "tool_result", toolCallId: "t1", content: "Exit code: 0\n12 pass" }],
    },
    { tools: true },
  );
  expect(result).toEqual([
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Exit code: 0\n12 pass" } }],
    },
  ]);
  expect(toolTitle("bash", { command: "x".repeat(200) }).length).toBeLessThanOrEqual(86);
  expect(toolTitle("ls", {})).toBe("ls");
});

test("history hides GG Coder's [DONE:n] markers; the live mirror keeps them for the plan", async () => {
  const { messageDisplayUpdates } = await import("./ggcoder-history");
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "Steps done.\n\n[DONE:1]\n[DONE:2]\n\nTests pass. [DONE:5]" }],
  };
  const shown = messageDisplayUpdates(message)[0] as { content: { text: string } };
  expect(shown.content.text).toBe("Steps done.\n\nTests pass.");
  const live = messageDisplayUpdates(message, { tools: true, keepDoneMarkers: true })[0] as {
    content: { text: string };
  };
  expect(live.content.text).toContain("[DONE:5]");
});

test("a chat written by the terminal, then the phone, then the terminal reads whole", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-gg-mixed-"));
  roots.push(root);
  const cwd = "/work/mixed";
  const directory = path.join(root, cwd.replace(/[\\/]/g, "_").replace(/^_/, ""));
  await mkdir(directory, { recursive: true });
  const id = "e468e6b9-7a28-4c76-9089-1b2482e616fb";
  const message = (mid: string, parentId: string | null, role: string, text: string) =>
    JSON.stringify({
      type: "message",
      id: mid,
      parentId,
      timestamp: "2026-12-08T06:00:00.000Z",
      message: { role, content: [{ type: "text", text }] },
    });
  const lines = [
    // The phone (AgentSession) set the leaf to its own last message…
    JSON.stringify({ type: "session", id, conversationId: id, cwd, leafId: "p2" }),
    message("t1", null, "user", "terminal question"),
    message("t2", null, "assistant", "terminal answer"),
    message("p1", null, "user", "phone question"),
    message("p2", "p1", "assistant", "phone answer"),
    // …and the terminal carried on without linking or moving it.
    message("t3", null, "user", "later terminal question"),
    message("t4", null, "assistant", "later terminal answer"),
  ];
  await writeFile(
    path.join(directory, `2026-12-07T23-25-13-701Z_${id.slice(0, 8)}.jsonl`),
    lines.join("\n"),
  );
  const updates = (await loadGgCoderDisplayHistory(id, cwd, root)) ?? [];
  const said = JSON.stringify(updates);
  for (const text of [
    "terminal question",
    "terminal answer",
    "phone question",
    "phone answer",
    "later terminal question",
    "later terminal answer",
  ])
    expect(said).toContain(text);
  expect(said.indexOf("terminal answer")).toBeLessThan(said.indexOf("phone question"));
  expect(said.indexOf("phone answer")).toBeLessThan(said.indexOf("later terminal question"));
});

test("messageLineage leaves a file only AgentSession wrote as it was", () => {
  const parents: Record<string, string | null> = {
    r: null,
    x1: "r",
    x2: "x1",
    y1: "r",
    y2: "y1",
  };
  const order = ["r", "x1", "x2", "y1", "y2"];
  expect(messageLineage(order, (id) => parents[id], "y2")).toEqual(["r", "y1", "y2"]);
  expect(messageLineage(order, (id) => parents[id], "x2")).toEqual(["r", "x1", "x2"]);
  // No leaf and nothing linked (the terminal alone): the whole file.
  expect(messageLineage(["a", "b", "c"], () => null, undefined)).toEqual(["a", "b", "c"]);
});

test("a reopened chat gets each tool's title and outcome, and none of its input or output", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-gg-tools-"));
  roots.push(root);
  const cwd = "/work/tools";
  const id = "dddddddd-1234-1234-1234-123456789abc";
  const directory = path.join(root, encodeCwd(cwd));
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, `s_${id.slice(0, 8)}.jsonl`),
    [
      { type: "session", id, cwd, leafId: "a2" },
      {
        type: "message",
        id: "u1",
        parentId: null,
        message: { role: "user", content: "Run the tests" },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Running them." },
            { type: "tool_call", id: "t1", name: "bash", args: { command: "npm test" } },
            { type: "tool_call", id: "t2", name: "read", args: { file_path: "src/a.ts" } },
          ],
        },
      },
      {
        type: "message",
        id: "r1",
        parentId: "a1",
        message: {
          role: "tool",
          content: [
            { type: "tool_result", toolCallId: "t1", content: "SECRET OUTPUT", isError: true },
            { type: "tool_result", toolCallId: "t2", content: "file body" },
          ],
        },
      },
      {
        type: "message",
        id: "a2",
        parentId: "r1",
        message: { role: "assistant", content: "One failed." },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );

  const updates = await loadGgCoderDisplayHistory(id, cwd, root);
  expect(updates).toEqual([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Run the tests" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Running them." } },
    {
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "bash(npm test)",
      name: "bash",
      kind: "execute",
      status: "in_progress",
    },
    {
      sessionUpdate: "tool_call",
      toolCallId: "t2",
      title: "read(src/a.ts)",
      name: "read",
      kind: "read",
      status: "in_progress",
    },
    { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" },
    { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "One failed." } },
  ]);
  expect(JSON.stringify(updates)).not.toContain("SECRET OUTPUT");
});
