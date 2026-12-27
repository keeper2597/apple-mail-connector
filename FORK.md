# About this fork

A locked-down fork of [`sweetrb/apple-mail-mcp`](https://github.com/sweetrb/apple-mail-mcp) (MIT, copyright Rob Sweet).
It is being narrowed so an assistant can help tidy Apple Mail: read, move, flag and mark messages.
Sending, deleting, creating rules and changing settings will be blocked in code.

**Status:** the guardrails below are planned, not built. The code still behaves like upstream,
with every tool on by default. Do not install it expecting the restrictions described here.

`UPSTREAM.json` records the last upstream commit a person reviewed.

## Rules

1. **Fail closed.** If a mode, mailbox or setting is unknown or unreadable, refuse.
2. **Enforce in code.** Tool descriptions are advice to a model, not a control.
3. **Stay close to upstream.** New logic goes in `src/fork/`, with small call-site edits elsewhere.
4. **Nothing merges, releases or installs itself.** A person approves each step.
5. **Never test on real mail first.**

## Planned guardrails

| | |
|---|---|
| G1 | A `cleanup` mode that allow-lists tools, so tools added upstream stay off |
| G2 | Mode locked to `cleanup` or `read_only`; anything else stops the server |
| G3 | At most 25 messages per batch |
| G4 | Moves need an explicit source mailbox and account, and can't target trash, junk, drafts or sent mailboxes. Batch flag and mark tools also need a mailbox and account, if the code supports it |
| G5 | Local audit log, plus a circuit breaker that stops changes if a move affects more messages than requested. The tripped state is saved to disk and survives a restart until a person clears it |
| G6 | Text from emails is marked as untrusted |
| G7 | IMAP, SMTP and Full Disk Access features refused; config file keys allow-listed |

## Known limits

- Protected mailbox names will be matched in English only.
- G6 lowers the risk of prompt injection but does not remove it. G1 to G4 are the real controls.
- Upstream issue #155 (batch operations affecting unselected messages) has no confirmed cause. G4 and G5 reduce the risk; they do not fix it.

## Test baseline

Recorded 2026-12-27 at the reviewed commit, before any code changes.

| | |
|---|---|
| Machine | Apple M3 Max, macOS 26.5.2, Node 24.22.3, pnpm 11.9.0 |
| `pnpm test` | 123 files, 2,089 tests: all passed, none skipped |
| Lint, format check, typecheck | Passed |
| Rebuild from source | Identical to the committed `build/` |

The suite ran in a macOS sandbox that blocked Apple events and access to `~/Library/Mail`,
so it could not control Mail. The integration tests in `test/` use real Mail and were not run.
