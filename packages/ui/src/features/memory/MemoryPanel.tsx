import { useEffect, useState, type FormEvent } from 'react';
import { Brain, Plus, Search, Trash2 } from 'lucide-react';
import type { MemoryItem, RecallMemoriesResponse } from '@zen-agent/workbench-sdk';
import { UntrustedBlock } from '../../security/UntrustedBlock.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';

export interface MemoryPanelProps {
  defaultExternalScope?: string;
}

export function MemoryPanel({ defaultExternalScope = '' }: MemoryPanelProps) {
  const client = useWorkbenchStore((s) => s.client);
  const activeSessionId = useWorkbenchStore((s) => s.activeSessionId);
  const reportError = useWorkbenchStore((s) => s.reportError);

  const [externalScope, setExternalScope] = useState(defaultExternalScope);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [recallQuery, setRecallQuery] = useState('');
  const [recalled, setRecalled] = useState<RecallMemoriesResponse | null>(null);

  const loadMemories = async () => {
    if (!client) return;
    try {
      const res = await client.listMemories({
        external_scope: externalScope.trim() || undefined,
        limit: 50,
      });
      setItems(res.items);
    } catch (err) {
      reportError(err, 'Failed to list memories');
    }
  };

  useEffect(() => {
    void loadMemories();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, externalScope]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || !title.trim() || !content.trim()) return;
    try {
      await client.rememberMemory({
        scope: 'WORKSPACE',
        session_id: activeSessionId ?? undefined,
        title: title.trim(),
        content: content.trim(),
        external_scope: externalScope.trim() || undefined,
      });
      setTitle('');
      setContent('');
      await loadMemories();
    } catch (err) {
      reportError(err, 'Failed to save memory');
    }
  };

  const handleRecall = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || !recallQuery.trim()) return;
    try {
      const res = await client.recallMemories({
        query_text: recallQuery.trim(),
        external_scope: externalScope.trim() || undefined,
        limit: 10,
      });
      setRecalled(res);
    } catch (err) {
      reportError(err, 'Failed to recall memories');
    }
  };

  const handleDelete = async (memoryId: string) => {
    if (!client) return;
    try {
      await client.deleteMemory(memoryId);
      await loadMemories();
      setRecalled((prev) =>
        prev
          ? { ...prev, citations: prev.citations.filter((c) => c.memory_id !== memoryId) }
          : null
      );
    } catch (err) {
      reportError(err, 'Failed to delete memory');
    }
  };

  return (
    <div data-testid="memory-panel" className="space-y-3 text-xs">
      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
          external_scope filter
        </label>
        <input
          type="text"
          value={externalScope}
          onChange={(e) => setExternalScope(e.target.value)}
          placeholder="Optional external_scope..."
          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
      </div>

      <form onSubmit={handleRecall} className="flex gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2 top-2 h-3 w-3 text-slate-400" />
          <input
            type="text"
            value={recallQuery}
            onChange={(e) => setRecallQuery(e.target.value)}
            placeholder="Recall memories..."
            className="w-full rounded border border-slate-300 bg-white py-1 pl-6 pr-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <button
          type="submit"
          className="rounded bg-slate-900 px-2.5 py-1 text-[11px] text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          Recall
        </button>
        {recalled && (
          <button
            type="button"
            onClick={() => setRecalled(null)}
            className="rounded border border-slate-300 px-2 py-1 text-[11px] dark:border-slate-600 dark:text-slate-200"
          >
            All
          </button>
        )}
      </form>

      <form onSubmit={handleCreate} className="space-y-1.5 rounded border border-slate-200 p-2 dark:border-slate-700">
        <p className="flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200">
          <Brain className="h-3.5 w-3.5" />
          <span>Add Scoped Memory</span>
        </p>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
        <textarea
          rows={2}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Memory content..."
          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
        <button
          type="submit"
          disabled={!title.trim() || !content.trim()}
          className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
        >
          <Plus className="h-3 w-3" />
          <span>Save Memory</span>
        </button>
      </form>

      {recalled && (
        <UntrustedBlock
          title={`Recall (${recalled.state})`}
          trustLabel="untrusted_memory"
        >
          {recalled.summary && (
            <p className="mb-1.5 whitespace-pre-wrap text-[11px] text-slate-800 dark:text-slate-100">
              {recalled.summary}
            </p>
          )}
          {recalled.citations.length > 0 && (
            <div className="space-y-1">
              {recalled.citations.map((c, idx) => (
                <div
                  key={`${c.memory_id ?? 'cit'}-${idx}`}
                  className="flex flex-wrap items-center gap-1 text-[10px] text-slate-700 dark:text-slate-300"
                >
                  <span className="font-medium">{c.title ?? c.memory_id ?? 'citation'}</span>
                  {c.authority_level && (
                    <span className="rounded bg-indigo-100 px-1 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200">
                      authority:{c.authority_level}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </UntrustedBlock>
      )}

      <div className="space-y-2">
        {items.length === 0 && (
          <p className="text-[11px] text-slate-400">No memories found.</p>
        )}
        {items.map((mem) => (
          <UntrustedBlock
            key={mem.memory_id}
            title={mem.title}
            trustLabel="untrusted_memory"
          >
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
              <div className="flex flex-wrap gap-1 text-[10px]">
                <span className="rounded bg-slate-200 px-1.5 py-0.5 dark:bg-slate-800 dark:text-slate-200">{mem.scope}</span>
                {mem.authority_level && (
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200">
                    authority:{mem.authority_level}
                  </span>
                )}
                {mem.external_scope && (
                  <span className="rounded bg-sky-100 px-1.5 py-0.5 font-mono text-sky-900 dark:bg-sky-950/60 dark:text-sky-200">
                    {mem.external_scope}
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label={`Delete memory ${mem.title}`}
                onClick={() => void handleDelete(mem.memory_id)}
                className="rounded p-0.5 text-rose-600 hover:bg-rose-100 dark:text-rose-400 dark:hover:bg-rose-950/60"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            <p className="whitespace-pre-wrap text-[11px] text-slate-800 dark:text-slate-100">{mem.content}</p>
          </UntrustedBlock>
        ))}
      </div>
    </div>
  );
}
