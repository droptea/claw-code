// Read-only validation of the existing workbench owner's KEMI session.
// Separate processes never rewrite the login service's in-memory session map.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
export async function owner(req) {
  if (!process.env.AGENT_AUTH_DATA) return null;
  const token = (req.headers.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith("agent_kemi_session="))
    ?.slice("agent_kemi_session=".length);
  if (!token) return null;
  try {
    const [sessions, access] = await Promise.all(
      ["kemi-sessions.json", "kemi-access.json"].map((name) =>
        fs
          .readFile(path.join(process.env.AGENT_AUTH_DATA, name), "utf8")
          .then(JSON.parse),
      ),
    );
    const record = sessions[createHash("sha256").update(token).digest("hex")];
    return record &&
      record.expiresAt > Date.now() &&
      access.accounts.some(
        (a) => a.issuer === record.user.issuer && a.sub === record.user.sub,
      )
      ? record.user
      : null;
  } catch {
    return null;
  }
}
