export type JobStatus = "queued" | "running" | "completed" | "failed";

export interface UploadedProjectMetadata {
  jobId: string;
  workspaceRoot?: string;
  uploadType?: "zip" | "directory";
  analysisRunId?: string;
  originalName: string;
  uploadedFiles: number;
  totalBytes: number;
  createdAt: string;
  expiresAt: string;
  status: JobStatus;
  statusMessage: string;
  progress: number;
}

export interface ProjectFileEntry {
  path: string;
  size: number;
  supported: boolean;
  skippedReason?: string;
  parsed?: boolean;
  parseError?: string;
}
