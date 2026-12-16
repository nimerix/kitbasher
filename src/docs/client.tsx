import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { guideId } from '../site/identity';
import { Docs } from './main';
import './styles.css';

const root = document.getElementById('root')!;
const guide = guideId(new URLSearchParams(location.search));
const app = (
  <StrictMode>
    <Docs initialGuide={guide} />
  </StrictMode>
);

// A plain static host always serves the overview for query strings. Render the
// requested guide there, and hydrate only when the initial document matches.
if (root.hasChildNodes() && (root.getAttribute('data-guide') ?? null) === guide)
  hydrateRoot(root, app);
else createRoot(root).render(app);
