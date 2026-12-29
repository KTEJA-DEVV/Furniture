// Vercel serverless entry point: every /api/*, /healthz and /uploads/* request is rewritten here (see vercel.json).
import { requestListener } from '../server/index.js';

export default requestListener;
