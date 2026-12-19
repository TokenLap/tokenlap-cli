#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs, promisify } from "node:util";
import { detectHardware } from "./detect.mjs";

const origin = "https://tokenlap.ai";
const tokenFormat = /^tl_cli_[A-Za-z0-9_-]{43}$/;
const modelFormat = /qwen4[-_. ]*35b[-_. ]*a3b[^/\\]*q4_k_m[^/\\]*\.gguf$/i;
const userFile = join(process.env.TOKENLAP_CONFIG_DIR || join(homedir(), ".tokenlap"), "credentials.json");
const runFile = promisify(execFile);
const help = [
  "TokenLap CLI",
  "",
  "tokenlap login [--stdin]",
  "tokenlap hardware [--platform apple|nvidia|spark]",
  "tokenlap benchmark --model <Qwen4-35B-A3B-Q4_K_M.gguf> [--output <file>] [--llama-bench <path>]",
  "tokenlap benchmark --model <file> --submit --hardware <id> --contributor <name> --consent",
  "tokenlap submit <report.json> --hardware <id> --contributor <name> --consent",
  "tokenlap detect",
  "tokenlap logout",
  "",
  "Use --consent to allow publication of the contributor name, hardware, and result after review.",
  "Benchmarks stay on this machine unless you explicitly request submission.",
].join("\n");

function siteURL(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!loopback && url.origin !== origin) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use https://tokenlap.ai or an HTTP loopback preview for --site.");
  }
  return url.origin;
}

async function api(site, path, options = {}) {
  let response;
  try {
    response = await fetch(new URL(path, site), { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error("Could not reach the TokenLap API. Check the connection and retry.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const errors = {
      INVALID_CLI_TOKEN: "CLI token expired or revoked. Run tokenlap login.",
      CLI_SUBMISSIONS_UNAVAILABLE: "CLI submissions are currently unavailable.",
      DAILY_DEVICE_LIMIT: "Today's submission quota for this hardware has been reached.",
      DAILY_ACCOUNT_LIMIT: "Today's account submission quota has been reached.",
      UNKNOWN_DEVICE: "Unknown hardware ID. Run tokenlap hardware to find it.",
      INVALID_BENCHMARK_REPORT: "Use the Qwen4-35B-A3B Q4_K_M llama-bench suite printed by tokenlap --help.",
    };
    throw new Error(errors[data?.error] ?? "TokenLap request failed (HTTP " + response.status + ").");
  }
  if (!data) throw new Error("Unexpected response from TokenLap.");
  return data;
}

async function enterToken(site, useStdin) {
  if (useStdin) {
    let input = "";
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 200) throw new Error("Invalid CLI token.");
    }
    return input.trim();
  }
  if (!process.stdin.isTTY) throw new Error("Run login in a terminal or provide the token on --stdin.");
  process.stderr.write("Create a submission token at " + site + "/account#cli\nCLI token (hidden): ");
  const silent = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const prompt = createInterface({ input: process.stdin, output: silent, terminal: true });
  const cancel = new AbortController();
  prompt.once("SIGINT", () => cancel.abort());
  try { return (await prompt.question("", { signal: cancel.signal })).trim(); }
  finally { prompt.close(); process.stderr.write("\n"); }
}

async function login(site, useStdin) {
  const token = await enterToken(site, useStdin);
  if (!tokenFormat.test(token)) throw new Error("Invalid CLI token.");
  const { expiresAt } = await api(site, "/api/v1/cli/token", { headers: { Authorization: "Bearer " + token } });
  await mkdir(dirname(userFile), { mode: 0o700, recursive: true });
  const temp = userFile + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify({ site, token }), { flag: "wx", mode: 0o600 });
    await rename(temp, userFile);
  } finally { await rm(temp, { force: true }); }
  console.log("CLI token saved. Expires " + expiresAt + ".");
}

async function savedToken(site) {
  try {
    const credentials = JSON.parse(await readFile(userFile, "utf8"));
    if (credentials.site === site && tokenFormat.test(credentials.token)) return credentials.token;
  } catch { /* A missing or invalid credential requires login. */ }
  throw new Error("Run tokenlap login for this site before submitting.");
}

function benchmarkPayload(report, values) {
  if (!Array.isArray(report) || report.length !== 1 || !report[0] || typeof report[0] !== "object") {
    throw new Error("Expected a single llama-bench trial set.");
  }
  const row = report[0];
  if (typeof row.model_filename !== "string" || !modelFormat.test(row.model_filename.split(/[/\\]/).at(-1))) {
    throw new Error("Use a Qwen4-35B-A3B Q4_K_M GGUF with this suite.");
  }
  if (row.n_prompt !== 0 || row.n_gen !== 512 || row.n_depth !== 0 || row.samples_ns?.length !== 5) {
    throw new Error("The suite requires a 512-token decode test with five repetitions.");
  }
  return {
    device: values.hardware,
    contributor: values.contributor.trim(),
    consent: true,
    report: [{ n_prompt: row.n_prompt, n_gen: row.n_gen, n_depth: row.n_depth,
      model_filename: "Qwen4-35B-A3B-Q4_K_M.gguf", build_commit: row.build_commit,
      backends: row.backends, samples_ns: row.samples_ns, n_gpu_layers: row.n_gpu_layers }],
  };
}

function requireSubmissionOptions(values) {
  if (!values.hardware || !values.contributor?.trim() || !values.consent) {
    throw new Error("Submission requires --hardware <id>, --contributor <name>, and --consent.");
  }
}

async function submit(site, token, report, values) {
  const body = JSON.stringify(benchmarkPayload(report, values));
  const key = createHash("sha256").update(body).digest("hex");
  const data = await api(site, "/api/v1/benchmarks", { method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": key }, body });
  console.log(JSON.stringify(data, null, 2));
  console.log("Review status: " + site + "/account");
}

async function runBenchmark(values) {
  if (!values.model || !modelFormat.test(values.model.split(/[/\\]/).at(-1))) {
    throw new Error("Pass --model with a local Qwen4-35B-A3B Q4_K_M GGUF file.");
  }
  console.error("Running five llama-bench repetitions for 512-token decode.");
  let result;
  try {
    result = await runFile(values["llama-bench"] || "llama-bench",
      ["-m", values.model, "-p", "0", "-n", "512", "-d", "0", "-r", "5", "-o", "json"],
      { encoding: "utf8", maxBuffer: 2 * 1024 * 1024, timeout: 60 * 60 * 1000 });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("llama-bench was not found. Install llama.cpp or use --llama-bench <path>.");
    throw new Error("llama-bench did not finish successfully. Check your model, binary and available memory.");
  }
  const report = JSON.parse(result.stdout);
  const output = values.output ?? "tokenlap-benchmark.json";
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Report saved to " + output);
  return report;
}

async function listHardware(site, platform) {
  const query = new URLSearchParams({ kind: "hardware", limit: "100" });
  if (platform) query.set("platform", platform);
  for (;;) {
    const result = await api(site, "/api/v1/catalog?" + query);
    for (const item of result.items) console.log([item.id, item.name, item.memory].join("\t"));
    if (!result.nextCursor) return;
    query.set("cursor", result.nextCursor);
  }
}

const common = { site: { type: "string", default: origin } };
const submission = { hardware: { type: "string" }, contributor: { type: "string" }, consent: { type: "boolean" } };
const flags = {
  login: { stdin: { type: "boolean" } },
  logout: {},
  hardware: { platform: { type: "string" } },
  detect: {},
  benchmark: { ...submission, model: { type: "string" }, "llama-bench": { type: "string" }, output: { type: "string" }, submit: { type: "boolean" } },
  submit: submission,
};

async function main() {
  const [command = "help", ...args] = process.argv.slice(2);
  if (["help", "--help", "-h"].includes(command) || args.includes("--help")) {
    console.log(help);
    return;
  }
  if (command === "--version") {
    console.log(JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8")).version);
    return;
  }
  if (!Object.hasOwn(flags, command)) throw new Error("Unknown command. Run tokenlap --help.");
  const { values, positionals } = parseArgs({ args, options: { ...common, ...flags[command] }, allowPositionals: command === "submit" });
  const site = siteURL(values.site);
  switch (command) {
    case "detect": console.log(JSON.stringify(detectHardware(), null, 2)); return;
    case "hardware": await listHardware(site, values.platform); return;
    case "login": await login(site, values.stdin); return;
    case "logout":
      await rm(userFile, { force: true });
      console.log("Local CLI token removed. Revoke it on " + site + "/account#cli if needed.");
      return;
    case "submit": {
      requireSubmissionOptions(values);
      if (positionals.length !== 1) throw new Error("Pass exactly one benchmark JSON file.");
      const [file] = positionals;
      const reportFile = await stat(file);
      if (!reportFile.isFile() || reportFile.size > 60 * 1024) throw new Error("Use a benchmark JSON file under 60 KB.");
      const report = JSON.parse(await readFile(file, "utf8"));
      await submit(site, await savedToken(site), report, values);
      return;
    }
    case "benchmark": {
      if (values.submit) requireSubmissionOptions(values);
      const token = values.submit ? await savedToken(site) : undefined;
      const report = await runBenchmark(values);
      if (token) await submit(site, token, report, values);
    }
  }
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
