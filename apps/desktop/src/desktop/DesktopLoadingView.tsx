import { LoaderCircle } from 'lucide-react';
import mark from '../../src-tauri/icons/128x128.png';

interface DesktopLoadingViewProps {
  label?: string;
  path?: string;
}

export function DesktopLoadingView({ label, path }: DesktopLoadingViewProps) {
  return (
    <main
      data-testid="desktop-loading-view"
      className="grid min-h-screen place-items-center bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
    >
      <section
        role="status"
        aria-live="polite"
        className="flex w-full min-w-0 max-w-sm flex-col items-center gap-2 rounded-2xl border border-slate-200 bg-white px-8 py-10 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <img src={mark} alt="" className="mb-3 size-12" />
        <h1 className="max-w-full text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">
          {label ? `Switching to ${label}…` : 'Starting Zen Workbench…'}
        </h1>
        <p className="max-w-full truncate text-sm text-slate-600 dark:text-slate-400" title={path}>
          {path || 'Connecting to the workspace engine'}
        </p>
        <LoaderCircle aria-hidden="true" className="mt-4 size-5 text-teal-700 motion-safe:animate-spin dark:text-teal-400" />
      </section>
    </main>
  );
}
