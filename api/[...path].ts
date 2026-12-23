import { createServerApp } from "../src/server/app";
import { VercelJobStore } from "../src/server/vercelJobStore";

const app = createServerApp(new VercelJobStore(), { serveStatic: false });

export default app;
