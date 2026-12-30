/** The Claude desktop extension: what is in it, and what it does once unpacked. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { connect, serverEnv } from "./builtServer.testFixture.js";
import { CLEANUP, CLEANUP_READS } from "./expectedTools.testFixture.js";

const FILES = ["LICENSE", "build/index.js", "manifest.json", "package.json", "start.mjs"];

/** Build the package into a new folder. "--allow-dirty": tests run before a commit too. */
function pack(): string {
  const out = join(mkdtempSync(join(tmpdir(), "amcp-pack-")), "test.mcpb");
  execFileSync("bash", ["scripts/fork/package.sh", "--allow-dirty", out], { stdio: "pipe" });
  return out;
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

let packed: string;
let dir: string;
const read = (name: string) => readFileSync(join(dir, name), "utf8");

beforeAll(() => {
  packed = pack();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amcp-unpacked-")));
  execFileSync("unzip", ["-q", packed, "-d", dir]);
});

describe("package contents", () => {
  it("holds only the reviewed files", () => {
    const names = execFileSync("unzip", ["-Z1", packed], { encoding: "utf8" });
    expect(names.trim().split("\n").sort()).toEqual(FILES);
  });

  it("carries the committed bundle and license unchanged", () => {
    expect(sha256(join(dir, "build/index.js"))).toBe(sha256("build/index.js"));
    expect(sha256(join(dir, "LICENSE"))).toBe(sha256("LICENSE"));
  });

  it("gives the same hash each time it is built", async () => {
    // Zip times have a two-second step, so wait for a different one.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(sha256(pack())).toBe(sha256(packed));
  });

  it("names the 22 tools and no others", () => {
    const { tools, tools_generated } = JSON.parse(read("manifest.json"));
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(CLEANUP);
    expect(tools_generated).toBe(false);
  });

  it("has three settings, all off by default, and runs on macOS only", () => {
    const manifest = JSON.parse(read("manifest.json"));
    expect(Object.keys(manifest.user_config)).toEqual([
      "allow_changes",
      "icloud_address",
      "icloud_password",
    ]);
    expect(manifest.user_config.icloud_address).toMatchObject({ type: "string", default: "" });
    expect(manifest.user_config.icloud_password).toMatchObject({ sensitive: true, default: "" });
    expect(manifest.user_config.allow_changes).toMatchObject({ type: "boolean", default: false });
    expect(manifest.compatibility.platforms).toEqual(["darwin"]);
    expect(manifest.server.mcp_config).toEqual({
      command: "node",
      args: ["${__dirname}/start.mjs"],
      env: {
        APPLE_MAIL_CONNECTOR_ALLOW_CHANGES: "${user_config.allow_changes}",
        APPLE_MAIL_CONNECTOR_ICLOUD_ADDRESS: "${user_config.icloud_address}",
        APPLE_MAIL_CONNECTOR_ICLOUD_PASSWORD: "${user_config.icloud_password}",
      },
    });
  });
});

describe("the unpacked extension", () => {
  async function toolsWith(extra: Record<string, string>, config?: string): Promise<string[]> {
    const client = await connect(serverEnv(extra, config), join(dir, "start.mjs"));
    try {
      return (await client.listTools()).tools.map((t) => t.name).sort();
    } finally {
      await client.close();
    }
  }
  const KEY = "APPLE_MAIL_CONNECTOR_ALLOW_CHANGES";

  it("offers the change tools only when the setting is on", async () => {
    expect(await toolsWith({ [KEY]: "true" })).toEqual(CLEANUP);
    expect(await toolsWith({ [KEY]: "false" })).toEqual(CLEANUP_READS);
  });

  it.each([
    ["missing", {}],
    ["blank", { [KEY]: "" }],
    ["never filled in", { [KEY]: "${user_config.allow_changes}" }],
    ["misspelled", { [KEY]: "TRUE " }],
  ])("only reads when the setting is %s", async (_name, extra) => {
    expect(await toolsWith(extra)).toEqual(CLEANUP_READS);
  });

  it("does not let a stray mode setting or config file turn changes on", async () => {
    const cleanup = { APPLE_MAIL_MCP_MODE: "cleanup" };
    expect(await toolsWith(cleanup, JSON.stringify(cleanup))).toEqual(CLEANUP_READS);
  });
});
