/**
 * Teams Autopilot's coding sessions, recognised by title.
 *
 * Autopilot types `/autopilot take <id>` into OG Coder, which titles the chat
 * with the expanded command ("## Command Template # Autopilot…"); the daemon
 * renames those "Autopilot: <task title>" (or "Autopilot task <id>" when the
 * task is gone). Each runs in its own worktree, so in the drawer every one was
 * a project of its own with a guaranteed row, and they crowded out the chats
 * a person had. Both halves use this rule to list them under their own
 * heading; the app needs the title form because rows it saved earlier carry
 * no other mark.
 */
export const AUTOPILOT_TEMPLATE_PREFIX = "## Command Template # Autopilot";

export function isAutopilotTaskTitle(title: string | undefined): boolean {
  const t = (title ?? "").trimStart();
  return (
    t.startsWith(AUTOPILOT_TEMPLATE_PREFIX) ||
    t.startsWith("Autopilot: ") ||
    /^Autopilot task \d{8}-\d{6}-[0-9a-f]{6}\b/.test(t)
  );
}
