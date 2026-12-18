import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { liveSession } from './core/store';
import { restoreLocalScene, useRecovery } from './hooks/useWorkbench';
import { AppBoundary } from './components/ui';
import './styles.css';
import './styles/workbench.css';
import './styles/parts.css';
import './styles/viewport.css';

const opening = liveSession ? null : restoreLocalScene();

// Subscribe to each revision, including lighting drags, outside the workbench tree.
function Recovery() {
  useRecovery(opening);
  return null;
}

async function mount() {
  // Avoid mounting the sample, its inspector and its shaders only to replace
  // them a frame later. Slow or blocked storage must not delay the UI indefinitely.
  if (opening) await Promise.race([opening, new Promise((resolve) => setTimeout(resolve, 20))]);
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AppBoundary>
        <App />
        <Recovery />
      </AppBoundary>
    </React.StrictMode>,
  );
}

void mount();
