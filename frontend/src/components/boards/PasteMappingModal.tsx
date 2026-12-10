import React, { useMemo, useState } from 'react';
import ReactDOM from 'react-dom';
import { FiX, FiLoader } from 'react-icons/fi';
import { useQueryClient } from '@tanstack/react-query';
import { ColumnType } from '../../types';
import type { Column } from '../../types';
import { createItem } from '../../services/workManagementService';

interface Props {
  rows: string[][];
  columns: Column[];
  groupName: string;
  workspaceId: string;
  boardId: string;
  groupId: string;
  onClose: () => void;
  onDone: () => void;
}

const NAME = '__name__';
const SKIP = '__skip__';

const SUPPORTED = new Set<ColumnType>([
  ColumnType.TEXT, ColumnType.NUMBER, ColumnType.DATE, ColumnType.EMAIL,
  ColumnType.PHONE, ColumnType.LOCATION,
]);

/** dd/mm/yyyy[ hh:mm] (or ISO) → ISO string; null when unparseable. */
function parseDate(raw: string): string | null {
  const m = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2}))?$/);
  const d = m
    ? new Date(+m[3], +m[2] - 1, +m[1], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0)
    : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function convert(col: Column, raw: string): unknown {
  if (col.type === ColumnType.NUMBER) {
    const n = Number(raw.replace(/,/g, ''));
    return Number.isNaN(n) ? null : n;
  }
  if (col.type === ColumnType.DATE) return parseDate(raw);
  return raw;
}

const PasteMappingModal: React.FC<Props> = ({
  rows, columns, groupName, workspaceId, boardId, groupId, onClose, onDone,
}) => {
  const qc = useQueryClient();
  const targets = useMemo(() => columns.filter((c) => SUPPORTED.has(c.type)), [columns]);
  const width = rows[0].length;

  const [hasHeader, setHasHeader] = useState(false);
  const [mapping, setMapping] = useState<string[]>(() => {
    const order = [NAME, ...targets.map((c) => c.id)];
    return Array.from({ length: width }, (_, i) => {
      const vals = rows.map((r) => r[i]);
      // A column holding one repeated value (e.g. a "Delete" action label) is not data.
      if (rows.length > 1 && vals.every((v) => v === vals[0])) return SKIP;
      return order[i] ?? SKIP;
    });
  });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const nameIdx = mapping.indexOf(NAME);
  const dupes = mapping.filter((m) => m !== SKIP).length !== new Set(mapping.filter((m) => m !== SKIP)).size;

  const setMap = (i: number, v: string) => setMapping((prev) => prev.map((p, j) => (j === i ? v : p)));

  const handleImport = async () => {
    setBusy(true);
    setError('');
    let done = 0;
    try {
      for (const row of dataRows) {
        const name = nameIdx >= 0 ? row[nameIdx] : '';
        const values: Record<string, unknown> = {};
        mapping.forEach((m, i) => {
          if (m === SKIP || m === NAME || !row[i]) return;
          const col = targets.find((c) => c.id === m);
          if (!col) return;
          const v = convert(col, row[i]);
          if (v !== null) values[col.id] = v;
        });
        await createItem({
          name: name || 'Untitled', workspaceId, boardId, groupId,
          ...(Object.keys(values).length ? { values } : {}),
        });
        done += 1;
        setProgress(done);
      }
      await qc.invalidateQueries({ queryKey: ['items'] });
      onDone();
    } catch (e) {
      await qc.invalidateQueries({ queryKey: ['items'] });
      setError(`Imported ${done} of ${dataRows.length} rows, then failed: ${e instanceof Error ? e.message : 'unknown error'}`);
      setBusy(false);
    }
  };

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[10400] flex items-center justify-center bg-black/40 p-4"
      role="dialog" aria-modal="true" aria-labelledby="paste-map-title">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <h2 id="paste-map-title" className="text-sm font-semibold text-gray-900">
            Paste {dataRows.length} rows into &quot;{groupName}&quot;
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close paste dialog"
            className="text-gray-400 hover:text-gray-600"><FiX size={16} aria-hidden="true" /></button>
        </div>

        <div className="px-5 py-4 overflow-y-auto flex-1">
          <p className="text-xs text-gray-500 mb-3">
            Choose which group column each pasted column goes into. The sample is the first pasted row.
          </p>
          <label className="flex items-center gap-2 text-xs text-gray-700 mb-3">
            <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)}
              aria-label="First row is a header, skip it" />
            First row is a header (skip it)
          </label>
          <div className="flex flex-col gap-2" role="list">
            {mapping.map((m, i) => (
              <div key={i} role="listitem" className="flex items-center gap-3">
                <div className="flex-1 min-w-0 px-2 py-1.5 text-sm bg-gray-50 border border-gray-200 rounded truncate"
                  dir="auto" title={rows[0][i]}>
                  {rows[0][i] || <span className="text-gray-300">(empty)</span>}
                </div>
                <span aria-hidden="true" className="text-gray-400">→</span>
                <select value={m} onChange={(e) => setMap(i, e.target.value)} disabled={busy}
                  aria-label={`Destination for pasted column ${i + 1}`}
                  className="w-48 px-2 py-1.5 text-sm border border-gray-300 rounded">
                  <option value={SKIP}>— Skip this column —</option>
                  <option value={NAME}>Item name</option>
                  {targets.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            ))}
          </div>
          {nameIdx < 0 && <p className="mt-3 text-xs text-amber-600">No column mapped to Item name — items will be titled &quot;Untitled&quot;.</p>}
          {dupes && <p className="mt-3 text-xs text-red-600">Each destination can be used only once.</p>}
          {error && <p role="alert" className="mt-3 text-xs text-red-600">{error}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-200">
          <button type="button" onClick={onClose} disabled={busy}
            className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button type="button" onClick={() => void handleImport()} disabled={busy || dupes || !dataRows.length}
            aria-label="Import pasted rows"
            className="flex items-center gap-2 px-4 py-1.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60">
            {busy && <FiLoader className="animate-spin" size={13} aria-hidden="true" />}
            {busy ? `Importing ${progress}/${dataRows.length}` : `Import ${dataRows.length} rows`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default PasteMappingModal;
