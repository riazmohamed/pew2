import { afterEach, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodeCwd } from "./ggcoder-history";
import { ggCoderConversationMoved, stampGgCoderConversation } from "./ggcoder-stamp";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ID = "95229473-45ce-4d7e-875e-ca01327c0645";
const CWD = "/Users/someone/project";

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "gg-stamp-"));
  roots.push(root);
  const directory = path.join(root, encodeCwd(CWD));
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, `2026-12-07T21-40-38-379Z_${ID.slice(0, 8)}.jsonl`);
  const header = { type: "session", id: ID, conversationId: ID, cwd: CWD };
  await writeFile(file, `${JSON.stringify(header)}\n{"type":"message"}\n`);
  // Back-dated, so a file written "now" in a test is newer than the stamp.
  const past = new Date(Date.now() - 60_000);
  await utimes(file, past, past);
  return { root, directory, file };
}

test("an untouched conversation has not moved", async () => {
  const { root } = await fixture();
  const stamp = await stampGgCoderConversation(ID, CWD, root);
  expect(stamp).toBeDefined();
  expect(await ggCoderConversationMoved(stamp!)).toBe(false);
});

test("a turn appended at the desk moves it", async () => {
  const { root, file } = await fixture();
  const stamp = await stampGgCoderConversation(ID, CWD, root);
  await appendFile(file, '{"type":"message","from":"terminal"}\n');
  expect(await ggCoderConversationMoved(stamp!)).toBe(true);
});

test("a compaction at the desk (new file, same conversation) moves it", async () => {
  const { root, directory } = await fixture();
  const stamp = await stampGgCoderConversation(ID, CWD, root, Date.now() - 30_000);
  const child = { type: "session", id: "c0ffee00-0000", conversationId: ID, parentSessionId: ID };
  await writeFile(
    path.join(directory, "2026-12-08T10-00-00-000Z_c0ffee00.jsonl"),
    JSON.stringify(child),
  );
  expect(await ggCoderConversationMoved(stamp!)).toBe(true);
});

test("another conversation in the same project does not move it", async () => {
  const { root, directory } = await fixture();
  const stamp = await stampGgCoderConversation(ID, CWD, root, Date.now() - 30_000);
  const other = { type: "session", id: "deadbeef-0000", conversationId: "deadbeef-0000" };
  await writeFile(
    path.join(directory, "2026-12-08T10-00-00-000Z_deadbeef.jsonl"),
    JSON.stringify(other),
  );
  expect(await ggCoderConversationMoved(stamp!)).toBe(false);
});

test("no file to read means no stamp, and a vanished file is not a move", async () => {
  const { root, file } = await fixture();
  expect(await stampGgCoderConversation("ffffffff-0000", CWD, root)).toBeUndefined();
  expect(await stampGgCoderConversation(ID, "/nowhere", root)).toBeUndefined();
  const stamp = await stampGgCoderConversation(ID, CWD, root);
  await rm(file);
  expect(await ggCoderConversationMoved(stamp!)).toBe(false);
});
