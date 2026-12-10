import type { Request, Response, NextFunction } from 'express';
import { db } from '../services/firestore.service.js';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Hosting rewrites /share/boards/:id here (only that path — normal /boards/:id stays static).
 * Returns a tiny page with the board's name in og:title for link previews (WhatsApp, Slack…),
 * which sends real browsers straight on to the normal board page. Only the name is exposed,
 * and only when the board's "show name in link previews" setting is on.
 */
export const boardLinkPreview = async (req: Request, res: Response, next: NextFunction) => {
  if (req.originalUrl.startsWith('/api/') || req.method !== 'GET') return next();
  const m = req.path.match(/^\/share\/boards\/([A-Za-z0-9_-]+)\/?$/);
  if (!m) return next();
  const target = `/boards/${m[1]}`;
  let name = '';
  try {
    const snap = await db.collectionGroup('boards').where('id', '==', m[1]).limit(1).get();
    const b = snap.docs[0]?.data();
    if (b?.showNameInLinkPreview === true) name = (b.name as string | undefined) ?? '';
  } catch { /* generic title */ }
  const title = name ? `${name} | Boards by Logyx` : 'Boards by Logyx';
  res.set('Cache-Control', 'public, max-age=60, s-maxage=300').type('html').send(
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<title>${esc(title)}</title>` +
    `<meta property="og:title" content="${esc(name || 'Boards by Logyx')}">` +
    `<meta property="og:site_name" content="Boards by Logyx">` +
    `<meta name="robots" content="noindex">` +
    `<meta http-equiv="refresh" content="0;url=${target}">` +
    `<script>location.replace(${JSON.stringify(target)})</script>` +
    `</head><body><a href="${target}">Open board</a></body></html>`,
  );
};
