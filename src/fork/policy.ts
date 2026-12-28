/**
 * Fork policy: the limits this build enforces whatever its configuration says.
 *
 * Fail closed: anything unknown, unreadable or unexpected stops the server.
 *
 * @module fork/policy
 */

/** The only modes this build runs in. No setting, file or flag adds to them. */
export const ALLOWED_MODES = ["cleanup", "read_only"] as const;
export type AllowedMode = (typeof ALLOWED_MODES)[number];
export const DEFAULT_MODE: AllowedMode = "cleanup";

/** Most messages one call may act on. */
export const MAX_BATCH_IDS = 25;

/** Throw unless `mode` is one this build runs in. */
export function assertModeAllowed(mode: string): asserts mode is AllowedMode {
  if ((ALLOWED_MODES as readonly string[]).includes(mode)) return;
  throw new Error(
    `This build is locked to the modes ${ALLOWED_MODES.join(" and ")}; "${mode}" is not ` +
      `available and no setting can enable it.`
  );
}

/** The config file as read at startup; both fields are unset when there is no file. */
export interface ConfigFile {
  text?: string;
  unreadable?: string;
}

/**
 * Stop on a config file that exists but cannot be used. Upstream logs it and
 * carries on, which would ignore whatever restriction the file asked for.
 */
export function assertConfigReadable({ text, unreadable }: ConfigFile): void {
  if (unreadable !== undefined) {
    throw new Error(`The config file exists but could not be read (${unreadable}).`);
  }
  if (text === undefined) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The config file is not valid JSON. Fix or remove it.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The config file must hold a JSON object. Fix or remove it.");
  }
}

/**
 * Settings for features this build does not run: mail over IMAP or SMTP, and the
 * local indexes that need Full Disk Access.
 */
const REFUSED_SETTINGS = [
  "APPLE_MAIL_MCP_IMAP_",
  "APPLE_MAIL_MCP_SMTP_",
  "APPLE_MAIL_MCP_ENVELOPE_INDEX",
  "APPLE_MAIL_MCP_BODY_INDEX",
  "APPLE_MAIL_MCP_MAIL_DIR",
];

/**
 * Stop if any refused setting is present, whatever its value: "off" is refused
 * too, so nobody has to know which spellings count as off. A blank environment
 * variable is unset. The config file is searched as text, so a setting nested
 * where upstream would skip it still counts.
 */
export function assertNoRefusedSettings(env: NodeJS.ProcessEnv, { text }: ConfigFile): void {
  const found = Object.keys(env).filter(
    (key) => env[key]?.trim() && REFUSED_SETTINGS.some((prefix) => key.startsWith(prefix))
  );
  const inFile = REFUSED_SETTINGS.filter((prefix) => text?.includes(prefix));
  if (found.length === 0 && inFile.length === 0) return;
  // Names only: a value can be a password.
  const where = [...found, ...inFile.map((prefix) => `${prefix}… in the config file`)];
  throw new Error(
    `This build does not support IMAP, SMTP or the local mail indexes. Remove: ${where.join(", ")}.`
  );
}

/** The only keys the config file may set. Everything else in it is ignored. */
const CONFIG_FILE_KEYS: ReadonlySet<string> = new Set([
  "APPLE_MAIL_MCP_MODE",
  "APPLE_MAIL_MCP_DEFAULT_ACCOUNT",
  "APPLE_MAIL_MCP_SEARCH_DEADLINE_MS",
  "APPLE_MAIL_MCP_STATS_BUDGET_MS",
  "APPLE_MAIL_MCP_STATS_DEADLINE_MS",
  "APPLE_MAIL_MCP_MAX_BUFFER",
  "APPLE_MAIL_MAX_BYID_SCAN_MAILBOX",
  "APPLE_MAIL_MAX_SEARCH_MAILBOX",
]);

export function isConfigFileKeyAllowed(key: string): boolean {
  return CONFIG_FILE_KEYS.has(key);
}
