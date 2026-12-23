import { AnalysisComparison, JobStore } from "./jobStore";
import { analyzeWorkspace } from "./analysisService";

function compareResults(previousResult: any, result: any): AnalysisComparison | undefined {
  if (!previousResult) return undefined;

  const previousFindings = previousResult?.security?.violations || [];
  const remaining = result.security.violations as any[];
  const previousIds = new Set(previousFindings.map((finding: any) => finding.id));
  const remainingIds = new Set(remaining.map((finding: any) => finding.id));
  const removed = previousFindings.filter((finding: any) => !remainingIds.has(finding.id));
  const added = remaining.filter((finding: any) => !previousIds.has(finding.id));
  return {
    previousFindingCount: previousFindings.length,
    currentFindingCount: remaining.length,
    removed,
    added,
    remaining,
  };
}

export async function runAnalysisJob(
  store: JobStore,
  jobId: string,
  runId: string,
  retryOnFailure = false,
): Promise<void> {
  const job = await store.claimAnalysis(jobId, runId);
  if (!job) return;

  try {
    await store.update(jobId, {
      progress: 35,
      statusMessage: "Parsing AST and building IR...",
    });
    const previousResult = await store.getResult(jobId);
    const result = await store.withWorkspace(jobId, analyzeWorkspace);
    await store.completeAnalysis(jobId, result, compareResults(previousResult, result));
  } catch (error) {
    if (retryOnFailure) {
      await store.update(jobId, {
        status: "queued",
        progress: 0,
        statusMessage: "Analysis failed; retrying in the background.",
      });
      throw error;
    }
    await store.update(jobId, {
      status: "failed",
      progress: 100,
      statusMessage: error instanceof Error ? error.message : "Static analysis failed.",
    });
  }
}
