# ExpressFlow Web Deployment

## Local development

Run the API and frontend in separate terminals:

```powershell
npm run dev:server
npm run dev:web
```

The API listens on port `3001` and the Vite frontend on port `5173`. Local
development uses temporary filesystem workspaces and in-memory job state.

## Vercel deployment

The root `vercel.json` configures a static Vite frontend, serverless API
functions, an analysis queue consumer, and daily cleanup. Import the GitHub
repository into Vercel and deploy with the detected settings:

- Install command: `npm ci`
- Build command: `npm run build && npm run build:web`
- Output directory: `web/dist`

Connect these Vercel services to the project:

1. **Neon Postgres**: provide `DATABASE_URL`.
2. **Private Vercel Blob**: provide `BLOB_READ_WRITE_TOKEN`. Uploads go directly
   from the browser to Blob storage, bypassing the Vercel Function request-size
   limit.
3. **Vercel Queues**: enable Queues for the project. The
   `expressflow-analysis` topic and its consumer are configured in
   `vercel.json`.

Add a strong random `CRON_SECRET` to the Vercel environment settings to protect
the scheduled cleanup endpoint. Add `EXPRESSFLOW_LLM_API_KEY` to enable the
optional LLM assistant. The LLM endpoint and model can be overridden with
`EXPRESSFLOW_LLM_ENDPOINT` and `EXPRESSFLOW_LLM_MODEL`.

The API and frontend use the same origin, so `VITE_API_URL` and `CORS_ORIGIN`
are not needed for this deployment. Vercel provides the Queue credentials to
the functions.

## Storage and runtime behavior

Uploaded archives are stored in a private Blob store. Job metadata, analysis
results, and patches are stored in Neon Postgres. Analysis runs through a
Vercel Queue consumer and can be retried after a failed invocation.

Analysis sessions expire after 30 minutes. Expired jobs are no longer
accessible; a scheduled daily cleanup removes their database records and
uploaded archives. Vercel Functions have a maximum execution time, so unusually
large projects may need to be split into smaller uploads.

Directory uploads preserve relative paths and skip dependency/build folders
such as `node_modules`, `.git`, `dist`, and `coverage`. The directory upload
limit is 50 MB total and 5,000 files. Uploaded projects are never executed.

The browser remembers the active analysis ID and workspace tab so refreshing
the page restores results while the 30-minute job session remains available.
Use **Switch project** to upload another ZIP or directory without discarding
the current workspace unless the new upload succeeds.
