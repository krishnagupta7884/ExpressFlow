import * as fs from "fs";
import * as path from "path";
import {
  buildManifestForProject,
  parseSourceCode,
  runMiddleEndPipeline,
  discoverSourceFiles,
  loadProjectConfig,
} from "..";
import { ProjectFileEntry } from "./types";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "out", "temp", "tmp"]);

function walk(root: string): ProjectFileEntry[] {
  const entries: ProjectFileEntry[] = [];
  function visit(dir: string) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (!IGNORED_DIRS.has(item.name)) visit(absolute);
        continue;
      }
      if (!item.isFile()) continue;
      const relative = path.relative(root, absolute).replace(/\\/g, "/");
      const ext = path.extname(item.name).toLowerCase();
      const supported = [".js", ".ts", ".mjs", ".cjs", ".jsx", ".tsx"].includes(ext);
      entries.push({
        path: relative,
        size: fs.statSync(absolute).size,
        supported,
        skippedReason: supported ? undefined : "Unsupported file type",
      });
    }
  }
  visit(root);
  return entries;
}

function serializeMap<T>(value: Map<string, T>): Record<string, T> {
  return Object.fromEntries(value);
}

export async function analyzeWorkspace(workspaceRoot: string): Promise<Record<string, unknown>> {
  const manifest = buildManifestForProject(workspaceRoot);
  const config = loadProjectConfig(workspaceRoot, manifest.diagnostics);
  const middleEnd = runMiddleEndPipeline(manifest, config);
  const fileEntries = walk(workspaceRoot);

  const parsedByPath = new Map(manifest.files.map((file) => [file.filePath, true]));
  const parseErrors = new Map(manifest.diagnostics.errors.map((error) => [error.filePath, error.error]));
  for (const entry of fileEntries) {
    if (!entry.supported) continue;
    entry.parsed = parsedByPath.has(entry.path);
    entry.parseError = parseErrors.get(entry.path);
  }

  const ast: Record<string, unknown> = {};
  for (const sourceFile of discoverSourceFiles(workspaceRoot)) {
    const relative = path.relative(workspaceRoot, sourceFile).replace(/\\/g, "/");
    try {
      ast[relative] = parseSourceCode(fs.readFileSync(sourceFile, "utf8"));
    } catch (error: any) {
      ast[relative] = {
        parseError: error?.message || String(error),
        loc: error?.loc,
      };
    }
  }

  const dominatorTrees = Array.from(middleEnd.dominatorTrees.entries()).map(([routeId, tree]) => ({
    routeId,
    rootId: tree.rootId,
    nodes: Array.from(tree.nodes.entries()).map(([nodeId, node]) => ({
      nodeId,
      dominators: Array.from(node.dominators),
      idom: node.idom,
      children: node.children,
    })),
  }));

  return {
    status: "completed",
    projectRoot: workspaceRoot,
    overview: {
      filesAnalyzed: manifest.diagnostics.analyzedFiles,
      discoveredFiles: manifest.diagnostics.discoveredFiles,
      routes: middleEnd.composedRoutes.length,
      middleware:
        middleEnd.composedRoutes.reduce(
          (sum, route) => sum + route.effectiveMiddlewares.length,
          0,
        ),
      cfgs: middleEnd.cfgs.length,
      dominatorTrees: middleEnd.dominatorTrees.size,
      violations: middleEnd.securityReport.violations.length,
      analysisStatus: manifest.diagnostics.status,
      securityStatus: middleEnd.securityReport.status,
      passed: middleEnd.securityReport.passed,
    },
    sourceLoading: {
      projectFiles: fileEntries,
      supportedFileTypes: [".js", ".ts", ".mjs", ".cjs", ".jsx", ".tsx"],
      ignoredDirectories: Array.from(IGNORED_DIRS),
      diagnostics: manifest.diagnostics,
    },
    ast,
    ir: manifest,
    routes: middleEnd.composedRoutes,
    moduleResolution: {
      rootApplications: middleEnd.resolution.rootApplications,
      standaloneRouters: middleEnd.resolution.standaloneRouters,
      routers: serializeMap(middleEnd.resolution.routers),
      routersByFile: serializeMap(middleEnd.resolution.routersByFile),
      unresolvedMounts: middleEnd.resolution.unresolvedMounts,
    },
    cfgs: middleEnd.cfgs,
    dominatorTrees,
    security: middleEnd.securityReport,
  };
}
