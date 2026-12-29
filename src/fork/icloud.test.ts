/** G10: one iCloud mailbox, read-only, and only at Apple. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Account } from "@/types.js";
import { listImapAccountLabels, isImapAccount, shouldUseImap } from "@/services/imapClient.js";
import {
  ADDRESS_ENV,
  connectICloud,
  heldPassword,
  PASSWORD_ENV,
  readOnlyClient,
  takeICloudSettings,
  withICloud,
} from "./icloud.js";
import { connect, serverEnv, scriptsSent, type MailAnswers } from "./builtServer.testFixture.js";
import { CLEANUP_READS } from "./expectedTools.testFixture.js";

const PASSWORD = "abcd-efgh-ijkl-mnop";
const settings = { address: "Pat@mac.com", password: PASSWORD };
const account = (name: string, ...addresses: string[]): Account => ({
  name,
  email: addresses[0],
  addresses,
  enabled: true,
});
const mail = (...accounts: Account[]) => vi.fn(() => ({ accounts, failed: false }));
const home = account("Home", "pat@icloud.com");

describe("the settings", () => {
  const take = (address?: string, password?: string) => {
    const env: NodeJS.ProcessEnv = { [ADDRESS_ENV]: address, [PASSWORD_ENV]: password };
    const taken = takeICloudSettings(env);
    expect(env).toEqual({});
    return taken;
  };

  it("are off when both are missing, blank or never filled in", () => {
    expect(takeICloudSettings({})).toBeUndefined();
    expect(take("", " ")).toBeUndefined();
    expect(take("${user_config.icloud_address}", "${user_config.icloud_password}")).toBeUndefined();
  });

  it("accept an iCloud address and an app-specific password, with or without hyphens", () => {
    expect(take(" Pat@mac.com ", PASSWORD)).toEqual(settings);
    expect(take("pat@me.com", "abcd efgh ijkl mnop")).toHaveProperty("address");
    expect(take("pat@icloud.com", "abcdefghijklmnop")).toHaveProperty("address");
  });

  it.each([
    ["pat@gmail.com", PASSWORD],
    ["pat@mac.com.evil.example", PASSWORD],
    ["pat", PASSWORD],
    ["", PASSWORD],
    ["pat@mac.com", ""],
    ["pat@mac.com", "MyRealPassword1!"],
  ])("report a problem for %j with %j, without repeating the password", (address, password) => {
    const taken = take(address, password);
    expect(taken).toHaveProperty("problem");
    if (password) expect(JSON.stringify(taken)).not.toContain(password);
  });

  it("leave no password for any server when off", () => {
    expect(heldPassword("imap.mail.me.com")).toBeUndefined();
  });
});

describe("signing in", () => {
  it("tries the short name, then the whole address, and stops at the first that works", async () => {
    const short = vi.fn(async () => true);
    await connectICloud(settings, mail(home), short);
    expect(short.mock.calls).toEqual([["Pat", PASSWORD]]);

    const full = vi.fn(async (user: string) => user.includes("@"));
    const result = await connectICloud(settings, mail(home), full);
    expect(full.mock.calls.map(([user]) => user)).toEqual(["Pat", "Pat@mac.com"]);
    expect(result).toHaveProperty("accountsJson", expect.stringContaining('"user":"Pat@mac.com"'));
  });

  it("answers to Mail's name and all three domains, at Apple's server only", async () => {
    const result = await connectICloud(settings, mail(home), async () => true);
    const json = (result as { accountsJson: string }).accountsJson;
    expect(json).not.toContain(PASSWORD);
    const env = { APPLE_MAIL_MCP_IMAP_ACCOUNTS: json };
    expect(listImapAccountLabels(env)).toEqual(["Home"]);
    for (const name of ["Home", "home", "pat@mac.com", "pat@me.com", "pat@icloud.com"]) {
      expect(isImapAccount(name, env), name).toBe(true);
    }
    expect(shouldUseImap("Work", env)).toBe(false);
    for (const { host, port } of JSON.parse(json)) {
      expect([host, port]).toEqual(["imap.mail.me.com", 993]);
    }
  });

  it("does not sign in unless exactly one account in Mail is the same mailbox", async () => {
    const signIn = vi.fn(async () => true);
    for (const accounts of [
      mail(),
      mail(account("Other", "sam@mac.com")),
      mail(account("Work", "pat@example.com")),
      mail(home, account("Copy", "pat@me.com")),
      () => ({ accounts: [], failed: true }),
    ]) {
      expect(await connectICloud(settings, accounts, signIn)).toMatchObject({ final: false });
    }
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe("a tool", () => {
  const run = vi.fn(() => ({ content: [{ type: "text" as const, text: "ran" }] }));
  afterEach(() => run.mockClear());

  it("runs untouched when iCloud is off", () => {
    expect(withICloud(mail(), undefined, {})(run)).toBe(run);
  });

  it("signs in once, even when several are called together", async () => {
    const env: NodeJS.ProcessEnv = {};
    const signIn = vi.fn(async () => true);
    const wrap = withICloud(mail(home), settings, env, signIn);
    await Promise.all([wrap(run)(), wrap(run)()]);
    await wrap(run)();
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(3);
    expect(env.APPLE_MAIL_MCP_IMAP_ACCOUNTS).toContain("Home");
  });

  it("never runs after a refused sign-in, and does not try that password again", async () => {
    const env: NodeJS.ProcessEnv = {};
    const signIn = vi.fn(async () => false);
    const wrap = withICloud(mail(home), settings, env, signIn);
    for (let i = 0; i < 3; i++) {
      const result = await wrap(run)();
      expect(result).toMatchObject({ isError: true });
      expect(JSON.stringify(result)).toContain("Apple refused the sign-in");
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    }
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
    expect(env).toEqual({});
  });

  it("tries again after a network failure", async () => {
    const signIn = vi
      .fn(async () => true)
      .mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ENOTFOUND" }));
    const wrap = withICloud(mail(home), settings, {}, signIn);
    expect(JSON.stringify(await wrap(run)())).toContain("ENOTFOUND");
    expect(await wrap(run)()).not.toHaveProperty("isError");
  });
});

it("the client can only read", async () => {
  const lock = vi.fn(async () => ({ release: () => undefined }));
  const write = vi.fn(async () => true);
  const writes = [
    ...["append", "mailboxCreate", "mailboxDelete", "mailboxRename", "messageCopy"],
    ...["messageDelete", "messageFlagsAdd", "messageFlagsRemove", "messageFlagsSet"],
    ...["messageMove", "setFlagColor"],
  ];
  const client = readOnlyClient({
    getMailboxLock: lock as (path: string, options?: object) => Promise<unknown>,
    ...Object.fromEntries(writes.map((name) => [name, write])),
  }) as Record<string, (...args: unknown[]) => Promise<unknown>>;
  await client.getMailboxLock("INBOX");
  await client.getMailboxLock("INBOX", { readOnly: false });
  expect(lock.mock.calls).toEqual([
    ["INBOX", { readOnly: true }],
    ["INBOX", { readOnly: true }],
  ]);
  for (const name of writes) await expect(client[name](), name).rejects.toThrow("only reads");
  expect(write).not.toHaveBeenCalled();
});

describe("the built server", () => {
  let client: Client | undefined;
  afterEach(async () => {
    await client?.close();
    client = undefined;
  });
  // An account that doesn't match, so nothing here ever contacts Apple.
  const answers: MailAnswers = [["set accountList to {}", "Other\x1fsam@example.com\x1ftrue"]];
  const on = (password = PASSWORD) =>
    serverEnv(
      {
        APPLE_MAIL_MCP_MODE: "cleanup",
        [ADDRESS_ENV]: "pat@mac.com",
        [PASSWORD_ENV]: password,
      },
      undefined,
      answers
    );

  it("only reads while iCloud is on, even in cleanup mode", async () => {
    client = await connect(on());
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(CLEANUP_READS);
  });

  it("only reads, and says why it can't, when the settings are wrong", async () => {
    const env = on("MyRealPassword1!");
    client = await connect(env);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(CLEANUP_READS);
    for (const name of ["list-messages", "health-check", "get-mail-stats"]) {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError, name).toBe(true);
      expect(JSON.stringify(result), name).toContain("not an app-specific password");
      expect(JSON.stringify(result), name).not.toContain("MyRealPassword1!");
    }
    expect(scriptsSent(env)).toBe("");
  });

  it("does not fall back to Mail when the mailbox can't be matched", async () => {
    const env = on();
    client = await connect(env);
    const result = await client.callTool({ name: "search-messages", arguments: { query: "x" } });
    expect(JSON.stringify(result)).toContain("No account in Mail has the iCloud address");
    expect(scriptsSent(env)).not.toContain("messages of");
  });
});
