#!/usr/bin/env node
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

type RuntimeTarget =
  | "bun"
  | "node"
  | "node-uws"
  | "deno"
  | "edge"
  | "aws-lambda"
  | "cloudflare-pages"
  | "netlify";

type ValidatorTarget = "typebox" | "zod" | "native";

const VALID_RUNTIMES: readonly RuntimeTarget[] = [
  "bun",
  "node",
  "node-uws",
  "deno",
  "edge",
  "aws-lambda",
  "cloudflare-pages",
  "netlify"
];

const VALID_VALIDATORS: readonly ValidatorTarget[] = ["typebox", "zod", "native"];

const EDGE_RUNTIMES = new Set<RuntimeTarget>(["edge", "cloudflare-pages", "netlify"]);
const GRPC_RUNTIMES = new Set<RuntimeTarget>(["bun", "node", "node-uws"]);

/** BareJS does not use uWebSockets.js older than 20.70. It is not on npm, so the version is written here. */
const UWS_VERSION = "v20.72.0";

interface CliOptions {
  projectName?: string;
  runtime?: RuntimeTarget;
  validator: ValidatorTarget;
  /** The validator was named on the command line. */
  validatorChosen: boolean;
  devtools: boolean;
  mcp: boolean;
  metrics: boolean;
  ai: boolean;
  grpc: boolean;
  noInstall: boolean;
  help: boolean;
}

async function resolveLatestVersion(pkg: string, fallback = "latest"): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(`https://registry.npmjs.org/${pkg}/latest`, {
      signal: controller.signal,
      headers: { accept: "application/json" }
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = (await res.json()) as { version?: string };
      if (data.version) {
        return `^${data.version}`;
      }
    }
  } catch {
    // Fallback if offline or registry unreachable
  }
  return fallback;
}

/** Deno installs no version that is younger than this (`minimumDependencyAge`, 24 hours by default). */
const DENO_MINIMUM_AGE_MS = 24 * 60 * 60 * 1000;

const compareVersions = (a: string, b: string): number => {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
};

/** The newest version that Deno accepts today. A range from a release of the last day would match nothing. */
async function resolveVersionForDeno(pkg: string, fallback = "latest"): Promise<string> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { accept: "application/json" }
    });
    if (!res.ok) return fallback;
    const data = (await res.json()) as {
      "dist-tags": { latest: string };
      time: Record<string, string>;
      versions: Record<string, { deprecated?: string }>;
    };
    // An hour more, for clocks that differ
    const newest = Date.now() - DENO_MINIMUM_AGE_MS - 60 * 60 * 1000;
    const old = Object.keys(data.versions)
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && !data.versions[v]!.deprecated && Date.parse(data.time[v]!) < newest)
      .filter((v) => compareVersions(v, data["dist-tags"].latest) <= 0)
      .sort(compareVersions);
    return old.length > 0 ? `^${old.at(-1)}` : fallback;
  } catch {
    return fallback;
  }
}

const isBunInstalled = (): boolean =>
  "Bun" in globalThis || spawnSync("bun", ["--version"], { stdio: "ignore", shell: process.platform === "win32" }).status === 0;

function printHelp() {
  console.log(`
🚀 create-barejs — Official Multi-Runtime & Serverless Starter for BareJS

Usage:
  bun create barejs <project-name> [options]
  npm create barejs@latest <project-name> -- [options]

Runtime Targets (8):
  --runtime <target>          bun (default) | node | node-uws | deno | edge |
                              aws-lambda | cloudflare-pages | netlify
  --bun                       Shortcut for --runtime bun
  --node                      Shortcut for --runtime node (Node.js >= 20)
  --node-uws, --uws           Shortcut for --runtime node-uws (Node.js >= 22 + uWebSockets.js)
  --deno                      Shortcut for --runtime deno (Deno 2)
  --edge                      Shortcut for --runtime edge (Cloudflare Workers, zero-Node bundle)
  --aws-lambda, --lambda      Shortcut for --runtime aws-lambda (barejs/aws-lambda + esbuild)
  --cloudflare-pages, --cf-pages  Shortcut for --runtime cloudflare-pages (functions/[[path]].ts)
  --netlify                   Shortcut for --runtime netlify (netlify/functions/api.ts)

Validator Options (BareJS server & Lambda targets):
  --validator <engine>        typebox (default) | zod | native
  --typebox                   Use TypeBox (@sinclair/typebox) [default]
  --zod                       Use Zod (zod)
  --native                    Use BareJS built-in zero-dep JSON Schema (native)

Production & AI-Native Kit Subpaths (BareJS server & Lambda targets):
  --devtools                  Mount barejs/devtools live inspector UI at /__bare
  --mcp                       Mount barejs/mcp Streamable HTTP MCP server at /mcp
  --metrics                   Mount barejs/metrics Prometheus endpoint at /metrics
  --ai                        Add AI-Native kit (barejs/ai Data Stream v1 + barejs/memory + MCP tools)
  --grpc                      Mount barejs/grpc starter gRPC service on :50051 (Bun 1.5+ / Node.js >= 20)

General Options:
  --no-install                Skip automatic dependency installation
  -h, --help                  Show this help message
`);
}

function parseArgs(argv: string[]): CliOptions {
  let projectName: string | undefined;
  let runtime: RuntimeTarget | undefined;
  let validator: ValidatorTarget | undefined;
  let devtools = false;
  let mcp = false;
  let metrics = false;
  let ai = false;
  let grpc = false;
  let noInstall = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]?.trim();
    if (!arg) continue;

    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--no-install") {
      noInstall = true;
    } else if (arg === "--bun") {
      runtime = "bun";
    } else if (arg === "--node") {
      runtime = "node";
    } else if (arg === "--node-uws" || arg === "--uws") {
      runtime = "node-uws";
    } else if (arg === "--deno") {
      runtime = "deno";
    } else if (arg === "--edge") {
      runtime = "edge";
    } else if (arg === "--aws-lambda" || arg === "--lambda") {
      runtime = "aws-lambda";
    } else if (arg === "--cloudflare-pages" || arg === "--cf-pages") {
      runtime = "cloudflare-pages";
    } else if (arg === "--netlify") {
      runtime = "netlify";
    } else if (arg === "--typebox") {
      validator = "typebox";
    } else if (arg === "--zod") {
      validator = "zod";
    } else if (arg === "--native") {
      validator = "native";
    } else if (arg === "--devtools") {
      devtools = true;
    } else if (arg === "--mcp") {
      mcp = true;
    } else if (arg === "--metrics") {
      metrics = true;
    } else if (arg === "--ai") {
      ai = true;
    } else if (arg === "--grpc") {
      grpc = true;
    } else if (arg === "-r" || arg === "--runtime") {
      const val = argv[++i]?.trim().toLowerCase() as RuntimeTarget | undefined;
      if (!val || !VALID_RUNTIMES.includes(val)) {
        console.error(`❌ Error: Invalid runtime "${val ?? ""}". Expected one of: ${VALID_RUNTIMES.join(", ")}`);
        process.exit(1);
      }
      runtime = val;
    } else if (arg.startsWith("--runtime=")) {
      const val = arg.slice("--runtime=".length).trim().toLowerCase() as RuntimeTarget;
      if (!VALID_RUNTIMES.includes(val)) {
        console.error(`❌ Error: Invalid runtime "${val}". Expected one of: ${VALID_RUNTIMES.join(", ")}`);
        process.exit(1);
      }
      runtime = val;
    } else if (arg === "-v" || arg === "--validator") {
      const val = argv[++i]?.trim().toLowerCase() as ValidatorTarget | undefined;
      if (!val || !VALID_VALIDATORS.includes(val)) {
        console.error(`❌ Error: Invalid validator "${val ?? ""}". Expected one of: ${VALID_VALIDATORS.join(", ")}`);
        process.exit(1);
      }
      validator = val;
    } else if (arg.startsWith("--validator=")) {
      const val = arg.slice("--validator=".length).trim().toLowerCase() as ValidatorTarget;
      if (!VALID_VALIDATORS.includes(val)) {
        console.error(`❌ Error: Invalid validator "${val}". Expected one of: ${VALID_VALIDATORS.join(", ")}`);
        process.exit(1);
      }
      validator = val;
    } else if (!arg.startsWith("-")) {
      if (!projectName) {
        projectName = arg;
      }
    } else {
      console.error(`❌ Error: Unknown option "${arg}". Run with --help for usage.`);
      process.exit(1);
    }
  }

  return { projectName, runtime, validator: validator ?? "typebox", validatorChosen: validator !== undefined, devtools, mcp, metrics, ai, grpc, noInstall, help };
}

async function promptRuntime(): Promise<RuntimeTarget> {
  if (!process.stdin.isTTY) {
    return "bun";
  }

  console.log("\nSelect a target runtime / platform:");
  console.log("  1) Bun (Native Bun.serve + JIT route offloading) [default]");
  console.log("  2) Node.js (barejs/node — Node >= 20 native HTTP & RFC 6455 WS)");
  console.log("  3) Node.js + uWebSockets.js (barejs/node with Tier 1 uWS fast-path — Node >= 22)");
  console.log("  4) Deno (Deno.serve + native Deno.upgradeWebSocket)");
  console.log("  5) Edge / Cloudflare Workers (barejs/edge — zero-Node bundle + Wrangler)");
  console.log("  6) AWS Lambda (barejs/aws-lambda + esbuild bundle)");
  console.log("  7) Cloudflare Pages Functions (barejs/cloudflare-pages + functions/[[path]].ts)");
  console.log("  8) Netlify Functions v2 (barejs/netlify + netlify/functions/api.ts)");

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question("Target [1-8, default: 1]: ")).trim().toLowerCase();
    if (answer === "" || answer === "1" || answer === "bun") return "bun";
    if (answer === "2" || answer === "node") return "node";
    if (answer === "3" || answer === "node-uws" || answer === "uws") return "node-uws";
    if (answer === "4" || answer === "deno") return "deno";
    if (answer === "5" || answer === "edge" || answer === "cloudflare" || answer === "workers") return "edge";
    if (answer === "6" || answer === "aws-lambda" || answer === "lambda") return "aws-lambda";
    if (answer === "7" || answer === "cloudflare-pages" || answer === "cf-pages" || answer === "pages") return "cloudflare-pages";
    if (answer === "8" || answer === "netlify") return "netlify";
    console.log(`ℹ️  Unrecognized selection "${answer}", defaulting to Bun.`);
    return "bun";
  } finally {
    rl.close();
  }
}

function buildEdgeStarterCode(runtime: "edge" | "cloudflare-pages" | "netlify"): string {
  const adapterImport =
    runtime === "cloudflare-pages"
      ? `import { handle } from "barejs/cloudflare-pages";\n`
      : runtime === "netlify"
      ? `import { handle } from "barejs/netlify";\n`
      : "";

  const exportBlock =
    runtime === "cloudflare-pages"
      ? `export type App = typeof app;\nexport const onRequest = handle(app);\n`
      : runtime === "netlify"
      ? `export type App = typeof app;\nexport default handle(app);\nexport const config = { path: "/*" };\n`
      : `export type App = typeof app;\nexport default app;\n`;

  return `import { BareJS, cors, securityHeaders, tracing, healthcheck } from "barejs/edge";
import { cache } from "barejs/cache";
import { etag } from "barejs/etag";
${adapterImport}
export interface Env {
  APP_ENV?: string;
}

export const app = new BareJS<Env>()
  .use(
    securityHeaders(),
    cors(),
    tracing(),
    etag(),
    healthcheck({ path: "/health", readyPath: "/ready", version: "1.0.0" })
  )
  .get("/", cache({ cacheControl: "public, max-age=60" }), (ctx) => ({
    message: "Welcome to BareJS Edge!",
    runtime: ${JSON.stringify(runtime)},
    bundle: "barejs/edge (zero-Node bundle)",
    env: ctx.env?.APP_ENV ?? "development"
  }))
  .get("/users/:id{[0-9]+}", (ctx) => {
    const id = Number(ctx.params.id);
    if (id === 0) {
      return ctx.problem(404, {
        code: "USER_NOT_FOUND",
        detail: "User 0 does not exist"
      });
    }
    return {
      id,
      message: \`User ID is \${id}\`
    };
  })
  .post("/submit", async (ctx) => {
    const data = await ctx.jsonBody();
    ctx.status(201);
    return {
      received: true,
      data
    };
  });

${exportBlock}`;
}

function buildSchemaSnippets(validator: ValidatorTarget) {
  if (validator === "zod") {
    return {
      coreImport: "",
      extraImport: `import { z } from "zod";\n`,
      rootResponse: `z.object({
        message: z.string(),
        runtime: z.string(),
        docs: z.string()
      })`,
      userParams: `z.object({ id: z.coerce.number().int() })`,
      user200: `z.object({ id: z.number().int(), message: z.string() })`,
      user404: `z.object({
          type: z.string(),
          title: z.string(),
          status: z.number(),
          code: z.string(),
          detail: z.string()
        })`,
      submitBody: `z.object({
        name: z.string().min(1),
        qty: z.number().int().min(1).optional()
      })`,
      submit201: `z.object({
          received: z.boolean(),
          data: z.object({
            name: z.string(),
            qty: z.number().int().optional()
          })
        })`
    };
  }

  if (validator === "native") {
    return {
      coreImport: ", native",
      extraImport: "",
      rootResponse: `native({
        type: "object",
        required: ["message", "runtime", "docs"],
        properties: {
          message: { type: "string" },
          runtime: { type: "string" },
          docs: { type: "string" }
        }
      })`,
      userParams: `native({
        type: "object",
        required: ["id"],
        properties: { id: { type: "integer" } }
      })`,
      user200: `native({
          type: "object",
          required: ["id", "message"],
          properties: { id: { type: "integer" }, message: { type: "string" } }
        })`,
      user404: `native({
          type: "object",
          required: ["type", "title", "status", "code", "detail"],
          properties: {
            type: { type: "string" },
            title: { type: "string" },
            status: { type: "number" },
            code: { type: "string" },
            detail: { type: "string" }
          }
        })`,
      submitBody: `native({
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1 },
          qty: { type: "integer", minimum: 1 }
        }
      })`,
      submit201: `native({
          type: "object",
          required: ["received", "data"],
          properties: {
            received: { type: "boolean" },
            data: {
              type: "object",
              required: ["name"],
              properties: {
                name: { type: "string" },
                qty: { type: "integer" }
              }
            }
          }
        })`
    };
  }

  // Default: typebox
  return {
    coreImport: ", Type",
    extraImport: "",
    rootResponse: `Type.Object({
        message: Type.String(),
        runtime: Type.String(),
        docs: Type.String()
      })`,
    userParams: `Type.Object({ id: Type.Integer() })`,
    user200: `Type.Object({ id: Type.Integer(), message: Type.String() })`,
    user404: `Type.Object({
          type: Type.String(),
          title: Type.String(),
          status: Type.Number(),
          code: Type.String(),
          detail: Type.String()
        })`,
    submitBody: `Type.Object({
        name: Type.String({ minLength: 1 }),
        qty: Type.Optional(Type.Integer({ minimum: 1 }))
      })`,
    submit201: `Type.Object({
          received: Type.Boolean(),
          data: Type.Object({
            name: Type.String(),
            qty: Type.Optional(Type.Integer())
          })
        })`
  };
}

function buildServerStarterCode(
  pkgName: string,
  runtime: "bun" | "node" | "node-uws" | "deno" | "aws-lambda",
  opts: Pick<CliOptions, "validator" | "devtools" | "mcp" | "metrics" | "ai" | "grpc">
): string {
  const isNode = runtime === "node" || runtime === "node-uws";
  const isUws = runtime === "node-uws";
  const isDeno = runtime === "deno";
  const isLambda = runtime === "aws-lambda";
  const useGrpc = opts.grpc && GRPC_RUNTIMES.has(runtime);

  const importPkg = isNode ? "barejs/node" : "barejs";
  const schemas = buildSchemaSnippets(opts.validator);

  const extraImports: string[] = [];
  if (isNode) {
    extraImports.push(`import { resolve } from "node:path";`);
    extraImports.push(`import { fileURLToPath } from "node:url";`);
  }
  if (schemas.extraImport) extraImports.push(schemas.extraImport.trimEnd());
  if (isLambda) extraImports.push(`import { awsLambda } from "barejs/aws-lambda";`);
  if (opts.devtools) extraImports.push(`import { devtools } from "barejs/devtools";`);
  if (opts.metrics) extraImports.push(`import { metrics } from "barejs/metrics";`);
  if (opts.mcp || opts.ai) extraImports.push(`import { mcp } from "barejs/mcp";`);
  if (opts.ai) {
    extraImports.push(`import { aiDataStream } from "barejs/ai";`);
    extraImports.push(`import { createMemory, toMcpTools } from "barejs/memory";`);
  }
  if (useGrpc) {
    extraImports.push(`import { defineService, grpc, proto } from "barejs/grpc";`);
  }

  const preRoutePlugins: string[] = [
    `securityHeaders()`,
    `cors()`,
    `tracing()`,
    `healthcheck({ path: "/health", readyPath: "/ready", version: "1.0.0" })`
  ];
  if (opts.devtools) preRoutePlugins.push(`devtools({ path: "/__bare" })`);
  if (opts.metrics) preRoutePlugins.push(`metrics("/metrics")`);

  const aiSetup = opts.ai ? `export const memory = createMemory();\n\n` : "";
  const grpcSetup = useGrpc
    ? `const HelloRequest = proto.message({ name: proto.string(1) }, "HelloRequest");\nconst HelloReply = proto.message({ message: proto.string(1) }, "HelloReply");\nexport const greeter = defineService("greeter.Greeter", {\n  SayHello: {\n    request: HelloRequest,\n    response: HelloReply,\n    handler: (req: { name?: string }) => ({ message: \`Hello, \${req.name || "world"}!\` })\n  }\n});\n\n`
    : "";
  const aiRoute = opts.ai
    ? `\n  .post("/ai/chat", async (ctx) => {\n    const payload = (await ctx.jsonBody().catch(() => ({}))) as { prompt?: string };\n    const prompt = String(payload?.prompt ?? "Hello from BareJS AI!");\n    return aiDataStream((emit) => {\n      emit.text(\`Echo: \${prompt}\`);\n      emit.finish({ finishReason: "stop" });\n    });\n  })`
    : "";

  const postRouteMcp = opts.ai
    ? `\n  // Mount MCP after routes with tenant-isolated Agent Memory tools (barejs/memory)\n  .use(\n    mcp({\n      path: "/mcp",\n      name: ${JSON.stringify(`${pkgName}-mcp`)},\n      tools: toMcpTools(memory, (ctx) => ({\n        tenantId: ctx.req.headers.get("x-tenant") ?? "default",\n        userId: ctx.req.headers.get("x-user") ?? "anonymous"\n      }))\n    })\n  )`
    : opts.mcp
    ? `\n  // Mount MCP after routes so it auto-discovers every registered endpoint\n  .use(mcp({ path: "/mcp", name: ${JSON.stringify(`${pkgName}-mcp`)} }))`
    : "";
  const postRouteGrpc = useGrpc
    ? `\n  // Mount zero-dep gRPC server on its own HTTP/2 port (starts on app.listen())\n  .use(grpc({ port: Number(process.env.GRPC_PORT ?? 50051), services: [greeter] }))`
    : "";

  let entryBlock = "";
  if (isLambda) {
    entryBlock = `export const handler = awsLambda(app);\n`;
  } else if (isDeno) {
    entryBlock = `if (import.meta.main) {
  const port = Number(Deno.env.get("PORT") ?? 3000);
  Deno.serve({ port }, app.fetch);
  console.log(\`🔥 BareJS (Deno) running on http://localhost:\${port} (Docs: http://localhost:\${port}/docs)\`);
}\n`;
  } else if (isNode) {
    const listenCall = isUws
      ? `app.listen(port, "0.0.0.0", false, { engine: "uws" })`
      : `app.listen(port)`;
    const label = isUws ? "Node.js + uWebSockets.js" : "Node.js";
    entryBlock = `if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  ${listenCall};
  console.log(\`🔥 BareJS (${label}) running on http://localhost:\${port} (Docs: http://localhost:\${port}/docs)\`);
}\n`;
  } else {
    entryBlock = `if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port);
  console.log(\`🔥 BareJS (Bun) running on http://localhost:\${port} (Docs: http://localhost:\${port}/docs)\`);
}\n`;
  }

  return `import { BareJS${schemas.coreImport}, cors, tracing, healthcheck, securityHeaders } from "${importPkg}";
${extraImports.length ? extraImports.join("\n") + "\n" : ""}
${aiSetup}${grpcSetup}export const app = new BareJS()
  .useLog({ format: "json" })
  .use(
    ${preRoutePlugins.join(",\n    ")}
  )
  .docs("/docs", {
    title: ${JSON.stringify(`${pkgName} API`)},
    version: "1.0.0",
    description: "High-performance BareJS API with unified schema validation & OpenAPI 3.1"
  })
  .get(
    "/",
    {
      detail: { summary: "Root welcome endpoint", tags: ["General"] },
      response: ${schemas.rootResponse}
    },
    () => ({
      message: "Welcome to BareJS!",
      runtime: ${JSON.stringify(runtime)},
      docs: "/docs"
    })
  )
  .get(
    "/users/:id{[0-9]+}",
    {
      detail: { summary: "Get user by numeric ID", tags: ["Users"] },
      params: ${schemas.userParams},
      response: {
        200: ${schemas.user200},
        404: ${schemas.user404}
      }
    },
    (ctx) => {
      const id = Number(ctx.params.id);
      if (id === 0) {
        return ctx.problem(404, {
          code: "USER_NOT_FOUND",
          detail: "User 0 does not exist"
        });
      }
      return {
        id,
        message: \`User ID is \${id}\`
      };
    }
  )
  .post(
    "/submit",
    {
      detail: { summary: "Submit payload with secret stripping", tags: ["General"] },
      body: ${schemas.submitBody},
      response: {
        201: ${schemas.submit201}
      }
    },
    (ctx) => {
      ctx.status(201);
      return {
        received: true,
        data: ctx.body,
        internal_secret: "stripped-by-response-schema"
      };
    }
  )${aiRoute}${postRouteMcp}${postRouteGrpc};

export type App = typeof app;

${entryBlock}`;
}

function buildStarterTest(runtime: RuntimeTarget): string {
  if (EDGE_RUNTIMES.has(runtime)) {
    const appImportPath =
      runtime === "cloudflare-pages"
        ? "./functions/[[path]]"
        : runtime === "netlify"
        ? "./netlify/functions/api"
        : "./index";
    return `import { describe, expect, test } from "bun:test";
import { app } from "${appImportPath}";

describe("BareJS Edge Starter", () => {
  test("GET / returns welcome payload", async () => {
    const res = await app.fetch(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { message: string; runtime: string };
    expect(data.message).toBe("Welcome to BareJS Edge!");
    expect(data.runtime).toBe(${JSON.stringify(runtime)});
  });

  test("GET /users/:id returns 200 or RFC 9457 404 Problem Details", async () => {
    const okRes = await app.fetch(new Request("http://localhost/users/42"));
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ id: 42, message: "User ID is 42" });

    const notFoundRes = await app.fetch(new Request("http://localhost/users/0"));
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("content-type")).toContain("application/problem+json");
    const err = (await notFoundRes.json()) as { code: string };
    expect(err.code).toBe("USER_NOT_FOUND");
  });
});
`;
  }

  if (runtime === "deno") {
    return `import { assertEquals } from "jsr:@std/assert";
import { bareRpc } from "barejs";
import { app } from "./index.ts";

Deno.test("GET / via app.request()", async () => {
  const res = await app.request("/");
  assertEquals(res.status, 200);
  const data = await res.json();
  assertEquals(data.message, "Welcome to BareJS!");
});

Deno.test("POST /submit via bareRpc(app) strips internal_secret", async () => {
  const api = bareRpc(app);
  const { data, status } = await api.submit.post({
    body: { name: "BareJS", qty: 2 }
  });
  assertEquals(status, 201);
  assertEquals(data, { received: true, data: { name: "BareJS", qty: 2 } });
});
`;
  }

  const testImport =
    runtime === "node" || runtime === "node-uws"
      ? `import { describe, it } from "node:test";\nimport assert from "node:assert/strict";`
      : `import { describe, expect, test } from "bun:test";`;

  if (runtime === "node" || runtime === "node-uws") {
    return `${testImport}
import { bareRpc } from "barejs/node";
import { app } from "./index.ts";

describe("BareJS Starter (In-Memory)", () => {
  it("GET / via app.request()", async () => {
    const res = await app.request("/");
    assert.equal(res.status, 200);
    const data = (await res.json()) as { message: string };
    assert.equal(data.message, "Welcome to BareJS!");
  });

  it("GET /users/0 returns RFC 9457 404 Problem Details", async () => {
    const res = await app.request("/users/0");
    assert.equal(res.status, 404);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, "USER_NOT_FOUND");
  });

  it("POST /submit via bareRpc(app) strips undeclared fields", async () => {
    const api = bareRpc(app);
    const { data, status } = await api.submit.post({
      body: { name: "BareJS", qty: 3 }
    });
    assert.equal(status, 201);
    assert.deepEqual(data, { received: true, data: { name: "BareJS", qty: 3 } });
  });
});
`;
  }

  return `${testImport}
import { bareRpc } from "barejs";
import { app } from "./index";

describe("BareJS Starter (In-Memory)", () => {
  test("GET / via app.request()", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const data = (await res.json()) as { message: string; runtime: string };
    expect(data.message).toBe("Welcome to BareJS!");
    expect(data.runtime).toBe(${JSON.stringify(runtime)});
  });

  test("GET /users/:id returns 200 and RFC 9457 404 Problem Details", async () => {
    const okRes = await app.request("/users/42");
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ id: 42, message: "User ID is 42" });

    const notFoundRes = await app.request("/users/0");
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("content-type")).toContain("application/problem+json");
    const err = (await notFoundRes.json()) as { code: string };
    expect(err.code).toBe("USER_NOT_FOUND");
  });

  test("POST /submit via bareRpc(app) validates body and strips internal_secret", async () => {
    const api = bareRpc(app);
    const { data, status } = await api.submit.post({
      body: { name: "BareJS", qty: 3 }
    });
    expect(status).toBe(201);
    expect(data).toEqual({ received: true, data: { name: "BareJS", qty: 3 } });
    expect("internal_secret" in (data as Record<string, unknown>)).toBe(false);
  });
});
`;
}

function buildWranglerToml(pkgName: string, isPages = false): string {
  if (isPages) {
    return `name = ${JSON.stringify(pkgName)}
compatibility_date = "2026-01-01"
pages_build_output_dir = "public"
`;
  }
  return `name = ${JSON.stringify(pkgName)}
main = "index.ts"
compatibility_date = "2026-01-01"
`;
}

function buildNetlifyToml(): string {
  return `[functions]
  directory = "netlify/functions"
  node_bundler = "esbuild"
`;
}

function buildPackageJson(
  pkgName: string,
  runtime: RuntimeTarget,
  validator: ValidatorTarget,
  versions: {
    bare: string;
    typebox: string;
    zod: string;
    workersTypes: string;
    wrangler: string;
    esbuild: string;
  }
) {
  const validatorDeps: Record<string, string> = {};
  if (!EDGE_RUNTIMES.has(runtime)) {
    if (validator === "typebox") validatorDeps["@sinclair/typebox"] = versions.typebox;
    else if (validator === "zod") validatorDeps["zod"] = versions.zod;
  }

  if (runtime === "edge" || runtime === "cloudflare-pages") {
    const devScript = runtime === "cloudflare-pages" ? "npx wrangler pages dev" : "npx wrangler dev";
    const deployScript = runtime === "cloudflare-pages" ? "npx wrangler pages deploy public" : "npx wrangler deploy";
    const entryPath = runtime === "cloudflare-pages" ? "./functions/[[path]].ts" : "./index.ts";
    return {
      name: pkgName,
      version: "1.0.0",
      type: "module",
      scripts: {
        dev: devScript,
        routes: `bun -e "import { app } from '${entryPath}'; for (const r of app.listRoutes()) console.log(r.method.padEnd(7), r.path); for (const w of app.findRouteIssues()) console.warn('⚠', w)"`,
        deploy: deployScript,
        test: "bun test",
        typecheck: "tsc --noEmit"
      },
      dependencies: {
        barejs: versions.bare
      },
      devDependencies: {
        "@cloudflare/workers-types": versions.workersTypes,
        "bun-types": "latest",
        wrangler: versions.wrangler,
        typescript: "^5.8.0"
      }
    };
  }

  if (runtime === "netlify") {
    return {
      name: pkgName,
      version: "1.0.0",
      type: "module",
      scripts: {
        dev: "npx netlify dev",
        routes: "bun -e \"import { app } from './netlify/functions/api.ts'; for (const r of app.listRoutes()) console.log(r.method.padEnd(7), r.path); for (const w of app.findRouteIssues()) console.warn('⚠', w)\"",
        deploy: "npx netlify deploy --prod",
        test: "bun test",
        typecheck: "tsc --noEmit"
      },
      dependencies: {
        barejs: versions.bare
      },
      devDependencies: {
        "bun-types": "latest",
        typescript: "^5.8.0"
      }
    };
  }

  if (runtime === "aws-lambda") {
    return {
      name: pkgName,
      version: "1.0.0",
      type: "module",
      scripts: {
        routes: "bun -e \"import { app } from './index.ts'; for (const r of app.listRoutes()) console.log(r.method.padEnd(7), r.path); for (const w of app.findRouteIssues()) console.warn('⚠', w)\"",
        build: "esbuild index.ts --bundle --platform=node --target=node22 --format=esm --outfile=dist/index.mjs",
        test: "bun test",
        typecheck: "tsc --noEmit"
      },
      dependencies: {
        barejs: versions.bare,
        ...validatorDeps
      },
      devDependencies: {
        esbuild: versions.esbuild,
        "@types/node": "^22.0.0",
        "bun-types": "latest",
        typescript: "^5.8.0"
      }
    };
  }

  if (runtime === "node" || runtime === "node-uws") {
    const dependencies: Record<string, string> = {
      barejs: versions.bare,
      ...validatorDeps
    };
    if (runtime === "node-uws") {
      dependencies["uWebSockets.js"] = `github:uNetworking/uWebSockets.js#${UWS_VERSION}`;
    }
    return {
      name: pkgName,
      version: "1.0.0",
      type: "module",
      scripts: {
        dev: "npx tsx watch index.ts",
        routes: "node --import tsx index.ts --routes",
        start: "node --import tsx index.ts",
        test: "node --import tsx --test index.test.ts",
        typecheck: "tsc --noEmit"
      },
      dependencies,
      devDependencies: {
        "@types/node": "^22.0.0",
        tsx: "^4.19.2",
        typescript: "^5.8.0"
      }
    };
  }

  return {
    name: pkgName,
    version: "1.0.0",
    type: "module",
    scripts: {
      dev: "bun --watch index.ts",
      routes: "bun index.ts --routes",
      build: "bun build ./index.ts --outdir ./dist --target bun",
      start: "bun ./dist/index.js",
      test: "bun test",
      typecheck: "tsc --noEmit"
    },
    dependencies: {
      barejs: versions.bare,
      ...validatorDeps
    },
    devDependencies: {
      "bun-types": "latest",
      typescript: "^5.8.0"
    }
  };
}

// The rules are in the skill that comes with `barejs`, so they fit the installed version and are not repeated here
function buildAgentsMd(pkgName: string, runtime: RuntimeTarget): string {
  const isDeno = runtime === "deno";
  const skill = isDeno
    ? `Before you write or edit code, run \`deno task skill\`. It prints where two files of the installed version are:

- \`SKILL.md\`: read it first. It has the rules, common mistakes, import paths and examples.
- \`llms.txt\`: every option, default and error code. It is long, so search it.

If the task does not work, read https://xarhang.github.io/bareJS/llms.txt. It is for the newest version.`
    : `Before you write or edit code, read these files of the installed version:

- \`node_modules/barejs/skills/barejs/SKILL.md\`: read it first. It has the rules, common mistakes, import paths and examples.
- \`node_modules/barejs/llms.txt\`: every option, default and error code. It is long, so search it.

If they are missing, install the packages first.`;
  const edge = EDGE_RUNTIMES.has(runtime)
    ? "\n\nThis project imports from `barejs/edge`, not from `barejs`. It is a smaller framework: the skill says what it does not have."
    : "";
  const cmds =
    isDeno
      ? "- Inspect routes: `deno task routes`\n- Test: `deno task test`"
      : runtime === "bun"
      ? "- Inspect routes: `bun run routes`\n- Test: `bun test`\n- Typecheck: `bun run typecheck`"
      : runtime === "aws-lambda"
      ? "- Inspect routes: `npm run routes`\n- Build: `npm run build`\n- Test: `npm test`\n- Typecheck: `npm run typecheck`"
      : "- Inspect routes: `npm run routes`\n- Test: `npm test`\n- Typecheck: `npm run typecheck`";
  return `# AGENTS.md — ${pkgName}

This project uses **BareJS** (runtime: \`${runtime}\`). It looks like Hono, Elysia and Express, but differs in places, so do not write it from memory.

${skill}${edge}

## Before you say it is done

${cmds}
`;
}

function buildDenoJson(
  bareVersion: string,
  validator: ValidatorTarget,
  typeboxVersion: string,
  zodVersion: string
) {
  const bareName = bareVersion === "latest" ? "barejs" : `barejs@${bareVersion}`;
  const imports: Record<string, string> = {
    barejs: `npm:${bareName}`,
    // An import map only resolves a prefix with the slash after `npm:`
    "barejs/": `npm:/${bareName}/`
  };
  if (validator === "typebox") {
    imports["@sinclair/typebox"] =
      typeboxVersion === "latest" ? "npm:@sinclair/typebox" : `npm:@sinclair/typebox@${typeboxVersion}`;
  } else if (validator === "zod") {
    imports["zod"] = zodVersion === "latest" ? "npm:zod" : `npm:zod@${zodVersion}`;
  }
  return {
    compilerOptions: {
      jsx: "react-jsx",
      jsxImportSource: "barejs"
    },
    tasks: {
      dev: "deno run --allow-net --allow-env --allow-read --watch index.ts",
      routes: "deno eval \"import { app } from './index.ts'; for (const r of app.listRoutes()) console.log(r.method.padEnd(7), r.path); for (const w of app.findRouteIssues()) console.warn('⚠', w)\"",
      start: "deno run --allow-net --allow-env --allow-read index.ts",
      // Deno keeps packages in its cache, not in the project
      skill: "deno eval \"import { fileURLToPath } from 'node:url'; for (const f of ['skills/barejs/SKILL.md', 'llms.txt']) console.log(fileURLToPath(new URL('../' + f, import.meta.resolve('barejs'))))\"",
      test: "deno test --allow-net --allow-env --allow-read"
    },
    imports
  };
}

function buildTsConfig(runtime: RuntimeTarget) {
  // Every test but those of the Node.js targets imports `bun:test`
  const types =
    runtime === "edge" || runtime === "cloudflare-pages"
      ? ["@cloudflare/workers-types", "bun-types"]
      : runtime === "node" || runtime === "node-uws"
      ? ["node"]
      : runtime === "aws-lambda"
      ? ["node", "bun-types"]
      : ["bun-types"];

  return {
    compilerOptions: {
      lib: ["ESNext"],
      target: "ESNext",
      module: "Preserve",
      moduleDetection: "force",
      jsx: "react-jsx",
      jsxImportSource: "barejs",
      allowJs: true,
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      noFallthroughCasesInSwitch: true,
      noUncheckedIndexedAccess: true,
      noImplicitOverride: true,
      types
    }
  };
}

function runCommand(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    child.on("error", () => resolvePromise(1));
    child.on("close", (code) => resolvePromise(code ?? 1));
  });
}

async function init() {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.help) {
    printHelp();
    process.exit(0);
  }

  const projectName = parsed.projectName;
  if (!projectName) {
    console.error("❌ Error: Please provide a project name.");
    printHelp();
    process.exit(1);
  }

  const cwd = process.cwd();
  const root = resolve(cwd, projectName);
  const rel = relative(cwd, root);

  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    console.error("❌ Error: Invalid project path. Project must be created inside a new subdirectory of the current working directory.");
    process.exit(1);
  }

  const rawPkgName = basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "");
  const pkgName = rawPkgName || "barejs-app";

  // 1. Ensure target directory does not already contain files
  try {
    const existing = await readdir(root);
    if (existing.length > 0) {
      console.error(`❌ Error: Directory "${projectName}" already exists and is not empty.`);
      process.exit(1);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }

  const runtime: RuntimeTarget = parsed.runtime ?? (await promptRuntime());
  const isEdge = EDGE_RUNTIMES.has(runtime);

  if (isEdge) {
    const skipped = [
      parsed.ai && "--ai",
      parsed.devtools && "--devtools",
      parsed.mcp && "--mcp",
      parsed.metrics && "--metrics",
      parsed.grpc && "--grpc",
      parsed.validatorChosen && `--${parsed.validator}`
    ].filter(Boolean);
    if (skipped.length > 0) {
      console.warn(`⚠️  Not used: ${skipped.join(", ")}. The ${runtime} template (barejs/edge) has no such option.`);
    }
  } else if (parsed.grpc && !GRPC_RUNTIMES.has(runtime)) {
    console.warn(`⚠️  Not used: --grpc. The ${runtime} template does not enable barejs/grpc.`);
  }

  const needsTypebox = !isEdge && parsed.validator === "typebox";
  const needsZod = !isEdge && parsed.validator === "zod";
  const needsCf = runtime === "edge" || runtime === "cloudflare-pages";
  const needsEsbuild = runtime === "aws-lambda";

  const resolveVersion = runtime === "deno" ? resolveVersionForDeno : resolveLatestVersion;

  const [bareVersion, typeboxVersion, zodVersion, workersTypesVersion, wranglerVersion, esbuildVersion] =
    await Promise.all([
      resolveVersion("barejs"),
      needsTypebox ? resolveVersion("@sinclair/typebox") : Promise.resolve("latest"),
      needsZod ? resolveVersion("zod") : Promise.resolve("latest"),
      needsCf ? resolveLatestVersion("@cloudflare/workers-types", "latest") : Promise.resolve("latest"),
      needsCf ? resolveLatestVersion("wrangler", "latest") : Promise.resolve("latest"),
      needsEsbuild ? resolveLatestVersion("esbuild", "latest") : Promise.resolve("latest")
    ]);

  console.log(
    `\n🚀 Initializing BareJS (${bareVersion}) project "${projectName}" [runtime: ${runtime}${isEdge ? "" : `, validator: ${parsed.validator}`}]...`
  );

  // 2. Create directory structure
  await mkdir(root, { recursive: true });

  // 3. Generate starter files
  if (runtime === "cloudflare-pages") {
    await mkdir(join(root, "functions"), { recursive: true });
    await mkdir(join(root, "public"), { recursive: true });
    await writeFile(join(root, "functions/[[path]].ts"), buildEdgeStarterCode("cloudflare-pages"), "utf8");
    await writeFile(join(root, "public/index.html"), `<!doctype html><html><body><h1>${pkgName}</h1></body></html>\n`, "utf8");
    await writeFile(join(root, "wrangler.toml"), buildWranglerToml(pkgName, true), "utf8");
  } else if (runtime === "netlify") {
    await mkdir(join(root, "netlify/functions"), { recursive: true });
    await writeFile(join(root, "netlify/functions/api.ts"), buildEdgeStarterCode("netlify"), "utf8");
    await writeFile(join(root, "netlify.toml"), buildNetlifyToml(), "utf8");
  } else if (runtime === "edge") {
    await writeFile(join(root, "index.ts"), buildEdgeStarterCode("edge"), "utf8");
    await writeFile(join(root, "wrangler.toml"), buildWranglerToml(pkgName, false), "utf8");
  } else {
    const serverCode = buildServerStarterCode(pkgName, runtime, {
      validator: parsed.validator,
      devtools: parsed.devtools,
      mcp: parsed.mcp,
      metrics: parsed.metrics,
      ai: parsed.ai,
      grpc: parsed.grpc
    });
    await writeFile(join(root, "index.ts"), serverCode, "utf8");
  }

  await writeFile(join(root, "index.test.ts"), buildStarterTest(runtime), "utf8");
  await writeFile(join(root, ".gitignore"), "node_modules/\ndist/\n.env\n.wrangler/\n.netlify/\n", "utf8");
  await writeFile(join(root, "AGENTS.md"), buildAgentsMd(pkgName, runtime), "utf8");

  if (runtime === "deno") {
    const denoJson = buildDenoJson(bareVersion, parsed.validator, typeboxVersion, zodVersion);
    await writeFile(join(root, "deno.json"), JSON.stringify(denoJson, null, 2) + "\n", "utf8");
  } else {
    const pkg = buildPackageJson(pkgName, runtime, parsed.validator, {
      bare: bareVersion,
      typebox: typeboxVersion,
      zod: zodVersion,
      workersTypes: workersTypesVersion,
      wrangler: wranglerVersion,
      esbuild: esbuildVersion
    });
    const tsConfig = buildTsConfig(runtime);
    await writeFile(join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");
    await writeFile(join(root, "tsconfig.json"), JSON.stringify(tsConfig, null, 2) + "\n", "utf8");
  }

  // `npm create` also runs on machines without Bun
  const hasBun = isBunInstalled();

  // 4. Install dependencies unless --no-install or Deno
  if (!parsed.noInstall && runtime !== "deno") {
    const installer = runtime === "bun" && hasBun ? "bun" : "npm";
    console.log(`📦 Installing dependencies with ${installer}...`);

    const exitCode = await runCommand(installer, ["install"], root);
    if (exitCode !== 0) {
      console.error(`\n❌ Failed to install dependencies (exit code ${exitCode}).`);
      process.exit(exitCode);
    }
  }

  const cdTarget = projectName.includes(" ") ? JSON.stringify(projectName) : projectName;
  const runCmd =
    runtime === "deno"
      ? "deno task dev"
      : runtime === "aws-lambda"
      ? "npm run build"
      : runtime === "node" || runtime === "node-uws" || isEdge
      ? "npm run dev"
      : "bun dev";

  console.log(`\n✅ Project "${projectName}" (${runtime}) is ready!`);
  console.log(`  cd ${cdTarget}`);
  if (parsed.noInstall && runtime !== "deno") {
    console.log(`  ${runtime === "bun" ? "bun install" : "npm install"}`);
  }
  console.log(`  ${runCmd}`);
  if (isEdge) {
    console.log(`\n⚡ Edge Runtime: barejs/edge (zero-Node bundle)`);
    console.log(`🚀 Deploy:       npm run deploy`);
  } else if (runtime === "aws-lambda") {
    console.log(`\n☁️  AWS Lambda:  handler exported from index.ts (bundle via npm run build)`);
  } else {
    console.log(`\n📘 OpenAPI UI:   http://localhost:3000/docs`);
    console.log(`📄 OpenAPI JSON: http://localhost:3000/docs/json`);
    if (parsed.devtools) console.log(`🛠️  DevTools UI:  http://localhost:3000/__bare`);
    if (parsed.ai) console.log(`✨ AI Stream:    POST http://localhost:3000/ai/chat (Vercel Data Stream v1)`);
    if (parsed.mcp || parsed.ai) console.log(`🤖 MCP Server:   http://localhost:3000/mcp`);
    if (parsed.metrics) console.log(`📊 Metrics:      http://localhost:3000/metrics`);
    if (parsed.grpc && GRPC_RUNTIMES.has(runtime)) console.log(`⚡ gRPC Server:  localhost:50051 (greeter.Greeter/SayHello)`);
  }
  if (!hasBun && runtime !== "node" && runtime !== "node-uws" && runtime !== "deno") {
    const needs = runtime === "bun" ? "This project runs" : `"npm test" and "npm run routes" run`;
    console.warn(`⚠️  ${needs} on Bun, which is not installed: https://bun.sh`);
  }
  console.log(`🤖 AI Skill:     bunx skills add xarhang/bareJS\n`);
}

init().catch((err) => {
  console.error("❌ Error initializing project:", err instanceof Error ? err.message : err);
  process.exit(1);
});