import { QueueClient } from "@vercel/queue";
import { VercelJobStore } from "../../src/server/vercelJobStore";
import { runAnalysisJob } from "../../src/server/analysisWorker";

const queue = new QueueClient();

export default queue.handleNodeCallback(
  async (message: { jobId: string; runId: string }, metadata) => {
    if (!message?.jobId || !message?.runId) {
      throw new Error("Invalid analysis queue message.");
    }
    const store = new VercelJobStore();
    try {
      await runAnalysisJob(store, message.jobId, message.runId, true);
    } catch (error) {
      if (metadata.deliveryCount >= 5) {
        await store.update(message.jobId, {
          status: "failed",
          progress: 100,
          statusMessage: error instanceof Error ? error.message : "Static analysis failed after retries.",
        });
        return;
      }
      throw error;
    }
  },
  {
    visibilityTimeoutSeconds: 360,
    retry: (_error, metadata) => {
      if (metadata.deliveryCount >= 5) return { acknowledge: true };
      return { afterSeconds: Math.min(300, 10 * 2 ** metadata.deliveryCount) };
    },
  },
);
