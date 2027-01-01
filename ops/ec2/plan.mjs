import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { DeployError } from "./process.mjs";
import { reserved } from "./repository.mjs";

const agentRoot = "agents/ecn-agent/";
const npmInputs = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc|binding\.gyp|patches\/.*)$/;
const localSpec = /^(?:file:|link:|git\+file:|\.|~?[\\/]|[a-z]:)/i;
const lifecycle = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "dependencies"];

function localPath(base, spec) {
  const path = decodeURIComponent(spec.replace(/^(?:file|link):/i, ""));
  const relative = posix.join(base, path).replace(/\/$/, "");
  if (!path || /^(?:[\/~]|[a-z][a-z\d+.-]*:)|[\\\0]/i.test(path) || /^(?:\.\.(?:\/|$)|\.$)/.test(relative)) {
    throw new DeployError("локальный путь за пределами репозитория");
  }
  if (reserved.test(relative) || /(^|\/)\.npmrc$/.test(relative)) {
    throw new DeployError("локальная зависимость ссылается на защищённый путь");
  }
  return relative;
}

function readPackage(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new DeployError("отсутствует или повреждён npm manifest или lockfile");
  }
}

function installRequired(files, target, root) {
  const directory = join(target, root);
  const pkg = readPackage(join(directory, "package.json"));
  const shrinkwrap = join(directory, "npm-shrinkwrap.json");
  const lock = readPackage(existsSync(shrinkwrap) ? shrinkwrap : join(directory, "package-lock.json"));
  if (pkg.workspaces || lock.packages?.[""]?.workspaces) {
    throw new DeployError("раздельная установка с npm workspaces не поддерживается");
  }

  const local = new Set();
  function checkSpec(spec, link = false) {
    if (typeof spec !== "string") return;
    if (!link && !localSpec.test(spec)) {
      // Exclude protocols and Git shorthand. npm also accepts bare tarball names.
      if (/^(?:[a-z][a-z\d+.-]*:|[^/]+@[^/]+:)/i.test(spec)) return;
      if (!/\.(?:tgz|tar(?:\.gz)?)$/i.test(spec) && !/^[^#]*\/[^#]*\//.test(spec)) return;
    }
    local.add(localPath(root, spec));
  }
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const spec of Object.values(pkg[field] ?? {})) checkSpec(spec);
  }
  for (const entry of Object.values(lock.packages ?? {})) checkSpec(entry.resolved, entry.link);

  // Arbitrary lifecycle scripts can read project sources beyond package.json.
  const builds = lifecycle.some(name => pkg.scripts?.[name]) || existsSync(join(directory, "binding.gyp"));
  return files.some(file => {
    const own = root ? file.startsWith(root) : !file.startsWith(agentRoot);
    if (own && npmInputs.test(file.slice(root.length))) return true;
    if (nonRuntime(file)) return false;
    if (own && builds) return true;
    for (const path of local) {
      if (file === path || file.startsWith(path + "/")) return true;
    }
    return false;
  });
}

// Follow literal relative imports without executing application code. In particular,
// jarvisSnapshot.js imports ECN modules which themselves import other ECN modules.
function imports(directory, entry) {
  const sources = new Set([entry]);
  for (const file of sources) {
    if (!/\.[cm]?js$/.test(file)) continue;
    const path = join(directory, file);
    if (!existsSync(path)) continue;
    const source = readFileSync(path, "utf8");
    const literal = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["'](\.{1,2}\/[^"'?#\r\n]+)["'?#]/g;
    for (const [, spec] of source.matchAll(literal)) sources.add(localPath(posix.dirname(file), spec));
  }
  return sources;
}

function nonRuntime(file) {
  return /(^|\/)(?:tests?|__tests__|e2e|docs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.(?:md|mdx|rst)$/i.test(file)
    || /(^|\/)(?:\.gitignore|\.gitattributes|\.env\.example)$/.test(file)
    || /^(?:ops\/ec2\/|\.github\/|agents\/ecn-agent\/(?:deploy|design)\/)/.test(file);
}

// files includes both sides of renames from git diff --no-renames --name-only -z.
export function planChanges(files, targetDir, currentDir) {
  const runtime = files.filter(file => !nonRuntime(file));
  const main = { install: installRequired(files, targetDir, "") };
  const agent = { install: installRequired(files, targetDir, agentRoot) };
  main.restart = main.install || runtime.some(file => file.startsWith(agentRoot)
    ? file.startsWith(agentRoot + "dashboard/") || file === agentRoot + "public/work-icons.js"
    : !/^(?:script\/|gmail_checker\/|extensions\/clients\/|nodemon\.json$)/.test(file));
  agent.restart = agent.install || runtime.some(file => file.startsWith(agentRoot)
    && !file.startsWith(agentRoot + "dashboard/") && !file.startsWith(agentRoot + "scripts/"));

  for (const dir of [targetDir, currentDir]) {
    if (!dir || !runtime.length) continue;
    if (!main.restart) {
      const sources = imports(dir, "app.js");
      main.restart = runtime.some(file => sources.has(file));
    }
    if (!agent.restart) {
      const sources = imports(dir, agentRoot + "src/server.js");
      agent.restart = runtime.some(file => sources.has(file));
    }
  }
  return { main, agent };
}
