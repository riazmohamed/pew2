import { expect, test } from "bun:test";
import { HANDOFF_BODY, endsTurn, noticeBody, noticeTitle } from "./notice.js";

test("a handoff banner says where the chat came from, whatever text it is given", () => {
  expect(noticeBody(undefined, "handoff")).toBe(HANDOFF_BODY);
  // Never the agent's last words: nothing ended, the chat only moved.
  expect(noticeBody("All 14 tests pass.", "handoff")).toBe(HANDOFF_BODY);
  expect(HANDOFF_BODY).toContain("Handed over from your laptop");
});

test("a handoff is not a turn ending, so it gets no reply box and races no local banner", () => {
  expect(endsTurn("handoff")).toBe(false);
  // Unchanged for every kind that existed before it.
  expect(endsTurn(undefined)).toBe(true);
  expect(endsTurn("finished")).toBe(true);
  expect(endsTurn("failed")).toBe(true);
  expect(endsTurn("approval")).toBe(false);
  expect(endsTurn("question")).toBe(false);
});

test("the older kinds read as they always did", () => {
  expect(noticeBody("Done.", "finished")).toBe("Done.");
  expect(noticeBody(undefined, "finished")).toBe("Finished and waiting on you.");
  expect(noticeBody("boom", "failed")).toBe("Stopped on an error: boom");
  expect(noticeBody("rm -rf build", "approval")).toBe("Needs your OK to run: rm -rf build");
  expect(noticeBody("Which one?", "question")).toBe("Asks: Which one?");
  expect(noticeTitle({ folder: "api", agentName: "OG Coder" })).toBe("api · OG Coder");
});
