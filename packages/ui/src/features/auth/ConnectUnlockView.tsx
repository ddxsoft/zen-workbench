import { useState, type FormEvent } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { WorkbenchCredentials } from '@zen-agent/workbench-sdk';

export interface ConnectUnlockViewProps {
  defaultBaseUrl: string;
  allowCustomBaseUrl: boolean;
  notice?: string | null;
  onConnect: (creds: WorkbenchCredentials) => Promise<boolean>;
}

/**
 * Memory-only unlock / reconnect screen. Tokens are never written to localStorage
 * or sessionStorage; they live strictly in the transport's in-memory closure.
 */
export function ConnectUnlockView({
  defaultBaseUrl,
  allowCustomBaseUrl,
  notice,
  onConnect,
}: ConnectUnlockViewProps) {
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl);
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned) return;
    setSubmitting(true);
    try {
      const ok = await onConnect({
        baseUrl: (allowCustomBaseUrl ? baseUrl.trim() : defaultBaseUrl) || '/api/workbench/v1',
        bearerToken: cleaned,
      });
      if (ok) {
        setToken('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
            <Lock className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold">Zen Local Workbench</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">Memory-only Bearer session unlock</p>
          </div>
        </div>

        {notice && (
          <div
            role="alert"
            className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
          >
            {notice}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {allowCustomBaseUrl && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300" htmlFor="wb-url">
                Workbench API Base URL
              </label>
              <input
                id="wb-url"
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:43123/api/workbench/v1"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300" htmlFor="wb-token">
              Bootstrap Token (64-hex from workbench.json)
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                id="wb-token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste 64-char hex bootstrap_token"
                className="w-full rounded-md border border-slate-300 bg-white py-2 pl-8 pr-3 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || !token.trim()}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {submitting ? 'Connecting…' : 'Unlock Workbench'}
          </button>
        </form>

        <div className="mt-4 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Token stays in memory only — never written to localStorage or cookies.</span>
        </div>
      </div>
    </div>
  );
}
