/**
 * A chat handed over from the laptop: what the phone was told, and what it
 * should do about it.
 *
 * A handoff is the one time the phone moves to a conversation it did not ask
 * for, and only because a person at the laptop pressed for exactly that (the
 * GG Coder app's phone button, OG Coder's `/phone`). It arrives two ways: a
 * `session.handoff` frame while the app is connected, and a banner when it is
 * not. Both name the conversation by the agent's own id, so a chat this phone
 * has never listed can still be opened.
 *
 * Pure, and free of Expo and React Native, so the rules are testable under
 * `bun test`. `ui/notifier.ts` and `Pew2Screen.tsx` bind them.
 */
import { agentSessionKey } from "./agentHistory";
import { matchesRestore, restoreTarget, type RestoreTarget } from "./restoreState";
import type { Session } from "./daemonTypes";

/** The conversation a handoff names. */
export interface Handoff {
  providerId: string;
  /** The agent's own id for the chat: what a reopen is addressed by. */
  agentSessionId: string;
  /** Where it lives. On the frame only: a banner never carries a path. */
  cwd?: string;
  /** The daemon's live session for it, when it holds one. */
  sessionId?: string;
}

/**
 * How long a handoff this app already acted on makes its banner redundant.
 * A push can trail the frame by a while on a sleepy connection; past this the
 * banner is news again (a second press at the laptop).
 */
export const HANDOFF_SEEN_MS = 60_000;

/** What `daemonReducer` and `replayFold` call a chat that has no title yet. */
export const UNTITLED = "New conversation";

const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/**
 * Read a handoff off a `session.handoff` frame or a banner's data, or
 * undefined when it is not one. Both come from outside this app, so every
 * field is checked rather than trusted: without the agent and the chat's id
 * there is nothing to open.
 */
export function handoffFrom(raw: unknown): Handoff | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const data = raw as Record<string, unknown>;
  const framed = data.t === "session.handoff";
  // A banner says so by its kind; a frame by its type. Anything else that
  // happens to carry these fields (a finished-turn banner) is not a handoff.
  if (!framed && data.kind !== "handoff") return undefined;
  const providerId = text(data.providerId);
  const agentSessionId = text(data.agentSessionId);
  if (!providerId || !agentSessionId) return undefined;
  const cwd = text(data.cwd);
  const sessionId = text(data.sessionId);
  return { providerId, agentSessionId, ...(cwd && { cwd }), ...(sessionId && { sessionId }) };
}

/** What the screen is showing, as far as a handoff needs to know. */
export interface HandoffView {
  sessions: readonly Session[];
  /** The live session on screen, if any. */
  sessionId?: string;
  /** The row on screen: a live session, or one being reopened. */
  viewing?: string;
  /** A reopen in flight, and whether its answer may still take the screen. */
  restoring?: RestoreTarget;
  awaitingResume: boolean;
}

/**
 * The conversation to reopen for a handoff, or undefined when the phone is
 * already on it and there is nothing to move.
 *
 * Always a reopen, never a row shown from memory. The daemon answers a reopen
 * with whatever now holds the chat (a linked GG Coder app window, a terminal
 * being watched, its own agent) replayed whole, and that is the only way the
 * transcript is complete: the row a handoff has just announced arrived with
 * no history, and the copy this phone last saw predates the laptop's work.
 */
export function handoffTarget(handoff: Handoff, view: HandoffView): RestoreTarget | undefined {
  const row = view.sessions.find(
    (entry) =>
      entry.providerId === handoff.providerId && entry.agentSessionId === handoff.agentSessionId,
  );
  // Live on screen already: the daemon re-announced it under the screen's
  // nose (`replacesScreen`), or the user got there first.
  if (row && view.sessionId === row.id && view.viewing === row.id) return undefined;
  // Being reopened right now, and that reopen still owns the screen.
  if (
    view.awaitingResume &&
    view.restoring &&
    view.restoring.id === view.viewing &&
    view.restoring.providerId === handoff.providerId &&
    matchesRestore(view.restoring, handoff)
  )
    return undefined;
  if (row) {
    const target = restoreTarget(row);
    // The frame's folder is the daemon's own record: it fills a row that has none.
    return target.cwd || !handoff.cwd ? target : { ...target, cwd: handoff.cwd };
  }
  return {
    id: agentSessionKey(handoff.providerId, handoff.agentSessionId),
    providerId: handoff.providerId,
    agentSessionId: handoff.agentSessionId,
    // The app's word for a chat with no title yet, and it has to be exactly
    // that: a reopened chat's row takes this title, and only this one is
    // replaced by the chat's first prompt once its history loads. A folder
    // name here stayed as the chat's title for good (seen on the OnePlus, 23 Dec).
    title: UNTITLED,
    ...(handoff.cwd && { cwd: handoff.cwd }),
  };
}

/**
 * The title a reopen shows in the header: the one it was opened under, unless
 * that is only the untitled word and the chat's history has since given its
 * row a real one. A reopen's own title otherwise wins for good, which is right
 * for a chat opened from the list and left a handed-over chat the phone had
 * never listed reading "New conversation" above its own messages (23 Dec).
 */
export function settledTitle(
  reopenedAs: string | undefined,
  rowTitle: string | undefined,
): string | undefined {
  return reopenedAs === UNTITLED && rowTitle && rowTitle !== UNTITLED ? rowTitle : reopenedAs;
}

/** Whether a handoff banner arriving now repeats one this app has just acted on. */
export function handoffAlreadySeen(
  seenAt: number | undefined,
  now: number,
  windowMs: number = HANDOFF_SEEN_MS,
): boolean {
  return seenAt !== undefined && now - seenAt < windowMs;
}
