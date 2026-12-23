import { VercelRequest, VercelResponse } from "@vercel/node";
import { VercelJobStore } from "../src/server/vercelJobStore";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ error: "Unauthorized." });
    return;
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.status(405).json({ error: "Method not allowed." });
    return;
  }

  const store = new VercelJobStore();
  let deleted = 0;
  while (deleted < 1000) {
    const batch = await store.cleanupExpired();
    deleted += batch;
    if (batch < 100) break;
  }
  res.status(200).json({ deleted });
}
