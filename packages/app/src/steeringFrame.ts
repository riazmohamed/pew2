/**
 * GG Coder wraps a message sent while it is working in a note to the model.
 * The note is not what the user typed, so the thread shows the message alone.
 * Mirrors `STEERING_PREFIX` in gg-engine `core/steering.ts`.
 */
const STEERING_FRAME =
  "[The user added this while you were working — fold it into the current " +
  "task, adjusting or extending as needed. Don't drop your original work or " +
  "this.]";

export function stripSteeringFrame(text: string): string {
  return text.startsWith(STEERING_FRAME) ? text.slice(STEERING_FRAME.length).trimStart() : text;
}
