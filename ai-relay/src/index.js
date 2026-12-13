// dokumenti-ai entry module. The logic is in core.js; this file exports only
// the handler (the Workers runtime rejects other named exports here).
import { handler } from './core.js';

export default handler;
