// Local dev server: serves web/ and runs the Worker in Node.
//   node dev/serve.mjs            → real upstream APIs (needs network; set ANTHROPIC_API_KEY for LLM extraction)
//   node dev/serve.mjs --replay   → offline: upstreams replaced by the eval-set replay (no network)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeReplayFetch, corpusFromEval } from '../eval/replay.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 8787);

if (process.argv.includes('--replay')) {
  const rows = fs.readFileSync(path.join(root, 'dataset', 'refs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  globalThis.fetch = makeReplayFetch(corpusFromEval(rows));
}
const mem = new Map();
globalThis.caches = {
  default: {
    match: async (r) => (mem.has(r.url) ? new Response(mem.get(r.url)) : undefined),
    put: async (r, res) => { mem.set(r.url, await res.text()); },
  },
};
const { default: worker } = await import('../worker/index.js');
const env = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, CROSSREF_MAILTO: process.env.REFCHECK_MAILTO };

http
  .createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const r = await worker.fetch(
        new Request(`http://localhost${req.url}`, { method: req.method, headers: { 'content-type': 'application/json', 'cf-connecting-ip': req.socket.remoteAddress }, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined }),
        env,
        { waitUntil: () => {} },
      );
      res.writeHead(r.status, Object.fromEntries(r.headers));
      for await (const c of r.body) res.write(c);
      return res.end();
    }
    const f = path.join(root, 'web', req.url === '/' ? 'index.html' : req.url.split('?')[0]);
    if (!f.startsWith(path.join(root, 'web')) || !fs.existsSync(f)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  })
  .listen(port, () => console.log(`RefCheck dev on http://localhost:${port}${process.argv.includes('--replay') ? ' (replay)' : ''}`));
