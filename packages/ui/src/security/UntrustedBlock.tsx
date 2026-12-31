import type { ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';

export interface UntrustedBlockProps {
  trustLabel?: string;
  title?: string;
  children: ReactNode;
  className?: string;
}

/**
 * Visually delineated boundary for payloads carrying `content_trust: "untrusted_*"`
 * (workspace files, shell logs, managed program outputs, MCP results, memories).
 */
export function UntrustedBlock({
  trustLabel = 'untrusted_external_content',
  title,
  children,
  className,
}: UntrustedBlockProps) {
  return (
    <div
      data-content-trust={trustLabel}
      className={`rounded-md border border-amber-300/70 bg-amber-50/40 dark:border-amber-800/80 dark:bg-amber-950/30 ${className ?? ''}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-100/50 px-2.5 py-1 text-[11px] font-medium text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/60 dark:text-amber-200">
        <span className="inline-flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{title ?? 'Untrusted Content'}</span>
        </span>
        <span className="rounded bg-amber-200/70 px-1.5 py-0.5 font-mono text-[10px] dark:bg-amber-900/70 dark:text-amber-100">
          {trustLabel}
        </span>
      </div>
      <div className="p-2.5 text-xs">{children}</div>
    </div>
  );
}
