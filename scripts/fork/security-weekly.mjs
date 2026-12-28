/**
 * W2: weekly security report. One issue is updated every week, even when clean, so
 * silence means something broke. New findings also open a `security-alert` issue.
 * A check that cannot run counts as a finding.
 */
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import {
  UPSTREAM,
  api,
  envWithoutTokens,
  fence,
  git,
  issuesWith,
  openIssue,
  renderFinding,
  unreported,
  updateIssue,
} from "./watch-lib.mjs";

const today = new Date().toISOString().slice(0, 10);
const commit = git("rev-parse", "HEAD").trim();
const sections = [];
const findings = [];

/** Run repo code or a scanner without any GitHub token. */
function run(cmd, args) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: envWithoutTokens(),
    maxBuffer: 256 * 1024 * 1024,
    timeout: 10 * 60_000,
  });
  if (r.error) throw r.error;
  return r;
}

async function check(name, fn) {
  try {
    sections.push(`## ${name}\n${await fn()}`);
  } catch (error) {
    const detail = fence(error instanceof Error ? error.message : String(error), 3_000);
    sections.push(`## ${name}\n**⚠️ This check could not run.**\n${detail}`);
    findings.push({ key: `check-failed:${name}:${today}`, title: `Check failed: ${name}`, detail });
  }
}

/** `name@version` of every package whose code is in the shipped bundle. */
async function shippedPackages() {
  const { metafile } = await build({
    entryPoints: ["src/index.ts", "src/cli.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outdir: "build",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const shipped = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const m = /node_modules\/\.pnpm\/((?:@[^+/]+\+)?[^@/]+)@([^_(/]+)/.exec(input);
    if (m) shipped.add(`${m[1].replace("+", "/")}@${m[2]}`);
  }
  if (shipped.size === 0) throw new Error("Found no packages in the bundle");
  return shipped;
}

await check("Known vulnerabilities in dependencies", async () => {
  const shipped = await shippedPackages();
  const vulns = new Map();
  const add = (id, name, version, severity, summary) => {
    const key = `${id} ${name}@${version}`;
    const old = vulns.get(key);
    if (!old || old.severity === "unknown")
      vulns.set(key, { id, pkg: `${name}@${version}`, severity, summary });
  };
  const notes = [];

  for (const [label, args] of [
    ["pnpm audit --prod", ["audit", "--prod", "--json"]],
    ["pnpm audit", ["audit", "--json"]],
  ]) {
    const r = run("pnpm", args);
    let report;
    try {
      report = JSON.parse(r.stdout);
    } catch {
      throw new Error(`${label} gave no JSON: ${r.stderr || r.stdout}`);
    }
    if (!report.advisories) throw new Error(`${label} failed: ${r.stdout.slice(0, 500)}`);
    const list = Object.values(report.advisories);
    notes.push(`- \`${label}\`: ${list.length} advisories, ${report.metadata.totalDependencies} packages`);
    for (const a of list)
      for (const f of a.findings)
        add(a.github_advisory_id ?? String(a.id), a.module_name, f.version, a.severity, a.title);
  }

  const osv = run(process.env.OSV_SCANNER ?? "osv-scanner", [
    "scan",
    "source",
    "--lockfile",
    "pnpm-lock.yaml",
    "--format",
    "json",
  ]);
  // 0 is clean and 1 is "found some"; anything else is a failure.
  if (osv.status !== 0 && osv.status !== 1) throw new Error(`OSV-Scanner failed: ${osv.stderr}`);
  let osvCount = 0;
  for (const { packages } of JSON.parse(osv.stdout).results ?? [])
    for (const { package: p, vulnerabilities = [] } of packages)
      for (const v of vulnerabilities) {
        osvCount++;
        add(v.id, p.name, p.version, (v.database_specific?.severity ?? "unknown").toLowerCase(), v.summary);
      }
  notes.push(`- OSV-Scanner: ${osvCount} vulnerabilities`);

  const rows = [...vulns.values()].map((v) => ({ ...v, shipped: shipped.has(v.pkg) }));
  const line = (v) => `${v.id}  ${v.pkg}  ${v.severity}  ${v.summary ?? ""}`;
  for (const v of rows.filter((r) => r.shipped))
    findings.push({
      key: `dep:${v.id}:${v.pkg}`,
      title: "A dependency in the shipped bundle has a known vulnerability",
      detail: fence(line(v)),
    });
  const list = (wanted) => fence(rows.filter((r) => r.shipped === wanted).map(line).join("\n") || "none");
  return [
    ...notes,
    `- ${shipped.size} packages are in the shipped bundle`,
    `\n**In the shipped bundle**\n${list(true)}`,
    `**Not shipped (development, or installed but unused)**\n${list(false)}`,
  ].join("\n");
});

await check("Published advisories for upstream", () => {
  const all = [
    ...api(`repos/${UPSTREAM}/security-advisories?per_page=100`),
    ...api("advisories?ecosystem=npm&affects=apple-mail-mcp&per_page=100"),
  ];
  const unique = [...new Map(all.map((a) => [a.ghsa_id, a])).values()];
  const line = (a) => `${a.ghsa_id}  ${a.severity}  ${a.published_at?.slice(0, 10)}  ${a.summary}`;
  for (const a of unique)
    findings.push({ key: `advisory:${a.ghsa_id}`, title: "Advisory for upstream", detail: fence(line(a)) });
  return fence(unique.map(line).join("\n") || "none");
});

await check("Upstream issues this week", () => {
  const since = new Date(Date.now() - 8 * 86_400_000).toISOString().slice(0, 10);
  const found = new Map();
  for (const word of ["delete", '"wrong message"', "injection", "security", '"data loss"']) {
    const q = encodeURIComponent(`repo:${UPSTREAM} is:issue updated:>=${since} ${word}`);
    for (const i of api(`search/issues?q=${q}&per_page=50`).items) found.set(i.number, i);
  }
  const lines = [...found.values()]
    .sort((a, b) => b.number - a.number)
    .map((i) => `${i.number}  ${i.state}  ${i.updated_at.slice(0, 10)}  ${i.title}`);
  const i155 = api(`repos/${UPSTREAM}/issues/155`);
  return [
    `Upstream issue 155 (messages affected that nobody selected): **${i155.state}**, ${i155.comments} comments, last updated ${i155.updated_at.slice(0, 10)}.`,
    `Issues opened or updated since ${since} that mention delete, wrong message, injection, security or data loss:`,
    fence(lines.join("\n") || "none"),
  ].join("\n\n");
});

await check("Bundle matches source", () => {
  const built = run("pnpm", ["run", "build"]);
  if (built.status !== 0) throw new Error(`The build failed: ${built.stdout}\n${built.stderr}`);
  const changed = git("status", "--porcelain", "--", "build").trim();
  if (!changed) return "Yes. Rebuilding gives exactly the committed files.";
  findings.push({
    key: `bundle:${commit}`,
    title: "The committed bundle does not match its source",
    detail: fence(changed),
  });
  return `**⚠️ No.**\n${fence(changed)}`;
});

await check("Guardrail tests", () => {
  const r = run("pnpm", ["exec", "vitest", "run", "src/fork"]);
  const summary = r.stdout
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .filter((l) => /^\s*(Test Files|Tests|FAIL) /.test(l))
    .join("\n");
  if (r.status === 0) return fence(summary);
  findings.push({ key: `guardrails:${commit}`, title: "A guardrail test fails", detail: fence(summary) });
  return `**⚠️ Failed.**\n${fence(summary)}`;
});

await check("CodeQL", () => {
  const alerts = api(
    `repos/${process.env.GITHUB_REPOSITORY}/code-scanning/alerts?state=open&ref=refs/heads/main&per_page=100`
  );
  const line = (a) => {
    const at = a.most_recent_instance.location;
    return `${a.number}  ${a.rule.security_severity_level ?? a.rule.severity}  ${a.rule.id}  ${at.path}:${at.start_line}`;
  };
  for (const a of alerts)
    findings.push({ key: `codeql:${a.number}`, title: "Open CodeQL alert", detail: fence(line(a)) });
  return fence(alerts.map(line).join("\n") || "none");
});

const fresh = unreported(
  findings,
  issuesWith("security-alert", "all").map((i) => i.body ?? "")
);
const runUrl = process.env.GITHUB_RUN_ID
  ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
  : "a local run";
const summary = findings.length
  ? `${findings.length} finding(s), ${fresh.length} of them new.`
  : "Clean: nothing found.";
const body = [
  `**${today}: ${summary}** From ${runUrl}, on commit \`${commit.slice(0, 12)}\`.`,
  "This is rewritten every Monday. If it is more than 8 days old, the check has stopped running.",
  ...sections,
].join("\n\n");

const labels = ["security-weekly"];
const title = "Weekly security check";
const existing = issuesWith("security-weekly")[0];
if (existing) updateIssue(existing, { labels, title, body, comment: `${today}: ${summary}` });
else openIssue({ labels, title, body });

if (fresh.length)
  openIssue({
    labels: ["security-alert"],
    title: `Security alert: ${fresh.length} new finding(s), ${today}`,
    body: [
      "Close this once it is dealt with. A finding listed here is not reported again.",
      ...fresh.map(renderFinding),
    ].join("\n\n"),
  });
