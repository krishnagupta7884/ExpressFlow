import { ChangeEvent, useEffect, useRef, useState } from "react";
import { upload as uploadToBlob } from "@vercel/blob/client";
import { zipSync } from "fflate";

const API =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.PROD ? "" : "http://localhost:3001");
const MAX_DIRECTORY_UPLOAD_BYTES = 50 * 1024 * 1024;
const IGNORED_UPLOAD_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
]);

type Job = {
  jobId: string;
  originalName: string;
  status: "queued" | "running" | "completed" | "failed";
  statusMessage: string;
  progress: number;
};

type Section =
  | "overview"
  | "files"
  | "ast"
  | "routes"
  | "ir"
  | "modules"
  | "cfg"
  | "dominators"
  | "findings"
  | "assistant";

const sections: Array<{ id: Section; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "files", label: "Project Files" },
  { id: "ast", label: "AST" },
  { id: "routes", label: "Routes & Middleware" },
  { id: "ir", label: "Intermediate IR" },
  { id: "modules", label: "Module Resolution" },
  { id: "cfg", label: "Control-Flow Graph" },
  { id: "dominators", label: "Dominator Tree" },
  { id: "findings", label: "Security Findings" },
  { id: "assistant", label: "AI Assistant" },
];

export default function App() {
  const [result, setResult] = useState<any>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [section, setSection] = useState<Section>(() => {
    const saved = localStorage.getItem("expressflow.activeSection");
    return sections.some((item) => item.id === saved) ? saved as Section : "overview";
  });
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [restoringSession, setRestoringSession] = useState(true);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const zipRef = useRef<HTMLInputElement>(null);
  const directoryRef = useRef<HTMLInputElement>(null);

  function selectSection(nextSection: Section) {
    setSection(nextSection);
    localStorage.setItem("expressflow.activeSection", nextSection);
  }

  useEffect(() => {
    const savedJobId = localStorage.getItem("expressflow.activeJobId");
    if (!savedJobId) {
      setRestoringSession(false);
      return;
    }

    let cancelled = false;
    async function restoreSession() {
      try {
        const statusResponse = await fetch(`${API}/api/jobs/${savedJobId}/status`);
        if (statusResponse.status === 404) {
          localStorage.removeItem("expressflow.activeJobId");
          setError("The previous analysis session has expired. Upload the project again to start a new analysis.");
          return;
        }
        const statusPayload = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(statusPayload.error || "Could not restore the previous analysis.");
        if (cancelled) return;
        setJob(statusPayload.job);

        if (statusPayload.job.status === "completed") {
          const resultsResponse = await fetch(`${API}/api/jobs/${savedJobId}/results`);
          const resultsPayload = await resultsResponse.json();
          if (!resultsResponse.ok) throw new Error(resultsPayload.error || "Could not restore analysis results.");
          if (!cancelled) setResult(resultsPayload.result);
        } else if (statusPayload.job.status === "failed") {
          setError(statusPayload.job.statusMessage);
        }
      } catch (restoreError: any) {
        if (!cancelled) setError(restoreError.message || "Could not restore the previous analysis.");
      } finally {
        if (!cancelled) setRestoringSession(false);
      }
    }

    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  async function submitUpload(
    file: File,
    originalName: string,
    uploadType: "zip" | "directory",
    uploadedFiles: number,
    totalBytes: number,
    localForm?: FormData,
  ) {
    setUploading(true);
    setError("");
    try {
      let body: BodyInit;
      let headers: HeadersInit | undefined;
      if (import.meta.env.PROD) {
        const blob = await uploadToBlob(`uploads/${crypto.randomUUID()}.zip`, file, {
          access: "private",
          handleUploadUrl: "/api/blob-upload",
          contentType: "application/zip",
          clientPayload: JSON.stringify({ uploadType }),
          multipart: file.size > 4 * 1024 * 1024,
        });
        body = JSON.stringify({
          blobPath: blob.pathname,
          originalName,
          uploadedFiles,
          totalBytes,
          uploadType,
        });
        headers = { "Content-Type": "application/json" };
      } else {
        if (!localForm) throw new Error("The local project upload is unavailable.");
        body = localForm;
      }
      const response = await fetch(`${API}/api/projects/upload`, { method: "POST", headers, body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Upload failed.");
      setJob(payload.job);
      setResult(null);
      selectSection("overview");
      setProjectPickerOpen(false);
      localStorage.setItem("expressflow.activeJobId", payload.job.jobId);
      await analyze(payload.job.jobId);
    } catch (err: any) {
      setError(err.message || "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function analyze(jobId: string) {
    const response = await fetch(`${API}/api/jobs/${jobId}/analyze`, { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Could not start analysis.");
    setJob(payload.job);
  }

  useEffect(() => {
    if (!job || job.status === "completed" || job.status === "failed") return;
    const timer = window.setInterval(async () => {
      const statusResponse = await fetch(`${API}/api/jobs/${job.jobId}/status`);
      const statusPayload = await statusResponse.json();
      setJob(statusPayload.job);
      if (statusPayload.job.status === "completed") {
        const resultResponse = await fetch(`${API}/api/jobs/${job.jobId}/results`);
        const resultPayload = await resultResponse.json();
        setResult(resultPayload.result);
        window.clearInterval(timer);
      } else if (statusPayload.job.status === "failed") {
        setError(statusPayload.job.statusMessage || "Analysis failed.");
        window.clearInterval(timer);
      }
    }, 700);
    return () => window.clearInterval(timer);
  }, [job?.jobId, job?.status]);

  function handleZip(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setError("The uploaded project must be a ZIP archive.");
      event.target.value = "";
      return;
    }
    if (file.size > MAX_DIRECTORY_UPLOAD_BYTES) {
      setError("The ZIP project exceeds the 50 MB upload limit.");
      event.target.value = "";
      return;
    }
    const form = new FormData();
    form.append("project", file);
    void submitUpload(file, file.name, "zip", 1, file.size, form);
    event.target.value = "";
  }

  function handleDirectory(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files?.length) return;
    const selectedFiles = Array.from(files);
    const projectFiles = selectedFiles.filter((file) => {
      const relativePath = file.webkitRelativePath || file.name;
      return !relativePath
        .split("/")
        .some((segment) => IGNORED_UPLOAD_DIRS.has(segment.toLowerCase()));
    });
    const totalBytes = projectFiles.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_DIRECTORY_UPLOAD_BYTES) {
      setError("The selected project exceeds the 50 MB directory upload limit. Exclude large assets or upload a smaller ZIP.");
      event.target.value = "";
      return;
    }
    if (projectFiles.length > 5000) {
      setError("The selected project contains more than 5,000 files. Exclude generated files or dependencies and try again.");
      event.target.value = "";
      return;
    }
    if (projectFiles.length === 0) {
      setError("No project files remain after excluding dependency and build folders.");
      event.target.value = "";
      return;
    }

    const form = new FormData();
    if (import.meta.env.PROD) {
      void (async () => {
        try {
          const archiveEntries: Record<string, Uint8Array> = {};
          for (const file of projectFiles) {
            archiveEntries[file.webkitRelativePath || file.name] = new Uint8Array(await file.arrayBuffer());
          }
          const archive = zipSync(archiveEntries);
          const archiveBuffer = archive.buffer.slice(
            archive.byteOffset,
            archive.byteOffset + archive.byteLength,
          ) as ArrayBuffer;
          const archiveFile = new File([archiveBuffer], "directory-project.zip", {
            type: "application/zip",
          });
          await submitUpload(
            archiveFile,
            "directory-project",
            "directory",
            projectFiles.length,
            totalBytes,
          );
        } catch (uploadError: any) {
          setError(uploadError.message || "Could not package the selected project directory.");
        }
      })();
    } else {
      for (const file of projectFiles) {
        const relativePath = file.webkitRelativePath || file.name;
        form.append("relativePaths", relativePath);
        form.append("files", file, file.name);
      }
      void submitUpload(
        new File([], "directory-project.zip"),
        "directory-project",
        "directory",
        projectFiles.length,
        totalBytes,
        form,
      );
    }
    event.target.value = "";
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">EF</div>
          <div>
            <strong>ExpressFlow</strong>
            <span>Static analysis</span>
          </div>
        </div>
        {job && (
          <nav className="nav">
            {sections.map((item) => (
              <button
                key={item.id}
                className={section === item.id ? "nav-item active" : "nav-item"}
                onClick={() => selectSection(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        )}
        {job && (
          <a className="download" href={`${API}/api/jobs/${job.jobId}/download`}>
            Download project
          </a>
        )}
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <span className="eyebrow">Compiler workspace</span>
            <h1>{job ? job.originalName : "Analyze an Express.js project"}</h1>
          </div>
          <div className="topbar-actions">
            {job && <StatusBadge job={job} />}
            {job && (
              <button className="switch-project-button" onClick={() => setProjectPickerOpen((open) => !open)}>
                Switch project
              </button>
            )}
          </div>
        </header>

        {projectPickerOpen && job && (
          <section className="project-picker">
            <div>
              <strong>Start a different analysis</strong>
              <span>Your current results stay open unless a new project uploads successfully.</span>
            </div>
            <button onClick={() => zipRef.current?.click()}>Choose ZIP</button>
            <button onClick={() => directoryRef.current?.click()}>Choose directory</button>
            <button className="picker-cancel" onClick={() => setProjectPickerOpen(false)}>Cancel</button>
          </section>
        )}

        {restoringSession && !job ? (
          <div className="restore-message">Restoring your previous analysis…</div>
        ) : !job ? (
          <Landing onZip={handleZip} onDirectory={() => directoryRef.current?.click()} uploading={uploading} />
        ) : (
          <div className="workspace">
            {job.status !== "completed" && (
              <Progress job={job} />
            )}
            {job.status === "completed" && result && (
              <WorkspaceContent
                section={section}
                result={result}
                job={job}
                onSelectSection={selectSection}
                onResultUpdate={setResult}
              />
            )}
          </div>
        )}
        {error && <div className="error-banner">{error}</div>}
        <input
          ref={zipRef}
          type="file"
          accept=".zip,application/zip"
          onChange={handleZip}
          hidden
        />
        <input
          ref={directoryRef}
          type="file"
          multiple
          webkitdirectory=""
          onChange={handleDirectory}
          hidden
        />
      </main>
    </div>
  );
}

function StatusBadge({ job }: { job: Job }) {
  return <div className={`status ${job.status}`}><span />{job.statusMessage}</div>;
}

function Progress({ job }: { job: Job }) {
  return (
    <div className="progress-card">
      <div className="progress-copy">
        <strong>{job.statusMessage}</strong>
        <span>{job.progress}%</span>
      </div>
      <div className="progress-track">
        <div style={{ width: `${job.progress}%` }} />
      </div>
    </div>
  );
}

function Landing({
  onZip,
  onDirectory,
  uploading,
}: {
  onZip: (event: ChangeEvent<HTMLInputElement>) => void;
  onDirectory: () => void;
  uploading: boolean;
}) {
  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Ahead-of-time route analysis</span>
          <h2>Understand every request path in your Express application.</h2>
          <p>
            Parse source, compose middleware chains, visualize control flow, and run
            the ExpressFlow dominance-security rules without executing uploaded code.
          </p>
        </div>
        <div className="upload-card">
          <label className="upload-drop">
            <input type="file" accept=".zip,application/zip" onChange={onZip} disabled={uploading} />
            <span className="upload-icon">ZIP</span>
            <strong>{uploading ? "Uploading…" : "Upload a project ZIP"}</strong>
            <small>Maximum 50 MB</small>
          </label>
          <button className="directory-button" onClick={onDirectory} disabled={uploading}>
            Select project directory
          </button>
        </div>
      </section>
      <section className="feature-grid">
        <Feature title="Compiler phases" text="AST, IR, routes, module resolution and graph analysis." />
        <Feature title="Security findings" text="Actual findings with severity, source location and remediation." />
        <Feature title="AI-assisted fixes" text="Explain findings, compare patches and apply changes explicitly." />
      </section>
    </div>
  );
}

function Feature({ title, text }: { title: string; text: string }) {
  return (
    <article className="feature">
      <strong>{title}</strong>
      <p>{text}</p>
    </article>
  );
}

function WorkspaceContent({
  section,
  result,
  job,
  onSelectSection,
  onResultUpdate,
}: {
  section: Section;
  result: any;
  job: Job;
  onSelectSection: (section: Section) => void;
  onResultUpdate: (result: any) => void;
}) {
  if (section === "overview") return <Overview result={result} onSelect={onSelectSection} />;
  if (section === "files") return <ProjectFiles result={result} />;
  if (section === "ast") return <AstView result={result} />;
  if (section === "routes") return <RoutesView result={result} />;
  if (section === "ir") return <JsonView title="Intermediate Representation" value={result.ir} />;
  if (section === "modules") return <ModuleView result={result} />;
  if (section === "cfg") return <CfgView result={result} />;
  if (section === "dominators") return <DominatorView result={result} />;
  if (section === "findings") {
    return <FindingsView job={job} result={result} onResultUpdate={onResultUpdate} />;
  }
  return <AssistantView job={job} result={result} />;
}

function Panel({ title, children }: { title: string; children: any }) {
  return (
    <section className="panel">
      <div className="panel-header"><h2>{title}</h2></div>
      <div className="panel-body">{children}</div>
    </section>
  );
}

function Overview({ result, onSelect }: { result: any; onSelect: (section: Section) => void }) {
  const overview = result.overview;
  const cards = [
    ["Files analyzed", overview.filesAnalyzed],
    ["Routes", overview.routes],
    ["Middleware", overview.middleware],
    ["CFGs", overview.cfgs],
    ["Dominator analyses", overview.dominatorTrees],
    ["Findings", overview.violations],
  ];
  return (
    <div>
      <div className="metric-grid">
        {cards.map(([label, value]) => (
          <article className="metric" key={String(label)}>
            <span>{label}</span>
            <strong>{value}</strong>
          </article>
        ))}
      </div>
      <div className="overview-grid">
        <Panel title="Analysis status">
          <dl className="definition-list">
            <div><dt>Source status</dt><dd>{overview.analysisStatus}</dd></div>
            <div><dt>Security status</dt><dd>{overview.securityStatus}</dd></div>
            <div><dt>Audit result</dt><dd className={overview.passed ? "pass" : "fail"}>
              {overview.passed ? "Passed" : "Review required"}
            </dd></div>
          </dl>
        </Panel>
        <Panel title="Security summary">
          <dl className="definition-list">
            {["criticalCount", "highCount", "mediumCount", "lowCount"].map((key) => (
              <div key={key}>
                <dt>{key.replace("Count", "")}</dt>
                <dd>{result.security[key]}</dd>
              </div>
            ))}
          </dl>
          <button className="text-button" onClick={() => onSelect("findings")}>View findings</button>
        </Panel>
      </div>
    </div>
  );
}

function ProjectFiles({ result }: { result: any }) {
  return (
    <Panel title="Project structure">
      <div className="table-wrap">
        <table>
          <thead><tr><th>File</th><th>Size</th><th>Type</th><th>Status</th></tr></thead>
          <tbody>
            {result.sourceLoading.projectFiles.map((file: any) => (
              <tr key={file.path}>
                <td>{file.path}</td>
                <td>{file.size} B</td>
                <td>{file.supported ? "Supported" : "Skipped"}</td>
                <td>{file.parseError || (file.parsed ? "Parsed" : file.skippedReason || "Not parsed")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function AstView({ result }: { result: any }) {
  const [selected, setSelected] = useState(Object.keys(result.ast)[0] || "");
  return (
    <Panel title="AST">
      <div className="split">
        <div className="file-list">
          {Object.keys(result.ast).map((file) => (
            <button key={file} className={selected === file ? "selected" : ""} onClick={() => setSelected(file)}>
              {file}
            </button>
          ))}
        </div>
        <pre className="code-view">{JSON.stringify(result.ast[selected], null, 2)}</pre>
      </div>
    </Panel>
  );
}

function RoutesView({ result }: { result: any }) {
  const [selected, setSelected] = useState(0);
  const route = result.routes[selected];
  return (
    <Panel title="Routes and middleware">
      <div className="split">
        <div className="route-list">
          {result.routes.map((item: any, index: number) => (
            <button key={item.id} className={selected === index ? "selected" : ""} onClick={() => setSelected(index)}>
              <span className={`method ${item.httpMethod}`}>{item.httpMethod}</span>
              <code>{item.fullPath}</code>
            </button>
          ))}
        </div>
        {route && (
          <div className="detail">
            <h3>{route.id}</h3>
            <p>{route.sourceFile}:{route.loc.start.line}</p>
            <ol className="chain">
              {route.effectiveMiddlewares.map((middleware: any, index: number) => (
                <li key={index}>
                  <span>{middleware.scope}</span>
                  <code>{middleware.name || middleware.rawExpression}</code>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </Panel>
  );
}

function JsonView({ title, value }: { title: string; value: any }) {
  const text = JSON.stringify(value, null, 2);
  function download() {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "manifest.json";
    anchor.click();
    URL.revokeObjectURL(url);
  }
  return (
    <Panel title={title}>
      <div className="code-actions">
        <button onClick={() => navigator.clipboard.writeText(text)}>Copy JSON</button>
        <button onClick={download}>Download JSON</button>
      </div>
      <pre className="code-view large">{text}</pre>
    </Panel>
  );
}

function ModuleView({ result }: { result: any }) {
  return (
    <div className="stack">
      <Panel title="Router relationships">
        <div className="module-grid">
          {Object.values(result.moduleResolution.routers as Record<string, any>).map((router: any) => (
            <article className="module-card" key={router.id}>
              <strong>{router.identifier}</strong>
              <code>{router.filePath}</code>
              <span>{router.kind}</span>
              {router.mounts.map((mount: any, index: number) => (
                <div key={index}>
                  Mount <code>{mount.mountPath}</code> → {mount.targetRouterId || "Unresolved"}
                </div>
              ))}
            </article>
          ))}
        </div>
      </Panel>
      <Panel title="Composed routes">
        {result.routes.map((route: any) => (
          <div className="composition" key={route.id}>
            <strong>{route.id}</strong>
            <code>{route.routerHierarchy.join(" → ")}</code>
          </div>
        ))}
      </Panel>
    </div>
  );
}

function CfgView({ result }: { result: any }) {
  const [selected, setSelected] = useState(0);
  const cfg = result.cfgs[selected];
  return (
    <Panel title="Control-flow graphs">
      <div className="split graph-layout">
        <div className="file-list">
          {result.cfgs.map((item: any, index: number) => (
            <button key={item.routeId} className={selected === index ? "selected" : ""} onClick={() => setSelected(index)}>
              {item.routeId}
            </button>
          ))}
        </div>
        {cfg && (
          <div className="cfg">
            {cfg.nodes.map((node: any) => (
              <div className={`cfg-node ${node.type.toLowerCase()}`} key={node.id}>
                <strong>{node.id}</strong>
                <span>{node.label}</span>
                {node.sourceFile && <small>{node.sourceFile}:{node.loc?.start?.line}</small>}
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

function DominatorView({ result }: { result: any }) {
  const [selected, setSelected] = useState(0);
  const tree = result.dominatorTrees[selected];
  return (
    <Panel title="Dominator analysis">
      <div className="split">
        <div className="file-list">
          {result.dominatorTrees.map((item: any, index: number) => (
            <button key={item.routeId} className={selected === index ? "selected" : ""} onClick={() => setSelected(index)}>
              {item.routeId}
            </button>
          ))}
        </div>
        {tree && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Node</th><th>Immediate dominator</th><th>Dominators</th><th>Children</th></tr></thead>
              <tbody>
                {tree.nodes.map((node: any) => (
                  <tr key={node.nodeId}>
                    <td><code>{node.nodeId}</code></td>
                    <td>{node.idom || "—"}</td>
                    <td>{node.dominators.join(", ")}</td>
                    <td>{node.children.join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}

function FindingsView({
  job,
  result,
  onResultUpdate,
}: {
  job: Job;
  result: any;
  onResultUpdate: (result: any) => void;
}) {
  const [severity, setSeverity] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<any>(null);
  const [patch, setPatch] = useState<any>(null);
  const [comparison, setComparison] = useState<any>(null);
  const [reanalyzing, setReanalyzing] = useState(false);
  const violations = result.security.violations.filter((finding: any) =>
    (severity === "ALL" || finding.severity === severity) &&
    (`${finding.routeId} ${finding.message}`.toLowerCase().includes(search.toLowerCase())),
  );
  const active = violations.find((finding: any) => finding.id === selected?.id) || violations[0];

  async function explain(finding: any) {
    const response = await fetch(`${API}/api/jobs/${job.jobId}/ai/explain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ findingId: finding.id }),
    });
    const payload = await response.json();
    window.alert(payload.content || payload.error || "No explanation was returned.");
  }

  async function generateFix(finding: any) {
    const response = await fetch(`${API}/api/jobs/${job.jobId}/ai/fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ findingId: finding.id }),
    });
    const payload = await response.json();
    if (!response.ok) {
      window.alert(payload.error || "Patch generation failed.");
      return;
    }
    setPatch(payload);
  }

  async function acceptPatch() {
    if (!patch) return;
    const response = await fetch(`${API}/api/patches/${patch.patchId}/accept`, { method: "POST" });
    const payload = await response.json();
    if (!response.ok) {
      window.alert(payload.error || "Patch could not be applied.");
      return;
    }
    setPatch({ ...patch, status: "accepted", canReanalyze: true });
  }

  async function rejectPatch() {
    if (!patch) return;
    await fetch(`${API}/api/patches/${patch.patchId}/reject`, { method: "POST" });
    setPatch(null);
  }

  async function reanalyze() {
    if (reanalyzing) return;
    setReanalyzing(true);
    setComparison(null);
    try {
      const response = await fetch(`${API}/api/jobs/${job.jobId}/reanalyze`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Reanalysis failed.");

      const deadline = Date.now() + 30 * 60 * 1000;
      let currentJob = payload.job;
      while (currentJob.status === "queued" || currentJob.status === "running") {
        if (Date.now() >= deadline) throw new Error("Reanalysis timed out. Check the job status and try again.");
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const statusResponse = await fetch(`${API}/api/jobs/${job.jobId}/status`);
        const statusPayload = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(statusPayload.error || "Could not check reanalysis status.");
        currentJob = statusPayload.job;
      }
      if (currentJob.status !== "completed") {
        throw new Error(currentJob.statusMessage || "Reanalysis failed.");
      }

      const resultsResponse = await fetch(`${API}/api/jobs/${job.jobId}/results`);
      const resultsPayload = await resultsResponse.json();
      if (!resultsResponse.ok) throw new Error(resultsPayload.error || "Could not load reanalysis results.");
      onResultUpdate(resultsPayload.result);
      setComparison(resultsPayload.comparison);
      setSelected(null);
      setPatch(null);
    } catch (error: any) {
      window.alert(error.message || "Reanalysis failed.");
    } finally {
      setReanalyzing(false);
    }
  }

  return (
    <div>
      {reanalyzing ? (
        <div className="reanalysis-banner">
          <strong>Reanalysis running</strong>
          <span>Waiting for the background analysis to finish.</span>
        </div>
      ) : comparison && (
        <div className="reanalysis-banner">
          <strong>{reanalyzing ? "Reanalysis running" : "Reanalysis complete"}</strong>
          <span>{comparison.previousFindingCount} findings before → {comparison.currentFindingCount} findings after</span>
          <span>{comparison.removed.length} removed</span>
          <span>{comparison.added.length} new</span>
        </div>
      )}
      <div className="filters">
        <input placeholder="Search findings" value={search} onChange={(event) => setSearch(event.target.value)} />
        <select value={severity} onChange={(event) => setSeverity(event.target.value)}>
          {["ALL", "CRITICAL", "HIGH", "MEDIUM", "LOW"].map((item) => <option key={item}>{item}</option>)}
        </select>
      </div>
      {violations.length === 0 ? (
        <Panel title="No matching findings"><p>No findings match the current filters.</p></Panel>
      ) : (
        <div className="split findings-layout">
          <div className="finding-list">
            {violations.map((finding: any) => (
              <button
                key={finding.id}
                className={active?.id === finding.id ? "selected" : ""}
                onClick={() => setSelected(finding)}
              >
                <span className={`severity ${finding.severity.toLowerCase()}`}>{finding.severity}</span>
                <strong>{finding.routeId}</strong>
                <small>{finding.ruleName}</small>
              </button>
            ))}
          </div>
          {active && (
            <Panel title={active.ruleName}>
              <div className="finding-detail">
                <p>{active.message}</p>
                <dl className="definition-list">
                  <div><dt>Location</dt><dd>{active.sourceFile}:{active.loc.start.line}:{active.loc.start.column}</dd></div>
                  <div><dt>Invariant</dt><dd><code>{active.formalInvariant}</code></dd></div>
                  <div><dt>Remediation</dt><dd>{active.remediation}</dd></div>
                </dl>
                <ol className="trace">
                  {active.executionTrace.map((line: string, index: number) => <li key={index}>{line}</li>)}
                </ol>
                <div className="code-actions">
                  <button onClick={() => explain(active)}>Explain with AI</button>
                  <button onClick={() => generateFix(active)}>Generate Fix</button>
                </div>
              </div>
            </Panel>
          )}
        </div>
      )}
      {patch && (
        <PatchReview
          patch={patch}
          onAccept={acceptPatch}
          onReject={rejectPatch}
          onReanalyze={reanalyze}
          reanalyzing={reanalyzing}
        />
      )}
    </div>
  );
}

function PatchReview({
  patch,
  onAccept,
  onReject,
  onReanalyze,
  reanalyzing,
}: {
  patch: any;
  onAccept: () => void;
  onReject: () => void;
  onReanalyze: () => void;
  reanalyzing: boolean;
}) {
  const originalLines = patch.originalCode.split("\n");
  const suggestedLines = patch.suggestedCode.split("\n");
  const lineCount = Math.max(originalLines.length, suggestedLines.length);
  return (
    <div className="patch-overlay" role="dialog" aria-modal="true">
      <section className="patch-modal">
        <header>
          <div>
            <span className="eyebrow">AI-generated · unverified</span>
            <h2>Review proposed patch</h2>
            <code>{patch.filePath}</code>
          </div>
          <button className="close-button" onClick={onReject}>Close</button>
        </header>
        <div className="diff-grid">
          <div>
            <h3>Original</h3>
            <pre>
              {Array.from({ length: lineCount }, (_, index) => (
                <div className="diff-line" key={`original-${index}`}>
                  <span>{index + 1}</span>
                  <code>{originalLines[index] ?? ""}</code>
                </div>
              ))}
            </pre>
          </div>
          <div>
            <h3>Suggested</h3>
            <pre>
              {Array.from({ length: lineCount }, (_, index) => (
                <div
                  className={`diff-line ${originalLines[index] !== suggestedLines[index] ? "changed" : ""}`}
                  key={`suggested-${index}`}
                >
                  <span>{index + 1}</span>
                  <code>{suggestedLines[index] ?? ""}</code>
                </div>
              ))}
            </pre>
          </div>
        </div>
        <footer>
          {patch.status === "accepted" ? (
            <>
              <span className="accepted-label">Applied to temporary workspace</span>
              <button className="primary-button" onClick={onReanalyze} disabled={reanalyzing}>
                {reanalyzing ? "Reanalysis running..." : "Rerun ExpressFlow analysis"}
              </button>
            </>
          ) : (
            <>
              <button onClick={onReject}>Reject</button>
              <button className="primary-button" onClick={onAccept}>Accept and apply</button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

function AssistantView({ job, result }: { job: Job; result: any }) {
  const [filePath, setFilePath] = useState("");
  const [output, setOutput] = useState("");
  return (
    <Panel title="AI assistant">
      <p className="privacy-note">
        Source code is sent only to the configured external LLM provider for AI requests.
        Static analysis remains fully local and works without an API key.
      </p>
      <div className="assistant-form">
        <input
          placeholder="Source file, for example src/routes/admin.js"
          value={filePath}
          onChange={(event) => setFilePath(event.target.value)}
        />
        <button onClick={async () => {
          const response = await fetch(`${API}/api/jobs/${job.jobId}/ai/optimize`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ filePath }),
          });
          const payload = await response.json();
          setOutput(payload.content || payload.error || "");
        }}>
          Optimise code
        </button>
      </div>
      {output && <pre className="code-view assistant-output">{output}</pre>}
    </Panel>
  );
}
