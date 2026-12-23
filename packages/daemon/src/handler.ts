/**
 * The daemon's message handling, independent of how the bytes arrived.
 *
 * There are two transports — a LAN WebSocket server and an outbound relay
 * connection — and they must behave identically. Keeping the switch here rather
 * than in either transport is what stops "works on Wi-Fi, broken over the
 * relay" from becoming a class of bug: a message type added for one is
 * automatically available to the other.
 *
 * `reply` goes to the client that asked. `broadcast` goes to every connected
 * client, which is the point of the daemon owning the log: a phone and a
 * desktop watching one session both need the update.
 */
import { GG_GOALS_ID, type Daemon, type PromptOutcome } from "./index.js";
import { humanError } from "./errors.js";
import { loadImage } from "./images.js";
import { workspaceStatus } from "./git.js";
import { folderName, resolveWorkspace } from "./workspace.js";
import { suggestionRoots, discoverRepos, listDirectory } from "./workspaces.js";
import { previewSites, previewablePorts, snapshot } from "./preview.js";
import { tunnels } from "./tunnel.js";
import { lanAddresses } from "./pairing.js";
import { wire } from "@pew2/protocol";
import { storeGoalFiles } from "./goalFiles";
import { readKnownProjects } from "./known-projects.js";
import { resolveSession, runModelTool, runVoiceTool, type VoicePort } from "./voice/tools.js";
import { matchModel } from "./voice/models.js";
import {
  CHAT_TOOLS,
  REACH_PROJECTS,
  recentProjects,
  runChatTool,
  withinReach,
  type ChatPort,
} from "./voice/chats.js";
import { actionLine, actionTarget } from "./voice/memory.js";

/** Every chat Pew may reach by voice (`withinReach`): what it is told about and what its tools match against. */
async function reachableChats(daemon: Daemon) {
  return withinReach(await daemon.voiceChats().catch(() => []), Date.now());
}

const NOT_A_GOAL = "Open or create a goal first.";

export interface HandlerContext {
  daemon: Daemon;
  /** Send to the one client that sent this message. */
  reply: (message: unknown) => void;
  /** Send to every connected client, on every transport. */
  broadcast: (message: unknown) => void;
  /** Default working directory when a client does not name one. */
  cwd?: string;
  /**
   * Which paired device sent this frame, as proved during its `hello`.
   *
   * Only set once that handshake has completed, so a message arriving before it
   * cannot claim to be from anyone. Used to key the push registry: it is the one
   * identifier that survives the socket the token arrived on, which by the time
   * a push is needed has usually closed.
   */
  deviceId?: string;
}

/**
 * A project directory named by a client, or a flat refusal.
 *
 * `cwd` decides where an agent process is spawned, with the full privileges of
 * the user running the daemon, and it becomes the containment root every later
 * `image.fetch` for that session is checked against. Taken at face value it was
 * both: `{"t":"session.start","cwd":"/"}` started an agent at the filesystem
 * root, and made the whole disk readable through the image path afterwards.
 *
 * So the same rule `workspace.status` already applies holds here: the only paths
 * accepted from a client are ones this daemon itself published, either as a
 * project with history or as a directory just offered while browsing. The
 * refusal deliberately says nothing about whether the path exists — answering
 * that for an arbitrary string is a filesystem oracle in its own right.
 */
async function namedProject(daemon: Daemon, providerId: string, cwd: string): Promise<string> {
  const known = await daemon.knownProject(providerId, cwd);
  if (!known) throw new Error("unknown project");
  return known;
}

/**
 * Errors are normalised here, at the one point every transport and every
 * provider passes through, so a readable failure is a property of the daemon
 * rather than something each client has to reimplement.
 */
export function errorMessage(code: string, error: unknown) {
  return { t: "error", code, message: humanError(error) };
}

/**
 * Handle one raw frame. Never throws: a malformed message from one client must
 * not take down the transport and every other client with it.
 */
export async function handleMessage(raw: string, ctx: HandlerContext): Promise<void> {
  const { daemon, reply, broadcast } = ctx;
  // A headless daemon (launchd) has cwd `/`; an agent spawned there writes its
  // state into the filesystem root or fails trying. Resolve to somewhere real.
  const cwd = resolveWorkspace(ctx.cwd);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    reply(errorMessage("bad_json", "Message was not valid JSON"));
    return;
  }

  // Validated once, at the boundary, against the schemas the protocol package
  // already publishes — rather than each case re-checking a hand-written
  // interface of optional fields that claimed nothing and enforced nothing.
  // Every field below is therefore the type it says it is, and the containment
  // rules further down are checking a string that is definitely a string.
  const result = wire.ClientMessage.safeParse(parsed);
  if (!result.success) {
    // Told apart from a malformed type on purpose: an app newer than this daemon
    // sends things it has never heard of, and that is "you are out of date",
    // not "your message was wrong".
    const t = (parsed as { t?: unknown } | null)?.t;
    const known = wire.ClientMessage.options.some((option) => option.shape.t.value === t);
    reply(
      known
        ? errorMessage("bad_message", result.error.issues[0]?.message ?? "Message was not valid")
        : errorMessage("unknown_message", `Unknown message type '${String(t)}'`),
    );
    return;
  }
  const message = result.data;
  // A conversation that moved into its own app's window under a new id, still
  // addressed by its old one (the phone missed the move on a dropped
  // connection). A prompt or an open re-announces it, so the phone takes the
  // new id; anything else just follows it. See `Daemon.forwardedSession`.
  if ("sessionId" in message && typeof message.sessionId === "string") {
    const moved = daemon.forwardedSession(message.sessionId);
    if (moved) {
      const announce = message.t === "session.prompt" || message.t === "desk.open";
      const now = announce ? (daemon.reopenNative(moved) ?? moved) : moved;
      console.log(`[desk] ${message.t} for ${message.sessionId} followed to ${now}`);
      (message as { sessionId: string }).sessionId = now;
      if (message.t === "desk.open") {
        reply({
          t: "desk.opened",
          requestId: message.requestId,
          ok: true,
          app: "iTerm",
          message: "It's already open in OG Coder on the computer.",
        });
        return;
      }
    }
  }
  // Any frame from a client is someone using this machine: keep-awake counts it.
  daemon.noteClientActivity();

  try {
    switch (message.t) {
      case "hello":
        // Re-announce the provider list.
        //
        // Over a direct socket the daemon sees the connection open and can push
        // it. Over the relay it cannot: the app may join minutes after the
        // daemon did, and the daemon is never told. `hello` is the only signal
        // that a client has arrived, so it is what triggers the announcement.
        // Announcing is idempotent, so doing it on both paths is harmless.
        await daemon.refreshProviders();

        // Announce the arrival to everyone else. `pew2 pair` listens for this
        // to turn "scan this" into "paired", and it belongs here rather than in
        // either transport for the same reason the rest of this switch does: a
        // phone may arrive over the relay while the CLI watches the LAN socket,
        // and both paths must produce the identical event.
        //
        // Daemons are excluded — only a client joining is news.
        if (message.role !== "daemon") {
          broadcast({
            t: "device.joined",
            deviceId: message.deviceId ?? "a device",
            at: Date.now(),
          });
        }
        break;

      case "provider.capabilities": {
        // What does this app offer right now, and what has it already been used
        // for? Both come from the agent itself, so the reply reflects the
        // installed version rather than anything baked into pew2.
        const providerId = message.providerId;
        // `capabilitiesFor`, not `probeProvider`: the probe is the agent's own
        // answer, and what the app has to render is the state a new session will
        // actually open in — the agent's list at this user's remembered values.
        const capabilities = await daemon.capabilitiesFor(providerId, {
          refresh: message.refresh === true,
        });
        reply({ t: "provider.capabilities", providerId, ...capabilities });
        break;
      }

      case "provider.sessions": {
        // One project's conversations. Answered as a `reply` rather than a
        // broadcast: it is a menu choice on one phone, not a change to the
        // session log every client shares.
        const providerId = message.providerId;
        const projectCwd = await namedProject(daemon, providerId, message.cwd);
        const sessions = await daemon.sessionsForProject(providerId, projectCwd);
        reply({
          t: "provider.sessions",
          providerId,
          cwd: projectCwd,
          sessions,
          // These come from the same list the probe answered from, so they are
          // reopenable on exactly the same terms.
          canResume: (await daemon.probeProvider(providerId)).canResume,
        });
        break;
      }

      case "session.resume": {
        // Reopen a conversation the agent already had on disk, including ones
        // this app never started.
        //
        // An unrecognised `cwd` falls back rather than refusing, which is the
        // one place that difference matters. This message is how the app
        // recovers a conversation after the daemon restarts, and it is sent on
        // the `providers` announcement — before the probe that fills the project
        // history has finished, so a perfectly genuine path the app is echoing
        // back from its own cache is not yet recognisable. Refusing there would
        // break reopening a session every time the daemon was updated. The
        // containment is unchanged either way: the client's string is used only
        // when this daemon published it, and otherwise never reaches a spawn.
        //
        // What the fallback must not do is *guess a different project*, which is
        // what it used to: dropping to the provider's last workspace reopened a
        // conversation about one repo with the agent rooted in another, and told
        // every client to file it there. So the agent's own record for this
        // conversation comes first — it is the authority on where its own
        // session lives, it needs no client to be up to date, and it is right
        // even for an older app that sends no `cwd` at all.
        if (
          message.providerId === GG_GOALS_ID &&
          !(message.cwd && daemon.isGoalFolder(message.cwd))
        ) {
          reply({ t: "error", code: "not_a_goal", message: NOT_A_GOAL });
          break;
        }
        // Open in the agent's own window: that window is the conversation's
        // one writer, so the client is pointed at its mirror instead of a
        // second agent being started on the same file.
        const mirrorId = daemon.nativeSessionFor(message.providerId, message.agentSessionId);
        // Re-keyed and replayed whole, announced to every client like a resume.
        if (mirrorId && daemon.reopenNative(mirrorId)) break;
        // Open in a GG Coder app window this daemon is not mirroring (it
        // restarted since): linked to that window, which is announced like a
        // resume, rather than a second agent started on the same file.
        if (await daemon.linkAppWindowFor(message.providerId, message.agentSessionId)) break;
        // Already running here: the same session again, not a second agent —
        // unless the conversation went on in the terminal or the GG Coder app
        // since, when that agent is out of date and is let go for a fresh load.
        let runningId = daemon.liveSessionFor(message.providerId, message.agentSessionId);
        if (runningId && (await daemon.movedOnDisk(runningId))) {
          console.log(`[resume] ${message.agentSessionId} went on outside pew2: loading it fresh`);
          await daemon.close(runningId);
          runningId = undefined;
        }
        if (runningId && daemon.reannounce(runningId)) {
          console.log(
            `[resume] ${message.agentSessionId} is already running as ${runningId}: reusing it`,
          );
          break;
        }
        const recorded =
          (await daemon.agentSessionCwd(message.providerId, message.agentSessionId)) ??
          // Handed over from the laptop and too new for the agent's list: the
          // folder its own file was found in then. Undefined for any other chat.
          daemon.handedOverCwd(message.providerId, message.agentSessionId);
        // Only asked when the agent had no record: checking a path also files it
        // as a project this client has opened, and the one it sent here is not
        // the one being opened.
        const named =
          recorded ??
          (message.cwd ? await daemon.knownProject(message.providerId, message.cwd) : undefined);
        const workspace = named ?? (await daemon.lastWorkspace(message.providerId)) ?? cwd;
        openResumed(ctx, message.providerId, message.agentSessionId, workspace);
        break;
      }

      case "session.start": {
        if (
          message.providerId === GG_GOALS_ID &&
          !(message.cwd && daemon.isGoalFolder(message.cwd))
        ) {
          reply({ t: "error", code: "not_a_goal", message: NOT_A_GOAL });
          break;
        }
        // The agent's own most recent project when the app named none: a phone
        // has no file picker, and defaulting to the home directory gives the
        // agent no project to work in and no project commands to offer.
        const workspace = message.cwd
          ? await namedProject(daemon, message.providerId, message.cwd)
          : ((await daemon.lastWorkspace(message.providerId)) ?? cwd);
        // The not-yet-started conversation's draft has just been sent.
        broadcast(daemon.setDraft(undefined, "", ctx.deviceId));
        const { sessionId: started } = await openStarted(
          ctx,
          message.providerId,
          workspace,
          message.requestId,
        );
        daemon.voice.sessionStarted(started);
        break;
      }

      case "session.prompt": {
        // Shapes are guaranteed by the schema at the top of this function;
        // `storeAttachments` still re-checks the size limits, because those are
        // about what this disk will hold rather than what the message says.
        const attachments = message.attachments;
        // Deliberately not awaited: a turn can run for minutes, and the client
        // is driven by streamed events rather than this reply.
        const sessionId = message.sessionId;
        // The conversation went on in the terminal or the GG Coder app since
        // this agent last wrote it: running the prompt here would answer from
        // the old history and branch away from that work. Let the agent go; the
        // phone reopens the conversation fresh on hearing it went, and the
        // error asks for the message again once it has.
        if (await daemon.movedOnDisk(sessionId)) {
          console.log(`[prompt] ${sessionId} went on outside pew2: reloading before it runs`);
          await daemon.close(sessionId);
          reply(
            errorMessage(
              "prompt_failed",
              "This conversation went on at the computer. Loading the latest now; send it again once it opens.",
            ),
          );
          break;
        }
        // What was typed has gone out, so every mirror of it clears — sent
        // before the prompt's own echo can reach anyone.
        broadcast(daemon.setDraft(sessionId, "", ctx.deviceId));
        if (daemon.isNative(sessionId)) {
          // Typed into the agent's own window. The turn's end (and its idle and
          // push) comes from the transcript file, not from this call.
          daemon
            .prompt(sessionId, message.text, attachments)
            .catch((error) => reply(errorMessage("prompt_failed", error)));
          break;
        }
        runTurn(ctx, sessionId, daemon.prompt(sessionId, message.text, attachments));
        break;
      }

      case "app.voip": {
        // Same identity rule as `app.push`: keyed by the device that said hello.
        const deviceId = ctx.deviceId;
        if (!deviceId) {
          reply(errorMessage("push_unidentified", "Say hello before registering for push."));
          break;
        }
        daemon.pushTargets.registerVoip(deviceId, message.token, message.env);
        console.log(
          `[voice] '${deviceId}' ${message.token ? `can be called (${message.env})` : "stopped calls"}`,
        );
        break;
      }

      case "app.diag": {
        // A paired phone's own call trace (`AppDiag`): already printable and
        // capped by the schema, so it can go to the log as it is.
        const deviceId = ctx.deviceId;
        if (!deviceId) break;
        for (const line of message.lines) console.log(`[diag] '${deviceId}' ${line}`);
        break;
      }

      case "app.push": {
        // `deviceId` comes from the `hello` on this connection, so a phone that
        // reconnects with a rotated token replaces its own entry rather than
        // adding a second one — otherwise every app restart would cost another
        // copy of every banner.
        const deviceId = ctx.deviceId;
        if (!deviceId) {
          reply(errorMessage("push_unidentified", "Say hello before registering for push."));
          break;
        }
        const fresh = !daemon.pushTargets
          .entries()
          .some(([id, target]) => id === deviceId && target.token === message.token);
        if (
          daemon.pushTargets.register(deviceId, message.token, message.platform, message.ringer)
        ) {
          // Once per phone and token, so "why didn't it ring" has an answer in the log.
          if (fresh)
            console.log(
              `[push] '${deviceId}' registered for alerts (${message.platform}${message.ringer === "native" ? ", rings like a call" : ""})`,
            );
        } else {
          // Said out loud rather than ignored: a silently rejected token looks
          // exactly like a working one until someone waits for a notification
          // that never comes.
          console.log(`[push] '${deviceId}' sent something that is not an Expo push token`);
          reply(errorMessage("push_token_invalid", "That is not an Expo push token."));
          break;
        }
        // The banner half of what `app.voip` logs for calls. Without it, a phone
        // that never sends a token (notifications off on the phone) is
        // indistinguishable in the log from one that did. Never the token.
        console.log(`[push] '${deviceId}' will get banners (${message.platform})`);
        break;
      }

      case "session.draft": {
        // Live typing, mirrored to every client. Never a session event: held
        // in memory only, latest per conversation, so a joining client gets the
        // sentence and not the keystrokes. `from` is the proved sender, never
        // the frame's own claim, so a client can drop its own echo.
        broadcast(daemon.setDraft(message.sessionId, message.text, ctx.deviceId));
        // And into the agent's own window, when the conversation is open there.
        daemon.nativeDraft(message.sessionId, message.text);
        break;
      }

      case "daemon.keepAwake": {
        // Persisted and re-announced, so every client's switch moves together.
        await daemon.setKeepAwake(message.enabled);
        break;
      }

      case "desk.open": {
        // Replied, not broadcast: it answers the one tap that asked. The
        // project is the session's own, never a path from the client.
        if ((message.target === "native" || message.target === "app") && message.sessionId) {
          const result = await daemon.openNative(
            message.sessionId,
            message.target === "app" ? "app" : "iterm",
          );
          console.log(
            `[desk] ${message.target} ${message.sessionId}: ${result.ok ? "ok" : result.message}`,
          );
          reply({ t: "desk.opened", requestId: message.requestId, ...result });
          break;
        }
        // A conversation not started yet: open it in the project the phone is
        // in, which must be one this daemon published (as for session.start).
        if (!message.sessionId && message.cwd && message.providerId) {
          const project = await daemon.knownProject(message.providerId, message.cwd);
          if (!project) {
            reply({
              t: "desk.opened",
              requestId: message.requestId,
              ok: false,
              message: "Choose a project first, then open it on the computer.",
            });
            break;
          }
          // The iTerm id stays in the daemon; a new chat has no conversation to
          // file a window under yet, so it is not offered for closing.
          const { itermSessionId: _untracked, ...result } =
            message.target === "native" || message.target === "app"
              ? await daemon.openNativeNew(
                  message.providerId,
                  project,
                  message.target === "app" ? "app" : "iterm",
                )
              : await daemon.desk.open({ cwd: project, providerId: message.providerId });
          void _untracked;
          console.log(
            `[desk] new ${message.target ?? "chat"} in ${project}: ${result.ok ? "ok" : result.message}`,
          );
          reply({ t: "desk.opened", requestId: message.requestId, ...result });
          break;
        }
        const cwd = message.sessionId ? daemon.sessionCwd(message.sessionId) : undefined;
        if (message.sessionId && !cwd) {
          reply({
            t: "desk.opened",
            requestId: message.requestId,
            ok: false,
            message: "That conversation isn't open on the computer. Send it a message first.",
          });
          break;
        }
        const { itermSessionId, ...result } = await daemon.desk.open({
          sessionId: message.sessionId,
          cwd,
        });
        // Remembered so the phone can close this window later.
        if (result.ok && itermSessionId && message.sessionId)
          daemon.trackChatWindow(message.sessionId, itermSessionId);
        console.log(
          `[desk] open ${message.sessionId ?? "all"}: ${result.ok ? `ok (${result.app ?? "?"})` : result.message}`,
        );
        reply({ t: "desk.opened", requestId: message.requestId, ...result });
        break;
      }

      case "desk.close": {
        // Replied to the asking device; every client learns the window went
        // through the re-announced `desk.windows`.
        const result = await daemon.closeDesk({
          sessionId: message.sessionId,
          agentSessionId: message.agentSessionId,
        });
        console.log(
          `[desk] close ${message.sessionId ?? message.agentSessionId ?? "?"}: ${result.ok ? "ok" : result.message}`,
        );
        reply({
          t: "desk.closed",
          requestId: message.requestId,
          ok: result.ok,
          ...(result.message && { message: result.message }),
        });
        break;
      }

      case "desk.handoff": {
        // From the laptop (`pew2 handoff`, which OG Coder's `/phone` runs), and
        // replied to it alone; the phones hear `session.handoff`. The folder is
        // the agent's own record for the chat, never just the one named.
        const folder = await daemon.handoffCwd(
          message.providerId,
          message.agentSessionId,
          message.cwd,
        );
        const result = folder
          ? await daemon.handoff({
              providerId: message.providerId,
              agentSessionId: message.agentSessionId,
              cwd: folder,
              ...(message.pid !== undefined && { pid: message.pid }),
            })
          : {
              ok: false,
              message:
                "pew2 can't find that chat in this folder. Send it a message first, then try again.",
            };
        if (!folder)
          console.log(`[handoff] ${message.agentSessionId}: not found in the folder named`);
        reply({
          t: "desk.handedOff",
          requestId: message.requestId,
          ok: result.ok,
          message: result.message,
        });
        break;
      }

      case "desk.capture": {
        // Replied to the asking device only. The picture is never logged and
        // never broadcast: it is for the phone that asked, to attach or not.
        const result = await daemon.desk.capture();
        console.log(
          `[desk] screenshot: ${result.ok ? `ok (${Math.round(((result.data?.length ?? 0) * 3) / 4 / 1024)} KB)` : result.message}`,
        );
        reply({ t: "desk.captured", requestId: message.requestId, ...result });
        break;
      }

      case "session.cancel": {
        await daemon.cancel(message.sessionId);
        break;
      }

      // Nothing is replied. The close is announced through `providers`, whose
      // `activeSessions` every client already watches — so a second phone
      // looking at the same conversation learns it has to resume, rather than
      // only the device that asked.
      case "session.close": {
        await daemon.close(message.sessionId);
        break;
      }

      // No session yet: the empty state is a real place to choose from, and a
      // conversation does not exist until the first prompt is sent. Record the
      // choice so the session this prompt creates opens with it already set,
      // instead of the change being dropped on the floor.
      case "provider.enable": {
        await daemon.setProviderEnabled(message.providerId, message.enabled);
        break;
      }

      case "provider.config": {
        await daemon.rememberConfigOption(message.providerId, message.configId, message.value);
        break;
      }

      case "session.config": {
        broadcast({
          t: "session.config",
          sessionId: message.sessionId,
          configOptions: await daemon.setConfigOption(
            message.sessionId,
            message.configId,
            message.value,
          ),
        });
        break;
      }

      case "image.fetch": {
        // Only this machine can read the path the agent named. Replied to the
        // asking client rather than broadcast: it is bytes for one viewport,
        // and it never enters the session log that every client replays.
        const uri = message.uri;
        const requestId = message.requestId;
        // The root comes from the session the daemon started, never from the
        // message: a client-supplied `cwd` would let a caller name its own
        // containment root and read anything on the machine.
        const root = (message.sessionId ? daemon.sessionCwd(message.sessionId) : undefined) ?? cwd;
        try {
          const image = await loadImage(uri, { cwd: root });
          reply({ t: "image", requestId, uri, ...image });
        } catch (error) {
          // A failure is part of the answer, not a transport error: the app
          // shows the reason in place of the picture instead of a blank frame.
          reply({ t: "image", requestId, uri, error: humanError(error) });
        }
        break;
      }

      case "workspace.status": {
        // The project the session is in, plus how dirty it is. Replied rather
        // than logged as a session event: it describes the machine right now,
        // so replaying it on every reconnect would only restate stale counts.
        //
        // The directory comes from the session (or the provider's last
        // project), never from the message: a client-supplied path would let a
        // caller probe any directory on this machine for its existence.
        //
        // One exception, and it is not really one: a path this daemon itself
        // announced as a project. The phone sends it back after the user picks
        // that project, so the composer can name where the next prompt will
        // land before a session exists. Nothing is learned by asking about a
        // directory the answer already listed.
        const chosen =
          message.providerId && message.cwd
            ? await daemon.knownProject(message.providerId, message.cwd)
            : undefined;
        const root =
          (message.sessionId ? daemon.sessionCwd(message.sessionId) : undefined) ??
          chosen ??
          (message.providerId ? await daemon.lastWorkspace(message.providerId) : undefined) ??
          cwd;
        reply({
          t: "workspace",
          // Echoed so a client can drop an answer for a conversation it has
          // already navigated away from.
          sessionId: message.sessionId,
          ...(await workspaceStatus(root)),
        });
        break;
      }

      case "preview.list": {
        // What is listening on this machine, plus how to reach it over the
        // LAN. Replied, not logged: it describes the machine now, and a replay
        // would restate servers long since stopped.
        reply({
          t: "preview.servers",
          sessionId: message.sessionId,
          lanHosts: lanAddresses(),
          // Only what serves a page; the snapshot below still accepts any
          // listener but pew2's own, so a page that answers slowly can be shot.
          servers: await previewSites(),
          // Offered only with ngrok installed; an older app ignores both.
          ...(tunnels.available() ? { tunnel: true, tunnels: tunnels.list() } : {}),
        });
        break;
      }

      case "preview.tunnel": {
        // Same port rule as the snapshot: re-checked against what is listening
        // now, and the gate only ever forwards to 127.0.0.1. Closing on its own
        // (idle, ngrok gone) is broadcast, so every paired device drops the link.
        const { requestId, port } = message;
        if (message.action === "close") {
          reply({ t: "preview.tunnel.state", requestId, ...tunnels.close(port) });
          break;
        }
        try {
          const info = await tunnels.open(port, await previewablePorts(), (update) =>
            broadcast({ t: "preview.tunnel.state", ...update }),
          );
          reply({ t: "preview.tunnel.state", requestId, ...info });
        } catch (error) {
          reply({
            t: "preview.tunnel.state",
            requestId,
            port,
            status: "error",
            message: humanError(error),
          });
        }
        break;
      }

      case "preview.snapshot": {
        // Rendered from a port, never a URL, and the port is re-checked
        // against what is listening *now* rather than what was announced: a
        // stale list would let a request name whatever took the port since.
        // Same reply shape as `image.fetch`, for the same reason it is a reply.
        const uri = `http://127.0.0.1:${message.port}${message.path ?? "/"}`;
        try {
          const image = await snapshot({
            port: message.port,
            path: message.path,
            width: message.width,
            listening: await previewablePorts(),
          });
          reply({ t: "image", requestId: message.requestId, uri, ...image });
        } catch (error) {
          reply({ t: "image", requestId: message.requestId, uri, error: humanError(error) });
        }
        break;
      }

      case "workspaces": {
        // The counterpart to `workspace` above, and the one place a client-named
        // path *is* honoured. That case refuses them because answering "does
        // this exist" for an arbitrary string is a filesystem oracle; here the
        // user is deliberately browsing, so the protection is different in kind:
        // every path is resolved through symlinks and must land inside
        // `browsableRoots()`, and anything else comes back as one flat
        // `refused` rather than a reason that would leak what is there.
        //
        // Without this an agent with no history cannot be started at all: its
        // project list is folded from its own past sessions, so a newly
        // installed agent offers nothing to pick.
        if (!message.path) {
          // Opening view: the good guesses. Walking down from home on a
          // touchscreen is the thing this exists to avoid.
          // Only the folders the user has added (GG Coder's list and pew2's own),
          // so opening this never reaches into folders macOS guards.
          const suggestions = await discoverRepos({
            roots: await suggestionRoots(await readKnownProjects()),
          });
          // Recorded so that choosing one is recognised. A browsed directory has
          // no sessions yet, so it is not a "known project", and without this the
          // composer would name the agent's previous project while working in
          // this one.
          daemon.rememberOfferedWorkspaces(suggestions.map((entry) => entry.path));
          reply({
            t: "workspaces",
            requestId: message.requestId,
            entries: suggestions,
            refused: false,
          });
          break;
        }

        const listing = await listDirectory(message.path, { files: message.files === true });
        if (listing) {
          // The listed directory itself is offerable too: it is where "start
          // here" acts once the user has navigated into it. Files never are:
          // they are goal context, not somewhere to work.
          daemon.rememberOfferedWorkspaces([
            listing.path,
            ...listing.entries.filter((entry) => entry.kind !== "file").map((entry) => entry.path),
          ]);
        }
        reply({
          t: "workspaces",
          requestId: message.requestId,
          path: listing?.path,
          parent: listing?.parent,
          entries: listing?.entries ?? [],
          refused: listing === undefined,
        });
        break;
      }

      case "session.permission": {
        daemon.answerPermission(message.sessionId, message.requestId, message.optionId);
        break;
      }

      case "session.queue.cancel": {
        // The resulting `session.queue` broadcast is the answer.
        await daemon.cancelQueued(message.sessionId, message.id);
        break;
      }

      case "session.ask": {
        // A GG Coder app window: its own question card, over its control API.
        if (daemon.isAppWindow(message.sessionId)) {
          const { sessionId, requestId, result } = message;
          const answered = await daemon.answerAppAsk(sessionId, requestId, result);
          if (!answered.ok)
            reply({ t: "error", code: "ask", message: answered.message, sessionId });
          break;
        }
        daemon.answerAsk(message.sessionId, message.requestId, message.result);
        break;
      }

      case "plan.decide": {
        // A GG Coder app window: its own Accept / Feedback / Reject, over its control API.
        if (daemon.isAppWindow(message.sessionId)) {
          const { sessionId, action, feedback, generation } = message;
          const result = await daemon.decideAppPlan(sessionId, action, generation, feedback);
          if (!result.ok) reply({ t: "error", code: "plan", message: result.message, sessionId });
          break;
        }
        if (daemon.sessionProvider(message.sessionId) === GG_GOALS_ID) {
          reply({
            t: "error",
            code: "unsupported",
            message: "Plans are for GG Coder conversations.",
          });
          break;
        }
        // A turn on the normal prompt path, so busy/idle/queue rules hold.
        const { sessionId, action, feedback, generation } = message;
        runTurn(
          ctx,
          sessionId,
          daemon.prompt(sessionId, "", [], {
            planDecision: { action, generation, ...(feedback !== undefined ? { feedback } : {}) },
          }),
        );
        break;
      }

      case "autopilot.set": {
        // The agent's `_gg/autopilot_state` broadcast is the answer.
        await daemon.setAutopilot(message.sessionId, message.enabled);
        break;
      }

      case "checklist": {
        try {
          const result = await daemon.checklist(message.sessionId);
          reply({
            t: "checklist",
            requestId: message.requestId,
            sessionId: message.sessionId,
            ...result,
          });
        } catch (error) {
          reply({
            t: "checklist",
            requestId: message.requestId,
            sessionId: message.sessionId,
            error: humanError(error),
          });
        }
        break;
      }

      case "goals": {
        // A missing or too-old GG Coder is an answer, not a failure.
        try {
          reply({ t: "goals", requestId: message.requestId, goals: await daemon.listGoals() });
        } catch (error) {
          reply({ t: "goals", requestId: message.requestId, goals: [], error: humanError(error) });
        }
        break;
      }

      case "goal.create": {
        try {
          // Files picked on the phone become files on this computer first,
          // and join the context by path like anything chosen here.
          const filePaths = await storeGoalFiles(message.files ?? []);
          const goal = await daemon.createGoal({
            name: message.name,
            goal: message.goal,
            context: [...message.context, ...filePaths],
            instructions: message.instructions,
          });
          reply({
            t: "goal.result",
            requestId: message.requestId,
            ok: true,
            goal,
            files: filePaths.length,
          });
          await broadcastGoals(ctx);
        } catch (error) {
          reply({
            t: "goal.result",
            requestId: message.requestId,
            ok: false,
            error: humanError(error),
          });
        }
        break;
      }

      case "goal.action": {
        try {
          const goal =
            message.action === "resume"
              ? await resumeGoal(ctx, message.goalId)
              : await daemon.goalAction(message.goalId, message.action, {
                  context: message.context,
                  instructions: message.instructions,
                  model: message.model,
                });
          reply({
            t: "goal.result",
            requestId: message.requestId,
            ok: true,
            ...(goal ? { goal } : {}),
          });
          await broadcastGoals(ctx);
        } catch (error) {
          reply({
            t: "goal.result",
            requestId: message.requestId,
            ok: false,
            error: humanError(error),
          });
        }
        break;
      }

      // ── Voice. Old apps never send these, so nothing changes for them. ──
      case "voice.status": {
        reply(await daemon.voice.status(message.requestId));
        break;
      }

      case "voice.login": {
        try {
          reply(await daemon.voice.loginAction(message.action, message.requestId));
        } catch (error) {
          reply({
            ...(await daemon.voice.status(message.requestId)),
            available: false,
            reason: humanError(error),
          });
        }
        break;
      }

      case "voice.prefs": {
        // Answered by the `voice.status` broadcast `setPrefs` sends.
        await daemon.voice.setPrefs(message.prefs);
        break;
      }

      case "voice.forget": {
        await daemon.voice.forgetThreads();
        console.log("[voice] call history forgotten");
        break;
      }

      case "voice.session": {
        const projects = recentProjects(await reachableChats(daemon), REACH_PROJECTS);
        // Called from a chat with nothing sent yet: no session exists, so the
        // project and agent on screen are the only clue to where they are.
        const statuses = daemon.voiceStatuses();
        const inSession =
          message.sessionId && statuses.some((status) => status.sessionId === message.sessionId);
        const known =
          !inSession && message.cwd
            ? await daemon.knownProject(message.providerId ?? "", message.cwd)
            : undefined;
        const folder = folderName(known);
        const agentName = message.providerId ? daemon.providerName(message.providerId) : undefined;
        const place = folder ? { folder, ...(agentName ? { agentName } : {}) } : undefined;
        reply(
          await daemon.voice.openSession(
            message.requestId,
            message.focus,
            statuses,
            message.sessionId,
            projects,
            place,
            message.engines,
          ),
        );
        break;
      }

      case "voice.offer": {
        // A GPT-Live call: the daemon creates the session from the phone's
        // offer and runs the backend's tools itself (`voice/live.ts`).
        const callId = message.callId;
        const answer = await daemon.voice.liveOffer(
          callId,
          message.sdp,
          (toolCallId, name, args) => runCallTool(ctx, callId, toolCallId, name, args),
          () => ctx.broadcast({ t: "voice.hangup", callId }),
        );
        reply({ t: "voice.answer", requestId: message.requestId, callId, ...answer });
        break;
      }

      case "voice.typed": {
        daemon.voice.liveTyped(message.callId, message.text, message.context === true);
        break;
      }

      case "voice.tool": {
        const result = await runCallTool(
          ctx,
          message.callId,
          message.toolCallId,
          message.name,
          message.arguments,
        );
        reply({
          t: "voice.tool",
          requestId: message.requestId,
          callId: message.callId,
          toolCallId: message.toolCallId,
          ...result,
        });
        break;
      }

      case "voice.end": {
        // The transcript is never written anywhere: its closing lines are held
        // in memory for the next call's briefing (`voice/memory.ts`).
        daemon.voice.endCall(message.callId, message.reason, message.transcript);
        break;
      }

      case "voice.arm": {
        // Answered by the `voice.status` broadcast `arm` sends. An unknown or
        // closed session is accepted and simply never rings.
        daemon.voice.arm(message.sessionId, message.on);
        break;
      }

      default:
        // Reached only by a sealed envelope, which is a transport concern and has
        // already been opened long before anything arrives here. A type this
        // daemon has never heard of — an app newer than it — is answered at the
        // schema above, where "you are out of date" can be said as its own code
        // rather than as `command_failed`, which the client puts in a transcript.
        reply(errorMessage("unknown_message", `Unknown message type '${message.t}'`));
        return;
    }
  } catch (error) {
    reply(errorMessage("command_failed", error));
  }
}

/**
 * Run a turn (and whatever is queued behind it) and announce when the session
 * is idle again. A message that was only queued announces nothing: the turn it
 * is waiting on will.
 */
function runTurn(ctx: HandlerContext, sessionId: string, turn: Promise<PromptOutcome>) {
  const { daemon, reply, broadcast } = ctx;
  const idle = (end: { outcome?: "failed" | "cancelled"; reason?: string } = {}) => {
    // Tell every client the turn is over, so they can stop showing a working
    // indicator. Broadcast, not reply: other devices watching this session
    // need it too. Carries the project and agent so a client can announce a
    // session it is not showing, and how it ended so that announcement does
    // not call a crash "finished".
    broadcast({ t: "session.idle", sessionId, ...daemon.sessionOrigin(sessionId), ...end });
    // Someone pressed stop: they know, and a banner saying so is noise.
    if (end.outcome === "cancelled") return;
    // And again, out of band, to phones whose sockets are asleep. Sent
    // unconditionally: whether an app is really watching is only knowable on
    // the device, which applies the same rule to its local banner.
    if (end.outcome === "failed") daemon.notifyPhones(sessionId, "failed", end.reason);
    else daemon.notifyPhones(sessionId, "finished");
  };
  // Deliberately not awaited by the caller: a turn can run for minutes, and the
  // client is driven by streamed events rather than this reply.
  turn.then(
    (outcome) => {
      if (outcome !== "queued") daemon.noteTurnEnd(sessionId);
      if (outcome === "cancelled") idle({ outcome: "cancelled" });
      else if (outcome !== "queued") idle();
    },
    (error) => {
      const failure = errorMessage("prompt_failed", error);
      // Kept for Pew: a usage limit reads as a failed turn, not as words.
      daemon.noteTurnEnd(sessionId, failure.message);
      reply(failure);
      idle({ outcome: "failed", reason: failure.message });
    },
  );
}

/** The daemon's ordinary methods, as the voice tools call them. */
/**
 * One tool call of a call, once per id, with its line on the call's record.
 * The realtime engine's app sends these as `voice.tool`; the GPT-Live engine
 * runs them from the sideband. Opening or starting a chat spawns an agent, so
 * it is the one slow tool; it runs well inside the app's 30 s tool timeout.
 */
async function runCallTool(
  ctx: HandlerContext,
  callId: string,
  toolCallId: string,
  name: string,
  args: string,
): Promise<{ output: string; hangUp?: boolean }> {
  const { daemon } = ctx;
  let first = false;
  const result = !daemon.voice.knowsCall(callId)
    ? {
        output: JSON.stringify({ ok: false, error: "unknown call", say: "This call has ended." }),
        hangUp: true,
      }
    : await daemon.voice.runOnce(callId, toolCallId, async () => {
        first = true;
        return CHAT_TOOLS.has(name)
          ? runChatTool(name, args, chatPort(ctx, callId))
          : name === "set_model" || name === "list_models"
            ? runModelTool(args, voicePort(ctx, callId), name === "list_models")
            : runVoiceTool(name, args, voicePort(ctx, callId));
      });
  if (first) {
    const named = (sessionId: string) => daemon.voiceStatuses(sessionId)[0]?.folder;
    const said = actionTarget(name, args, result.output);
    const target = said ? (resolveSession(said, daemon.voiceStatuses()) ?? said) : undefined;
    daemon.voice.noteAction(callId, actionLine(name, args, result.output, named), target);
  }
  return result;
}

function voicePort(ctx: HandlerContext, callId: string): VoicePort {
  const { daemon } = ctx;
  return {
    items: () => daemon.voice.inbox,
    permissionOptions: (sessionId, requestId) =>
      daemon.voicePermissionOptions(sessionId, requestId),
    askQuestions: (sessionId, requestId) => daemon.voiceAskQuestions(sessionId, requestId),
    answerPermission: (sessionId, requestId, optionId) =>
      daemon.answerPermission(sessionId, requestId, optionId),
    answerAsk: (sessionId, requestId, result) => daemon.answerAsk(sessionId, requestId, result),
    decidePlan: (sessionId, action, generation, feedback) => {
      // The same turn `plan.decide` runs, so busy/idle/queue rules hold.
      runTurn(
        ctx,
        sessionId,
        daemon.prompt(sessionId, "", [], {
          planDecision: { action, generation, ...(feedback !== undefined ? { feedback } : {}) },
        }),
      );
    },
    tellAgent: (sessionId, text) => {
      const working = daemon.isWorking(sessionId);
      if (working === undefined) return { ok: false };
      // Exactly `session.prompt`: runs now, or queues behind the running turn.
      runTurn(ctx, sessionId, daemon.prompt(sessionId, text, undefined));
      return { ok: true, queued: working };
    },
    statuses: (sessionId) => daemon.voiceStatuses(sessionId),
    callMeBack: (minutes) => daemon.voice.callMeBack(minutes, callId),
    callWhenDone: (sessionId, folder) => daemon.voice.callWhenDone(sessionId, folder, callId),
    cancelCallback: () => daemon.voice.cancelCallback(callId),
    defaultSession: () => {
      const open = new Set(daemon.voiceStatuses().map((status) => status.sessionId));
      const last = daemon.voice.lastTouched(callId);
      if (last && open.has(last)) return last;
      const context = daemon.voice.callContext(callId);
      return context && open.has(context) ? context : undefined;
    },
    setRing: (sessionId, on) => {
      daemon.voice.arm(sessionId, on);
      return { ringing: daemon.voice.currentPrefs.mode === "onthego" };
    },
    mark: (sessionId, line) => daemon.voice.markBoard(callId, sessionId, line),
    models: (sessionId) => daemon.voiceModels(sessionId),
    setModel: async (sessionId, value) => {
      const configOptions = await daemon.setConfigOption(sessionId, "model", value);
      // The phone's pills follow, as they do for a tap on another phone.
      ctx.broadcast({ t: "session.config", sessionId, configOptions });
    },
  };
}

/** What `open_chat` / `start_chat` need: the same open and start paths the app's taps take. */
function chatPort(ctx: HandlerContext, callId: string): ChatPort {
  const { daemon } = ctx;
  const port = voicePort(ctx, callId);
  return {
    chats: () => reachableChats(daemon),
    projects: () => daemon.voiceProjects(),
    agents: () => daemon.voiceAgents(),
    contextProvider: () => {
      const context = daemon.voice.callContext(callId);
      return context ? daemon.sessionProvider(context) : undefined;
    },
    resume: async (chat) => {
      const workspace = await daemon.acceptVoiceProject(
        (await daemon.agentSessionCwd(chat.providerId, chat.agentSessionId)) ?? chat.cwd,
      );
      const opened = openResumed(ctx, chat.providerId, chat.agentSessionId, workspace);
      await opened.ready;
      if (opened.ok()) daemon.voice.bindCall(callId, opened.sessionId);
      return opened.ok() ? opened.sessionId : undefined;
    },
    start: async (providerId, cwd) => {
      const workspace = await daemon.acceptVoiceProject(cwd);
      const { sessionId } = await openStarted(ctx, providerId, workspace);
      daemon.voice.sessionStarted(sessionId);
      // A call from a new, empty chat carries on in the chat it started.
      daemon.voice.bindCall(callId, sessionId);
      return sessionId;
    },
    tellAgent: (sessionId, text) => port.tellAgent(sessionId, text),
    statuses: (sessionId) => port.statuses(sessionId),
    mark: (sessionId, line) => port.mark?.(sessionId, line),
    setModel: async (sessionId, said) => {
      const menu = daemon.voiceModels(sessionId);
      const pick = menu ? matchModel(said, menu.options) : undefined;
      if (pick?.kind !== "found") return undefined;
      await port.setModel!(sessionId, pick.model.value);
      return pick.model.name ?? pick.model.value;
    },
  };
}

/**
 * Start GG Goals' kickoff turn on a session that just opened on a goal still
 * needing one. No user message is logged for it: nobody typed anything.
 */
function kickoffIfNeeded(ctx: HandlerContext, sessionId: string): boolean {
  if (!ctx.daemon.claimKickoff(sessionId)) return false;
  runTurn(ctx, sessionId, ctx.daemon.prompt(sessionId, "", [], { goalTurn: "kickoff" }));
  return true;
}

/** Open a new session and introduce it to every client. */
async function openStarted(
  ctx: HandlerContext,
  providerId: string,
  workspace: string,
  requestId?: string,
): Promise<{ sessionId: string; kickedOff: boolean }> {
  const { daemon, broadcast } = ctx;
  const sessionId = await daemon.startSession(providerId, workspace);
  broadcast({
    t: "session.started",
    sessionId,
    providerId,
    // The project the session was actually started in, which is not
    // always the one asked for: a request naming no project opens in the
    // agent's last workspace above. Sending the resolved value means a
    // client files the row where the work is really happening, and a
    // second device — which never saw the request — can file it at all.
    cwd: workspace,
    // Echoed so a client can tell its own session from one another device
    // started. Without it, every client adopts every new session.
    requestId,
    // Models and thinking levels come from the agent itself, so a newly
    // connected app brings its own without any mapping here.
    configOptions: daemon.configOptions(sessionId),
    // The agent's own id for this conversation. Clients merge the agent's
    // stored history into the same list, and without this the next probe
    // lists this very session again as a stub — reopening that copy is
    // what threw away the model just picked.
    agentSessionId: daemon.agentSessionId(sessionId),
  });
  // Agents can emit updates during `session/new` itself; those were held
  // back so no event ever precedes the session it belongs to.
  daemon.markLive(sessionId);
  return { sessionId, kickedOff: kickoffIfNeeded(ctx, sessionId) };
}

/**
 * Reopen one of the agent's stored conversations: announce at once, stream
 * the history, and settle once the agent is attached.
 */
function openResumed(
  ctx: HandlerContext,
  providerId: string,
  agentSessionId: string,
  workspace: string,
): { sessionId: string; ready: Promise<boolean>; ok: () => boolean } {
  const { daemon, broadcast } = ctx;
  const message = { providerId, agentSessionId };
  let ok = false;
  const pending = daemon.beginResumeSession(providerId, agentSessionId, workspace);
  broadcast({
    t: "session.started",
    sessionId: pending.sessionId,
    providerId: message.providerId,
    configOptions: [],
    resumed: true,
    // Where this conversation lives, resolved here because only this
    // machine can resolve it. Clients file sessions by project and hide
    // the ones they cannot place, so a session announced without it is
    // one the drawer will not show under a selected project.
    cwd: workspace,
    // Clients list the agent's copy as a stub; this is what lets them
    // replace it with the live session instead of showing it twice.
    agentSessionId: message.agentSessionId,
  });
  // History can now stream without racing ahead of session.started.
  daemon.markStreaming(pending.sessionId);
  // Resolves whether a kickoff turn was started; never rejects (the failure
  // is broadcast as `resume_failed`).
  const opened = pending.ready.then(
    () => {
      ok = true;
      broadcast({
        t: "session.config",
        sessionId: pending.sessionId,
        providerId: message.providerId,
        configOptions: daemon.configOptions(pending.sessionId),
      });
      daemon.finishStreaming(pending.sessionId);
      // After the history and selectors, so the kickoff's output follows them.
      return kickoffIfNeeded(ctx, pending.sessionId);
    },
    (error: unknown) => {
      broadcast({
        ...errorMessage("resume_failed", error),
        sessionId: pending.sessionId,
      });
      daemon.finishStreaming(pending.sessionId);
      return false;
    },
  );
  return { sessionId: pending.sessionId, ready: opened, ok: () => ok };
}

/** Every client's goal list moves after a change. Best effort. */
async function broadcastGoals(ctx: HandlerContext) {
  try {
    ctx.broadcast({ t: "goals", goals: await ctx.daemon.listGoals() });
  } catch {
    // The reply already said what happened; a failed refresh changes nothing.
  }
}

/**
 * `resume` on a goal: lift the pause and carry on, as a `goalTurn: "resume"`
 * turn on the goal's open session — opening one first through the ordinary
 * start/resume flows when none is.
 */
async function resumeGoal(ctx: HandlerContext, goalId: string): Promise<wire.GoalSummary> {
  const { daemon } = ctx;
  const goal = await daemon.findGoal(goalId);
  let sessionId = goal.sessionId;
  if (!sessionId) {
    // The folder is a known project: listing the goal published it.
    const opened = goal.agentSessionId
      ? openResumed(ctx, GG_GOALS_ID, goal.agentSessionId, goal.path)
      : await openStarted(ctx, GG_GOALS_ID, goal.path);
    const kickedOff = "ready" in opened ? await opened.ready : opened.kickedOff;
    sessionId = opened.sessionId;
    // Its kickoff turn is already carrying it on.
    if (kickedOff) return daemon.findGoal(goalId);
    if (!daemon.sessionCwd(sessionId)) throw new Error("Could not open the goal.");
  }
  runTurn(ctx, sessionId, daemon.prompt(sessionId, "", [], { goalTurn: "resume" }));
  return daemon.findGoal(goalId);
}
