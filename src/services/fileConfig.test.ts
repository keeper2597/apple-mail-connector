import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { loadFileConfig, fileConfigPath } from "@/services/fileConfig.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amcp-cfg-"));
  file = join(dir, "config.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("loadFileConfig (2.1.1)", () => {
  it("applies file values for keys not already in env", () => {
    writeFileSync(
      file,
      JSON.stringify({
        APPLE_MAIL_MCP_DEFAULT_ACCOUNT: "me@x.com",
        APPLE_MAIL_MCP_MODE: "read_only",
      })
    );
    const env: NodeJS.ProcessEnv = {};
    const applied = loadFileConfig(env, file);
    expect(env.APPLE_MAIL_MCP_DEFAULT_ACCOUNT).toBe("me@x.com");
    expect(env.APPLE_MAIL_MCP_MODE).toBe("read_only");
    expect(applied.sort()).toEqual(["APPLE_MAIL_MCP_DEFAULT_ACCOUNT", "APPLE_MAIL_MCP_MODE"]);
  });

  it("never overrides a value already set in the environment", () => {
    writeFileSync(file, JSON.stringify({ APPLE_MAIL_MCP_DEFAULT_ACCOUNT: "file@x.com" }));
    const env: NodeJS.ProcessEnv = { APPLE_MAIL_MCP_DEFAULT_ACCOUNT: "env@x.com" };
    loadFileConfig(env, file);
    expect(env.APPLE_MAIL_MCP_DEFAULT_ACCOUNT).toBe("env@x.com");
  });

  it("treats empty-string env as unset and fills it", () => {
    writeFileSync(file, JSON.stringify({ APPLE_MAIL_MCP_DEFAULT_ACCOUNT: "Home" }));
    const env: NodeJS.ProcessEnv = { APPLE_MAIL_MCP_DEFAULT_ACCOUNT: "" };
    loadFileConfig(env, file);
    expect(env.APPLE_MAIL_MCP_DEFAULT_ACCOUNT).toBe("Home");
  });

  it("ignores non-string values", () => {
    writeFileSync(
      file,
      JSON.stringify({
        APPLE_MAIL_MCP_MODE: "read_only",
        APPLE_MAIL_MCP_DEFAULT_ACCOUNT: 5,
        APPLE_MAIL_MCP_MAX_BUFFER: true,
        APPLE_MAIL_MCP_STATS_BUDGET_MS: { x: 1 },
      })
    );
    const env: NodeJS.ProcessEnv = {};
    const applied = loadFileConfig(env, file);
    expect(applied).toEqual(["APPLE_MAIL_MCP_MODE"]);
  });

  it("tolerates a missing file and a corrupt file", () => {
    expect(loadFileConfig({}, join(dir, "nope.json"))).toEqual([]);
    writeFileSync(file, "{ not json");
    expect(loadFileConfig({}, file)).toEqual([]);
  });

  it("defaults the path to the app-support dir, honoring the override env", () => {
    expect(fileConfigPath({})).toMatch(/apple-mail-mcp\/config\.json$/);
    expect(fileConfigPath({ APPLE_MAIL_MCP_CONFIG_FILE: "/tmp/x.json" })).toBe("/tmp/x.json");
  });
});
