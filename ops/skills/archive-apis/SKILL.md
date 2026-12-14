---
name: archive-apis
description: Status codes, error bodies, rate limits and parameters of the two Reddit archives Profile Unhider reads (Arctic Shift = Server 1, PullPush = Server 2). Use whenever triaging a "server busy", "panel empty" or "didn't load" report, or changing fetch / retry code in extension/content.js.
---

# Archive APIs used by Profile Unhider

The extension never calls Reddit for history. It reads two free, unofficial archives,
one request at a time (`enqueue`, 1.5 s gap), Server 1 first:

| | Server 1 | Server 2 |
|---|---|---|
| Service | Arctic Shift | PullPush |
| Base URL | `https://arctic-shift.photon-reddit.com` | `https://api.pullpush.io` |
| Posts | `/api/posts/search` | `/reddit/search/submission/` |
| Comments | `/api/comments/search` | `/reddit/search/comment/` |
| Page size | `limit` 1–100 (or `"auto"`: 100–1000) | `size` ≤ 100 |
| Order | `sort=asc\|desc` (by `created_utc`) | `sort=asc\|desc`, `sort_type=created_utc\|score\|num_comments` |
| Paging | `before` / `after`: epoch s or ms, ISO 8601, or `3m` / `2d` | `before` / `after`: epoch or `30d`-style |
| Docs | github.com/ArthurHeitmann/arctic_shift/blob/master/api/README.md | pullpush.io |
| Status page | status.arctic-shift.photon-reddit.com | none |

## Status codes and what the extension does

**Read the body, not just the status.** Both archives answer errors as JSON such as
`{"error": "..."}`. A 404 or 400 can carry a real message, e.g. a timeout or a bad
parameter, and a 200 can carry an error or a timeout flag. `classify()` in
`extension/content.js` reads `body.error`, `body.message`, `body.detail` and `body.metadata`.

| Response | Arctic Shift | PullPush | Extension (`classify`) |
|---|---|---|---|
| 200 + `data: [...]` | results | results (+ `metadata`) | **ok**; an empty list is trusted only if no server failed on that pass |
| 200 + `metadata.timed_out: true` | – | documented: search timed out | **retry** |
| any status + "Query timed out" | documented: slow query; retry, the DB warms up; or narrow with `after`/`before`/`author` | – | **retry** |
| 200 + `{"error": ...}` without `data` | possible | possible | **retry**, message shown |
| 429 | documented rate limit. Headers: `X-RateLimit-Reset` (seconds until reset), `X-RateLimit-Reset-At` (time of reset) | undocumented, seen in practice | **retry** after the server's reset time, else backoff |
| 403 | undocumented; edge firewall flags bursts as bots (GitHub #39) | same | **retry** with backoff; switch server |
| 408, 5xx, network error, no answer in 12 s | – | – | **retry** with backoff |
| 400, 404, 422, other 4xx | undocumented; usually a bad parameter or route. **May carry a message.** | same | **skip**: use the other server, show the message, retry this one only at the slowest pace (5 min) |

Backoff per server: 10 s, 30 s, 1 min, 2 min, 5 min, ±20 % jitter, or longer if the
server asked (`X-RateLimit-Reset`, `X-RateLimit-Reset-At`, `Retry-After`). Headers are
readable only if the archive exposes them via CORS; otherwise the table applies.

Since `bug/morethan3times`: the panel **retries until it loads**. There's no attempt cap.
Closing the panel or leaving the profile stops the loop, and reopening restarts it.

## Rules for agents
- Neither archive documents most codes. When you see a new status or error body, add
  it to this table with where you saw it, instead of guessing.
- Never hammer the archives: keep one request at a time and the backoff. Both are free
  services that ask users to be considerate.
- `meta-app=profile-unhider` on Arctic Shift URLs is our identifier; keep it.
- `reproduce` and `archive_status` (ops/src/unhider-mcp.ts) show live behaviour. Use
  them before changing this table.
