/**
 * G4: what a move must name, and where it may never put mail.
 *
 * @module fork/safeMoves
 */
import { mailboxNameKey } from "@/utils/mailboxName.js";

/** English names only: a mailbox Mail shows in another language is not recognized. */
const PROTECTED_NAMES: ReadonlySet<string> = new Set(
  [
    "Trash",
    "Deleted Items",
    "Deleted Messages",
    "Bin",
    "Junk",
    "Junk Email",
    "Spam",
    "Drafts",
    "Draft",
    "Sent",
    "Sent Items",
    "Sent Messages",
    "Outbox",
  ].map(mailboxNameKey)
);

/** NFKC on top of upstream's key, so look-alike full-width letters fold too. */
const isProtected = (segment: string): boolean =>
  PROTECTED_NAMES.has(mailboxNameKey(segment.normalize("NFKC")));

/** Throw unless the move names its source and stays inside one account. */
export function assertMoveScope(
  account: string | undefined,
  source: { account?: string; mailbox?: string } | undefined
): void {
  if (!account?.trim() || !source?.account?.trim() || !source.mailbox?.trim()) {
    throw new Error("A move needs account, sourceAccount and sourceMailbox. Nothing was moved.");
  }
  if (account !== source.account) {
    throw new Error(
      `Mail can only be moved within the same account, but account is "${account}" and ` +
        `sourceAccount is "${source.account}". Nothing was moved.`
    );
  }
}

/**
 * Throw unless `destination` is a real, unprotected mailbox. Pass the name AFTER
 * alias resolution: "trash" can resolve to "Deleted Messages".
 */
export function assertSafeDestination(destination: string, mailboxes: readonly string[]): void {
  if (mailboxes.length === 0) {
    throw new Error(
      "The account's mailbox list is empty or could not be read, so the destination cannot be " +
        "checked. Nothing was moved. Check that Mail is open, then try again in a minute."
    );
  }
  if (destination.split("/").some(isProtected)) {
    throw new Error(
      `"${destination}" is a protected mailbox (trash, junk, drafts, sent or outbox). Nothing ` +
        `was moved. Use "To Delete" for mail the person wants gone.`
    );
  }
  if (!mailboxes.includes(destination)) {
    throw new Error(
      `"${destination}" is not in the account's mailbox list. Nothing was moved. Use ` +
        `list-mailboxes for the exact name.`
    );
  }
}
