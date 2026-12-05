# venera-hentaipaw

**English** | [简体中文](README.CN.md)

A [Venera](https://github.com/venera-app/venera-prime) comic source for <https://zh.hentaipaw.com>.

## Installation

You can either import the source file locally or subscribe through jsDelivr.

### Local import

Copy [`hentaipaw.js`](hentaipaw.js) to a device with Venera installed, then open the file with Venera.

### jsDelivr subscription

Add the following URL on Venera's **Comic Sources** page:

```text
https://cdn.jsdelivr.net/gh/Tangweirui2021/venera-hentaipaw@main/index.json
```

Venera uses the `url` field in `hentaipaw.js` to check for source updates. jsDelivr caches files for approximately 12 hours; after publishing a new version, you can manually refresh the cache at <https://purge.jsdelivr.net/>.

## Features

| Section | Features |
| --- | --- |
| Explore | Trending and latest comics with continuous pagination |
| Categories | Categories, languages, and popular tags, parodies, artists, characters, and groups |
| Rankings | Daily, weekly, monthly, and all-time rankings |
| Search | Title search and complete comic lists for characters, parodies, artists, tags, and groups, sorted by newest or popularity |
| Details | Grouped tags, page thumbnails, and recommendations; tags and artist names open their corresponding comic lists |
| Reader | Full comic pages at up to 2160 × 2880 |
| Favorites | Uses Venera's local favorites |
| Links | Opens `zh.hentaipaw.com/articles/{id}` directly in Venera |

## Searching for entities

The **Search Type** option supports **Articles, Entities, Characters, Parodies, Artists, Tags, and Groups**. Choose **Entities** when you do not know the entity type. For example, entering `乱馬` resolves to the parody *Ranma ½*.

Entity search uses the site's entity comic lists instead of relying only on article titles. This can find comics whose titles do not contain the entity name, with full pagination.

- **Articles** preserves the original title keyword search.
- For a specific entity type, enter its complete name, such as `aether`. Matching ignores case and surrounding whitespace.
- You can also enter a namespace directly: `角色:aether`, `作者:name`, `原作:name`, `标签:name`, or `团队:name`, without changing the dropdown.
- To disambiguate a name, use an entity ID, for example `角色:#88`. IDs are available from detail-page or category links.
- Same-name entities are merged into the results. Colons in ordinary article titles are not interpreted as namespaces.
- Entity lookup primarily uses exact names rather than partial names. If no entity can be identified, the source returns ordinary article search results instead of scanning indefinitely.

The source caches canonical English names, localized names, and aliases learned from comic details. Latin-name lookups read at most three index pages per search; non-Latin names use related comic details and known cross-language aliases. Previously read pages are persisted, so subsequent searches and pagination do not rescan them.

The source settings provide **Build entity search index** to warm the complete cache and **Rebuild entity search index** to refresh it. Building the full index is optional and can require hundreds of rate-limited requests over several minutes. Progress is saved after every page, and an interrupted build can be resumed. Rebuilding preserves the existing index until the new one is complete.

## Usage notes

- **Rate limiting:** The site is behind Cloudflare. Too many requests in a short period can trigger a challenge. The source serializes requests to the site with a 1.5-second interval. Avoid repeatedly rebuilding the full entity index.
- **Cloudflare verification:** If Venera reports that Cloudflare verification is required, select **Verify**. Venera opens a web page for verification and then retries automatically.
- **Category data:** Popular entity lists refresh in the background at startup and are cached for seven days. You can also select **Update category data** in the source settings. These sections may be empty for a few seconds after the first launch.
- The site has no account system, so the source does not require login.

## Site implementation

The site uses Next.js 14 App Router and does not expose a public JSON API. Each page embeds data as a React Server Components payload (`self.__next_f.push([1, "..."])`), which this source parses. Although requests with `RSC: 1` can return a bare `text/x-component` payload, cached responses may still be HTML, so the source consistently requests HTML.

| Page | Data extracted from the payload |
| --- | --- |
| `/?page=N` | `articles`: 30 latest raw article objects; the top 10 trending entries are rendered cards |
| `/articles/{id}` | `#article-details`: title, seven entity groups, and page thumbnails |
| `/viewer?articleId={id}&page=1` | `slides`: all original image URLs in one response |
| `/articles/search?keyword=&type=popular&page=N` | Rendered cards, 30 per page |
| `/articles/rank?t=daily\|weekly\|monthly\|all_time&page=N` | Rendered cards, 30 per page |
| `/{type}/{id}?page=N[&type=popular]` | `articles`: comics belonging to the entity |
| `/{type}/popular` | Entity index, 100 entries per page sorted by comic count |

Supported `type` values are `tags`, `artists`, `parodies`, `characters`, and `groups` for both page kinds, plus `languages` and `categories` for comic lists only.

A raw article object has this form:

```json
{"id": 4330719, "attributes": {"title": "...", "thumbnail": "4330719/thumbnails/cover.webp", "language_id": 3}}
```

Images are hosted on `cdn.imagedeliveries.com` and do not require a particular User-Agent or Referer:

- Thumbnails: `/{id}/thumbnails/cover.webp` and `/{id}/thumbnails/{n}.webp`. Older comics may use `.jpg`, so URLs must be read from the detail page rather than constructed with an assumed extension.
- Original images: `/{id}/{page-specific 40-character hash}/{n}.webp`. The hash cannot be derived and must be read from `slides`.

The implementation also handles several site-specific details:

- Missing comics can return HTTP 200, so the source checks for a `<title>404` page.
- Text records (`id:T<hex length>,<text>`) are truncated by their declared length, and the next record can begin on the same line.
- Entity names may contain trailing carriage returns and must be trimmed.
- Dynamic category loaders must be synchronous, so their data is cached in advance.

The site's main protection rejects non-browser User-Agents; Venera's browser User-Agent is accepted. More than roughly 16 requests within 20 seconds can trigger a Cloudflare managed challenge (HTTP 429), which requires browser verification and a cooldown period.

## Testing

`test/` emulates the Venera JavaScript API. Network-independent tests cover entity search, cursors, index caching, and resumable index builds. The full suite also sends approximately 26 requests to the site and requires network access through a proxy.

```sh
OFFLINE=1 node test/run.js           # Node: network-independent tests only
node test/run.js                      # Node: unit and live tests
OFFLINE=1 node test/run.js <dir>      # Also parse saved pages from <dir>, without requests
```

Venera uses QuickJS rather than Node's V8, so the same tests can also run in QuickJS. [`quickjs-emscripten`](https://github.com/justjake/quickjs-emscripten) is required for this optional test and is not a project dependency:

```sh
npm install --prefix /tmp/qjs quickjs-emscripten
QUICKJS_MODULE=/tmp/qjs/node_modules/quickjs-emscripten node test/quickjs.js
```

Environment variables: `HTTPS_PROXY` (default `http://127.0.0.1:7890`) and `LOCALE` (default `zh_CN`). Test output contains only IDs, counts, and field lengths, not site content.
