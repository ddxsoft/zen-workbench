import type { WorkbenchSseEvent } from '../types/events.js';

/**
 * Parses an HTTP `text/event-stream` `ReadableStream<Uint8Array>` across arbitrary
 * UTF-8 chunk boundaries, assembling multi-line `data:` frames into typed events.
 */
export async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: WorkbenchSseEvent) => void
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let eventId = '';
  let dataLines: string[] = [];

  const dispatchFrame = () => {
    if (dataLines.length === 0) {
      eventName = '';
      eventId = '';
      return;
    }
    const rawData = dataLines.join('\n');
    dataLines = [];
    const currentEventName = eventName;
    const currentId = eventId;
    eventName = '';
    eventId = '';

    try {
      const parsed = JSON.parse(rawData) as Partial<WorkbenchSseEvent>;
      if (parsed && typeof parsed === 'object') {
        const seq =
          typeof parsed.sequence_no === 'number'
            ? parsed.sequence_no
            : currentId
              ? Number.parseInt(currentId, 10) || 0
              : 0;
        const envelope: WorkbenchSseEvent = {
          schema_version: 'zen.workbench.events/v1',
          session_id: typeof parsed.session_id === 'string' ? parsed.session_id : '',
          sequence_no: seq,
          event_type:
            typeof parsed.event_type === 'string'
              ? parsed.event_type
              : currentEventName || 'message',
          payload:
            parsed.payload && typeof parsed.payload === 'object'
              ? (parsed.payload as Record<string, unknown>)
              : {},
          recorded_at: typeof parsed.recorded_at === 'string' ? parsed.recorded_at : '',
        };
        onEvent(envelope);
      }
    } catch {
      // Ignore non-JSON keepalive or malformed diagnostic frames safely.
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        let line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.endsWith('\r')) {
          line = line.slice(0, -1);
        }
        if (line === '') {
          dispatchFrame();
        } else if (line.startsWith(':')) {
          // SSE comment / keepalive
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('id:')) {
          eventId = line.slice(3).trim();
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }
    if (buffer.trim().length > 0) {
      const line = buffer.replace(/\r$/, '');
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
    }
    dispatchFrame();
  } finally {
    reader.releaseLock();
  }
}
