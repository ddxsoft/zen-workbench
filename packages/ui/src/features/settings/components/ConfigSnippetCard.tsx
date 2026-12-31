import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { SnippetFormat } from '../configGenerators.js';

export interface ConfigSnippetCardProps {
  title: string;
  filenameHint?: string;
  format?: SnippetFormat;
  onFormatChange?: (format: SnippetFormat) => void;
  content: string;
  downloadFilename?: string;
  helperText?: string;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function ConfigSnippetCard({
  title,
  filenameHint,
  format,
  onFormatChange,
  content,
  downloadFilename,
  helperText,
}: ConfigSnippetCardProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownload = () => {
    const name = downloadFilename ?? filenameHint ?? 'config.txt';
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900/70">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-100">{title}</div>
          {filenameHint && (
            <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {filenameHint}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {format && onFormatChange && (
            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-[10px] dark:border-slate-600 dark:bg-slate-800">
              {(['toml', 'json'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => onFormatChange(fmt)}
                  className={`rounded px-2 py-0.5 font-medium uppercase ${
                    format === fmt
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Download className="h-3 w-3" />
            <span>Export</span>
          </button>
        </div>
      </div>
      <pre className="max-h-56 overflow-auto bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
        {content}
      </pre>
      {helperText && (
        <p className="border-t border-slate-200 px-3 py-1.5 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {helperText}
        </p>
      )}
    </div>
  );
}
