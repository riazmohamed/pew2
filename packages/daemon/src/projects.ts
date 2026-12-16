/**
 * Folding an agent's stored sessions into the projects they were held in.
 *
 * The drawer's history is capped at the newest `SESSION_HISTORY_LIMIT`
 * conversations, which is a recent-work list and emphatically not a list of
 * projects: a fortnight spent in one repo hides every other one the agent
 * knows. So this runs over the *whole* `session/list` answer, before that cap,
 * and is the only complete picture of what a user can pick from.
 *
 * Pure and ACP-free so the grouping rules are directly testable.
 */
import { tmpdir } from "node:os";
import { isAutopilotTaskTitle, isScratchPath, isWhatsAppJobTitle } from "@pew2/protocol";
import { folderName } from "./workspace.js";

/**
 * Whether a conversation was held in a temporary folder: a background job's
 * scratch space, not a project anybody chose. The shared rule
 * (`isScratchPath`, which the app applies too) plus this process's own
 * `os.tmpdir()`, which only the daemon can see.
 */
export function inScratchFolder(cwd: string | undefined, tempRoot: string = tmpdir()): boolean {
  if (isScratchPath(cwd)) return true;
  if (!cwd?.trim()) return false;
  const path = cwd.replace(/\\/g, "/");
  const temp = tempRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  // A root of "/" or "" would match everything; only a real folder counts.
  if (temp.length <= 1) return false;
  return [temp, `/private${temp}`].some((root) => path === root || path.startsWith(`${root}/`));
}

/**
 * Work the phone lists under its own headings rather than as recent chats:
 * background jobs in temp folders, and Teams Autopilot's task sessions.
 */
export function isBackgroundSession(session: { cwd?: string; title?: string }): boolean {
  return isJobSession(session) || isAutopilotTaskTitle(session.title);
}

/** A WhatsApp assistant job: its temp folder, or (once that is gone) its opening words. */
function isJobSession(session: { cwd?: string; title?: string }): boolean {
  return inScratchFolder(session.cwd) || isWhatsAppJobTitle(session.title);
}

/**
 * The `background` list: the newest `limit` of each kind, so a busy day of
 * one never pushes the other off the phone. Newest first.
 */
export function backgroundSessions<T extends { cwd: string; title?: string; updatedAt?: string }>(
  sessions: readonly T[],
  limit: number,
): T[] {
  const newestFirst = [...sessions].sort((a, b) =>
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );
  const scratch = newestFirst.filter((s) => isJobSession(s)).slice(0, limit);
  const tasks = newestFirst
    .filter((s) => !isJobSession(s) && isAutopilotTaskTitle(s.title))
    .slice(0, limit);
  return [...scratch, ...tasks].sort((a, b) =>
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );
}

interface SessionLike {
  cwd: string;
  updatedAt?: string;
}

export interface AgentProject {
  path: string;
  name: string;
  sessions: number;
  updatedAt?: string;
}

/**
 * Distinct projects, most recently used first.
 *
 * Ordered by last activity rather than name: the answer to "which project" is
 * nearly always one of the last few, and a phone shows about six rows before
 * scrolling. Undated agents keep their list order, which is already newest
 * first by the time this is called.
 */
export function foldProjects(sessions: readonly SessionLike[]): AgentProject[] {
  const byPath = new Map<string, AgentProject>();

  for (const session of sessions) {
    // Used exactly as reported, never trimmed: this string is the identity a
    // client sends back to list the project, and it is matched against
    // `session.cwd` verbatim. A tidied copy would simply never match.
    const path = session.cwd;
    // A session with no project cannot be filtered to one, and a row reading
    // "/" is not a project anybody chose.
    if (!path?.trim()) continue;
    const name = folderName(path);
    if (!name) continue;

    const existing = byPath.get(path);
    if (!existing) {
      byPath.set(path, { path, name, sessions: 1, updatedAt: session.updatedAt });
      continue;
    }
    existing.sessions += 1;
    // Keep the newest stamp: the list arrives newest first, but an agent that
    // dates nothing leaves gaps, and a later row may be the only dated one.
    if (session.updatedAt && (!existing.updatedAt || session.updatedAt > existing.updatedAt)) {
      existing.updatedAt = session.updatedAt;
    }
  }

  // Undated projects fall to the end — there is nothing to rank them by — but
  // the sort is stable, so among themselves they keep the order the agent
  // listed them in, which is already newest first.
  return [...byPath.values()].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/** The agent's own conversations in one project, newest first. */
export function sessionsInProject<T extends SessionLike>(
  sessions: readonly T[],
  cwd: string,
  limit: number,
): T[] {
  return sessions.filter((session) => session.cwd === cwd).slice(0, limit);
}

/**
 * The capped recent list, with one row guaranteed per project.
 *
 * A flat "newest N" cap is a recent-work window only while the user works in
 * one or two repos: with twenty-eight projects sharing thirty rows, a repo
 * nobody touched for a week has no row at all, and its conversations read as
 * lost rather than as old. So the first pass takes the newest conversation of
 * every project, oldest projects last, and the second pass spends whatever is
 * left on the newest conversations overall. A quiet repo keeps exactly one
 * visible row however busy everything else is; a busy repo keeps as many as
 * its share of the remainder.
 *
 * The result is sorted newest first regardless of which pass picked a row, so
 * the drawer reads as a timeline rather than as a round-robin. Sessions with
 * no project share one anonymous group: an unplaced conversation is still one
 * the user started, and hiding all of them to save a single slot would trade a
 * row for a disappearance.
 */
export function stratifiedSessions<T extends SessionLike>(
  sessions: readonly T[],
  limit: number,
): T[] {
  if (limit <= 0) return [];
  const ordered = [...sessions].sort((a, b) =>
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );

  const picked: T[] = [];
  const taken = new Set<T>();
  const represented = new Set<string>();
  for (const session of ordered) {
    if (picked.length >= limit) break;
    const group = session.cwd?.trim() ? session.cwd : "";
    if (represented.has(group)) continue;
    represented.add(group);
    picked.push(session);
    taken.add(session);
  }
  for (const session of ordered) {
    if (picked.length >= limit) break;
    if (taken.has(session)) continue;
    picked.push(session);
  }

  return picked.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}
