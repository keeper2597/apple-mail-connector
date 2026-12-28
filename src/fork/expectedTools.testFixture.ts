/** Hard-coded copy of the reviewed tool list. Never derive it from toolMode.ts. */
export const CLEANUP_READS = [
  "doctor",
  "get-mail-stats",
  "get-message",
  "get-message-headers",
  "get-thread",
  "get-unread-count",
  "health-check",
  "list-accounts",
  "list-attachments",
  "list-mailboxes",
  "list-messages",
  "resolve-message-id",
  "search-messages",
];

export const CLEANUP = [
  "batch-flag-messages",
  "batch-mark-as-read",
  "batch-mark-as-unread",
  "batch-move-messages",
  "batch-unflag-messages",
  "flag-message",
  "mark-as-read",
  "mark-as-unread",
  "review-to-delete",
  "unflag-message",
  ...CLEANUP_READS,
].sort();
