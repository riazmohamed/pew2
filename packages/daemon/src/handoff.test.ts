import { expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Daemon, WATCH_REFUSAL } from "./index.js";
import { handleMessage } from "./handler.js";
import { SessionLog } from "./session/log.js";

const AGENT_ID = "12345678-aaaa-bbbb-cccc-123456789abc";
const CWD = "/Users/test/my project";
const PID = 4242;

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

/**
 * A daemon that knows OG Coder, with one of its chats on disk as a terminal
 * saving as it goes leaves it mid-reply: the earlier turn, then the prompt
 * the reply in flight is answering. No iTerm and no GG Coder app: a handoff
 * must never need either.
 */
async function rig(options: { ownAgent?: "idle" | "working" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-handoff-"));
  const directory = path.join(root, "Users_test_my project");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `2026-12-23T10-00-00-000Z_${AGENT_ID.slice(0, 8)}.jsonl`);
  await writeFile(
    file,
    line({ type: "session", id: AGENT_ID, conversationId: AGENT_ID, cwd: CWD }) +
      msg("u0", "user", "Earlier question") +
      msg("a0", "assistant", [{ type: "text", text: "Earlier answer" }], "u0") +
      msg("u1", "user", "Run the tests", "a0"),
  );
  const state = { alive: true };
  const scripts: string[] = [];
  // Its own pew2 home: no probe cache or project list of the real user's.
  const env = { ...process.env, PEW2_HOME: path.join(root, "pew2-home") };
  const daemon = new Daemon({ id: "t", name: "t" }, false, env, {
    platform: "darwin",
    hasITerm: () => true,
    osa: async (script) => {
      scripts.push(script);
      return { code: 0, stdout: "ok", stderr: "", timedOut: false };
    },
    sessionsRoot: root,
    pollMs: 20,
    alivePollMs: 20,
    throttleMs: 10,
    turnGraceMs: 60,
    turnEndQuietMs: 40,
    batchSettleMs: 80,
    pidAlive: (pid) => pid === PID && state.alive,
    appDesk: { file: path.join(root, "no-app.json") },
  });
  const sent: any[] = [];
  daemon.attach((message) => sent.push(message));
  (daemon as any).providers = [
    {
      manifest: { id: "ggcoder", name: "OG Coder", pew: { transport: "acp" } },
      command: "ogcoder",
      args: ["acp"],
      commandMissing: false,
      missingEnv: [],
    },
  ];
  let closed = 0;
  if (options.ownAgent) {
    (daemon as any).sessions.set("ggcoder-own", {
      handle: { close: () => void closed++, cancel: async () => {} },
      log: new SessionLog("ggcoder-own"),
      providerId: "ggcoder",
      agentSessionId: AGENT_ID,
      cwd: CWD,
      live: true,
      lastUsedAt: Date.now(),
      ready: Promise.resolve(),
      working: options.ownAgent === "working",
      permissions: new Map<string, unknown>(),
    });
  }
  const replies: any[] = [];
  const ctx = {
    daemon,
    reply: (m: unknown) => replies.push(m),
    broadcast: (m: unknown) => sent.push(m),
  };
  const send = (message: unknown) => handleMessage(JSON.stringify(message), ctx);
  const conversation = { providerId: "ggcoder", agentSessionId: AGENT_ID, cwd: CWD };
  return {
    daemon,
    sent,
    replies,
    scripts,
    send,
    file,
    root,
    state,
    conversation,
    closedCount: () => closed,
  };
}

const handoffs = (sent: any[]) => sent.filter((m) => m.t === "session.handoff");
const eventsOf = (sent: any[], sessionId: string) =>
  JSON.stringify(
    sent
      .filter(
        (m) => m.sessionId === sessionId && (m.t === "session.replay" || m.t === "session.event"),
      )
      .flatMap((m) => (m.t === "session.replay" ? m.events : [m.event ?? m])),
  );

test("a terminal still replying is shown live and read-only, then let go when it exits", async () => {
  const { daemon, sent, replies, scripts, send, file, state, conversation } = await rig();
  const result = await daemon.handoff({ ...conversation, pid: PID });
  expect(result.ok).toBe(true);
  expect(result.message).toContain("live");
  const id = result.sessionId!;
  expect(id).toMatch(/^ggcoder-[0-9a-z]+$/);

  // Announced as a resume of the same chat, painted from its file.
  expect(sent.find((m) => m.t === "session.started")).toMatchObject({
    sessionId: id,
    providerId: "ggcoder",
    resumed: true,
    cwd: CWD,
    agentSessionId: AGENT_ID,
  });
  expect(eventsOf(sent, id)).toContain("Earlier answer");
  expect(eventsOf(sent, id)).toContain("Run the tests");
  expect(sent.findLast((m) => m.t === "providers").activeSessions).toEqual([id]);

  // The phone is told to open it, by session and by conversation.
  expect(handoffs(sent)).toEqual([{ t: "session.handoff", ...conversation, sessionId: id }]);
  // And that it is working, before the next step is written.
  expect(daemon.sessionView(id)?.working).toBe(true);
  expect(
    sent.some((m) => m.t === "session.replay" && m.sessionId === id && m.working === true),
  ).toBe(true);

  // Steps the terminal saves as it goes reach the phone as they land.
  await appendFile(
    file,
    metric("m1", "tool_use") +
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
  await until(() => eventsOf(sent, id).includes("Running them"), "the live step");
  expect(eventsOf(sent, id)).toContain("npm test");
  // The prompt it was already answering is history, not shown a second time.
  expect(eventsOf(sent, id).split("Run the tests").length - 1).toBe(1);

  // Nothing can be typed into the user's own terminal: refused in words, and
  // the message is not echoed as if it had gone.
  await send({ t: "session.prompt", sessionId: id, text: "also lint" });
  const refused = await until(() => replies.find((m) => m.t === "error"), "the refusal");
  expect(refused.code).toBe("prompt_failed");
  expect(refused.message).toContain(WATCH_REFUSAL);
  expect(eventsOf(sent, id)).not.toContain("also lint");
  await expect(daemon.setConfigOption(id, "model", "opus")).rejects.toThrow();
  await send({ t: "session.draft", sessionId: id, text: "typing" });
  await send({ t: "session.cancel", sessionId: id });
  // Never offered for closing, and no keystroke ever left for any window.
  expect(sent.findLast((m) => m.t === "providers").desk?.windows).toBeUndefined();
  expect(scripts).toEqual([]);

  // The reply ends and OG Coder exits: its last words arrive, the turn ends,
  // and the session goes, which is what makes the phone reopen the chat with
  // pew2's own agent.
  await appendFile(
    file,
    msg("tr1", "tool", [{ type: "tool_result", toolCallId: "t1", content: "14 pass" }], "a1") +
      metric("m2", "end_turn") +
      msg("a2", "assistant", [{ type: "text", text: "All 14 pass." }], "tr1"),
  );
  state.alive = false;
  await until(() => daemon.sessionView(id) === undefined, "the watch to end");
  expect(eventsOf(sent, id)).toContain("All 14 pass.");
  expect(sent.some((m) => m.t === "session.idle" && m.sessionId === id)).toBe(true);
  expect(sent.findLast((m) => m.t === "providers").activeSessions).toEqual([]);
  daemon.closeAll();
});

test("the phone's own reopen of a watched chat still shows it working", async () => {
  // What the app does with `session.handoff`: it reopens the chat, and the
  // daemon files the watch under a new id. Seen on the OnePlus (23 Dec): the
  // new id arrived with no running flag, so the phone said "Ready" for the
  // whole of the laptop's reply.
  const { daemon, sent, send, conversation } = await rig();
  const first = (await daemon.handoff({ ...conversation, pid: PID })).sessionId!;
  const before = sent.length;
  await send({ t: "session.resume", ...conversation });
  const reopened = await until(
    () => sent.slice(before).find((m) => m.t === "session.started"),
    "the reopened watch",
  );
  expect(reopened.sessionId).not.toBe(first);
  expect(reopened).toMatchObject({ resumed: true, agentSessionId: AGENT_ID });
  expect(daemon.sessionView(reopened.sessionId)?.working).toBe(true);
  const after = sent.slice(sent.indexOf(reopened) + 1);
  expect(
    after.some(
      (m) => m.t === "session.replay" && m.sessionId === reopened.sessionId && m.working === true,
    ),
  ).toBe(true);
  // Still one mirror, and still read-only.
  expect(sent.findLast((m) => m.t === "providers").activeSessions).toEqual([reopened.sessionId]);
  daemon.closeAll();
});

test("a slow first step does not read as the reply ending while the terminal still runs", async () => {
  const { daemon, sent, file, state, conversation } = await rig();
  const { sessionId: id } = await daemon.handoff({ ...conversation, pid: PID });
  // A steering message saved at once, then nothing for longer than the
  // mirror waits before guessing a turn is over.
  await appendFile(file, msg("u2", "user", "and the linter", "u1"));
  await until(() => eventsOf(sent, id!).includes("and the linter"), "the message");
  await Bun.sleep(200);
  expect(daemon.sessionView(id!)?.working).toBe(true);
  expect(sent.some((m) => m.t === "session.idle")).toBe(false);

  // Once the process is gone the same quiet is an end.
  state.alive = false;
  await until(() => daemon.sessionView(id!) === undefined, "the watch to end");
  expect(sent.some((m) => m.t === "session.idle" && m.sessionId === id)).toBe(true);
  daemon.closeAll();
});

test("an idle terminal's chat is handed over by name alone: the phone reopens it", async () => {
  const { daemon, sent, conversation } = await rig();
  const result = await daemon.handoff(conversation);
  expect(result).toEqual({ ok: true, message: "Handed to your phone. Carry on there." });
  expect(handoffs(sent)).toEqual([{ t: "session.handoff", ...conversation }]);
  // Nothing is started here: the phone's own reopen does that.
  expect(sent.some((m) => m.t === "session.started")).toBe(false);
  expect((daemon as any).sessions.size).toBe(0);
  daemon.closeAll();
});

test("a terminal that exited before the press is treated as idle", async () => {
  const { daemon, sent, state, conversation } = await rig();
  state.alive = false;
  const result = await daemon.handoff({ ...conversation, pid: PID });
  expect(result.ok).toBe(true);
  expect(result.sessionId).toBeUndefined();
  expect(handoffs(sent)).toEqual([{ t: "session.handoff", ...conversation }]);
  daemon.closeAll();
});

test("pew2's own idle copy of the chat is let go, so the laptop's work is what loads", async () => {
  const { daemon, sent, conversation, closedCount } = await rig({ ownAgent: "idle" });
  const result = await daemon.handoff(conversation);
  expect(result.ok).toBe(true);
  expect(closedCount()).toBe(1);
  expect(handoffs(sent)).toEqual([{ t: "session.handoff", ...conversation }]);
  expect(sent.findLast((m) => m.t === "providers").activeSessions).toEqual([]);
  daemon.closeAll();
});

test("pew2's own copy mid-reply is pointed at, never cut off", async () => {
  const { daemon, sent, conversation, closedCount } = await rig({ ownAgent: "working" });
  const result = await daemon.handoff({ ...conversation, pid: PID });
  expect(result).toMatchObject({ ok: true, sessionId: "ggcoder-own" });
  expect(closedCount()).toBe(0);
  expect(handoffs(sent)).toEqual([
    { t: "session.handoff", ...conversation, sessionId: "ggcoder-own" },
  ]);
  daemon.closeAll();
});

test("a second press points at the same watch: one mirror, never two", async () => {
  const { daemon, sent, conversation } = await rig();
  const [first, second] = await Promise.all([
    daemon.handoff({ ...conversation, pid: PID }),
    daemon.handoff({ ...conversation, pid: PID }),
  ]);
  const third = await daemon.handoff({ ...conversation, pid: PID });
  expect(second.sessionId).toBe(first.sessionId);
  expect(third.sessionId).toBe(first.sessionId);
  expect(sent.filter((m) => m.t === "session.started")).toHaveLength(1);
  expect((daemon as any).sessions.size).toBe(1);
  expect(handoffs(sent).every((m) => m.sessionId === first.sessionId)).toBe(true);
  daemon.closeAll();
});

test("an agent pew2 does not run here is refused in words, and the phone is told nothing", async () => {
  const { daemon, sent, conversation } = await rig();
  for (const providerId of ["claude-code", "nope"]) {
    const result = await daemon.handoff({ ...conversation, providerId, pid: PID });
    expect(result.ok).toBe(false);
    expect(result.message.length).toBeGreaterThan(10);
  }
  expect(handoffs(sent)).toEqual([]);
  expect((daemon as any).sessions.size).toBe(0);
  daemon.closeAll();
});

test("desk.handoff from the laptop: checked against the chat's own file, answered in words", async () => {
  const { sent, replies, send, conversation } = await rig();
  await send({ t: "desk.handoff", requestId: "h1", ...conversation });
  expect(replies).toEqual([
    {
      t: "desk.handedOff",
      requestId: "h1",
      ok: true,
      message: "Handed to your phone. Carry on there.",
    },
  ]);
  expect(handoffs(sent)).toEqual([{ t: "session.handoff", ...conversation }]);
  // The reply went to the laptop alone: no phone is sent it.
  expect(sent.some((m) => m.t === "desk.handedOff")).toBe(false);
});

test("desk.handoff with the terminal's pid starts the watch", async () => {
  const { daemon, sent, replies, send, conversation } = await rig();
  await send({ t: "desk.handoff", requestId: "h1", ...conversation, pid: PID });
  expect(replies[0]).toMatchObject({ t: "desk.handedOff", requestId: "h1", ok: true });
  expect(replies[0].message).toContain("live");
  const [frame] = handoffs(sent);
  expect(frame.sessionId).toBeDefined();
  expect(daemon.isNative(frame.sessionId)).toBe(true);
  daemon.closeAll();
});

test("desk.handoff naming a folder the chat is not in is refused, and nothing reaches the phone", async () => {
  const { daemon, sent, replies, send, conversation } = await rig();
  for (const cwd of ["/Users/test/another project", "/etc", "relative/path"]) {
    await send({ t: "desk.handoff", requestId: cwd, ...conversation, cwd, pid: PID });
  }
  // A chat that does not exist at all, in a folder that does.
  await send({ t: "desk.handoff", requestId: "ghost", ...conversation, agentSessionId: "nope" });
  expect(replies).toHaveLength(4);
  for (const reply of replies) {
    expect(reply).toMatchObject({ t: "desk.handedOff", ok: false });
    expect(reply.message).toContain("can't find that chat");
  }
  expect(handoffs(sent)).toEqual([]);
  expect(sent.some((m) => m.t === "session.started")).toBe(false);
  expect((daemon as any).sessions.size).toBe(0);
});

test("a handed-over chat's folder is then one the phone may reopen it in", async () => {
  const { daemon, send, conversation } = await rig();
  expect(await daemon.knownProject("ggcoder", CWD)).toBeUndefined();
  await send({ t: "desk.handoff", requestId: "h1", ...conversation });
  expect(await daemon.knownProject("ggcoder", CWD)).toBe(CWD);
});

test("a handoff keeps the machine awake for a day at most, and a refused one not at all", async () => {
  const { daemon, conversation } = await rig();
  expect(daemon.handoffUntil()).toBeUndefined();
  await daemon.handoff({ ...conversation, providerId: "nope" });
  expect(daemon.handoffUntil()).toBeUndefined();

  const before = Date.now();
  await daemon.handoff(conversation);
  const until = daemon.handoffUntil()!;
  expect(until).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);
  expect(until).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);
  // The cap: a day on, the hold is gone without anyone doing anything.
  expect(daemon.handoffUntil(until - 1)).toBe(until);
  expect(daemon.handoffUntil(until)).toBeUndefined();
  expect(daemon.handoffUntil()).toBeUndefined();
  daemon.closeAll();
});

test("carrying the chat on at the laptop ends the hold; another chat's hold is left alone", async () => {
  const { daemon, conversation, file, root } = await rig();
  await daemon.handoff(conversation);
  (daemon as any).holdForHandoff("some-other-chat");
  // The phone reopened it with pew2's own agent, which noted the file as it left it.
  const session = {
    handle: { close: () => {}, cancel: async () => {} },
    log: new SessionLog("ggcoder-phone"),
    providerId: "ggcoder",
    agentSessionId: AGENT_ID,
    cwd: CWD,
    live: true,
    lastUsedAt: Date.now(),
    ready: Promise.resolve(),
    working: false,
  };
  (daemon as any).sessions.set("ggcoder-phone", session);
  await (daemon as any).noteDiskState(session, root);

  // Untouched at the laptop: the hold stays, however often it is checked.
  expect(await daemon.dropMovedSessions()).toEqual([]);
  expect((daemon as any).handoffHolds.has(AGENT_ID)).toBe(true);

  // Carried on in the terminal: pew2's copy is let go, and so is the hold.
  await appendFile(file, msg("u9", "user", "back at my desk", "u1"));
  expect(await daemon.dropMovedSessions()).toEqual(["ggcoder-phone"]);
  expect((daemon as any).handoffHolds.has(AGENT_ID)).toBe(false);
  expect((daemon as any).handoffHolds.has("some-other-chat")).toBe(true);
  expect(daemon.handoffUntil()).toBeDefined();
  daemon.closeAll();
});

test("a handoff pushes one banner per phone, naming the chat and never its folder", async () => {
  const { daemon, conversation } = await rig();
  daemon.pushTargets.register("phone", "ExponentPushToken[phone]", "android");
  const pushed: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    pushed.push(...JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const { sessionId } = await daemon.handoff({ ...conversation, pid: PID });
    await until(() => pushed.length > 0, "the banner");
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({
      to: "ExponentPushToken[phone]",
      title: "my project · OG Coder",
      body: "Handed over from your laptop. Tap to carry on here.",
      data: { kind: "handoff", providerId: "ggcoder", agentSessionId: AGENT_ID, sessionId },
      channelId: "agent-turns",
    });
    expect(JSON.stringify(pushed)).not.toContain("/Users/test");

    // A refused handoff says nothing to anyone.
    await daemon.handoff({ ...conversation, providerId: "nope" });
    await Bun.sleep(20);
    expect(pushed).toHaveLength(1);
  } finally {
    globalThis.fetch = realFetch;
    daemon.closeAll();
  }
});

test("a reopen that names no folder (a banner tap) still opens a handed-over chat where it lives", async () => {
  const { daemon, send, conversation } = await rig();
  // Too new for the agent's own list, and never handed over: nothing is known.
  expect(daemon.handedOverCwd("ggcoder", AGENT_ID)).toBeUndefined();
  await send({ t: "desk.handoff", requestId: "h1", ...conversation });
  expect(daemon.handedOverCwd("ggcoder", AGENT_ID)).toBe(CWD);
  // Only for that chat, under that agent.
  expect(daemon.handedOverCwd("ggcoder", "some-other-chat")).toBeUndefined();
  expect(daemon.handedOverCwd("gg-goals", AGENT_ID)).toBeUndefined();

  const resumed: { agentSessionId: string; cwd: string }[] = [];
  // The agent itself is stubbed at the seam `handler.test.ts` uses: this is
  // about which folder the reopen is given, not about loading it.
  Object.assign(daemon, {
    beginResumeSession: (_provider: string, agentSessionId: string, cwd: string) => {
      resumed.push({ agentSessionId, cwd });
      return { sessionId: "ggcoder-resumed", ready: Promise.resolve() };
    },
    lastWorkspace: async () => "/Users/someone/fallback",
    configOptions: () => [],
    agentSessionId: () => undefined,
    markLive: () => {},
    markStreaming: () => {},
    finishStreaming: () => {},
  });
  await send({ t: "session.resume", providerId: "ggcoder", agentSessionId: AGENT_ID });
  expect(resumed).toEqual([{ agentSessionId: AGENT_ID, cwd: CWD }]);
});
