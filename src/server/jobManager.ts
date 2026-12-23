import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { randomUUID } from "crypto";
import { UploadedProjectMetadata } from "./types";

export class JobManager {
  private jobs = new Map<string, UploadedProjectMetadata>();
  private results = new Map<string, unknown>();
  private roots = new Map<string, string>();

  constructor(private baseDir = path.join(os.tmpdir(), "expressflow")) {
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  createWorkspace(originalName: string, uploadedFiles: number, totalBytes: number): UploadedProjectMetadata {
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

  get(jobId: string): UploadedProjectMetadata | undefined {
    return this.jobs.get(jobId);
  }

  update(jobId: string, patch: Partial<UploadedProjectMetadata>): UploadedProjectMetadata {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Unknown analysis job.");
    const updated = { ...current, ...patch };
    this.jobs.set(jobId, updated);
    return updated;
  }

  setResult(jobId: string, result: unknown): void {
    this.results.set(jobId, result);
  }

  getResult(jobId: string): unknown | undefined {
    return this.results.get(jobId);
  }

  delete(jobId: string): void {
    const root = this.roots.get(jobId);
    if (root) fs.rmSync(root, { recursive: true, force: true });
    this.jobs.delete(jobId);
    this.results.delete(jobId);
    this.roots.delete(jobId);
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
