/** G1 + G2 against the built server: what is offered, and that nothing unlocks more. */
import { chmodSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { EX_CONFIG, runCli } from "@/cli.js";
import { connect, runBundle, serverEnv } from "./builtServer.testFixture.js";
import { CLEANUP, CLEANUP_READS } from "./expectedTools.testFixture.js";

const MODE = "APPLE_MAIL_MCP_MODE";
const SEND = ["--from", "a@example.com", "--to", "b@example.com", "--subject", "x"].concat([
  "--body-file",
  "/dev/null",
]);

let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});
const toolNames = async () => (await client!.listTools()).tools.map((t) => t.name).sort();

describe("the built server's tool list", () => {
  it("is exactly the cleanup list by default, and hidden tools cannot be called", async () => {
    client = await connect(serverEnv());
    expect(await toolNames()).toEqual(CLEANUP);
    for (const name of ["send-email", "delete-message", "create-rule", "move-message"]) {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError, name).toBe(true);
      expect(JSON.stringify(result.content), name).toContain("disabled");
    }
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(["weekly-summary"]);
    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual(["mail://accounts"]);
  });

  it("is only the reads in read_only, from the environment or the config file", async () => {
    client = await connect(serverEnv({ [MODE]: "read_only" }));
    expect(await toolNames()).toEqual(CLEANUP_READS);
    await client.close();
    client = await connect(serverEnv({}, JSON.stringify({ [MODE]: "read_only" })));
    expect(await toolNames()).toEqual(CLEANUP_READS);
  });
});

describe("startup refuses", () => {
  it.each(["full", "no_send", "FULL", "clenup"])("mode %s", (mode) => {
    for (const env of [
      serverEnv({ [MODE]: mode }),
      serverEnv({}, JSON.stringify({ [MODE]: mode })),
    ]) {
      const { status, stderr } = runBundle("index.js", env);
      expect(status).toBe(1);
      expect(stderr).toContain("locked to the modes cleanup and read_only");
    }
  });

  it.each(["{ not json", "[]", '"text"', "null", ""])("the unusable config %j", (text) => {
    // Even with a valid mode in the environment: the file may ask for something stricter.
    const { status, stderr } = runBundle("index.js", serverEnv({ [MODE]: "cleanup" }, text));
    expect(status).toBe(1);
    expect(stderr).toContain("config file");
  });

  it("a config file it has no permission to read", () => {
    const env = serverEnv({ [MODE]: "cleanup" }, "{}");
    chmodSync(env.APPLE_MAIL_MCP_CONFIG_FILE, 0);
    const { status, stderr } = runBundle("index.js", env);
    expect(status).toBe(1);
    expect(stderr).toContain("could not be read (EACCES)");
  });

  it("nothing when the configuration is fine", () => {
    expect(runBundle("index.js", serverEnv()).status).toBe(0);
  });
});

describe("apple-mail-send", () => {
  it.each([undefined, "cleanup", "read_only", "no_send", "full", "typo"])(
    "never sends with mode %s",
    async (mode) => {
      const send = vi.fn();
      const env = mode === undefined ? {} : { [MODE]: mode };
      const code = await runCli(SEND, { send, env, stderr: () => undefined });
      expect(code).toBe(EX_CONFIG);
      expect(send).not.toHaveBeenCalled();
    }
  );

  it("refuses from the built command too, with SMTP configured", () => {
    const smtp = {
      APPLE_MAIL_MCP_SMTP_HOST: "127.0.0.1",
      APPLE_MAIL_MCP_SMTP_USER: "a@example.com",
      APPLE_MAIL_MCP_SMTP_PASSWORD: "x",
    };
    for (const mode of ["cleanup", "full"]) {
      const { status, stderr } = runBundle("cli.js", serverEnv({ ...smtp, [MODE]: mode }), SEND);
      expect(status).toBe(EX_CONFIG);
      expect(stderr).toMatch(/does not allow sending|locked to the modes/);
    }
  });
});
