/**
 * Work the drawer lists under its own closed headings instead of as recent
 * chats, because it is rarely opened on the phone:
 *
 * - **Autopilot tasks**: Teams Autopilot's coding sessions ("Autopilot: <task>"),
 *   one per worktree. Reviewed and merged at the desk, not read here.
 * - **WhatsApp jobs**: the WhatsApp assistant runs OG Coder once per job (a
 *   promise scan, a nudge, a summary), each in a fresh temp folder, and every
 *   one was saved as a conversation ("You help the operator (Riaz…").
 *
 * Mixed into the drawer they buried real work. Classified here, by folder and
 * title, not only from the daemon's `background` list: the app keeps the
 * history it merged, so rows saved before the daemon split them would
 * otherwise stay in the main list for good.
 *
 * Pure and Expo-free, for `bun test`.
 */
import { isAutopilotTaskTitle, isScratchPath, isWhatsAppJobTitle } from "@pew2/protocol";
import type { Session } from "./useDaemon";

export type ChatGroup = "autopilot" | "jobs";

export const CHAT_GROUPS: readonly { id: ChatGroup; label: string }[] = [
  { id: "autopilot", label: "Autopilot tasks" },
  { id: "jobs", label: "WhatsApp jobs" },
];

/** How many each heading lists when opened; the newest are the ones read. */
export const CHAT_GROUP_LIMIT = 30;

type Classified = Pick<Session, "cwd" | "title">;

/** Which heading a conversation belongs under, or undefined for the main list. */
export function chatGroup(session: Classified): ChatGroup | undefined {
  // By opening words too: a reopened job whose chat is gone is given the
  // agent's last workspace as its folder.
  if (isScratchPath(session.cwd) || isWhatsAppJobTitle(session.title)) return "jobs";
  if (isAutopilotTaskTitle(session.title)) return "autopilot";
  return undefined;
}

export function isBackgroundChat(session: Classified): boolean {
  return chatGroup(session) !== undefined;
}

/** The rest of the history: everything the main list shows. */
export function foregroundChats<T extends Classified>(sessions: readonly T[]): T[] {
  return sessions.filter((session) => !isBackgroundChat(session));
}

/** One agent's conversations under one heading, newest first, capped. */
export function groupedChatsForProvider<
  T extends Classified & Pick<Session, "providerId" | "startedAt">,
>(sessions: readonly T[], group: ChatGroup, providerId?: string): T[] {
  return sessions
    .filter(
      (session) =>
        (!providerId || session.providerId === providerId) && chatGroup(session) === group,
    )
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, CHAT_GROUP_LIMIT);
}

/**
 * Drops WhatsApp-job rows the daemon no longer lists.
 *
 * The app keeps every history row it ever merged, and a job's saved chat is
 * meant to go: the assistant now deletes it when the job ends, and the old
 * ones were cleared out on 16 Dec. A row whose chat is gone only answers
 * "Couldn't reopen it", so once a daemon that sends `background` has listed
 * this agent's jobs, any job row it left out is removed. Only job rows, only
 * this agent's, and never the conversation on screen. Same array when
 * nothing goes, so no re-render is queued.
 */
export function pruneGoneJobs<
  T extends Classified & Pick<Session, "id" | "providerId" | "agentSessionId">,
>(sessions: T[], providerId: string, listedIds: ReadonlySet<string>, activeId?: string): T[] {
  const kept = sessions.filter(
    (row) =>
      row.providerId !== providerId ||
      row.id === activeId ||
      chatGroup(row) !== "jobs" ||
      !row.agentSessionId ||
      listedIds.has(row.agentSessionId),
  );
  return kept.length === sessions.length ? sessions : kept;
}
