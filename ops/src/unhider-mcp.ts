/**
 * unhider MCP server
 * ------------------
 * The project-specific MCP server for Profile Unhider. The orchestrator
 * (src/orchestrate.ts) starts it over stdio and gives its tools to the agents.
 *
 * Why our own server: Trello and the archives are things only this project cares
 * about in this exact shape (FormSubmit emails, the "Bugs(input queue)" list, two
 * archive servers, an unpacked extension to test). Keeping them here gives the
 * agents a small, safe tool surface instead of raw HTTP access.
 *
 * Tools
 *   trello_list_queue   cards waiting in the input list, with the FormSubmit email parsed
 *   trello_get_card     one card by its number (idShort), e.g. 14
 *   trello_comment      add a comment to a card (every agent write is signed)
 *   trello_move         move a card to another list by list name
 *   archive_status      latency + HTTP status of Server 1 (Arctic Shift) and Server 2 (PullPush)
 *   reproduce           load the unpacked extension in Chromium, open a TEST profile,
 *                       report whether the Reveal box appeared and what the panel shows
 *
 * Environment
 *   TRELLO_KEY, TRELLO_TOKEN   Trello REST credentials (https://trello.com/power-ups/admin)
 *   TRELLO_BOARD               board short link, e.g. 4XwPXX6C
 *   TRELLO_INPUT_LIST          name of the intake list (default "Bugs(input queue)")
 *   EXT_PATH                   absolute path to the repo's extension/ folder
 *   TEST_PROFILES              comma-separated profile URLs the reproduce tool may open.
 *                              Only accounts you own: the tool refuses any other URL.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const env = (name: string, fallback?: string) => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
};

const TRELLO = "https://api.trello.com/1";
const auth = () => `key=${env("TRELLO_KEY")}&token=${env("TRELLO_TOKEN")}`;

async function trello(path: string, init?: RequestInit) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${TRELLO}${path}${sep}${auth()}`, init);
  if (!res.ok) throw new Error(`Trello ${init?.method ?? "GET"} ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

// Every write an agent makes is signed, so a human reading the card can tell
// which agent did what, and why.
const sign = (agent: string, text: string) => `🤖 ${agent} agent\n\n${text}`;

/**
 * FormSubmit emails arrive as card descriptions full of boilerplate. Pull out the
 * parts that matter. Returns nulls for fields the email doesn't have.
 */
function parseFeedback(desc: string) {
  const reason = desc.match(/Reason:\s*(.+)/)?.[1]?.trim() ?? null;
  const version = desc.match(/Version:\s*(\S+)/)?.[1]?.trim() ?? null;
  const msg = desc.match(/\*\*message\*\*\s*([\s\S]*?)Submitted at/)?.[1] ?? "";
  const details = msg
    .replace(/Reason:.*\n?/, "")
    .replace(/Version:.*\n?/, "")
    .replace("(no details given)", "")
    .trim() || null;
  const kind = /^\[Uninstall\]/.test(desc) ? "uninstall" : null;
  return { reason, version, details, kind };
}

async function boardLists() {
  const lists: { id: string; name: string }[] = await trello(`/boards/${env("TRELLO_BOARD")}/lists`);
  return lists;
}

const server = new McpServer({ name: "unhider", version: "0.1.0" });

server.tool(
  "trello_list_queue",
  "List cards waiting in the intake list. Each card has its number (idShort), title, url and the parsed feedback fields (reason, version, details). Cards with details === null carry no usable information.",
  {},
  async () => {
    const listName = env("TRELLO_INPUT_LIST", "Bugs(input queue)");
    const list = (await boardLists()).find((l) => l.name === listName);
    if (!list) throw new Error(`No list named "${listName}" on the board`);
    const cards: any[] = await trello(`/lists/${list.id}/cards?fields=idShort,name,desc,url,labels,dateLastActivity`);
    const out = cards.map((c) => ({
      number: c.idShort,
      id: c.id,
      title: c.name,
      url: c.url,
      labels: (c.labels || []).map((l: any) => l.name),
      lastActivity: c.dateLastActivity,
      ...parseFeedback(c.desc || ""),
      // Cards written by people (code review findings) have no FormSubmit structure:
      // keep their description so the agent can read it.
      description: /formsubmit/i.test(c.desc || "") ? undefined : c.desc,
    }));
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
  },
);

server.tool(
  "trello_get_card",
  "Get one card by its board number (the number in its URL, e.g. 14), including comments.",
  { number: z.number().int().positive() },
  async ({ number }) => {
    const card = await trello(`/boards/${env("TRELLO_BOARD")}/cards/${number}?fields=idShort,name,desc,url&actions=commentCard`);
    return { content: [{ type: "text", text: JSON.stringify({ ...card, parsed: parseFeedback(card.desc || "") }, null, 2) }] };
  },
);

server.tool(
  "trello_comment",
  "Add a signed comment to a card. agent is the name of the agent writing (triage, reproduce, fix).",
  { cardId: z.string(), agent: z.string(), text: z.string().min(1) },
  async ({ cardId, agent, text }) => {
    await trello(`/cards/${cardId}/actions/comments?text=${encodeURIComponent(sign(agent, text))}`, { method: "POST" });
    return { content: [{ type: "text", text: "Comment added." }] };
  },
);

server.tool(
  "trello_move",
  "Move a card to another list on the board, by list name (e.g. 'In-Progress', 'not bug', 'Done'). Leaves a signed comment with the reason.",
  { cardId: z.string(), listName: z.string(), agent: z.string(), reason: z.string() },
  async ({ cardId, listName, agent, reason }) => {
    const list = (await boardLists()).find((l) => l.name.toLowerCase() === listName.toLowerCase());
    if (!list) throw new Error(`No list named "${listName}"`);
    await trello(`/cards/${cardId}?idList=${list.id}`, { method: "PUT" });
    await trello(`/cards/${cardId}/actions/comments?text=${encodeURIComponent(sign(agent, `Moved to ${list.name}: ${reason}`))}`, { method: "POST" });
    return { content: [{ type: "text", text: `Moved to ${list.name}.` }] };
  },
);

// Same two endpoints the extension uses (see net.servers in extension/content.js),
// asking for one item from a long-lived public account.
const ARCHIVES = [
  { name: "Server 1 (Arctic Shift)", url: "https://arctic-shift.photon-reddit.com/api/posts/search?author=spez&limit=1&meta-app=profile-unhider" },
  { name: "Server 2 (PullPush)", url: "https://api.pullpush.io/reddit/search/submission/?author=spez&size=1" },
];

server.tool(
  "archive_status",
  "Check both archive servers the extension depends on. Returns status code, latency and rate-limit headers for each.",
  {},
  async () => {
    const out = await Promise.all(ARCHIVES.map(async (a) => {
      const t0 = Date.now();
      try {
        const r = await fetch(a.url, { signal: AbortSignal.timeout(12000) });
        return {
          server: a.name, status: r.status, ms: Date.now() - t0,
          retryAfter: r.headers.get("retry-after"), rateLimitReset: r.headers.get("x-ratelimit-reset"),
        };
      } catch (e) {
        return { server: a.name, status: 0, ms: Date.now() - t0, error: String(e) };
      }
    }));
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
  },
);

server.tool(
  "reproduce",
  "Load the unpacked extension in Chromium, open one of the configured TEST profile URLs, optionally click Reveal, and report what happened: whether the box appeared, the panel text, console errors, and a screenshot.",
  {
    url: z.string().url().describe("Must be one of TEST_PROFILES (accounts you own)."),
    clickReveal: z.boolean().default(true),
    waitMs: z.number().int().min(1000).max(60000).default(15000),
  },
  async ({ url, clickReveal, waitMs }) => {
    // Guardrail: never look up a real person's profile, even if a bug report names one.
    const allowed = (process.env.TEST_PROFILES || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(url)) {
      return { isError: true, content: [{ type: "text", text: `Refused: ${url} is not in TEST_PROFILES. Only test accounts you own may be opened.` }] };
    }
    const { chromium } = await import("playwright");
    const ext = env("EXT_PATH");
    // Extensions need a persistent context. In CI this runs under xvfb-run.
    const ctx = await chromium.launchPersistentContext("", {
      headless: false,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    try {
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(5000); // the content script polls every 800 ms
      const box = await page.$("#rpu-trigger-wrap");
      const boxText = box ? await box.innerText() : null;
      if (box && clickReveal) {
        await page.click("#rpu-reveal-btn");
        await page.waitForTimeout(waitMs); // posts, then comments, one request at a time
      }
      const panel = await page.$eval("#rpu-panel", (e) => (e as HTMLElement).innerText).catch(() => null);
      const shot = (await page.screenshot({ fullPage: false })).toString("base64");
      return {
        content: [
          { type: "text", text: JSON.stringify({ url, boxShown: !!box, boxText, panel: panel?.slice(0, 4000) ?? null, errors }, null, 2) },
          { type: "image", data: shot, mimeType: "image/png" },
        ],
      };
    } finally {
      await ctx.close();
    }
  },
);

await server.connect(new StdioServerTransport());
