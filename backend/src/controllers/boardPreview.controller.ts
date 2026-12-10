import type { Request, Response, NextFunction } from 'express';
import { db } from '../db/collections.js';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let shellCache: { html: string; at: number; host: string } | null = null;

async function getShell(host: string): Promise<string> {
  if (shellCache && shellCache.host === host && Date.now() - shellCache.at < 60_000) return shellCache.html;
  const res = await fetch(`https://${host}/index.html`);
  if (!res.ok) throw new Error(`index.html ${res.status}`);
  const html = await res.text();
  shellCache = { html, at: Date.now(), host };
  return html;
}

/**
 * Hosting rewrites /boards/** here (non-/api paths only). Serves the SPA shell with the board's
 * name in <title>/og:title so link previews (WhatsApp, Slack…) show it. Only the name is exposed.
 */
export const boardLinkPreview = async (req: Request, res: Response, next: NextFunction) => {
  if (req.originalUrl.startsWith('/api/') || req.method !== 'GET') return next();
  const m = req.path.match(/^\/boards\/([A-Za-z0-9_-]+)\/?$/);
  if (!m) return next();
  try {
    const shell = await getShell(req.hostname);
    let name = '';
    try {
      const snap = await db.collectionGroup('boards').where('id', '==', m[1]).limit(1).get();
      const b = snap.docs[0]?.data();
      if (b?.showNameInLinkPreview === true) name = (b.name as string | undefined) ?? '';
    } catch { /* fall back to the generic title */ }
    let html = shell;
    if (name) {
      const t = esc(`${name} | Boards by Logyx`);
      html = html.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>\n    <meta property="og:title" content="${esc(name)}" />\n    <meta property="og:site_name" content="Boards by Logyx" />`);
    }
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  } catch {
    next();
  }
};
