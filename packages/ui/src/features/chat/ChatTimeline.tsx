import { Bot, User } from 'lucide-react';
import type { WorkbenchHostPlugin } from '../../plugins/types.js';
import { SafeMarkdown } from '../../security/SafeMarkdown.js';
import { useWorkbenchStore } from '../../store/workbenchStore.js';
import { ToolCallCard } from './ToolCallCard.js';

const TOOL_RESULTS = new Set(['ToolCallCompleted', 'ToolCallFailed']);

export interface ChatTimelineProps {
  plugins?: WorkbenchHostPlugin[];
}

export function ChatTimeline({ plugins = [] }: ChatTimelineProps) {
  const transcript = useWorkbenchStore((s) => s.transcript);
  const streamState = useWorkbenchStore((s) => s.streamState);

  const liveDeltas = streamState.events
    .filter((ev) => ev.event_type === 'TurnDelta' || ev.event_type === 'AssistantDelta')
    .map((ev) => {
      const text = ev.payload.delta_text ?? ev.payload.text ?? ev.payload.delta ?? ev.payload.content;
      return typeof text === 'string' ? text : '';
    })
    .join('');

  // During a snapshot refresh, a result may already be present in both sources.
  const savedTools = new Set(transcript.filter((item) => item.role === 'tool').map((item) => item.sequence_no));
  const settled = new Set(streamState.events
    .filter((ev) => TOOL_RESULTS.has(ev.event_type))
    .map((ev) => ev.payload.tool_call_id));
  const liveToolEvents = streamState.events.filter((ev) => {
    if (TOOL_RESULTS.has(ev.event_type)) return !savedTools.has(ev.sequence_no);
    return ev.event_type === 'ToolCallStarted' &&
      (!ev.payload.tool_call_id || !settled.has(ev.payload.tool_call_id));
  });

  return (
    <div
      data-testid="chat-timeline"
      className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm"
    >
      {transcript.length === 0 && !liveDeltas && liveToolEvents.length === 0 && (
        <div className="py-12 text-center text-xs text-slate-400 dark:text-slate-500">
          Start a conversation below to submit a turn.
        </div>
      )}

      {transcript.map((item, idx) => {
        const role = item.role ?? 'assistant';
        if (role === 'tool') {
          return (
            <ToolCallCard
              key={`saved-tool-${item.sequence_no ?? idx}`}
              title={typeof item.tool_name === 'string' ? item.tool_name : 'Tool output'}
              payload={item}
            />
          );
        }
        const isUser = role === 'user';
        const content =
          typeof item.text === 'string'
            ? item.text
            : typeof item.content === 'string'
              ? item.content
              : JSON.stringify(item);
        return (
          <div
            key={`${item.sequence_no ?? item.turn_id ?? 'msg'}-${idx}`}
            className={`flex gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}
          >
            {!isUser && (
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
                <Bot className="h-3.5 w-3.5" />
              </div>
            )}
            <div
              className={`max-w-[85%] rounded-lg px-3 py-2 text-xs leading-relaxed ${
                isUser
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'border border-slate-200 bg-white text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'
              }`}
            >
              {isUser ? (
                <p className="whitespace-pre-wrap">{content}</p>
              ) : (
                <SafeMarkdown content={content} />
              )}
              {plugins.map((plugin) =>
                plugin.messageFooterSlots ? (
                  <div key={plugin.id} className="mt-1.5 border-t border-slate-100 pt-1 dark:border-slate-800">
                    {plugin.messageFooterSlots({ turnId: item.turn_id, role })}
                  </div>
                ) : null
              )}
            </div>
            {isUser && (
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                <User className="h-3.5 w-3.5" />
              </div>
            )}
          </div>
        );
      })}

      {liveToolEvents.map((ev) => (
        <ToolCallCard
          key={`tool-${ev.sequence_no}`}
          title={typeof ev.payload.tool_name === 'string' ? ev.payload.tool_name : 'Tool output'}
          status={ev.event_type}
          payload={ev.payload}
        />
      ))}

      {liveDeltas && (
        <div
          data-testid="live-stream-delta"
          className="flex gap-2.5"
        >
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="max-w-[85%] rounded-lg border border-indigo-200 bg-indigo-50/40 px-3 py-2 text-xs leading-relaxed text-slate-900 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-slate-100">
            <SafeMarkdown content={liveDeltas} />
          </div>
        </div>
      )}
    </div>
  );
}
