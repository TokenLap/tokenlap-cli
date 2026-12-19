import { execFileSync } from "node:child_process";
import { arch, platform, totalmem } from "node:os";
import { readFileSync } from "node:fs";

function systemCommand(binary, args) {
  try { return execFileSync(binary, args, { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
}

export function detectHardware() {
  const os = platform();
  const architecture = arch();
  const systemMemoryBytes = totalmem();
  const result = { os, architecture, systemMemoryBytes, platform: null, chip: null, gpus: [] };
  if (os === "darwin" && architecture === "arm64") {
    result.platform = "apple";
    result.chip = systemCommand("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"]) || null;
  }
  if (os === "linux" && architecture === "arm64") {
    let model = "";
    try { model = readFileSync("/proc/device-tree/model", "utf8"); } catch { /* Device tree is optional. */ }
    if (/dgx spark|gb10/i.test(model)) result.platform = "spark";
  }
  if (os === "linux" || os === "win32") {
    const devices = systemCommand("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    for (const line of devices.split("\n")) {
      const match = /^\s*(.+),\s*(\d+)\s*$/.exec(line);
      if (match) result.gpus.push({ name: match[1].trim(), vramBytes: Number(match[2]) * 1024 ** 2 });
    }
    if (result.gpus.length && !result.platform) result.platform = "nvidia";
  }
  return result;
}
