import * as fs from "fs";
import * as path from "path";
import AdmZip from "adm-zip";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 55 * 1024 * 1024;
export const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
export const MAX_FILES = 5000;

const IGNORED = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "out"]);

export function hasTraversal(fileName: string): boolean {
  const normalized = fileName.replace(/\\/g, "/");
  return normalized.startsWith("/") ||
    normalized.split("/").includes("..") ||
    normalized.includes("\0");
}

export function validateAndExtractZip(zipPath: string, destination: string): { fileCount: number; bytes: number } {
  const zipBytes = fs.statSync(zipPath).size;
  if (zipBytes > MAX_ARCHIVE_BYTES) throw new Error("ZIP upload exceeds the 55 MB archive limit.");

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length > MAX_FILES) throw new Error("ZIP contains too many files.");

  let uncompressedBytes = 0;
  let fileCount = 0;
  for (const entry of entries) {
    if (hasTraversal(entry.entryName)) throw new Error(`Unsafe ZIP path: ${entry.entryName}`);
    if (entry.isDirectory) continue;
    uncompressedBytes += entry.header.size;
    fileCount += 1;
  }
  if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) throw new Error("ZIP uncompressed size exceeds the 100 MB limit.");

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const normalized = entry.entryName.replace(/\\/g, "/");
    const parts = normalized.split("/");
    if (parts.some((part) => IGNORED.has(part))) continue;
    const target = path.resolve(destination, ...parts);
    if (!target.startsWith(path.resolve(destination) + path.sep)) throw new Error(`Unsafe ZIP path: ${entry.entryName}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
  }

  return { fileCount, bytes: uncompressedBytes };
}
