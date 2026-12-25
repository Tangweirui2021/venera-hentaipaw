/**
 * HentaiPaw comic source for Venera
 *
 * https://zh.hentaipaw.com is a Next.js (App Router) website. Its pages are
 * rendered on the server and embed their data as a React Server Components
 * payload (`self.__next_f.push([1, "..."])`), which is what this source parses.
 * There is no public JSON API.
 *
 * Pages used by this source:
 *
 *   /?page=N                                  latest comics + trending
 *   /articles/{id}                            comic info
 *   /viewer?articleId={id}&page=N             reader, has the urls of all pages
 *   /articles/search?keyword=&type=popular&page=N
 *   /articles/rank?t=daily|weekly|monthly|all_time&page=N
 *   /{type}/{id}?page=N[&type=popular]        comics of an entity
 *   /{type}/popular?page=N                    index of entities, by comic count
 *
 * `type` is one of tags, artists, parodies, characters, groups (both kinds of
 * pages), languages and categories (comics pages only).
 */

class HentaiPaw extends ComicSource {
    name = "HentaiPaw"

    key = "hentaipaw"

    version = "1.1.2"

    minAppVersion = "1.6.0"

    // update url
    url = "https://cdn.jsdelivr.net/gh/Tangweirui2021/venera-hentaipaw@main/hentaipaw.js"

    baseUrl = "https://zh.hentaipaw.com"

    cdnBase = "https://cdn.imagedeliveries.com"

    /// user agent of the image requests, the one the app sends by default
    imageUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36"

    /// entity types of the site -> namespace in comic details
    static entityTypes = {
        artists: "Artists",
        groups: "Groups",
        parodies: "Parodies",
        characters: "Characters",
        tags: "Tags",
        languages: "Languages",
        categories: "Categories",
    }

    /// entity types listed in the category page, loaded from `/{type}/popular`
    static indexTypes = ["tags", "parodies", "artists", "characters", "groups"]

    /// [id, name] of the fixed categories of the category page
    static categories = [
        ["2", "Doujinshi"],
        ["4", "Manga"],
        ["1", "Artist CG"],
        ["3", "Game CG"],
        ["6", "Image Set"],
        ["5", "Anime"],
    ]

    static languages = [
        ["3", "Chinese"],
        ["1", "Japanese"],
        ["2", "English"],
        ["4", "Korean"],
        ["5", "Spanish"],
    ]

    /// `language_id` of an article -> language
    static languageIds = {
        1: "Japanese",
        2: "English",
        3: "Chinese",
        4: "Korean",
        5: "Spanish",
    }

    /// Known cross-language entity aliases which cannot be discovered through
    /// the site's title search reliably. Extend this small map as needed.
    static entityAliasHints = {
        "乱馬": { type: "parodies", name: "ranma 12" },
        "乱马": { type: "parodies", name: "ranma 12" },
        "亂馬": { type: "parodies", name: "ranma 12" },
        "亂马": { type: "parodies", name: "ranma 12" },
        "乱馬½": { type: "parodies", name: "ranma 12" },
        "乱马½": { type: "parodies", name: "ranma 12" },
        "亂馬½": { type: "parodies", name: "ranma 12" },
        "らんま": { type: "parodies", name: "ranma 12" },
        "らんま½": { type: "parodies", name: "ranma 12" },
        "早乙女乱馬": { type: "parodies", name: "ranma 12" },
        "早乙女乱马": { type: "parodies", name: "ranma 12" },
    }


    /// country code of the flag shown on a comic card -> language
    static flagLanguages = {
        cn: "Chinese",
        jp: "Japanese",
        us: "English",
        gb: "English",
        kr: "Korean",
        es: "Spanish",
    }

    /// number of entities shown in each part of the category page
    maxCategoryItems = 60

    /// minimum interval between two requests to the site (ms).
    /// A burst of requests triggers a Cloudflare challenge on the site.
    requestGap = 1500

    /// how long the entity lists of the category page are valid (ms)
    categoryIndexTtl = 7 * 24 * 60 * 60 * 1000

    /// minimum interval between two attempts to update the entity lists (ms)
    categoryIndexRetryGap = 60 * 60 * 1000

    categoryIndexKey = "categoryIndex"

    /// `type:name` -> `type/id` of the entities of opened comics, used by onClickTag
    entityIndex = {}

    /// Full alphabetical entity indexes, persisted one type at a time.
    /// Searching an entity is different from searching article titles: the
    /// latter does not return all articles associated with that entity.
    entitySearchIndexKey = "entitySearchIndex:"

    /// Never make a search look stuck by scanning a large index indefinitely.
    maxEntityIndexPagesPerSearch = 3

    maxEntityDiscoveryPages = 3

    _entitySearchIndexes = {}

    _entitySearchTasks = {}

    _queue = Promise.resolve()

    _lastRequestTime = 0

    /**
     * init function
     */
    async init() {
        try {
            await this.updateCategoryIndex(false)
        } catch (e) {
            // The category page keeps the cached lists, and the settings has a
            // button to update them.
            console.log("HentaiPaw: failed to load entities: " + e)
        }
    }

    // ------------------------------------------------------------ network

    /**
     * GET a page of the site.
     * Requests are sent one by one with a minimum interval, see `requestGap`.
     * @param path {string} - path with query string. e.g. `/tags/30?page=2`
     * @returns {Promise<string>} - response body
     */
    get(path) {
        const task = this._queue.then(async () => {
            const wait = this._lastRequestTime + this.requestGap - Date.now()
            if (wait > 0) {
                await new Promise((resolve) => setTimeout(resolve, wait))
            }
            this._lastRequestTime = Date.now()
            return Network.get(this.baseUrl + path)
        })
        // keep the queue alive when a request fails
        this._queue = task.then(
            () => undefined,
            () => undefined
        )
        return task.then((res) => {
            // A Cloudflare challenge can only be passed in a webview. This message
            // makes the app show the verify button, and retry after the verification.
            if (this.isChallenge(res)) {
                throw "CloudflareException: " + this.baseUrl + path
            }
            if (res.status !== 200) {
                throw "Invalid Status Code: " + res.status
            }
            return res.body
        })
    }

    isChallenge(res) {
        if (res.status !== 403 && res.status !== 429 && res.status !== 503) {
            return false
        }
        const body = typeof res.body === "string" ? res.body : ""
        return body.includes("cf_chl_opt") || body.includes("challenge-platform")
    }

    /**
     * Whether a value of the src of a page can be requested directly.
     * The app downloads the pages of a comic without rewriting their urls, so
     * an empty or relative one can never be fetched.
     * @param url {string} - src of a page of the viewer
     * @returns {boolean}
     */
    isImageUrl(url) {
        return typeof url === "string" && /^https?:\/\/[^\s]/i.test(url)
    }

    // -------------------------------------------------------- page parsing

    /**
     * Extract the RSC payload from a page.
     * @param body {string} - html of a page, or a bare payload
     * @returns {string}
     */
    getFlight(body) {
        if (!body.includes("__next_f.push")) {
            return body
        }
        const regex = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g
        let flight = ""
        let match
        while ((match = regex.exec(body)) !== null) {
            try {
                flight += JSON.parse('"' + match[1] + '"')
            } catch (e) {
                // ignore a broken chunk
            }
        }
        return flight
    }

    /**
     * Split the RSC payload into its records (`id:json`).
     * A text record (`id:T<hex length>,<text>`) is as long as its length says and
     * has no line break at its end, so the next record follows it on the same line.
     * Records that are not json are skipped.
     * @param body {string}
     * @returns {array}
     */
    parseFlight(body) {
        const nodes = []
        for (const line of this.getFlight(body).split("\n")) {
            const colon = line.indexOf(":")
            if (colon === -1) {
                continue
            }
            let record = line.slice(colon + 1)
            if (record[0] === "T") {
                const comma = record.indexOf(",")
                const length = comma === -1 ? NaN : parseInt(record.slice(1, comma), 16)
                if (!(length >= 0)) {
                    continue
                }
                const next = line.indexOf(":", colon + 1 + this.textEnd(record, comma + 1, length))
                if (next === -1) {
                    continue
                }
                record = line.slice(next + 1)
            }
            try {
                nodes.push(JSON.parse(record))
            } catch (e) {
                // not a json record
            }
        }
        return nodes
    }

    /**
     * Index just after `bytes` utf-8 bytes of a string, starting at `start`
     */
    textEnd(text, start, bytes) {
        let count = 0
        let index = start
        while (index < text.length && count < bytes) {
            const code = text.charCodeAt(index)
            if (code < 0x80) {
                count += 1
            } else if (code < 0x800) {
                count += 2
            } else if (code >= 0xd800 && code < 0xdc00) {
                // surrogate pair
                count += 4
                index++
            } else {
                count += 3
            }
            index++
        }
        return index
    }

    /**
     * Whether a node is a react element: ["$", type, key, props]
     */
    isElement(node) {
        return Array.isArray(node)
            && node.length === 4
            && node[0] === "$"
            && typeof node[1] === "string"
            && (node[2] === null || typeof node[2] === "string")
            && node[3] !== null
            && typeof node[3] === "object"
            && !Array.isArray(node[3])
    }

    /**
     * Visit the elements in a node of the RSC payload.
     * @param node - an element, or an array of nodes
     * @param enter {(element: array) => any} - return false to skip the children of the element
     */
    travel(node, enter) {
        if (node === null || node === undefined) {
            return
        }
        if (Array.isArray(node)) {
            if (this.isElement(node)) {
                if (enter(node) === false) {
                    return
                }
                this.travel(node[3].children, enter)
            } else {
                for (const child of node) {
                    this.travel(child, enter)
                }
            }
        }
    }

    /**
     * Find the elements matching a test.
     * @param node - an element, or an array of nodes
     * @param test {(element: array) => boolean}
     * @returns {array[]}
     */
    findAll(node, test) {
        const result = []
        this.travel(node, (element) => {
            if (test(element)) {
                result.push(element)
            }
        })
        return result
    }

    /**
     * Text content of a node
     */
    textOf(node) {
        if (typeof node === "string") {
            return node.startsWith("$") ? "" : node
        }
        if (Array.isArray(node)) {
            if (this.isElement(node)) {
                return this.textOf(node[3].children)
            }
            let text = ""
            for (const child of node) {
                text += this.textOf(child)
            }
            return text
        }
        return ""
    }

    /**
     * String prop of an element, "" if it is not a string
     */
    prop(element, name) {
        const value = element[3][name]
        return typeof value === "string" ? value : ""
    }

    /**
     * Parse a comic card rendered as elements.
     * @param element {array} - the element linking to the comic
     * @param id {string}
     * @returns {{id: string, title: string, cover: string, alt: string, flag: string}}
     */
    parseCard(element, id) {
        const card = { id: id, title: "", cover: "", alt: "", flag: "" }
        this.travel(element, (child) => {
            const src = this.prop(child, "src")
            if (!card.cover && src.includes("/thumbnails/")) {
                card.cover = src
                card.alt = this.prop(child, "alt")
            } else if (child[1] !== "img" && !card.title) {
                card.title = this.prop(child, "title")
            }
            if (!card.flag) {
                const match = this.prop(child, "className").match(/\bfi-([a-z]{2})\b/)
                if (match) {
                    card.flag = match[1]
                }
            }
        })
        if (!card.title) {
            // the alt of the cover is "title, language"
            card.title = card.alt.replace(/, [^,]+$/, "")
        }
        return card
    }

    /**
     * Parse a page of the site.
     * @param body {string}
     * @returns {{
     *   articles: array|null, slides: array|null, cards: object[],
     *   entities: object[], title: string, cover: string,
     *   thumbnails: Object<string, string>, pageCount: number, maxPage: number
     * }}
     */
    parsePage(body) {
        const page = {
            articles: null, // raw article objects passed to a client component
            slides: null, // images of the viewer
            cards: [], // comic cards rendered as elements
            entities: [], // entities linked in the tag information of a comic
            title: "", // title of a comic
            cover: "", // cover of a comic
            thumbnails: {}, // page number -> thumbnail url of a comic
            pageCount: 0, // number of pages of a comic
            maxPage: 1, // number of pages of a list
        }
        const nodes = this.parseFlight(body)
        const entityLink = /^\/(artists|groups|parodies|characters|tags|languages|categories)\/(\d+)\/?$/

        for (const node of nodes) {
            this.travel(node, (element) => {
                const props = element[3]
                if (page.articles === null && Array.isArray(props.articles)) {
                    page.articles = props.articles
                }
                if (page.slides === null && Array.isArray(props.slides)) {
                    page.slides = props.slides
                }
                const href = this.prop(element, "href")
                let match = href.match(/^\/articles\/(\d+)\/?$/)
                if (match) {
                    page.cards.push(this.parseCard(element, match[1]))
                    return false
                }
                match = href.match(/[?&]articleId=\d+&page=(\d+)/)
                if (match) {
                    page.pageCount = Math.max(page.pageCount, parseInt(match[1]))
                }
                // the extension of the images differs between comics (webp, jpg)
                match = this.prop(element, "src").match(/\/thumbnails\/(\d+|cover)\.[a-z0-9]+$/)
                if (match) {
                    if (match[1] === "cover") {
                        page.cover = page.cover || this.prop(element, "src")
                    } else {
                        page.thumbnails[parseInt(match[1])] = this.prop(element, "src")
                    }
                }
            })
        }

        for (const details of this.findAll(nodes, (e) => this.prop(e, "id") === "article-details")) {
            const h1 = this.findAll(details, (e) => e[1] === "h1")
            if (h1.length > 0) {
                page.title = this.textOf(h1[0][3].children).trim()
            }
            const infos = this.findAll(details, (e) => this.prop(e, "id") === "article-tag-information")
            for (const info of infos) {
                const links = this.findAll(info, (e) => entityLink.test(this.prop(e, "href")))
                for (const link of links) {
                    const match = this.prop(link, "href").match(entityLink)
                    page.entities.push({
                        type: match[1],
                        id: match[2],
                        name: this.textOf(link[3].children).trim(),
                    })
                }
            }
        }

        for (const nav of this.findAll(nodes, (e) => this.prop(e, "aria-label") === "pagination")) {
            const links = this.findAll(nav, (e) => /[?&]page=\d+/.test(this.prop(e, "href")))
            for (const link of links) {
                const number = parseInt(this.prop(link, "href").match(/[?&]page=(\d+)/)[1])
                page.maxPage = Math.max(page.maxPage, number)
            }
        }
        return page
    }

    /**
     * Parse an index page of entities (`/{type}/popular`).
     * @param body {string}
     * @param type {string}
     * @returns {{id: string, name: string}[]}
     */
    parseEntityIndex(body, type) {
        const regex = new RegExp("^/" + type + "/(\\d+)/?$")
        const items = []
        const ids = new Set()
        const links = this.findAll(this.parseFlight(body), (element) => regex.test(this.prop(element, "href")))
        for (const link of links) {
            const id = this.prop(link, "href").match(regex)[1]
            if (ids.has(id)) {
                continue
            }
            ids.add(id)
            // names in the data of the site may end with a line break
            const title = this.prop(link, "title").trim()
            const item = {
                id: id,
                name: title || this.textOf(link[3].children).trim(),
            }
            // React keys of index links contain the canonical English name;
            // the visible text can be a Chinese/Japanese localization.
            if (typeof link[2] === "string" && link[2].trim() && link[2].trim() !== item.name) {
                item.canonicalName = link[2].trim()
            }
            items.push(item)
        }
        return items
    }

    // ------------------------------------------------------- entity search

    /** The server sorts canonical English names, ignoring spaces/hyphens. */
    entityNameCompare(a, b) {
        a = String(a).toLocaleLowerCase().replace(/[\s-]/g, "")
        b = String(b).toLocaleLowerCase().replace(/[\s-]/g, "")
        return a < b ? -1 : a > b ? 1 : 0
    }

    entityNameKey(name) {
        return String(name || "").trim().replace(/\s+/g, " ").toLocaleLowerCase()
    }

    /** `loadData` can be expensive for 10k+ entries, so read each type once. */
    readEntitySearchIndex(type) {
        if (!HentaiPaw.indexTypes.includes(type)) {
            return null
        }
        if (!(type in this._entitySearchIndexes)) {
            const data = this.loadData(this.entitySearchIndexKey + type)
            this._entitySearchIndexes[type] = data !== null && typeof data === "object" ? data : null
        }
        return this._entitySearchIndexes[type]
    }

    saveEntitySearchIndex(type, data) {
        this._entitySearchIndexes[type] = data
        this.saveData(this.entitySearchIndexKey + type, data)
    }

    /** Merge pages and aliases without duplicating entities. */
    mergeEntitySearchIndex(index, items, aliases = []) {
        const known = new Set()
        const merged = []
        for (const item of (index.items || []).concat(items || [])) {
            if (!item || !/^\d+$/.test(String(item.id)) || !String(item.name || "").trim()) {
                continue
            }
            const id = String(item.id)
            if (!known.has(id)) {
                known.add(id)
                const name = String(item.name).trim()
                const mergedItem = { id: id, name: name }
                if (typeof item.canonicalName === "string" && item.canonicalName.trim()
                    && this.entityNameKey(item.canonicalName) !== this.entityNameKey(name)) {
                    mergedItem.canonicalName = item.canonicalName.trim()
                }
                merged.push(mergedItem)
            }
        }
        merged.sort((a, b) => this.entityNameCompare(a.canonicalName || a.name, b.canonicalName || b.name))
        index.items = merged
        const aliasKeys = new Set()
        index.aliases = (index.aliases || []).concat(aliases || []).filter((item) => {
            if (!item || !/^\d+$/.test(String(item.id)) || !String(item.name || "").trim()) {
                return false
            }
            const key = item.id + ":" + this.entityNameKey(item.name)
            if (aliasKeys.has(key)) {
                return false
            }
            aliasKeys.add(key)
            item.id = String(item.id)
            item.name = String(item.name).trim()
            return true
        })
        return index
    }

    /** Detail pages expose extra language names; retain them as aliases. */
    learnEntityAlias(type, id, name) {
        if (!HentaiPaw.indexTypes.includes(type) || !String(name || "").trim()) {
            return
        }
        id = String(id)
        name = String(name).trim()
        this.entityIndex[`${type}:${name}`] = `${type}/${id}`
        this.entityIndex[`${type}:${this.entityNameKey(name)}`] = `${type}/${id}`
        const index = this.readEntitySearchIndex(type)
        if (!index || !Array.isArray(index.items) || !Array.isArray(index.aliases)) {
            return
        }
        if (!index.aliases.some((item) => item.id === id && this.entityNameKey(item.name) === this.entityNameKey(name))) {
            this.mergeEntitySearchIndex(index, [], [{ id: id, name: name }])
            this.saveEntitySearchIndex(type, index)
        }
    }

    /**
     * Explicit full-index build/refresh. Search itself only downloads pages up
     * to the requested name, so this expensive task is never run at startup.
     * A refresh uses a separate key until it has finished successfully; each
     * completed page is a resume checkpoint.
     */
    async buildEntitySearchIndex(type, force = false) {
        if (!HentaiPaw.indexTypes.includes(type)) {
            throw "Invalid entity type"
        }
        if (this._entitySearchTasks[type]) {
            return this._entitySearchTasks[type]
        }
        const task = (async () => {
            const key = this.entitySearchIndexKey + type
            const buildKey = key + ":building"
            const cached = this.readEntitySearchIndex(type)
            if (!force && cached && cached.complete && Array.isArray(cached.items)) {
                return cached
            }
            let index = this.loadData(buildKey)
            if (!index || !Array.isArray(index.items) || !Array.isArray(index.aliases)) {
                index = {
                    items: [], aliases: cached && cached.aliases || [],
                    nextPage: 1, maxPage: 1, complete: false,
                }
            }
            while (index.nextPage <= index.maxPage) {
                const number = index.nextPage
                const body = await this.get(`/${type}?page=${number}`)
                const page = this.parsePage(body)
                const items = this.parseEntityIndex(body, type)
                if (number === 1 && items.length === 0) {
                    throw `Failed to load the ${type} index`
                }
                this.mergeEntitySearchIndex(index, items)
                index.maxPage = page.maxPage
                index.nextPage = number + 1
                // Persist every page: index pages are large, but this task is
                // infrequent and losing even one page needlessly re-requests it.
                this.saveData(buildKey, index)
            }
            index.complete = true
            index.updateTime = Date.now()
            this.saveEntitySearchIndex(type, index)
            this.deleteData(buildKey)
            return index
        })()
        this._entitySearchTasks[type] = task
        try {
            return await task
        } finally {
            delete this._entitySearchTasks[type]
        }
    }

    async updateEntitySearchIndexes(force = false) {
        const result = {}
        const failed = []
        for (const type of HentaiPaw.indexTypes) {
            try {
                result[type] = await this.buildEntitySearchIndex(type, force)
            } catch (e) {
                failed.push(type)
                console.log(`HentaiPaw: failed to index ${type}: ${e}`)
            }
        }
        if (failed.length > 0) {
            throw "Failed to index entities: " + failed.join(", ")
        }
        return result
    }

    /** Exact matches from canonical names and learned aliases. */
    findEntityMatches(type, keyword) {
        const key = this.entityNameKey(keyword)
        const result = []
        const ids = new Set()
        const add = (entity, entityType) => {
            if (!entity || (this.entityNameKey(entity.name) !== key
                && this.entityNameKey(entity.canonicalName) !== key) || ids.has(String(entity.id))) {
                return
            }
            ids.add(String(entity.id))
            result.push({ id: String(entity.id), name: String(entity.name).trim(), type: entityType })
        }
        for (const candidate of HentaiPaw.indexTypes) {
            if (type !== "auto" && type !== candidate) {
                continue
            }
            const index = this.readEntitySearchIndex(candidate)
            if (index) {
                for (const item of (index.items || []).concat(index.aliases || [])) {
                    add(item, candidate)
                }
            }
        }
        return result
    }

    /**
     * Read alphabetical index pages and stop as soon as the target has passed.
     * If an index is already complete, all matches are known without a request.
     */
    async readEntityIndexPages(type, keyword) {
        const cached = this.readEntitySearchIndex(type)
        if (cached && cached.complete && Array.isArray(cached.items)) {
            return {
                items: [], matches: this.findEntityMatches(type, keyword),
                nextPage: cached.maxPage + 1, maxPage: cached.maxPage, complete: true,
                scanBoundary: cached.scanBoundary,
            }
        }
        const target = String(keyword || "").trim()
        const targetKey = this.entityNameKey(target)
        const matches = []
        const items = []
        let number = Math.max(1, cached && cached.nextPage || 1)
        let scanBoundary = cached && cached.scanBoundary
        const scannedItems = cached && Array.isArray(cached.items) ? cached.items : []
        if (!scanBoundary && scannedItems.length > 0) {
            const last = scannedItems[scannedItems.length - 1]
            scanBoundary = last.canonicalName || last.name
        }
        if (number > 1 && (!scanBoundary || this.entityNameCompare(scanBoundary, target) > 0)) {
            number = 1
        }
        let maxPage = Math.max(1, cached && cached.maxPage || 1)
        let complete = false
        let loaded = 0
        // A name lookup is interactive work, not a background index build.
        // Leave the remaining pages for a later lookup or the settings action.
        while (number <= maxPage && loaded < this.maxEntityIndexPagesPerSearch) {
            const body = await this.get(`/${type}?page=${number}`)
            const page = this.parsePage(body)
            const pageItems = this.parseEntityIndex(body, type)
            if (number === 1 && pageItems.length === 0) {
                throw `Failed to load the ${type} index`
            }
            maxPage = page.maxPage
            items.push(...pageItems)
            matches.push(...pageItems.filter((item) => this.entityNameKey(item.name) === targetKey
                || this.entityNameKey(item.canonicalName) === targetKey))
            const last = pageItems[pageItems.length - 1]
            scanBoundary = last ? (last.canonicalName || last.name) : scanBoundary
            number++
            loaded++
            if (matches.length > 0 || (last && this.entityNameCompare(scanBoundary, target) > 0)) {
                break
            }
        }
        complete = number > maxPage
        return {
            items: items,
            matches: matches.map((item) => ({ ...item, type: type })),
            nextPage: number, maxPage: maxPage, complete: complete,
            scanBoundary: scanBoundary,
        }
    }

    /** Resolve an exact entity name, persisting all newly scanned pages. */
    async resolveEntity(type, keyword, search = null) {
        const cached = this.findEntityMatches(type, keyword)
        if (cached.length > 0) {
            return cached
        }
        // Canonical English names are cheap to find in the sorted index.
        // Localized names may sort completely differently, so discover their
        // IDs from related articles instead of scanning the whole index.
        if (this.canUseEntityIndexOrder(keyword)) {
            if (type === "auto") {
                // Without a type hint, related details are both faster and
                // more reliable than trying every large alphabetical index.
                return this.discoverEntitiesFromArticles("auto", keyword, search)
            }
            const result = await this.readEntityIndexPages(type, keyword)
            const old = this.readEntitySearchIndex(type)
            const index = old && Array.isArray(old.items) ? old : {
                items: [], aliases: [], nextPage: 1, maxPage: 1, complete: false,
            }
            this.mergeEntitySearchIndex(index, result.items)
            index.nextPage = Math.max(index.nextPage || 1, result.nextPage)
            index.maxPage = result.maxPage
            index.complete = Boolean(index.complete || result.complete)
            index.scanBoundary = result.scanBoundary
            index.updateTime = Date.now()
            this.saveEntitySearchIndex(type, index)
            if (result.matches.length > 0) {
                return result.matches
            }
        }
        return this.discoverEntitiesFromArticles(type, keyword, search)
    }

    /**
     * Discover entities from details of articles found by the title search.
     * This is the bridge between a localized title (e.g. 乱馬) and an entity
     * whose index only contains another language (e.g. ranma 12 / 乱马½).
     */
    async discoverEntitiesFromArticles(type, keyword, search = null, trustedHint = false) {
        const query = String(keyword || "").trim()
        if (!query) {
            return []
        }
        search = search || this.parsePage(await this.get(`/articles/search?keyword=${encodeURIComponent(query)}&page=1`))
        const candidates = []
        for (const card of search.cards.slice(0, this.maxEntityDiscoveryPages)) {
            candidates.push(card.id)
        }
        if (search.articles !== null) {
            for (const article of search.articles.slice(0, this.maxEntityDiscoveryPages)) {
                if (article && article.id !== undefined && !candidates.includes(String(article.id))) {
                    candidates.push(String(article.id))
                }
            }
        }
        const matches = []
        const seen = new Set()
        const queryKey = this.entityNameKey(query)
        for (const id of candidates) {
            const body = await this.get(`/articles/${id}`)
            if (/<title>\s*404\b/.test(body)) {
                continue
            }
            const page = this.parsePage(body)
            const titleKey = this.entityNameKey(page.title)
            // Search terms can be normalized by the site (e.g. 馬 -> 马).
            // If neither side contains the query, this detail is unrelated.
            if (!trustedHint && !titleKey.includes(queryKey) && !queryKey.includes(titleKey)
                && !this.hasLooseCjkMatch(titleKey, queryKey)) {
                continue
            }
            for (const entity of page.entities) {
                if (type !== "auto" && entity.type !== type) {
                    continue
                }
                if (seen.has(entity.type + ":" + entity.id)) {
                    continue
                }
                const nameKey = this.entityNameKey(entity.name)
                const relevant = (trustedHint && entity.type === type)
                    || entity.type === "parodies"
                    || nameKey.includes(queryKey) || queryKey.includes(nameKey)
                    || this.hasLooseCjkMatch(nameKey, queryKey)
                if (!relevant) {
                    continue
                }
                seen.add(entity.type + ":" + entity.id)
                this.learnEntityAlias(entity.type, entity.id, entity.name)
                this.learnEntityAlias(entity.type, entity.id, query)
                matches.push({ ...entity })
                if (trustedHint) {
                    return matches
                }
            }
        }
        return matches
    }

    /** Tolerate common simplified/traditional variants in title matching. */
    hasLooseCjkMatch(text, query) {
        const variants = {
            "馬": "马", "马": "馬", "亂": "乱", "乱": "亂",
            "髮": "发", "发": "髮", "園": "园", "园": "園",
            "愛": "爱", "爱": "愛", "華": "华", "华": "華",
            "麗": "丽", "丽": "麗", "夢": "梦", "梦": "夢",
        }
        const normalize = (value) => String(value).split("").map((char) => variants[char] || char).join("")
        const a = normalize(this.entityNameKey(text))
        const b = normalize(this.entityNameKey(query))
        return a.length > 0 && b.length > 0 && (a.includes(b) || b.includes(a))
    }

    /**
     * Non-Latin names cannot be compared with the English canonical sorting.
     * A complete cache or detail-page discovery must handle these instead.
     */
    canUseEntityIndexOrder(keyword) {
        return /^[\x00-\x7F]+$/.test(String(keyword || "").trim())
    }

    /**
     * Parse `character:name`, `原作:name`, etc. `character:id:88` and
     * `character:#88` bypass name lookup. Without a prefix all types are tried.
     */
    parseEntityKeyword(keyword) {
        const text = String(keyword || "").trim()
        const match = text.match(/^([a-zA-Z\u3400-\u9fff]+)\s*[:：]\s*(.+)$/)
        const aliases = {
            tag: "tags", tags: "tags", artist: "artists", artists: "artists",
            parody: "parodies", parodies: "parodies", character: "characters",
            characters: "characters", group: "groups", groups: "groups",
            "标签": "tags", "作者": "artists", "原作": "parodies",
            "角色": "characters", "团队": "groups",
        }
        let type = "auto"
        let name = text
        if (match) {
            type = aliases[match[1].toLocaleLowerCase()] || ""
            name = match[2].trim()
        }
        const id = name.match(/^(?:#|id\s*[:：]\s*)(\d+)$/i)
        return { type: type, name: id ? "" : name, id: id ? id[1] : "" }
    }

    // ---------------------------------------------------------------- comics

    coverUrl(id, thumbnail) {
        if (typeof thumbnail === "string" && thumbnail !== "") {
            return this.cdnBase + "/" + thumbnail.replace(/^\/+/, "")
        }
        return `${this.cdnBase}/${id}/thumbnails/cover.webp`
    }

    languageName(name) {
        return name ? this.translate(name) : ""
    }

    /**
     * Create a comic from a raw article object.
     * @param item {{id: number|string, attributes: object}}
     * @returns {Comic}
     */
    parseArticle(item) {
        const attrs = (item && item.attributes) || {}
        const id = String(item.id)
        return new Comic({
            id: id,
            title: attrs.title || id,
            subtitle: "",
            cover: this.coverUrl(id, attrs.thumbnail),
            tags: [],
            description: "",
            language: this.languageName(HentaiPaw.languageIds[attrs.language_id]),
        })
    }

    /**
     * Create a comic from a comic card rendered as elements.
     * @param card {object} - result of parseCard
     * @returns {Comic}
     */
    parseComicCard(card) {
        let language = HentaiPaw.flagLanguages[card.flag]
        if (!language) {
            // the alt of the cover is "title, language"
            const match = card.alt.match(/, ([^,]+)$/)
            language = match ? match[1] : ""
        }
        return new Comic({
            id: card.id,
            title: card.title || card.id,
            subtitle: "",
            cover: card.cover,
            tags: [],
            description: "",
            language: this.languageName(language),
        })
    }

    /**
     * Comics of a parsed page. Raw article objects are preferred over cards.
     * @param page {object} - result of parsePage
     * @returns {Comic[]}
     */
    parseArticles(page) {
        if (page.articles !== null && page.articles.length > 0) {
            return page.articles
                .filter((item) => item && item.id !== null && item.id !== undefined)
                .map((item) => this.parseArticle(item))
        }
        return page.cards.map((card) => this.parseComicCard(card))
    }

    /**
     * Load a page of a comic list
     * @param path {string}
     * @returns {Promise<{comics: Comic[], maxPage: number}>}
     */
    async loadList(path) {
        const page = this.parsePage(await this.get(path))
        return {
            comics: this.parseArticles(page),
            maxPage: page.maxPage,
        }
    }

    // -------------------------------------------------------------- explore

    // explore page list
    explore = [
        {
            title: "HentaiPaw",

            /// multiPartPage or multiPageComicList or mixed
            type: "mixed",

            /**
             * load function. The first page has the trending comics on its top.
             * @param page {number} - index, 0-based
             * @returns {Promise<{data: [], maxPage: number}>}
             */
            load: async (page) => {
                const result = this.parsePage(await this.get(`/?page=${page + 1}`))
                const data = []
                if (page === 0 && result.cards.length > 0) {
                    data.push({
                        title: this.translate("Trending"),
                        comics: result.cards.map((card) => this.parseComicCard(card)),
                    })
                }
                data.push(this.parseArticles(result))
                return {
                    data: data,
                    maxPage: result.maxPage,
                }
            },
        },
    ]

    // ------------------------------------------------------------ category

    /**
     * Cached entity lists of the category page
     * @returns {object|null}
     */
    categoryIndex() {
        const data = this.loadData(this.categoryIndexKey)
        return data !== null && typeof data === "object" ? data : null
    }

    /**
     * Load the entity lists of the category page from `/{type}/popular`.
     * They are only reloaded when they are expired.
     * @param force {boolean} - reload them even if they are not expired
     * @returns {Promise<object>}
     */
    async updateCategoryIndex(force) {
        const cached = this.categoryIndex()
        const now = Date.now()
        if (!force && cached !== null) {
            const valid = typeof cached.updateTime === "number"
                && now - cached.updateTime < this.categoryIndexTtl
                && HentaiPaw.indexTypes.every((type) => Array.isArray(cached[type]))
            const tried = typeof cached.attemptTime === "number"
                && now - cached.attemptTime < this.categoryIndexRetryGap
            if (valid || tried) {
                return cached
            }
        }
        const data = {
            updateTime: force ? 0 : ((cached && cached.updateTime) || 0),
            attemptTime: now,
        }
        const failed = []
        for (const type of HentaiPaw.indexTypes) {
            try {
                const body = await this.get(`/${type}/popular`)
                data[type] = this.parseEntityIndex(body, type).slice(0, this.maxCategoryItems)
            } catch (e) {
                // keep the previous list of the type
                failed.push(type)
                data[type] = (cached && Array.isArray(cached[type])) ? cached[type] : []
                if (force) {
                    console.log("HentaiPaw: failed to load /" + type + "/popular: " + e)
                }
            }
        }
        if (failed.length === 0) {
            data.updateTime = now
        }
        this.saveData(this.categoryIndexKey, data)
        if (force && failed.length > 0) {
            throw "Failed to load entities: " + failed.join(", ")
        }
        return data
    }

    /**
     * Categories of a part of the category page, see `category`
     * @param type {string}
     * @returns {{label: string, target: object}[]}
     */
    loadCategoryIndex(type) {
        const data = this.categoryIndex()
        const items = (data && data[type]) || []
        return items.map((item) => ({
            label: item.name,
            target: {
                page: "category",
                attributes: {
                    category: item.name,
                    param: `${type}/${item.id}`,
                },
            },
        }))
    }

    get category() {
        const item = (name, param) => ({
            label: name,
            target: {
                page: "category",
                attributes: {
                    category: name,
                    param: param,
                },
            },
        })
        const part = (name, entries, type) => ({
            name: this.translate(name),
            type: "fixed",
            categories: entries.map(([id, label]) => item(this.translate(label), `${type}/${id}`)),
        })
        const dynamic = (name, type) => ({
            name: this.translate(name),
            type: "dynamic",
            loader: () => this.loadCategoryIndex(type),
        })
        return {
            title: "HentaiPaw",
            parts: [
                part("Categories", HentaiPaw.categories, "categories"),
                part("Languages", HentaiPaw.languages, "languages"),
                dynamic("Popular Tags", "tags"),
                dynamic("Popular Parodies", "parodies"),
                dynamic("Popular Artists", "artists"),
                dynamic("Popular Characters", "characters"),
                dynamic("Popular Groups", "groups"),
            ],
            enableRankingPage: true,
        }
    }

    /// category comic loading related
    categoryComics = {
        /**
         * load comics of a category
         * @param category {string} - category name
         * @param param {string?} - category param, `type/id`
         * @param options {string[]} - options from optionLoader
         * @param page {number} - page number
         * @returns {Promise<{comics: Comic[], maxPage: number}>}
         */
        load: async (category, param, options, page) => {
            const match = typeof param === "string"
                ? param.match(/^(artists|groups|parodies|characters|tags|languages|categories)\/(\d+)$/)
                : null
            if (!match) {
                throw "Invalid category"
            }
            let path = `/${param}?page=${page || 1}`
            if (Array.isArray(options) && options[0] === "popular") {
                path += "&type=popular"
            }
            return this.loadList(path)
        },
        optionLoader: async (category, param) => {
            return [
                {
                    label: "Sort",
                    options: ["new-Newest", "popular-Popular"],
                },
            ]
        },
        ranking: {
            options: [
                "daily-Daily",
                "weekly-Weekly",
                "monthly-Monthly",
                "all_time-All Time",
            ],
            /**
             * load ranking comics
             * @param option {string} - option from options
             * @param page {number} - page number
             * @returns {Promise<{comics: Comic[], maxPage: number}>}
             */
            load: async (option, page) => {
                const period = ["daily", "weekly", "monthly", "all_time"].includes(option)
                    ? option
                    : "daily"
                return this.loadList(`/articles/rank?t=${period}&page=${page || 1}`)
            },
        },
    }

    /// search related
    search = {
        // Only loadNext is defined: Venera prefers load when both exist, but
        // a cursor is required to retain resolved entities between pages.
        /**
         * @param next {string|null} JSON cursor created by this source
         * @returns {Promise<{comics: Comic[], next: string|null}>}
         */
        loadNext: async (keyword, options, next) => {
            return this.loadSearch(keyword, options, 1, next)
        },

        // Search mode is deliberately before sort, so it is easy to find.
        optionList: [
            {
                label: "Search Type",
                options: [
                    "articles-Articles",
                    "entities-Entities",
                    "characters-Characters",
                    "parodies-Parodies",
                    "artists-Artists",
                    "tags-Tags",
                    "groups-Groups",
                ],
            },
            {
                label: "Sort",
                options: ["new-Newest", "popular-Popular"],
            },
        ],

        enableTagsSuggestions: false,
    }

    /**
     * Load either an article title search or the complete list of an entity.
     * Entity mode is exact-match to avoid returning unrelated works. Multiple
     * same-name entities are merged and paginated in the cursor.
     */
    loadSearch = async (keyword, options, page, next) => {
        const opts = Array.isArray(options) ? options : []
        let mode = opts[0] || "articles"
        let sort = opts[1] || "new"
        if (["new", "popular"].includes(mode)) {
            const oldSort = mode
            mode = opts[1] || "articles"
            sort = oldSort
        }
        if (!["articles", "entities", "characters", "parodies", "artists", "tags", "groups"].includes(mode)) {
            mode = "articles"
        }
        sort = sort === "popular" ? "popular" : "new"
        const query = this.parseEntityKeyword(keyword)
        if (query.type === "" && mode !== "articles") {
            throw this.translate("Unknown search namespace")
        }
        if (query.type !== "auto" && query.type !== "") {
            mode = query.type
        }
        const isEntity = mode !== "articles" || query.type !== "auto" || query.id !== ""
        if (!isEntity) {
            // A plain numeric cursor lets Venera request subsequent pages
            // without replaying the first page or maintaining hidden state.
            const number = next === null ? (page || 1) : parseInt(next)
            if (!Number.isInteger(number) || number < 1) {
                throw this.translate("Invalid search cursor")
            }
            let path = `/articles/search?keyword=${encodeURIComponent(keyword || "")}&page=${number}`
            if (sort === "popular") {
                path += "&type=popular"
            }
            const result = await this.loadList(path)
            return {
                comics: result.comics,
                maxPage: result.maxPage,
                next: number < result.maxPage ? String(number + 1) : null,
            }
        }

        if (query.id !== "" && query.type === "auto" && mode === "articles") {
            throw this.translate("Entity namespace required")
        }
        if (next) {
            let cursor
            try {
                cursor = JSON.parse(next)
            } catch (e) {
                throw this.translate("Invalid search cursor")
            }
            if (cursor && cursor.v === 2) {
                if (cursor.keyword !== String(keyword) || cursor.mode !== mode || cursor.sort !== sort
                    || !Number.isInteger(cursor.fallbackPage) || cursor.fallbackPage < 1
                    || !Number.isInteger(cursor.maxPage) || cursor.fallbackPage > cursor.maxPage) {
                    throw this.translate("Invalid search cursor")
                }
                const result = await this.loadList(`/articles/search?keyword=${encodeURIComponent(query.name)}&page=${cursor.fallbackPage}${sort === "popular" ? "&type=popular" : ""}`)
                const page = cursor.fallbackPage + 1
                return {
                    comics: result.comics,
                    next: page <= cursor.maxPage ? JSON.stringify({
                        v: 2, keyword: String(keyword), mode: mode, sort: sort,
                        fallbackPage: page, maxPage: cursor.maxPage,
                    }) : null,
                }
            }
        }
        const state = next ? this.decodeSearchCursor(next, keyword, mode, sort) : null
        let entities = state ? state.entities : []
        let titleSearch = null
        if (!state) {
            if (query.id !== "") {
                const type = query.type !== "auto" ? query.type : mode
                entities = [{ id: query.id, name: String(keyword).trim(), type: type }]
            } else {
                if (!query.name) {
                    throw this.translate("Entity name required")
                }
                const searchType = mode === "articles" || mode === "entities" ? "auto" : mode
                entities = this.findEntityMatches(searchType, query.name)
                if (entities.length === 0) {
                    const hint = HentaiPaw.entityAliasHints[String(query.name).trim()]
                    if (hint && hint.name !== query.name && (searchType === "auto" || searchType === hint.type)) {
                        const hintedSearch = this.parsePage(await this.get(`/articles/search?keyword=${encodeURIComponent(hint.name)}&page=1${sort === "popular" ? "&type=popular" : ""}`))
                        entities = await this.discoverEntitiesFromArticles(hint.type, hint.name, hintedSearch, true)
                        if (entities.length > 0) {
                            for (const entity of entities) {
                                this.learnEntityAlias(entity.type, entity.id, query.name)
                            }
                        }
                    }
                }
                if (entities.length === 0) {
                    titleSearch = this.parsePage(await this.get(`/articles/search?keyword=${encodeURIComponent(query.name)}&page=1${sort === "popular" ? "&type=popular" : ""}`))
                    entities = await this.resolveEntity(searchType, query.name, titleSearch)
                }
            }
            if (entities.length === 0) {
                // Always finish with useful results. An entity name can be a
                // localized spelling that is absent from every public index.
                const fallback = titleSearch ? {
                    comics: this.parseArticles(titleSearch), maxPage: titleSearch.maxPage,
                } : await this.loadList(`/articles/search?keyword=${encodeURIComponent(query.name)}&page=1${sort === "popular" ? "&type=popular" : ""}`)
                return {
                    comics: fallback.comics,
                    next: fallback.maxPage > 1 ? JSON.stringify({
                        v: 2, keyword: String(keyword), mode: mode, sort: sort,
                        fallbackPage: 2, maxPage: fallback.maxPage,
                    }) : null,
                }
            }
            entities = entities.map((entity) => ({
                id: String(entity.id), name: entity.name, type: entity.type,
                page: 1, maxPage: 1, done: false,
            }))
        }
        const sortSuffix = sort === "popular" ? "&type=popular" : ""
        const comics = []
        const seen = new Set()
        let pagesLoaded = 0
        while (comics.length < 30 && pagesLoaded < 5) {
            let selected = null
            for (const entity of entities) {
                if (!entity.done) {
                    selected = entity
                    break
                }
            }
            if (!selected) {
                break
            }
            const result = await this.loadList(`/${selected.type}/${selected.id}?page=${selected.page}${sortSuffix}`)
            selected.maxPage = Math.max(selected.maxPage || 1, result.maxPage)
            for (const comic of result.comics) {
                if (!seen.has(comic.id)) {
                    seen.add(comic.id)
                    comics.push(comic)
                }
            }
            selected.page++
            selected.done = selected.page > selected.maxPage || result.comics.length === 0
            pagesLoaded++
        }
        const hasMore = entities.some((entity) => !entity.done)
        const nextCursor = hasMore ? JSON.stringify({
            v: 1, keyword: String(keyword), mode: mode, sort: sort, entities: entities,
        }) : null
        if (next === null) {
            return { comics: comics, maxPage: hasMore ? 2 : 1, next: nextCursor }
        }
        return { comics: comics, next: nextCursor }
    }

    decodeSearchCursor(next, keyword, mode, sort) {
        let state
        try {
            state = JSON.parse(next)
        } catch (e) {
            throw this.translate("Invalid search cursor")
        }
        if (!state || state.v !== 1 || state.keyword !== String(keyword)
            || state.mode !== mode || state.sort !== sort || !Array.isArray(state.entities)
            || !state.entities.every((entity) => entity && HentaiPaw.indexTypes.includes(entity.type)
                && /^\d+$/.test(String(entity.id)) && Number.isInteger(entity.page) && entity.page > 0
                && Number.isInteger(entity.maxPage) && entity.maxPage > 0 && typeof entity.done === "boolean")) {
            throw this.translate("Invalid search cursor")
        }
        return state
    }

    /// single comic related
    comic = {
        /**
         * load comic info
         * @param id {string}
         * @returns {Promise<ComicDetails>}
         */
        loadInfo: async (id) => {
            id = String(id).replace(/\D/g, "")
            if (id === "") {
                throw "Invalid comic id"
            }
            const body = await this.get(`/articles/${id}`)
            if (/<title>\s*404\b/.test(body)) {
                throw this.translate("Comic not found")
            }
            const page = this.parsePage(body)

            const tags = new Map()
            let artist = ""
            for (const type in HentaiPaw.entityTypes) {
                const entities = page.entities.filter((entity) => entity.type === type)
                if (entities.length === 0) {
                    continue
                }
                for (const entity of entities) {
                    this.learnEntityAlias(type, entity.id, entity.name)
                }
                tags.set(this.translate(HentaiPaw.entityTypes[type]), entities.map((entity) => entity.name))
                if (type === "artists") {
                    artist = entities[0].name
                }
            }

            // the extension of the pages is the one of the images listed in the page
            const extension = (page.cover.match(/\.([a-z0-9]+)$/) || [])[1] || "webp"
            const thumbnails = []
            for (let i = 1; i <= page.pageCount; i++) {
                thumbnails.push(page.thumbnails[i] || `${this.cdnBase}/${id}/thumbnails/${i}.${extension}`)
            }
            const recommend = []
            for (const card of page.cards) {
                if (card.id !== id && recommend.length < 30) {
                    recommend.push(this.parseComicCard(card))
                }
            }

            return new ComicDetails({
                title: page.title || id,
                subtitle: artist,
                cover: page.cover || this.coverUrl(id),
                tags: tags,
                chapters: null,
                thumbnails: thumbnails,
                recommend: recommend,
                url: `${this.baseUrl}/articles/${id}`,
                maxPage: page.pageCount,
            })
        },
        /**
         * load images of the comic
         * @param comicId {string}
         * @param epId {string?}
         * @returns {Promise<{images: string[]}>}
         */
        loadEp: async (comicId, epId) => {
            const body = await this.get(`/viewer?articleId=${String(comicId).replace(/\D/g, "")}&page=1`)
            const slides = this.parsePage(body).slides
            const images = []
            if (slides !== null) {
                for (const slide of slides) {
                    // Only absolute urls can be fetched. The app does not skip
                    // an image it cannot download, it fails the completeness
                    // check of the whole comic with it, so an entry that is
                    // never going to be downloadable has to be left out here.
                    if (slide && typeof slide.src === "string" && this.isImageUrl(slide.src)) {
                        images.push(slide.src)
                    }
                }
            }
            if (images.length === 0) {
                throw this.translate("Failed to load images")
            }
            return { images: images }
        },
        /**
         * provide configs for an image loading
         * @param url
         * @param comicId
         * @param epId
         * @returns {ImageLoadingConfig | Promise<ImageLoadingConfig>}
         */
        onImageLoad: (url, comicId, epId) => {
            // The app only fills in its own browser user agent when a source
            // returns no header at all, so it has to be sent here as well.
            // Without it every page is requested as "venera/<version>", which
            // the cdn can refuse. One refused page is enough to make the whole
            // download fail its completeness check, and a comic that failed
            // that check never reaches the library.
            return {
                headers: {
                    "Referer": this.baseUrl + "/",
                    "User-Agent": this.imageUserAgent,
                },
            }
        },
        // {string?} - regex string, used to identify comic id from user input
        idMatch: "^\\d+$",
        /**
         * Handle tag click event. The tag leads to the comics of the entity when
         * its id is known, otherwise it is used as a search keyword.
         * @param namespace {string}
         * @param tag {string}
         * @returns {PageJumpTarget}
         */
        onClickTag: (namespace, tag) => {
            let param = null
            for (const type in HentaiPaw.entityTypes) {
                const label = HentaiPaw.entityTypes[type]
                if (namespace === label || namespace === this.translate(label)) {
                    param = this.entityIndex[`${type}:${tag}`]
                        || this.entityIndex[`${type}:${this.entityNameKey(tag)}`]
                    break
                }
            }
            if (param) {
                return {
                    page: "category",
                    attributes: {
                        category: tag,
                        param: param,
                    },
                }
            }
            return {
                page: "search",
                attributes: {
                    text: tag,
                },
            }
        },
        link: {
            domains: [
                "zh.hentaipaw.com",
                "hentaipaw.com",
                "www.hentaipaw.com",
            ],
            /**
             * parse url to comic id
             * @param url {string}
             * @returns {string | null}
             */
            linkToId: (url) => {
                const match = url.match(/\/articles\/(\d+)/)
                return match ? match[1] : null
            },
        },
        enableTagsTranslate: false,
    }

    settings = {
        buildEntitySearchIndex: {
            title: "Build entity search index",
            type: "callback",
            buttonText: "Build",
            callback: async () => {
                try {
                    await this.updateEntitySearchIndexes(false)
                    UI.showMessage(this.translate("Entity search index updated"))
                } catch (e) {
                    UI.showMessage(this.translate("Failed to build entity search index"))
                }
            },
        },
        rebuildEntitySearchIndex: {
            title: "Rebuild entity search index",
            type: "callback",
            buttonText: "Rebuild",
            callback: async () => {
                try {
                    await this.updateEntitySearchIndexes(true)
                    UI.showMessage(this.translate("Entity search index updated"))
                } catch (e) {
                    UI.showMessage(this.translate("Failed to build entity search index"))
                }
            },
        },
        updateEntities: {
            title: "Update category data",
            type: "callback",
            buttonText: "Update",
            /**
             * Load the entity lists of the category page
             * @returns {Promise<void>}
             */
            callback: async () => {
                try {
                    await this.updateCategoryIndex(true)
                    UI.showMessage(this.translate("Category data updated"))
                } catch (e) {
                    UI.showMessage(this.translate("Failed to update category data"))
                }
            },
        },
    }

    translation = {
        "zh_CN": {
            "Trending": "趋势排名",
            "Newest": "更新排序",
            "Popular": "人气排序",
            "Sort": "排序",
            "Daily": "每日",
            "Weekly": "每周",
            "Monthly": "每月",
            "All Time": "总排行",
            "Artists": "作者",
            "Groups": "团队",
            "Parodies": "原作",
            "Characters": "角色",
            "Tags": "标签",
            "Languages": "语言",
            "Categories": "类别",
            "Popular Tags": "热门标签",
            "Popular Parodies": "热门原作",
            "Popular Artists": "热门作者",
            "Popular Characters": "热门角色",
            "Popular Groups": "热门团队",
            "Japanese": "日语",
            "English": "英语",
            "Chinese": "中文",
            "Korean": "韩语",
            "Spanish": "西班牙语",
            "Doujinshi": "同人志",
            "Manga": "漫画",
            "Artist CG": "艺术家CG",
            "Game CG": "游戏CG",
            "Image Set": "画集",
            "Anime": "动漫",
            "Update category data": "更新分类数据",
            "Update": "更新",
            "Category data updated": "分类数据已更新",
            "Failed to update category data": "更新分类数据失败，请稍后重试",
            "Comic not found": "漫画不存在",
            "Failed to load images": "加载图片失败",
            "Search Type": "搜索类型",
            "Articles": "作品",
            "Entities": "自动实体",
            "Characters": "角色",
            "Parodies": "原作",
            "Artists": "作者",
            "Tags": "标签",
            "Groups": "团队",
            "Build entity search index": "建立实体搜索索引",
            "Rebuild entity search index": "重建实体搜索索引",
            "Build": "建立",
            "Rebuild": "重建",
            "Entity search index updated": "实体搜索索引已更新",
            "Failed to build entity search index": "索引建立失败，进度已保存，可稍后重试",
            "Entity not found": "未找到完全匹配的实体，请检查名称或先建立索引",
            "Entity name required": "请输入实体名称",
            "Entity namespace required": "请指定角色、作者、原作、标签或团队",
            "Unknown search namespace": "未知的搜索命名空间",
            "Invalid search cursor": "搜索游标无效，请重新搜索"
        },
        "zh_TW": {
            "Trending": "趨勢排名",
            "Newest": "更新排序",
            "Popular": "人氣排序",
            "Sort": "排序",
            "Daily": "每日",
            "Weekly": "每週",
            "Monthly": "每月",
            "All Time": "總排行",
            "Artists": "作者",
            "Groups": "團隊",
            "Parodies": "原作",
            "Characters": "角色",
            "Tags": "標籤",
            "Languages": "語言",
            "Categories": "類別",
            "Popular Tags": "熱門標籤",
            "Popular Parodies": "熱門原作",
            "Popular Artists": "熱門作者",
            "Popular Characters": "熱門角色",
            "Popular Groups": "熱門團隊",
            "Japanese": "日語",
            "English": "英語",
            "Chinese": "中文",
            "Korean": "韓語",
            "Spanish": "西班牙語",
            "Doujinshi": "同人誌",
            "Manga": "漫畫",
            "Artist CG": "藝術家CG",
            "Game CG": "遊戲CG",
            "Image Set": "畫集",
            "Anime": "動漫",
            "Update category data": "更新分類資料",
            "Update": "更新",
            "Category data updated": "分類資料已更新",
            "Failed to update category data": "更新分類資料失敗，請稍後重試",
            "Comic not found": "漫畫不存在",
            "Failed to load images": "載入圖片失敗",
            "Search Type": "搜尋類型",
            "Articles": "作品",
            "Entities": "自動實體",
            "Characters": "角色",
            "Parodies": "原作",
            "Artists": "作者",
            "Tags": "標籤",
            "Groups": "團隊",
            "Build entity search index": "建立實體搜尋索引",
            "Rebuild entity search index": "重建實體搜尋索引",
            "Build": "建立",
            "Rebuild": "重建",
            "Entity search index updated": "實體搜尋索引已更新",
            "Failed to build entity search index": "索引建立失敗，進度已儲存，可稍後重試",
            "Entity not found": "未找到完全符合的實體，請檢查名稱或先建立索引",
            "Entity name required": "請輸入實體名稱",
            "Entity namespace required": "請指定角色、作者、原作、標籤或團隊",
            "Unknown search namespace": "未知的搜尋命名空間",
            "Invalid search cursor": "搜尋游標無效，請重新搜尋"
        },
    }
}
