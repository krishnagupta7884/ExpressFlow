import { del, get, head, put } from "@vercel/blob";
import { neon, NeonQueryFunction } from "@neondatabase/serverless";
import { send } from "@vercel/queue";
import AdmZip from "adm-zip";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { randomUUID } from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { AnalysisComparison, BlobProjectInput, JobStore, StoredPatch } from "./jobStore";
import { validateAndExtractZip, MAX_ARCHIVE_BYTES, MAX_FILES, MAX_UPLOAD_BYTES } from "./uploadService";
import { UploadedProjectMetadata } from "./types";

type JobRow = {
  metadata: UploadedProjectMetadata;
  result: unknown | null;
  comparison: AnalysisComparison | null;
  blob_path: string;
};

let schemaPromise: Promise<void> | undefined;

export class VercelJobStore implements JobStore {
  readonly storageMode = "vercel" as const;
  private readonly sql: NeonQueryFunction<false, false>;

  constructor() {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for Vercel deployments.");
    this.sql = neon<false, false>(databaseUrl);
  }

  private async ensureSchema(): Promise<void> {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await this.sql`
          CREATE TABLE IF NOT EXISTS expressflow_jobs (
            job_id TEXT PRIMARY KEY,
            metadata JSONB NOT NULL,
            blob_path TEXT NOT NULL,
            result JSONB,
            comparison JSONB,
            expires_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `;
        await this.sql`
          CREATE TABLE IF NOT EXISTS expressflow_patches (
            patch_id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL REFERENCES expressflow_jobs(job_id) ON DELETE CASCADE,
            payload JSONB NOT NULL
          )
        `;
        await this.sql`
          CREATE INDEX IF NOT EXISTS expressflow_jobs_expiry_idx
          ON expressflow_jobs (expires_at)
        `;
      })().catch((error) => {
        schemaPromise = undefined;
        throw error;
      });
    }
    await schemaPromise;
  }

  async createWorkspace(): Promise<UploadedProjectMetadata> {
    throw new Error("Local workspace uploads are not available in Vercel deployments.");
  }

  async createBlobProject(input: BlobProjectInput): Promise<UploadedProjectMetadata> {
    await this.ensureSchema();
    if (!/^uploads\/[0-9a-f-]{36}\.zip$/i.test(input.blobPath)) {
      throw new Error("Invalid uploaded project reference.");
    }
    if (input.uploadType === "zip" && !input.originalName.toLowerCase().endsWith(".zip")) {
      throw new Error("The uploaded project must be a ZIP archive.");
    }
    const blob = await head(input.blobPath);
    if (
      blob.size > MAX_ARCHIVE_BYTES ||
      (input.uploadType === "zip" && blob.size > MAX_UPLOAD_BYTES) ||
      input.totalBytes > MAX_UPLOAD_BYTES ||
      input.uploadedFiles > MAX_FILES ||
      !["application/zip", "application/x-zip-compressed", "application/octet-stream"].includes(blob.contentType)
    ) {
      await del(input.blobPath);
      throw new Error("Uploaded project exceeds the configured file, archive, or size limit.");
    }
    const now = Date.now();
    const metadata: UploadedProjectMetadata = {
      jobId: randomUUID(),
      uploadType: input.uploadType,
      originalName: input.originalName,
      uploadedFiles: input.uploadedFiles,
      totalBytes: input.totalBytes,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
      status: "queued",
      statusMessage: "Project workspace created.",
      progress: 0,
    };
    try {
      await this.sql`
        INSERT INTO expressflow_jobs (job_id, metadata, blob_path, expires_at)
        VALUES (
          ${metadata.jobId},
          ${JSON.stringify(metadata)}::jsonb,
          ${input.blobPath},
          ${metadata.expiresAt}::timestamptz
        )
      `;
    } catch (error) {
      await del(input.blobPath);
      throw error;
    }
    return metadata;
  }

  async get(jobId: string): Promise<UploadedProjectMetadata | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      SELECT metadata
      FROM expressflow_jobs
      WHERE job_id = ${jobId} AND expires_at > NOW()
    `;
    return rows[0]?.metadata as UploadedProjectMetadata | undefined;
  }

  async update(jobId: string, patch: Partial<UploadedProjectMetadata>): Promise<UploadedProjectMetadata> {
    await this.ensureSchema();
    const rows = await this.sql`
      UPDATE expressflow_jobs
      SET metadata = metadata || ${JSON.stringify(patch)}::jsonb,
          updated_at = NOW()
      WHERE job_id = ${jobId} AND expires_at > NOW()
      RETURNING metadata
    `;
    if (!rows[0]) throw new Error("Unknown analysis job.");
    return rows[0].metadata as UploadedProjectMetadata;
  }

  async claimAnalysis(jobId: string, runId: string): Promise<UploadedProjectMetadata | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      UPDATE expressflow_jobs
      SET metadata = metadata || ${JSON.stringify({
        status: "running",
        progress: 10,
        statusMessage: "Loading source files...",
      })}::jsonb,
      updated_at = NOW()
      WHERE job_id = ${jobId}
        AND expires_at > NOW()
        AND (
          metadata->>'status' IN ('queued', 'failed')
          OR (metadata->>'status' = 'running' AND updated_at < NOW() - INTERVAL '240 seconds')
        )
        AND metadata->>'analysisRunId' = ${runId}
      RETURNING metadata
    `;
    return rows[0]?.metadata as UploadedProjectMetadata | undefined;
  }

  async setResult(jobId: string, result: unknown): Promise<void> {
    await this.ensureSchema();
    await this.sql`
      UPDATE expressflow_jobs
      SET result = ${JSON.stringify(result)}::jsonb, updated_at = NOW()
      WHERE job_id = ${jobId} AND expires_at > NOW()
    `;
  }

  async getResult(jobId: string): Promise<unknown | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      SELECT result FROM expressflow_jobs
      WHERE job_id = ${jobId} AND expires_at > NOW()
    `;
    return rows[0]?.result ?? undefined;
  }

  async setComparison(jobId: string, comparison: AnalysisComparison | undefined): Promise<void> {
    await this.ensureSchema();
    await this.sql`
      UPDATE expressflow_jobs
      SET comparison = ${comparison ? JSON.stringify(comparison) : null}::jsonb,
          updated_at = NOW()
      WHERE job_id = ${jobId} AND expires_at > NOW()
    `;
  }

  async getComparison(jobId: string): Promise<AnalysisComparison | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      SELECT comparison FROM expressflow_jobs
      WHERE job_id = ${jobId} AND expires_at > NOW()
    `;
    return rows[0]?.comparison as AnalysisComparison | null | undefined ?? undefined;
  }

  async completeAnalysis(
    jobId: string,
    result: unknown,
    comparison: AnalysisComparison | undefined,
  ): Promise<void> {
    await this.ensureSchema();
    const rows = await this.sql`
      UPDATE expressflow_jobs
      SET result = ${JSON.stringify(result)}::jsonb,
          comparison = ${comparison ? JSON.stringify(comparison) : null}::jsonb,
          metadata = metadata || ${JSON.stringify({
            status: "completed",
            progress: 100,
            statusMessage: "Static analysis completed.",
          })}::jsonb,
          updated_at = NOW()
      WHERE job_id = ${jobId} AND expires_at > NOW()
      RETURNING job_id
    `;
    if (!rows[0]) throw new Error("Analysis job expired before it could be saved.");
  }

  async createPatch(patch: StoredPatch): Promise<void> {
    await this.ensureSchema();
    await this.sql`
      INSERT INTO expressflow_patches (patch_id, job_id, payload)
      VALUES (${patch.id}, ${patch.jobId}, ${JSON.stringify(patch)}::jsonb)
    `;
  }

  async getPatch(patchId: string): Promise<StoredPatch | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      SELECT patch.payload
      FROM expressflow_patches AS patch
      JOIN expressflow_jobs AS job ON job.job_id = patch.job_id
      WHERE patch.patch_id = ${patchId} AND job.expires_at > NOW()
    `;
    return rows[0]?.payload as StoredPatch | undefined;
  }

  async updatePatch(patchId: string, status: StoredPatch["status"]): Promise<StoredPatch | undefined> {
    await this.ensureSchema();
    const rows = await this.sql`
      UPDATE expressflow_patches
      SET payload = jsonb_set(payload, '{status}', to_jsonb(${status}::text))
      WHERE patch_id = ${patchId}
        AND EXISTS (
          SELECT 1 FROM expressflow_jobs
          WHERE expressflow_jobs.job_id = expressflow_patches.job_id
            AND expressflow_jobs.expires_at > NOW()
        )
      RETURNING payload
    `;
    return rows[0]?.payload as StoredPatch | undefined;
  }

  async withWorkspace<T>(jobId: string, action: (projectRoot: string) => Promise<T>): Promise<T> {
    const job = await this.getRow(jobId);
    if (!job) throw new Error("Analysis job not found.");
    const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "expressflow-"));
    try {
      const archive = await get(job.blob_path, { access: "private" });
      if (!archive || archive.statusCode !== 200) throw new Error("Uploaded project archive is unavailable.");
      const archivePath = path.join(tempRoot, "project.zip");
      const reader = archive.stream.getReader();
      const nodeStream = Readable.from((async function* () {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) return;
            yield Buffer.from(value);
          }
        } finally {
          reader.releaseLock();
        }
      })());
      await pipeline(nodeStream, fs.createWriteStream(archivePath));
      const projectRoot = path.join(tempRoot, "project");
      const extracted = validateAndExtractZip(archivePath, projectRoot);
      if (extracted.fileCount === 0) throw new Error("The uploaded archive contains no project files.");
      if (extracted.fileCount > MAX_FILES) throw new Error("Project contains too many files.");
      if (job.metadata.uploadType === "directory" && extracted.bytes > MAX_UPLOAD_BYTES) {
        throw new Error("Directory upload exceeds the 50 MB total upload limit.");
      }
      await this.update(jobId, {
        uploadedFiles: extracted.fileCount,
        totalBytes: extracted.bytes,
      });
      return await action(projectRoot);
    } finally {
      await fs.promises.rm(tempRoot, { recursive: true, force: true });
    }
  }

  async saveWorkspace(jobId: string, projectRoot: string): Promise<void> {
    if (!await this.getRow(jobId)) throw new Error("Analysis job not found.");
    const zip = new AdmZip();
    zip.addLocalFolder(projectRoot);
    const blob = await put(`projects/${jobId}/${randomUUID()}.zip`, zip.toBuffer(), {
      access: "private",
      contentType: "application/zip",
      addRandomSuffix: false,
      ttlDays: 1,
    });
    const rows = await this.sql`
      UPDATE expressflow_jobs
      SET blob_path = ${blob.pathname}, updated_at = NOW()
      WHERE job_id = ${jobId} AND expires_at > NOW()
      RETURNING job_id
    `;
    if (!rows[0]) {
      await del(blob.pathname);
      throw new Error("Analysis job expired before its updated workspace could be saved.");
    }
  }

  async getArchive(jobId: string): Promise<Buffer> {
    const row = await this.getRow(jobId);
    if (!row) throw new Error("Analysis job not found.");
    const archive = await get(row.blob_path, { access: "private" });
    if (!archive || archive.statusCode !== 200) throw new Error("Uploaded project archive is unavailable.");
    const chunks: Buffer[] = [];
    const reader = archive.stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }

  async enqueueAnalysis(jobId: string, runId: string): Promise<void> {
    const { messageId } = await send("expressflow-analysis", { jobId, runId }, {
      idempotencyKey: `analysis-${runId}`,
      retentionSeconds: 24 * 60 * 60,
    });
    if (!messageId) throw new Error("Analysis job could not be queued.");
  }

  async delete(jobId: string): Promise<void> {
    const row = await this.getRow(jobId, true);
    if (!row) return;
    await del(row.blob_path);
    await this.sql`DELETE FROM expressflow_jobs WHERE job_id = ${jobId}`;
  }

  async cleanupExpired(limit = 100): Promise<number> {
    await this.ensureSchema();
    const expired = await this.sql`
      SELECT job_id, blob_path FROM expressflow_jobs
      WHERE expires_at <= NOW()
      ORDER BY expires_at
      LIMIT ${limit}
    `;
    if (expired.length === 0) return 0;
    await del(expired.map((row) => row.blob_path as string));
    const jobIds = JSON.stringify(expired.map((row) => row.job_id));
    await this.sql`
      DELETE FROM expressflow_jobs
      WHERE job_id IN (
        SELECT jsonb_array_elements_text(${jobIds}::jsonb)
      )
    `;
    return expired.length;
  }

  private async getRow(jobId: string, includeExpired = false): Promise<JobRow | undefined> {
    await this.ensureSchema();
    const rows = includeExpired
      ? await this.sql`
          SELECT metadata, result, comparison, blob_path
          FROM expressflow_jobs WHERE job_id = ${jobId}
        `
      : await this.sql`
          SELECT metadata, result, comparison, blob_path
          FROM expressflow_jobs WHERE job_id = ${jobId} AND expires_at > NOW()
        `;
    return rows[0] as JobRow | undefined;
  }
}
