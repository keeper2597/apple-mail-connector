/**
 * The page where a person empties "To Delete": they mark what to keep, and one button
 * deletes the rest. The model can open the page, but has no tool that deletes.
 *
 * - Only this Mac can reach the page, and every request needs a key made for it.
 * - What can be deleted is fixed when the page opens. Mail that arrives later is not in it.
 * - A Mac pop-up confirms, so a model that can drive a browser still cannot delete.
 * - Kept messages go back first. If any cannot, nothing is deleted.
 *
 * @module fork/review
 */
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { appendLog, inTurn, whyStopped } from "@/fork/changeGuard.js";
import { askPerson } from "@/fork/confirmMove.js";
import { MAX_BATCH_IDS } from "@/fork/policy.js";
import { reviewPage } from "@/fork/reviewPage.js";
import { errorResponse, successResponse, type ToolResponse } from "@/tools/respond.js";
import type { Message, SearchResult } from "@/types.js";

/** The only mailbox this page reads or deletes from. */
export const REVIEW_FOLDER = "To Delete";
/** Most messages one page shows. The rest stay where they are. */
const MAX_SHOWN = 500;
const MAX_TEXT = 20_000;
const MAX_REQUEST_BYTES = 64 * 1024;
const POPUP_SECONDS = 120;
/** An unused page stops working after this long. */
const IDLE_MS = 30 * 60 * 1000;

export interface ReviewDeps {
  hasAccount(account: string): boolean;
  mailboxes(account: string): {
    mailboxes: { name: string; messageCount: number }[];
    failed: boolean;
    error?: string;
  };
  list(account: string, limit: number): SearchResult;
  read(account: string, id: string): string | undefined;
  /** Move up to 25 messages from the review folder to the inbox. */
  putBack(account: string, ids: string[]): Promise<ToolResponse>;
  /** Delete up to 25 messages from the review folder. */
  remove(account: string, ids: string[]): Promise<ToolResponse>;
}

interface Session {
  account: string;
  messages: Message[];
  /** How many the folder held beyond those shown. */
  notShown: number;
  state: "open" | "busy" | "done";
}

export interface Outcome {
  /** False only when nothing changed and the person can try again. */
  finished: boolean;
  deleted: number;
  kept: number;
  problem?: string;
}

const plural = (n: number) => `${n} message${n === 1 ? "" : "s"}`;
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function batches(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_BATCH_IDS) out.push(ids.slice(i, i + MAX_BATCH_IDS));
  return out;
}

/** How many a batch really changed. A result that does not say counts as none. */
function succeeded(result: ToolResponse): number {
  const { success } = (result.structuredContent ?? {}) as { success?: unknown };
  return typeof success === "number" ? success : 0;
}

export function confirmText(account: string, remove: number, keep: number): string {
  const lines: string[] = [];
  if (remove) lines.push(`Delete ${plural(remove)} from "${REVIEW_FOLDER}" in "${account}"?`);
  if (keep) lines.push(`Put ${plural(keep)} back in the Inbox${remove ? "." : "?"}`);
  return [...lines, "", "If you didn't ask for this, click Cancel."].join("\n");
}

/** Ask the person, put back what they keep, then delete the rest. */
export async function finishReview(
  deps: ReviewDeps,
  account: string,
  keep: string[],
  remove: string[],
  signal?: AbortSignal
): Promise<Outcome> {
  const unchanged = (problem: string): Outcome => ({
    finished: false,
    deleted: 0,
    kept: 0,
    problem,
  });
  const stopped = whyStopped();
  if (stopped) return unchanged(stopped);

  const tool = "review-page";
  let refusal: string | undefined;
  try {
    appendLog({ event: "review-requested", tool, args: { account, keep, remove } });
    const button = remove.length ? "Delete" : "Put Back";
    const text = confirmText(account, remove.length, keep.length);
    refusal = await askPerson(text, button, POPUP_SECONDS, signal);
    appendLog({
      event: refusal ? "review-not-approved" : "review-approved",
      tool,
      reason: refusal,
    });
  } catch (error) {
    return unchanged(`Nothing was changed: the log could not be written (${reason(error)}).`);
  }
  if (refusal) return unchanged(`Nothing was changed: ${refusal}.`);

  const outcome: Outcome = { finished: true, deleted: 0, kept: 0 };
  try {
    for (const ids of batches(keep)) {
      const result = await deps.putBack(account, ids);
      const moved = succeeded(result);
      outcome.kept += moved;
      if (moved !== ids.length || whyStopped()) {
        outcome.problem =
          whyStopped() ??
          "Some messages could not be put back in the Inbox, so nothing was deleted.";
        break;
      }
    }
    for (const ids of outcome.problem ? [] : batches(remove)) {
      const removed = succeeded(await deps.remove(account, ids));
      outcome.deleted += removed;
      outcome.problem = whyStopped();
      if (outcome.problem) break;
    }
    if (!outcome.problem && outcome.deleted < remove.length) {
      outcome.problem = `${plural(remove.length - outcome.deleted)} could not be deleted.`;
    }
  } catch (error) {
    outcome.problem = `Something went wrong, so it stopped early (${reason(error)}).`;
  }
  try {
    appendLog({ event: "review-finished", tool, ...outcome });
  } catch (error) {
    outcome.problem = [outcome.problem, `The log could not be written (${reason(error)}).`]
      .filter(Boolean)
      .join(" ");
  }
  return outcome;
}

let current: { server: Server; session: Session } | undefined;

function closeCurrent(): void {
  current?.server.close();
  current?.server.closeAllConnections();
  current = undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new Error("Request too large");
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || typeof body !== "object") throw new Error("Expected an object");
  return body as Record<string, unknown>;
}

/** Start the page's server on this Mac only. Returns the address, key included. */
export async function serveReview(deps: ReviewDeps, session: Session): Promise<string> {
  const key = randomBytes(32).toString("hex");
  const byId = new Map(session.messages.map((m) => [m.id, m]));
  let host = "";

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // A page on another site can point its own name at this address; the Host gives it away.
    if (req.headers.host !== host) return send(res, 403, { problem: "Wrong address" });
    if (req.method === "GET" && req.url === "/") {
      const nonce = randomBytes(16).toString("hex");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
          `connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(reviewPage(nonce));
      return;
    }
    const given = Buffer.from(String(req.headers["x-review-key"] ?? ""));
    if (given.length !== key.length || !timingSafeEqual(given, Buffer.from(key))) {
      return send(res, 403, { problem: "This page is no longer valid" });
    }
    if (req.method !== "POST") return send(res, 405, { problem: "Not allowed" });
    idle.refresh();
    if (session.state === "done") return send(res, 409, { problem: "Already finished" });

    if (req.url === "/list") {
      return send(res, 200, {
        account: session.account,
        notShown: session.notShown,
        messages: session.messages.map(({ id, subject, sender, dateReceived }) => ({
          id,
          subject,
          sender,
          date: Number.isNaN(dateReceived.getTime()) ? null : dateReceived.toISOString(),
        })),
      });
    }
    const body = await readJson(req);
    if (req.url === "/read") {
      if (typeof body.id !== "string" || !byId.has(body.id)) {
        return send(res, 404, { problem: "That message is not on this page" });
      }
      const text = deps.read(session.account, body.id);
      if (text === undefined) return send(res, 200, { problem: "This message can't be shown." });
      return send(res, 200, { text: text.slice(0, MAX_TEXT), cut: text.length > MAX_TEXT });
    }
    if (req.url === "/finish") {
      // The page also says how many it was showing, so a stale or partial page is refused.
      const { keep, shown } = body;
      if (
        !Array.isArray(keep) ||
        shown !== byId.size ||
        new Set(keep).size !== keep.length ||
        !keep.every((id) => typeof id === "string" && byId.has(id))
      ) {
        return send(res, 400, { problem: "Nothing was changed: the list didn't match." });
      }
      if (session.state !== "open") return send(res, 409, { problem: "Already working on it" });
      session.state = "busy";
      const closed = new AbortController();
      res.on("close", () => closed.abort());
      const kept = new Set(keep as string[]);
      const remove = [...byId.keys()].filter((id) => !kept.has(id));
      let outcome: Outcome | undefined;
      try {
        outcome = await inTurn(() =>
          finishReview(deps, session.account, [...kept], remove, closed.signal)
        );
      } finally {
        session.state = outcome?.finished === false ? "open" : "done";
      }
      return send(res, 200, outcome);
    }
    return send(res, 404, { problem: "Not found" });
  };

  const server = createServer((req, res) => {
    answer(req, res).catch((error) => {
      console.error(`Review page: ${reason(error)}`);
      if (!res.headersSent) send(res, 400, { problem: "Something went wrong." });
      else res.end();
    });
  });
  const idle = setTimeout(() => {
    if (session.state !== "busy") server.close();
    else idle.refresh();
  }, IDLE_MS);
  idle.unref();
  server.on("close", () => clearTimeout(idle));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  current = { server, session };
  // After "#", so the browser never sends it or puts it in a referrer.
  return `http://${host}/#${key}`;
}

/** The review-to-delete tool: list the folder, start the page and open the browser. */
export async function openReview(deps: ReviewDeps, account: string): Promise<ToolResponse> {
  if (current?.session.state === "busy") {
    return errorResponse("The review page is still working. Wait for the person to finish there.");
  }
  if (!deps.hasAccount(account)) {
    return errorResponse(`There is no account "${account}". Use list-accounts for the exact name.`);
  }
  const { mailboxes, failed, error } = deps.mailboxes(account);
  if (failed) return errorResponse(`Mail could not list the folders in "${account}" (${error}).`);
  const folder = mailboxes.find((m) => m.name === REVIEW_FOLDER);
  if (!folder) {
    return errorResponse(
      `"${account}" has no "${REVIEW_FOLDER}" mailbox. The person can make one in Mail.`
    );
  }
  const { messages, diagnostics } = deps.list(account, MAX_SHOWN);
  if (diagnostics.partial) {
    return errorResponse(`Mail could not read all of "${REVIEW_FOLDER}". Try again in a minute.`);
  }
  if (messages.length === 0) return successResponse(`"${REVIEW_FOLDER}" is empty.`, { shown: 0 });

  closeCurrent();
  const notShown = Math.max(0, folder.messageCount - messages.length);
  const url = await serveReview(deps, { account, messages, notShown, state: "open" });
  const problem = await new Promise<Error | null>((resolve) =>
    execFile("open", [url], { timeout: 15_000 }, resolve)
  );
  if (problem) {
    closeCurrent();
    return errorResponse("The page could not be opened in the web browser.");
  }
  // The address is left out: it holds the key, and only the person should use the page.
  return successResponse(
    `Opened a page in the person's web browser showing ${plural(messages.length)} from ` +
      `"${REVIEW_FOLDER}". They choose what to keep and confirm there. Nothing has been deleted.`,
    { shown: messages.length }
  );
}
