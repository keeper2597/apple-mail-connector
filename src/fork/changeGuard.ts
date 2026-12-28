/**
 * G5: a log of every move, a pop-up a person answers first, and a circuit breaker that stops all changes when a
 * move takes more messages out of a mailbox than it was asked to.
 *
 * @module fork/changeGuard
 */
import {
  closeSync,
  constants,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  AUDIT_LOG_ENV,
  AUDIT_SNAPSHOT_CHUNK_ENV,
  AUDIT_SNAPSHOT_MAX_ENV,
  AUDIT_SUBJECTS_ENV,
  type DestructiveOpReport,
} from "@/services/auditLog.js";
import { whyNotApproved, type MoveRequest } from "@/fork/confirmMove.js";
import { errorResponse, type ToolResponse } from "@/tools/respond.js";
import { CLEANUP_READ_TOOLS } from "@/utils/toolMode.js";

export const LOG_PATH = join(homedir(), "Library/Logs/apple-mail-connector/audit.ndjson");
/** While this file exists, nothing can be changed. Only a person removes it. */
export const STOP_PATH = join(
  homedir(),
  "Library/Application Support/apple-mail-connector/changes-stopped.json"
);
/** Rotate at this size, keeping audit.ndjson, .1 and .2. */
export const MAX_LOG_BYTES = 10 * 1024 * 1024;

const MOVE_TOOL = "batch-move-messages";

/** Fix the audit log's settings, whatever the environment asked for. */
export function pinAuditSettings(env: NodeJS.ProcessEnv): void {
  env[AUDIT_LOG_ENV] = LOG_PATH;
  delete env[AUDIT_SUBJECTS_ENV];
  delete env[AUDIT_SNAPSHOT_MAX_ENV];
  delete env[AUDIT_SNAPSHOT_CHUNK_ENV];
}

/** lstat, with a missing file as undefined; any other failure throws. */
function statOrMissing(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Write one owner-only file, never through a symlink. Throws on any failure. */
function writePrivate(path: string, text: string, flags: number): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(
    path,
    flags | constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600
  );
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Add one line to the log, or throw. */
export function appendLog(record: Record<string, unknown>): void {
  if ((statOrMissing(LOG_PATH)?.size ?? 0) >= MAX_LOG_BYTES) {
    if (statOrMissing(`${LOG_PATH}.1`)) renameSync(`${LOG_PATH}.1`, `${LOG_PATH}.2`);
    renameSync(LOG_PATH, `${LOG_PATH}.1`);
  }
  const line = JSON.stringify({ ts: new Date().toISOString(), ...record });
  writePrivate(LOG_PATH, `${line}\n`, constants.O_APPEND);
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Set when this process trips, so removing the file also takes a restart. */
let stopped = false;

const HOW_TO_RESUME =
  `Reading still works. A person should check the log at ${LOG_PATH}. To allow changes again, ` +
  `they quit Claude, delete ${STOP_PATH}, and reopen Claude.`;

/** Why changes are not allowed right now, or undefined when they are. */
export function whyStopped(): string | undefined {
  try {
    if (!stopped && !statOrMissing(STOP_PATH)) return undefined;
  } catch (error) {
    return `Nothing was changed: could not check whether changes are stopped (${reason(error)}).`;
  }
  return (
    `Nothing was changed. All changes are stopped because an earlier move took more messages ` +
    `out of a mailbox than requested. ${HOW_TO_RESUME}`
  );
}

/**
 * Look at what a move did. Stops all changes if more messages left than were
 * requested, and returns what the person has to be told.
 */
export function checkMoveReport(report: DestructiveOpReport): string[] {
  const warnings: string[] = [];
  const over = report.countDeltas.filter((d) => d.status === "over");
  if (over.length > 0) {
    stopped = true;
    let unsaved = "";
    try {
      const text = JSON.stringify({ ts: new Date().toISOString(), countDeltas: over }, null, 2);
      writePrivate(STOP_PATH, `${text}\n`, constants.O_TRUNC);
    } catch (error) {
      unsaved =
        ` This stop could not be saved (${reason(error)}), so restarting Claude would lift it. ` +
        `Don't restart until the log has been checked.`;
    }
    const counts = over.map(
      (d) => `${d.observed} left "${d.mailbox}" in "${d.account}" but ${d.expected} were moved`
    );
    warnings.push(
      `⚠️ ALL CHANGES ARE NOW STOPPED. More messages left a mailbox than requested: ` +
        `${counts.join("; ")}. This can also happen when mail is moved or deleted somewhere else ` +
        `at the same moment, such as on a phone or by a mail rule. ${HOW_TO_RESUME}${unsaved}`
    );
  }
  for (const c of report.collateral) {
    if (c.snapshot === "ok") continue;
    warnings.push(
      `Note: the log cannot fully name which messages left "${c.mailbox}" in "${c.account}" ` +
        `(${c.snapshot}: ${c.skipReason ?? "no reason given"}). The message count was still checked.`
    );
  }
  return warnings;
}

let lastChange: Promise<unknown> = Promise.resolve();

/** Run one change after any already running. Whoever calls this checks whyStopped() inside. */
export function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const turn = lastChange.then(change);
  lastChange = turn.catch(() => undefined);
  return turn;
}

/**
 * Wrap a tool that can change mail; anything not known to be a read counts.
 * Changes run one at a time and are checked when their turn comes, so one that
 * was already waiting when a move trips the breaker is refused too.
 */
export function guardChange<A extends unknown[]>(
  tool: string,
  run: (...args: A) => ToolResponse | Promise<ToolResponse>
): (...args: A) => ToolResponse | Promise<ToolResponse> {
  if (CLEANUP_READ_TOOLS.has(tool)) return run;
  return (...args) =>
    inTurn(async () => {
      const refusal = whyStopped();
      if (refusal) return errorResponse(refusal);
      return tool === MOVE_TOOL
        ? approvedMove(tool, args[0] as MoveRequest, args[1], () => run(...args))
        : run(...args);
    });
}

/**
 * Run a move only if a person allows it in the pop-up. Logged before asking, which
 * proves the log is writable, then with the answer, and again after.
 */
async function approvedMove(
  tool: string,
  args: MoveRequest,
  extra: unknown,
  run: () => ToolResponse | Promise<ToolResponse>
): Promise<ToolResponse> {
  let refusal: string | undefined;
  try {
    appendLog({ event: "move-requested", tool, args });
    refusal = await whyNotApproved(args, (extra as { signal?: AbortSignal } | undefined)?.signal);
    appendLog({ event: refusal ? "move-not-approved" : "move-approved", tool, reason: refusal });
  } catch (error) {
    return errorResponse(
      `Nothing was moved: the log at ${LOG_PATH} could not be written (${reason(error)}).`
    );
  }
  if (refusal) {
    return errorResponse(
      `Nothing was moved: ${refusal}. Tell the person, and don't try again unless they ask.`
    );
  }
  const result = await run();
  const message = result.content.map((c) => c.text).join("\n");
  try {
    appendLog({ event: "move-finished", tool, failed: "isError" in result, message });
  } catch (error) {
    const text = `⚠️ The result of this move could not be written to the log (${reason(error)}).`;
    return { ...result, content: [...result.content, { type: "text" as const, text }] };
  }
  return result;
}
