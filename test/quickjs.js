// Runs the tests of test/suite.js inside QuickJS, the JS engine Venera uses.
//
//   node test/quickjs.js                 # live tests
//   node test/quickjs.js <dir>           # also parse the pages saved in <dir> offline
//   OFFLINE=1 node test/quickjs.js <dir> # no request is sent
//
// quickjs-emscripten is needed, it is not a dependency of the project:
//
//   QUICKJS_MODULE=<dir>/node_modules/quickjs-emscripten node test/quickjs.js <dir>
//
// The other environment variables are the ones of test/run.js.

const fs = require("fs")
const path = require("path")
const { curlTransport, state, SHIM } = require("./run.js")

const SITE = "https://zh.hentaipaw.com/"

async function main() {
    const dir = process.argv[2]
    const live = process.env.OFFLINE !== "1"
    const { getQuickJS } = require(process.env.QUICKJS_MODULE || "quickjs-emscripten")
    const ctx = (await getQuickJS()).newContext({ memoryLimit: 512 * 1024 * 1024, maxStackSize: 8 * 1024 * 1024 })
    const store = {}
    const pages = {}
    // the host functions are kept alive until the process ends
    const handles = []
    let requests = 0

    if (dir) {
        for (const name of fs.readdirSync(dir)) {
            pages[name] = fs.readFileSync(path.join(dir, name), "utf8")
        }
    }

    /** run the pending jobs of the engine until there is none left */
    function pump() {
        for (;;) {
            // the result is the number of jobs that were run
            if (ctx.unwrapResult(ctx.runtime.executePendingJobs()) === 0) {
                return
            }
        }
    }

    /** a promise for a result the host computes later */
    function later(work) {
        const promise = ctx.newPromise()
        work(
            (value) => {
                // the engine is idle here, so a value can be evaluated for it.
                // U+2028 and U+2029 end a line in a string literal of the engine, and
                // the parentheses keep an object literal from being read as a block
                if (value === undefined) {
                    promise.resolve(ctx.undefined)
                } else {
                    const literal = "(" + JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + ")"
                    promise.resolve(ctx.unwrapResult(ctx.evalCode(literal)))
                }
                pump()
            },
            (error) => {
                promise.reject(ctx.newString(String(error)))
                pump()
            },
        )
        return promise.handle
    }

    // the bridge to Venera's JS API, see the SHIM of test/run.js
    const sendMessage = ctx.newFunction("sendMessage", (handle) => {
        const message = ctx.dump(handle)
        switch (message.method) {
            case "load_data":
                return store[message.key] ? store[message.key].dup() : ctx.undefined
            case "save_data": {
                const previous = store[message.key]
                if (previous) {
                    previous.dispose()
                }
                store[message.key] = ctx.getProp(handle, "data")
                return ctx.undefined
            }
            case "delete_data":
                return ctx.undefined
            case "load_setting":
                return ctx.undefined
            case "getLocale":
                return ctx.newString(process.env.LOCALE || "zh_CN")
            case "delay":
                return later((resolve) => setTimeout(() => resolve(undefined), message.time))
            case "console":
                console.log(message.text)
                return ctx.undefined
            case "http": {
                if (message.http_method !== "GET") {
                    throw new Error("only GET is expected")
                }
                if (message.url.startsWith(SITE)) {
                    requests++
                }
                return later((resolve, reject) => setImmediate(() => {
                    try {
                        resolve(curlTransport(message.url))
                    } catch (e) {
                        reject(e)
                    }
                }))
            }
            case "UI":
                if (message.function !== "showMessage") {
                    throw new Error("unexpected UI call")
                }
                state.messages.push(message.message)
                return ctx.undefined
            default:
                throw new Error("unexpected message: " + message.method)
        }
    })
    const readPage = ctx.newFunction("__readPage", (name) => ctx.newString(pages[ctx.getString(name)]))
    const hasPage = ctx.newFunction("__hasPage", (name) => ctx.newNumber(ctx.getString(name) in pages ? 1 : 0))
    const requestCount = ctx.newFunction("__requestCount", () => ctx.newNumber(requests))
    handles.push(sendMessage, readPage, hasPage, requestCount)

    const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8")
    const code = `(function(sendMessage) {
${SHIM}
${read("../hentaipaw.js")}
${read("suite.js")}
return async function (hasPages, live) {
    const source = new HentaiPaw()
    const suite = createSuite()
    suite.setLog((message) => sendMessage({ method: "console", text: message }))
    suite.runUnit(source)
    await suite.runImageConfig(source)
    await suite.runSearchMock(source)
    await suite.runIndexBuilderMock(source)
    await suite.runLocalizedEntityMock(source)
    if (hasPages) {
        await suite.runOffline(source, (name) => __readPage(name), (name) => __hasPage(name) === 1)
    }
    if (live) {
        await suite.runLive(source, (url) => Network.get(url), () => __requestCount())
    }
    return { checks: suite.result.checks, failures: suite.result.failures }
}
})`

    /** called by the engine with the result of the tests */
    let finish
    const finished = new Promise((resolve) => { finish = resolve })
    const report = ctx.newFunction("__report", (handle) => {
        finish(ctx.dump(handle))
        return ctx.undefined
    })
    handles.push(report)

    // the host functions are globals of the engine
    ctx.setProp(ctx.global, "sendMessage", sendMessage)
    ctx.setProp(ctx.global, "__readPage", readPage)
    ctx.setProp(ctx.global, "__hasPage", hasPage)
    ctx.setProp(ctx.global, "__requestCount", requestCount)
    ctx.setProp(ctx.global, "__report", report)

    const create = ctx.unwrapResult(ctx.callFunction(ctx.unwrapResult(ctx.evalCode(code)), ctx.undefined, sendMessage))
    const start = ctx.unwrapResult(ctx.evalCode(
        "(run, hasPages, live) => run(hasPages, live).then((summary) => __report({ summary: summary }), (error) => __report({ error: String(error) }))"))
    ctx.unwrapResult(ctx.callFunction(start, ctx.undefined, create,
        ctx.newNumber(dir ? 1 : 0), ctx.newNumber(live ? 1 : 0)))
    pump()

    const outcome = await finished
    if (outcome.error !== undefined) {
        throw new Error("in QuickJS: " + String(outcome.error).slice(0, 200))
    }
    const { checks, failures } = outcome.summary
    console.log(`\n${checks - failures.length}/${checks} checks passed, ${requests} requests, failures: ${failures.length}`)
    if (failures.length > 0) {
        console.log("  " + failures.join("\n  "))
    }
    // the engine is freed with the process, disposing the handles by hand trips an assertion
    process.exit(failures.length === 0 ? 0 : 1)
}

main().catch((e) => {
    console.log("\nERROR: " + String(e && e.message ? e.message : e).slice(0, 300))
    process.exit(1)
})
