const assert = require("node:assert");
const path = require("node:path");
const AdmZip = require("adm-zip");
const { createServerApp } = require("../dist/server/app");
const { JobManager } = require("../dist/server/jobManager");
const { hasTraversal } = require("../dist/server/uploadService");

async function main() {
  const jobs = new JobManager(path.join(process.cwd(), ".test-tmp"));
  const app = createServerApp(jobs);
  const server = app.listen(0);
  const jobIds = [];
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.headers.get("access-control-allow-origin"), "http://localhost:5173");

    const zip = new AdmZip();
    zip.addFile("app.js", Buffer.from("const express = require('express'); const app = express(); app.get('/health', (req, res) => res.send('ok'));"));
    const upload = await fetch(`${base}/api/projects/upload`, {
      method: "POST",
      body: (() => {
        const form = new FormData();
        form.append("project", new Blob([zip.toBuffer()], { type: "application/zip" }), "project.zip");
        return form;
      })(),
    });
    assert.strictEqual(upload.status, 201);
    const uploadPayload = await upload.json();
    const jobId = uploadPayload.job.jobId;
    jobIds.push(jobId);

    const analyze = await fetch(`${base}/api/jobs/${jobId}/analyze`, { method: "POST" });
    assert.strictEqual(analyze.status, 202);

    let statusPayload;
    for (let index = 0; index < 30; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const statusResponse = await fetch(`${base}/api/jobs/${jobId}/status`);
      statusPayload = await statusResponse.json();
      if (statusPayload.job.status === "completed" || statusPayload.job.status === "failed") break;
    }
    assert.strictEqual(statusPayload.job.status, "completed");

    const resultsResponse = await fetch(`${base}/api/jobs/${jobId}/results`);
    assert.strictEqual(resultsResponse.status, 200);
    const resultsPayload = await resultsResponse.json();
    assert.ok(resultsPayload.result.ir);
    assert.ok(Array.isArray(resultsPayload.result.routes));
    assert.ok(Array.isArray(resultsPayload.result.cfgs));
    assert.ok(Array.isArray(resultsPayload.result.dominatorTrees));
    assert.ok(resultsPayload.result.security);

    const download = await fetch(`${base}/api/jobs/${jobId}/download`);
    assert.strictEqual(download.status, 200);
    assert.strictEqual(download.headers.get("content-type"), "application/zip");

    const reanalyze = await fetch(`${base}/api/jobs/${jobId}/reanalyze`, { method: "POST" });
    assert.strictEqual(reanalyze.status, 202);
    const reanalyzePayload = await reanalyze.json();
    assert.strictEqual(reanalyzePayload.job.status, "queued");
    let reanalyzedStatus;
    for (let index = 0; index < 30; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const response = await fetch(`${base}/api/jobs/${jobId}/status`);
      reanalyzedStatus = (await response.json()).job;
      if (reanalyzedStatus.status === "completed" || reanalyzedStatus.status === "failed") break;
    }
    assert.strictEqual(reanalyzedStatus.status, "completed");
    const reanalyzedResults = await fetch(`${base}/api/jobs/${jobId}/results`).then((response) => response.json());
    assert.ok(reanalyzedResults.result.security);
    assert.ok(reanalyzedResults.comparison);
    assert.strictEqual(
      reanalyzedResults.comparison.previousFindingCount,
      reanalyzedResults.comparison.currentFindingCount,
    );

    const directoryForm = new FormData();
    directoryForm.append("relativePaths", "selected-project/src/routes/app.js");
    directoryForm.append(
      "files",
      new Blob(["const express = require('express'); const app = express(); app.get('/nested', (req, res) => res.send('ok'));"]),
      "app.js",
    );
    directoryForm.append("relativePaths", "selected-project/node_modules/ignored.js");
    directoryForm.append("files", new Blob(["ignored"]), "ignored.js");
    const directoryUpload = await fetch(`${base}/api/projects/upload`, {
      method: "POST",
      body: directoryForm,
    });
    assert.strictEqual(directoryUpload.status, 201);
    const directoryPayload = await directoryUpload.json();
    const directoryJobId = directoryPayload.job.jobId;
    jobIds.push(directoryJobId);
    assert.strictEqual(directoryPayload.job.uploadedFiles, 1);

    await fetch(`${base}/api/jobs/${directoryJobId}/analyze`, { method: "POST" });
    let directoryStatus;
    for (let index = 0; index < 30; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const response = await fetch(`${base}/api/jobs/${directoryJobId}/status`);
      directoryStatus = (await response.json()).job;
      if (directoryStatus.status === "completed" || directoryStatus.status === "failed") break;
    }
    assert.strictEqual(directoryStatus.status, "completed");
    const directoryResults = await fetch(`${base}/api/jobs/${directoryJobId}/results`).then((response) => response.json());
    assert.ok(directoryResults.result.ir.files.some((file) => file.filePath === "selected-project/src/routes/app.js"));

    const vulnerableForm = new FormData();
    vulnerableForm.append("relativePaths", "vulnerable/app.js");
    vulnerableForm.append(
      "files",
      new Blob(["const express = require('express'); const app = express(); app.delete('/api/admin/cache', (req, res) => res.send('deleted'));"]),
      "app.js",
    );
    const vulnerableUpload = await fetch(`${base}/api/projects/upload`, {
      method: "POST",
      body: vulnerableForm,
    });
    assert.strictEqual(vulnerableUpload.status, 201);
    const vulnerableJobId = (await vulnerableUpload.json()).job.jobId;
    jobIds.push(vulnerableJobId);
    await fetch(`${base}/api/jobs/${vulnerableJobId}/analyze`, { method: "POST" });
    let vulnerableStatus;
    for (let index = 0; index < 30; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const response = await fetch(`${base}/api/jobs/${vulnerableJobId}/status`);
      vulnerableStatus = (await response.json()).job;
      if (vulnerableStatus.status === "completed" || vulnerableStatus.status === "failed") break;
    }
    assert.strictEqual(vulnerableStatus.status, "completed");
    const vulnerableResults = await fetch(`${base}/api/jobs/${vulnerableJobId}/results`).then((response) => response.json());
    const finding = vulnerableResults.result.security.violations[0];
    assert.ok(finding);

    const originalFetch = global.fetch;
    const previousEnvironment = {
      key: process.env.EXPRESSFLOW_LLM_API_KEY,
      endpoint: process.env.EXPRESSFLOW_LLM_ENDPOINT,
      model: process.env.EXPRESSFLOW_LLM_MODEL,
    };
    process.env.EXPRESSFLOW_LLM_API_KEY = "test-api-key";
    process.env.EXPRESSFLOW_LLM_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
    process.env.EXPRESSFLOW_LLM_MODEL = "openai/gpt-oss-20b";
    let providerRequest;
    global.fetch = async (url, options) => {
      providerRequest = { url, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ error: { message: "Test model access error." } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    };
    const explain = await originalFetch(`${base}/api/jobs/${vulnerableJobId}/ai/explain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ findingId: finding.id }),
    });
    global.fetch = originalFetch;
    process.env.EXPRESSFLOW_LLM_API_KEY = previousEnvironment.key;
    process.env.EXPRESSFLOW_LLM_ENDPOINT = previousEnvironment.endpoint;
    process.env.EXPRESSFLOW_LLM_MODEL = previousEnvironment.model;
    assert.strictEqual(explain.status, 503);
    const explainPayload = await explain.json();
    assert.ok(explainPayload.error.includes("Test model access error."));
    assert.strictEqual(providerRequest.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.strictEqual(providerRequest.body.model, "openai/gpt-oss-20b");
    assert.strictEqual(Object.hasOwn(providerRequest.body, "timeout"), false);

    const missingFinding = await originalFetch(`${base}/api/jobs/${vulnerableJobId}/ai/explain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ findingId: "missing" }),
    });
    assert.strictEqual(missingFinding.status, 404);

    assert.strictEqual(hasTraversal("../escape.js"), true);
    assert.strictEqual(hasTraversal("src/app.js"), false);

    console.log("Server API tests passed.");
  } finally {
    server.close();
    for (const jobId of jobIds) jobs.delete(jobId);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
