// Public identity only. Saved files, local recovery and the Drive protocol have separate IDs.
export const site = {
  name: 'Kitbasher',
  origin: 'https://kitbasher.app',
  preview: {
    src: '/scout-preview.png',
    alt: 'Scout, the orange and ivory robot miniature, with its head and arms ready to fit.',
  },
};

export const whatsNewId = 'whats-new';
export const guideHref = (id: string) => `?guide=${encodeURIComponent(id)}`;

/** Empty or repeated guide parameters identify no article. Never use them as file paths. */
export function guideId(search: URLSearchParams) {
  const ids = search.getAll('guide');
  if (!ids.length) return null;
  return ids.length === 1 && /^[a-z0-9-]{1,80}$/.test(ids[0]) ? ids[0] : '';
}
