# Kitbasher research data

The original audit ran on 15 December 2026 UTC. The [public manual](https://kitbasher.app/docs/) displayed build `cc76e93`. The local production build used [that revision](https://github.com/nimerix/kitbasher/tree/cc76e93588724e37c99f0754702ce6a37b196b79). The miniature-focused follow-up ran on 15 December Pacific time, already 16 December UTC. No production settings or user scenes were changed.

## How to read the files

| File | Contents |
| --- | --- |
| [Guide inventory](guide-inventory.csv) | All 47 guides plus What's new. The first five editorial fields after the URL are recommendations. Empty proposed copy means keep the current metadata for now. The alt-text check and last two fields refer to a local experiment. |
| [Search sample](search-sample.csv) | Six brand queries, 14 task queries and two diagnostics. The columns preserve the web research tool's source order, including repeats from one host. |
| [HTTP checks](http-checks.csv) | Nineteen public GET tests. Responses include the final content type, byte count after decompression, status chain and the first 12 hex characters of the SHA-256 body digest. |
| [Render checks](render-checks.csv) | Five live URLs with JavaScript enabled and disabled. The last two columns record a separate network check, with blanks for cases outside that comparison. |
| [Peer pages](peer-pages.csv) | The app, one guide and seven comparable product pages. Counts refer to the response HTML before scripts run. |
| [Lighthouse tests](lighthouse.csv) | All 16 runs, with separate scores, timing, transferred bytes, layout shift and audit failures. |
| [Domain screen](domain-screen.csv) | Twenty-three registry checks with individual lookup URLs. The date, where present, is the registration event in that record. |
| [Tutorial branding](tutorial-branding.csv) | The logo area in each of 79 tutorial images and 15 opening video frames compared with the earlier and current workbench headers. |
| [Recovery test](recovery-test.csv) | A local test of the same editor on different paths, a subdomain and another domain in one isolated Chrome context. |

## Public site and manual

Use an ordinary GET and follow redirects, for example `curl -sSL --compressed -D headers.txt -o page.html 'https://kitbasher.app/docs/?guide=alignment'`. Hash the decompressed body using `shasum -a 256 page.html`. Parse the HTML for titles, heading and link elements. Title punctuation in the HTTP and render tables is normalized to plain hyphens for readability. The hashes cover the original response bodies. In the peer table, an Open Graph property is a meta element whose property starts with `og:`. Presence alone does not establish quality or ranking.

In isolated headless Google Chrome 159.0.8154.59 contexts with Playwright 1.65.0, compare the same URL with and without JavaScript. Count `a[href]`, H1 elements and trimmed `body.innerText` characters. Sample the editor, manual home, alignment, mate tutorial, missing guide and privacy at 1440 x 960 and 390 x 844 CSS pixels. The narrower viewport used touch emulation. No physical device was tested.

Collect the distinct `guide` values in links on the rendered manual home. Navigate to each in a desktop context, hash the main document response, wait for the guide heading and title update, and record title, description, H1, canonical, Open Graph and JSON-LD. All 48 initial response bodies had the same digest prefix. All 48 rendered titles, descriptions and H1s were distinct. Searching the rendered titles and descriptions case-insensitively found zero occurrences of STL or 3MF.

The HTML returned to Chrome contained an extra Cloudflare script compared with the command-line response. Compare hashes **within** one client. In fresh contexts for the editor, manual and privacy page, a separate pass observed a script GET to `static.cloudflareinsights.com/beacon.min.js` with a version suffix and a POST to `/cdn-cgi/rum`. Only request names and statuses are reported. Neither dashboard settings nor the contents of telemetry were audited. See [Cloudflare's description of collection](https://developers.cloudflare.com/web-analytics/data-metrics/data-origin-and-collection/).

Each of the 15 practice files, 15 movies and 15 caption files under [public/docs](../../public/docs/) was fetched at its public path and compared byte for byte with this checkout. All 45 matched. The contact scene also downloaded successfully through the guide's download link in Chrome. An asset match is separate from playback or an end-to-end modeling test.

## Visual consistency

Compare the [fourth contact step](../../public/docs/images/tutorials/contact-4.webp) with the desktop workbench. The earlier image shows an outlined cube, lowercase lettering and a period. The current editor has a filled cube, capital K and no period. The manual header also uses the outlined treatment.

For every WebP in the tutorial image folder and the first decoded frame of each MP4 under the animations folder, use ImageMagick to compare a 146 x 45 pixel rectangle starting at (11, 6) against those two references. The workbench reference was a 1440 x 960 Chrome screenshot at one device pixel per CSS pixel. FFmpeg decoded the videos. The normalized root mean square error measures pixel differences, with zero representing an exact match. All errors against the earlier header were below 0.019 and all errors against the current one exceeded 0.30. The test concerns this rectangle and one frame per video. It cannot tell whether the instructions are obsolete.

## Local test of static guide delivery

1. Run `npm ci` and `npm run build`. Use the resulting `dist/` tree. For this test Playwright fulfilled requests in memory under an isolated test origin, with no production requests.
2. Open each of the 48 existing query URLs, wait for its title to update and compare the H1, title and description with the live inventory. Clone the document, remove scripts and module preloads, then serialize the HTML with its doctype.
3. Serve that copy at the **same** test URL in a separate Chrome context with JavaScript disabled. Compare the H1, title, meta description and trimmed main text to the script-rendered page. Validate guide destinations and fragments against the captured IDs. Check that referenced media files exist and main images have nonempty alt text.
4. Gzip each HTML string separately with Node's default `zlib.gzipSync`. The 48 copies totaled 4,095,697 bytes before compression and 496,864 bytes compressed. That is the sum of the pages, excluding assets and HTTP overhead. The median document was about 10.2 kB compressed. All 48 text comparisons passed. All 361 fragment targets checked within guide URLs resolved, counting a URL once per source page.

This was a feasibility check. A production implementation still needs routing, caching, accessible interactions after hydration, and browser tests. No search engine was asked to index the copies.

## Local test of a domain change

1. In a fresh Chrome 159 context, serve the same local production build at four addresses using in-memory Playwright routes. The .test hosts in the CSV are placeholders. Block outside requests and leave Drive disconnected. Map the workbench path to the same editor files without changing the delivered code.
2. At the original root, load the bundled 15-part Scout model. Turn off Avoid clipping, select Torso shell and change Position X from 0 to 12 mm. Wait for the local save indicator. Navigate in the same tab throughout the test.
3. At the same origin under `/workbench/`, Chrome recovered the assembly and the 12 mm value. Its relative documentation link now resolved under `/workbench/docs/`. Both the subdomain and a new domain opened Scout at 0 mm. Returning to the original root recovered 12 mm.
4. Save the edited model with the editor's file command. Open the resulting .kitbash file on the replacement domain, check Position X and reload. The 15 parts and 12 mm value survived the reload. The browser reported no page exceptions.

This demonstrates local recovery and a file transfer on one sample in one desktop browser. It did not use production user data, an actual DNS change, redirects or a live OAuth client. It does not prove that all projects will transfer.

## Performance

Lighthouse 13.8.0 used fresh headless Chrome instances, default mobile and desktop presets, simulated throttling and the performance, SEO and accessibility categories. Mobile used 150 ms round-trip latency, 1,638.4 Kbps and a 4x CPU slowdown. Desktop used 40 ms, 10,240 Kbps and 1x. Three runs per profile were used for the root and the alignment guide. The manual home and contact tutorial each had one spot check per profile. Reported medians use the three-run groups only. Timings in the CSV are rounded to milliseconds.

LCP measures the largest contentful paint, FCP the first contentful paint, TBT total blocking time and CLS cumulative layout shift. These are lab readings. They do not establish the time until a mesh is usable or a real visitor's interaction latency. The public PageSpeed API returned HTTP 429. No field data was inferred. See [lab and field data](https://developer.chrome.com/docs/crux/guides/pagespeed-insights).

## Search, registration and limits

The English-language sample used one general web search per query with no region or device specified. Count the first five returned web sources, or all sources when fewer than five returned. The 20 brand and task prompts produced 100 entries, including repeats. Two diagnostic prompts are separate. A direct result requires the hostname `kitbasher.app`. A directory page mentioning that address counts separately. The directory column specifically tracks ThorRank. The tool's source order cannot establish rankings in Google, Bing or other search products. The prompts were selected to explore the product's tasks. They do not represent the mix of real searches.

Registry URLs follow the [IANA bootstrap data](https://data.iana.org/rdap/dns.json) for [RDAP](https://www.icann.org/rdap). An empty HTTP 404 is identified separately from a structured registry response with error code 404. Neither establishes purchasability. No ownership was inferred from hosting records. Separate exploratory searches for proposed names were excluded from the 20-query sample. The quoted strings "SprueFit" and "MeshClasp" were checked alone and with software terms. The first returned no exact product, while the second surfaced jewelry and watch listings. The query "MeshLatch" surfaced [an existing software service](https://www.meshlatch.com/help/meshlink/) despite a missing .app record. Treat all three observations as preliminary.

Public US mark status was checked using the USPTO links in the report. The exercise did not cover every jurisdiction, common-law use, social handle, marketplace listing or historical use of an expired domain.

No verified Search Console export, referral log, full backlink index, user interview, paid search volume or conversion data was available to this analysis. Priorities use product fit, evidence of real questions, observed competing pages and the cost of reusing existing content. No traffic or revenue forecast is implied.

## Miniature-focused follow-up

The [new brief](naming/tabletop.md) prioritizes Warhammer and other tabletop hobbyists who assemble, convert and clean scans of miniatures. The updated [guide inventory](guide-inventory.csv) changes only editorial fields. Joints and Sculpt enter the eight priorities. Importing and three-point alignment move to supporting roles. Existing technical observations remain as measured.

- [Searches](naming/tabletop-searches.csv) include three assembly, four conversion and five scan cleanup queries, plus the same four suffixes for each of Kitbasher, Pewter and Refit. Each row preserves the first five web sources in returned order including repeated and irrelevant sources. The flags check for the exact hostnames `kitbasher.app` and `studiotakuetsu.itch.io`. Only Kitbasher is active as this product. Results for unlaunched names show competing meanings only. Treat the follow-up separately from the earlier sample.
- [Software titles](naming/tabletop-catalogs.csv) cover nine names in plain and 3D forms. Each form was queried once in GitHub repository names and once in the US App Store software catalog, up to 50 results per query. Normalize titles and candidates with Unicode NFKD and lowercase, keeping only ASCII letters and digits. Count both containment and equality. For example, RE:FIT and Refit normalize to the same string. Store titles matching that test and their URLs are included. The project's own repository counts. A zero in either catalog is inconclusive.
- [Registrar checks](naming/tabletop-domains.csv) cover 40 unique addresses. The read-only [Cloudflare domain check](https://developers.cloudflare.com/api/registrar/registrations/methods/check/) supplies availability, price to register and renewal cost at the listed UTC time. For repeated checks the latest quote is retained. No means unavailable for new registration there, including our current address. It does not establish ownership, resale value or legal rights. No purchase or reservation was attempted.

The [offline test](naming/miniature-test.html) uses the same Scout illustration and wording for Kitbasher and Pewter, changing the name and address. It collects no responses. The [pilot sheet](naming/miniature-pilot.csv) assigns six people to each version within each scan experience group in random order. Fill the next unused code in the appropriate group. Count an unaided mention of assembly, changing parts or poses, and scan cleanup separately. Score the assigned name, address and exact listing independently. Mark interrupted sessions separately. Repeat incomplete pairs before comparing 12 complete responses per name. The thresholds are suggestions for a pilot. No participant study, trademark clearance or rename was conducted.
