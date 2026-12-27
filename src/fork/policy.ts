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
