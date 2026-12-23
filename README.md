# ExpressFlow

ExpressFlow is a static analysis tool for Express.js applications. It parses JavaScript and TypeScript source files, composes cross-file routes, builds control-flow graphs (CFGs), computes dominator trees, and reports middleware-security issues before an application is deployed.

The project provides:

- A TypeScript CLI for local and CI/CD analysis
- A React web interface for uploading and inspecting projects
- An Express API for uploads, analysis jobs, source browsing, patches, and reanalysis
- Optional OpenAI-compatible LLM assistance

Uploaded projects are parsed and analyzed without executing application code.

## What ExpressFlow analyzes

ExpressFlow currently supports:

- JavaScript and TypeScript: `.js`, `.ts`, `.mjs`, `.cjs`, `.jsx`, and `.tsx`
- CommonJS `require()` and ES module `import` relationships
- `express()` applications and `express.Router()` declarations
- HTTP route registrations such as `app.get()`, `app.post()`, `router.put()`, and `router.delete()`
- `app.use()` and `router.use()` middleware
- Nested middleware arrays
- Inline and named middleware handlers
- Sub-router mounting and cumulative URL composition
- Optional `expressflow.config.json` route policy overrides

The analysis result includes project files, parsed ASTs, the intermediate representation (IR), composed routes, module resolution details, CFGs, dominator trees, and security findings.

## Security checks

| Rule | Finding |
|---|---|
| `RULE_1_AUTH_BEFORE_SENSITIVE` | A sensitive or destructive route is not dominated by an authentication guard. |
| `RULE_2_MISORDERED_SECURITY_GUARD` | Authentication or authorization appears after the route action handler. |
| `RULE_3_UNPROTECTED_ADMIN_MOUNT` | A route under an administrative path does not require a role or privilege check. |
| `RULE_4_MISSING_RATE_LIMIT` | A credential endpoint or public authentication entrypoint is missing a rate limiter. |

Findings are classified as `CRITICAL`, `HIGH`, `MEDIUM`, or `LOW` and include the source location, execution trace, formal invariant, and remediation guidance.

## Repository layout

```text
ExpressFlow/
├── src/
│   ├── index.ts                 # CLI entry point
│   ├── frontend/                # AST parsing, scope tracking, IR creation
│   ├── middleend/               # Module resolution, route composition, CFGs
│   │   ├── analysis/            # Route policies, dominators, security rules
│   │   ├── composer/
│   │   ├── cfg/
│   │   ├── resolver/
│   │   └── reporter/
│   ├── server/                  # REST API and upload/job management
│   └── shared/                  # IR types and configuration validation
├── web/src/                     # React interface
├── test/
│   ├── fixtures/                # CLI and server test projects
│   ├── frontend.test.ts
│   ├── middleend.test.ts
│   ├── security.test.ts
│   ├── run-test.js
│   └── server.test.js
├── render.yaml
├── .env.example
├── WEB_DEPLOYMENT.md
└── package.json
```

## Prerequisites

- Node.js 22 or later
- npm

## Install

```powershell
git clone https://github.com/krishnagupta7884/ExpressFlow.git
cd ExpressFlow
npm ci
```

## CLI usage

Build the TypeScript CLI:

```powershell
npm run build
```

Analyze a project:

```powershell
npm start -- <project-directory>
# or
node dist/index.js <project-directory>
```

Useful flags:

```powershell
# Print ASCII CFGs
node dist/index.js ./test/fixtures/vulnerable-app --cfg

# Print Graphviz DOT output
node dist/index.js ./test/fixtures/vulnerable-app --dot

# Print the full JSON result
node dist/index.js ./test/fixtures/vulnerable-app --json

# Exit non-zero when security findings fail the audit
node dist/index.js ./test/fixtures/vulnerable-app --strict

# Write the intermediate manifest to a file
node dist/index.js ./test/fixtures/vulnerable-app manifest.json
```

Incomplete analysis and strict-mode failures produce a non-zero exit code. `--strict` returns a failure when the security report does not pass.

## Web application

Run the API and web interface in separate terminals:

```powershell
npm run dev:server
npm run dev:web
```

- API: `http://localhost:3001`
- Web interface: `http://localhost:5173`

You can upload either a ZIP file or a project directory. The interface can restore the active job and analysis section after a browser refresh while the backend workspace is still available.

The web interface includes sections for:

- Project overview and source files
- Parsed AST and intermediate IR
- Composed routes and middleware
- Module resolution
- CFG and dominator-tree views
- Security findings
- LLM explanation, optimization, patch generation, and patch accept/reject workflows

### Upload limits

Uploads are subject to these limits:

- ZIP projects: 50 MB total
- Directory projects: 50 MB total
- Individual files: 50 MB
- Directory uploads: 5,000 files

Dependency and build directories are excluded, including `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`, and `out`.

## Optional route policy

Add an `expressflow.config.json` file to the root of a project to refine route classification.

Supported top-level fields are:

- `publicRoutes`: route specifiers that do not require authentication
- `authEntrypoints`: credential routes that require rate limiting
- `policies`: ordered rules for public, authentication, rate-limit, and role requirements

Example:

```json
{
  "publicRoutes": [
    "POST /api/custom-signup",
    "POST /api/custom-login"
  ],
  "authEntrypoints": [
    "POST /api/custom-login"
  ]
}
```

Route specifiers use `"METHOD /path"` syntax. Public and auth-entrypoint lists accept strings such as `"/health"` or `"POST /api/login"`. Invalid configuration schemas mark analysis as incomplete rather than silently bypassing validation.

## Environment variables

Copy the example configuration:

```powershell
Copy-Item .env.example .env
```

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | API listening port |
| `CORS_ORIGIN` | `http://localhost:5173` | Production frontend origin |
| `EXPRESSFLOW_LLM_API_KEY` | unset | Optional OpenAI-compatible provider API key |
| `EXPRESSFLOW_LLM_ENDPOINT` | `https://api.groq.com/openai/v1/chat/completions` | Chat-completions endpoint |
| `EXPRESSFLOW_LLM_MODEL` | `openai/gpt-oss-20b` | Provider model |
| `VITE_API_URL` | localhost API in development | Frontend API base URL |

Static analysis and uploaded-project analysis work without LLM configuration. LLM-generated explanations and patches are marked as unverified. Generated patches must pass source parsing and are not applied until the user accepts them.

## Deploy to Render

The repository includes a Render Blueprint for a native Node.js web service.
Push the repository to GitHub, then in Render choose **New → Blueprint** and
select the repository. Render will build the API and web interface and start
the combined service. The deployment uses the Render-provided `PORT` and checks
`/api/health`.

The LLM integration is optional. To enable it, add `EXPRESSFLOW_LLM_API_KEY`
in the Render service's environment settings. Uploaded workspaces and job state
are temporary; a service restart clears active analyses.

## Tests

Run the core frontend, middle-end, CFG, and security test suite:

```powershell
npm test
```

Run the server integration suite:

```powershell
npm run test:server
```

Build both the backend and web application:

```powershell
npm run build
npm run build:web
```

## Architecture

1. **Frontend**
   - Discover source files and parse them with Babel
   - Track Express application and router declarations
   - Extract routes, mounts, middleware chains, exports, and imports
   - Serialize the discovered project as a shared IR manifest

2. **Middle-end**
   - Resolve CommonJS and ES module relationships
   - Compose cumulative router prefixes and route middleware
   - Build directed CFG nodes and edges
   - Compute immediate dominators and each node's dominator set

3. **Security verifier**
   - Apply built-in and project-specific route policy
   - Verify authentication, authorization, ordering, and rate-limit invariants
   - Return source-linked findings with formal conditions and remediation

4. **Presentation**
   - Render CLI reports, ASCII/DOT/Mermaid graph views, and web analysis views
   - Provide optional LLM-generated explanations and proposed patches

## Deployment notes

- ExpressFlow uses in-memory jobs and patch state.
- Upload workspaces are cleaned every five minutes and expire after 30 minutes.
- A restart removes active jobs and patches.
- Uploaded projects are never executed.
- Horizontal scaling requires a shared upload store and durable job queue.
- Use HTTPS and set `CORS_ORIGIN` to the public frontend origin in production.

See [WEB_DEPLOYMENT.md](./WEB_DEPLOYMENT.md) for the deployment guide.

## Team

| Register Number | Name | Area |
|---|---|---|
| 24BCE0732 | Krishna | Frontend AST pipeline, source tracking, manifest IR |
| 24BCE2584 | Aaditya Jaiswal | Module resolution, CFG engine, dominator analysis, security verification |

## Course

- Course: BCSE307P - Compiler Design Lab
- Institution: Vellore Institute of Technology (VIT)
