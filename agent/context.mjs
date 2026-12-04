import { randomUUID } from "node:crypto";
export const message = (role, content, meta = {}) => ({
  id: randomUUID(),
  role,
  content:
    typeof content === "string" ? [{ type: "text", text: content }] : content,
  timestamp: new Date().toISOString(),
  ...meta,
});
