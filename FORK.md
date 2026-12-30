# About this fork

A locked-down fork of [`sweetrb/apple-mail-mcp`](https://github.com/sweetrb/apple-mail-mcp) (MIT, copyright Rob Sweet).
It lets an assistant help tidy Apple Mail: read, move, flag and mark messages.
Sending, creating rules and changing settings are blocked in code. So is deleting, except by a person on
the review page (G9).

**Status:** all the guardrails below are tested against a simulated Mail. Manual tests on real Mail,
using test folders only, found that every move took exactly the messages requested. With 0.1.0,
"delete" moved 55 messages without asking, so 0.1.1 added the pop-up (G8). On real Mail, Cancel
and an unanswered pop-up both stopped a move, and Move allowed one. The review page (G9, version
0.2.0) deleted 9 messages and put 1 back, exactly as chosen. Not tried on real Mail: Cancel on the
review page, and asking for a move with "Allow changes" off. Reading iCloud over IMAP (G10, version
0.3.0) was tried by hand on one real iCloud account: counts, listing, search and reading were right,
the message read stayed unread, and a move was refused. Its speed on a very large inbox is not
measured yet.

The README and `docs/` are upstream's and describe features this fork refuses to run.

`UPSTREAM.json` records the last upstream commit a person reviewed.

## Rules

1. **Fail closed.** If a mode, mailbox or setting is unknown or unreadable, refuse.
2. **Enforce in code.** Tool descriptions are advice to a model, not a control.
3. **Stay close to upstream.** New logic goes in `src/fork/`, with small call-site edits elsewhere.
4. **Nothing merges, releases or installs itself.** A person approves each step.
5. **Never test on real mail first.**

## Guardrails

|     |                                                                                                                                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | A `cleanup` mode that allow-lists 23 tools, so tools added upstream stay off. `read_only` offers the 13 of them that change nothing                                                                                                                                                      |
| G2  | Mode locked to `cleanup` (default) or `read_only`; anything else, or a config file that can't be used, stops the server                                                                                                                                                                  |
| G3  | At most 25 messages per batch                                                                                                                                                                                                                                                            |
| G4  | Moves need the source mailbox, source account and destination account, and stay within one account. The destination must be in the account's mailbox list and can't be a trash, junk, drafts, sent or outbox mailbox. Batch flag and mark tools also need the source mailbox and account |
| G5  | Every move is logged, and refused if the log can't be written. If more messages leave a mailbox than requested, all changes stop until a person clears it; reading still works                                                                                                           |
| G6  | Text from emails is wrapped in a random boundary and marked as untrusted. The server's instructions ask for a summary and a yes before any move                                                                                                                                          |
| G7  | Any IMAP, SMTP or local index setting stops the server; `imap:` ids refused unless G10 is on; config file keys allow-listed; package marked private                                                                                                                                      |
| G8  | Every batch move needs a click on Move in a Mac pop-up. Cancel, no answer in 45 seconds, or any error means nothing moves. It comes from the server, so the model and the app's approval settings can't skip it                                                                          |
| G9  | `review-to-delete` opens a page that lists "To Delete". A person marks what to keep and deletes the rest. No tool deletes. A Mac pop-up confirms, kept messages go back to the inbox first, and if any can't, nothing is deleted                                                         |
| G10 | Optional, for inboxes too big for Mail's scripting: one iCloud mailbox read over IMAP. Only at Apple's server, only with an app-specific password. While it is on, the mode is forced to `read_only`, mailboxes are opened read-only and the client's write commands throw               |

## The log, and clearing a stop

- Log: `~/Library/Logs/apple-mail-connector/audit.ndjson`, readable only by its owner. It holds message ids, dates, account and mailbox names, but no subjects or bodies. It rotates at 10 MB and keeps three files.
- A stop is saved in `~/Library/Application Support/apple-mail-connector/changes-stopped.json`, so restarting does not lift it.
- To clear one: read the log, quit Claude, delete that file, reopen Claude.
- A stop can be a false alarm. Mail moved elsewhere at the same moment, such as on a phone or by a rule, looks the same.

## Packaging for the Claude desktop app

`scripts/fork/package.sh` builds `dist/apple-mail-connector-<version>.mcpb` and prints its SHA-256.
It refuses to run with uncommitted changes. The same commit gives the same hash, so a release can
be rebuilt and compared. To check a download: `shasum -a 256 <file>`.

- The version is in `scripts/fork/extension/manifest.json`. Raise it for each release.
- "Allow changes" is off by default. Off runs `read_only`; on runs `cleanup`. If the setting is missing or garbled, it runs `read_only`. The package ignores `APPLE_MAIL_MCP_MODE`.
- It runs on the Node built into Claude, so nothing else needs installing.
- It has no auto-update. Publishing and installing are done by hand.
- When macOS asks, allow Claude to control Mail. Don't grant Full Disk Access; it isn't needed.

## Reading iCloud over IMAP

- Off unless both the iCloud address and the app-specific password are filled in. One without the other is an error, not "off".
- Claude's app encrypts the password with a key kept in the Mac's Keychain. The server removes it from its environment at startup, so programs it starts don't inherit it.
- The password itself isn't limited to reading. Anyone who had it could change, delete or send mail. It can be revoked at account.apple.com.
- The address must belong to exactly one account in Mail. `mac.com`, `me.com` and `icloud.com` count as the same mailbox.
- Sign-in tries the part before the @, then the whole address. A refused password isn't tried again until a restart.
- If it can't sign in, every tool says why. Nothing falls back to Mail's scripting.
- Upstream's own `APPLE_MAIL_MCP_IMAP_*` settings are still refused (G7).
- Moving over IMAP needs its own checks first. If a server has neither MOVE nor UIDPLUS, the IMAP library's fallback expunges every message already marked deleted.

## The review page

- It is served by the connector on this Mac only, at an address with a one-time key. The model isn't told the address.
- The list is fixed when the page opens. Mail that reaches "To Delete" later isn't on it and isn't touched. It shows up to 500 messages.
- Deleting is Mail's own delete, so messages go where the account's settings send them, normally Trash.
- Every step is logged, and the circuit breaker (G5) covers it.
- The page stops working after 30 unused minutes, when a new one opens, or when Claude quits.
- A model that can control the browser could press the button, but not answer the pop-up. One that can control the whole Mac could do both.

## Watching upstream

`UPSTREAM.json` holds the last upstream commit a person reviewed. Three jobs look for anything newer. They only report: nothing merges or installs itself.

|                                     | When                       | What it does                                                                                                                                                                                                                    |
| ----------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1, `fork-upstream-watch.yml`       | Daily                      | Opens or updates one `upstream-update` issue with the commits, changelog, changed files and new tools. Adds `sensitive` if the change touches code the guardrails depend on. Closes the issue once the commit has been reviewed |
| W2, `fork-security-weekly.yml`      | Mondays                    | Rewrites one `security-weekly` issue, even when clean. New findings also open a `security-alert` issue. A check that can't run counts as a finding                                                                              |
| W3, `scripts/fork/weekly-review.sh` | Mondays at 10:00, on a Mac | Asks Claude whether a change reveals a hole in this version or weakens a guardrail, and posts the answer on the `upstream-update` issue. Also restarts W1 or W2 if they have stopped, and opens a `watch-broken` issue          |

- Closing a `security-alert` issue means its findings are dealt with. They won't be reported again.
- No news isn't good news: if the `security-weekly` issue is more than 8 days old, something broke. Nothing watches W3 itself.
- In W3, Claude can only read files in one temporary folder. It has no shell, network or connectors. The script posts its answer, and this repo is public, so the answer is too.
- To test, run W1 by hand from the Actions tab with an older commit, or run `weekly-review.sh --dry-run --reviewed-commit <full commit id>`. The next normal W1 run closes a test issue.

### Setting up W3

The Mac needs `git`, `gh` and a signed-in `claude`.

1. On GitHub, create a fine-grained token for this repository only: Contents read, Issues write, Actions write. Note when it expires.
2. Save it in the Keychain. This asks for the token without showing it: `security add-generic-password -a "$USER" -s apple-mail-connector-github -T /usr/bin/security -w`
3. Clone this repo outside Documents, which macOS protects from background jobs: `git clone https://github.com/keeper2597/apple-mail-connector.git ~/apple-mail-connector-watch`
4. Try it: `~/apple-mail-connector-watch/scripts/fork/weekly-review.sh --dry-run`
5. Schedule it: `~/apple-mail-connector-watch/scripts/fork/weekly-review.sh --install`

The clone doesn't update itself. Run `git pull` there after changing the script.

## Known limits

- `codex/` still launches upstream's npm package, which has none of these limits. Don't install the Codex plugin from this repo.
- The package can't set Claude's approval for each tool. Whoever installs it can add that by hand.
- Protected mailbox names are matched in English only, against a fixed list in `src/fork/safeMoves.ts`.
- The circuit breaker compares message counts, which Mail can report late. It can miss an extra message.
- The log can't name the messages that left a mailbox of more than 2,000. The result says so when that happens.
- Marking one message by id (`mark-as-read`, `flag-message` and their opposites) takes no source mailbox. Upstream refuses an id it finds in several mailboxes.
- The boundary is in a result's text. The structured copy has a notice beside the email's fields, not a boundary around each one.
- The pop-up shows how many messages would move and between which folders, not which messages. The list in the chat comes from the model.
- The pop-up needs a person at the Mac. Marking and flagging do not ask.
- "Ask before moving" in the chat is an instruction to the model, not a control. The pop-up (G8) is the control.
- G6 lowers the risk of prompt injection but does not remove it. G1 to G4 are the real controls.
- Upstream issue #155 (batch operations affecting unselected messages) has no confirmed cause. G4 and G5 reduce the risk; they do not fix it.

## Test baseline

Recorded 2026-12-27 at the reviewed commit, before any code changes.

|                               |                                                       |
| ----------------------------- | ----------------------------------------------------- |
| Machine                       | Apple M3 Max, macOS 26.5.2, Node 24.22.3, pnpm 11.9.0 |
| `pnpm test`                   | 123 files, 2,089 tests: all passed, none skipped      |
| Lint, format check, typecheck | Passed                                                |
| Rebuild from source           | Identical to the committed `build/`                   |

The suite ran in a macOS sandbox that blocked Apple events and access to `~/Library/Mail`,
so it could not control Mail. The integration tests in `test/` use real Mail and were not run.
