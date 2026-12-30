/**
 * G10: reading one iCloud mailbox over IMAP, for inboxes too big for Mail's scripting.
 *
 * Off unless the person fills in an address and an app-specific password. While it is on,
 * nothing can be changed: the mode is forced to `read_only`, every mailbox is opened
 * read-only, and the client's write commands are replaced with ones that throw. The server
 * is always Apple's, over TLS.
 *
 * @module fork/icloud
 */
import { ImapFlow } from "imapflow";
import type { Account } from "@/types.js";
import { errorResponse, type ToolResponse } from "@/tools/respond.js";

export const ADDRESS_ENV = "APPLE_MAIL_CONNECTOR_ICLOUD_ADDRESS";
export const PASSWORD_ENV = "APPLE_MAIL_CONNECTOR_ICLOUD_PASSWORD";
export const ICLOUD_HOST = "imap.mail.me.com";
const ACCOUNTS_ENV = "APPLE_MAIL_MCP_IMAP_ACCOUNTS";

export type ICloudSettings = { address: string; password: string } | { problem: string };

/** A setting left empty reaches us blank, or as Claude's own `${user_config…}` placeholder. */
const filled = (value: string | undefined): string =>
  value === undefined || value.trim().startsWith("${user_config.") ? "" : value.trim();

const APP_PASSWORD_HELP =
  "Create an app-specific password at account.apple.com, under Sign-In & Security, and paste it " +
  "into the extension's settings. Never use the normal Apple password.";

/** The local part of an iCloud address: mac.com, me.com and icloud.com share one mailbox. */
function mailboxName(address: string): string | undefined {
  return /^([^\s@"\\]+)@(?:mac|me|icloud)\.com$/i.exec(address.trim())?.[1].toLowerCase();
}

/**
 * Read the two settings and remove them from the environment, so the programs this server
 * starts don't inherit the password. Undefined means the feature is off. A half-filled or
 * malformed pair is a problem to report, never "off". Messages never quote the password.
 */
export function takeICloudSettings(env: NodeJS.ProcessEnv): ICloudSettings | undefined {
  const address = filled(env[ADDRESS_ENV]);
  const password = filled(env[PASSWORD_ENV]).replace(/\s+/g, "");
  delete env[ADDRESS_ENV];
  delete env[PASSWORD_ENV];
  if (!address && !password) return undefined;
  if (!mailboxName(address)) {
    return {
      problem: "The iCloud address setting must be an @mac.com, @me.com or @icloud.com address.",
    };
  }
  if (!/^[a-z]{4}(-?[a-z]{4}){3}$/i.test(password)) {
    return {
      problem: `The iCloud password setting is ${password ? "not an app-specific password" : "empty"}. ${APP_PASSWORD_HELP}`,
    };
  }
  return { address, password };
}

/** What this process was started with, read once, before anything else can look. */
export const icloud = takeICloudSettings(process.env);

/** The password for Apple's mail server, and for no other. */
export function heldPassword(host: string): string | undefined {
  return icloud && "password" in icloud && host === ICLOUD_HOST ? icloud.password : undefined;
}

/** Every command on the client that changes mail or folders. */
const WRITES = [
  "append",
  "mailboxCreate",
  "mailboxDelete",
  "mailboxRename",
  "mailboxSubscribe",
  "mailboxUnsubscribe",
  "messageCopy",
  "messageDelete",
  "messageFlagsAdd",
  "messageFlagsRemove",
  "messageFlagsSet",
  "messageMove",
  "setFlagColor",
] as const;

/** Open every mailbox read-only (the server then refuses writes) and disable the writes here too. */
export function readOnlyClient<T extends object>(client: T): T {
  const c = client as Record<string, unknown>;
  const lock = c.getMailboxLock as (path: string, options?: object) => Promise<unknown>;
  c.getMailboxLock = (path: string, options?: object) =>
    lock.call(client, path, { ...options, readOnly: true });
  for (const name of WRITES) {
    c[name] = () => Promise.reject(new Error(`This build only reads over IMAP (${name}).`));
  }
  return client;
}

/** Whether Apple accepted a user name: false means it refused the sign-in; other failures throw. */
export type SignIn = (user: string, password: string) => Promise<boolean>;

const signInToApple: SignIn = async (user, pass) => {
  const client = new ImapFlow({
    host: ICLOUD_HOST,
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return true;
  } catch (error) {
    if ((error as { authenticationFailed?: boolean }).authenticationFailed) return false;
    throw error;
  } finally {
    client.close();
  }
};

export interface MailAccounts {
  accounts: Account[];
  failed: boolean;
}

/**
 * Work out the settings for upstream's IMAP backend, or a problem to show the person.
 * `final` problems are kept until a restart, so a bad password isn't tried over and over.
 */
export async function connectICloud(
  settings: ICloudSettings,
  listAccounts: () => MailAccounts,
  signIn: SignIn = signInToApple
): Promise<{ accountsJson: string } | { problem: string; final: boolean }> {
  if ("problem" in settings) return { problem: settings.problem, final: true };
  const { address, password } = settings;
  const name = mailboxName(address) as string;

  // The account in Mail must be the same mailbox, or its big inbox would be read twice.
  const { accounts, failed } = listAccounts();
  if (failed) {
    return { problem: "Could not read the accounts in Mail. Is Mail open?", final: false };
  }
  const matches = accounts.filter((a) => a.addresses.some((x) => mailboxName(x) === name));
  if (matches.length !== 1) {
    return {
      problem: matches.length
        ? "More than one account in Mail has the iCloud address from the settings."
        : "No account in Mail has the iCloud address from the settings. Check its spelling.",
      final: false,
    };
  }

  // Apple wants the part before the @, and for some accounts the whole address.
  const typed = address.slice(0, address.indexOf("@"));
  for (const user of [typed, address]) {
    let accepted: boolean;
    try {
      accepted = await signIn(user, password);
    } catch (error) {
      const why = (error as { code?: string }).code ?? "no answer";
      return { problem: `Could not reach Apple's mail server (${why}). Try again.`, final: false };
    }
    if (!accepted) continue;
    // Upstream folds entries for the same mailbox into aliases of the first, so any of
    // these names reaches it. The first is Mail's own name for the account.
    const [{ name: label, addresses }] = matches;
    const names = [label, label.toLowerCase(), address, ...addresses];
    for (const domain of ["mac.com", "me.com", "icloud.com"]) names.push(`${name}@${domain}`);
    return {
      accountsJson: JSON.stringify(
        [...new Set(names)].map((account) => ({ account, user, host: ICLOUD_HOST, port: 993 }))
      ),
    };
  }
  return {
    problem: `Apple refused the sign-in. The password may be mistyped or revoked; changing the Apple password also cancels it. ${APP_PASSWORD_HELP} Then turn the extension off and on.`,
    final: true,
  };
}

/** Run a tool only once iCloud is set up; until then, say why instead of reading some slower way. */
export function withICloud(
  listAccounts: () => MailAccounts,
  settings: ICloudSettings | undefined = icloud,
  env: NodeJS.ProcessEnv = process.env,
  signIn?: SignIn
) {
  let ready = false;
  let refused: string | undefined;
  let attempt: Promise<string | undefined> | undefined;

  const problemNow = async (): Promise<string | undefined> => {
    const result = await connectICloud(settings as ICloudSettings, listAccounts, signIn);
    if ("accountsJson" in result) {
      env[ACCOUNTS_ENV] = result.accountsJson;
      ready = true;
      return undefined;
    }
    if (result.final) refused = result.problem;
    return result.problem;
  };

  return <A extends unknown[]>(
    run: (...args: A) => ToolResponse | Promise<ToolResponse>
  ): ((...args: A) => ToolResponse | Promise<ToolResponse>) => {
    if (!settings) return run;
    return async (...args) => {
      if (!ready) {
        const problem =
          refused ?? (await (attempt ??= problemNow().finally(() => (attempt = undefined))));
        if (problem) return errorResponse(`iCloud reading is not working. ${problem}`);
      }
      return run(...args);
    };
  };
}
