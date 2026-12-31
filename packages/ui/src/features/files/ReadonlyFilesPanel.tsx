import { useEffect, useState, type FormEvent } from 'react';
import { FileText, Folder, Search } from 'lucide-react';
import type {
  FileContentResponse,
  FileSearchMatch,
  WorkspaceFileEntry,
} from '@zen-agent/workbench-sdk';
import { UntrustedBlock } from '../../security/UntrustedBlock.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export function ReadonlyFilesPanel() {
  const client = useWorkbenchStore((s) => s.client);
  const sessionId = useWorkbenchStore((s) => s.activeSessionId);

  const [currentPath, setCurrentPath] = useState('.');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileContentResponse | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<FileSearchMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrentPath('.');
    setSelectedFile(null);
    setSearchMatches(null);
    setError(null);
  }, [sessionId]);

  useEffect(() => {
    if (!client || !sessionId) return;
    let cancelled = false;
    setError(null);
    void client
      .listSessionFiles(sessionId, { path: currentPath, depth: 2, limit: 200 })
      .then((res) => {
        if (!cancelled) setEntries(res.entries);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to list files');
      });
    return () => {
      cancelled = true;
    };
  }, [client, sessionId, currentPath]);

  const openFile = async (path: string, offsetBytes = 0) => {
    if (!client || !sessionId) return;
    setError(null);
    try {
      const content = await client.readSessionFileContent(sessionId, {
        path,
        offset_bytes: offsetBytes,
        limit_bytes: 16_384,
      });
      setSelectedFile(content);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const runSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || !sessionId || !searchQuery.trim()) return;
    setError(null);
    try {
      const res = await client.searchSessionFiles(sessionId, { q: searchQuery.trim(), limit: 50 });
      setSearchMatches(res.matches);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    }
  };

  if (!sessionId) {
    return <p className="p-3 text-xs text-slate-400">Select a session to browse workspace files.</p>;
  }

  return (
    <div data-testid="readonly-files-panel" className="flex h-full flex-col gap-2.5 p-3 text-xs">
      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span className="font-mono">root: {currentPath}</span>
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] dark:bg-slate-800 dark:text-slate-300">readonly</span>
      </div>

      <form onSubmit={runSearch} className="flex gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2 top-2 h-3 w-3 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Literal search..."
            className="w-full rounded border border-slate-300 bg-white py-1 pl-6 pr-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
          />
        </div>
        <button
          type="submit"
          className="rounded bg-slate-900 px-2.5 py-1 text-[11px] text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          Find
        </button>
      </form>

      {error && <p className="rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-200">{error}</p>}

      {searchMatches !== null && (
        <UntrustedBlock
          title={`Search results (${searchMatches.length})`}
          trustLabel="untrusted_workspace_file"
        >
          <div className="mb-1 flex justify-end">
            <button
              type="button"
              onClick={() => setSearchMatches(null)}
              className="text-[10px] text-sky-700 hover:underline dark:text-sky-400"
            >
              Clear
            </button>
          </div>
          <div className="max-h-32 space-y-1 overflow-y-auto">
            {searchMatches.map((m, i) => (
              <button
                key={`${m.path}:${m.line_number}:${i}`}
                type="button"
                onClick={() => void openFile(m.path, 0)}
                className="block w-full truncate rounded px-1.5 py-0.5 text-left font-mono text-[11px] hover:bg-amber-100/70 dark:hover:bg-amber-900/40"
              >
                {m.path}:{m.line_number} — {m.line_preview ?? m.line ?? ''}
              </button>
            ))}
          </div>
        </UntrustedBlock>
      )}

      <div className="max-h-44 space-y-0.5 overflow-y-auto rounded border border-slate-200 p-1.5 dark:border-slate-700">
        {currentPath !== '.' && (
          <button
            type="button"
            onClick={() => setCurrentPath('.')}
            className="block w-full rounded px-2 py-1 text-left font-mono text-[11px] text-sky-700 hover:bg-slate-100 dark:text-sky-400 dark:hover:bg-slate-800"
          >
            .. (workspace root)
          </button>
        )}
        {entries.map((entry) => {
          const isDir = entry.kind === 'dir' || entry.kind === 'directory';
          return (
            <button
              key={entry.path}
              type="button"
              onClick={() =>
                isDir ? setCurrentPath(entry.path) : void openFile(entry.path, 0)
              }
              className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {isDir ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              <span className="truncate font-mono text-[11px]">{entry.path}</span>
            </button>
          );
        })}
      </div>

      {selectedFile && (
        <UntrustedBlock
          title={selectedFile.path}
          trustLabel={selectedFile.content_trust}
          className="flex-1 overflow-hidden"
        >
          {selectedFile.binary ? (
            <p className="font-mono text-[11px] text-amber-900 dark:text-amber-200">
              Binary file ({selectedFile.total_bytes} bytes) — preview disabled.
            </p>
          ) : (
            <div className="space-y-2">
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-900 dark:text-slate-100">
                {selectedFile.content ?? ''}
              </pre>
              {!selectedFile.eof && (
                <button
                  type="button"
                  onClick={() => void openFile(selectedFile.path, selectedFile.next_offset_bytes)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700"
                >
                  Next page ({selectedFile.next_offset_bytes} / {selectedFile.total_bytes} bytes)
                </button>
              )}
            </div>
          )}
        </UntrustedBlock>
      )}
    </div>
  );
}
