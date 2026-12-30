import { randomBytes } from "node:crypto";
import { link, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import bcrypt from "bcryptjs";
import { JARVIS_MIN_PASSWORD_LENGTH, jarvisAccessFile, jarvisPasswordProblem } from "../services/jarvisAccess.js";

export async function setJarvisPassword(password, { file = jarvisAccessFile, rotate = false } = {}) {
  const problem = jarvisPasswordProblem(password);
  if (problem) throw new Error(problem);
  const passwordHash = await bcrypt.hash(password, 12);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + "." + randomBytes(12).toString("hex");
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify({ passwordHash }) + "\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Publish a complete file atomically. link fails if another setup won the race.
    if (rotate) await rename(temporary, file);
    else await link(temporary, file);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function generateJarvisPassword(options) {
  const password = randomBytes(24).toString("base64url");
  await setJarvisPassword(password, options);
  return password;
}

export async function promptJarvisPassword(input = process.stdin, output = process.stdout) {
  if (!input.isTTY || !output.isTTY) throw new Error("Run in an interactive terminal.");
  // Terminal mode hides OS echo. No readline output stream or input history.
  const prompt = createInterface({ input, terminal: true, historySize: 0 });
  try {
    const lines = prompt[Symbol.asyncIterator]();
    output.write(`New JARVIS password (${JARVIS_MIN_PASSWORD_LENGTH}+ characters, max 72 UTF-8 bytes, hidden): `);
    const first = await lines.next();
    if (first.done) throw new Error("Cancelled.");
    const problem = jarvisPasswordProblem(first.value);
    if (problem) throw new Error(problem);
    output.write("\nRepeat password (hidden): ");
    const second = await lines.next();
    if (second.done) throw new Error("Cancelled.");
    if (second.value !== first.value) throw new Error("Passwords do not match. Nothing changed.");
    return first.value;
  } finally {
    prompt.close();
    output.write("\n");
  }
}

async function main(args) {
  if (new Set(args).size !== args.length || args.some(arg => !["--custom", "--rotate"].includes(arg))) {
    throw new Error("Usage: node script/jarvisPassword.js [--custom] [--rotate]");
  }
  if (!process.stdout.isTTY) throw new Error("Run in an interactive terminal without output redirection.");
  const rotate = args.includes("--rotate");
  if (args.includes("--custom")) {
    await setJarvisPassword(await promptJarvisPassword(), { rotate });
    process.stdout.write("JARVIS dashboard password saved.\n");
    return;
  }
  const password = await generateJarvisPassword({ rotate });
  process.stdout.write("Save your JARVIS dashboard password now. It will only be shown once.\n" + password + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.code === "EEXIST"
      ? "A JARVIS password is already configured. Use --rotate to replace it and revoke sessions."
      : error.message);
    process.exitCode = 1;
  });
}
