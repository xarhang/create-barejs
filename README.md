# create-barejs

The official multi-runtime & serverless scaffolding tool for **[BareJS](https://github.com/xarhang/bareJS)** — a batteries-included, zero-dependency JIT-compiled TypeScript web framework for **Bun**, **Node.js** (native & **`uWebSockets.js`**), **Deno**, **Cloudflare Workers**, **AWS Lambda**, **Cloudflare Pages**, and **Netlify**.

[![NPM Version](https://img.shields.io/npm/v/create-barejs.svg)](https://www.npmjs.com/package/create-barejs)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Quick Start

Initialize a new project interactively or pass runtime, validator, and production kit flags directly:

```bash
# Interactive (prompts for all 8 targets)
bun create barejs my-app

# 8 Runtime & Serverless Targets:
bun create barejs my-bun-app --bun
bun create barejs my-node-app --node
bun create barejs my-uws-app --node-uws
bun create barejs my-deno-app --deno
bun create barejs my-edge-app --edge
bun create barejs my-lambda-app --aws-lambda
bun create barejs my-pages-app --cloudflare-pages
bun create barejs my-netlify-app --netlify

# Choose validator + optional AI-Native & production kit subpaths:
bun create barejs my-ai-api --bun --ai --metrics
bun create barejs my-api --bun --zod --devtools --mcp --metrics
bun create barejs my-zero-dep-api --bun --native

# Without Bun (Node.js >= 20). The options come after `--`:
npm create barejs@latest my-node-app -- --node
```

Every scaffolded project includes `AGENTS.md` (tells AI coding agents to read the skill and `llms.txt` that come with the installed `barejs`; on Deno, `deno task skill` prints where they are), a `routes` script across all 8 runtimes (prints registered routes & diagnostics without starting a server), and dev-mode 404 `hint` ("did you mean …") — requires `barejs@^0.3.6`.

## CLI Options

### Runtime / Serverless Targets (8)
| Flag | Description |
| :--- | :--- |
| `--runtime <target>` | `bun` (default), `node`, `node-uws`, `deno`, `edge`, `aws-lambda`, `cloudflare-pages`, `netlify` |
| `--bun` | Bun native (`Bun.serve({ routes })` + JIT) |
| `--node` | Node.js `>= 20` (`barejs/node` native HTTP & RFC 6455 WS) |
| `--node-uws`, `--uws` | Node.js `>= 22` + `uWebSockets.js` Tier 1 fast-path |
| `--deno` | Deno 2 (`Deno.serve({ port }, app.fetch)` + `deno.json` with `barejs/` subpath map & JSX) |
| `--edge` | Cloudflare Workers (`barejs/edge` zero-Node + `wrangler.toml`) |
| `--aws-lambda`, `--lambda` | AWS Lambda (`barejs/aws-lambda` + `esbuild` bundle script) |
| `--cloudflare-pages`, `--cf-pages` | Cloudflare Pages Functions (`functions/[[path]].ts` + `barejs/cloudflare-pages`) |
| `--netlify` | Netlify Functions v2 (`netlify/functions/api.ts` + `barejs/netlify` + `netlify.toml`) |

### Validator & Production Kit Options
| Flag | Description |
| :--- | :--- |
| `--validator <engine>` | `typebox` (default), `zod`, or `native` (zero extra deps) |
| `--typebox` / `--zod` / `--native` | Shortcuts for `--validator` |
| `--ai` | AI-Native starter: `barejs/ai` (`aiDataStream` at `POST /ai/chat`) + `barejs/memory` (`createMemory`/`toMcpTools`) mounted on `barejs/mcp` (`/mcp`) |
| `--devtools` | Mount `barejs/devtools` live inspector UI at `/__bare` (auto-disabled in production) |
| `--mcp` | Mount `barejs/mcp` Streamable HTTP MCP server at `/mcp` (auto-discovers routes) |
| `--metrics` | Mount `barejs/metrics` Prometheus endpoint at `/metrics` |
| `--grpc` | Add `barejs/grpc` starter service (`greeter.Greeter/SayHello` on `GRPC_PORT`, default `50051`) — Bun, Node.js, and `node-uws` only |
| `--no-install` | Scaffold project files without running package installation |
| `-h, --help` | Display CLI help message |

The validator options and `--ai`, `--devtools`, `--mcp` and `--metrics` are for the Bun, Node.js, Deno and AWS Lambda targets. `--grpc` is for Bun, Node.js, and `node-uws` only. The `edge`, `cloudflare-pages` and `netlify` templates do not use them, and the CLI says so (it also warns when `--grpc` is passed with `deno` or `aws-lambda`).

`-r` and `-v` also work, but not with `bun create`, which takes them for its own options.

The tests of every target but Node.js and Deno run with `bun test`.

Deno does not install versions younger than 24 hours, so a Deno project gets the newest BareJS that is older than that.

## What's Generated?

- **Chained `export const app` & `export type App = typeof app`**: Ready for end-to-end typed `bareRpc<App>` / `bareClient<App>` inference (including the browser-only, zero-server-code `barejs/client` subpath).
- **AI-Native Option (`--ai`)**: Scaffolds a Vercel AI SDK Data Stream v1 endpoint (`POST /ai/chat` via `barejs/ai`) plus tenant-isolated Agent Memory tools (`barejs/memory`) exposed over Streamable HTTP MCP (`/mcp` via `barejs/mcp`).
- **Security & Observability**: `securityHeaders()` (OWASP defaults), `cors()`, W3C `tracing()`, structured JSON logging (`useLog({ format: "json" })`), `healthcheck()` (`/health`, `/ready`), and OpenAPI 3.1 + Scalar UI (`/docs`).
- **Modern BareJS Patterns**: Regex-constrained params (`/users/:id{[0-9]+}`), per-status `response` schemas (`200`/`404` & `201`) with automatic secret stripping, RFC 9457 `ctx.problem(404, ...)`, and main-entry guards (`import.meta.main` / `fileURLToPath`) with `PORT` env support.
- **Edge Targets (`edge`, `cloudflare-pages`, `netlify`)**: `barejs/edge` (zero `node:*`, zero external deps), `barejs/cache`, `barejs/etag`, `interface Env`, and `ctx.problem(404, ...)`.
- **In-Memory Tests (`index.test.ts`)**: Generated test suite using `app.request()` and `bareRpc(app)` (or `app.fetch()` on Edge).
- **JSX & Strict TypeScript**: Pre-configured `"jsxImportSource": "barejs"` in `tsconfig.json` and `deno.json`, plus `test` and `typecheck` scripts.

## AI Agent Skill

Install the official BareJS AI Agent Skill in your project:

```bash
bunx skills add xarhang/bareJS
```

---

**Maintained by [xarhang](https://github.com/xarhang)** | **License: MIT**