import { currentScene, databaseName, scenes } from '../core/recovery-keys';

// Start warming the HTTP cache only after the user pauses on the launch link.
const launch = document.querySelector<HTMLAnchorElement>('a.launch');
if (launch) {
  let pending: number;
  const prepare = () => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection;
    if (connection?.saveData || !launch.dataset.prefetch) return;
    for (const file of launch.dataset.prefetch.split(' ')) {
      const hint = document.createElement('link');
      hint.rel = 'prefetch';
      hint.href = new URL(file, launch.href).href;
      document.head.append(hint);
    }
    delete launch.dataset.prefetch;
  };
  const cancel = () => window.clearTimeout(pending);
  const queue = () => {
    cancel();
    pending = window.setTimeout(prepare, 80);
  };
  launch.addEventListener('pointerenter', queue);
  launch.addEventListener('pointerleave', cancel);
  launch.addEventListener('focus', queue);
  launch.addEventListener('blur', cancel);
}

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
