# How the names were checked

Research date 15 December 2026, Pacific time. Machine timestamps are in UTC and cross midnight. This is a screen of names for an English-language application. It records observed results, proposed copy and editorial judgment. No participant research, domain purchases or changes to the live site took place.

## How the lists relate

- A preliminary set of 96 .com names explored workshop terms, hobby words, invented words, fitting tools and short phrases. Fable 5.2 independently suggested Fettlebench and five other finalists, including BeforeGlue, which also appeared in the first set. Its ranking helped select the alternatives for a second check.
- The main comparison uses 48 alternatives plus Kitbasher. It combines ideas from the first set, new options and the independent recommendations. Ten additional strings test nearby spellings or variants. The sets overlap. Do not add the counts together.
- The four shortlisted alternatives, the current name and two initially promising names with nearby products received additional checks. Adjacent product research varies by name. The URLs in the logs are research leads, including unrelated hits. The report cites the pages that influenced the decision.

## Domain checks

[domains.csv](domains.csv) has one row for each of the 118 unique names with extension. To reproduce the main comparison, exclude rows marked “Spelling comparison” or “Current name” and group by name. The separate “Alternative” and “Shortlist” labels both count. Paired availability requires two Yes values.

The read-only [Cloudflare Registrar check](https://developers.cloudflare.com/api/registrar/registrations/methods/check/) returned a registration flag and, where offered, a tier and one-year registration and renewal quotes in US dollars. Blanks mean no price was returned. A No means the registrar did not offer a new registration. It says nothing about resale, ownership or trademark rights. Identical repeat checks are collapsed into one row with the first and last UTC times and the number of checks. Pricing can change and checkout may involve taxes. No account identifiers or order information are included.

[registry.csv](registry.csv) records the preliminary screen and additional lookups. The [IANA service list](https://data.iana.org/rdap/dns.json) identified the [.com](https://www.iana.org/domains/root/db/com.html) and [.app](https://www.iana.org/domains/root/db/app.html) registry servers. A returned record had to match the requested domain. The log distinguishes an empty 404 response from structured JSON reporting no record. Neither proves a purchase would succeed.

## Products and web use

[products.csv](products.csv) covers all 49 names. For each, search GitHub repository names and the [US App Store software catalog](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html) using the lowercase unspaced name. Inspect the first response, capped at 50 entries per source. Query URLs are included. The count is the number of returned titles checked, so the same title can appear in different searches. A zero can mean no results were returned.

Normalize the candidate and each title with Unicode NFKD, lowercase, then remove all characters outside a through z and 0 through 9. Count both equality and containment. For example, Kitbasher Scale Model App contains the candidate and differs from it as a whole title. Count the repository name alone, excluding its owner. Up to three example URLs show why a row matched. The project's own repository counts. A hit can be a hobby project, an unrelated word fragment or an inactive project. These counts do not measure competition, reputation or demand.

[web-searches.csv](web-searches.csv) records 136 web searches, including a quoted string for every name. Additional searches use spaced spellings, similar names, store listings, brand directories, social sites and hobby marketplaces. The log keeps up to the first five returned source URLs per query, with some tracking parameters removed. No returned URL means no source link was captured in that query. Quotes and site filters can produce imperfect matches. Results are a sample from a web research tool, with no fixed Google ranking, location, traffic or search volume implied. Some direct source checks and supporting searches are cited separately in the report.

[identifiers-and-history.csv](identifiers-and-history.csv) records exact lowercase public account or package lookups on GitHub, npm and PyPI, plus the [Wayback availability endpoint](https://archive.org/help/wayback_api.php) for bare .com and .app addresses. The closest returned snapshot can be recent. It does not date first use. An empty result can miss other protocols, subdomains, exclusions or older pages. A public 404 cannot establish that an account or package name can be claimed.

## Limits and follow-up

The mark-related queries are ordinary web searches. These include restricted searches of selected US and Canadian sites. They do not query the trademark registers directly. A registered domain, a quiet search result or an empty public profile is no assurance of rights.

Before adoption, have trademark counsel examine the full name, separate words, sound-alikes, visual variants and related goods in the intended markets. The [USPTO clearance guide](https://www.uspto.gov/trademarks/search/comprehensive-clearance-search-similar-trademarks) covers federal, state and commercial uses. The [WIPO Global Brand Database](https://www.wipo.int/en/web/global-brand-database) is a starting point for international work. Verify marketplace and social handles directly, review domain history and rerun the registrar checks when ready to act.
