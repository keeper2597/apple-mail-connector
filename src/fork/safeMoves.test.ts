/** G4: moves are pinned to one account and mailbox, and never reach a protected mailbox. */
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { assertSafeDestination } from "./safeMoves.js";
import {
  MOVE_COMMAND,
  connect,
  mailAnswers,
  scriptsSent,
  serverEnv,
  type MailAnswers,
} from "./builtServer.testFixture.js";

const MAILBOXES =
  "INBOX, To Delete, Deleted Messages, Junk, Drafts, Sent Messages, Trash/Sub, Work/spam/Old, Archive";
const MOVE = {
  ids: ["1", "2"],
  mailbox: "To Delete",
  account: "iCloud",
  sourceMailbox: "INBOX",
  sourceAccount: "iCloud",
};

let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});

async function start(answers: MailAnswers = mailAnswers(MAILBOXES)) {
  const env = serverEnv({}, undefined, answers);
  client = await connect(env);
  const move = async (args: Record<string, unknown>) => {
    const result = await client!.callTool({
      name: "batch-move-messages",
      arguments: { ...MOVE, ...args },
    });
    return { isError: result.isError === true, text: JSON.stringify(result.content) };
  };
  return { env, move };
}

describe("protected mailbox names", () => {
  it.each([
    "Trash",
    "TRASH",
    "Deleted Items",
    "Deleted Messages",
    "Bin",
    "Junk",
    "Junk Email",
    "spam",
    "Drafts",
    "Draft",
    "Sent",
    "Sent Items",
    "Sent Messages",
    "Outbox",
    "Trash/Sub",
    "Work/Trash/Old",
    "[Gmail]/Bin",
    " Trash ",
    "Ｔｒａｓｈ",
  ])("%s is refused even though it exists", (name) => {
    expect(() => assertSafeDestination(name, [name])).toThrow(/protected mailbox/);
  });

  it.each(["To Delete", "Sent to accountant", "Trash talk", "INBOX", "Archive/2026"])(
    "%s is allowed",
    (name) => expect(() => assertSafeDestination(name, [name])).not.toThrow()
  );
});

describe("batch-move-messages on the built server", () => {
  it("moves to an ordinary mailbox", async () => {
    const { env, move } = await start();
    const { isError, text } = await move({});
    expect(isError).toBe(false);
    expect(text).toContain("Successfully moved 2 message(s)");
    expect(scriptsSent(env)).toContain(MOVE_COMMAND);
  });

  it("refuses protected destinations, including through aliases and short names", async () => {
    const { env, move } = await start();
    for (const mailbox of [
      "trash",
      "TRASH",
      "Deleted Messages",
      "Trash/Sub",
      "Sub",
      "junk",
      "sent",
      "Old",
    ]) {
      const { isError, text } = await move({ mailbox });
      expect(isError, mailbox).toBe(true);
      expect(text, mailbox).toContain("protected mailbox");
    }
    expect((await move({ mailbox: "spam" })).isError).toBe(true);
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });

  it("refuses a missing or blank account or source, and two different accounts", async () => {
    const { env, move } = await start();
    for (const key of ["account", "sourceMailbox", "sourceAccount"]) {
      expect((await move({ [key]: undefined })).isError, key).toBe(true);
      expect((await move({ [key]: "  " })).isError, key).toBe(true);
    }
    const { isError, text } = await move({ sourceAccount: "Other" });
    expect(isError).toBe(true);
    expect(text).toContain("same account");
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });

  it("refuses an unknown destination", async () => {
    const { env, move } = await start();
    const { isError, text } = await move({ mailbox: "No Such Mailbox" });
    expect(isError).toBe(true);
    expect(text).toContain("not in the account's mailbox list");
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });

  it.each([
    ["empty", mailAnswers("")],
    ["unreadable", mailAnswers("").filter(([script]) => !script.includes("mbNames"))],
  ])("refuses every move when the mailbox list is %s", async (_, answers) => {
    const { env, move } = await start(answers);
    const { isError, text } = await move({});
    expect(isError).toBe(true);
    expect(text).toContain("could not be read");
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });
});

it("batch mark and flag tools also need the source mailbox and account", async () => {
  const { env } = await start();
  const source = { sourceMailbox: "INBOX", sourceAccount: "iCloud" };
  for (const name of [
    "batch-mark-as-read",
    "batch-mark-as-unread",
    "batch-flag-messages",
    "batch-unflag-messages",
  ]) {
    const call = async (args: Record<string, unknown>) =>
      (await client!.callTool({ name, arguments: { ids: ["1", "2"], ...args } })).isError === true;
    const before = scriptsSent(env);
    expect(await call({}), name).toBe(true);
    expect(await call({ sourceMailbox: "INBOX" }), name).toBe(true);
    expect(await call({ sourceAccount: "iCloud" }), name).toBe(true);
    expect(await call({ ...source, sourceMailbox: " " }), name).toBe(true);
    expect(scriptsSent(env), name).toBe(before);
    expect(await call(source), name).toBe(false);
  }
});
