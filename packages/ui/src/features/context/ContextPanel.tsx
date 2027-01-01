import * as Dialog from '@radix-ui/react-dialog';
import { ChartNoAxesColumn, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { WorkbenchApiError, type ContextSource, type SessionContext, type WorkbenchClient } from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { isContext, reasons, sources } from './contextEvidence.js';

interface Props {
  sessionId: string;
  portalContainer?: HTMLElement | null;
}

export function ContextPanel(props: Props) {
  const connected = useWorkbenchStore((s) => s.connected);
  const client = useWorkbenchStore((s) => s.client);
  const caps = useWorkbenchStore((s) => s.capabilities);
  const active = useWorkbenchStore((s) => s.activeSession);
  const missing = useWorkbenchStore((s) => s.sessionMissing);
  if (!connected || missing || !client || caps?.edition !== 'personal' || caps.features?.session_context_read !== true ||
      active?.session_id !== props.sessionId || active.workspace_id !== caps.workspace_id) return null;

  return <ContextDialog key={JSON.stringify([caps.workspace_id, props.sessionId])} {...props} client={client} />;
}

function ContextDialog({ sessionId, client, portalContainer }: Props & { client: WorkbenchClient }) {
  const zh = (document.documentElement.lang || navigator.language).toLowerCase().startsWith('zh');
  const host = useWorkbenchStore((s) => s.host);
  const request = useRef<AbortController | null>(null);
  const [result, setResult] = useState<SessionContext | 'loading' | 'error' | null>(null);
  useLayoutEffect(() => {
    setResult(null);
    return () => request.current?.abort();
  }, [client, host]);

  function onOpenChange(open: boolean) {
    request.current?.abort();
    if (!open) {
      setResult(null);
      return;
    }
    setResult('loading');
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    void client.getSessionContext(sessionId, signal).then((value) => {
      if (!signal.aborted) setResult(isContext(value) ? value : 'error');
    }).catch((err: unknown) => {
      if (signal.aborted) return;
      if (err instanceof WorkbenchApiError && err.status === 401) {
        useWorkbenchStore.getState().handleUnauthorized();
      } else {
        setResult('error');
      }
    });
  }

  const title = zh ? '会话上下文' : 'Session context';
  return (
    <Dialog.Root open={result !== null} onOpenChange={onOpenChange}>
      <Dialog.Trigger className="mt-0.5 flex w-full items-center gap-1.5 rounded-md px-2.5 py-2 text-xs text-slate-600 hover:bg-slate-100 focus-visible:outline-2 dark:text-slate-300 dark:hover:bg-slate-800">
        <ChartNoAxesColumn aria-hidden className="size-3.5" />{title}
      </Dialog.Trigger>
      <Dialog.Portal container={portalContainer}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-950/45" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[92dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-sm text-slate-900 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
          <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 dark:border-slate-700">
            <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
            <Dialog.Close aria-label={zh ? '关闭' : 'Close'} className="rounded-md p-2 hover:bg-slate-100 focus-visible:outline-2 dark:hover:bg-slate-800">
              <X aria-hidden className="size-4" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 overflow-y-auto p-5" tabIndex={0}>
            <Dialog.Description className="mb-4 text-xs leading-5 text-slate-600 dark:text-slate-300">
              {zh ? '最近一次记录 · 只读。最终准备的请求可能尚未发送。' :
                'Latest recorded attempt · Read only. The prepared request may not have been sent.'}
            </Dialog.Description>
            <div aria-live="polite">
              {result === 'loading' ? (zh ? '正在读取…' : 'Loading…') :
                result === 'error' ? (zh ? '无法读取会话上下文。' : 'Unable to read session context.') :
                result && <Evidence data={result} zh={zh} />}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3 py-1">
      <dt className="text-slate-600 dark:text-slate-300">{label}</dt>
      <dd className="ml-auto font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function Evidence({ data, zh }: { data: SessionContext; zh: boolean }) {
  if (data.state === 'unavailable') {
    return <p>{zh ? '暂无上下文记录。' : 'No context evidence available.'}</p>;
  }
  const lang = zh ? 1 : 0;
  const unknown = zh ? '未知' : 'Unknown';
  const none = zh ? '无记录' : 'None recorded';
  const format = new Intl.NumberFormat(zh ? 'zh-CN' : 'en-US').format;
  const units = (n: number | null) => n === null ? unknown : format(n) + (zh ? ' 单位' : ' units');
  const { estimated_input_units: estimate, hard_input_limit_units: limit, actual_input_tokens: tokens,
    constraint_coverage: coverage, source_units: breakdown, drop_reasons: drops } = data;
  const entries = (Object.entries(breakdown ?? {}) as [ContextSource, number][]).sort((a, b) => b[1] - a[1]);
  const partial = data.state === 'partial';
  return (
    <div className="space-y-4 text-xs">
      <section className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-semibold">{zh ? '最终准备的请求' : 'Final prepared request'}</h3>
          <span className={partial ? 'text-amber-800 dark:text-amber-300' : 'text-emerald-800 dark:text-emerald-300'}>
            {partial ? (zh ? '部分数据' : 'Partial') : (zh ? '完整数据' : 'Available')}
          </span>
        </div>
        <dl>
          <Metric label={zh ? '估算输入' : 'Estimated input'} value={units(estimate)} />
          <Metric label={zh ? '输入硬上限' : 'Hard input limit'} value={units(limit)} />
        </dl>
        {estimate !== null && limit !== null && (
          <div aria-hidden className="my-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
            <div className={estimate > limit ? 'h-full bg-amber-500' : 'h-full bg-indigo-500'}
              style={{ width: Math.min(100, 100 * estimate / limit) + '%' }} />
          </div>
        )}
        <dl>
          <Metric label={zh ? '估算压缩节省' : 'Estimated savings'} value={units(data.saved_units)} />
          <Metric label={zh ? '约束覆盖（已验证 / 应保留）' : 'Constraints (verified / required)'}
            value={!coverage ? unknown : !coverage.required ? (zh ? '不适用 (0 / 0)' : 'N/A (0 / 0)') :
              format(coverage.verified) + ' / ' + format(coverage.required)} />
        </dl>
      </section>
      <dl className="border-b border-slate-200 pb-3 dark:border-slate-700">
        <Metric label={zh ? '服务商确认的实际输入' : 'Provider-confirmed input'}
          value={tokens === null ? unknown : format(tokens) + ' tokens'} />
      </dl>
      <section>
        <h3 className="mb-1 font-semibold">{zh ? '最终请求的估算来源占用' : 'Estimated sources in prepared request'}</h3>
        {!breakdown ? <p>{unknown}</p> : !entries.length ? <p>{none}</p> : (
          <dl>{entries.map(([name, n]) => <Metric key={name} label={sources[name][lang]} value={units(n)} />)}</dl>
        )}
      </section>
      <section>
        <h3 className="mb-1 font-semibold">{zh ? '裁剪原因与次数' : 'Drop reasons and counts'}</h3>
        {!drops.length ? <p>{none}</p> : (
          <dl>{drops.map(({ reason, count }, i) =>
            <Metric key={i} label={reasons[reason][lang]} value={format(count)} />)}</dl>
        )}
      </section>
    </div>
  );
}
