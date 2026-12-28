/** G1: `cleanup` offers exactly the reviewed tools, compared with a hard-coded copy. */
import { describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppleMailManager } from "@/services/appleMailManager.js";
import { registerResourcesAndPrompts } from "@/tools/resourcesAndPrompts.js";
import {
  CLEANUP_TOOLS,
  READ_ONLY_TOOLS,
  SENDING_TOOLS,
  WRITING_TOOLS,
  isToolAllowed,
  type ToolMode,
} from "@/utils/toolMode.js";
import { CLEANUP, CLEANUP_READS } from "./expectedTools.testFixture.js";

const everyTool = [...SENDING_TOOLS, ...READ_ONLY_TOOLS, ...WRITING_TOOLS];
const offered = (mode: ToolMode) => everyTool.filter((name) => isToolAllowed(name, mode)).sort();

describe("cleanup tool list", () => {
  it("is exactly the reviewed list", () => {
    expect([...CLEANUP_TOOLS].sort()).toEqual(CLEANUP);
    expect(offered("cleanup")).toEqual(CLEANUP);
  });

  it("read_only offers only the reads from that list", () => {
    expect(offered("read_only")).toEqual(CLEANUP_READS);
  });

  it("keeps an unknown (newly added upstream) tool off", () => {
    expect(isToolAllowed("some-future-tool", "cleanup")).toBe(false);
    expect(isToolAllowed("some-future-tool", "read_only")).toBe(false);
  });

  it.each(["cleanup", "read_only"] as const)(
    "%s drops the templates resource and the prompts that suggest sending or deleting",
    (mode) => {
      const server = new McpServer({ name: "test", version: "0" });
      const resources = vi.spyOn(server, "registerResource");
      const prompts = vi.spyOn(server, "registerPrompt");
      registerResourcesAndPrompts(server, {} as AppleMailManager, (t) => isToolAllowed(t, mode));
      const enabled = (spy: typeof resources | typeof prompts) =>
        spy.mock.calls.filter((_, i) => spy.mock.results[i].value.enabled).map(([name]) => name);
      expect(enabled(resources)).toEqual(["accounts", "mailboxes"]);
      expect(enabled(prompts)).toEqual(["weekly-summary"]);
    }
  );
});
