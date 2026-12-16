import { expect, test } from "bun:test";
import {
  CHAT_GROUP_LIMIT,
  chatGroup,
  foregroundChats,
  groupedChatsForProvider,
  pruneGoneJobs,
} from "./backgroundChats";

const TEMP = "/var/folders/06/08zj2tw95dgdy44cy5jvk6_w0000gp/T";
const job = (id: string, startedAt: number, providerId = "ggcoder") => ({
  id,
  providerId,
  startedAt,
  title: "You help the operator (Riaz Mohamed)",
  cwd: `${TEMP}/.tmp${id}`,
});
const task = (id: string, startedAt: number, title = `Autopilot: task ${id}`) => ({
  id,
  providerId: "ggcoder",
  startedAt,
  title,
  cwd: `/Users/riaz/fms/.worktrees/${id}`,
});
const work = (id: string, startedAt: number) => ({
  id,
  providerId: "ggcoder",
  startedAt,
  title: "fix the upload",
  cwd: "/Users/riaz/Desktop/projects/pew2",
});

test("each kind of background work has its own heading; a person's chats have none", () => {
  expect(chatGroup(job("a", 1))).toBe("jobs");
  expect(chatGroup(task("b", 1))).toBe("autopilot");
  // Saved by an older app under OG Coder's own title.
  expect(chatGroup(task("c", 1, "## Command Template # Autopilot, from the coding agent"))).toBe(
    "autopilot",
  );
  expect(chatGroup(work("d", 1))).toBe(undefined);
  // A conversation this app started has no cwd until the turn ends.
  expect(chatGroup({ cwd: undefined, title: "hi" })).toBe(undefined);
});

test("the main list keeps real work only, each heading its own newest first", () => {
  const rows = [job("j1", 1), work("w", 2), task("t1", 3), job("j2", 4), task("t2", 5)];
  expect(foregroundChats(rows).map((r) => r.id)).toEqual(["w"]);
  expect(groupedChatsForProvider(rows, "jobs", "ggcoder").map((r) => r.id)).toEqual(["j2", "j1"]);
  expect(groupedChatsForProvider(rows, "autopilot", "ggcoder").map((r) => r.id)).toEqual([
    "t2",
    "t1",
  ]);
  expect(groupedChatsForProvider(rows, "jobs", "claude-code")).toEqual([]);
});

test("a heading is capped at the newest", () => {
  const rows = Array.from({ length: CHAT_GROUP_LIMIT + 5 }, (_, i) => job(`j${i}`, i));
  const listed = groupedChatsForProvider(rows, "jobs", "ggcoder");
  expect(listed).toHaveLength(CHAT_GROUP_LIMIT);
  expect(listed[0]?.id).toBe(`j${CHAT_GROUP_LIMIT + 4}`);
});

test("a job row the daemon no longer lists is dropped; nothing else is", () => {
  const rows = [
    { ...job("gone", 1), agentSessionId: "gone" },
    { ...job("kept", 2), agentSessionId: "kept" },
    { ...job("open", 3), agentSessionId: "open" },
    { ...job("other", 4, "claude-code"), agentSessionId: "other" },
    { ...task("t", 5), agentSessionId: "t" },
    { ...work("w", 6), agentSessionId: "w" },
  ];
  const pruned = pruneGoneJobs(rows, "ggcoder", new Set(["kept"]), "open");
  expect(pruned.map((r) => r.id)).toEqual(["kept", "open", "other", "t", "w"]);
  expect(pruneGoneJobs(pruned, "ggcoder", new Set(["kept"]), "open")).toBe(pruned);
});

test("a job reopened into another project's folder is still a job, and pruned when gone", () => {
  const moved = {
    ...job("daf3ccf9", 9),
    cwd: "/Users/riaz/tmc-work",
    agentSessionId: "daf3ccf9",
  };
  expect(chatGroup(moved)).toBe("jobs");
  expect(pruneGoneJobs([moved], "ggcoder", new Set())).toEqual([]);
});
