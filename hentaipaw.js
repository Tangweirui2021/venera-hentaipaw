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

    version = "1.0.0"

    minAppVersion = "1.6.0"

    // update url
    url = "https://cdn.jsdelivr.net/gh/OWNER/REPO@main/hentaipaw.js"

    baseUrl = "https://zh.hentaipaw.com"

    cdnBase = "https://cdn.imagedeliveries.com"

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
            items.push({
                id: id,
                name: title || this.textOf(link[3].children).trim(),
            })
        }
        return items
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
        /**
         * load search result
         * @param keyword {string}
         * @param options {(string | null)[]} - options from optionList
         * @param page {number}
         * @returns {Promise<{comics: Comic[], maxPage: number}>}
         */
        load: async (keyword, options, page) => {
            let path = `/articles/search?keyword=${encodeURIComponent(keyword || "")}&page=${page || 1}`
            if (Array.isArray(options) && options[0] === "popular") {
                path += "&type=popular"
            }
            return this.loadList(path)
        },
        optionList: [
            {
                label: "Sort",
                options: ["new-Newest", "popular-Popular"],
            },
        ],
        enableTagsSuggestions: false,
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
                    this.entityIndex[`${type}:${entity.name}`] = `${type}/${entity.id}`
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
                    if (slide && typeof slide.src === "string") {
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
            return {
                headers: { "Referer": this.baseUrl + "/" },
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
        },
    }
}
