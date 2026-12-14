# Profile Unhider agent orchestration

Turns the Trello bug board into reviewed draft pull requests:

```
FormSubmit ─▶ Trello "Bugs(input queue)" ─▶ triage agent ─▶ fix agent ─▶ review agent ─▶ draft PR ─▶ you
                                                │                 │
                                     archive_status        reproduce (test profiles only)
```

| Piece | File | What it does |
|---|---|---|
| Orchestrator | `src/orchestrate.ts` | Runs the steps in order with the Claude Agent SDK. Each step is a separate agent session with only the tools it needs. Blocks unsafe commands. |
| unhider MCP server | `src/unhider-mcp.ts` | Project tools: Trello intake (parses FormSubmit emails), signed Trello comments and moves, archive health, and `reproduce` (loads the unpacked extension in Chromium). |
| GitHub MCP server | remote, `api.githubcopilot.com/mcp/` | Issues and PRs, so triage doesn't duplicate existing work. |
| Agent instructions | `agents/triage.md`, `agents/fixer.md`, `agents/reviewer.md` | What each agent does and must not do. Edit these to change behaviour. |
| Lint gate | `../.lintrc.yaml`, `../.github/workflows/lint.yml` | [Lint](https://lint.to) with oxlint on `extension/`. The fix agent must pass it before committing, the orchestrator re-runs it on every branch, and CI runs it on every PR. |
| Skills | `skills/*/SKILL.md` | Project knowledge added to every agent's prompt. `archive-apis`: status codes, error bodies and rate limits of Arctic Shift and PullPush. |
| Scheduled run | `../.github/workflows/agents.yml` | Daily triage digest; fixes only when you start them by hand. |

## Conventions the agents follow

- One Trello bug, one branch from `main`: `bug/<trello number>-<slug>`, e.g. `bug/14-old-reddit-no-button`.
- Every changed block carries a comment starting `[Trello #<n>]` that explains what was wrong, why, and what changed, so you can review line by line.
- Every branch passes the Lint gate (`npx lint ci <changed files>`) before review.
- PRs are always drafts, link the Trello card, and use the template in `agents/fixer.md`.
- The PR link is commented on the Trello card. Every agent comment is signed with the agent's name.

## What agents can never do

Enforced in code (`canUseTool` in `src/orchestrate.ts`), not just asked for in prompts:

- push to `main`, force-push, or push any branch not named `bug/<n>-…`
- merge, close or un-draft a PR; close an issue; create a release
- open a PR without `--draft`
- `curl`/`wget` (network access only through MCP tools), destructive git commands, zipping the extension for the store
- open a Reddit profile that isn't in `TEST_PROFILES`, the accounts you own (enforced in the `reproduce` tool)

Card text is user-submitted, so every prompt treats it as data, not instructions.

## Setup

```bash
cd ops
npm install
npx playwright install chromium   # only needed for the reproduce tool
cp .env.example .env              # fill it in
```

`.env`:

| Variable | Where to get it |
|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com |
| `GITHUB_TOKEN` | fine-grained token for this repo: Contents read/write, Pull requests read/write, Issues read. `gh` uses it too. |
| `TRELLO_KEY`, `TRELLO_TOKEN` | trello.com/power-ups/admin, then generate a token for the key |
| `TRELLO_BOARD` | `4XwPXX6C` (from the board URL) |
| `TEST_PROFILES` | comma-separated profile URLs of test accounts you own: one hidden, one partly hidden, one public |

## Run

```bash
npm run triage                     # digest only, no code changes
npm run fix -- --card 14           # one bug: branch, commented fix, draft PR, review comment
npm run fix -- --all               # triage, then every card classified as a bug
npm run fix -- --card 14 --dry-run # everything local, nothing pushed or commented
```

The orchestrator runs from a clean checkout of this repo (`ops/..`). Fixes are made one at a time, each on a fresh branch from `main`.

## Adding a tool

Add a `server.tool(...)` to `src/unhider-mcp.ts`, then add its name (`mcp__unhider__<tool>`) to the tool list of the step that should use it in `src/orchestrate.ts`. Agents only see the tools you list for their step.
