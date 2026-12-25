// Test suite for hentaipaw.js
//
// It runs in Node (test/run.js) and in QuickJS (test/quickjs.js), so it only
// uses what both engines support. The output never contains the content of
// the site: only ids, counts and lengths.

function createSuite() {
    const result = { checks: 0, failures: [] }
    let log = () => {}

    function check(condition, what) {
        result.checks++
        if (!condition) {
            result.failures.push(what)
            log("  FAIL  " + what)
        }
    }

    /** description of a value, never containing the content of the site */
    function describe(value) {
        if (typeof value === "string") {
            return value.length <= 12 ? JSON.stringify(value) : "<string of " + value.length + " chars>"
        }
        if (Array.isArray(value)) {
            return "<array of " + value.length + " items>"
        }
        if (value !== null && typeof value === "object") {
            const keys = []
            for (const key in value) {
                keys.push(key)
            }
            return "<object with keys " + keys.join(",") + ">"
        }
        return String(value)
    }

    function same(actual, expected, what) {
        check(actual === expected, what + ": expected " + describe(expected) + ", got " + describe(actual))
    }

    /** length of a string, so that content is never printed */
    function len(value) {
        return typeof value === "string" ? value.length : -1
    }

    function checkComics(comics, minCount, fromJson) {
        check(Array.isArray(comics), "comics is an array")
        check(comics.length >= minCount, "at least " + minCount + " comics, got " + comics.length)
        for (const comic of comics) {
            check(typeof comic.id === "string" && /^\d+$/.test(comic.id), "comic.id is a string of digits")
            check(len(comic.title) > 0, "comic.title is not empty")
            same(typeof comic.cover, "string", "comic.cover type")
            check(/^https:\/\/cdn\.imagedeliveries\.com\/\d+\/thumbnails\/cover\.[a-z]+$/.test(comic.cover), "comic.cover is a cover url")
            same(Array.isArray(comic.tags), true, "comic.tags is an array")
            if (fromJson) {
                same(typeof comic.language, "string", "comic.language type")
            }
        }
        return comics.length
    }

    function checkList(list, minCount, minMaxPage) {
        checkComics(list.comics, minCount)
        check(Number.isInteger(list.maxPage) && list.maxPage >= minMaxPage, "maxPage >= " + minMaxPage + ", got " + list.maxPage)
    }

    function reach(fetchUrl, url, what) {
        return fetchUrl(url).then((response) => {
            same(response.status, 200, what)
            return response
        })
    }

    /** the pages of the site are read from files instead of being requested */
    async function runOffline(source, readPage, has) {
        const requestPage = source.get
        try {
            await runOfflinePages(source, readPage, has)
        } finally {
            source.get = requestPage
        }
    }

    /**
     * Network-independent tests for the requests of the images.
     *
     * The app only fills in its own browser user agent when a source returns
     * no header at all, so a source that sends a referer has to send the user
     * agent itself. And a page it cannot fetch is not skipped by the app, it
     * fails the completeness check of the whole comic with it, so a url that
     * is never going to be downloadable must not reach the app.
     */
    async function runImageConfig(source) {
        log("[unit: image requests]")
        const headers = source.comic.onImageLoad("https://cdn.example/1.webp", "1", null).headers
        same(typeof headers, "object", "onImageLoad returns headers")
        same(headers["Referer"], source.baseUrl + "/", "onImageLoad referer")
        check(
            typeof headers["User-Agent"] === "string" && /^Mozilla\/5\.0 \(/.test(headers["User-Agent"]),
            "onImageLoad sends a browser user agent"
        )

        same(source.isImageUrl("https://cdn.example/1.webp"), true, "absolute https url")
        same(source.isImageUrl("http://cdn.example/1.webp"), true, "absolute http url")
        same(source.isImageUrl("//cdn.example/3.webp"), false, "protocol relative url")
        same(source.isImageUrl("/2.webp"), false, "relative url")
        same(source.isImageUrl(""), false, "empty url")
        same(source.isImageUrl(null), false, "null url")
        same(source.isImageUrl(undefined), false, "missing url")

        const oldGet = source.get
        const oldParsePage = source.parsePage
        try {
            source.get = () => Promise.resolve("<viewer>")
            source.parsePage = () => ({
                slides: [
                    { src: "https://cdn.example/1.webp" },
                    { src: "" },
                    { src: "/2.webp" },
                    { src: "//cdn.example/3.webp" },
                    null,
                    {},
                    { src: 7 },
                    { src: "https://cdn.example/4.webp" },
                ],
            })
            const ep = await source.comic.loadEp("4330719")
            same(ep.images.length, 2, "only fetchable urls are kept")
            same(ep.images.join("|"), "https://cdn.example/1.webp|https://cdn.example/4.webp", "kept urls")

            // A comic without a single page is an error, not a download that
            // completes with nothing in it.
            source.parsePage = () => ({ slides: [{ src: "" }] })
            await source.comic.loadEp("4330719")
            check(false, "a comic without a fetchable page throws")
        } catch (e) {
            check(typeof e === "string" && e.length > 0, "a comic without a fetchable page throws")
        } finally {
            source.get = oldGet
            source.parsePage = oldParsePage
        }
    }

    /** Network-independent tests for entity search and cursor handling. */
    function runUnit(source) {
        log("[unit: entity search]")
        const parsed = source.parseEntityKeyword("角色: Aether")
        same(parsed.type, "characters", "Chinese entity namespace")
        same(parsed.name, "Aether", "entity name")
        same(source.parseEntityKeyword("character:#88").id, "88", "explicit entity id")
        same(source.parseEntityKeyword("unknown:value").type, "", "invalid namespace")
        same(source.entityNameKey("  A   B "), "a b", "name normalization")
        same(source.entityNameCompare("ai-chan", "aika") < 0, true, "canonical name sorting")

        const index = { items: [], aliases: [] }
        source.mergeEntitySearchIndex(index, [
            { id: "2", name: "本地名", canonicalName: "canonical" },
            { id: "1", name: "a" },
            { id: "2", name: "duplicate" },
        ], [{ id: "2", name: "另一个名字" }])
        same(index.items.length, 2, "entity IDs are deduplicated")
        same(index.items[0].id, "1", "canonical sort")
        same(index.aliases.length, 1, "aliases are stored")

        // Avoid loadData/saveData in this test: the host test shim is already
        // covered by the persistence tests below.
        source._entitySearchIndexes.characters = index
        const matches = source.findEntityMatches("characters", "CANONICAL")
        same(matches.length, 1, "canonical English alias match")
        same(matches[0].id, "2", "matched entity ID")
        same(source.findEntityMatches("characters", "另一个名字").length, 1, "learned alias match")
    }

    async function runSearchMock(source) {
        log("[unit: entity cursors]")
        const oldGet = source.get
        const oldIndexes = source._entitySearchIndexes
        const requests = []
        const articles = (start, count) => Array.from({ length: count }, (_, i) => ({
            id: start + i,
            attributes: { title: "x", thumbnail: "x/cover.webp", language_id: 3 },
        }))
        const listPage = (start, count, last) => `1:${JSON.stringify(["$", "div", null, {
            articles: articles(start, count),
            children: ["$", "nav", null, { "aria-label": "pagination", children: ["$", "a", null, { href: "/x?page=" + last }] }],
        }])}`
        const entityPage = (items, last) => `1:${JSON.stringify(["$", "div", null, { children: [
            items.map((item) => ["$", "a", item.canonicalName || item.name, { href: "/" + item.type + "/" + item.id, title: item.name }]),
            ["$", "nav", null, { "aria-label": "pagination", children: ["$", "a", null, { href: "/x?page=" + last }] }],
        ] }])}`
        const pages = {
            "/articles/search?keyword=aether&page=1": listPage(100, 30, 2),
            "/characters?page=1": entityPage([{ id: "88", name: "aether", type: "characters" }], 3),
            "/characters/88?page=1": listPage(100, 30, 2),
            "/characters/88?page=2": listPage(200, 10, 2),
            "/characters/88?page=1&type=popular": listPage(300, 30, 1),
            "/articles/search?keyword=comedy&page=1": listPage(400, 30, 2),
            "/articles/search?keyword=comedy&page=2": listPage(500, 2, 2),
        }
        source._entitySearchIndexes = {}
        source.get = async (path) => {
            requests.push(path)
            if (!(path in pages)) throw "Unexpected mock path: " + path
            return pages[path]
        }
        try {
            const first = await source.search.loadNext("aether", ["characters", "new"], null)
            same(first.comics.length, 30, "entity first page uses entity list")
            same(first.comics[0].id, "100", "entity article ID")
            check(first.next !== null, "entity cursor is returned")
            same(requests.join(","), "/articles/search?keyword=aether&page=1,/characters?page=1,/characters/88?page=1", "fallback, one index lookup and one article page")
            const second = await source.search.loadNext("aether", ["characters", "new"], first.next)
            same(second.comics.length, 10, "entity second page")
            same(second.comics[0].id, "200", "entity second page article ID")
            same(second.next, null, "entity last page cursor")
            same(requests.length, 4, "pagination does not rescan index")
            const cached = await source.search.loadNext("AETHER", ["characters", "popular"], null)
            same(cached.comics[0].id, "300", "popular entity search")
            same(requests.length, 5, "cached entity match avoids index request")
            const plain = await source.search.loadNext("comedy", ["articles", "new"], null)
            same(plain.comics[0].id, "400", "ordinary article search")
            same(plain.next, "2", "plain search numeric cursor")
            const plain2 = await source.search.loadNext("comedy", ["articles", "new"], plain.next)
            same(plain2.comics[0].id, "500", "plain search next page")
            same(plain2.next, null, "plain search last page")
            let invalid = false
            try {
                await source.search.loadNext("aether", ["characters", "new"], '{"v":1}')
            } catch (e) {
                invalid = true
            }
            check(invalid, "invalid entity cursor is rejected")
            same(source.canUseEntityIndexOrder("乱馬"), false, "CJK name does not use English index ordering")
            same(source.canUseEntityIndexOrder("aether"), true, "Latin name uses index ordering")
            pages["/articles/search?keyword=no%20such%20entity&page=1"] = listPage(800, 0, 1)
            pages["/characters?page=2"] = entityPage([{ id: "98", name: "beta", type: "characters" }], 3)
            pages["/characters?page=3"] = entityPage([{ id: "97", name: "zeta", type: "characters" }], 3)
            const missing = await source.search.loadNext("no such entity", ["characters", "new"], null)
            same(missing.comics.length, 0, "unknown entity falls back to title results")
            same(missing.next, null, "single-page title fallback ends")

            // The first lookup cached page one, so a later name resumes at the
            // second unread page instead of starting over.
            pages["/articles/search?keyword=zeta&page=1"] = listPage(600, 30, 1)
            pages["/characters/97?page=1"] = listPage(600, 30, 1)
            const resumed = await source.search.loadNext("zeta", ["characters", "new"], null)
            same(resumed.comics[0].id, "600", "later entity lookup")
            same(requests[requests.length - 1], "/characters/97?page=1", "later lookup reuses completed index")
            same(source.readEntitySearchIndex("characters").complete, true, "index marked complete only at last page")
            const beforeCachedLookup = requests.length
            const cachedComplete = await source.search.loadNext("zeta", ["characters", "new"], null)
            same(cachedComplete.comics.length, 30, "complete index cached lookup")
            same(requests.length - beforeCachedLookup, 1, "complete index needs no lookup request")

            const byId = await source.search.loadNext("角色:#88", ["articles", "new"], null)
            same(byId.comics[0].id, "100", "explicit entity ID bypasses lookup")
            // Same-name IDs are separate entities and must not be discarded.
            pages["/characters/88?page=1"] = listPage(100, 30, 1)
            pages["/characters/99?page=1"] = listPage(600, 30, 1)
            const duplicate = await source.search.loadNext("aether", ["characters", "new"], null)
            source._entitySearchIndexes.characters.items.push({ id: "100", name: "aether", canonicalName: "aether" })
            pages["/characters/100?page=1"] = listPage(700, 10, 1)
            const merged = await source.search.loadNext("aether", ["characters", "new"], null)
            same(merged.comics.length, 30, "first same-name batch is full")
            check(merged.next !== null, "second same-name entity is retained in cursor")
            const mergedRest = await source.search.loadNext("aether", ["characters", "new"], merged.next)
            same(mergedRest.comics.length, 10, "second same-name entity is returned")
            same(mergedRest.next, null, "merged same-name searches terminate")
            source._entitySearchIndexes.characters.items = source._entitySearchIndexes.characters.items.filter((item) => item.id !== "100")
            pages["/characters/88?page=1"] = listPage(100, 30, 2)

            const oldFirst = await source.loadSearch("comedy", ["new"], 1, null)
            same(oldFirst.comics[0].id, "400", "legacy search options remain supported")
            const oldEntity = await source.loadSearch("aether", ["characters", "new"], 1, null)
            same(oldEntity.comics.length, 30, "legacy entity page one")
            same(oldEntity.maxPage, 2, "legacy entity has next page")
        } finally {
            source.get = oldGet
            source._entitySearchIndexes = oldIndexes
        }
    }

    async function runLocalizedEntityMock(source) {
        log("[unit: localized entity]")
        const oldGet = source.get
        const oldIndexes = source._entitySearchIndexes
        const paths = []
        const raw = (id) => ({ id: id, attributes: { title: "Ranma 1 2", thumbnail: id + "/cover.webp", language_id: 3 } })
        const titlePage = `1:${JSON.stringify(["$", "div", null, { articles: [raw(1), raw(2)] }])}`
        const detailPage = `1:${JSON.stringify(["$", "div", null, { id: "article-details", children: [
            ["$", "h1", null, { children: "Ranma 1 2" }],
            ["$", "div", null, { id: "article-tag-information", children: [
                ["$", "a", null, { href: "/parodies/3072", children: "乱马½" }],
            ] }],
        ] }])}`
        const listPage = `1:${JSON.stringify(["$", "div", null, { articles: [raw(42)] }])}`
        source._entitySearchIndexes = {}
        source.get = async (path) => {
            paths.push(path)
            if (path === "/articles/search?keyword=ranma%2012&page=1") return titlePage
            if (path === "/articles/1") return detailPage
            if (path === "/parodies/3072?page=1") return listPage
            throw "Unexpected localized entity path: " + path
        }
        try {
            const result = await source.search.loadNext("乱馬", ["entities", "new"], null)
            same(result.comics.length, 1, "localized entity resolves to complete entity list")
            same(result.comics[0].id, "42", "localized entity article")
            same(paths.length, 3, "localized alias resolves with three requests")
            check(paths.every((path) => !/^\/(characters|parodies|tags)\?page=/.test(path)), "localized alias never scans an index")
            same(source.entityIndex["parodies:乱馬"], "parodies/3072", "localized alias is learned")
        } finally {
            source.get = oldGet
            source._entitySearchIndexes = oldIndexes
        }
    }

    async function runIndexBuilderMock(source) {
        log("[unit: index builder]")
        const oldGet = source.get
        const oldIndexes = source._entitySearchIndexes
        const oldLoad = source.loadData
        const oldSave = source.saveData
        const oldDelete = source.deleteData
        const temporaryStore = {}
        source.loadData = (key) => temporaryStore[key]
        source.saveData = (key, value) => { temporaryStore[key] = JSON.parse(JSON.stringify(value)) }
        source.deleteData = (key) => { delete temporaryStore[key] }
        const requests = []
        const entityPage = (type, items, last) => `1:${JSON.stringify(["$", "div", null, { children: [
            items.map((item) => ["$", "a", item.name, { href: "/" + type + "/" + item.id, title: item.name }]),
            ["$", "nav", null, { "aria-label": "pagination", children: ["$", "a", null, { href: "/x?page=" + last }] }],
        ] }])}`
        const pages = {
            "/characters?page=1": entityPage("characters", [{ id: "1", name: "a" }], 2),
            "/characters?page=2": entityPage("characters", [{ id: "2", name: "b" }], 2),
        }
        source._entitySearchIndexes = { characters: null }
        source.get = async (path) => {
            requests.push(path)
            return "not an entity index"
        }
        try {
            let failed = false
            try {
                await source.buildEntitySearchIndex("characters")
            } catch (e) {
                failed = true
            }
            check(failed, "invalid index page fails explicitly")
            source.get = async (path) => {
                requests.push(path)
                if (!(path in pages)) throw "Unexpected mock path: " + path
                return pages[path]
            }
            const built = await source.buildEntitySearchIndex("characters")
            same(built.items.length, 2, "index builder loads all pages")
            same(built.complete, true, "completed full index")
            const count = requests.length
            await source.buildEntitySearchIndex("characters")
            same(requests.length, count, "complete full index is reused")
            // Force a failed rebuild after page one, then resume from page two.
            let allowSecondPage = false
            source.get = async (path) => {
                if (path.endsWith("page=2") && !allowSecondPage) throw "simulated interruption"
                return pages[path]
            }
            let interrupted = false
            try {
                await source.buildEntitySearchIndex("characters", true)
            } catch (e) {
                interrupted = true
            }
            check(interrupted, "index builder propagates interruption")
            same(source.loadData("entitySearchIndex:characters").items.length, 2, "old index survives failed refresh")
            allowSecondPage = true
            const resumeRequests = []
            source.get = async (path) => {
                resumeRequests.push(path)
                return pages[path]
            }
            const resumedBuild = await source.buildEntitySearchIndex("characters", true)
            same(resumeRequests.join(","), "/characters?page=2", "refresh resumes from saved checkpoint")
            same(resumedBuild.items.length, 2, "interrupted refresh resumes")
            same(resumedBuild.complete, true, "resumed refresh completes")

            const concurrent = await Promise.all([
                source.buildEntitySearchIndex("characters", true),
                source.buildEntitySearchIndex("characters", true),
            ])
            same(concurrent[0], concurrent[1], "concurrent builders share a task")
            same(concurrent[0].items.length, 2, "rebuilt index")
        } finally {
            source.get = oldGet
            source._entitySearchIndexes = oldIndexes
            source.loadData = oldLoad
            source.saveData = oldSave
            source.deleteData = oldDelete
        }
    }

    async function runOfflinePages(source, readPage, has) {
        const file = (map) => {
            source.get = (urlPath) => {
                if (!(urlPath in map)) {
                    return Promise.reject("no offline page for " + urlPath)
                }
                return Promise.resolve(readPage(map[urlPath]))
            }
        }

        log("[offline: pages]")
        const listPages = {
            "home.html": [30, 10, 7511],
            "search_empty.html": [0, 30, 34],
            "rank.html": [0, 30, 5],
            "tag_30.html": [30, 0, 589],
            "language_3.html": [30, 0, 7511],
            "category_2.html": [30, 0, 4876],
            "search_kw.html": [0, 3, 1],
        }
        for (const name in listPages) {
            if (!has(name)) {
                continue
            }
            const page = source.parsePage(readPage(name))
            const expected = listPages[name]
            same((page.articles || []).length, expected[0], name + ": articles")
            same(page.cards.length, expected[1], name + ": cards")
            same(page.maxPage, expected[2], name + ": maxPage")
            checkComics(source.parseArticles(page), 1, expected[0] > 0)
        }

        log("[offline: explore]")
        if (has("home.html")) {
            file({ "/?page=1": "home.html" })
            const first = await source.explore[0].load(0)
            same(first.data.length, 2, "blocks")
            checkComics(first.data[0].comics, 5)
            checkComics(first.data[1], 20)
            same(first.maxPage, 7511, "maxPage")
        }

        log("[offline: comic]")
        if (has("detail.html")) {
            file({ "/articles/4330719": "detail.html" })
            const info = await source.comic.loadInfo("4330719")
            same(info.maxPage, 52, "page count")
            same(info.thumbnails.length, 52, "thumbnails")
            check(info.thumbnails.every((url) => /\/4330719\/thumbnails\/\d+\.webp$/.test(url)), "thumbnail urls")
            same([...info.tags.keys()].join(","), "作者,原作,标签,语言,类别", "namespaces")
            same(info.tags.get("标签").length, 30, "tag count")
            same(len(info.subtitle) > 0, true, "subtitle is the first artist")
            same(info.recommend.length, 30, "recommend")
            same(source.comic.onClickTag("作者", info.subtitle).attributes.param, "artists/14134", "artist link target")
        }
        if (has("viewer.html")) {
            file({ "/viewer?articleId=4330719&page=1": "viewer.html" })
            same((await source.comic.loadEp("4330719")).images.length, 52, "images from html")
        }
        if (has("viewer_fresh.rsc")) {
            file({ "/viewer?articleId=4330719&page=1": "viewer_fresh.rsc" })
            same((await source.comic.loadEp("4330719")).images.length, 52, "images from a bare payload")
        }
        if (has("article_404.html")) {
            file({ "/articles/999999999": "article_404.html" })
            let message = ""
            try {
                await source.comic.loadInfo("999999999")
            } catch (e) {
                message = String(e)
            }
            check(message.length > 0, "error for a missing comic")
        }

        log("[offline: entity lists]")
        for (const type of ["tags", "artists", "parodies", "characters", "groups"]) {
            const name = type + "_popular.html"
            if (!has(name)) {
                continue
            }
            const items = source.parseEntityIndex(readPage(name), type)
            same(items.length, 100, type + ": entities")
            check(items.every((item) => /^\d+$/.test(item.id) && len(item.name) > 0 && item.name === item.name.trim()), type + ": id and trimmed name")
        }
    }

    /** Page-number wrapper around the cursor API used by the app. */
    async function searchPage(source, keyword, options, page) {
        let next = null
        let result = null
        for (let i = 1; i <= page; i++) {
            result = await source.search.loadNext(keyword, options, next)
            next = result.next
            if (!next && i < page) {
                return { comics: [], maxPage: i }
            }
        }
        return { comics: result.comics, maxPage: next ? page + 1 : page }
    }

    async function runLive(source, fetchUrl, requestCount) {
        let list

        log("[explore page 0]")
        const first = await source.explore[0].load(0)
        same(first.data.length, 2, "blocks")
        same(len(first.data[0].title) > 0, true, "trending block has a title")
        checkComics(first.data[0].comics, 5)
        checkComics(first.data[1], 20)
        check(first.maxPage > 1000, "maxPage of latest: " + first.maxPage)

        log("[explore page 1]")
        const second = await source.explore[0].load(1)
        same(second.data.length, 1, "blocks")
        checkComics(second.data[0], 20)

        log("[search]")
        list = await searchPage(source, "comedy", ["articles", "popular"], 1)
        checkList(list, 1, 1)
        list = await searchPage(source, "comedy", ["articles", "new"], 1)
        checkList(list, 1, 1)

        log("[entity search]")
        // Title search returns only a subset of this character's articles.
        const character = await source.search.loadNext("aether", ["characters", "new"], null)
        checkList(character, 30, 2)
        check(character.next !== null, "character search has another page")
        const characterSecond = await source.search.loadNext("aether", ["characters", "new"], character.next)
        checkComics(characterSecond.comics, 1)
        const characterCached = await source.search.loadNext("AETHER", ["characters", "popular"], null)
        checkComics(characterCached.comics, 1)
        const explicitId = await source.search.loadNext("角色:#88", ["articles", "new"], null)
        checkComics(explicitId.comics, 1)

        log("[ranking]")
        for (const option of ["daily", "weekly", "monthly", "all_time"]) {
            list = await source.categoryComics.ranking.load(option, 1)
            checkList(list, 20, 1)
        }

        log("[category comics]")
        list = await source.categoryComics.load("x", "tags/30", ["popular"], 2)
        checkList(list, 20, 2)
        list = await source.categoryComics.load("x", "languages/3", ["new"], 1)
        checkList(list, 20, 2)
        const options = await source.categoryComics.optionLoader("x", "tags/30")
        same(options[0].options[0], "new-Newest", "first option")
        let threw = false
        try {
            await source.categoryComics.load("x", "../etc", [], 1)
        } catch (e) {
            threw = true
        }
        check(threw, "invalid category param is rejected")

        log("[comic info]")
        const id = first.data[1][0].id
        const info = await source.comic.loadInfo(id)
        check(len(info.title) > 0, "title")
        check(new RegExp("^https://cdn\\.imagedeliveries\\.com/" + id + "/thumbnails/cover\\.[a-z]+$").test(info.cover), "cover")
        check(info.tags instanceof Map, "tags is a Map")
        check(info.tags.has("标签"), "has the Tags namespace")
        same(info.chapters, null, "chapters (single chapter comic)")
        const pages = info.maxPage
        check(pages > 0, "page count: " + pages)
        same(info.thumbnails.length, pages, "thumbnail count")
        check(info.recommend.length > 0, "recommend count: " + info.recommend.length)
        same(info.url, "https://zh.hentaipaw.com/articles/" + id, "url")
        const tag = info.tags.get("标签")[0]
        const target = source.comic.onClickTag("标签", tag)
        same(target.page, "category", "onClickTag page")
        same(/^tags\/\d+$/.test(target.attributes.param), true, "onClickTag param")
        same(source.comic.onClickTag("Tags", tag).attributes.param, target.attributes.param, "onClickTag with untranslated namespace")
        same(source.comic.onClickTag("Tags", "no such tag").page, "search", "onClickTag falls back to search")

        log("[reader]")
        const ep = await source.comic.loadEp(id)
        same(ep.images.length, pages, "image count")
        check(ep.images.every((url) => /^https:\/\/cdn\.imagedeliveries\.com\/\d+\/[0-9a-f]{40}\/\d+\.webp$/.test(url)), "image urls")
        const image = await fetchUrl(ep.images[0])
        same(image.status, 200, "first image is reachable")
        same(image.headers["content-type"], "image/webp", "first image is a webp")

        // an old comic, its cover has another extension
        log("[old comic]")
        const oldInfo = await source.comic.loadInfo("2095")
        check(oldInfo.maxPage > 0, "page count of an old comic: " + oldInfo.maxPage)
        same(oldInfo.thumbnails.length, oldInfo.maxPage, "thumbnails of an old comic")
        check(oldInfo.thumbnails.every((url) => /[.][a-z]+$/.test(url)), "thumbnail urls of an old comic")
        const oldImages = (await source.comic.loadEp("2095")).images
        same(oldImages.length, oldInfo.maxPage, "image count of an old comic")
        await reach(fetchUrl, oldImages[0], "first image of an old comic is reachable")
        await reach(fetchUrl, oldInfo.thumbnails[0], "first thumbnail of an old comic is reachable")

        log("[links]")
        same(source.comic.link.linkToId("https://zh.hentaipaw.com/articles/123456"), "123456", "linkToId")
        same(source.comic.link.linkToId("https://zh.hentaipaw.com/"), null, "linkToId of another page")
        same(new RegExp(source.comic.idMatch).test("123456"), true, "idMatch")

        log("[not found]")
        let message = ""
        try {
            await source.comic.loadInfo("999999999")
        } catch (e) {
            message = String(e)
        }
        check(message.length > 0, "error for a missing comic")

        log("[category page]")
        const category = source.category
        same(category.parts.length, 7, "parts")
        same(category.parts[0].categories.length, 6, "fixed categories")
        same(category.parts[1].categories.length, 5, "fixed languages")
        same(category.parts[0].categories[0].target.page, "category", "target page")
        same(category.parts[0].categories[0].target.attributes.param, "categories/2", "target param")
        same(category.parts[2].loader().length, 0, "dynamic part is empty before the data is loaded")
        const requestsBefore = requestCount()
        const data = await source.updateCategoryIndex(false)
        same(requestCount() - requestsBefore, 5, "requests for the entity lists")
        const names = { tags: "Tags", parodies: "Parodies", artists: "Artists", characters: "Characters", groups: "Groups" }
        for (const type in names) {
            same(data[type].length, 60, "entities of " + type)
            const title = source.translate("Popular " + names[type])
            let part = null
            for (const candidate of category.parts) {
                if (typeof candidate.loader === "function" && candidate.name === title) {
                    part = candidate
                }
            }
            check(part !== null, "category part of " + type)
            if (part) {
                same(part.loader().length, 60, "category part of " + type)
                check(part.loader().every((item) => item.label === item.label.trim() && item.target.attributes.param.match(new RegExp("^" + type + "/\\d+$"))), "items of " + type)
            }
        }
        const again = await source.updateCategoryIndex(false)
        same(JSON.stringify(again), JSON.stringify(data), "cached data is reused")
        same(requestCount() - requestsBefore, 5, "the entity lists are not requested again")

        // init() is what loads the lists when the app starts
        log("[init]")
        same(typeof source.init, "function", "init is a function")
    }

    return {
        result: result,
        setLog: (value) => { log = value },
        check: check,
        same: same,
        runOffline: runOffline,
        runUnit: runUnit,
        runImageConfig: runImageConfig,
        runSearchMock: runSearchMock,
        runIndexBuilderMock: runIndexBuilderMock,
        runLocalizedEntityMock: runLocalizedEntityMock,
        runLive: runLive,
    }
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = { createSuite: createSuite }
}
