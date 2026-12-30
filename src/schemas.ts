/**
 * Shared MCP input schemas.
 *
 * Keep the schemas that define the public validation contract in one module so
 * security tests and the server's tool registrations cannot silently drift
 * apart.
 */
import { z } from "zod";
import { icloud } from "@/fork/icloud.js";
import { MAX_BATCH_IDS } from "@/fork/policy.js";
import {
  isInlineAttachmentBase64WithinLimit,
  MAX_INLINE_ATTACHMENT_BASE64_INPUT_CHARS,
} from "@/utils/attachmentLimits.js";

/** Fork: only Mail.app's numeric ids. Upstream also takes `imap:` ids, which name a
 *  message over IMAP; this build takes them only while reading iCloud (G10), when no
 *  tool that changes anything is offered. */
export const MESSAGE_ID_SCHEMA = z
  .string()
  .regex(
    icloud ? /^(\d+|imap:[A-Za-z0-9_-]+)$/ : /^\d+$/,
    icloud
      ? "Message ID must be numeric or an IMAP id (imap:…)"
      : "Message ID must be numeric (imap: ids are not supported)"
  );

/** Batch operations accept the same ids and are capped, so one bad call can only
 *  reach a few messages. */
export const BATCH_IDS_SCHEMA = z
  .array(MESSAGE_ID_SCHEMA)
  .min(1, "At least one message ID is required")
  .max(MAX_BATCH_IDS, `Cannot process more than ${MAX_BATCH_IDS} messages in a single batch`);

/** Date filter strings must look like natural-language dates (e.g. "March 1, 2026").
 *  Block characters that could escape an AppleScript `date "..."` literal. */
export const DATE_FILTER_SCHEMA = z
  .string()
  .regex(
    /^[a-zA-Z0-9 ,/\-:]+$/,
    "Date must contain only alphanumeric characters, spaces, commas, slashes, hyphens, and colons"
  )
  .refine((val) => !isNaN(new Date(val).getTime()), {
    message: "Date string must be a valid date (e.g., 'January 1, 2026' or '2026-03-15')",
  })
  .optional();

// Attachments: allowlisted absolute file paths and/or inline base64 content (B4).
export const ATTACHMENTS_SCHEMA = z
  .array(
    z.union([
      z.string().describe("Absolute path to an existing file in an allowed read root"),
      z.object({
        filename: z.string().min(1).max(255).describe("Filename to give the attachment"),
        contentBase64: z
          .string()
          .min(1)
          .max(
            MAX_INLINE_ATTACHMENT_BASE64_INPUT_CHARS,
            "Inline attachment exceeds the 25 MiB decoded size limit"
          )
          .refine(
            isInlineAttachmentBase64WithinLimit,
            "Inline attachment exceeds the 25 MiB decoded size limit"
          )
          .describe("Base64-encoded file content (maximum 25 MiB decoded)"),
      }),
    ])
  )
  .max(20, "Cannot attach more than 20 files")
  .optional()
  .describe(
    "Files to attach: absolute paths in the configured attachment read roots (e.g. " +
      "'/Users/me/Documents/report.pdf') and/or inline {filename, contentBase64} objects " +
      "up to 25 MiB decoded each."
  );

/**
 * One RFC 5322 `msg-id` token as it appears on the wire: `<left@right>`, no
 * whitespace, no nested angle brackets (#267). Deliberately strict — these
 * values are emitted verbatim into `In-Reply-To` / `References`, and a value a
 * MIME library has to "fix up" (wrap, encode) is exactly how threading silently
 * breaks on the recipient side.
 */
export const RFC_MESSAGE_ID_TOKEN = /^<[^<>\s@]+@[^<>\s@]+>$/;

const MESSAGE_ID_TOKEN_SCHEMA = z
  .string()
  .max(998, "Message-ID is longer than an RFC 5322 header line (998 chars)")
  .regex(
    RFC_MESSAGE_ID_TOKEN,
    "Must be an RFC 5322 Message-ID token including angle brackets, e.g. <abc123@mail.example.com>"
  );

/** Optional `In-Reply-To` for send-email / create-draft (#267). */
export const IN_REPLY_TO_SCHEMA = MESSAGE_ID_TOKEN_SCHEMA.optional().describe(
  "Thread this message as a reply: the parent's Message-ID token, angle brackets included " +
    "(e.g. '<abc123@mail.example.com>'). Emitted verbatim as In-Reply-To, never RFC 2047-encoded. " +
    "When `references` is omitted, References defaults to [inReplyTo]. Prefer reply-to-message, " +
    "which derives recipients, threading and the quote from the original for you."
);

/** Optional `References` chain for send-email / create-draft (#267). */
export const REFERENCES_SCHEMA = z
  .array(MESSAGE_ID_TOKEN_SCHEMA)
  .min(1, "references must contain at least one Message-ID")
  .max(100, "Cannot list more than 100 Message-IDs in references")
  .optional()
  .describe(
    "Thread chain, oldest first: the parent's own References followed by the parent's " +
      "Message-ID (each an angle-bracketed token). Emitted verbatim, never RFC 2047-encoded."
  );
