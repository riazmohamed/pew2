import { expect, test } from "bun:test";
import { isScratchPath } from "./scratch.js";

test("background jobs' temp folders are scratch", () => {
  const temp = "/var/folders/06/08zj2tw95dgdy44cy5jvk6_w0000gp/T";
  expect(isScratchPath(`${temp}/.tmpUNmrpW`)).toBe(true);
  expect(isScratchPath(`/private${temp}/.tmpUNmrpW`)).toBe(true);
  expect(isScratchPath("C:\\Users\\r\\AppData\\Local\\Temp\\.tmpAb12")).toBe(true);
});

test("projects, home and an unplaced conversation are not", () => {
  expect(isScratchPath("/Users/riaz/Desktop/projects/pew2")).toBe(false);
  expect(isScratchPath("/Users/riaz")).toBe(false);
  expect(isScratchPath("/Users/riaz/tmp/thing")).toBe(false);
  expect(isScratchPath("/tmpfiles/x")).toBe(false);
  // Chosen on purpose often enough (tests, experiments) to stay a project.
  expect(isScratchPath("/tmp/acp-proj")).toBe(false);
  expect(isScratchPath("/var/folders-not/x")).toBe(false);
  expect(isScratchPath("")).toBe(false);
  expect(isScratchPath(undefined)).toBe(false);
});
