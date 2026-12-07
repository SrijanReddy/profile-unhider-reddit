# Workflows to install

These two files belong in `.github/workflows/`. They live here only because the
GitHub connector used to open this PR is not allowed to write workflow files
(GitHub treats `.github/workflows/` as a separate permission).

Before merging, move them into place on this branch:

```bash
git checkout ops/agent-orchestration
mkdir -p .github/workflows
git mv ops/github-workflows/agents.yml .github/workflows/agents.yml
git mv ops/github-workflows/lint.yml .github/workflows/lint.yml
git rm ops/github-workflows/README.md
git commit -m "Move agent and lint workflows into .github/workflows"
git push
```

- `lint.yml`: runs the Lint (lint.to) gate on every PR that touches `extension/`.
- `agents.yml`: daily triage digest; fixes only by manual dispatch, dry run by default.
  Needs secrets `ANTHROPIC_API_KEY`, `TRELLO_KEY`, `TRELLO_TOKEN`, `AGENT_GITHUB_TOKEN`
  and the variable `TEST_PROFILES`.
