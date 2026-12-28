/** G5: every move is logged, and one that takes too much stops all changes. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  MOVE_COMMAND,
  connect,
  mailAnswers,
  scriptsSent,
  serverEnv,
  type MailAnswers,
} from "./builtServer.testFixture.js";

type Env = Record<string, string>;
const logPath = (env: Env) => join(env.HOME, "Library/Logs/apple-mail-connector/audit.ndjson");
const stopPath = (env: Env) =>
  join(env.HOME, "Library/Application Support/apple-mail-connector/changes-stopped.json");

const MAILBOXES = "INBOX, To Delete";
/** Two messages requested, three gone. */
const OVER = mailAnswers(MAILBOXES, 2, 10, 7);
const SOURCE = { sourceMailbox: "INBOX", sourceAccount: "iCloud" };
const MOVE = { ids: ["1", "2"], mailbox: "To Delete", account: "iCloud", ...SOURCE };

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

const makeEnv = (answers: MailAnswers = mailAnswers(MAILBOXES), extra: Env = {}) =>
  serverEnv(extra, undefined, answers);
async function start(env: Env) {
  const client = await connect(env);
  clients.push(client);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      text: (result.content as { text: string }[]).map((c) => c.text).join("\n"),
    };
  };
}

describe("the log", () => {
  it("records the request, the effect and the result, owner-only and without subjects", async () => {
    // Settings that would move, widen or weaken the log are overridden.
    const env = makeEnv(undefined, {
      APPLE_MAIL_MCP_AUDIT_LOG: "/dev/null",
      APPLE_MAIL_MCP_AUDIT_SUBJECTS: "1",
      APPLE_MAIL_MCP_AUDIT_SNAPSHOT_MAX: "0",
    });
    const call = await start(env);
    const { isError, text } = await call("batch-move-messages", MOVE);
    expect(isError).toBe(false);
    expect(text).not.toContain("STOPPED");

    const lines = readFileSync(logPath(env), "utf8").trim().split("\n");
    const [requested, approved, effect, finished] = lines.map((line) => JSON.parse(line));
    expect(lines).toHaveLength(4);
    expect(approved).toMatchObject({ event: "move-approved" });
    expect(requested).toMatchObject({ event: "move-requested", args: MOVE });
    expect(effect).toMatchObject({
      subjectsLogged: false,
      countDeltas: [{ mailbox: "INBOX", expected: 2, observed: 2, status: "match" }],
    });
    expect(finished).toMatchObject({ event: "move-finished", failed: false });
    expect(statSync(logPath(env)).mode & 0o777).toBe(0o600);
    expect(scriptsSent(env)).not.toContain("subject of _msg");
    expect(scriptsSent(env)).toContain("APPLE_MAIL_MCP_AUDIT_SNAPSHOT_MAX=2000");
  });

  it("rotates at 10 MB and keeps three files", async () => {
    const env = makeEnv();
    const log = logPath(env);
    const call = await start(env);
    await call("batch-move-messages", MOVE);
    writeFileSync(`${log}.1`, "older");
    writeFileSync(`${log}.2`, "oldest");
    truncateSync(log, 10 * 1024 * 1024);
    await call("batch-move-messages", MOVE);
    expect(readdirSync(dirname(log)).sort()).toEqual([
      "audit.ndjson",
      "audit.ndjson.1",
      "audit.ndjson.2",
    ]);
    expect(statSync(`${log}.1`).size).toBe(10 * 1024 * 1024);
    expect(readFileSync(`${log}.2`, "utf8")).toBe("older");
    expect(readFileSync(log, "utf8").split("\n")[0]).toContain("move-requested");
  });

  it.each([
    ["its folder cannot be made", (log: string) => writeFileSync(dirname(log), "")],
    ["it is a folder", (log: string) => mkdirSync(log, { recursive: true })],
    [
      "it is a link to somewhere else",
      (log: string) => {
        mkdirSync(dirname(log), { recursive: true });
        symlinkSync("/dev/null", log);
      },
    ],
  ])("blocks moves when %s", async (_, breakLog) => {
    const env = makeEnv();
    mkdirSync(join(env.HOME, "Library/Logs"), { recursive: true });
    breakLog(logPath(env));
    const call = await start(env);
    const { isError, text } = await call("batch-move-messages", MOVE);
    expect(isError).toBe(true);
    expect(text).toContain("Nothing was moved: the log");
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });
});

describe("the circuit breaker", () => {
  it("stops every change, but no read, when more messages left than requested", async () => {
    const env = makeEnv(OVER);
    const call = await start(env);
    const { text } = await call("batch-move-messages", MOVE);
    expect(text).toContain("ALL CHANGES ARE NOW STOPPED");
    expect(text).toContain('3 left "INBOX" in "iCloud" but 2 were moved');
    expect(text).toContain("such as on a phone");
    expect(text).toContain(logPath(env));

    const before = scriptsSent(env);
    for (const [name, args] of [
      ["batch-move-messages", MOVE],
      ["mark-as-read", { id: "1" }],
      ["mark-as-unread", { id: "1" }],
      ["flag-message", { id: "1" }],
      ["unflag-message", { id: "1" }],
      ["batch-mark-as-read", { ids: ["1"], ...SOURCE }],
      ["batch-mark-as-unread", { ids: ["1"], ...SOURCE }],
      ["batch-flag-messages", { ids: ["1"], ...SOURCE }],
      ["batch-unflag-messages", { ids: ["1"], ...SOURCE }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toContain("All changes are stopped");
    }
    expect(scriptsSent(env)).toBe(before);
    expect((await call("list-accounts", {})).isError).toBe(false);
  });

  it("refuses a change that was already waiting when the move tripped it", async () => {
    const env = makeEnv(OVER);
    const call = await start(env);
    const [, waiting] = await Promise.all([
      call("batch-move-messages", MOVE),
      call("batch-mark-as-read", { ids: ["1"], ...SOURCE }),
    ]);
    expect(waiting.text).toContain("All changes are stopped");
  });

  it("trips even when every requested message failed", async () => {
    const answers = OVER.map(([script, output]): [string, string] => [
      script,
      script === MOVE_COMMAND ? output.replaceAll("\x1fok", "\x1fnotfound") : output,
    ]);
    const call = await start(makeEnv(answers));
    const { isError, text } = await call("batch-move-messages", MOVE);
    expect(isError).toBe(true);
    expect(text).toContain("ALL CHANGES ARE NOW STOPPED");
  });

  it("survives a restart, and clears only once a person deletes the file and restarts", async () => {
    const env = makeEnv(OVER);
    const first = await start(env);
    await first("batch-move-messages", MOVE);
    const second = await start(env);
    const batchRead = { ids: ["1", "2"], ...SOURCE };
    expect((await second("batch-mark-as-read", batchRead)).isError).toBe(true);

    expect(existsSync(stopPath(env))).toBe(true);
    rmSync(stopPath(env));
    expect((await first("batch-mark-as-read", batchRead)).isError).toBe(true);
    const third = await start(env);
    expect((await third("batch-mark-as-read", batchRead)).isError).toBe(false);
  });

  it("still stops this session, and says so, when the stop cannot be saved", async () => {
    const env = makeEnv(OVER);
    mkdirSync(dirname(stopPath(env)), { recursive: true });
    chmodSync(dirname(stopPath(env)), 0o500);
    const call = await start(env);
    const { text } = await call("batch-move-messages", MOVE);
    expect(text).toContain("could not be saved");
    expect(text).toContain("Don't restart");
    expect((await call("mark-as-read", { id: "1" })).text).toContain("All changes are stopped");
  });

  it("refuses changes when it cannot tell whether they are stopped", async () => {
    const env = makeEnv();
    mkdirSync(join(env.HOME, "Library/Application Support"), { recursive: true });
    writeFileSync(dirname(stopPath(env)), "");
    const call = await start(env);
    expect((await call("mark-as-read", { id: "1" })).text).toContain("could not check");
  });
});

it("reports it when the log could not name the affected messages", async () => {
  const snap = (phase: string) =>
    ["\x1dSNAP\x1d", "iCloud", "INBOX", phase, "skipped", "mailbox holds 9000 messages", "", ""]
      .join("\x1f")
      .concat("\x1e");
  const answers = mailAnswers(MAILBOXES);
  answers[0][1] += snap("before") + snap("after");
  const call = await start(makeEnv(answers));
  const { isError, text } = await call("batch-move-messages", MOVE);
  expect(isError).toBe(false);
  expect(text).toContain("cannot fully name which messages left");
  expect(text).toContain("mailbox holds 9000 messages");
});
