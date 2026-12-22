#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const TYPES = new Map([
  ["build", "Build"],
  ["chore", "Chores"],
  ["ci", "CI"],
  ["docs", "Documentation"],
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
  ["refactor", "Refactoring"],
  ["revert", "Reverts"],
  ["style", "Style"],
  ["test", "Tests"],
]);

function fail(message) {
  console.error(`notes: ${message}`);
  process.exitCode = 1;
}

function git(args, options = {}) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trimEnd();
}

function markdownText(value) {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .replace(/@/g, "@\u200b")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_{}[\]()#+.!|>])/g, "\\$1")
    .trim();
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com") return null;
    const path = url.pathname.replace(/\.git\/?$/, "").replace(/\/+$/, "");
    if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) return null;
    return `https://github.com${path}`;
  } catch {
    return null;
  }
}

function repositoryUrl() {
  try {
    const origin = git(["remote", "get-url", "origin"]);
    const https = origin.startsWith("git@github.com:")
      ? `https://github.com/${origin.slice("git@github.com:".length)}`
      : origin;
    return safeUrl(https) ?? "https://github.com/tobiasfoerg/rune-macos-glass-kit";
  } catch {
    return "https://github.com/tobiasfoerg/rune-macos-glass-kit";
  }
}

function parseCommit(record) {
  record = record.trim();
  const [sha, subject, ...bodyParts] = record.split("\x1f");
  const bodyLines = bodyParts.join("\x1f").split(/\r?\n/);
  const match =
    /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\(([^()\r\n]+)\))?(!)?:\s*(.+)$/i.exec(
      subject,
    );
  const type = match ? match[1].toLowerCase() : null;
  const scope = match?.[2]?.trim() || null;
  const breaking =
    Boolean(match?.[3]) || bodyLines.some((line) => /^\s*BREAKING(?: |-)?CHANGE\s*:/i.test(line));
  const description = match ? match[4] : subject;
  const breakingLines = [];
  let collecting = false;
  for (const line of bodyLines) {
    if (/^\s*BREAKING(?: |-)?CHANGE\s*:\s*(.*)$/i.test(line)) {
      breakingLines.push(line.replace(/^\s*BREAKING(?: |-)?CHANGE\s*:\s*/i, "").trim());
      collecting = true;
    } else if (collecting && (line.trim() === "" || /^\s*[A-Za-z][A-Za-z-]*:\s/.test(line))) {
      collecting = false;
    } else if (collecting) {
      breakingLines.push(line.trim());
    }
  }
  return {
    sha,
    type,
    scope,
    breaking,
    rawDescription: description,
    description: markdownText(description),
    breakingText: markdownText(breakingLines.filter(Boolean).join(" ")),
  };
}

function collectCommits(range) {
  const args = ["log", "--reverse", "-z", "--format=%H%x1f%s%x1f%b", range];
  const output = git(args);
  return output
    .split("\0")
    .filter((record) => record.trim())
    .map(parseCommit);
}

function render(version, commits, repo, previous) {
  const link = (commit) => `[${commit.sha.slice(0, 7)}](${repo}/commit/${commit.sha})`;
  const headingLink = previous
    ? ` [${version}](${repo}/compare/${previous}...${version})`
    : ` [${version}](${repo}/commits/main)`;
  const lines = [`##${headingLink}`, ""];
  const breaking = commits.filter((commit) => commit.breaking);
  if (breaking.length) {
    lines.push("### Breaking Changes", "");
    for (const commit of breaking) {
      const details = commit.breakingText ? ` — ${commit.breakingText}` : "";
      lines.push(`- ${commit.description}${details} (${link(commit)})`);
    }
    lines.push("");
  }
  const groups = new Map();
  for (const commit of commits) {
    const title = commit.type ? TYPES.get(commit.type) : "Other Changes";
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(commit);
  }
  for (const [title, items] of groups) {
    lines.push(`### ${title}`, "");
    for (const commit of items) {
      const scope = commit.scope ? `**${markdownText(commit.scope)}:** ` : "";
      lines.push(`- ${scope}${commit.description} (${link(commit)})`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function extractSection(content, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = new RegExp(`^##(?: \\[${escaped}\\]\\([^\\n]*\\)| ${escaped})\\s*$`, "m");
  const found = start.exec(content);
  if (!found) return null;
  const next = /^## /gm;
  next.lastIndex = found.index + found[0].length;
  const end = next.exec(content)?.index ?? content.length;
  return content.slice(found.index, end).trimEnd() + "\n";
}

function updateChangelog(current, section) {
  current = current.replace(/^## Unreleased\n\nNo published versions yet\.\n?$/m, "");
  const version = /^##(?: \[([^\]]+)\]\([^\n]*\)| (v\d+\.\d+\.\d+))/
    .exec(section)
    ?.slice(1)
    .find(Boolean);
  if (!version) throw new Error("generated section has no version");
  const existing = extractSection(current, version);
  if (existing) {
    const start = current.indexOf(existing.trimEnd());
    const end = start + existing.trimEnd().length;
    return `${current.slice(0, start)}${section.trimEnd()}${current.slice(end)}`.replace(
      /\n{3,}/g,
      "\n\n",
    );
  }
  return current.trim()
    ? current.replace(/^(# Changelog\n+)?/, (_, title) => `${title ?? ""}${section.trimEnd()}\n\n`)
    : section;
}

function main(argv) {
  if (argv.length < 1 || argv.length > 2)
    throw new Error("usage: node scripts/notes.mjs vX.Y.Z [--check|--write]");
  const version = argv[0];
  if (
    !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    !version
      .slice(1)
      .split(".")
      .every((n) => Number.isSafeInteger(Number(n)))
  ) {
    throw new Error("version must be a stable vX.Y.Z");
  }
  const mode = argv[1] ?? "";
  if (!["", "--check", "--write"].includes(mode)) throw new Error(`unknown option: ${mode}`);
  const changedPaths = git(["status", "--porcelain", "--untracked-files=all"])
    .split("\n")
    .filter(Boolean)
    .map((line) =>
      line
        .slice(3)
        .replace(/^.* -> /, "")
        .replace(/^"(.*)"$/, "$1"),
    );
  if (changedPaths.some((path) => path !== "CHANGELOG.md")) {
    throw new Error(
      "working tree has changes; release notes require a clean tree apart from CHANGELOG.md",
    );
  }
  const tags = git(["tag", "--list"]).split("\n").filter(Boolean);
  if (tags.includes(version)) throw new Error(`${version} already exists`);
  const shallowPath = git(["rev-parse", "--git-path", "shallow"]);
  if (existsSync(shallowPath) && readFileSync(shallowPath, "utf8").trim()) {
    throw new Error("shallow repository; refusing to generate incomplete notes");
  }
  const reachable = git(["tag", "--merged", "HEAD", "--list"])
    .split("\n")
    .filter((tag) => /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag))
    .sort((a, b) => {
      const aa = a.slice(1).split(".").map(Number),
        bb = b.slice(1).split(".").map(Number);
      return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
    });
  const previous = reachable.at(-1) ?? null;
  if (previous) {
    const [major, minor, patch] = version.slice(1).split(".").map(Number);
    const [pm, pn, pp] = previous.slice(1).split(".").map(Number);
    if (
      major < pm ||
      (major === pm && minor < pn) ||
      (major === pm && minor === pn && patch <= pp)
    ) {
      throw new Error(`${version} is not newer than the latest reachable release ${previous}`);
    }
  }
  const range = previous ? `${previous}..HEAD` : "HEAD";
  const commits = collectCommits(range).filter(
    (commit) =>
      !(
        commit.type === "chore" &&
        commit.scope?.toLowerCase() === "release" &&
        !commit.breaking &&
        commit.rawDescription.replace(/ \(#\d+\)$/, "") === `prepare ${version}`
      ),
  );
  if (!commits.length) throw new Error("no commits since the latest release");
  const section = render(version, commits, repositoryUrl(), previous);
  if (mode === "--check") {
    const changelogPath = resolve("CHANGELOG.md");
    const current = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
    if (extractSection(current, version) !== section)
      throw new Error(`CHANGELOG.md does not match generated ${version} notes`);
    return;
  }
  if (mode === "--write") {
    const changelogPath = resolve("CHANGELOG.md");
    const current = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
    writeFileSync(changelogPath, updateChangelog(current, section));
    return;
  }
  process.stdout.write(section);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  fail(error?.stderr?.toString().trim() || error.message || String(error));
}
