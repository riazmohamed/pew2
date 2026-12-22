import { describe, expect, it } from "bun:test";
import { IDLE_ACTIVITY } from "./activity";
import { reduceMessage, type MessageScope } from "./daemonReducer";
import type { State } from "./daemonState";

function start(): State {
  return {
    status: "online",
    providers: [],
    turns: [],
    sessions: [],
    configOptions: [],
    commands: [],
    busy: false,
    activity: IDLE_ACTIVITY,
    loadingSessions: false,
    heard: false,
    loadingSession: false,
    projects: {},
    projectPath: {},
    workspaceNonce: 0,
    liveSessionIds: [],
  };
}

function scope(pending: string[]): MessageScope {
  return {
    sessionRef: { current: undefined },
    pendingCapabilities: { current: new Set(pending) },
    claimsScreen: false,
    adoptedRequestId: undefined,
    completedTurn: undefined,
    now: 0,
  };
}

const agents = [
  { id: "claude", name: "Claude Code", available: true },
  { id: "codex", name: "Codex", available: true },
];

describe("heard: the computer has answered, not merely connected", () => {
  it("is false while any agent asked about has not answered", () => {
    // The socket is open and the agent list is in, but the sessions are not:
    // home said "No sessions yet" here and moved Pew to the middle.
    const pending = ["claude", "codex"];
    let state = reduceMessage(start(), { t: "providers", providers: agents }, scope(pending));
    expect(state.heard).toBe(false);
    pending.shift();
    state = reduceMessage(
      state,
      { t: "provider.capabilities", providerId: "claude", sessions: [] },
      scope(pending),
    );
    expect(state.heard).toBe(false);
  });

  it("turns true with the last answer, and stays true", () => {
    let state = reduceMessage(
      start(),
      { t: "provider.capabilities", providerId: "codex", sessions: [] },
      scope([]),
    );
    expect(state.heard).toBe(true);
    // A reconnect's agent list, with something asked again, does not undo it.
    state = reduceMessage(state, { t: "providers", providers: agents }, scope(["claude"]));
    expect(state.heard).toBe(true);
  });

  it("is true at once when there is no agent to wait on", () => {
    const state = reduceMessage(start(), { t: "providers", providers: [] }, scope([]));
    expect(state.heard).toBe(true);
  });
});

describe("tool lines on the live path", () => {
  const live = (seq: number, update: Record<string, unknown>) => ({
    t: "session.event",
    sessionId: "s1",
    seq,
    payload: { update },
  });
  const say = (seq: number, text: string) =>
    live(seq, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const call = (seq: number, id: string) =>
    live(seq, {
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: `bash(${id})`,
      kind: "execute",
      status: "in_progress",
    });
  const done = (seq: number, id: string) =>
    live(seq, { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
  const watching = (): MessageScope => ({ ...scope([]), sessionRef: { current: "s1" } });

  it("splits the reply around the tools and keeps the working strip fed", () => {
    let state: State = { ...start(), sessionId: "s1", busy: true };
    for (const message of [say(0, "Looking."), call(1, "a"), done(2, "a"), say(3, "Done.")]) {
      state = reduceMessage(state, message, watching());
    }
    expect(state.turns.map((turn) => turn.role)).toEqual(["agent", "tools", "agent"]);
    expect(state.turns[1]!.tools![0]!.status).toBe("completed");
    // The strip under the title reads the same fold it always did.
    expect(state.activity.tools.map((tool) => tool.id)).toEqual(["a"]);
    expect(state.busy).toBe(true);
  });

  it("a tool call alone does not flip busy, and a repeat renders nothing new", () => {
    const idle: State = { ...start(), sessionId: "s1", busy: false };
    const once = reduceMessage(idle, call(0, "a"), watching());
    expect(once.busy).toBe(false);
    expect(once.turns.map((turn) => turn.role)).toEqual(["tools"]);
    const twice = reduceMessage(once, call(1, "a"), watching());
    expect(twice.turns).toBe(once.turns);
  });
});
