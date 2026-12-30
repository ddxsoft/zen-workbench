import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopApp } from './DesktopApp.js';
import { createTauriDesktopBridge } from './desktop/bridge.js';
import './styles.css';

const bridge = createTauriDesktopBridge();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}

createRoot(rootEl).render(
  <StrictMode>
    <DesktopApp bridge={bridge} />
  </StrictMode>
);
