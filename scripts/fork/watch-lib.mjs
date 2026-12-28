/**
 * Shared by the fork's watch scripts. Everything read from upstream (commit
 * messages, changelogs, issue titles, advisories) is untrusted text: it is only
 * ever shown inside a code fence, where GitHub ignores mentions, links and markup.
 */
import { execFileSync } from "node:child_process";

export const UPSTREAM = "sweetrb/apple-mail-mcp";
/** Print what would be posted instead of posting it. */
export const DRY_RUN = process.env.DRY_RUN === "1";
const MAX_BODY = 60_000;

/** The environment without tokens, for anything that runs code from the repo. */
export function envWithoutTokens(env = process.env) {
  const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...rest } = env;
  return rest;
}

export function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

/** Call the GitHub API. `body` goes over stdin, never through a shell or argv. */
export function api(path, { method = "GET", body } = {}) {
  const args = ["api", path, "--method", method, ...(body ? ["--input", "-"] : [])];
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    input: body ? JSON.stringify(body) : undefined,
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.trim() ? JSON.parse(out) : undefined;
}

/**
 * Show untrusted text in a fence longer than any run of backticks inside it, and
 * with comment openers broken so it cannot forge the hidden markers used below.
 */
export function fence(text, max = 12_000) {
  let shown = String(text).replace(/\r/g, "").replaceAll("<!--", "<! --").trimEnd() || "(empty)";
  if (shown.length > max) shown = `${shown.slice(0, max)}\n... cut, ${shown.length - max} more characters`;
  const longest = Math.max(2, ...[...shown.matchAll(/`+/g)].map((m) => m[0].length));
  const mark = "`".repeat(longest + 1);
  return `${mark}text\n${shown}\n${mark}`;
}

const SENSITIVE_FILES = new Set([
  "src/utils/applescript.ts",
  "src/utils/toolMode.ts",
  "src/schemas.ts",
  "src/index.ts",
  "src/services/appleMailManager.ts",
  "src/services/fileConfig.ts",
  "src/services/auditLog.ts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
]);
export const isSensitive = (path) =>
  SENSITIVE_FILES.has(path) || path.startsWith("src/tools/") || path.startsWith(".github/workflows/");

/** Names of the tools a source file registers. */
export function toolNames(source) {
  const call = /\b(?:registerTool\w*|\.tool)\s*\(\s*(?:\w+\s*,\s*)?["'`]([\w-]+)["'`]/g;
  return [...source.matchAll(call)].map((m) => m[1]);
}

/** The changelog down to, but not including, the version already reviewed. */
export function changelogSince(changelog, version) {
  const end = changelog.indexOf(`\n## [${version}]`);
  return end < 0 ? changelog : changelog.slice(0, end);
}

// --- Issues ---

const repo = () => {
  const name = process.env.GITHUB_REPOSITORY;
  if (!name) throw new Error("GITHUB_REPOSITORY is not set");
  return name;
};

const LABELS = {
  "upstream-update": "0e8a16",
  sensitive: "d93f0b",
  "security-weekly": "1d76db",
  "security-alert": "b60205",
};

function ensureLabels(names) {
  const have = new Set(api(`repos/${repo()}/labels?per_page=100`).map((l) => l.name));
  for (const name of names.filter((n) => !have.has(n)))
    api(`repos/${repo()}/labels`, { method: "POST", body: { name, color: LABELS[name] } });
}

/** Issues with a label, newest first. Only people with write access can label one. */
export function issuesWith(label, state = "open") {
  return api(`repos/${repo()}/issues?labels=${label}&state=${state}&per_page=100`).filter(
    (i) => !i.pull_request
  );
}

export function openIssue({ labels, title, body }) {
  if (DRY_RUN) return console.log(`--- NEW ISSUE [${labels}] ${title}\n${body}\n---`);
  ensureLabels(labels);
  const issue = api(`repos/${repo()}/issues`, {
    method: "POST",
    body: { title, body: body.slice(0, MAX_BODY), labels, assignees: [repo().split("/")[0]] },
  });
  console.log(`opened ${issue.html_url}`);
}

/** Rewrite an issue and comment on it: only the comment sends a notification. */
export function updateIssue(issue, { labels, title, body, comment }) {
  if (DRY_RUN) return console.log(`--- UPDATE #${issue.number} ${title}\n${body}\n${comment}\n---`);
  ensureLabels(labels);
  const path = `repos/${repo()}/issues/${issue.number}`;
  api(path, { method: "PATCH", body: { title, body: body.slice(0, MAX_BODY) } });
  api(`${path}/labels`, { method: "POST", body: { labels } });
  api(`${path}/comments`, { method: "POST", body: { body: comment } });
  console.log(`updated ${issue.html_url}`);
}

export function closeIssue(issue, comment) {
  if (DRY_RUN) return console.log(`--- CLOSE #${issue.number}: ${comment}`);
  const path = `repos/${repo()}/issues/${issue.number}`;
  api(`${path}/comments`, { method: "POST", body: { body: comment } });
  api(path, { method: "PATCH", body: { state: "closed" } });
}

// --- Findings ---

const keyMark = (key) => `<!-- finding:${Buffer.from(key).toString("base64url")} -->`;

/** Findings no earlier alert mentions. Closing an alert issue means "seen", not "forget". */
export function unreported(findings, alertBodies) {
  const seen = alertBodies.join("\n");
  return findings.filter((f) => !seen.includes(keyMark(f.key)));
}

export const renderFinding = (f) => `### ${f.title}\n${keyMark(f.key)}\n${f.detail}`;
