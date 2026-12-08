/**
 * A conversation carried on in the `ogcoder` terminal or the GG Coder app while
 * pew2 still holds it loaded: the loaded agent is let go, so the phone reloads
 * the conversation instead of showing, and answering from, the old history.
 */
import { afterEach, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Daemon } from "./index.js";
import { handleMessage } from "./handler.js";
import { SessionLog } from "./session/log.js";
import { encodeCwd } from "./acp/ggcoder-history.js";
import type { AcpSessionHandle } from "./acp/connect.js";

const ID = "95229473-45ce-4d7e-875e-ca01327c0645";
const CWD = "/Users/someone/project";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "pew2-moved-"));
  roots.push(root);
  const directory = path.join(root, encodeCwd(CWD));
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `2026-12-07T21-40-38-379Z_${ID.slice(0, 8)}.jsonl`);
  await writeFile(file, `${JSON.stringify({ type: "session", id: ID, conversationId: ID })}\n`);
  const past = new Date(Date.now() - 60_000);
  await utimes(file, past, past);

  const sent: any[] = [];
  const daemon = new Daemon({ id: "test", name: "test" });
  daemon.attach((message) => sent.push(message));
  const prompts: string[] = [];
  const handle = {
    sessionId: ID,
    prompt: async (text: string) => {
      prompts.push(text);
    },
    cancel: async () => {},
    close: () => {},
  } as unknown as AcpSessionHandle;
  const session = {
    handle,
    log: new SessionLog("s1"),
    providerId: "ggcoder",
    cwd: CWD,
    live: false,
    lastUsedAt: Date.now(),
    ready: Promise.resolve(),
    agentSessionId: ID,
  };
  (daemon as any).sessions.set("s1", session);
  daemon.markLive("s1");
  await (daemon as any).noteDiskState(session, root);
  const ctx = {
    daemon,
    reply: (message: unknown) => sent.push({ ...(message as object), replied: true }),
    broadcast: (message: unknown) => sent.push(message),
    cwd: root,
  };
  const send = (message: unknown) => handleMessage(JSON.stringify(message), ctx);
  return { daemon, session, file, sent, send, prompts };
}

test("an idle session whose conversation did not move is kept", async () => {
  const { daemon } = await setup();
  expect(await daemon.dropMovedSessions()).toEqual([]);
  expect(daemon.liveSessionFor("ggcoder", ID)).toBe("s1");
});

test("work added at the desk lets the loaded agent go", async () => {
  const { daemon, file } = await setup();
  await appendFile(file, '{"type":"message","from":"terminal"}\n');
  expect(await daemon.dropMovedSessions()).toEqual(["s1"]);
  expect(daemon.liveSessionFor("ggcoder", ID)).toBeUndefined();
});

test("never mid-turn: its own agent is the one writing", async () => {
  const { daemon, session, file } = await setup();
  await appendFile(file, '{"type":"message"}\n');
  (session as any).working = true;
  expect(await daemon.dropMovedSessions()).toEqual([]);
});

test("a prompt on an out-of-date agent is not run on the old history", async () => {
  const { daemon, file, sent, send, prompts } = await setup();
  await appendFile(file, '{"type":"message","from":"terminal"}\n');
  await send({ t: "session.prompt", sessionId: "s1", text: "carry on" });
  expect(prompts).toEqual([]);
  expect(daemon.liveSessionFor("ggcoder", ID)).toBeUndefined();
  const error = sent.find((m) => m.t === "error" && m.replied);
  expect(error?.message).toContain("went on at the computer");
});

test("a prompt on an up-to-date agent runs as before", async () => {
  const { send, prompts } = await setup();
  await send({ t: "session.prompt", sessionId: "s1", text: "carry on" });
  for (let i = 0; i < 200 && prompts.length === 0; i += 1) await Bun.sleep(5);
  expect(prompts).toEqual(["carry on"]);
});
