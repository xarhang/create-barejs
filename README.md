# create-barejs

The official multi-runtime scaffolding tool for **[BareJS](https://github.com/xarhang/bareJS)** — an ultra-fast, zero-allocation JIT-compiled web framework for **Bun**, **Node.js** (native & **`uWebSockets.js`**), **Deno**, and **Edge / Cloudflare Workers** (`barejs/edge`).

[![NPM Version](https://img.shields.io/npm/v/create-barejs.svg)](https://www.npmjs.com/package/create-barejs)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Why BareJS?

BareJS isn't just another framework; it's a batteries-included web engine built to eliminate overhead at every layer of the HTTP lifecycle:

* **O(1) JIT Route Compilation & Native Offloading**: Static routes compile to a top-level `switch` fast-path and dynamic routes use a radix jump-table (`:params`, `*` wildcards). On Bun, eligible routes offload to `Bun.serve({ routes })`; on Node.js, optional `uWebSockets.js` (`{ engine: "uws" }`) unlocks Tier 1 direct `uWS` routing.
* **20 KB gz Zero-Node Edge Bundle (`barejs/edge`)**: Drop-in `export default app` for **Cloudflare Workers**, Vercel Edge, and Deno Deploy with full Web Crypto `bareAuth`, `csrf()`, `idempotency()`, signed cookies, `cors()`, `securityHeaders()`, W3C `tracing()`, and `healthcheck()`.
* **Bounded LIFO Context Pooling**: Eliminates Garbage Collection (GC) spikes by recycling `Context` objects through a lazy bounded LIFO pool (`0..65536`) with a dev-mode Use-After-Free Proxy guard.
* **Unified Schema Validation & Secret Stripping**: First-class **Standard Schema v1** (Valibot, ArkType, Zod 4, Effect), **TypeBox**, **Zod**, and **Native JSON Schema** validation (`params`, `query`, `headers`, `cookies`, `body`, `response`) with auto-coercion and automatic response secret stripping.
* **Production Ready Out of the Box**: Pre-configured with structured JSON logging (`app.useLog({ format: "json" })`), `securityHeaders()` (with OWASP defaults), `healthcheck()` (`/health`, `/ready`), and **OpenAPI 3.1 + Scalar UI** (`app.docs("/docs")`).

## Quick Start

Initialize a new project interactively or pass a target runtime flag:

```bash
# Interactive (prompts for Bun, Node.js, Node.js + uWebSockets.js, Deno, or Edge / Cloudflare Workers)
bun create barejs my-awesome-app

# Or specify the target runtime directly:
bun create barejs my-bun-app --bun
bun create barejs my-node-app --node
bun create barejs my-uws-app --node-uws
bun create barejs my-deno-app --deno
bun create barejs my-edge-app --edge
```

### CLI Options

| Flag | Description |
| :--- | :--- |
| `-r, --runtime <target>` | Target runtime: `bun` (default), `node`, `node-uws`, `deno`, or `edge` |
| `--bun` | Shortcut for `--runtime bun` |
| `--node` | Shortcut for `--runtime node` (`barejs/node` on Node.js >= 20) |
| `--node-uws`, `--uws` | Shortcut for `--runtime node-uws` (`barejs/node` + `uWebSockets.js` Tier 1 fast-path) |
| `--deno` | Shortcut for `--runtime deno` (`Deno.serve` + `deno.json`) |
| `--edge` | Shortcut for `--runtime edge` (`barejs/edge` 20 KB gz zero-Node bundle + Cloudflare Workers `wrangler.toml`) |
| `--no-install` | Scaffold project files without running package installation |
| `-h, --help` | Display CLI help message |

### What's Inside?

Running `create-barejs` generates a production-ready starter project including:

* **`index.ts`**:
  * **Bun / Node.js / Deno**: `app.useLog({ format: "json" })`, `securityHeaders()`, `healthcheck({ path: "/health", readyPath: "/ready" })`, `app.docs("/docs")` (**OpenAPI 3.1** + **Scalar UI**), and sample routes with TypeBox validation & response secret stripping.
  * **Edge / Cloudflare Workers (`--edge`)**: Imports `{ BareJS, cors, securityHeaders, tracing, healthcheck } from "barejs/edge"` (20 KB gz zero-Node bundle) with `export default app;`.
* **`wrangler.toml`** (`--edge` only): Pre-configured Cloudflare Workers manifest (`name`, `main = "index.ts"`, `compatibility_date = "2026-01-01"`).
* **`package.json` / `deno.json`**: Automatically fetches the latest published `barejs` version from the npm registry (e.g., `^0.2.21`, falling back to `"latest"` if offline), plus runtime-specific dependencies (`@sinclair/typebox`, `uWebSockets.js` for `--node-uws`, or `@cloudflare/workers-types` + `wrangler` for `--edge`).
* **`tsconfig.json`**: Strict TypeScript setup tailored to the chosen runtime (`bun-types`, `node`, or `@cloudflare/workers-types`).

## Development

Once created, start the development server with hot-reloading:

```bash
cd my-awesome-app

# Bun
bun dev

# Node.js / Node.js + uWebSockets.js
npm run dev

# Deno
deno task dev

# Edge / Cloudflare Workers
npm run dev       # runs npx wrangler dev
npm run deploy    # deploys via npx wrangler deploy
```

Then open:
* **API**: `http://localhost:3000` (or Wrangler's local dev URL for `--edge`)
* **Interactive OpenAPI Docs (Scalar)**: `http://localhost:3000/docs`
* **OpenAPI 3.1 Spec**: `http://localhost:3000/docs/json`

## 📘 Documentation

For advanced usage — including **16-Algorithm JWS / Post-Quantum JWT & JWKS Authentication (`bareAuth`)**, **Password Hashing (`Hash`)**, **Rate Limiting & Idempotency**, **WebSockets & SSE**, **JSON-RPC 2.0**, **MCP / AI Streaming / Durable Workflows**, **`bareRpc` & `bareClient` End-to-End Type Safety**, and the **Official AI Agent Skill (`bunx skills add xarhang/bareJS`)** — visit the main [BareJS Repository](https://github.com/xarhang/bareJS).

---

**Maintained by [xarhang](https://github.com/xarhang)** | **License: MIT**