import { handleUpload, HandleUploadBody } from "@vercel/blob/client";
import { VercelRequest, VercelResponse } from "@vercel/node";
import { MAX_ARCHIVE_BYTES, MAX_UPLOAD_BYTES } from "../src/server/uploadService";

type UploadPayload = { uploadType: "zip" | "directory" };

function readUploadPayload(value: string | null): UploadPayload {
  if (!value) throw new Error("Upload type is required.");
  const payload = JSON.parse(value);
  if (payload.uploadType !== "zip" && payload.uploadType !== "directory") {
    throw new Error("Unsupported project upload type.");
  }
  return payload;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed." });
    return;
  }
  const origin = req.headers.origin;
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host;
  let originHost = "";
  try {
    if (typeof origin === "string") originHost = new URL(origin).host;
  } catch {
    originHost = "";
  }
  const host = typeof hostHeader === "string" ? hostHeader.split(",")[0].trim().toLowerCase() : "";
  if (!originHost || !host || originHost.toLowerCase() !== host) {
    res.status(403).json({ error: "Uploads must be started from the ExpressFlow site." });
    return;
  }

  try {
    const response = await handleUpload({
      body: req.body as HandleUploadBody,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!/^uploads\/[0-9a-f-]{36}\.zip$/i.test(pathname)) {
          throw new Error("Invalid upload destination.");
        }
        const payload = readUploadPayload(clientPayload);
        return {
          allowedContentTypes: ["application/zip", "application/x-zip-compressed", "application/octet-stream"],
          maximumSizeInBytes: payload.uploadType === "zip" ? MAX_UPLOAD_BYTES : MAX_ARCHIVE_BYTES,
          validUntil: Date.now() + 10 * 60 * 1000,
          addRandomSuffix: false,
          ttlDays: 1,
          tokenPayload: JSON.stringify(payload),
        };
      },
    });
    res.status(200).json(response);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not authorize the project upload.",
    });
  }
}
