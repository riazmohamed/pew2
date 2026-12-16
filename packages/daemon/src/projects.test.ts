import { describe, expect, test } from "bun:test";
import {
  backgroundSessions,
  foldProjects,
  inScratchFolder,
  isBackgroundSession,
  sessionsInProject,
  stratifiedSessions,
} from "./projects.js";

test("a project is counted once however many conversations it holds", () => {
  const projects = foldProjects([
    { cwd: "/Users/x/code/pew2", updatedAt: "2026-08-01T10:00:00Z" },
    { cwd: "/Users/x/code/pew2", updatedAt: "2026-07-30T10:00:00Z" },
    { cwd: "/Users/x/code/site", updatedAt: "2026-07-31T10:00:00Z" },
  ]);

  expect(projects.map((p) => [p.name, p.sessions])).toEqual([
    ["pew2", 2],
    ["site", 1],
  ]);
});

test("projects order by their newest conversation, not by the first row seen", () => {
  const projects = foldProjects([
    { cwd: "/a/old", updatedAt: "2026-01-01T00:00:00Z" },
    { cwd: "/a/new", updatedAt: "2026-08-01T00:00:00Z" },
  ]);

  expect(projects[0]!.name).toBe("new");
});

test("a project's stamp is the newest of its sessions even when a later row is the dated one", () => {
  const [project] = foldProjects([
    { cwd: "/a/repo" },
    { cwd: "/a/repo", updatedAt: "2026-08-01T00:00:00Z" },
  ]);

  expect(project!.updatedAt).toBe("2026-08-01T00:00:00Z");
});

test("sessions with no project are skipped rather than listed as a nameless row", () => {
  expect(foldProjects([{ cwd: "" }, { cwd: "   " }])).toEqual([]);
});

test("choosing a project lists only its own conversations, capped", () => {
  const sessions = [
    { sessionId: "1", cwd: "/a/one" },
    { sessionId: "2", cwd: "/a/two" },
    { sessionId: "3", cwd: "/a/one" },
  ];

  expect(sessionsInProject(sessions, "/a/one", 30).map((s) => s.sessionId)).toEqual(["1", "3"]);
  expect(sessionsInProject(sessions, "/a/one", 1).map((s) => s.sessionId)).toEqual(["1"]);
});

test("the capped list keeps a quiet project's newest conversation", () => {
  // Thirty-one newer conversations in one busy repo, one old one in another:
  // a flat newest-30 slice would show nothing but the busy repo.
  const base = Date.parse("2026-09-30T00:00:00Z");
  const sessions = [
    ...Array.from({ length: 31 }, (_, index) => ({
      sessionId: `busy-${index}`,
      cwd: "/a/busy",
      updatedAt: new Date(base + index * 60_000).toISOString(),
    })),
    { sessionId: "quiet", cwd: "/a/quiet", updatedAt: "2026-09-01T00:00:00Z" },
  ];

  const visible = stratifiedSessions(sessions, 30);

  expect(visible).toHaveLength(30);
  expect(visible.map((s) => s.sessionId)).toContain("quiet");
  // Still a timeline: the newest row overall is first.
  expect(visible[0]?.sessionId).toBe("busy-30");
});

test("stratification spends one row per project, then the newest overall", () => {
  const sessions = [
    { sessionId: "a1", cwd: "/a", updatedAt: "2026-09-05T00:00:00Z" },
    { sessionId: "b1", cwd: "/b", updatedAt: "2026-09-04T00:00:00Z" },
    { sessionId: "c1", cwd: "/c", updatedAt: "2026-09-03T00:00:00Z" },
    { sessionId: "a2", cwd: "/a", updatedAt: "2026-09-02T00:00:00Z" },
    { sessionId: "b2", cwd: "/b", updatedAt: "2026-09-01T00:00:00Z" },
  ];

  const visible = stratifiedSessions(sessions, 4);

  // One row each for a, b, c, then the newest remainder (a2).
  expect(visible.map((s) => s.sessionId)).toEqual(["a1", "b1", "c1", "a2"]);
});

test("sessions with no project share one group rather than one row each", () => {
  const sessions = [
    { sessionId: "n1", cwd: "", updatedAt: "2026-09-05T00:00:00Z" },
    { sessionId: "n2", cwd: "   ", updatedAt: "2026-09-04T00:00:00Z" },
    { sessionId: "p1", cwd: "/a", updatedAt: "2026-09-03T00:00:00Z" },
  ];

  const visible = stratifiedSessions(sessions, 2);

  expect(visible.map((s) => s.sessionId)).toEqual(["n1", "p1"]);
});

test("a limit of zero lists nothing", () => {
  expect(stratifiedSessions([{ sessionId: "1", cwd: "/a" }], 0)).toEqual([]);
});

test("stratification does not reorder or duplicate what it is given", () => {
  const sessions = [
    { sessionId: "a1", cwd: "/a", updatedAt: "2026-09-02T00:00:00Z" },
    { sessionId: "a2", cwd: "/a", updatedAt: "2026-09-01T00:00:00Z" },
  ];

  expect(stratifiedSessions(sessions, 30).map((s) => s.sessionId)).toEqual(["a1", "a2"]);
});

describe("inScratchFolder", () => {
  const temp = "/var/folders/06/08zj2tw95dgdy44cy5jvk6_w0000gp/T";

  test("a background job's temp folder is scratch, whatever TMPDIR this process has", () => {
    expect(inScratchFolder(`${temp}/.tmpUNmrpW`, "/elsewhere")).toBe(true);
    expect(inScratchFolder(`/private${temp}/.tmpUNmrpW`, "/elsewhere")).toBe(true);
    // This process's own TMPDIR, wherever it is.
    expect(inScratchFolder("/scratch/me/.tmpAb12", "/scratch/me")).toBe(true);
    expect(inScratchFolder("/private/scratch/me/.tmpAb12", "/scratch/me")).toBe(true);
    expect(
      inScratchFolder(
        "C:\\Users\\r\\AppData\\Local\\Temp\\.tmpAb12",
        "C:\\Users\\r\\AppData\\Local\\Temp",
      ),
    ).toBe(true);
  });

  test("projects, home and an unplaced session are not", () => {
    expect(inScratchFolder("/Users/riaz/Desktop/projects/pew2", temp)).toBe(false);
    expect(inScratchFolder("/Users/riaz", temp)).toBe(false);
    expect(inScratchFolder("/Users/riaz/tmp/thing", temp)).toBe(false);
    expect(inScratchFolder("/tmpfiles/x", temp)).toBe(false);
    expect(inScratchFolder("", temp)).toBe(false);
    expect(inScratchFolder(undefined, temp)).toBe(false);
    // A degenerate TMPDIR must not hide everything.
    expect(inScratchFolder("/Users/riaz/project", "/")).toBe(false);
  });
});

describe("background sessions", () => {
  const temp = "/var/folders/06/08zj2tw95dgdy44cy5jvk6_w0000gp/T";
  const s = (sessionId: string, cwd: string, title: string, updatedAt: string) => ({
    sessionId,
    cwd,
    title,
    updatedAt,
  });

  test("WhatsApp jobs and Autopilot tasks are kept apart, a person's chats are not", () => {
    expect(isBackgroundSession(s("a", `${temp}/.tmpA`, "You help the operator", "1"))).toBe(true);
    expect(isBackgroundSession(s("b", "/w/.worktrees/x", "Autopilot: Xerox set-up", "1"))).toBe(
      true,
    );
    expect(isBackgroundSession(s("c", "/Users/me/pew2", "fix the upload", "1"))).toBe(false);
  });

  test("each kind keeps its own newest rows, so one busy day never pushes the other off", () => {
    const jobs = Array.from({ length: 5 }, (_, i) =>
      s(`j${i}`, `${temp}/.tmp${i}`, "job", `2026-12-16T0${i}`),
    );
    const tasks = [s("t0", "/w/.worktrees/a", "Autopilot: a", "2026-12-01")];
    const picked = backgroundSessions([...jobs, ...tasks], 2);
    expect(picked.map((x) => x.sessionId).sort()).toEqual(["j3", "j4", "t0"].sort());
  });
});
