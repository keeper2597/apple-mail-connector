/**
 * A Mac pop-up a person has to answer before mail is moved or deleted. It comes from this
 * server, so neither the model nor the app's own approval settings can skip it.
 *
 * Fail closed: anything but a click on the named button means no.
 *
 * @module fork/confirmMove
 */
import { execFile } from "node:child_process";

/** Closes unanswered before the 60 seconds an MCP client waits by default. */
const POPUP_SECONDS = 45;

/** The text, timeout and button are arguments, never part of the script. Cancel is the default. */
export const POPUP_SCRIPT = `on run argv
  try
    activate
    set reply to display dialog (item 1 of argv) with title "Apple Mail Tidy" buttons {"Cancel", item 3 of argv} default button "Cancel" cancel button "Cancel" with icon caution giving up after ((item 2 of argv) as integer)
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

/** Ask before a move. Returns undefined when the person clicked Move, otherwise why not. */
export const whyNotApproved = (request: MoveRequest, signal?: AbortSignal) =>
  askPerson(popupText(request), "Move", POPUP_SECONDS, signal);

/** Ask. Returns undefined when the person clicked `button`, otherwise why nothing may change. */
export function askPerson(
  text: string,
  button: string,
  seconds: number,
  signal?: AbortSignal
): Promise<string | undefined> {
  const stoppedWaiting = "Claude stopped waiting for an answer";
  if (signal?.aborted) return Promise.resolve(stoppedWaiting);
  return new Promise((resolve) => {
    execFile(
      "osascript",
      ["-e", POPUP_SCRIPT, text, String(seconds), button],
      { signal, timeout: (seconds + 5) * 1000, killSignal: "SIGKILL" },
      (error, stdout) => {
        const answer = stdout.trim();
        if (signal?.aborted) resolve(stoppedWaiting);
        else if (!error && answer === button) resolve(undefined);
        else if (!error && answer === "cancelled") resolve("the person clicked Cancel");
        else if (!error && answer === "gave up") {
          resolve(`nobody answered the pop-up on the Mac within ${seconds} seconds`);
        } else resolve("the pop-up that asks the person could not be shown");
      }
    );
  });
}
