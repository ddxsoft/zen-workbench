import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import { UntrustedBlock } from '../../security/UntrustedBlock.js';

export interface ToolCallCardProps {
  title: string;
  status?: string;
  payload: Record<string, unknown>;
}

export function ToolCallCard({ title, status, payload }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-slate-100"
      >
        <span className="flex items-center gap-1.5 font-medium text-slate-700">
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Wrench className="h-3.5 w-3.5 text-slate-500" />
          <span>{title}</span>
        </span>
        {status && (
          <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
            {status}
          </span>
        )}
      </button>
      {expanded && (
        <div className="border-t border-slate-200 p-2">
          <UntrustedBlock title="Tool Payload" trustLabel="untrusted_external_tool_output">
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-800">
              {JSON.stringify(payload, null, 2)}
            </pre>
          </UntrustedBlock>
        </div>
      )}
    </div>
  );
}
