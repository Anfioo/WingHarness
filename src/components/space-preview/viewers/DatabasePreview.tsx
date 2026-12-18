import { usePreviewLoading } from './PreviewLoading';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import PreviewToolbar from './PreviewToolbar';
import { CompactSelect } from '@/components/compact-select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TextAppearanceControls } from './TextAppearance';
import type { PreviewFile } from '@/lib/space-preview/bridge';
import { readBytes, readFullBytes } from '@/lib/space-preview/bridge';
import {
  isSqliteDatabase,
  type DatabasePage,
  type DatabaseTable,
} from '@/lib/space-preview/engine/database';
import { useAppTranslation } from '@/hooks/use-app-translation';
import { errorText } from './errors';

// Split a CREATE TABLE body on top-level commas, ignoring nested parentheses
// and quoted strings or identifiers.
function splitTopLevel(source: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) {
        if (source[index + 1] === quote) index += 1;
        else quote = '';
      }
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
    } else if (character === '(') {
      depth += 1;
    } else if (character === ')') {
      depth = Math.max(0, depth - 1);
    } else if (character === ',' && depth === 0) {
      parts.push(source.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

// Only columns whose declared type is clearly numeric are right-aligned. Views
// and unreadable schemas return an empty set, so their text stays left-aligned.
function numericColumns(schema: string, columns: string[]): Set<string> {
  const result = new Set<string>();
  const match =
    /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`[^`]+`|"[^"]+"|\[[^\]]+\]|[^\s(]+)\s*\(([\s\S]*)\)\s*(?:WITHOUT\s+ROWID)?\s*;?\s*$/i.exec(
      schema,
    );
  if (!match) return result;
  const known = new Set(columns.map((column) => column.toLowerCase()));
  for (const part of splitTopLevel(match[1])) {
    const declaration = part.trim();
    if (
      !declaration ||
      /^(?:constraint|primary\s+key|unique|check|foreign\s+key)\b/i.test(declaration)
    )
      continue;
    const parsed = /^(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))\s+([\s\S]+)$/.exec(
      declaration,
    );
    if (!parsed) continue;
    const name = (
      parsed[1]?.replace(/""/g, '"') ??
      parsed[2] ??
      parsed[3] ??
      parsed[4] ??
      ''
    ).toLowerCase();
    if (!known.has(name)) continue;
    const type = parsed[5].replace(/\([^)]*\)/g, ' ').toUpperCase();
    if (
      /\b(?:TINY|SMALL|MEDIUM|BIG)?INT(?:EGER|2|8)?\b/.test(type) ||
      /\b(?:REAL|FLOA|DOUB|NUM|DEC)\w*\b/.test(type)
    ) {
      result.add(name);
    }
  }
  return result;
}

export default function DatabasePreview({ file }: { file: PreviewFile }) {
  const { t } = useAppTranslation();
  const [tables, setTables] = useState<DatabaseTable[]>([]);
  const [table, setTable] = useState('');
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<DatabasePage>();
  const [schema, setSchema] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [narrow, setNarrow] = useState(false);
  const [activeCell, setActiveCell] = useState<{ row: number; col: number } | null>(null);
  const [inspectCell, setInspectCell] = useState<{ column: string; value: string } | null>(null);
  const [copied, setCopied] = useState(false);
  usePreviewLoading(
    loading && !error,
    t('spacePreview.viewer.queryingDatabase', { defaultValue: 'Querying the database' }),
  );
  const worker = useRef<Worker | null>(null);
  const sequence = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const instance = new Worker(new URL('./database.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.current = instance;
    instance.onmessage = (event) => {
      if (controller.signal.aborted || event.data.id !== sequence.current) return;
      setLoading(false);
      if (event.data.error) {
        setError(event.data.error);
        return;
      }
      if (event.data.tables) {
        setTables(event.data.tables);
        setTable(event.data.tables[0]?.name ?? '');
      } else setResult(event.data.result);
    };
    instance.onerror = () => {
      setError(
        t('spacePreview.viewer.databaseParseFailed', {
          defaultValue:
            'The database could not be parsed; the file may be damaged or encrypted.',
        }),
      );
      setLoading(false);
    };
    void readBytes(file, 16)
      .then((header) => {
        controller.signal.throwIfAborted();
        if (!isSqliteDatabase(header))
          throw new Error(
            t('spacePreview.viewer.databaseNotSqlite', {
              defaultValue:
                'The file header is not standard SQLite. A .db file may also be an application cache or an encrypted database, so its tables and records cannot be read here. Check the file information, or open it with the app that created it.',
            }),
          );
        return readFullBytes(file, controller.signal);
      })
      .then((bytes) => {
        if (!controller.signal.aborted)
          instance.postMessage({ id: ++sequence.current, bytes }, [bytes.buffer]);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(errorText(e));
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      instance.terminate();
      worker.current = null;
    };
  }, [file, t]);
  useEffect(() => {
    if (!table || !worker.current) return;
    setLoading(true);
    setError('');
    setResult(undefined);
    worker.current.postMessage({ id: ++sequence.current, table, page });
  }, [table, page]);
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const update = (width: number) => setNarrow(width > 0 && width < 620);
    update(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setActiveCell(null);
    setInspectCell(null);
    setCopied(false);
  }, [table, page]);

  const numeric = useMemo(
    () => (result ? numericColumns(result.schema, result.columns) : new Set<string>()),
    [result],
  );

  if (error)
    return (
      <div className="preview-message" role="alert">
        <h3>
          {t('spacePreview.viewer.databaseUnavailable', {
            defaultValue: 'The database contents cannot be previewed',
          })}
        </h3>
        <p>{error}</p>
      </div>
    );

  const tableTypeLabel = (item: DatabaseTable) =>
    item.type === 'view'
      ? t('spacePreview.viewer.viewType', { defaultValue: 'view' })
      : t('spacePreview.viewer.tableType', { defaultValue: 'table' });

  const openCell = (row: number, col: number, target: HTMLElement) => {
    if (!result) return;
    returnFocus.current = target;
    setCopied(false);
    setInspectCell({
      column: result.columns[col] ?? '',
      value: result.rows[row]?.[col] ?? '',
    });
  };

  const closeInspector = () => {
    setInspectCell(null);
    setCopied(false);
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target && document.contains(target)) {
      requestAnimationFrame(() => target.focus());
    }
  };

  const focusCell = (row: number, col: number) => {
    setActiveCell({ row, col });
    gridRef.current
      ?.querySelector<HTMLElement>(`td[data-cell="${row}:${col}"]`)
      ?.focus();
  };

  const moveCell = (rowDelta: number, colDelta: number) => {
    if (!result) return;
    const rows = result.rows.length;
    const cols = result.columns.length;
    if (rows === 0 || cols === 0) return;
    const base = activeCell ?? { row: 0, col: 0 };
    const row = Math.max(0, Math.min(rows - 1, base.row + rowDelta));
    const col = Math.max(0, Math.min(cols - 1, base.col + colDelta));
    if (row === base.row && col === base.col) return;
    focusCell(row, col);
  };

  const onCellKeyDown = (
    event: ReactKeyboardEvent<HTMLTableCellElement>,
    row: number,
    col: number,
  ) => {
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault();
        event.stopPropagation();
        moveCell(-1, 0);
        return;
      case 'ArrowDown':
        event.preventDefault();
        event.stopPropagation();
        moveCell(1, 0);
        return;
      case 'ArrowLeft':
        event.preventDefault();
        event.stopPropagation();
        moveCell(0, -1);
        return;
      case 'ArrowRight':
        event.preventDefault();
        event.stopPropagation();
        moveCell(0, 1);
        return;
      case 'Enter':
      case ' ':
      case 'F2':
        event.preventDefault();
        event.stopPropagation();
        openCell(row, col, event.currentTarget);
        return;
    }
  };

  const copyCellValue = () => {
    if (inspectCell === null) return;
    void navigator.clipboard.writeText(inspectCell.value).then(
      () => setCopied(true),
      (copyError: unknown) => console.error('Failed to copy the cell value:', copyError),
    );
  };

  return (
    <div ref={rootRef} className="database-preview">
      <TextAppearanceControls />
      <PreviewToolbar className="content-toolbar">
        {tables.length > 0 && (
          <div className={narrow ? 'database-table-select' : 'database-table-select hidden'}>
            <CompactSelect
              ariaLabel={t('spacePreview.viewer.tablePicker', {
                defaultValue: 'Choose a table or view',
              })}
              title={t('spacePreview.viewer.tablesAndViews', {
                defaultValue: 'Tables and views',
              })}
              value={table}
              onChange={(value) => {
                setTable(value);
                setPage(0);
              }}
              options={tables.map((item) => ({
                value: item.name,
                label: `${item.name} · ${tableTypeLabel(item)}`,
              }))}
            />
          </div>
        )}
        <span className="tabular-nums">
          {t('spacePreview.viewer.databaseRecords', {
            defaultValue: 'SQLite · read-only · {{total}} records',
            total: result?.count.toLocaleString() ?? '…',
          })}
        </span>
        <button onClick={() => setSchema((value) => !value)}>
          {schema
            ? t('spacePreview.viewer.viewRecords', { defaultValue: 'View records' })
            : t('spacePreview.viewer.viewSchema', { defaultValue: 'View the table schema' })}
        </button>
        <button disabled={loading || !page} onClick={() => setPage((value) => value - 1)}>
          {t('spacePreview.viewer.previousPage', { defaultValue: 'Previous page' })}
        </button>
        <span className="tabular-nums">
          {page + 1} / {Math.max(1, Math.ceil((result?.count ?? 0) / 200))}
        </span>
        <button
          disabled={loading || !result || (page + 1) * 200 >= result.count}
          onClick={() => setPage((value) => value + 1)}
        >
          {t('spacePreview.viewer.nextPage', { defaultValue: 'Next page' })}
        </button>
      </PreviewToolbar>
      <aside
        className={narrow ? 'hidden' : 'database-tables'}
        aria-label={t('spacePreview.viewer.databaseTables', { defaultValue: 'Database tables' })}
      >
        <h2>{t('spacePreview.viewer.tablesAndViews', { defaultValue: 'Tables and views' })}</h2>
        {tables.map((item) => (
          <button
            key={item.name}
            aria-pressed={item.name === table}
            className={item.name === table ? 'active' : ''}
            onClick={() => {
              setTable(item.name);
              setPage(0);
            }}
          >
            {item.name}
            <small>{tableTypeLabel(item)}</small>
          </button>
        ))}
      </aside>
      <div className="database-content">
        {loading ? (
          <div className="preview-message" role="status">
            <span className="spinner" />
            {t('spacePreview.viewer.readingDatabase', { defaultValue: 'Reading the database…' })}
          </div>
        ) : !table ? (
          <div className="preview-message">
            {t('spacePreview.viewer.databaseNoTables', {
              defaultValue: 'The database has no tables.',
            })}
          </div>
        ) : schema ? (
          <pre className="database-schema">{result?.schema}</pre>
        ) : (
          result && (
            <table ref={gridRef} className="database-grid" aria-label={table}>
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      title={column}
                      className={numeric.has(column.toLowerCase()) ? 'numeric' : undefined}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((value, j) => {
                      const isActive = activeCell
                        ? activeCell.row === i && activeCell.col === j
                        : i === 0 && j === 0;
                      const column = result.columns[j] ?? '';
                      return (
                        <td
                          key={j}
                          data-cell={`${i}:${j}`}
                          tabIndex={isActive ? 0 : -1}
                          title={value}
                          className={
                            numeric.has(column.toLowerCase()) ? 'numeric' : undefined
                          }
                          onFocus={() => setActiveCell({ row: i, col: j })}
                          onClick={(event) => {
                            setActiveCell({ row: i, col: j });
                            event.currentTarget.focus();
                          }}
                          onDoubleClick={(event) => openCell(i, j, event.currentTarget)}
                          onKeyDown={(event) => onCellKeyDown(event, i, j)}
                        >
                          {value}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
      <Dialog
        open={inspectCell !== null}
        onOpenChange={(open) => {
          if (!open) closeInspector();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t('spacePreview.viewer.cellValue', { defaultValue: 'Cell value' })}
            </DialogTitle>
            <DialogDescription>
              {t('spacePreview.viewer.columnLabel', {
                defaultValue: 'Column: {{column}}',
                column: inspectCell?.column ?? '',
              })}
            </DialogDescription>
          </DialogHeader>
          <pre className="bg-muted text-foreground border-border max-h-[50vh] overflow-auto rounded-md border px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap select-text">
            {inspectCell?.value}
          </pre>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={copyCellValue}>
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copied
                ? t('spacePreview.viewer.copied', { defaultValue: 'Copied' })
                : t('spacePreview.viewer.copyCellValue', { defaultValue: 'Copy value' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
