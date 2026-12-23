import { describe, expect, it } from "bun:test";
import {
  HANDOFF_SEEN_MS,
  handoffAlreadySeen,
  handoffFrom,
  handoffTarget,
  settledTitle,
  type HandoffView,
} from "./handoff";
import type { Session } from "./daemonTypes";

const AGENT = "12345678-aaaa-bbbb-cccc-123456789abc";
const CWD = "/Users/someone/code/api";
const conversation = { providerId: "ggcoder", agentSessionId: AGENT };

const session = (over: Partial<Session> = {}): Session => ({
  id: "ggcoder-live",
  providerId: "ggcoder",
  title: "Run the tests",
  startedAt: 1,
  turns: [],
  configOptions: [],
  agentSessionId: AGENT,
  cwd: CWD,
  ...over,
});

const view = (over: Partial<HandoffView> = {}): HandoffView => ({
  sessions: [],
  awaitingResume: false,
  ...over,
});

describe("handoffFrom", () => {
  it("reads the daemon's frame, with its folder and its live session", () => {
    expect(
      handoffFrom({ t: "session.handoff", ...conversation, cwd: CWD, sessionId: "ggcoder-abc" }),
    ).toEqual({ ...conversation, cwd: CWD, sessionId: "ggcoder-abc" });
    expect(handoffFrom({ t: "session.handoff", ...conversation, cwd: CWD })).toEqual({
      ...conversation,
      cwd: CWD,
    });
  });

  it("reads a banner's data, which names the chat and never its folder", () => {
    expect(handoffFrom({ kind: "handoff", ...conversation })).toEqual(conversation);
    expect(handoffFrom({ kind: "handoff", ...conversation, sessionId: "ggcoder-abc" })).toEqual({
      ...conversation,
      sessionId: "ggcoder-abc",
    });
  });

  it("is nothing without the agent and the chat's id: there would be nothing to open", () => {
    for (const raw of [
      undefined,
      null,
      "handoff",
      {},
      { kind: "handoff" },
      { kind: "handoff", providerId: "ggcoder" },
      { kind: "handoff", agentSessionId: AGENT },
      { kind: "handoff", providerId: "", agentSessionId: AGENT },
      { kind: "handoff", providerId: "ggcoder", agentSessionId: 7 },
      { t: "session.handoff", sessionId: "ggcoder-abc" },
    ]) {
      expect(handoffFrom(raw)).toBeUndefined();
    }
  });

  it("is never read off some other banner or frame that happens to name a chat", () => {
    // A finished-turn banner, an approval, a voice ring, a session announcement.
    for (const raw of [
      { kind: "finished", sessionId: "s1", ...conversation },
      { kind: "approval", sessionId: "s1", ...conversation },
      { sessionId: "s1", ...conversation },
      { voice: true, ...conversation },
      { t: "session.started", sessionId: "s1", ...conversation },
    ]) {
      expect(handoffFrom(raw)).toBeUndefined();
    }
  });

  it("drops a folder or session that is not a string, keeping the chat", () => {
    expect(handoffFrom({ kind: "handoff", ...conversation, cwd: 3, sessionId: null })).toEqual(
      conversation,
    );
  });
});

describe("handoffTarget", () => {
  it("reopens a chat this phone has never listed, by the agent's own id", () => {
    expect(handoffTarget({ ...conversation, cwd: CWD }, view())).toEqual({
      id: `agent:ggcoder:${AGENT}`,
      providerId: "ggcoder",
      agentSessionId: AGENT,
      // The untitled word, so the chat's first prompt becomes its title once
      // the history loads. Any other placeholder would stick as the title.
      title: "New conversation",
      cwd: CWD,
    });
    // From a banner: no folder, so the daemon supplies it. Still opens.
    expect(handoffTarget(conversation, view())).toEqual({
      id: `agent:ggcoder:${AGENT}`,
      providerId: "ggcoder",
      agentSessionId: AGENT,
      title: "New conversation",
    });
  });

  it("reopens a listed chat under its own row, live or a stub from the agent's history", () => {
    const stub = session({ id: `agent:ggcoder:${AGENT}`, title: "Fix the build" });
    expect(handoffTarget(conversation, view({ sessions: [stub] }))).toEqual({
      id: `agent:ggcoder:${AGENT}`,
      providerId: "ggcoder",
      agentSessionId: AGENT,
      title: "Fix the build",
      cwd: CWD,
    });
    // A live row the user is not looking at: reopened too, never shown from
    // memory, because what is in memory predates the laptop's work.
    const live = session();
    const other = session({ id: "other", agentSessionId: "someone-else" });
    expect(
      handoffTarget(
        conversation,
        view({ sessions: [other, live], sessionId: "other", viewing: "other" }),
      )?.id,
    ).toBe("ggcoder-live");
  });

  it("fills in a row's missing folder from the frame, and keeps a row's own", () => {
    const bare = session({ cwd: undefined });
    expect(handoffTarget({ ...conversation, cwd: CWD }, view({ sessions: [bare] }))?.cwd).toBe(CWD);
    expect(
      handoffTarget({ ...conversation, cwd: "/elsewhere" }, view({ sessions: [session()] }))?.cwd,
    ).toBe(CWD);
  });

  it("moves nothing when the chat is already live on screen", () => {
    expect(
      handoffTarget(
        conversation,
        view({ sessions: [session()], sessionId: "ggcoder-live", viewing: "ggcoder-live" }),
      ),
    ).toBeUndefined();
  });

  it("moves nothing when that very chat is being reopened and still owns the screen", () => {
    const restoring = {
      id: `agent:ggcoder:${AGENT}`,
      providerId: "ggcoder",
      agentSessionId: AGENT,
      title: "api",
    };
    expect(
      handoffTarget(conversation, view({ restoring, awaitingResume: true, viewing: restoring.id })),
    ).toBeUndefined();
    // A reopen the user has since walked away from no longer counts.
    expect(
      handoffTarget(
        conversation,
        view({ restoring, awaitingResume: false, viewing: restoring.id }),
      ),
    ).toBeDefined();
    expect(
      handoffTarget(conversation, view({ restoring, awaitingResume: true, viewing: "other" })),
    ).toBeDefined();
  });

  it("tells two agents' chats apart even when they share an id", () => {
    const goal = session({ id: "goal-live", providerId: "gg-goals" });
    const target = handoffTarget(
      conversation,
      view({ sessions: [goal], sessionId: "goal-live", viewing: "goal-live" }),
    );
    expect(target?.id).toBe(`agent:ggcoder:${AGENT}`);
    // And a reopen of the other agent's chat is not this one in flight.
    const restoring = {
      id: "goal-live",
      providerId: "gg-goals",
      agentSessionId: AGENT,
      title: "g",
    };
    expect(
      handoffTarget(conversation, view({ restoring, awaitingResume: true, viewing: "goal-live" })),
    ).toBeDefined();
  });
});

describe("handoffAlreadySeen", () => {
  it("covers the banner that trails the frame, and nothing later", () => {
    expect(handoffAlreadySeen(undefined, 1_000_000)).toBe(false);
    expect(handoffAlreadySeen(1_000_000, 1_000_000 + 5_000)).toBe(true);
    expect(handoffAlreadySeen(1_000_000, 1_000_000 + HANDOFF_SEEN_MS - 1)).toBe(true);
    // A second press at the laptop, a while on, is news again.
    expect(handoffAlreadySeen(1_000_000, 1_000_000 + HANDOFF_SEEN_MS)).toBe(false);
  });
});

describe("settledTitle", () => {
  it("lets a handed-over chat take the title its history gave it", () => {
    // Reopened before it had a title; its first prompt has since titled the row.
    expect(settledTitle("New conversation", "Run the tests")).toBe("Run the tests");
    // Still loading: nothing better to show yet.
    expect(settledTitle("New conversation", "New conversation")).toBe("New conversation");
    expect(settledTitle("New conversation", undefined)).toBe("New conversation");
  });

  it("leaves every other reopen's title alone", () => {
    expect(settledTitle("Fix the build", "Something else")).toBe("Fix the build");
    expect(settledTitle(undefined, "Run the tests")).toBeUndefined();
  });
});
