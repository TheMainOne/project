import { readFileSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { run, Resources } from "./process.mjs";

export function capacity(root) {
  const { bavail, bsize } = statfsSync(root);
  const info = readFileSync("/proc/meminfo", "utf8");
  const mib = key => Math.floor(Number(info.match(new RegExp("^" + key + ":\\s+(\\d+) kB", "m"))?.[1]) / 1024);
  return { ram: mib("MemAvailable"), swap: mib("SwapFree"), disk: Math.floor(bavail * bsize / 1048576) };
}

// Estimate a second tree, a private npm cache, Git staging and emergency headroom.
// These are admission thresholds, not a guarantee about future peak usage.
export function requireCapacity(free, installs = []) {
  const disk = 384 + installs.reduce((n, size) => n + Math.max(160, Math.ceil(size * 1.75)), 0);
  const min = { disk, ram: installs.length ? 384 : 160, swap: installs.length ? 1024 : 512 };
  for (const key of Object.keys(min)) {
    if (!(free[key] >= min[key])) {
      throw new Resources(`недостаточно ${key} (свободно ${free[key]}, нужно ${min[key]} MiB)`);
    }
  }
}

export async function checkResources(root, installing) {
  const sizes = [];
  for (const dir of installing) {
    const output = await run("/usr/bin/du", ["-sm", "--", join(dir, "node_modules")],
      { capture: true, reason: "не удалось измерить зависимости" });
    const size = Number(output.split(/\s/)[0]);
    // Leave a floor even if the previous installation happened to be small.
    sizes.push(Math.max(size, dir === root ? 560 : 64));
  }
  requireCapacity(capacity(root), sizes);
}
