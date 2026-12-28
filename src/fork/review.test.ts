/** The page where a person empties "To Delete". */
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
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
  type MailAnswers,
} from "./builtServer.testFixture.js";
import { confirmText } from "./review.js";

const DELETE_COMMAND = "delete _msg";
const DATE = "Monday, December 28, 2026 at 9:00:00 AM";
const MAILBOXES = "INBOX, To Delete";
const EVIL = `</script><script>alert(1)</script>`;

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    [
      i + 1,
      i ? `Subject ${i + 1}` : EVIL,
      "a@example.com",
      DATE,
      DATE,
      "true",
      "false",
      "-1",
      "false",
    ].join("\x1f")
  ).join("\x1e");

/** What a batch reports: `ok` of its messages done, and `left` gone from the folder. */
function batch(ok: number, left = ok): string {
  const done = Array.from({ length: ok }, (_, i) => `${i + 1}\x1fok\x1e`).join("");
  return `${done}${["\x1dRECON\x1d", "iCloud", "To Delete", 60, 60 - left, ""].join("\x1f")}\x1e`;
}

interface Setup {
  count?: number;
  listed?: number;
  popup?: string;
  moved?: string;
  deleted?: string;
  folders?: string;
}

let client: Client | undefined;
afterEach(async () => client?.close());

async function start(setup: Setup = {}) {
  const { count = 3, popup = "Delete\n", folders } = setup;
  const mailboxes = folders ?? `INBOX\x1f0\x1f5\x1eTo Delete\x1f0\x1f${count}`;
  const answers: MailAnswers = [
    [POPUP, popup],
    [DELETE_COMMAND, setup.deleted ?? batch(count - 1)],
    [MOVE_COMMAND, setup.moved ?? batch(1)],
    ["set mailboxList to {}", mailboxes],
    ["set outputText to", rows(setup.listed ?? count)],
    ...mailAnswers(MAILBOXES),
  ];
  const env = serverEnv({}, undefined, answers);
  client = await connect(env);
  const result = await client.callTool({
    name: "review-to-delete",
    arguments: { account: "iCloud" },
  });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  const opened = join(env.HOME, "opened.txt");
  const url = existsSync(opened) ? new URL(readFileSync(opened, "utf8")) : undefined;
  return { env, text, isError: result.isError === true, url };
}

async function post(url: URL, path: string, body: unknown = {}, headers = {}) {
  const res = await fetch(new URL(path, url.origin), {
    method: "POST",
    headers: { "X-Review-Key": url.hash.slice(1), ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const log = (env: Record<string, string>) =>
  readFileSync(join(env.HOME, "Library/Logs/apple-mail-connector/audit.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const changed = (env: Record<string, string>) =>
  scriptsSent(env).includes(DELETE_COMMAND) || scriptsSent(env).includes(MOVE_COMMAND);

describe("opening the page", () => {
  it("opens the browser, changes nothing, and keeps the address from the model", async () => {
    const { env, text, isError, url } = await start();
    expect(isError).toBe(false);
    expect(text).toContain("showing 3 messages");
    expect(text).toContain("Nothing has been deleted");
    expect(url?.hostname).toBe("127.0.0.1");
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain(url?.hash.slice(1));
    expect(changed(env)).toBe(false);
  });

  it("says so when the folder is empty or missing, and opens nothing", async () => {
    const empty = await start({ count: 0 });
    expect(empty.text).toContain("is empty");
    expect(empty.url).toBeUndefined();
    await client?.close();
    const missing = await start({ folders: "INBOX\x1f0\x1f5\x1eOld/To Delete\x1f0\x1f5" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('no "To Delete" mailbox');
    expect(missing.url).toBeUndefined();
  });

  it("refuses an account Mail does not have", async () => {
    await start();
    const result = await client?.callTool({
      name: "review-to-delete",
      arguments: { account: "On My Mac" },
    });
    expect(result?.isError).toBe(true);
  });
});

describe("who can use the page", () => {
  it("needs the key for everything but the empty page", async () => {
    const { env, url } = await start();
    if (!url) throw new Error("no page");
    for (const path of ["/list", "/read", "/finish"]) {
      for (const key of ["", "0".repeat(64)]) {
        expect((await post(url, path, {}, { "X-Review-Key": key })).status, path).toBe(403);
      }
    }
    const page = await fetch(url.origin);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await page.text()).not.toContain("a@example.com");
    expect(changed(env)).toBe(false);
  });

  it("refuses a request that came by another name", async () => {
    const { url } = await start();
    if (!url) throw new Error("no page");
    const status = await new Promise((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port: url.port, path: "/", headers: { Host: "evil.example" } },
        (res) => resolve(res.resume().statusCode)
      );
      req.on("error", reject).end();
    });
    expect(status).toBe(403);
  });

  it("stops the old page when a new one opens", async () => {
    const { url } = await start();
    if (!url) throw new Error("no page");
    await client?.callTool({ name: "review-to-delete", arguments: { account: "iCloud" } });
    await expect(post(url, "/list")).rejects.toThrow();
  });
});

describe("finishing", () => {
  it("puts back what was kept, deletes the rest, and logs it", async () => {
    const { env, url } = await start();
    if (!url) throw new Error("no page");
    const list = (await post(url, "/list")).body;
    expect(list.messages).toHaveLength(3);
    expect(list.messages[0].subject).toBe(EVIL);

    const { body } = await post(url, "/finish", { keep: ["2"], shown: 3 });
    expect(body).toEqual({ finished: true, deleted: 2, kept: 1 });
    const sent = scriptsSent(env);
    expect(sent).toContain(confirmText("iCloud", 2, 1));
    expect(sent.indexOf(POPUP)).toBeLessThan(sent.indexOf(MOVE_COMMAND));
    expect(sent.indexOf(MOVE_COMMAND)).toBeLessThan(sent.indexOf(DELETE_COMMAND));

    const lines = log(env);
    expect(lines[0]).toMatchObject({
      event: "review-requested",
      args: { account: "iCloud", keep: ["2"], remove: ["1", "3"] },
    });
    expect(lines[1].event).toBe("review-approved");
    const effects = lines.filter((line) => line.outcomes);
    expect(effects.map((e) => [e.tool, e.args.ids, e.args.sourceMailbox])).toEqual([
      ["batch-move-messages", ["2"], "To Delete"],
      ["batch-delete-messages", ["1", "3"], "To Delete"],
    ]);
    expect(lines.at(-1)).toMatchObject({ event: "review-finished", deleted: 2, kept: 1 });
    expect(JSON.stringify(lines)).not.toContain("Subject");
    // Done is done: the same page cannot run twice.
    expect((await post(url, "/finish", { keep: [], shown: 3 })).status).toBe(409);
  });

  it("deletes in batches of 25", async () => {
    const { env, url } = await start({ count: 30, deleted: batch(25) });
    if (!url) throw new Error("no page");
    await post(url, "/finish", { keep: [], shown: 30 });
    const sizes = log(env)
      .filter((line) => line.outcomes)
      .map((line) => line.args.ids.length);
    expect(sizes).toEqual([25, 5]);
  });

  it.each([
    ["Cancel", "cancelled\n"],
    ["no answer", "gave up\n"],
    ["the wrong button", "Move\n"],
  ])("changes nothing on %s, and can be tried again", async (_, popup) => {
    const { env, url } = await start({ popup });
    if (!url) throw new Error("no page");
    for (let i = 0; i < 2; i++) {
      const { status, body } = await post(url, "/finish", { keep: ["2"], shown: 3 });
      expect(status).toBe(200);
      expect(body).toMatchObject({ finished: false, deleted: 0, kept: 0 });
    }
    expect(changed(env)).toBe(false);
  });

  it("deletes nothing when a kept message cannot be put back", async () => {
    const { env, url } = await start({ moved: `1\x1fnotfound\x1e` });
    if (!url) throw new Error("no page");
    const { body } = await post(url, "/finish", { keep: ["2"], shown: 3 });
    expect(body).toMatchObject({ finished: true, deleted: 0, kept: 0 });
    expect(body.problem).toContain("nothing was deleted");
    expect(scriptsSent(env)).not.toContain(DELETE_COMMAND);
  });

  it("stops at once when more messages left than were deleted", async () => {
    const { env, url } = await start({ count: 30, deleted: batch(25, 26) });
    if (!url) throw new Error("no page");
    const { body } = await post(url, "/finish", { keep: [], shown: 30 });
    expect(body.problem).toContain("All changes are stopped");
    expect(log(env).filter((line) => line.outcomes)).toHaveLength(1);
    // And the page cannot be opened again until a person clears it.
    const again = await client?.callTool({
      name: "review-to-delete",
      arguments: { account: "iCloud" },
    });
    expect(again?.isError).toBe(true);
  });

  it.each([
    ["a message that is not on the page", { keep: ["99"], shown: 3 }],
    ["a repeated message", { keep: ["1", "1"], shown: 3 }],
    ["a different number of messages", { keep: [], shown: 2 }],
    ["no list", { shown: 3 }],
  ])("refuses %s", async (_, body) => {
    const { env, url } = await start();
    if (!url) throw new Error("no page");
    expect((await post(url, "/finish", body)).status).toBe(400);
    expect(scriptsSent(env)).not.toContain(POPUP);
    expect(changed(env)).toBe(false);
  });

  it("says how many messages it left out", async () => {
    const { url } = await start({ count: 40, listed: 30 });
    if (!url) throw new Error("no page");
    expect((await post(url, "/list")).body.notShown).toBe(10);
  });
});

it("reads only messages on the page", async () => {
  const { url } = await start();
  if (!url) throw new Error("no page");
  expect((await post(url, "/read", { id: "99" })).status).toBe(404);
});
