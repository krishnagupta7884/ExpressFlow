import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { randomUUID } from "crypto";
import AdmZip from "adm-zip";
import { UploadedProjectMetadata } from "./types";
import { AnalysisComparison, BlobProjectInput, JobStore, StoredPatch } from "./jobStore";
import { runAnalysisJob } from "./analysisWorker";

export class JobManager implements JobStore {
  readonly storageMode = "local" as const;
  private jobs = new Map<string, UploadedProjectMetadata>();
  private results = new Map<string, unknown>();
  private roots = new Map<string, string>();
  private comparisons = new Map<string, AnalysisComparison>();
  private patches = new Map<string, StoredPatch>();

  constructor(private baseDir = path.join(os.tmpdir(), "expressflow")) {
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  async createWorkspace(originalName: string, uploadedFiles: number, totalBytes: number): Promise<UploadedProjectMetadata> {
    const jobId = randomUUID();
    const workspaceRoot = path.join(this.baseDir, jobId);
    fs.mkdirSync(workspaceRoot, { recursive: true });
    const now = Date.now();
    const metadata: UploadedProjectMetadata = {
      jobId,
      workspaceRoot,
      originalName,
      uploadedFiles,
      totalBytes,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
      status: "queued",
      statusMessage: "Project workspace created.",
      progress: 0,
    };
    this.jobs.set(jobId, metadata);
    this.roots.set(jobId, workspaceRoot);
    return metadata;
  }

  async createBlobProject(_input: BlobProjectInput): Promise<UploadedProjectMetadata> {
    throw new Error("Blob-backed projects are only available in Vercel deployments.");
  }

  async get(jobId: string): Promise<UploadedProjectMetadata | undefined> {
    return this.jobs.get(jobId);
  }

  async update(jobId: string, patch: Partial<UploadedProjectMetadata>): Promise<UploadedProjectMetadata> {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Unknown analysis job.");
    const updated = { ...current, ...patch };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async claimAnalysis(jobId: string, runId: string): Promise<UploadedProjectMetadata | undefined> {
    const job = this.jobs.get(jobId);
    if (
      !job ||
      job.analysisRunId !== runId ||
      (job.status !== "queued" && job.status !== "failed")
    ) return undefined;
    return this.update(jobId, {
      status: "running",
      progress: 10,
      statusMessage: "Loading source files...",
    });
  }

  async setResult(jobId: string, result: unknown): Promise<void> {
    this.results.set(jobId, result);
  }

  async getResult(jobId: string): Promise<unknown | undefined> {
    return this.results.get(jobId);
  }

  async setComparison(jobId: string, comparison: AnalysisComparison | undefined): Promise<void> {
    if (comparison) this.comparisons.set(jobId, comparison);
    else this.comparisons.delete(jobId);
  }

  async getComparison(jobId: string): Promise<AnalysisComparison | undefined> {
    return this.comparisons.get(jobId);
  }

  async completeAnalysis(
    jobId: string,
    result: unknown,
    comparison: AnalysisComparison | undefined,
  ): Promise<void> {
    this.results.set(jobId, result);
    if (comparison) this.comparisons.set(jobId, comparison);
    else this.comparisons.delete(jobId);
    await this.update(jobId, {
      status: "completed",
      progress: 100,
      statusMessage: "Static analysis completed.",
    });
  }

  async createPatch(patch: StoredPatch): Promise<void> {
    this.patches.set(patch.id, patch);
  }

  async getPatch(patchId: string): Promise<StoredPatch | undefined> {
    return this.patches.get(patchId);
  }

  async updatePatch(patchId: string, status: StoredPatch["status"]): Promise<StoredPatch | undefined> {
    const patch = this.patches.get(patchId);
    if (!patch) return undefined;
    const updated = { ...patch, status };
    this.patches.set(patchId, updated);
    return updated;
  }

  async withWorkspace<T>(jobId: string, action: (projectRoot: string) => Promise<T>): Promise<T> {
    const root = this.roots.get(jobId);
    if (!root) throw new Error("Analysis job not found.");
    return action(path.join(root, "project"));
  }

  async saveWorkspace(_jobId: string, _projectRoot: string): Promise<void> {}

  async getArchive(jobId: string): Promise<Buffer> {
    const root = this.roots.get(jobId);
    if (!root) throw new Error("Analysis job not found.");
    const projectRoot = path.join(root, "project");
    const zip = new AdmZip();
    zip.addLocalFolder(projectRoot);
    return zip.toBuffer();
  }

  async enqueueAnalysis(jobId: string, runId: string): Promise<void> {
    setImmediate(() => {
      void runAnalysisJob(this, jobId, runId);
    });
  }

  async delete(jobId: string): Promise<void> {
    const root = this.roots.get(jobId);
    if (root) fs.rmSync(root, { recursive: true, force: true });
    this.jobs.delete(jobId);
    this.results.delete(jobId);
    this.roots.delete(jobId);
    this.comparisons.delete(jobId);
    for (const [patchId, patch] of this.patches) {
      if (patch.jobId === jobId) this.patches.delete(patchId);
    }
  }

  startCleanup(intervalMs = 5 * 60 * 1000): () => void {
    const timer = setInterval(() => {
      for (const [jobId, job] of this.jobs) {
        if (Date.now() >= Date.parse(job.expiresAt)) this.delete(jobId);
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }
}
