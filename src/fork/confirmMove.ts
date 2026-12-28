/**
 * A Mac pop-up a person has to answer before each batch is moved. It comes from this
 * server, so neither the model nor the app's own approval settings can skip it.
 *
 * Fail closed: anything but a click on Move means no.
 *
 * @module fork/confirmMove
 */
import { execFile } from "node:child_process";

/** Closes unanswered before the 60 seconds an MCP client waits by default. */
const POPUP_SECONDS = 45;

/** The text and timeout are arguments, never part of the script. Cancel is the default. */
export const POPUP_SCRIPT = `on run argv
  try
    activate
    set reply to display dialog (item 1 of argv) with title "Apple Mail Tidy" buttons {"Cancel", "Move"} default button "Cancel" cancel button "Cancel" with icon caution giving up after ((item 2 of argv) as integer)
    if gave up of reply then return "gave up"
    return button returned of reply
  on error number -128
    return "cancelled"
  end try
end run`;

export interface MoveRequest {
  ids: string[];
  mailbox: string;
  sourceMailbox: string;
  sourceAccount: string;
}

/** One short line: no line breaks, control characters or text-direction tricks. */
function oneLine(name: string): string {
  const clean = name.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 80)}…` : clean;
}

export function popupText({ ids, mailbox, sourceMailbox, sourceAccount }: MoveRequest): string {
  return [
    `Claude wants to move ${ids.length} message${ids.length === 1 ? "" : "s"} in "${oneLine(sourceAccount)}".`,
    "",
    `From: ${oneLine(sourceMailbox)}`,
    `To: ${oneLine(mailbox)}`,
    "",
    "If you didn't ask for this, click Cancel.",
  ].join("\n");
}

/** Ask. Returns undefined when the person clicked Move, otherwise why nothing may move. */
export function whyNotApproved(
  request: MoveRequest,
  signal?: AbortSignal
): Promise<string | undefined> {
  const stoppedWaiting = "Claude stopped waiting for an answer";
  if (signal?.aborted) return Promise.resolve(stoppedWaiting);
  return new Promise((resolve) => {
    execFile(
      "osascript",
      ["-e", POPUP_SCRIPT, popupText(request), String(POPUP_SECONDS)],
      { signal, timeout: (POPUP_SECONDS + 5) * 1000, killSignal: "SIGKILL" },
      (error, stdout) => {
        const answer = stdout.trim();
        if (signal?.aborted) resolve(stoppedWaiting);
        else if (!error && answer === "Move") resolve(undefined);
        else if (!error && answer === "cancelled") resolve("the person clicked Cancel");
        else if (!error && answer === "gave up") {
          resolve(`nobody answered the pop-up on the Mac within ${POPUP_SECONDS} seconds`);
        } else resolve("the pop-up that asks the person could not be shown");
      }
    );
  });
}
