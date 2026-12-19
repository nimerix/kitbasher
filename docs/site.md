# Publishing the Kitbasher site

The homepage, editor and manual share `https://kitbasher.app`. Moving the editor
to `/workbench/` keeps the existing local recovery database and preferences. The
homepage checks for the current recovery key without reading the model. If storage
is unavailable, **Open workbench** still works.

## Public URLs

| URL                                                                                          | Expected response                                                                                                  |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `/`                                                                                          | Product introduction, Scout comparison, project guides and an ordinary editor link. No 3D engine or Drive request. |
| `/workbench/`                                                                                | Direct editor entry with `noindex`. Old root links with `?live=` retain their parameters.                          |
| `/docs/`                                                                                     | Manual overview with links to all guides and releases.                                                             |
| `/docs/?guide=joints#head-swap`                                                              | Complete guide HTML. The canonical URL retains the guide and omits the fragment and tracking parameters.           |
| `/privacy`                                                                                   | Privacy policy. The old `/privacy.html` link redirects here.                                                       |
| `/robots.txt`, `/sitemap.xml`                                                                | Plain text and XML. The sitemap contains the homepage, privacy page, overview, articles and release history.       |
| `/favicon.ico`, `/favicon-96.png`                                                            | Square search and browser icons.                                                                                   |
| `/scout-preview.png`, `/workflows-preview.png`, `/joints-preview.png`, `/refine-preview.png` | 1200 × 630 previews for the homepage, assembly, conversion and scan cleanup.                                       |
| Missing page, bad guide, repeated or empty `guide`, direct `/docs/guide-*` URL               | HTTP 404. No editor fallback.                                                                                      |

The [Vite plugin](../scripts/site-plugin.ts) renders [public documents](../src/site/render.tsx)
from the same [manual](../src/docs/main.tsx) and [metadata](../src/site/metadata.ts)
as the browser. The [Worker](../worker/site.ts) runs before HTML assets and maps
each guide to a different file. A cache rule that ignores the `guide` parameter
on the public URL can mix up articles. Keep the [routing configuration](../wrangler.jsonc)
with the deployment, including the existing Drive service.

The build writes [Cloudflare header rules](https://developers.cloudflare.com/workers/static-assets/headers/)
to `dist/_headers` for the exact content-hashed filenames in the bundle. Browsers
can reuse these files for a year. Keep the explicit list so HTML, missing files and
unversioned downloads still revalidate. The live host uses a private cache for the
same versioned assets and keeps shared meshes out of the browser cache.

The home page waits for 80 ms of pointer hover or keyboard focus on the launch
link before suggesting the workbench scripts and stylesheet for prefetch. The
browser can ignore the hints. Data Saver skips them. The home page never
executes the editor or fetches model data to prepare the link.

On the workbench, the built HTML lists the editor module before the app
entry. This lets the browser prepare the initial scene while the larger
entry finishes downloading. Both scripts defer until the document is ready.
The entry imports the same editor URL, so there is only one store.

## Check the build

Run these commands from the repository root. The Worker check uses local assets.

```sh
npm run build
npx vitest run tests/unit/site.test.ts tests/unit/drive-auth-worker.test.ts
npx playwright test site.spec.ts documentation.spec.ts documentation-animations.spec.ts whats-new.spec.ts
npx wrangler deploy --dry-run
npx wrangler dev --local --ip 127.0.0.1 --port 8801
```

With that local Worker running, use a second terminal.

```sh
KITBASHER_SITE_URL=http://127.0.0.1:8801 npx playwright test site.spec.ts
```

This checks the sitemap against the article registry, inspects the initial HTML
and internal fragments, tries missing and legacy URLs, exercises Back navigation,
and opens both downloads in a fresh profile. It also saves an edit, returns to
the homepage and resumes it. The browser tests use installed Chrome.

## Release checks

1. Publish the matching Worker and `dist/` together using the existing deployment.
   Preserve the [Drive client and runtime secrets](google-drive.md). Keep a
   previous deployment available for rollback.
2. Check the homepage, editor, manual, privacy page and a missing URL in a fresh
   browser profile. The Worker sends `Cache-Control: public, max-age=0, must-revalidate, no-transform`
   on HTML to prevent [automatic beacon injection](https://developers.cloudflare.com/web-analytics/get-started/).
   Check the zone’s Web Analytics and Observatory settings. Disable automatic
   injection and verify there is no analytics script or `/cdn-cgi/rum` request.
3. Alternate direct requests for `?guide=joints` and `?guide=refine` on `/docs/`.
   Check the title, first heading, canonical and preview on each response.
   Confirm that a copied section link scrolls to the right heading. Check the
   original Scout and simulated scan in shared-link previews.
4. Verify the domain in Search Console and Bing Webmaster Tools. Submit
   [the sitemap](https://kitbasher.app/sitemap.xml) once it returns XML publicly.
   Inspect the homepage and the assembly, conversion and cleanup guides. Record
   impressions, clicks and chosen canonical URLs before any rename. Compare
   matching 28-day windows after the release.

## Before changing the brand or domain

- Change public identity and origin in [identity.ts](../src/site/identity.ts).
  Review visible names in the HTML entries, manual, privacy page, error page,
  editor, package metadata, README and repository listing. Regenerate the
  icons and social cards. Keep article IDs and section anchors stable.
- Keep the [browser keys](../src/core/recovery-keys.ts), preferences,
  [scene format](scene-format.md), `.kitbash` extension, Drive properties and
  Blender export fields compatible. Test old files and a pending Drive save.
- A different hostname cannot read this host’s browser recovery data.
  First keep a working editor and export link on the old origin. Show how to
  save a local file and reopen it on the new origin. Test both paths before
  redirecting the homepage. Add the new Google OAuth origin and redirect URI,
  reconnect and confirm a pre-move Drive file opens and saves.
- When the move is approved, redirect each public page to its equivalent in
  one hop. Preserve the guide parameter and exempt the old recovery path.
  Verify both sites and follow [Google’s site move guidance](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes).
  Restore the prior routing if recovery, Drive access or guide lookup fails.
