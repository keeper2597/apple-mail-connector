/** Run the committed bundle the way a host does, with a throwaway config file. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bundle = (name: string) => join(process.cwd(), "build", name);

/** A minimal environment, so the developer's own settings and config stay out. */
export function serverEnv(
  extra: Record<string, string> = {},
  configText?: string
): Record<string, string> {
  const config = join(mkdtempSync(join(tmpdir(), "amcp-fork-")), "config.json");
  if (configText !== undefined) writeFileSync(config, configText);
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    APPLE_MAIL_MCP_CONFIG_FILE: config,
    ...extra,
  };
}

/** Run a bundle to completion. stdin is closed, so a server that does start exits 0. */
export function runBundle(name: string, env: Record<string, string>, args: string[] = []) {
  const { status, stderr } = spawnSync(process.execPath, [bundle(name), ...args], {
    env,
    input: "",
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status, stderr };
}

export async function connect(env: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "fork-guardrail-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [bundle("index.js")], env })
  );
  return client;
}
