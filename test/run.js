// Test harness for hentaipaw.js
//
// It emulates the part of Venera's JS API that the source uses, then runs the
// tests of test/suite.js against the live site through a proxy.
//
//   node test/run.js                 # live tests
//   node test/run.js <dir>           # also parse the pages saved in <dir> offline
//   OFFLINE=1 node test/run.js <dir> # no request is sent
//
// Env:
//   HTTPS_PROXY   proxy for the requests, default http://127.0.0.1:7890
//   LOCALE        app locale, default zh_CN
//
// The output only contains ids, counts and field lengths, never the content of the site.

const fs = require("fs")
const os = require("os")
const path = require("path")
const vm = require("vm")
const { spawnSync } = require("child_process")
const { createSuite } = require("./suite.js")

const PROXY = process.env.HTTPS_PROXY || "http://127.0.0.1:7890"
const LOCALE = process.env.LOCALE || "zh_CN"
// The user agent Venera sends for the requests of comic sources
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36"

const state = {
    store: {},
    messages: [],
    logs: [],
    requests: [],
    transport: null,
}

globalThis.__hentaipawSendMessage = (message) => {
    switch (message.method) {
        case "load_data":
            return state.store[message.key]
        case "save_data":
            state.store[message.key] = JSON.parse(JSON.stringify(message.data))
            return undefined
        case "delete_data":
            delete state.store[message.key]
            return undefined
        case "load_setting":
            return undefined
        case "getLocale":
            return LOCALE
        case "delay":
            return new Promise((resolve) => setTimeout(resolve, message.time))
        case "console":
            state.logs.push(message.text)
            return undefined
        case "http": {
            if (message.http_method !== "GET") {
                throw new Error("only GET is expected")
            }
            state.requests.push(message.url)
            return state.transport(message.url, message.headers)
        }
        case "UI":
            if (message.function !== "showMessage") {
                throw new Error("unexpected UI call")
            }
            state.messages.push(message.message)
            return undefined
        default:
            throw new Error("unexpected message: " + message.method)
    }
}

// The JS API of Venera with the same signatures as venera-configs/_venera_.js
const SHIM = `
let console = { log: (message) => sendMessage({ method: "console", text: String(message) }) }
function setTimeout(callback, delay) {
    sendMessage({ method: "delay", time: delay }).then(() => callback())
}
class ComicSource {
    loadData(dataKey) { return sendMessage({ method: "load_data", key: this.key, data_key: dataKey }) }
    saveData(dataKey, data) { return sendMessage({ method: "save_data", key: this.key, data_key: dataKey, data }) }
    deleteData(dataKey) { return sendMessage({ method: "delete_data", key: this.key, data_key: dataKey }) }
    loadSetting(key) { return sendMessage({ method: "load_setting", key: this.key, setting_key: key }) }
    translate(key) { let locale = APP.locale; return this.translation[locale]?.[key] ?? key }
    init() {}
}
let Network = {
    async sendRequest(method, url, headers, data) {
        let result = await sendMessage({ method: "http", http_method: method, url: url, headers: headers, data: data })
        if (result.error) { throw result.error }
        return result
    },
    get(url, headers) { return this.sendRequest("GET", url, headers) },
}
function Comic({id, title, subtitle, subTitle, cover, tags, description, maxPage, language, favoriteId, stars}) {
    this.id = id; this.title = title; this.subtitle = subtitle; this.subTitle = subTitle; this.cover = cover;
    this.tags = tags; this.description = description; this.maxPage = maxPage; this.language = language;
    this.favoriteId = favoriteId; this.stars = stars;
}
function ComicDetails({title, subtitle, subTitle, cover, description, tags, chapters, isFavorite, subId, thumbnails, recommend, commentCount, likesCount, isLiked, uploader, updateTime, uploadTime, url, stars, maxPage, comments}) {
    this.title = title; this.subtitle = subtitle ?? subTitle; this.cover = cover; this.description = description;
    this.tags = tags; this.chapters = chapters; this.isFavorite = isFavorite; this.subId = subId; this.thumbnails = thumbnails;
    this.recommend = recommend; this.commentCount = commentCount; this.likesCount = likesCount; this.isLiked = isLiked;
    this.uploader = uploader; this.updateTime = updateTime; this.uploadTime = uploadTime; this.url = url; this.stars = stars;
    this.maxPage = maxPage; this.comments = comments;
}
let UI = { showMessage: (message) => sendMessage({ method: "UI", function: "showMessage", message: message }) }
let APP = { get locale() { return sendMessage({ method: "getLocale" }) } }
`

/** a function that creates an instance of the source, with the JS API in its scope */
function sourceScript() {
    const plugin = fs.readFileSync(path.join(__dirname, "..", "hentaipaw.js"), "utf8")
    return `(function(sendMessage) {\n${SHIM}\n${plugin}\nreturn new HentaiPaw()\n})`
}

/**
 * Send a request the way Venera does: the user agent of its webview, a cookie
 * jar, and a Cloudflare challenge is reported as an exception.
 */
function curlTransport(url) {
    let result
    // a request is retried once when curl itself fails
    for (let attempt = 0; attempt < 2; attempt++) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hentaipaw-test-"))
        const jar = path.join(dir, "cookies.txt")
        result = { dir, ...spawnSync("curl", [
            "-s", "-S", "--compressed", "--max-time", "40", "-x", PROXY,
            "-A", WEB_UA, "-b", jar, "-c", jar,
            "-H", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8",
            "-D", path.join(dir, "headers"), "-o", path.join(dir, "body"),
            "-w", "%{http_code}", url,
        ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }) }
        if (result.status === 0) {
            break
        }
        console.log(`  curl exit ${result.status}, ${attempt === 0 ? "retrying" : "giving up"}`)
    }
    if (result.status !== 0) {
        throw "curl failed"
    }
    const status = parseInt(result.stdout.toString())
    const headers = {}
    for (const line of fs.readFileSync(path.join(result.dir, "headers"), "utf8").split("\n")) {
        const index = line.indexOf(":")
        if (index > 0) {
            headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
        }
    }
    const body = fs.readFileSync(path.join(result.dir, "body"), "utf8")
    fs.rmSync(result.dir, { recursive: true, force: true })
    if (status === 403 && headers["cf-mitigated"] === "challenge") {
        throw "CloudflareException: " + url
    }
    return { status, headers, body }
}

function loadSource(transport) {
    state.transport = transport
    const create = vm.runInThisContext(`(${sourceScript()})`, { filename: "hentaipaw.js" })
    return create(globalThis.__hentaipawSendMessage)
}

async function main() {
    const dir = process.argv[2]
    const source = loadSource(curlTransport)
    const suite = createSuite()
    suite.setLog((message) => console.log(message))

    suite.runUnit(source)
    await suite.runImageConfig(source)
    await suite.runSearchMock(source)
    await suite.runIndexBuilderMock(source)
    await suite.runLocalizedEntityMock(source)

    if (dir) {
        await suite.runOffline(source, (name) => fs.readFileSync(path.join(dir, name), "utf8"), (name) => fs.existsSync(path.join(dir, name)))
    }
    // OFFLINE=1 skips the requests to the site
    if (process.env.OFFLINE !== "1") {
        await suite.runLive(source, async (url) => curlTransport(url), () => state.requests.length)
    }

    const { checks, failures } = suite.result
    console.log(`\n${checks - failures.length}/${checks} checks passed, ${state.requests.length} requests, failures: ${failures.length}`)
    if (failures.length > 0) {
        console.log("  " + failures.join("\n  "))
    }
    process.exit(failures.length === 0 ? 0 : 1)
}

module.exports = { loadSource, curlTransport, state, SHIM }

if (require.main === module) {
    main().catch((e) => {
        console.log("\nERROR: " + String(e && e.message ? e.message : e).slice(0, 200))
        process.exit(1)
    })
}
