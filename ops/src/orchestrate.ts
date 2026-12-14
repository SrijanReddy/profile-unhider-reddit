/**
 * Profile Unhider agent orchestrator
 * ----------------------------------
 * Runs the pipeline:  Trello intake -> triage -> fix (one branch + draft PR per bug) -> review
 *
 * The orchestration itself is plain code (this file), not a model deciding what to
 * run next. Each step is one Claude Agent SDK session with its own system prompt
 * (ops/agents/*.md) and only the tools that step needs. That keeps every run
 * predictable and easy to audit.
 *
 * MCP servers given to the agents
 *   unhider  ops/src/unhider-mcp.ts (stdio): Trello intake, archive health, reproduce
 *   github   GitHub's remote MCP server: issues and PRs (read-mostly)
 *
 * Usage (from ops/)
 *   npm run triage                 sort the intake list, print + post a digest (no code changes)
 *   npm run fix -- --card 14       fix one Trello card: branch bug/14-…, draft PR, review
 *   npm run fix -- --all           triage, then fix every card classified as a bug
 *   add --dry-run to any command   agents may read and edit locally but never push or comment
 *
 * Human gates: the agents can only open DRAFT PRs. Merging and publishing to the
 * Chrome Web Store stay with a person; canUseTool() below blocks the commands.
 */
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Local runs read ops/.env; in GitHub Actions the variables come from secrets instead.
try { process.loadEnvFile(resolve(here, "..", ".env")); } catch { /* no .env: fine */ }
const REPO = resolve(here, "..", "..");              // the profile-unhider-reddit checkout
const args = process.argv.slice(2);
const mode = args[0];                                 // "triage" | "fix"
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const DRY_RUN = flag("dry-run");

// Every agent's system prompt = its own instructions + the project skills in
// ops/skills/*/SKILL.md (e.g. archive-apis: status codes of Arctic Shift and PullPush).
const SKILLS_DIR = resolve(here, "..", "skills");
const skills = existsSync(SKILLS_DIR)
  ? readdirSync(SKILLS_DIR).map((d) => resolve(SKILLS_DIR, d, "SKILL.md")).filter(existsSync).map((f) => readFileSync(f, "utf8"))
  : [];
const prompt = (name: string) =>
  [readFileSync(resolve(here, "..", "agents", `${name}.md`), "utf8"), ...skills.map((s) => `\n\n---\n# Project skill\n${s}`)].join("");

// ── MCP servers ────────────────────────────────────────────────────────────────
const mcpServers: Options["mcpServers"] = {
  unhider: {
    type: "stdio",
    command: "npx",
    args: ["tsx", resolve(here, "unhider-mcp.ts")],
    env: {
      ...process.env as Record<string, string>,
      EXT_PATH: resolve(REPO, "extension"),
    },
  },
  github: {
    type: "http",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN ?? ""}` },
  },
};

// ── Guardrails ─────────────────────────────────────────────────────────────────
// Every Bash command an agent wants to run passes through here first. Anything that
// would change main, merge, close, force-push or publish is refused, whatever the
// agent (or text inside a bug report) asks for.
const FORBIDDEN: [RegExp, string][] = [
  [/\bgit\s+push\b[^\n]*\b(main|master)\b/, "pushing to main is for humans"],
  [/\bgit\s+push\b[^\n]*(--force|\s-f\b|--force-with-lease)/, "no force pushes"],
  [/\bgh\s+pr\s+(merge|close|ready)\b/, "merging, closing and un-drafting PRs is for humans"],
  [/\bgh\s+issue\s+(close|delete)\b/, "closing issues is for humans"],
  [/\bgh\s+(release|repo\s+delete)\b/, "releases are for humans"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)\b/, "destructive git commands are not allowed"],
  [/\b(curl|wget)\b/, "network access goes through MCP tools only"],
  [/\bzip\b[^\n]*extension/, "packaging for the store is for humans"],
];

const canUseTool: Options["canUseTool"] = async (toolName, input) => {
  if (toolName === "Bash") {
    const cmd = String((input as { command?: string }).command ?? "");
    for (const [re, why] of FORBIDDEN) {
      if (re.test(cmd)) return { behavior: "deny", message: `Blocked by orchestrator: ${why}.` };
    }
    if (/\bgh\s+pr\s+create\b/.test(cmd) && !/--draft\b/.test(cmd)) {
      return { behavior: "deny", message: "Blocked by orchestrator: PRs must be opened with --draft." };
    }
    if (/\bgit\s+push\b/.test(cmd) && !/\bbug\/\d+-/.test(cmd)) {
      return { behavior: "deny", message: "Blocked by orchestrator: only bug/<trello#>-<slug> branches may be pushed." };
    }
    if (DRY_RUN && /\b(git\s+push|gh\s+pr\s+(create|comment))\b/.test(cmd)) {
      return { behavior: "deny", message: "Dry run: pushing and PR changes are disabled." };
    }
  }
  if (DRY_RUN && /trello_(comment|move)$/.test(toolName)) {
    return { behavior: "deny", message: "Dry run: Trello writes are disabled." };
  }
  return { behavior: "allow", updatedInput: input };
};

// ── One agent step ─────────────────────────────────────────────────────────────
async function runAgent(name: string, task: string, tools: string[], maxTurns = 40): Promise<string> {
  console.log(`\n▶ ${name}: ${task.split("\n")[0]}`);
  let result = "";
  for await (const msg of query({
    prompt: task,
    options: {
      cwd: REPO,
      systemPrompt: prompt(name),
      mcpServers,
      allowedTools: tools,          // pre-approved; everything else goes through canUseTool
      canUseTool,
      permissionMode: "acceptEdits", // file edits in the checkout are fine; Bash is still checked
      maxTurns,
    },
  })) {
    if (msg.type === "assistant") {
      for (const block of msg.message.content) {
        if (block.type === "text") process.stdout.write(`  ${name}: ${block.text.slice(0, 300)}\n`);
      }
    }
    if (msg.type === "result") {
      if (msg.subtype !== "success") throw new Error(`${name} agent stopped: ${msg.subtype}`);
      result = msg.result;
      console.log(`✔ ${name} done (${msg.num_turns} turns, $${msg.total_cost_usd.toFixed(2)})`);
    }
  }
  return result;
}

const READ_TOOLS = ["Read", "Grep", "Glob"];

// ── Lint gate ──────────────────────────────────────────────────────────────────
// After the fix agent finishes, the orchestrator itself runs Lint (https://lint.to)
// on the files the branch changed. The agent is told to run it too, but this check
// doesn't depend on the agent having done so: a failing branch is reported and the
// review step is skipped.
function lintGate(branch: string): { ok: boolean; output: string } {
  const changed = execFileSync("git", ["diff", "--name-only", `origin/main...${branch}`, "--", "*.js"], { cwd: REPO, encoding: "utf8" })
    .split("\n").filter(Boolean);
  if (!changed.length) return { ok: true, output: "No .js files changed." };
  try {
    // Lint and oxlint are pinned in ops/package.json; put their bin folder first on PATH
    // so Lint finds that oxlint rather than whatever the machine has.
    const bin = resolve(here, "..", "node_modules", ".bin");
    const output = execFileSync(resolve(bin, "lint"), ["ci", "--format", "text", ...changed], {
      cwd: REPO, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    return { ok: true, output };
  } catch (e: any) {
    return { ok: false, output: String(e.stdout || e.message) };
  }
}
const TRELLO_READ = ["mcp__unhider__trello_list_queue", "mcp__unhider__trello_get_card", "mcp__unhider__archive_status"];
const GITHUB_READ = ["mcp__github__list_issues", "mcp__github__issue_read", "mcp__github__list_pull_requests", "mcp__github__pull_request_read"];

// ── Steps ──────────────────────────────────────────────────────────────────────
type Triage = { bugs: { number: number; id: string; title: string; summary: string }[]; digest: string };

async function triage(): Promise<Triage> {
  const out = await runAgent(
    "triage",
    "Sort every card in the intake list. Cross-check open GitHub issues and PRs for SrijanReddy/profile-unhider-reddit. Reply with only the JSON object described in your instructions.",
    [...READ_TOOLS, ...TRELLO_READ, ...GITHUB_READ],
  );
  const json = out.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("Triage did not return JSON:\n" + out);
  const parsed = JSON.parse(json) as Triage;
  console.log("\n" + parsed.digest);
  return parsed;
}

async function fixCard(number: number) {
  // Step 1: fix agent makes the branch, the commented fix and the draft PR.
  const report = await runAgent(
    "fixer",
    `Fix Trello card #${number}. Follow your steps exactly: branch bug/${number}-<slug> from main, commented fix, node --check, commit, push, draft PR, Trello comment with the PR link. End your reply with the PR URL on its own line.`,
    [...READ_TOOLS, "Edit", "Write", ...TRELLO_READ, "mcp__unhider__reproduce", "mcp__unhider__trello_comment", ...GITHUB_READ],
    80,
  );
  const prUrl = report.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0];
  if (!prUrl) { console.log(`No PR opened for #${number}. Fixer said:\n${report}`); return; }

  // Lint gate on the branch the fixer pushed (bug/<n>-…).
  const branch = execFileSync("git", ["branch", "--show-current"], { cwd: REPO, encoding: "utf8" }).trim();
  const gate = lintGate(branch);
  console.log(`${gate.ok ? "✔" : "✘"} Lint on ${branch}\n${gate.output.slice(0, 2000)}`);
  if (!gate.ok) {
    console.log(`Lint failed for #${number}; the draft PR stays open for you, review skipped.`);
    return;
  }

  // Step 2: a separate review agent checks the PR it did not write.
  await runAgent(
    "reviewer",
    `Review the draft PR ${prUrl} (Trello #${number}) against your checklist and post your report as a PR comment.`,
    [...READ_TOOLS, ...GITHUB_READ],
  );
}

// ── Main ───────────────────────────────────────────────────────────────────────
if (mode === "triage") {
  await triage();
} else if (mode === "fix") {
  const card = value("card");
  if (card) {
    await fixCard(Number(card));
  } else if (flag("all")) {
    const { bugs } = await triage();
    // One bug at a time: each fix is its own branch from main, so they never mix.
    for (const bug of bugs) await fixCard(bug.number);
  } else {
    console.error("Usage: fix --card <trello number> | fix --all  [--dry-run]");
    process.exit(1);
  }
} else {
  console.error("Usage: orchestrate.ts triage | fix --card <n> | fix --all  [--dry-run]");
  process.exit(1);
}
