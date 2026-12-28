/** The upstream watch: what it flags, and that upstream text cannot act through it. */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript, so it runs in a workflow without a build
import * as lib from "../../scripts/fork/watch-lib.mjs";

describe("untrusted text in issues", () => {
  it("cannot close its own fence, whatever backticks it holds", () => {
    const text = "a\n```\n@someone\n``````\nb";
    const lines = lib.fence(text).split("\n");
    const mark = lines.at(-1);
    expect(lines[0]).toBe(`${mark}text`);
    expect(mark).toMatch(/^`{7}$/);
    expect(lines.slice(1, -1).join("\n")).toBe(text);
  });

  it("is cut when long, and says so", () => {
    expect(lib.fence("x".repeat(50), 10)).toContain("40 more characters");
  });

  it("cannot forge the marker that says a finding was already reported", () => {
    const finding = { key: "advisory:GHSA-1", title: "t", detail: "d" };
    const real = lib.renderFinding(finding);
    expect(lib.unreported([finding], [])).toEqual([finding]);
    expect(lib.unreported([finding], [real])).toEqual([]);
    expect(lib.unreported([finding], [lib.fence(real)])).toEqual([finding]);
  });
});

describe("what counts as notable", () => {
  it.each([
    ["src/index.ts", true],
    ["src/tools/compose.ts", true],
    [".github/workflows/new.yml", true],
    ["pnpm-lock.yaml", true],
    ["README.md", false],
    ["src/services/smtpMailer.ts", false],
  ])("%s sensitive: %s", (path, expected) => expect(lib.isSensitive(path)).toBe(expected));

  it("finds every tool the server registers", () => {
    const names = lib.toolNames(readFileSync("src/index.ts", "utf8"));
    expect(names).toHaveLength(57);
    expect(names).toContain("send-email");
    expect(lib.toolNames('server.tool("x-y", {})')).toEqual(["x-y"]);
  });

  it("shows only changelog entries newer than the reviewed version", () => {
    const log = "## [Unreleased]\n\n## [2.0.0] - now\nnew\n\n## [1.0.0] - then\nold";
    expect(lib.changelogSince(log, "1.0.0")).not.toContain("old");
    expect(lib.changelogSince(log, "1.0.0")).toContain("new");
    expect(lib.changelogSince(log, "0.0.1")).toBe(log);
  });
});

it("tokens are kept from anything that runs repo code", () => {
  expect(lib.envWithoutTokens({ GH_TOKEN: "a", GITHUB_TOKEN: "b", PATH: "c" })).toEqual({
    PATH: "c",
  });
});

describe("the fork's workflows", () => {
  const files = readdirSync(".github/workflows").filter((f) => f.startsWith("fork-"));
  const permissions: Record<string, string[]> = {
    "fork-security-weekly.yml": ["contents: read", "issues: write", "security-events: read"],
    "fork-upstream-watch.yml": ["contents: read", "issues: write"],
  };

  it("are the two expected", () => expect(files.sort()).toEqual(Object.keys(permissions)));

  it.each(files)("%s has least privilege, pinned actions and no inline input", (file) => {
    const text = readFileSync(`.github/workflows/${file}`, "utf8");
    const granted = text.match(/^permissions:\n((?: {2}.*\n)+)/m)![1];
    expect(granted.match(/[\w-]+: \w+/g)).toEqual(permissions[file]);
    expect(text.match(/permissions:/g)).toHaveLength(1);
    for (const [, ref] of text.matchAll(/uses: \S+@(\S+)/g)) expect(ref).toMatch(/^[0-9a-f]{40}$/);
    // An expression inside a script would let its value run as code.
    for (const line of text.split("\n").filter((l) => l.includes("${{")))
      expect(line).toMatch(/^ {10}[A-Z_]+: \$\{\{ [\w.]+ \}\}$/);
  });
});

it("the Claude review has only read tools and stays in its folder", () => {
  const script = readFileSync("scripts/fork/weekly-review.sh", "utf8");
  expect(script.match(/\bclaude -p\b/g)).toHaveLength(1);
  for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "dontAsk"])
    expect(script).toContain(flag);
  expect(script).toMatch(/--tools Read,Grep,Glob </);
});
