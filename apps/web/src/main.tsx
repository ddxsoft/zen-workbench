import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserFetchTransport,
  WorkbenchClient,
  extractBootstrapHashToken,
  type WorkbenchCredentials,
} from '@zen-agent/workbench-sdk';
import { useWorkbenchStore } from '@zen-agent/workbench-ui';
import { App } from './App.js';
import './styles.css';

// Synchronous first-frame #zen_bootstrap extraction + immediate history.replaceState
// BEFORE React mounts so the token never lingers in the address bar.
const bootstrapToken = extractBootstrapHashToken(window);

const isDevCors =
  import.meta.env.DEV &&
  typeof import.meta.env.VITE_WORKBENCH_BASE_URL === 'string' &&
  import.meta.env.VITE_WORKBENCH_BASE_URL.length > 0;

const defaultBaseUrl = isDevCors
  ? (import.meta.env.VITE_WORKBENCH_BASE_URL as string)
  : '/api/workbench/v1';

const transport = new BrowserFetchTransport({
  kind: isDevCors ? 'browser-cors' : 'browser-same-origin',
  onUnauthorized: () => {
    useWorkbenchStore.getState().handleUnauthorized();
  },
});

const client = new WorkbenchClient(transport);

const initialCredentials: WorkbenchCredentials | null = bootstrapToken
  ? { baseUrl: defaultBaseUrl, bearerToken: bootstrapToken }
  : null;

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}

createRoot(rootEl).render(
  <StrictMode>
    <App
      client={client}
      initialCredentials={initialCredentials}
      defaultBaseUrl={defaultBaseUrl}
    />
  </StrictMode>
);
