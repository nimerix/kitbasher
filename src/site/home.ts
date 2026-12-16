import { currentScene, databaseName, scenes } from '../core/recovery-keys';
import './home.css';

// Check for a key only. Never create a database, read model bytes, start the
// editor or request a Drive session just to show the resume link.
async function offerResume() {
  const link = document.getElementById('open-label')!;
  link.textContent = 'Open workbench';
  if (!window.indexedDB?.databases) return;
  const databases = await indexedDB.databases();
  if (!databases.some(({ name }) => name === databaseName)) return;
  const open = indexedDB.open(databaseName);
  open.onupgradeneeded = () => open.transaction?.abort();
  open.onsuccess = () => {
    const db = open.result;
    try {
      if (!db.objectStoreNames.contains(scenes)) return;
      const check = db.transaction(scenes).objectStore(scenes).count(currentScene);
      check.onsuccess = () => {
        link.textContent = check.result ? 'Resume assembly' : 'Open workbench';
      };
    } finally {
      db.close();
    }
  };
}

window.addEventListener('pageshow', () => {
  // Storage can be unavailable. The editor remains accessible either way.
  void offerResume().catch(() => {});
});
