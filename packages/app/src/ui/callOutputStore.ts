/** The "Call sound" setting (`callOutput.ts`): the default at once, then the stored choice. */
import { useSyncExternalStore } from "react";
import { parseCallOutput, type CallOutput } from "../callOutput";
import { loadCallOutput, saveCallOutput } from "../preferences";

let output: CallOutput = parseCallOutput(null);
let touched = false;
const listeners = new Set<() => void>();

function publish(next: CallOutput) {
  if (next === output) return;
  output = next;
  for (const listener of listeners) listener();
}

void loadCallOutput().then((raw) => {
  // A choice made before the store answered wins over what it says.
  if (!touched) publish(parseCallOutput(raw));
});

export function subscribeCallOutput(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCallOutput(): CallOutput {
  return output;
}

export function setCallOutput(next: CallOutput): void {
  touched = true;
  publish(next);
  void saveCallOutput(next);
}

export function useCallOutput(): CallOutput {
  return useSyncExternalStore(subscribeCallOutput, getCallOutput, getCallOutput);
}
