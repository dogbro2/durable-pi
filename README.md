<div align="center">

<img src="docs/icon.svg" width="96" alt="Durable Pi">

# Durable Pi

### Your own multi-user AI workspace, on Cloudflare's free tier.

**Durable agent runtime · per-user spaces · Chinese-first knowledge base · files shared from your own domain.**<br>
One Worker and Durable Objects. No server, no external database.

[![Release](https://img.shields.io/github/v/release/dogbro2/durable-pi?label=release&color=0ea5e9)](https://github.com/dogbro2/durable-pi/releases) [![Stars](https://img.shields.io/github/stars/dogbro2/durable-pi?style=flat&color=0ea5e9)](https://github.com/dogbro2/durable-pi/stargazers) [![License](https://img.shields.io/badge/license-MIT-0ea5e9)](LICENSE) [![Deploy](https://github.com/dogbro2/durable-pi/actions/workflows/deploy.yml/badge.svg)](https://github.com/dogbro2/durable-pi/actions/workflows/deploy.yml)<br>
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white) ![Durable Objects](https://img.shields.io/badge/Durable%20Objects-SQLite-0ea5e9) ![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)

**English** · [繁體中文](README.zh-TW.md) · [Quick start](#5-minute-quick-start) · [Features](#what-you-get) · [How it works](#how-it-works) · [Deploy](#deploy)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/dogbro2/durable-pi)

<img src="docs/screenshot.png" width="880" alt="Chat with tool calls, a Markdown file preview, and the knowledge base in the left rail">

<sub>Self-hosted by design: there is no shared public instance — you deploy it into your own Cloudflare account.</sub>

</div>

## Three things it does

<p align="center">
  <img src="docs/assets/v1/skill-hub.png" width="32%" alt="Skills modal listing installed skills with runtime and audit badges">
  <img src="docs/assets/v1/knowledge-base.png" width="32%" alt="Knowledge base modal with a search box and a document list">
  <img src="docs/assets/v1/share-page.png" width="32%" alt="Public share page for a weekly report with a read-only demo banner and a print button">
</p>
<p align="center"><sub><b>Skills</b> — audit before install · <b>Knowledge base</b> — per-user FTS5 search · <b>Share page</b> — read-only, on your own domain</sub></p>

## Why this exists

Most AI chat apps are rented, not owned:

- Close the tab and the context is gone.
- The report lives in a chat log, not a file you can send.
- Sharing means copy-paste, screenshots, or a link on someone else's domain.
- A team sharing one account has one shared history.
- Self-hosting usually means a VPS, Postgres, Redis, and a weekend.

Durable Pi is the opposite: a workspace you deploy to your own Cloudflare account, with a durable agent, isolated spaces, a knowledge base, and files you share from your own domain.

## What you get

- **A durable agent, not a chat shell.** Work is persisted before it runs. Restart the Durable Object and it continues. Cron automations and goal mode keep going with the browser closed.
- **Per-user spaces.** Invite codes; each user gets their own Durable Object — sessions, files, memory, knowledge base, and share tokens are isolated. The owner issues, resets, and revokes codes from the UI. Revoking is immediate: the old token stops working and every share link that user created returns 404, while their data is retained by default; a separate, explicitly confirmed purge removes it (export first, irreversible after).
- **Files with a share button — on your own domain.** The agent writes Markdown and HTML into a workbench. One click produces a public page served from your Cloudflare domain (the default `*.pages.dev` subdomain, or a custom domain you bind) with an expiry (1 hour to forever), four themes, a table of contents, and a print / PDF button. The left-rail share panel shows open counts and lets you revoke a link; the model can call `share_file` / `share_conversation` itself.
- **A knowledge base that answers first.** Per-user FTS5 index with Chinese bigram tokenization and bm25. The top 3 chunks are injected before every turn; the model can also call `kb_search` itself. Import Markdown, plain text, or a URL; the same source with the same body is deduplicated, and a changed body replaces the old document in place. Vector and hybrid retrieval work once you pick an embedding provider and model in Settings — Workers AI or any OpenAI-compatible `/embeddings` API — with vectors stored in Vectorize or, with no bindings at all, in the user's own Durable Object SQLite. PDF/DOCX import is opt-in via the optional Workers AI binding. Nothing is configured by default, and no model name is hard-coded.
- **A Skill Hub with an audit gate.** The catalog ships 12 prompt skills (6 built in, 6 external). Browse, filter, inspect the audit report, and install — but only after a deterministic audit: prompt / JavaScript / TypeScript pass; Python, shell, binaries, host APIs and undeclared network use are blocked before they reach the database. Installed skills show runtime, audit verdict, and last use, with a one-click trial that only fills the composer.
- **Real tools.** 26 built-in tools in the default install: web search, MCP servers, skills, share links, prompts, rules, custom JS tools, parallel subagents, and a QuickJS codemode sandbox.
- **Control and visibility.** Read/write/exec tool approvals with per-tool overrides, thinking levels, a context meter, manual compaction, step plans, and structured `ask_user` cards.
- **Chinese-first, four themes.** The UI, prompts, and docs are written in Chinese; light, dark, sepia, and midnight themes; pages.dev proxy for access from mainland China.

## How it differs

- **No always-on server.** Nothing to keep alive but a Worker and one Durable Object per user. There is no VPS, container, Postgres, Redis, or object store to patch, size, or pay for. The evidence is the deployment: `wrangler.jsonc` declares one Worker and two Durable Object classes, and `GET /api/backup` exports the per-user workspace state (files, knowledge base, settings, skills, shares, session metadata) as JSON.
- **Durable Object SQLite is the database.** Sessions, files, memory, knowledge base, approvals, automations, and share tokens live in the per-user DO's SQLite through versioned migrations (`src/worker/db/migrations.ts`, currently v10). Tasks are persisted before they run, so a restarted object resumes instead of losing the turn.
- **Skills pass an audit before install.** `POST /api/skills/import` runs `src/worker/lib/skill-audit.ts` first; a blocked skill returns HTTP 422 and is never written. `npm run catalog:check` is a CI gate that keeps the 12-skill catalog free of blocked entries and verifies every `sha256` against the skill body.
- **The share link is the output.** A finished report is a file in the workbench, not a chat log. One click — or the `share_file` tool — turns it into a read-only page at `/s/<token>` on your own domain, with an expiry and a theme; `DELETE /api/shares/<token>` revokes it immediately.

## 5-minute quick start

Requirements: Node.js 22, a Cloudflare account (the free plan is enough), and an OpenAI-compatible model endpoint of your choice (Base URL + API key; you paste it into the app after the first login, not into `wrangler`).

### Run locally (about 3 minutes)

```bash
git clone https://github.com/dogbro2/durable-pi.git
cd durable-pi
npm install
npm run build:web

# Local secrets: only the variable names are shown here. Fill in your values after the =.
printf 'ACCESS_PASSWORD=\n' > .dev.vars

npx wrangler dev     # Worker + Durable Objects: http://localhost:8787
```

Open `http://localhost:8787` and enter your `ACCESS_PASSWORD` value. Confirm the Worker is up:

```bash
curl http://localhost:8787/api/auth
# {"required":true,"authenticated":false,"owner":false,"demoUrl":""}
```

The Worker refuses to serve at all when `ACCESS_PASSWORD` is empty unless you explicitly set `PI_ALLOW_OPEN=1` (local development only), so an accidental public deployment fails closed. For UI work, `npm run dev:web` runs Vite with hot reload on `http://localhost:5173` and proxies `/api` to 8787. `wrangler dev` serves the built `dist-web/`, so re-run `npm run build:web` after frontend changes.

**Model setup**: there is no built-in provider and no `DEEPSEEK_API_KEY` any more. Open **Settings → Models** and add an OpenAI-compatible endpoint (Base URL, API Key, model IDs); chat stays disabled with a clear message until you do. Search, page fetching and automatic memory use the same screen's **tool service** fields — leave them empty to switch those features off entirely.

### Deploy to your account (about 2 minutes)

One-click: the **Deploy to Cloudflare** button above forks the repository into your GitHub account, builds it with Workers Builds, and deploys it to your Cloudflare account. Set the build command to `npm run build:web`. After the first deploy, add `ACCESS_PASSWORD` under Worker → Settings → Variables and Secrets, then redeploy. Provider keys are entered in the app, not as secrets.

Or from the CLI:

```bash
npx wrangler login
npm run build:web
npx wrangler deploy                  # first deploy creates the Worker and both Durable Objects

npx wrangler secret put ACCESS_PASSWORD
```

Open the `*.workers.dev` URL printed by `wrangler deploy` and sign in with the `ACCESS_PASSWORD` value. `wrangler secret put` uploads a new version immediately, so no separate redeploy is needed.

Run the full suite with `npm test` — unit, API, and multi-user isolation cases, including real `wrangler dev` instances (about 30 seconds). The deploy badge above is the source of truth for pass/fail; this README does not track a test count.

## How it works

<p align="center">
  <img src="docs/architecture.svg" width="920" alt="Browser → Cloudflare Worker → per-user Durable Object with pi-durable, SQLite, and tools">
</p>

- **One Worker** serves the React app and the API (`/api/*`, share pages at `/s/<token>`).
- **One Durable Object per user** holds sessions, files, memory, knowledge base, and share tokens in SQLite. No external database.
- **pi-durable** runs the agent loop and persists tasks; **QuickJS** runs codemode; **MCP** adds external tools. Models come only from what you configure in Settings — any OpenAI-compatible endpoint.

## Deploy

### One-click

The **Deploy to Cloudflare** button above (or [this link](https://deploy.workers.cloudflare.com/?url=https://github.com/dogbro2/durable-pi)) copies the repository into your GitHub account, builds it with Workers Builds, and deploys it to your Cloudflare account.

- **Build command**: set it to `npm run build:web`. The repo has no `build` script, so leaving this blank deploys without `dist-web/` and fails.
- **Deploy command**: keep the default `npx wrangler deploy`.
- After the first deploy, add `ACCESS_PASSWORD` under Worker → Settings → Variables and Secrets, then redeploy. **Without `ACCESS_PASSWORD` the Worker returns 503 instead of running open** (set `PI_ALLOW_OPEN=1` only for local debugging).
- No Vectorize index and no Workers AI binding are needed: `wrangler.jsonc` ships neither, and the knowledge base uses SQLite FTS5. Vector retrieval only needs an OpenAI-compatible embedding API configured in Settings; the bindings are optional extras (see below).

### From the command line

```bash
npm install
npm run build:web
npx wrangler login
npx wrangler deploy
npx wrangler secret put ACCESS_PASSWORD
```

Or push to `main` and let GitHub Actions deploy. Add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `SMOKE_PASSWORD` to the repository secrets; CI runs the test suite, deploys, and smoke-tests the live Worker.

### Optional: embeddings, vector search, and PDF/DOCX import

Everything here is configured per user in **Settings → 對話 → 知識庫檢索**. The code has no default embedding model or provider: until you pick one, the knowledge base uses FTS5 keyword search exactly as before.

| Setting | Options | Notes |
| --- | --- | --- |
| Embedding provider | Off · Workers AI · OpenAI-compatible API | Workers AI is selectable only when the `AI` binding exists. OpenAI-compatible means any `POST {baseUrl}/embeddings` endpoint; you can type a base URL + API key or reuse one of your chat providers. |
| Model | free text | e.g. `text-embedding-3-small` (OpenAI-compatible) or `@cf/google/embeddinggemma-300m` (Workers AI). Dimensions are detected from the first call and stored. |
| Vector store | Auto · Vectorize · SQLite | Auto = Vectorize when `KB_VEC` is bound, otherwise the per-user DO SQLite (`kb_vectors`, Float32 BLOBs, brute-force cosine). |
| PDF / DOCX conversion | Off · Workers AI | Uses `env.AI.toMarkdown`; needs the `AI` binding. Off → PDF/DOCX import returns `501 ai_unavailable`. |

Use **測試** (Test) to embed a sample string and see the dimensions or the error. When you change the provider, model, store, or the model's output dimensions change, existing vectors are marked stale and never mixed into results; click **重建向量索引** (Re-index) to re-embed in batches (200 per click; `GET /api/kb/status` reports `indexed`, `pending`, `stale`).

**Minimal setup (no Cloudflare bindings):** pick "OpenAI 相容 API", fill the base URL / key / model, save, test, then switch retrieval to 向量 or 混合.

**Optional bindings** — add them to `wrangler.jsonc` only if you want them, then redeploy:

```jsonc
"ai": { "binding": "AI" },                                     // Workers AI embeddings and/or PDF/DOCX conversion
"vectorize": [{ "binding": "KB_VEC", "index_name": "pi-kb" }],  // Vectorize instead of SQLite
```

A Vectorize index has a fixed dimension set at creation, so create it to match your model (e.g. `npx wrangler vectorize create pi-kb --dimensions=768 --metric=cosine`) and recreate it if you switch to a model with different dimensions — or choose the SQLite store.

Notes:

- **Upgrading:** vectors built by earlier versions (which hard-coded a Workers AI model) are shown as stale. Nothing is re-embedded silently: configure a model, then re-index. PDF/DOCX conversion is now opt-in even when the `AI` binding exists.
- The SQLite store scans all vectors of the current model per query (brute force). That is fine for thousands of chunks; for very large knowledge bases use Vectorize.
- `wrangler dev` has no working `AI` / `Vectorize` bindings; the SQLite store with an OpenAI-compatible API works locally.
- Set `CF_DISABLE_VECTOR=1` to force keyword-only retrieval regardless of settings (used by the test suite).
- Switching back to `fts` stops querying the vectors but does not delete them.
- Embedding calls bill to whichever provider you configure; Vectorize has its own quota.
- Embedding settings are included in `GET /api/backup` without the API key; vectors are not (re-index after restoring).

## Is it for you?

**Yes** if you want an AI workspace you own, reports you can share as links, or isolated spaces for a small team — without running a server.

**No** if you want a zero-setup SaaS, need vector/semantic search over millions of documents, or want a coding IDE rather than a general workspace.

## Docs

- [繁體中文 README](README.zh-TW.md) — full feature table, architecture notes, HTTP API, and operational caveats
- [v1.0.0 release notes](docs/release-notes-v1.0.0.md) — what shipped, with demo links
- [Knowledge base design](docs/knowledge-base.md) — why FTS5, how chunking and prefetch work, limits
- [Changelog](CHANGELOG.md) — every release; v1.0.0 entries carry PR numbers

## License

[MIT](LICENSE). Not affiliated with Cloudflare, Inc. Cloudflare, Workers, and Durable Objects are trademarks of Cloudflare, Inc.
