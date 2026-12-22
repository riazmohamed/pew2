import { expect, test } from "bun:test";
import type { ToolRun } from "./activity";
import { readToolPatch } from "./activity";
import type { Turn } from "./daemonTypes";
import { applyEvent } from "./replayFold";
import {
  applyToolPatch,
  lastSpoken,
  liveToolRowKey,
  messageRows,
  ROW_OUTPUT_MAX,
  sheetTools,
  toolSummary,
} from "./toolRows";

const say = (role: "agent" | "thought" | "user", text: string) => ({
  update: {
    sessionUpdate:
      role === "agent"
        ? "agent_message_chunk"
        : role === "thought"
          ? "agent_thought_chunk"
          : "user_message_chunk",
    content: { type: "text", text },
  },
});
const call = (id: string, kind = "execute", title = `${kind} ${id}`) => ({
  update: { sessionUpdate: "tool_call", toolCallId: id, title, kind, status: "in_progress" },
});
const done = (id: string, status = "completed", text?: string) => ({
  update: {
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    status,
    ...(text === undefined
      ? {}
      : { content: [{ type: "content", content: { type: "text", text } }] }),
  },
});

/** Fold payloads the way every path does, one event at a time. */
function fold(payloads: unknown[], turns: Turn[] = []): Turn[] {
  payloads.forEach((payload, seq) => applyEvent(turns, `s:${seq}`, payload));
  return turns;
}
const shape = (turns: Turn[]) => turns.map((turn) => turn.role);
const run = (kind: ToolRun["kind"], status: ToolRun["status"] = "completed"): ToolRun => ({
  id: `${kind}-${Math.random()}`,
  title: kind,
  kind,
  status,
});

test("a tool call between two pieces of prose is one line between two bubbles", () => {
  const turns = fold([
    say("user", "fix it"),
    say("agent", "Let me look."),
    call("a", "read"),
    done("a"),
    call("b"),
    done("b"),
    say("agent", "Fixed."),
  ]);
  expect(shape(turns)).toEqual(["user", "agent", "tools", "agent"]);
  expect(turns[2]!.tools!.map((tool) => [tool.id, tool.status])).toEqual([
    ["a", "completed"],
    ["b", "completed"],
  ]);
  // A tool line is work, not something said: no words for anything to read.
  expect(turns[2]!.text).toBe("");
  expect(turns[1]!.text).toBe("Let me look.");
  expect(turns[3]!.text).toBe("Fixed.");
});

test("a thinking model gets one Thought and one tool line, not a pair per step", () => {
  const turns = fold([
    say("user", "go"),
    say("thought", "First I read."),
    call("a", "read"),
    done("a"),
    say("thought", "Then I run."),
    call("b"),
    done("b"),
    say("thought", "Done thinking."),
    say("agent", "Here."),
  ]);
  expect(shape(turns)).toEqual(["user", "thought", "tools", "agent"]);
  expect(turns[1]!.text).toContain("First I read.");
  expect(turns[1]!.text).toContain("Done thinking.");
  expect(turns[2]!.tools!.map((tool) => tool.id)).toEqual(["a", "b"]);
});

test("prose closes the stretch: later work starts a new Thought and a new line", () => {
  const turns = fold([
    say("thought", "one"),
    call("a"),
    say("agent", "Halfway."),
    say("thought", "two"),
    call("b"),
  ]);
  expect(shape(turns)).toEqual(["thought", "tools", "agent", "thought", "tools"]);
});

test("whitespace the agent emits between steps does not split the stretch", () => {
  const turns = fold([say("thought", "one"), call("a"), say("agent", "\n\n"), call("b")]);
  expect(turns.filter((turn) => turn.role === "tools")).toHaveLength(1);
  expect(turns.find((turn) => turn.role === "tools")!.tools).toHaveLength(2);
});

test("a result goes to its call even after the agent has started talking again", () => {
  const turns = fold([call("a"), say("agent", "While that runs…"), done("a", "failed", "boom")]);
  expect(shape(turns)).toEqual(["tools", "agent"]);
  expect(turns[0]!.tools![0]).toMatchObject({ status: "failed" });
});

test("a result reaches its call across a message sent mid-run", () => {
  const turns = fold([call("a"), say("user", "also do this"), done("a")]);
  expect(shape(turns)).toEqual(["tools", "user"]);
  expect(turns[0]!.tools![0]!.status).toBe("completed");
});

test("an update that changes nothing leaves the row object alone", () => {
  const turns = fold([call("a")]);
  const row = turns[0];
  expect(applyToolPatch(turns, "s:9", readToolPatch(call("a"))!)).toBe(false);
  expect(turns[0]).toBe(row);
});

test("an update for a tool never announced is still kept as work", () => {
  const turns = fold([say("agent", "hi"), done("ghost")]);
  expect(shape(turns)).toEqual(["agent", "tools"]);
  expect(turns[1]!.tools![0]).toMatchObject({ id: "ghost", title: "", status: "completed" });
});

test("a tool's picture lands under its line with a key of its own", () => {
  const turns: Turn[] = [];
  applyEvent(turns, "s:0", {
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "img",
      title: "generate",
      kind: "other",
      content: [
        {
          type: "content",
          content: { type: "resource_link", uri: "out/a.png", mimeType: "image/png" },
        },
      ],
    },
  });
  expect(shape(turns)).toEqual(["tools", "agent"]);
  expect(turns[1]!.images).toHaveLength(1);
  expect(new Set(turns.map((turn) => turn.id)).size).toBe(2);
});

test("stored output is cut per tool, and both sides of a diff alike", () => {
  const long = "x".repeat(ROW_OUTPUT_MAX * 3);
  const turns = fold([call("a"), done("a", "completed", long)]);
  const kept = turns[0]!.tools![0]!.content![0] as { text: string };
  expect(kept.text.startsWith("x".repeat(ROW_OUTPUT_MAX))).toBe(true);
  expect(kept.text.length).toBeLessThan(ROW_OUTPUT_MAX + 60);
  expect(kept.text).toContain(`${ROW_OUTPUT_MAX * 2} more characters`);

  const diffed = fold([
    call("d", "edit"),
    {
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "d",
        content: [{ type: "diff", path: "a.ts", oldText: long, newText: long }],
      },
    },
  ]);
  const diff = diffed[0]!.tools![0]!.content![0] as { oldText: string; newText: string };
  expect(diff.oldText).toBe(diff.newText);
  expect(diff.oldText.length).toBeLessThan(ROW_OUTPUT_MAX / 2 + 60);
});

test("the summary counts each kind in a fixed order, failures last", () => {
  expect(toolSummary([run("execute"), run("execute"), run("read"), run("read"), run("read")])).toBe(
    "Ran 2 commands · read 3 files",
  );
  expect(
    toolSummary([
      run("fetch"),
      run("search"),
      run("search"),
      run("delete"),
      run("edit"),
      run("read"),
      run("execute", "failed"),
    ]),
  ).toBe("Ran 1 command · read 1 file · edited 2 files · 2 searches · 1 fetch · 1 failed");
  expect(toolSummary([run("read")])).toBe("Read 1 file");
  expect(toolSummary([run("search")])).toBe("1 search");
});

test("tools of no named kind are still counted", () => {
  expect(toolSummary([run("other"), run("think")])).toBe("Used 2 tools");
  expect(toolSummary([run("execute"), run("other")])).toBe("Ran 1 command · 1 other tool");
  expect(toolSummary([])).toBe("Worked");
});

test("a live run leads with Running and the same counts", () => {
  expect(
    toolSummary(
      [run("execute", "in_progress"), run("read"), run("read"), run("edit", "failed")],
      true,
    ),
  ).toBe("Running… · 1 command · 2 files read · 1 file edited · 1 failed");
  expect(toolSummary([run("other", "pending")], true)).toBe("Running… · 1 tool");
});

test("only the newest line since the prompt is live, and only while working", () => {
  const turns = fold([
    say("user", "one"),
    call("stuck"),
    say("agent", "cancelled"),
    say("user", "two"),
    call("now"),
  ]);
  const liveKey = turns[4]!.id;
  expect(liveToolRowKey(turns, true)).toBe(liveKey);
  expect(liveToolRowKey(turns, false)).toBeUndefined();
  // Finished: the line stops saying Running even though the turn goes on.
  fold([done("now")], turns);
  expect(liveToolRowKey(turns, true)).toBeUndefined();
  // A new turn with no tools yet does not light the stuck one above it.
  expect(liveToolRowKey(fold([say("user", "one"), call("stuck"), say("user", "two")]), true)).toBe(
    undefined,
  );
});

test("lastSpoken steps over tool lines; messageRows leaves them out", () => {
  const turns = fold([say("user", "go"), say("agent", "ok"), call("a")]);
  expect(lastSpoken(turns)?.role).toBe("agent");
  expect(lastSpoken(fold([call("a")]))).toBeUndefined();
  expect(messageRows(turns)).toBe(2);
});

test("the sheet shows the full copy of a tool where the current turn still has it", () => {
  const cut: ToolRun = { id: "a", title: "a", kind: "execute", status: "completed" };
  const full: ToolRun = { ...cut, content: [{ type: "content", text: "everything" }] };
  const old: ToolRun = { id: "z", title: "z", kind: "read", status: "completed" };
  expect(sheetTools([cut, old], undefined, [full])).toEqual([full, old]);
  const row = [cut, old];
  expect(sheetTools(row, undefined, [])).toBe(row);
});
