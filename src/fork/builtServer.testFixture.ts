/** Run the committed bundle the way a host does, with a throwaway home, config file and Mail. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bundle = (name: string) => join(process.cwd(), "build", name);

/** What the fake Mail answers: the first pair whose text appears in the script wins. */
export type MailAnswers = [scriptContains: string, output: string][];

/**
 * Stands in for `osascript`, so these tests cannot reach a real Mail.app. It logs
 * every script it is given, and fails when no answer matches. "hang" never answers.
 */
const FAKE_OSASCRIPT = `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const script = process.argv.slice(3).join("\\n");
appendFileSync(__dirname + "/scripts.log", script + "\\n");
const hit = JSON.parse(readFileSync(__dirname + "/answers.json", "utf8")).find(([t]) => script.includes(t));
if (!hit) { console.error("execution error: fake Mail has no answer (-1)"); process.exit(1); }
if (hit[1] === "hang") setTimeout(() => {}, 60_000);
else process.stdout.write(hit[1]);
`;

/** A minimal environment, so the developer's own settings, files and Mail stay out. */
export function serverEnv(
  extra: Record<string, string> = {},
  configText?: string,
  answers: MailAnswers = []
): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), "amcp-fork-"));
  const config = join(home, "config.json");
  if (configText !== undefined) writeFileSync(config, configText);
  writeFileSync(join(home, "osascript"), FAKE_OSASCRIPT, { mode: 0o755 });
  // Stands in for `open`: records the address instead of starting a browser.
  writeFileSync(join(home, "open"), `#!/bin/sh\nprintf '%s' "$1" > "$HOME/opened.txt"\n`, {
    mode: 0o755,
  });
  writeFileSync(join(home, "answers.json"), JSON.stringify(answers));
  return {
    PATH: `${home}:${process.env.PATH ?? ""}`,
    HOME: home,
    APPLE_MAIL_MCP_CONFIG_FILE: config,
    ...extra,
  };
}

/** Every script the server sent to the fake Mail so far. */
export function scriptsSent(env: Record<string, string>): string {
  const log = join(env.HOME, "scripts.log");
  return existsSync(log) ? readFileSync(log, "utf8") : "";
}

/** The part of a script that moves a message; the server never sends it unless it means to. */
export const MOVE_COMMAND = "move _msg to destMailbox";

/** Text found only in the script that shows the pop-up. */
export const POPUP = "display dialog";

/** Answers for one account whose INBOX goes from `before` to `after` messages in a move the person allows. */
export function mailAnswers(mailboxes: string, moved = 2, before = 10, after = 8): MailAnswers {
  const ok = Array.from({ length: moved }, (_, i) => `${i + 1}\x1fok\x1e`).join("");
  const recon = ["\x1dRECON\x1d", "iCloud", "INBOX", before, after, ""].join("\x1f");
  return [
    [MOVE_COMMAND, `${ok}${recon}\x1e`],
    ["set mbNames to {}", mailboxes],
    ["enabled of account", "true"],
    ["set accountList to {}", "iCloud\x1fa@example.com\x1ftrue"],
    ["set _gpos to {", ok],
    [POPUP, "Move\n"],
  ];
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

export async function connect(
  env: Record<string, string>,
  entry = bundle("index.js")
): Promise<Client> {
  const client = new Client({ name: "fork-guardrail-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env }));
  return client;
}
