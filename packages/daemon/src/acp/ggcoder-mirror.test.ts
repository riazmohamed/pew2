import { expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GgCoderMirror } from "./ggcoder-mirror.js";

const AGENT_ID = "12345678-aaaa-bbbb-cccc-123456789abc";
const CWD = "/Users/test/my project";

const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
const msg = (id: string, role: string, content: unknown, parentId: string | null = null) =>
  line({ type: "message", id, parentId, message: { role, content } });
const metric = (id: string, stopReason: string) =>
  line({ type: "custom", kind: "turn_metric", id, data: { stopReason } });

async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const value = read();
    if (value) return value;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function follow(options: { batchSettleMs?: number } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-mirror-"));
  const directory = path.join(root, "Users_test_my project");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `2026-12-23T10-00-00-000Z_${AGENT_ID.slice(0, 8)}.jsonl`);
  await writeFile(
    file,
    line({ type: "session", id: AGENT_ID, conversationId: AGENT_ID, cwd: CWD }),
  );
  // Tracked the way the daemon does: a start while working is a no-op.
  const events: string[] = [];
  let working = false;
  const mirror = new GgCoderMirror({
    agentSessionId: AGENT_ID,
    cwd: CWD,
    sessionsRoot: root,
    pollMs: 10,
    turnEndQuietMs: 40,
    batchSettleMs: options.batchSettleMs ?? 2_000,
    callbacks: {
      onUpdate: (update) => {
        const shown = update as {
          sessionUpdate?: string;
          toolCallId?: string;
          content?: { text?: string };
        };
        events.push(`${shown.sessionUpdate}:${shown.content?.text ?? shown.toolCallId ?? ""}`);
      },
      onUserMessage: (text) => events.push(`user:${text}`),
      onTurnStart: () => {
        if (!working) events.push("start");
        working = true;
      },
      onTurnEnd: (how) => {
        if (working) events.push(how === "settled" ? "end:settled" : "end");
        working = false;
      },
    },
  });
  await mirror.baseline();
  mirror.start();
  return { mirror, file, events, working: () => working };
}

test("OG Coder saving as it goes: each step shows as it lands, and the turn ends once, on its final metric", async () => {
  // The order the terminal writes once it saves the prompt when sent and each
  // step as it ends: the prompt, then per model call its metric, its message
  // and (a moment later) the tool results. Nothing arrives in one batch.
  const { mirror, file, events, working } = await follow();

  await appendFile(file, msg("u1", "user", "Run the tests"));
  await until(() => events.includes("user:Run the tests"), "the prompt");
  expect(working()).toBe(true);
  // Shown at once, well before any reply exists.
  expect(events).toEqual(["user:Run the tests", "start"]);

  await appendFile(file, metric("m1", "tool_use"));
  await Bun.sleep(30);
  await appendFile(
    file,
    msg(
      "a1",
      "assistant",
      [
        { type: "text", text: "Running them" },
        { type: "tool_call", id: "t1", name: "bash", args: { command: "npm test" } },
      ],
      "u1",
    ),
  );
  await until(() => events.includes("tool_call:t1"), "the first step");
  // Longer than the quiet that ends a turn: a tool is running, nothing is over.
  await Bun.sleep(120);
  expect(working()).toBe(true);
  expect(events.filter((e) => e.startsWith("end"))).toEqual([]);

  await appendFile(
    file,
    msg("tr1", "tool", [{ type: "tool_result", toolCallId: "t1", content: "14 pass" }], "a1"),
  );
  await until(() => events.includes("tool_call_update:t1"), "the tool result");
  await Bun.sleep(120);
  expect(working()).toBe(true);

  // A second call with tools, its message landing before its metric this time.
  await appendFile(
    file,
    msg(
      "a2",
      "assistant",
      [{ type: "tool_call", id: "t2", name: "bash", args: { command: "npm run lint" } }],
      "tr1",
    ) + metric("m2", "tool_use"),
  );
  await until(() => events.includes("tool_call:t2"), "the second step");
  await appendFile(
    file,
    msg("tr2", "tool", [{ type: "tool_result", toolCallId: "t2", content: "clean" }], "a2"),
  );
  await Bun.sleep(120);
  expect(working()).toBe(true);

  await appendFile(
    file,
    metric("m3", "end_turn") + msg("a3", "assistant", [{ type: "text", text: "All pass." }], "tr2"),
  );
  await until(() => events.includes("end"), "the turn end");
  mirror.stop();

  expect(events).toEqual([
    "user:Run the tests",
    "start",
    "agent_message_chunk:Running them",
    "tool_call:t1",
    "tool_call_update:t1",
    "tool_call:t2",
    "tool_call_update:t2",
    "agent_message_chunk:All pass.",
    "end",
  ]);
});

test("a prompt followed by quiet ends as a guess, told apart from a real end", async () => {
  const { mirror, file, events } = await follow({ batchSettleMs: 60 });
  // No metric ever follows: stopped before its first call, or a slow first
  // call. The mirror cannot tell which, and says so.
  await appendFile(file, msg("u1", "user", "Hello"));
  await until(() => events.includes("end:settled"), "the guessed end");

  // A final metric is a real end, whatever came before it.
  await appendFile(
    file,
    msg("u2", "user", "Again") +
      metric("m1", "end_turn") +
      msg("a1", "assistant", [{ type: "text", text: "Hi" }], "u2"),
  );
  await until(() => events.at(-1) === "end", "the real end");
  mirror.stop();
  expect(events).toEqual([
    "user:Hello",
    "start",
    "end:settled",
    "user:Again",
    "start",
    "agent_message_chunk:Hi",
    "end",
  ]);
});

test("entries already saved are never shown twice when the same step is written again", async () => {
  // A resume, a thaw or a retried save can rewrite rows: ids decide, not position.
  const { mirror, file, events } = await follow();
  const step = msg("a1", "assistant", [{ type: "text", text: "Once" }], "u1");
  await appendFile(file, msg("u1", "user", "Go") + metric("m1", "tool_use") + step);
  await until(() => events.includes("agent_message_chunk:Once"), "the step");
  await appendFile(file, step + msg("u1", "user", "Go"));
  await appendFile(file, msg("a2", "assistant", [{ type: "text", text: "Twice" }], "a1"));
  await until(() => events.includes("agent_message_chunk:Twice"), "the next step");
  mirror.stop();
  expect(events.filter((e) => e === "agent_message_chunk:Once")).toHaveLength(1);
  expect(events.filter((e) => e === "user:Go")).toHaveLength(1);
});
