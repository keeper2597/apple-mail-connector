/** A person has to click Move in a Mac pop-up before every batch. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  MOVE_COMMAND,
  POPUP,
  connect,
  mailAnswers,
  scriptsSent,
  serverEnv,
} from "./builtServer.testFixture.js";
import { popupText } from "./confirmMove.js";

const MOVE = {
  ids: ["1", "2"],
  mailbox: "To Delete",
  account: "iCloud",
  sourceMailbox: "INBOX",
  sourceAccount: "iCloud",
};

let client: Client | undefined;
afterEach(async () => client?.close());

/** A server whose pop-up gives `answer`; undefined makes the pop-up itself fail. */
async function start(answer: string | undefined) {
  const answers = mailAnswers("INBOX, To Delete").filter(([script]) => script !== POPUP);
  if (answer !== undefined) answers.push([POPUP, answer]);
  const env = serverEnv({}, undefined, answers);
  client = await connect(env);
  return { env, client };
}

const popups = (sent: string) => sent.split(POPUP).length - 1;
const events = (env: Record<string, string>) => {
  const log = join(env.HOME, "Library/Logs/apple-mail-connector/audit.ndjson");
  if (!existsSync(log)) return [];
  const lines = readFileSync(log, "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line).event as string | undefined);
};

describe("the pop-up", () => {
  it("names the count and folders, and asks again for every batch", async () => {
    const { env, client } = await start("Move\n");
    for (let i = 0; i < 2; i++) {
      const result = await client.callTool({ name: "batch-move-messages", arguments: MOVE });
      expect(result.isError).not.toBe(true);
    }
    const sent = scriptsSent(env);
    expect(popups(sent)).toBe(2);
    expect(sent).toContain(popupText(MOVE));
    expect(sent.indexOf(POPUP)).toBeLessThan(sent.indexOf(MOVE_COMMAND));
  });

  it.each([
    ["Cancel is clicked", "cancelled\n", "clicked Cancel"],
    ["nobody answers", "gave up\n", "nobody answered"],
    ["the answer is unexpected", "Moved\n", "could not be shown"],
    ["the answer is empty", "", "could not be shown"],
    ["it cannot be shown", undefined, "could not be shown"],
  ])("moves nothing when %s", async (_, answer, why) => {
    const { env, client } = await start(answer);
    const result = await client.callTool({ name: "batch-move-messages", arguments: MOVE });
    const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
    expect(result.isError).toBe(true);
    expect(text).toContain("Nothing was moved");
    expect(text).toContain(why);
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
    expect(events(env)).toEqual(["move-requested", "move-not-approved"]);
  });

  it("moves nothing once Claude has stopped waiting", async () => {
    const { env, client } = await start("hang");
    const move = { name: "batch-move-messages", arguments: MOVE };
    // The second is still queued when it is cancelled, so it must not open a pop-up.
    const calls = [1, 2].map(() => client.callTool(move, undefined, { timeout: 1_000 }));
    for (const call of await Promise.allSettled(calls)) expect(call.status).toBe("rejected");
    await expect.poll(() => events(env).filter((e) => e === "move-not-approved").length).toBe(2);
    expect(popups(scriptsSent(env))).toBe(1);
    expect(scriptsSent(env)).not.toContain(MOVE_COMMAND);
  });

  it("does not ask about marking or flagging", async () => {
    const { env, client } = await start(undefined);
    const args = { ids: ["1", "2"], sourceMailbox: "INBOX", sourceAccount: "iCloud" };
    const result = await client.callTool({ name: "batch-mark-as-read", arguments: args });
    expect(result.isError).not.toBe(true);
    expect(popups(scriptsSent(env))).toBe(0);
  });
});

describe("popupText", () => {
  it("keeps a name on one line, so it cannot fake the rest of the message", () => {
    const text = popupText({
      ...MOVE,
      ids: ["1"],
      mailbox: `A\n\u2028\u202eTo: B${"x".repeat(200)}`,
    });
    expect(text.split("\n")).toHaveLength(6);
    expect(text).toContain("move 1 message ");
    expect(text).not.toMatch(/[\u2028\u202e]/);
    expect(text.length).toBeLessThan(400);
  });
});
