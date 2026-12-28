/**
 * Installs and runs every template as a user does. Needs Node.js >= 22, Deno and the network.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const ROOT = join(import.meta.dir, "..");
const CLI = join(ROOT, "dist/index.js");
const TIMEOUT = 240_000;
const KITS = ["--ai", "--devtools", "--metrics"];

let cwd: string;

async function run(cmd: string[], dir: string, env: Record<string, string> = {}): Promise<string> {
  const child = spawn(cmd[0]!, cmd.slice(1), { cwd: dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const code = await new Promise((done) => {
    child.on("error", (err) => done(err.message));
    child.on("close", done);
  });
  if (code !== 0) throw new Error(`"${cmd.join(" ")}" ended with ${code}:\n${output}`);
  return output;
}

async function scaffold(name: string, ...options: string[]): Promise<string> {
  await run(["node", CLI, name, ...options], cwd);
  return join(cwd, name);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Starts the project, asks it for a user and the optional kits, and stops it. */
async function serves(cmd: string[], dir: string): Promise<void> {
  const port = await freePort();
  const child = spawn(cmd[0]!, cmd.slice(1), {
    cwd: dir,
    env: { ...process.env, PORT: String(port), NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true
  });
  let output = "";
  let ended = false;
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  child.on("close", () => (ended = true));
  child.on("error", (err) => { output += err.message; ended = true; });
  const url = `http://127.0.0.1:${port}`;
  try {
    let res: Response | undefined;
    for (const end = Date.now() + 60_000; !res && !ended && Date.now() < end; ) {
      res = await fetch(`${url}/users/42`).catch(() => undefined);
      if (!res) await Bun.sleep(100);
    }
    if (!res) throw new Error(`"${cmd.join(" ")}" does not serve:\n${output.slice(-4000)}`);
    expect(await res.json()).toEqual({ id: 42, message: "User ID is 42" });
    for (const path of ["/health", "/docs/json", "/metrics", "/__bare"]) {
      expect([path, (await fetch(url + path)).status]).toEqual([path, 200]);
    }
    const chat = await fetch(`${url}/ai/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" })
    });
    expect(await chat.text()).toContain("Echo: hello");
    const tools = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    });
    expect(await tools.text()).toContain("memory_save");
  } finally {
    // The script starts the server as a child of its own
    if (!ended) process.kill(-child.pid!, "SIGKILL");
  }
}

/** AGENTS.md sends an AI agent to these files instead of repeating the rules. */
const hasSkill = async (skill: string, llms: string): Promise<void> => {
  expect(await readFile(skill, "utf8")).toStartWith("---\nname: barejs\n");
  expect(await readFile(llms, "utf8")).toContain("# BareJS");
};

const checks = async (dir: string): Promise<void> => {
  const files = [...(await readFile(join(dir, "AGENTS.md"), "utf8")).matchAll(/`(node_modules\/[^`]+)`/g)].map((m) => join(dir, m[1]!));
  await hasSkill(files[0]!, files[1]!);
  await run(["npm", "test"], dir);
  await run(["npm", "run", "typecheck"], dir);
  expect(await run(["npm", "run", "routes"], dir)).toContain("/users/:id{[0-9]+}");
};

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "create-barejs-templates-"));
  await run(["bun", "run", "build"], ROOT);
});
afterAll(() => rm(cwd, { recursive: true, force: true }));

describe("every template installs, passes its own checks and runs", () => {
  test.concurrent("bun", async () => {
    const dir = await scaffold("t-bun", "--bun", "--zod", ...KITS);
    await checks(dir);
    await run(["bun", "run", "build"], dir);
    await serves(["bun", "run", "start"], dir);
  }, TIMEOUT);

  test.concurrent("node", async () => {
    const dir = await scaffold("t-node", "--node", ...KITS);
    await checks(dir);
    await serves(["npm", "start"], dir);
  }, TIMEOUT);

  test.concurrent("node-uws", async () => {
    const dir = await scaffold("t-uws", "--node-uws", "--native", ...KITS);
    await checks(dir);
    // `engine: "uws"` in the template throws when BareJS refuses the installed uWebSockets.js
    await serves(["npm", "start"], dir);
  }, TIMEOUT);

  for (const validator of ["typebox", "zod"]) {
    test.concurrent(`deno, ${validator}`, async () => {
      const dir = await scaffold(`t-deno-${validator}`, "--deno", `--${validator}`, ...KITS);
      const paths = (await run(["deno", "task", "skill"], dir)).split("\n").filter((line) => /^(?:\/|[A-Z]:\\)/.test(line));
      await hasSkill(paths[0]!, paths[1]!);
      await run(["deno", "task", "test"], dir);
      await run(["deno", "check", "index.ts", "index.test.ts"], dir);
      expect(await run(["deno", "task", "routes"], dir)).toContain("/users/:id{[0-9]+}");
      await serves(["deno", "task", "start"], dir);
    }, TIMEOUT);
  }

  test.concurrent("aws-lambda", async () => {
    const dir = await scaffold("t-lambda", "--aws-lambda", ...KITS);
    await checks(dir);
    await run(["npm", "run", "build"], dir);
    const event = { version: "2.0", rawPath: "/users/42", rawQueryString: "", headers: {}, requestContext: { http: { method: "GET", path: "/users/42" } } };
    const code = `const { handler } = await import("./dist/index.mjs"); console.log(JSON.stringify(await handler(${JSON.stringify(event)}, {})));`;
    const reply = JSON.parse((await run(["node", "--input-type=module", "-e", code], dir)).trim().split("\n").at(-1)!);
    expect([reply.statusCode, JSON.parse(reply.body)]).toEqual([200, { id: 42, message: "User ID is 42" }]);
  }, TIMEOUT);

  test.concurrent("edge", async () => {
    const dir = await scaffold("t-edge", "--edge");
    await checks(dir);
    await run(["npx", "wrangler", "deploy", "--dry-run", "--outdir", "out"], dir, { WRANGLER_SEND_METRICS: "false" });
    expect(await readFile(join(dir, "out/index.js"), "utf8")).not.toMatch(/from ["']node:/);
  }, TIMEOUT);

  test.concurrent("cloudflare-pages", async () => {
    const dir = await scaffold("t-pages", "--cloudflare-pages");
    await checks(dir);
    await run(["npx", "wrangler", "pages", "functions", "build", "--outdir", "out"], dir, { WRANGLER_SEND_METRICS: "false" });
  }, TIMEOUT);

  test.concurrent("netlify", async () => {
    await checks(await scaffold("t-netlify", "--netlify"));
  }, TIMEOUT);
});
