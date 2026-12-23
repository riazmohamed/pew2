import { expect, test } from "bun:test";
import { SecureChannel, e2e, wire } from "@pew2/protocol";
import { decideClaim, isLocalWatcher } from "../device-claim.js";
import { generatePairing } from "../pairing.js";
import { handoffDeviceId, helloFrame, readInbound } from "./chat-core.js";
import { HANDOFF_USAGE, parseHandoffArgs, requestHandoff, type HandoffSocket } from "./handoff.js";
import { helpCommands } from "./help-view.js";

const SESSION = "12345678-aaaa-bbbb-cccc-123456789abc";

test("the command line: a chat is named, the rest has sensible defaults", () => {
  expect(parseHandoffArgs(["--session", SESSION], "/Users/someone/api")).toEqual({
    ok: true,
    args: {
      providerId: "ggcoder",
      agentSessionId: SESSION,
      cwd: "/Users/someone/api",
      json: false,
    },
  });
  expect(
    parseHandoffArgs(
      [
        "--provider",
        "gg-goals",
        "--session",
        SESSION,
        "--cwd",
        "/tmp/goal",
        "--pid",
        "4242",
        "--json",
      ],
      "/elsewhere",
    ),
  ).toEqual({
    ok: true,
    args: {
      providerId: "gg-goals",
      agentSessionId: SESSION,
      cwd: "/tmp/goal",
      pid: 4242,
      json: true,
    },
  });
  // A relative folder is this terminal's, made whole before it leaves.
  const relative = parseHandoffArgs(["--session", SESSION, "--cwd", "web"], "/Users/someone/api");
  expect(relative.ok && relative.args.cwd).toBe("/Users/someone/api/web");
});

test("the command line: what cannot be a handoff is refused in words, never guessed at", () => {
  const refused = (argv: string[]) => {
    const parsed = parseHandoffArgs(argv, "/x");
    expect(parsed.ok).toBe(false);
    return parsed.ok ? "" : parsed.message;
  };
  expect(refused([])).toContain("--session");
  expect(refused(["--session"])).toContain("needs a value");
  expect(refused(["--session", "--json"])).toContain("needs a value");
  expect(refused(["--session", SESSION, "--pid", "0"])).toContain("process id");
  expect(refused(["--session", SESSION, "--pid", "12.5"])).toContain("process id");
  expect(refused(["--session", SESSION, "--pid", "-3"])).toContain("process id");
  expect(refused(["--session", SESSION, "--pid", "abc"])).toContain("process id");
  expect(refused(["--session", SESSION, "--force"])).toContain("Unknown option");
  expect(refused(["stray"])).toContain("Unknown option");
  const help = parseHandoffArgs(["--help"], "/x");
  expect(help).toEqual({ ok: false, help: true, message: HANDOFF_USAGE });
});

test("a handoff connects as a local command: it never claims the phone's pairing", () => {
  const id = handoffDeviceId("mac", "aa11");
  expect(id).not.toBe(handoffDeviceId("mac", "bb22"));
  expect(isLocalWatcher(id)).toBe(true);
  expect(decideClaim("phone-uuid", id)).toEqual({ ok: true });
});

test("the hello is the one every app sends, and a refusal or a sealed frame is read the same way", () => {
  const key = e2e.fromHex(generatePairing().key);
  const app = new SecureChannel(key, "app");
  const daemon = new SecureChannel(key, "daemon");
  const hello = helloFrame(app, "pew2-cli@mac#handoff-aa11", { s1: 4 });
  // Valid on the wire as it stands, and provably from a holder of the key.
  expect(wire.ClientMessage.safeParse(hello).success).toBe(true);
  expect(hello).toMatchObject({
    t: "hello",
    role: "app",
    wire: wire.WIRE_VERSION,
    cursors: { s1: 4 },
  });
  expect(daemon.verifyProof(hello.proof, "pew2-cli@mac#handoff-aa11")).toBe(true);

  expect(
    readInbound(app, JSON.stringify({ t: "error", code: "bad_key", message: "Wrong key" })),
  ).toEqual({ kind: "refused", message: "Wrong key" });
  expect(readInbound(app, JSON.stringify({ t: "error", code: "bad_key" }))).toEqual({
    kind: "refused",
    message: "bad_key",
  });
  expect(readInbound(app, JSON.stringify(daemon.seal({ t: "ready" })))).toEqual({
    kind: "frame",
    frame: { t: "ready" },
  });
  // Not ours: binary, junk, a keepalive, a frame sealed with some other key.
  const stranger = new SecureChannel(e2e.fromHex(generatePairing().key), "daemon");
  for (const data of [
    new Uint8Array(2),
    "not json",
    "null",
    JSON.stringify({ t: "pong" }),
    JSON.stringify(stranger.seal({ t: "ready" })),
  ]) {
    expect(readInbound(app, data)).toBeUndefined();
  }
});

/** A daemon on the other end of a fake socket: opens what the command seals, answers as told. */
function fakeDaemon(
  answer: (
    request: Record<string, unknown>,
    reply: (frame: unknown) => void,
    raw: (text: string) => void,
  ) => void,
) {
  const key = e2e.fromHex(generatePairing().key);
  const channel = new SecureChannel(key, "daemon");
  const seen: Record<string, unknown>[] = [];
  let closed = 0;
  const socket: HandoffSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      if (frame.t === "hello") {
        seen.push(frame);
        return;
      }
      const opened = channel.open(frame) as Record<string, unknown>;
      seen.push(opened);
      const reply = (out: unknown) =>
        queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(channel.seal(out)) }));
      const raw = (text: string) => queueMicrotask(() => socket.onmessage?.({ data: text }));
      answer(opened, reply, raw);
    },
    close() {
      closed++;
    },
  };
  const open = (_url: string) => {
    queueMicrotask(() => socket.onopen?.({}));
    return socket;
  };
  return { key, open, seen, socket, closedCount: () => closed };
}

const request = {
  providerId: "ggcoder",
  agentSessionId: SESSION,
  cwd: "/Users/someone/api",
  pid: 4242,
};

test("one request, one answer: hello, then the sealed desk.handoff, then the daemon's words", async () => {
  const daemon = fakeDaemon((asked, reply) => {
    // What any new client is sent first is passed over, as is someone else's reply.
    reply({ t: "providers", providers: [] });
    reply({ t: "desk.handedOff", requestId: "someone-else", ok: false, message: "not yours" });
    reply({
      t: "desk.handedOff",
      requestId: asked.requestId,
      ok: true,
      message: "Handed to your phone. Carry on there.",
    });
  });
  const answer = await requestHandoff({
    url: "ws://127.0.0.1:1/?token=t",
    rootKey: daemon.key,
    deviceId: "pew2-cli@mac#handoff-aa11",
    request,
    requestId: "h1",
    open: daemon.open,
  });
  expect(answer).toEqual({ ok: true, message: "Handed to your phone. Carry on there." });
  expect(daemon.seen[0]).toMatchObject({ t: "hello", deviceId: "pew2-cli@mac#handoff-aa11" });
  expect(daemon.seen[1]).toEqual({ t: "desk.handoff", requestId: "h1", ...request });
  // Exactly what the daemon's own schema takes.
  expect(wire.ClientMessage.safeParse(daemon.seen[1]).success).toBe(true);
  expect(daemon.closedCount()).toBe(1);
});

test("a refusal comes back as the daemon worded it, and is a failure", async () => {
  const daemon = fakeDaemon((asked, reply) =>
    reply({
      t: "desk.handedOff",
      requestId: asked.requestId,
      ok: false,
      message: "pew2 can't find that chat in this folder.",
    }),
  );
  expect(
    await requestHandoff({
      url: "ws://x",
      rootKey: daemon.key,
      deviceId: "d",
      request,
      open: daemon.open,
    }),
  ).toEqual({ ok: false, message: "pew2 can't find that chat in this folder." });
});

test("every way it can go wrong is an answer in words, never a hang or a throw", async () => {
  // Refused before the channel exists (a rotated key, another device's pairing).
  const refusing = fakeDaemon((_asked, _reply, raw) =>
    raw(
      JSON.stringify({ t: "error", code: "refused", message: "This pairing is already in use." }),
    ),
  );
  expect(
    await requestHandoff({
      url: "ws://x",
      rootKey: refusing.key,
      deviceId: "d",
      request,
      open: refusing.open,
    }),
  ).toEqual({ ok: false, message: "This pairing is already in use." });

  // A daemon from before the command existed.
  const older = fakeDaemon((_asked, reply) =>
    reply({ t: "error", code: "unknown_message", message: "Unknown message type 'desk.handoff'" }),
  );
  const outdated = await requestHandoff({
    url: "ws://x",
    rootKey: older.key,
    deviceId: "d",
    request,
    open: older.open,
  });
  expect(outdated.ok).toBe(false);
  expect(outdated.message).toContain("pew2 service restart");

  // Some other error on the socket is not this command's answer: it waits, then times out.
  const silent = fakeDaemon((_asked, reply) =>
    reply({ t: "error", code: "prompt_failed", message: "x" }),
  );
  const timedOut = await requestHandoff({
    url: "ws://x",
    rootKey: silent.key,
    deviceId: "d",
    request,
    open: silent.open,
    timeoutMs: 40,
  });
  expect(timedOut.ok).toBe(false);
  expect(timedOut.message).toContain("didn't answer in time");
  expect(silent.closedCount()).toBe(1);

  // The socket dropping first.
  const dropping = fakeDaemon(() => queueMicrotask(() => dropping.socket.onclose?.({})));
  const dropped = await requestHandoff({
    url: "ws://x",
    rootKey: dropping.key,
    deviceId: "d",
    request,
    open: dropping.open,
  });
  expect(dropped.ok).toBe(false);
  expect(dropped.message).toContain("closed the connection");

  // No socket at all.
  const unreachable = await requestHandoff({
    url: "ws://x",
    rootKey: dropping.key,
    deviceId: "d",
    request,
    open: () => {
      throw new Error("ECONNREFUSED");
    },
  });
  expect(unreachable).toEqual({
    ok: false,
    message: "Couldn't reach the pew2 daemon on this computer.",
  });
});

test("the help names the command", () => {
  expect(helpCommands()).toContain("pew2 handoff --session <id>");
  expect(helpCommands()).toContain("--pid <n>");
});
