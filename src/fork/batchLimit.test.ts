/** G3: at most 25 messages per call. */
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { BATCH_IDS_SCHEMA } from "@/schemas.js";
import { connect, serverEnv } from "./builtServer.testFixture.js";

const ids = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));

let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});

describe("batch size", () => {
  it("accepts 25 ids and rejects 26", () => {
    expect(BATCH_IDS_SCHEMA.safeParse(ids(25)).success).toBe(true);
    expect(BATCH_IDS_SCHEMA.safeParse(ids(26)).success).toBe(false);
  });

  // Only the rejected size goes to the server: an accepted call would act on real mail.
  it("every batch tool on the built server advertises 25 and rejects 26", async () => {
    client = await connect(serverEnv());
    const batch = (await client.listTools()).tools.filter((t) => t.inputSchema.properties?.ids);
    expect(batch.length).toBeGreaterThanOrEqual(5);
    for (const tool of batch) {
      expect(tool.inputSchema.properties!.ids, tool.name).toMatchObject({ maxItems: 25 });
      expect(tool.description, tool.name).not.toMatch(/1–100/);
      const result = await client.callTool({
        name: tool.name,
        arguments: {
          ids: ids(26),
          mailbox: "No Such Mailbox",
          account: "No Such Account",
          sourceMailbox: "No Such Mailbox",
          sourceAccount: "No Such Account",
        },
      });
      expect(result.isError, tool.name).toBe(true);
      expect(JSON.stringify(result.content), tool.name).toContain("more than 25");
    }
  });
});
