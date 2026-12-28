# About this fork

A locked-down fork of [`sweetrb/apple-mail-mcp`](https://github.com/sweetrb/apple-mail-mcp) (MIT, copyright Rob Sweet).
It lets an assistant help tidy Apple Mail: read, move, flag and mark messages.
Sending, deleting, creating rules and changing settings are blocked in code.

**Status:** all the guardrails below are built and tested against a simulated Mail. None of it
has been tried on a real Mail app yet, so do not use it on real mail.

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
| G1  | A `cleanup` mode that allow-lists 22 tools, so tools added upstream stay off. `read_only` offers the 13 of them that change nothing                                                                                                                                                      |
| G2  | Mode locked to `cleanup` (default) or `read_only`; anything else, or a config file that can't be used, stops the server                                                                                                                                                                  |
| G3  | At most 25 messages per batch                                                                                                                                                                                                                                                            |
| G4  | Moves need the source mailbox, source account and destination account, and stay within one account. The destination must be in the account's mailbox list and can't be a trash, junk, drafts, sent or outbox mailbox. Batch flag and mark tools also need the source mailbox and account |
| G5  | Every move is logged, and refused if the log can't be written. If more messages leave a mailbox than requested, all changes stop until a person clears it; reading still works                                                                                                           |
| G6  | Text from emails is wrapped in a random boundary and marked as untrusted. The server's instructions ask for a summary and a yes before any move                                                                                                                                          |
| G7  | Any IMAP, SMTP or local index setting stops the server; `imap:` ids refused; config file keys allow-listed; package marked private                                                                                                                                                       |

## The log, and clearing a stop

- Log: `~/Library/Logs/apple-mail-connector/audit.ndjson`, readable only by its owner. It holds message ids, dates, account and mailbox names, but no subjects or bodies. It rotates at 10 MB and keeps three files.
- A stop is saved in `~/Library/Application Support/apple-mail-connector/changes-stopped.json`, so restarting does not lift it.
- To clear one: read the log, quit Claude, delete that file, reopen Claude.
- A stop can be a false alarm. Mail moved elsewhere at the same moment, such as on a phone or by a rule, looks the same.

## Known limits

- `codex/` still launches upstream's npm package, which has none of these limits. Don't install the Codex plugin from this repo.
- Protected mailbox names are matched in English only, against a fixed list in `src/fork/safeMoves.ts`.
- The circuit breaker compares message counts, which Mail can report late. It can miss an extra message.
- The log can't name the messages that left a mailbox of more than 2,000. The result says so when that happens.
- Marking one message by id (`mark-as-read`, `flag-message` and their opposites) takes no source mailbox. Upstream refuses an id it finds in several mailboxes.
- The boundary is in a result's text. The structured copy has a notice beside the email's fields, not a boundary around each one.
- "Ask before moving" is an instruction to the model, not a control. Require approval for `batch-move-messages` in the client.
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
