/** G7: unused backends stay unreachable, and the config file cannot set just anything. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadFileConfig } from "@/services/fileConfig.js";
import { connect, runBundle, serverEnv } from "./builtServer.testFixture.js";

let client: Client | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await client?.close();
  client = undefined;
});

describe("startup refuses unsupported backends", () => {
  it.each([
    ["APPLE_MAIL_MCP_IMAP_USER", "secret-value"],
    ["APPLE_MAIL_MCP_IMAP_ACCOUNTS", "[]"],
    ["APPLE_MAIL_MCP_IMAP_SOMETHING_NEW", "1"],
    ["APPLE_MAIL_MCP_SMTP_HOST", "secret-value"],
    ["APPLE_MAIL_MCP_ENVELOPE_INDEX", "1"],
    ["APPLE_MAIL_MCP_BODY_INDEX", "0"],
    ["APPLE_MAIL_MCP_BODY_INDEX_FILE", "/tmp/x"],
    ["APPLE_MAIL_MCP_MAIL_DIR", "/tmp/x"],
  ])("%s, in the environment, the config file or nested inside it", (key, value) => {
    for (const env of [
      serverEnv({ [key]: value }),
      serverEnv({}, JSON.stringify({ [key]: value })),
      serverEnv({}, JSON.stringify({ env: { [key]: value } })),
    ]) {
      const { status, stderr } = runBundle("index.js", env);
      expect(status).toBe(1);
      expect(stderr).toContain("does not support IMAP, SMTP or the local mail indexes");
      expect(stderr).not.toContain("secret-value");
    }
  });

  it("but treats a blank variable as unset", () => {
    expect(runBundle("index.js", serverEnv({ APPLE_MAIL_MCP_IMAP_USER: "" })).status).toBe(0);
  });
});

it("every offered tool that takes message ids refuses imap: ids", async () => {
  client = await connect(serverEnv());
  const tools = (await client.listTools()).tools.filter(
    ({ inputSchema: { properties } }) => properties?.id || properties?.ids
  );
  expect(tools.length).toBeGreaterThanOrEqual(14);
  for (const { name } of tools) {
    const result = await client.callTool({
      name,
      arguments: {
        id: "imap:YWJj",
        ids: ["imap:YWJj"],
        mailbox: "No Such Mailbox",
        account: "No Such Account",
      },
    });
    expect(result.isError, name).toBe(true);
    expect(JSON.stringify(result.content), name).toContain("imap: ids are not supported");
  }
});

it("a config file cannot set NODE_OPTIONS, PATH or any other unlisted key", () => {
  const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const file = join(mkdtempSync(join(tmpdir(), "amcp-keys-")), "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      NODE_OPTIONS: "--require /tmp/evil.js",
      PATH: "/tmp/evil",
      DEBUG: "1",
      APPLE_MAIL_MCP_AUDIT_LOG: "/dev/null",
      APPLE_MAIL_MCP_AUDIT_SUBJECTS: "1",
      APPLE_MAIL_MCP_MODE: "read_only",
    })
  );
  const env: NodeJS.ProcessEnv = {};
  expect(loadFileConfig(env, file)).toEqual(["APPLE_MAIL_MCP_MODE"]);
  expect(env).toEqual({ APPLE_MAIL_MCP_MODE: "read_only" });
  expect(warn).toHaveBeenCalledTimes(5);
});

it("the package is marked private, so npm refuses to publish it", () => {
  expect(JSON.parse(readFileSync("package.json", "utf8")).private).toBe(true);
});
