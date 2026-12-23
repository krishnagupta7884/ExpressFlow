import "dotenv/config";
import { createServerApp } from "./app";
import { JobManager } from "./jobManager";

const port = Number(process.env.PORT || 3001);
const jobs = new JobManager();
const stopCleanup = jobs.startCleanup();
const app = createServerApp(jobs);

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`ExpressFlow API listening on http://0.0.0.0:${port}`);
  console.log(
    process.env.EXPRESSFLOW_LLM_API_KEY?.trim()
      ? "LLM assistant configured."
      : "LLM assistant not configured; static analysis remains available.",
  );
});

function shutdown() {
  stopCleanup();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
