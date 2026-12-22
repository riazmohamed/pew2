import { expect, test } from "bun:test";
import { stripSteeringFrame } from "./steeringFrame";

const FRAME =
  "[The user added this while you were working — fold it into the current " +
  "task, adjusting or extending as needed. Don't drop your original work or this.]";

test("shows a mid-run message without the note to the model", () => {
  expect(stripSteeringFrame(`${FRAME}\n\ncheck the slider too`)).toBe("check the slider too");
});

test("leaves ordinary messages alone, even ones that quote the note later", () => {
  expect(stripSteeringFrame("  indented code")).toBe("  indented code");
  expect(stripSteeringFrame(`see: ${FRAME}`)).toBe(`see: ${FRAME}`);
});
