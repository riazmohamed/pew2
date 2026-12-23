/**
 * `pew2 handoff` — send a chat from this laptop to the phone.
 *
 * The laptop half of a handoff, for an agent that runs in a terminal and so
 * has no button to press: OG Coder's `/phone` runs this and shows its answer.
 * It is one request to the daemon already running here (`desk.handoff`), over
 * the same local socket `pew2 chat` uses, and one reply in words. The daemon
 * does the work: it tells the phone to open the chat, pushes the banner and
 * keeps the machine awake.
 *
 * Nothing about the chat is decided here. The folder named is checked by the
 * daemon against the chat's own file, and `--pid` only says "this process is
 * still replying in it", which the daemon checks too.
 */
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { SecureChannel, e2e } from "@pew2/protocol";
import { loadPairing } from "../pairing.js";
import { daemonPort, daemonUrl } from "./doctor.js";
import { chatSocketUrl, handoffDeviceId, helloFrame, readInbound } from "./chat-core.js";

/** Long enough for the daemon to read a long chat's history before it answers. */
export const HANDOFF_TIMEOUT_MS = 20_000;

export const HANDOFF_USAGE =
  "pew2 handoff --session <id> [--provider <agent>] [--cwd <dir>] [--pid <n>] [--json]";

export interface HandoffArgs {
  providerId: string;
  agentSessionId: string;
  cwd: string;
  pid?: number;
  json: boolean;
}

export type ParsedHandoff =
  { ok: true; args: HandoffArgs } | { ok: false; help: boolean; message: string };

/**
 * Read the command line. `--provider` defaults to OG Coder, the one terminal
 * agent that hands over; `--cwd` to where the command was run, which is where
 * the agent that runs it is working.
 */
export function parseHandoffArgs(argv: string[], here: string = process.cwd()): ParsedHandoff {
  const values = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") return { ok: false, help: true, message: HANDOFF_USAGE };
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (!["--provider", "--session", "--cwd", "--pid"].includes(arg))
      return { ok: false, help: false, message: `Unknown option '${arg}'.` };
    const value = argv[++i];
    if (value === undefined || value.startsWith("--"))
      return { ok: false, help: false, message: `${arg} needs a value.` };
    values.set(arg, value);
  }
  const agentSessionId = values.get("--session");
  if (!agentSessionId)
    return { ok: false, help: false, message: "Say which chat: --session <id>." };
  const rawPid = values.get("--pid");
  // Whole and positive, or it is not a process id: never passed on as a guess.
  if (rawPid !== undefined && !/^[1-9]\d*$/.test(rawPid))
    return { ok: false, help: false, message: `--pid needs a process id, not '${rawPid}'.` };
  return {
    ok: true,
    args: {
      providerId: values.get("--provider") ?? "ggcoder",
      agentSessionId,
      cwd: resolve(here, values.get("--cwd") ?? "."),
      ...(rawPid !== undefined && { pid: Number(rawPid) }),
      json,
    },
  };
}

export interface HandoffAnswer {
  ok: boolean;
  message: string;
}

/** The narrow surface of a WebSocket this needs, so a test can fake one. */
export interface HandoffSocket {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

/**
 * One request, one answer. Opens the socket, says hello, asks, and resolves on
 * the reply addressed to this request. Everything else the daemon sends a new
 * client (the agent list, drafts) is passed over. Never rejects: every way
 * this can go wrong is an answer in words.
 */
export function requestHandoff(options: {
  url: string;
  rootKey: Uint8Array;
  deviceId: string;
  request: Omit<HandoffArgs, "json">;
  requestId?: string;
  timeoutMs?: number;
  open?: (url: string) => HandoffSocket;
}): Promise<HandoffAnswer> {
  const requestId = options.requestId ?? `handoff_${randomBytes(4).toString("hex")}`;
  const channel = new SecureChannel(options.rootKey, "app");
  return new Promise((resolveAnswer) => {
    let settled = false;
    let socket: HandoffSocket | undefined;
    const finish = (answer: HandoffAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // Already gone.
      }
      resolveAnswer(answer);
    };
    const timer = setTimeout(
      () => finish({ ok: false, message: "pew2 didn't answer in time. Try again in a moment." }),
      options.timeoutMs ?? HANDOFF_TIMEOUT_MS,
    );
    try {
      socket = (options.open ?? ((url) => new WebSocket(url) as unknown as HandoffSocket))(
        options.url,
      );
    } catch {
      finish({ ok: false, message: "Couldn't reach the pew2 daemon on this computer." });
      return;
    }
    socket.onopen = () => {
      socket!.send(JSON.stringify(helloFrame(channel, options.deviceId)));
      socket!.send(
        JSON.stringify(channel.seal({ t: "desk.handoff", requestId, ...options.request })),
      );
    };
    socket.onmessage = (event) => {
      const inbound = readInbound(channel, event.data);
      if (inbound?.kind === "refused") return finish({ ok: false, message: inbound.message });
      if (inbound?.kind !== "frame") return;
      const frame = inbound.frame;
      if (frame.t === "desk.handedOff" && frame.requestId === requestId) {
        const message = typeof frame.message === "string" ? frame.message : undefined;
        const ok = frame.ok === true;
        return finish({
          ok,
          message: message ?? (ok ? "Handed to your phone." : "pew2 couldn't hand it over."),
        });
      }
      // A daemon from before this command: it names the frame it did not know.
      if (
        frame.t === "error" &&
        frame.code === "unknown_message" &&
        typeof frame.message === "string" &&
        frame.message.includes("desk.handoff")
      ) {
        finish({
          ok: false,
          message:
            "The pew2 daemon running here is older than this command. Restart it: pew2 service restart",
        });
      }
    };
    socket.onclose = () =>
      finish({ ok: false, message: "The pew2 daemon closed the connection before answering." });
    socket.onerror = () => {};
  });
}

async function daemonUp(): Promise<boolean> {
  try {
    const response = await fetch(`${daemonUrl()}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

export async function cmdHandoff(argv: string[]): Promise<number> {
  const parsed = parseHandoffArgs(argv);
  const wantsJson = argv.includes("--json");
  const say = (answer: HandoffAnswer): number => {
    if (wantsJson) console.log(JSON.stringify(answer));
    else if (answer.ok) console.log(answer.message);
    else console.error(answer.message);
    return answer.ok ? 0 : 1;
  };
  if (!parsed.ok) {
    if (parsed.help) {
      console.log(`${HANDOFF_USAGE}\n`);
      console.log("Sends a chat from this computer to the pew2 app on your phone, so you can");
      console.log("carry on there. OG Coder runs this for you when you type /phone.");
      console.log("With --pid the chat is still replying in that process: the phone shows it");
      console.log("live and takes over when it ends.");
      return 0;
    }
    return say({ ok: false, message: `${parsed.message}\n${HANDOFF_USAGE}` });
  }
  if (!(await daemonUp())) {
    return say({
      ok: false,
      message: `The pew2 daemon isn't running on port ${daemonPort()}. Start it with \`pew2 service install\` or \`pew2 serve\`.`,
    });
  }
  const pairing = await loadPairing();
  if (!pairing.key) {
    return say({
      ok: false,
      message: "This pairing has no encryption key. Run `pew2 pair --rotate`.",
    });
  }
  const { json: _json, ...request } = parsed.args;
  void _json;
  return say(
    await requestHandoff({
      url: chatSocketUrl(daemonPort(), pairing.token),
      rootKey: e2e.fromHex(pairing.key),
      deviceId: handoffDeviceId(hostname(), randomBytes(3).toString("hex")),
      request,
    }),
  );
}
