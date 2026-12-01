// Where connections live: ~/.config/db-client/connections.json holds everything but
// the password, which is kept in the macOS Keychain under the service "db-client".

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { connection } from "./lib.mjs";

const SERVICE = "db-client";
export const file = () => process.env.DB_CLIENT_CONFIG || join(homedir(), ".config", "db-client", "connections.json");

export function list() {
  let text;
  try { text = readFileSync(file(), "utf8"); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
  const data = JSON.parse(text);
  return Array.isArray(data.connections) ? data.connections : [];
}

function write(connections) {
  const path = file(), tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify({ connections }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function find(id) {
  const found = list().find((c) => c.id === id);
  if (!found) throw new Error("This connection no longer exists");
  return found;
}

function keychain(args) {
  if (process.platform !== "darwin") throw new Error("Passwords are kept in the macOS Keychain; this system has none");
  return execFileSync("/usr/bin/security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function password(id) {
  try { return keychain(["find-generic-password", "-s", SERVICE, "-a", id, "-w"]).replace(/\n$/, ""); }
  catch (e) {
    if (e.status === 44) return null; // not in the Keychain
    throw new Error(`Cannot read the password from the Keychain: ${String(e.stderr || e.message).trim()}`);
  }
}

// Saves a new connection or replaces one. An absent password leaves the stored one as it is.
export function save(input, secret) {
  const next = connection(input), all = list();
  if (!next.id) next.id = randomUUID();
  if (all.some((c) => c.id !== next.id && c.name === next.name)) throw new Error(`Another connection is already named ${next.name}`);
  const at = all.findIndex((c) => c.id === next.id);
  if (at >= 0) all[at] = next; else all.push(next);
  if (typeof secret === "string" && secret !== "") keychain(["add-generic-password", "-U", "-s", SERVICE, "-a", next.id, "-l", `db-client: ${next.name}`, "-w", secret]);
  write(all);
  return next;
}

export function remove(id) {
  const all = list();
  if (!all.some((c) => c.id === id)) return false;
  write(all.filter((c) => c.id !== id));
  try { keychain(["delete-generic-password", "-s", SERVICE, "-a", id]); } catch { /* it had no password */ }
  return true;
}
