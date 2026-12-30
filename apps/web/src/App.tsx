import type { WorkbenchClient, WorkbenchCredentials } from '@zen-agent/workbench-sdk';
import { ZenCopilotPanel, ZenWorkbenchApp } from '@zen-agent/workbench-ui';

export interface AppProps {
  client: WorkbenchClient;
  initialCredentials: WorkbenchCredentials | null;
  defaultBaseUrl: string;
}

export function App({ client, initialCredentials, defaultBaseUrl }: AppProps) {
  const pathname = window.location.pathname;
  if (pathname === '/embed' || pathname.startsWith('/embed/')) {
    const params = new URLSearchParams(window.location.search);
    const externalScope = params.get('external_scope') ?? undefined;
    return (
      <ZenCopilotPanel
        client={client}
        embedded={params.get('embedded') === '1'}
        initialCredentials={initialCredentials}
        defaultBaseUrl={defaultBaseUrl}
        externalScope={externalScope}
      />
    );
  }
  return (
    <ZenWorkbenchApp
      client={client}
      initialCredentials={initialCredentials}
      defaultBaseUrl={defaultBaseUrl}
    />
  );
}
