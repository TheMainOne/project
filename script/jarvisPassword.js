import { randomBytes } from "node:crypto";
import { link, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import bcrypt from "bcryptjs";
import { jarvisAccessFile } from "../services/jarvisAccess.js";

export async function generateJarvisPassword({ file = jarvisAccessFile, rotate = false } = {}) {
  const password = randomBytes(24).toString("base64url");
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
  return password;
}

async function main(args) {
  if (args.length > 1 || (args.length && args[0] !== "--rotate")) {
    throw new Error("Usage: node script/jarvisPassword.js [--rotate]");
  }
  if (!process.stdout.isTTY) throw new Error("Run in an interactive terminal without output redirection.");
  const password = await generateJarvisPassword({ rotate: args[0] === "--rotate" });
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
