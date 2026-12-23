# ExpressFlow Web Deployment

## Local development

Run the API and frontend in separate terminals:

```powershell
npm run dev:server
npm run dev:web
```

The API listens on port `3001` and the Vite frontend on port `5173`.

Set `VITE_API_URL` if the frontend is served from a host different from the API.
In development, the API allows the Vite origins `localhost:5173` and
`127.0.0.1:5173` even when `CORS_ORIGIN` is set for the production origin.

Directory uploads preserve relative paths and skip dependency/build folders
such as `node_modules`, `.git`, `dist` and `coverage`. The directory upload limit
is 50 MB total and 5,000 files.

## Environment variables

- `PORT`: backend listening port (default `3001`)
- `CORS_ORIGIN`: allowed frontend origin (default `http://localhost:5173`)
- `EXPRESSFLOW_LLM_API_KEY`: optional LLM provider API key
- `EXPRESSFLOW_LLM_ENDPOINT`: optional OpenAI-compatible chat-completions endpoint
- `EXPRESSFLOW_LLM_MODEL`: optional provider model name

Static analysis and ZIP uploads do not require LLM configuration.
The example configuration uses Groq's `openai/gpt-oss-20b` model. Check the
provider's current model list and plan access if choosing another model.

## Hosting guidance

The repository's `render.yaml` configures a single native Node.js web service.
In Render, create a Blueprint from the GitHub repository; it installs
dependencies, builds the API and frontend, and starts the API server. The
server serves the frontend from the same origin, so no separate frontend
service or `VITE_API_URL` is needed.

Set optional LLM environment variables in the Render service settings. Render
provides `PORT` automatically. Upload workspaces use temporary storage and
expire after 30 minutes; jobs and patches are kept in memory, so an instance
restart removes active sessions.

If you later host the frontend separately, set `CORS_ORIGIN` to its public
origin and configure `VITE_API_URL` when building the frontend. A shared upload
store and durable job queue are required before horizontal scaling.

Uploaded projects are never executed.

The browser remembers the active analysis ID and workspace tab so refreshing the
page restores results while the backend process and temporary job are still
available. Use **Switch project** to upload another ZIP or directory without
discarding the current workspace unless the new upload succeeds.
