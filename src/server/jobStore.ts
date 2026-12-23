import { UploadedProjectMetadata } from "./types";

export interface StoredPatch {
  id: string;
  jobId: string;
  filePath: string;
  originalCode: string;
  suggestedCode: string;
  findingId?: string;
  status: "pending" | "accepted" | "rejected";
}

export interface AnalysisComparison {
  previousFindingCount: number;
  currentFindingCount: number;
  removed: unknown[];
  added: unknown[];
  remaining: unknown[];
}

export interface BlobProjectInput {
  originalName: string;
  uploadedFiles: number;
  totalBytes: number;
  blobPath: string;
  uploadType: "zip" | "directory";
}

export interface JobStore {
  readonly storageMode: "local" | "vercel";
  createWorkspace(originalName: string, uploadedFiles: number, totalBytes: number): Promise<UploadedProjectMetadata>;
  createBlobProject(input: BlobProjectInput): Promise<UploadedProjectMetadata>;
  get(jobId: string): Promise<UploadedProjectMetadata | undefined>;
  update(jobId: string, patch: Partial<UploadedProjectMetadata>): Promise<UploadedProjectMetadata>;
  claimAnalysis(jobId: string, runId: string): Promise<UploadedProjectMetadata | undefined>;
  setResult(jobId: string, result: unknown): Promise<void>;
  getResult(jobId: string): Promise<unknown | undefined>;
  setComparison(jobId: string, comparison: AnalysisComparison | undefined): Promise<void>;
  getComparison(jobId: string): Promise<AnalysisComparison | undefined>;
  completeAnalysis(
    jobId: string,
    result: unknown,
    comparison: AnalysisComparison | undefined,
  ): Promise<void>;
  createPatch(patch: StoredPatch): Promise<void>;
  getPatch(patchId: string): Promise<StoredPatch | undefined>;
  updatePatch(patchId: string, status: StoredPatch["status"]): Promise<StoredPatch | undefined>;
  withWorkspace<T>(jobId: string, action: (projectRoot: string) => Promise<T>): Promise<T>;
  saveWorkspace(jobId: string, projectRoot: string): Promise<void>;
  getArchive(jobId: string): Promise<Buffer>;
  enqueueAnalysis(jobId: string, runId: string): Promise<void>;
  delete(jobId: string): Promise<void>;
}
