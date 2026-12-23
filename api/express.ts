import { VercelRequest, VercelResponse } from "@vercel/node";
import { createServerApp } from "../src/server/app";
import { VercelJobStore } from "../src/server/vercelJobStore";

const app = createServerApp(new VercelJobStore(), { serveStatic: false });

export default function handler(req: VercelRequest, res: VercelResponse) {
  const url = new URL(req.url || "/", "http://localhost");
  const expressPath = url.searchParams.get("__expressPath");
  if (!expressPath) {
    res.status(400).json({ error: "Missing Express API path." });
    return;
  }

  url.searchParams.delete("__expressPath");
  req.url = `/api/${expressPath}${url.search ? url.search : ""}`;
  return app(req, res);
}
