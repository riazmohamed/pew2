import { expect, test } from "bun:test";
import { isAutopilotTaskTitle } from "./autopilotTitle.js";

test("Autopilot's sessions are recognised in every form their title takes", () => {
  expect(isAutopilotTaskTitle("## Command Template # Autopilot, from the coding agent")).toBe(true);
  expect(isAutopilotTaskTitle("Autopilot: Xerox: finish set-up")).toBe(true);
  expect(isAutopilotTaskTitle("Autopilot task 20261201-085811-1aa15c")).toBe(true);
});

test("a person's own chat about autopilot is not", () => {
  expect(isAutopilotTaskTitle("autopilot is not replying to Sarah")).toBe(false);
  expect(isAutopilotTaskTitle("Autopilot task list looks wrong")).toBe(false);
  expect(isAutopilotTaskTitle(undefined)).toBe(false);
});
