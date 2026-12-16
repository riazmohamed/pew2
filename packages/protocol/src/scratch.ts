/**
 * Whether a conversation's folder is a temporary one: a background job's
 * scratch space, not a project anybody chose.
 *
 * Other programs drive the same agents headless and save into the same
 * history. The Rinaztec Assistant (WhatsApp) runs ogcoder in a fresh
 * `$TMPDIR/.tmpXXXXXX` per job, so every chat summary and promise check
 * became a conversation of its own ("You help the operator (Riaz…"), and a
 * "project" of its own too, taking one of the drawer's guaranteed
 * per-project rows. On 16 Dec that was 195 of ~900 conversations in a
 * fortnight. Both halves apply this one rule: the daemon to keep them out of
 * the recent list and the project menu and send them apart as `background`,
 * the app to file them (including ones it saved before that field existed)
 * under their own "Autopilot chats" heading.
 *
 * Pure string matching, so it runs in the app as well. Only the per-user
 * temp folders the OS hands out, not `/tmp`: that is where the jobs go, and
 * `/tmp` is a place people (and tests) do point an agent at on purpose. The
 * daemon also checks its own `os.tmpdir()`, which this cannot see.
 */
export function isScratchPath(cwd: string | undefined): boolean {
  if (!cwd?.trim()) return false;
  const path = cwd.replace(/\\/g, "/");
  // macOS per-user temp, whatever TMPDIR any one process has.
  if (/^(\/private)?\/var\/folders\/[^/]+\/[^/]+\/T(\/|$)/.test(path)) return true;
  // Windows per-user temp.
  return /^[A-Za-z]:\/Users\/[^/]+\/AppData\/Local\/Temp(\/|$)/i.test(path);
}

/**
 * The WhatsApp assistant's jobs by their opening words, which every one of its
 * prompts starts with (`rinaztec_assistant` `runner/src/{tasks,assist,prompt}.rs`).
 *
 * The folder alone is not enough: reopening a job whose saved chat has gone
 * makes the daemon fall back to the agent's last workspace, and the row then
 * carries that project's path, so it walked back into the main list (16 Dec).
 */
const WHATSAPP_JOB_OPENINGS = [
  "You help the operator (Riaz",
  "You are drafting a WhatsApp reply on behalf of the operator",
  "You are the assistant for Riaz Mohamed's WhatsApp line",
];

export function isWhatsAppJobTitle(title: string | undefined): boolean {
  const t = (title ?? "").trimStart();
  return WHATSAPP_JOB_OPENINGS.some((opening) => t.startsWith(opening));
}
