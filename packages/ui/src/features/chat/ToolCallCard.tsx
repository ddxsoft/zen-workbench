import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import { UntrustedBlock } from '../../security/UntrustedBlock.js';
import { summarizeTool } from './toolResult.js';

export interface ToolCallCardProps {
  title: string;
  status?: string;
  payload: Record<string, unknown>;
}

function sourceUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url : null;
  } catch {
    return null;
  }
}

function SearchResults({ items }: { items: Record<string, unknown>[] }) {
  return (
    <ol className="max-h-64 space-y-3 overflow-auto break-words">
      {items.map((item, i) => {
        const url = sourceUrl(item.url);
        const excerpt = typeof item.excerpt === 'string' && item.excerpt.trim() ? item.excerpt : item.content;
        const title = typeof item.title === 'string' && item.title.trim() ? item.title : url?.host ?? `Result ${i + 1}`;
        return (
          <li key={i}>
            {url ? (
              <>
                <a className="font-medium text-sky-700 underline dark:text-sky-300"
                  href={url.href} target="_blank" rel="noopener noreferrer">{title}</a>
                <span className="ml-2 text-slate-500 dark:text-slate-400">{url.host}</span>
              </>
            ) : <span className="font-medium">{title}</span>}
            {typeof excerpt === 'string' && <p className="mt-1 whitespace-pre-wrap">{excerpt}</p>}
          </li>
        );
      })}
    </ol>
  );
}

export function ToolCallCard({ title, status, payload }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { label, summary, failed, results, text } = summarizeTool(title, status, payload);
  const expandable = Boolean(results?.length || text);
  const heading = (
    <>
      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
        {expandable && (expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />)}
        <Wrench className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <span className={failed ? 'text-amber-800 dark:text-amber-300' : 'text-slate-600 dark:text-slate-400'}>
        {summary}
      </span>
    </>
  );
  const row = 'flex w-full flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-left';
  return (
    <div role="group" aria-label={label}
      className="rounded-md border border-slate-200 bg-slate-50 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      {expandable ? (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((prev) => !prev)}
          className={`${row} hover:bg-slate-100 dark:hover:bg-slate-800`}>
          {heading}
        </button>
      ) : <div className={row}>{heading}</div>}
      {expanded && expandable && (
        <div className="border-t border-slate-200 p-2 dark:border-slate-700">
          <UntrustedBlock title={results ? 'Search results' : 'Tool output'} trustLabel="untrusted_external_tool_output">
            {results ? <SearchResults items={results} /> : (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">{text}</pre>
            )}
          </UntrustedBlock>
        </div>
      )}
    </div>
  );
}
