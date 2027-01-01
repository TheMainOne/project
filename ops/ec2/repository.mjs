import { mkdirSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { createHash } from "node:crypto";
import { run, ensure } from "./process.mjs";

export const components = { main: ".", agent: "agents/ecn-agent" };
export const reserved = /(^|\/)(?:node_modules|\.git|\.env(?!\.example$)[^/]*)(?:\/|$)|^(?:uploads|files|\.ecn-private|extensions\/ecn\/rulesets\/private|agents\/ecn-agent\/data)(?:\/|$)/;
const splitPaths = paths => paths.split("\0").filter(Boolean);

export function repository(root) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const git = (args, options) => run("git", ["-c", "core.hooksPath=/dev/null", ...args],
    { cwd: root, env, capture: true, reason: "Git " + args[0], ...options });

  async function cleanHead() {
    ensure((await git(["symbolic-ref", "--short", "HEAD"])).trim() === "main", "production не на main");
    ensure(!(await git(["status", "--porcelain", "--untracked-files=no"])), "есть локальные изменения tracked-файлов");
    const sha = (await git(["rev-parse", "HEAD"])).trim();
    ensure(/^[a-f0-9]{40}$/.test(sha), "неизвестный формат SHA");
    return sha;
  }

  async function fetchMain(from) {
    await git(["-c", "gc.auto=0", "-c", "pack.threads=1", "-c", "core.deltaBaseCacheLimit=16m",
      "fetch", "--no-tags", "--no-recurse-submodules", "origin",
      "refs/heads/main:refs/remotes/origin/main"], { timeout: 120000, reason: "git fetch origin main" });
    const to = (await git(["rev-parse", "refs/remotes/origin/main^{commit}"])).trim();
    ensure(/^[a-f0-9]{40}$/.test(to), "неверный origin/main");
    await git(["merge-base", "--is-ancestor", from, to], { reason: "история main разошлась, нужен ручной разбор" });
    return to;
  }

  async function stage(from, to, build) {
    const diff = splitPaths(await git(["diff", "--no-renames", "--name-only", "-z", from, to, "--"]));
    ensure(!diff.some(path => reserved.test(path)), "изменения затрагивают защищённый путь");
    const files = splitPaths(await git(["ls-tree", "-rlz", to]));
    let size = 0;
    for (const file of files) {
      const header = file.slice(0, file.indexOf("\t")).split(/\s+/);
      ensure(/^100(644|755)$/.test(header[0]), "symlink или подмодуль требует ручной проверки");
      size += Number(header[3]);
    }
    ensure(size < 96 * 1048576, "дерево Git превышает лимит staging");
    // A separate index avoids touching HEAD, the live index and any untracked files.
    const tree = join(build, "tree");
    mkdirSync(tree);
    const options = { env: { ...env, GIT_INDEX_FILE: join(build, "index"), GIT_WORK_TREE: tree } };
    await git(["read-tree", to], options);
    await git(["checkout-index", "--all", "--prefix=" + tree.split(sep).join("/") + "/"], options);
    return diff;
  }

  async function checkout(expected, to) {
    ensure(await cleanHead() === expected, "HEAD изменился во время деплоя");
    // Git usually overwrites *ignored* files on branch switches. Explicitly forbid that.
    await git(["checkout", "--no-overwrite-ignore", "--no-recurse-submodules", "-B", "main", to],
      { reason: "git checkout отклонён, проверьте в том числе конфликты локальных файлов" });
    ensure(await cleanHead() === to, "не удалось подтвердить переключение main");
  }
  return { cleanHead, fetchMain, stage, checkout };
}

// Respect local project npmrc files without adding them to a release or Git.
// Detect changes to untracked npm configuration (including the user's npmrc).
export function localNpmConfig(root, tree, home, diff) {
  const digest = {};
  const local = file => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    ensure(stat.isFile() && stat.size < 1048576, "некорректный локальный .npmrc");
    return readFileSync(file);
  };
  const user = local(join(home, ".npmrc"));
  for (const [key, dir] of Object.entries(components)) {
    const source = join(root, dir, ".npmrc");
    const dest = join(tree, dir, ".npmrc");
    const tracked = diff.includes(key === "main" ? ".npmrc" : dir + "/.npmrc")
      || lstatSync(dest, { throwIfNoEntry: false });
    const project = tracked ? null : local(source);
    if (project) writeFileSync(dest, project, { mode: 0o600, flag: "wx" });
    digest[key] = user || project
      ? createHash("sha256").update(user ?? "").update("\0").update(project ?? "").digest("hex")
      : null;
  }
  return digest;
}
