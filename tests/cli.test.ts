import { describe, expect, test, afterEach } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const CLI_PATH = join(import.meta.dir, "../bin/index.ts");

function runCmd(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => resolvePromise({ code: code ?? 1, stdout, stderr }));
  });
}

const runCli = (args: string[], cwd: string) => runCmd("bun", [CLI_PATH, ...args], cwd);

describe("create-barejs CLI", () => {
  let tempDirs: string[] = [];

  async function makeTempDir() {
    const dir = await mkdtemp(join(tmpdir(), "create-barejs-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const d of tempDirs) {
      await rm(d, { recursive: true, force: true });
    }
    tempDirs = [];
  });

  test("prints help with all 8 runtimes, validators, AI-Native, and production kit flags", async () => {
    const cwd = await makeTempDir();
    const res = await runCli(["--help"], cwd);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("--aws-lambda");
    expect(res.stdout).toContain("--cloudflare-pages");
    expect(res.stdout).toContain("--netlify");
    expect(res.stdout).toContain("--validator");
    expect(res.stdout).toContain("--ai");
    expect(res.stdout).toContain("--devtools");
    expect(res.stdout).toContain("--mcp");
    expect(res.stdout).toContain("--metrics");
    expect(res.stdout).toContain("--grpc");
  });

  test("rejects missing project name, invalid runtime/validator, or path traversal", async () => {
    const cwd = await makeTempDir();
    expect((await runCli([], cwd)).code).toBe(1);
    expect((await runCli(["app", "--runtime", "invalid"], cwd)).code).toBe(1);
    expect((await runCli(["app", "--validator", "invalid"], cwd)).code).toBe(1);

    const traversal = await runCli(["../outside", "--no-install"], cwd);
    expect(traversal.code).toBe(1);
    expect(traversal.stderr).toContain("Invalid project path");
  });

  test("scaffolds Bun template with chained App, regex params, RFC 9457, bareRpc test & production kit", async () => {
    const cwd = await makeTempDir();
    const res = await runCli(["my-bun-app", "--bun", "--devtools", "--mcp", "--metrics", "--no-install"], cwd);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("bunx skills add xarhang/bareJS");

    const pkg = JSON.parse(await readFile(join(cwd, "my-bun-app/package.json"), "utf8"));
    expect(pkg.scripts.test).toBe("bun test");
    expect(pkg.scripts.typecheck).toBe("tsc --noEmit");
    expect(pkg.scripts.routes).toBe("bun index.ts --routes");
    expect(pkg.devDependencies.typescript).toBeDefined();

    const tsConfig = JSON.parse(await readFile(join(cwd, "my-bun-app/tsconfig.json"), "utf8"));
    expect(tsConfig.compilerOptions.jsxImportSource).toBe("barejs");

    const code = await readFile(join(cwd, "my-bun-app/index.ts"), "utf8");
    expect(code).toContain("export const app = new BareJS()");
    expect(code).toContain("export type App = typeof app;");
    expect(code).toContain('"/users/:id{[0-9]+}"');
    expect(code).toContain("ctx.problem(404");
    expect(code).toContain('from "barejs/devtools"');
    expect(code).toContain('from "barejs/metrics"');
    expect(code).toContain('from "barejs/mcp"');
    // MCP mounted after routes
    expect(code.indexOf(".use(mcp(")).toBeGreaterThan(code.indexOf('"/submit"'));
    expect(code).toContain("if (import.meta.main)");

    const testCode = await readFile(join(cwd, "my-bun-app/index.test.ts"), "utf8");
    expect(testCode).toContain("app.request(");
    expect(testCode).toContain("bareRpc(app)");

    const gitignore = await readFile(join(cwd, "my-bun-app/.gitignore"), "utf8");
    expect(gitignore).toContain(".netlify/");

    const agentsMd = await readFile(join(cwd, "my-bun-app/AGENTS.md"), "utf8");
    expect(agentsMd).toContain("node_modules/barejs/llms.txt");
    expect(agentsMd).toContain("node_modules/barejs/skills/barejs/SKILL.md");
    expect(agentsMd).toContain("bun run routes");
    expect(agentsMd).not.toContain("barejs/edge");
  });

  test("AGENTS.md of the edge templates points to barejs/edge", async () => {
    const cwd = await makeTempDir();
    for (const target of ["edge", "cloudflare-pages", "netlify"]) {
      expect((await runCli([target, `--${target}`, "--no-install"], cwd)).code).toBe(0);
      const agentsMd = await readFile(join(cwd, target, "AGENTS.md"), "utf8");
      expect(agentsMd).toContain("node_modules/barejs/skills/barejs/SKILL.md");
      expect(agentsMd).toContain("imports from `barejs/edge`, not from `barejs`");
    }
  });

  test("supports --zod and --native validators with exact dependencies", async () => {
    const cwd = await makeTempDir();

    const resZod = await runCli(["zod-app", "--bun", "--zod", "--no-install"], cwd);
    expect(resZod.code).toBe(0);
    const pkgZod = JSON.parse(await readFile(join(cwd, "zod-app/package.json"), "utf8"));
    expect(pkgZod.dependencies.zod).toBeDefined();
    expect(pkgZod.dependencies["@sinclair/typebox"]).toBeUndefined();
    const codeZod = await readFile(join(cwd, "zod-app/index.ts"), "utf8");
    expect(codeZod).toContain('import { z } from "zod"');

    const resNative = await runCli(["native-app", "--bun", "--native", "--no-install"], cwd);
    expect(resNative.code).toBe(0);
    const pkgNative = JSON.parse(await readFile(join(cwd, "native-app/package.json"), "utf8"));
    expect(pkgNative.dependencies.zod).toBeUndefined();
    expect(pkgNative.dependencies["@sinclair/typebox"]).toBeUndefined();
    const codeNative = await readFile(join(cwd, "native-app/index.ts"), "utf8");
    expect(codeNative).toContain("native({");
  });

  test("scaffolds Node.js, Node.js + uWS, and Deno templates with entry guards & jsxImportSource", async () => {
    const cwd = await makeTempDir();

    expect((await runCli(["my-node", "--node", "--no-install"], cwd)).code).toBe(0);
    const pkgNode = JSON.parse(await readFile(join(cwd, "my-node/package.json"), "utf8"));
    expect(pkgNode.scripts.routes).toBe("node --import tsx index.ts --routes");
    const codeNode = await readFile(join(cwd, "my-node/index.ts"), "utf8");
    expect(codeNode).toContain('from "barejs/node"');
    expect(codeNode).toContain("fileURLToPath(import.meta.url)");

    expect((await runCli(["my-uws", "--uws", "--no-install"], cwd)).code).toBe(0);
    const pkgUws = JSON.parse(await readFile(join(cwd, "my-uws/package.json"), "utf8"));
    expect(pkgUws.dependencies["uWebSockets.js"]).toContain("uNetworking/uWebSockets.js");
    const codeUws = await readFile(join(cwd, "my-uws/index.ts"), "utf8");
    expect(codeUws).toContain('{ engine: "uws" }');

    expect((await runCli(["my-deno", "--deno"], cwd)).code).toBe(0);
    const denoCode = await readFile(join(cwd, "my-deno/index.ts"), "utf8");
    expect(denoCode).toContain("Deno.serve({ port }, app.fetch);");
    const denoJson = JSON.parse(await readFile(join(cwd, "my-deno/deno.json"), "utf8"));
    expect(denoJson.compilerOptions.jsxImportSource).toBe("barejs");
    expect(denoJson.imports["barejs/"]).toContain("npm:/barejs");
    expect(denoJson.tasks.test).toContain("deno test");
    expect(denoJson.tasks.routes).toContain("deno eval");
    expect(denoJson.tasks.routes).toContain("./index.ts");
    const denoAgents = await readFile(join(cwd, "my-deno/AGENTS.md"), "utf8");
    expect(denoAgents).toContain("https://xarhang.github.io/bareJS/llms.txt");
    expect(denoAgents).toContain("deno task skill");
    expect(denoAgents).not.toContain("node_modules");
    expect(denoAgents).toContain("deno task routes");
  });

  test("a Deno project only asks for versions that Deno accepts today", async () => {
    const cwd = await makeTempDir();
    expect((await runCli(["deno-age", "--deno"], cwd)).code).toBe(0);
    const { imports } = JSON.parse(await readFile(join(cwd, "deno-age/deno.json"), "utf8"));
    expect(imports["barejs/"]).toBe(imports.barejs.replace("npm:", "npm:/") + "/");
    for (const name of ["barejs", "@sinclair/typebox"]) {
      const version = imports[name].slice(`npm:${name}@^`.length);
      const { time } = (await (await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`)).json()) as any;
      expect(Date.now() - Date.parse(time[version])).toBeGreaterThan(24 * 60 * 60 * 1000);
    }
  });

  test("says which options a template does not use", async () => {
    const cwd = await makeTempDir();
    for (const target of ["edge", "cloudflare-pages", "netlify"]) {
      const res = await runCli([`all-${target}`, `--${target}`, "--ai", "--mcp", "--zod", "--no-install"], cwd);
      expect(res.code).toBe(0);
      expect(res.stderr).toContain("Not used: --ai, --mcp, --zod.");
      const plain = await runCli([`plain-${target}`, `--${target}`, "--no-install"], cwd);
      expect(plain.stderr).toBe("");
    }
  });

  test("the published command runs on Node.js without Bun, and says when a project needs it", async () => {
    const cwd = await makeTempDir();
    const built = join(cwd, "cli.mjs");
    expect((await runCmd("bun", ["build", CLI_PATH, "--target", "node", "--outfile", built], cwd)).code).toBe(0);
    const node = Bun.which("node")!;
    const withoutBun = (args: string[]) => runCmd("/usr/bin/env", [`PATH=${join(cwd, "empty")}`, node, built, ...args, "--no-install"], cwd);
    const app = await withoutBun(["node-app", "--node"]);
    expect([app.code, app.stderr]).toEqual([0, ""]);
    const edge = await withoutBun(["edge-app", "--edge"]);
    expect(edge.code).toBe(0);
    expect(edge.stderr).toContain("on Bun, which is not installed");
  });

  test("scaffolds --ai starter with barejs/ai, barejs/memory, and MCP memory tools", async () => {
    const cwd = await makeTempDir();
    const res = await runCli(["my-ai-app", "--bun", "--ai", "--no-install"], cwd);
    expect(res.code).toBe(0);

    const code = await readFile(join(cwd, "my-ai-app/index.ts"), "utf8");
    expect(code).toContain('import { aiDataStream } from "barejs/ai";');
    expect(code).toContain('import { createMemory, toMcpTools } from "barejs/memory";');
    expect(code).toContain('import { mcp } from "barejs/mcp";');
    expect(code).toContain("export const memory = createMemory();");
    expect(code).toContain('"/ai/chat"');
    expect(code).toContain("toMcpTools(memory");
  });

  test("scaffolds Edge, AWS Lambda, Cloudflare Pages, and Netlify targets", async () => {
    const cwd = await makeTempDir();

    // 1. Edge Workers
    expect((await runCli(["my-edge", "--edge", "--no-install"], cwd)).code).toBe(0);
    const edgePkg = JSON.parse(await readFile(join(cwd, "my-edge/package.json"), "utf8"));
    expect(edgePkg.scripts.routes).toContain("./index.ts");
    expect(edgePkg.scripts.routes).toContain("findRouteIssues()");
    const edgeCode = await readFile(join(cwd, "my-edge/index.ts"), "utf8");
    expect(edgeCode).toContain('from "barejs/edge"');
    expect(edgeCode).toContain('from "barejs/cache"');
    expect(edgeCode).toContain('from "barejs/etag"');
    expect(edgeCode).toContain("export interface Env");
    expect(edgeCode).toContain("export type App = typeof app;");
    expect(edgeCode).toContain("ctx.problem(404");

    // 2. AWS Lambda
    expect((await runCli(["my-lambda", "--lambda", "--no-install"], cwd)).code).toBe(0);
    const lambdaPkg = JSON.parse(await readFile(join(cwd, "my-lambda/package.json"), "utf8"));
    expect(lambdaPkg.devDependencies.esbuild).toBeDefined();
    expect(lambdaPkg.scripts.build).toContain("esbuild index.ts");
    expect(lambdaPkg.scripts.routes).toContain("./index.ts");
    expect(lambdaPkg.scripts.routes).toContain("findRouteIssues()");
    const lambdaCode = await readFile(join(cwd, "my-lambda/index.ts"), "utf8");
    expect(lambdaCode).toContain('from "barejs/aws-lambda"');
    expect(lambdaCode).toContain("export const handler = awsLambda(app);");

    // 3. Cloudflare Pages
    expect((await runCli(["my-pages", "--cf-pages", "--no-install"], cwd)).code).toBe(0);
    const pagesPkg = JSON.parse(await readFile(join(cwd, "my-pages/package.json"), "utf8"));
    expect(pagesPkg.scripts.routes).toContain("./functions/[[path]].ts");
    expect(pagesPkg.scripts.routes).toContain("findRouteIssues()");
    const pagesCode = await readFile(join(cwd, "my-pages/functions/[[path]].ts"), "utf8");
    expect(pagesCode).toContain('from "barejs/cloudflare-pages"');
    expect(pagesCode).toContain("export const onRequest = handle(app);");
    const pagesWrangler = await readFile(join(cwd, "my-pages/wrangler.toml"), "utf8");
    expect(pagesWrangler).toContain('pages_build_output_dir = "public"');

    // 4. Netlify
    expect((await runCli(["my-netlify", "--netlify", "--no-install"], cwd)).code).toBe(0);
    const netlifyPkg = JSON.parse(await readFile(join(cwd, "my-netlify/package.json"), "utf8"));
    expect(netlifyPkg.scripts.routes).toContain("./netlify/functions/api.ts");
    expect(netlifyPkg.scripts.routes).toContain("findRouteIssues()");
    const netlifyCode = await readFile(join(cwd, "my-netlify/netlify/functions/api.ts"), "utf8");
    expect(netlifyCode).toContain('from "barejs/netlify"');
    expect(netlifyCode).toContain("export default handle(app);");
    const netlifyToml = await readFile(join(cwd, "my-netlify/netlify.toml"), "utf8");
    expect(netlifyToml).toContain('directory = "netlify/functions"');
  });

  test("E2E: scaffolds Bun app with --ai --metrics, installs barejs@latest, passes generated index.test.ts, AI stream, MCP memory & tsc --noEmit", async () => {
    const cwd = await makeTempDir();
    const res = await runCli(["e2e-app", "--bun", "--ai", "--metrics"], cwd);
    expect(res.code).toBe(0);

    const appDir = join(cwd, "e2e-app");

    // 1. Generated in-memory test suite passes out of the box!
    const testRun = await runCmd("bun", ["test"], appDir);
    expect(testRun.code).toBe(0);

    // 2. Strict TypeScript check passes inside scaffolded project!
    const tscRun = await runCmd("./node_modules/.bin/tsc", ["--noEmit"], appDir);
    expect(tscRun.code).toBe(0);

    // 3. Live smoke of --ai endpoints (POST /ai/chat Data Stream v1 + POST /mcp memory tools)
    const aiSmoke = await runCmd(
      "bun",
      [
        "-e",
        `import { app } from "./index.ts";
const chatRes = await app.request("/ai/chat", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ prompt: "hello" })
});
if (chatRes.status !== 200) throw new Error("chat status " + chatRes.status);
if (chatRes.headers.get("x-vercel-ai-data-stream") !== "v1") throw new Error("missing vercel header");
const streamText = await chatRes.text();
if (!streamText.includes('0:"Echo: hello"')) throw new Error("bad stream: " + streamText);

const mcpRes = await app.request("/mcp", {
  method: "POST",
  headers: { "content-type": "application/json", "accept": "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
});
if (mcpRes.status !== 200) throw new Error("mcp status " + mcpRes.status);
const mcpBody = await mcpRes.text();
if (!mcpBody.includes("memory_save")) throw new Error("missing memory_save tool: " + mcpBody);
console.log("AI_E2E_OK");`
      ],
      appDir
    );
    expect(aiSmoke.code).toBe(0);
    expect(aiSmoke.stdout).toContain("AI_E2E_OK");
  }, 45000);

  test("scaffolds --grpc for bun, node, and node-uws targets", async () => {
    const cwd = await makeTempDir();
    for (const target of ["bun", "node", "node-uws"] as const) {
      const res = await runCli([`grpc-${target}`, `--${target}`, "--grpc", "--no-install"], cwd);
      expect(res.code).toBe(0);
      expect(res.stderr).toBe("");
      expect(res.stdout).toContain("gRPC Server:  localhost:50051 (greeter.Greeter/SayHello)");

      const code = await readFile(join(cwd, `grpc-${target}/index.ts`), "utf8");
      expect(code).toContain('import { defineService, grpc, proto } from "barejs/grpc";');
      expect(code).toContain('defineService("greeter.Greeter"');
      expect(code).toContain(".use(grpc({ port: Number(process.env.GRPC_PORT ?? 50051), services: [greeter] }))");
    }
  });

  test("warns and omits barejs/grpc when --grpc is passed with unsupported runtimes", async () => {
    const cwd = await makeTempDir();
    for (const target of ["edge", "cloudflare-pages", "netlify", "deno", "aws-lambda"] as const) {
      const res = await runCli([`nogrpc-${target}`, `--${target}`, "--grpc", "--no-install"], cwd);
      expect(res.code).toBe(0);
      expect(res.stderr).toContain("Not used: --grpc.");
      expect(res.stdout).not.toContain("gRPC Server:");

      const entry =
        target === "cloudflare-pages"
          ? "functions/[[path]].ts"
          : target === "netlify"
          ? "netlify/functions/api.ts"
          : "index.ts";
      const code = await readFile(join(cwd, `nogrpc-${target}`, entry), "utf8");
      expect(code).not.toContain("barejs/grpc");
      expect(code).not.toContain("greeter.Greeter");
    }
  });

  test("E2E: scaffolds Bun app with --grpc, installs barejs@latest, passes bun test, tsc --noEmit, and imports greeter", async () => {
    const cwd = await makeTempDir();
    const res = await runCli(["e2e-grpc", "--bun", "--grpc"], cwd);
    expect(res.code).toBe(0);

    const appDir = join(cwd, "e2e-grpc");
    expect((await runCmd("bun", ["test"], appDir)).code).toBe(0);
    expect((await runCmd("./node_modules/.bin/tsc", ["--noEmit"], appDir)).code).toBe(0);

    const smoke = await runCmd(
      "bun",
      [
        "-e",
        `import { app, greeter } from "./index.ts";
const out = await greeter.methods.SayHello.handler({ name: "BareJS" });
if (out.message !== "Hello, BareJS!") throw new Error("bad reply: " + JSON.stringify(out));
const health = await app.request("/health");
if (health.status !== 200) throw new Error("health status " + health.status);
console.log("GRPC_E2E_OK");`
      ],
      appDir
    );
    expect(smoke.code).toBe(0);
    expect(smoke.stdout).toContain("GRPC_E2E_OK");
  }, 60000);
});
