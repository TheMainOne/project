import { spawn } from "node:child_process";

// Only fixed messages may reach PM2 or Telegram. Child output can contain credentials.
export class DeployError extends Error {}
export class Resources extends DeployError {}
export class Deferred extends DeployError {}
export function ensure(value, reason) {
  if (!value) throw new DeployError(reason);
}
export function safeMessage(error) {
  return error instanceof DeployError ? error.message : "ошибка ввода-вывода или конфигурации";
}

export function run(command, args, {
  cwd, env, timeout = 30000, capture = false, limit = 2 * 1024 * 1024,
  reason = "ошибка системной команды",
} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env, shell: false, windowsHide: true,
      stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"],
    });
    let size = 0, failed = false;
    const output = [];
    function abort() {
      failed = true;
      child.kill("SIGKILL");
    }
    const timer = setTimeout(abort, timeout);
    child.stdout?.on("data", chunk => {
      size += chunk.length;
      if (size > limit) abort();
      else output.push(chunk);
    });
    child.on("error", () => { failed = true; });
    child.once("close", code => {
      clearTimeout(timer);
      if (failed || code !== 0) reject(new DeployError(reason));
      else resolve(Buffer.concat(output).toString("utf8"));
    });
  });
}
