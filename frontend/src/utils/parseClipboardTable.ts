/**
 * Extracts a table (rows × cells) from a paste event. Prefers an HTML <table>, falls back to
 * tab-separated text. Returns null unless it is really tabular (≥2 columns or ≥2 rows).
 */
export function parseClipboardTable(data: DataTransfer | null): string[][] | null {
  if (!data) return null;
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  let rows: string[][] = [];

  const html = data.getData('text/html');
  if (html && /<tr[\s>]/i.test(html)) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('tr').forEach((tr) => {
      const cells = Array.from(tr.children).filter((c) => /^(td|th)$/i.test(c.tagName));
      if (cells.length) rows.push(cells.map((c) => clean(c.textContent ?? '')));
    });
  }
  if (!rows.length) {
    const text = data.getData('text/plain');
    if (!text || !/[\t\n]/.test(text.trim())) return null;
    rows = text.replace(/\r/g, '').split('\n').map((l) => l.split('\t').map(clean));
    // Drop stray single-cell lines (e.g. a lone action label under each row) when most rows are multi-cell.
    const multi = rows.filter((r) => r.length > 1).length;
    if (multi > 0 && multi >= rows.length / 3) rows = rows.filter((r) => r.length > 1);
  }
  rows = rows.filter((r) => r.some((c) => c !== ''));
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (rows.length === 0 || (rows.length < 2 && width < 2)) return null;
  return rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
}
