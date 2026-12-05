# venera-hentaipaw

[Venera](https://github.com/venera-app/venera-prime) 漫画源，站点 <https://zh.hentaipaw.com>。

## 安装

两种方式都可以，发布前先改掉 `hentaipaw.js` 里的更新地址（搜索 `OWNER/REPO`）。

**本地导入**：把 `hentaipaw.js` 发送到安装了 Venera 的设备，用 Venera 打开即可。

**jsDelivr 订阅**：把 `hentaipaw.js` 和 `index.json` 推到一个 GitHub 仓库，然后在 Venera 的“漫画源”页添加仓库地址：

```
https://cdn.jsdelivr.net/gh/OWNER/REPO@main/index.json
```

`hentaipaw.js` 里的 `url` 写成同一个仓库的 `hentaipaw.js` 地址，Venera 靠它检查更新。jsDelivr 会缓存约 12 小时，发布新版本后可以在 <https://purge.jsdelivr.net/> 手动刷新。

## 功能

| 入口 | 内容 |
| --- | --- |
| 探索页 | 趋势排名 + 最新，可一直往下翻 |
| 分类页 | 类别、语言，以及热门的标签 / 原作 / 作者 / 角色 / 团队 |
| 排行 | 每日、每周、每月、总排行 |
| 搜索 | 关键词（标题、作者、标签名都能搜到），按最新或人气排序 |
| 详情 | 分组的标签、每页缩略图、相似推荐；点标签直接进入对应的列表，点作者名进入作者的作品列表 |
| 阅读 | 整本图片，原图 2160×2880 |
| 收藏 | 使用 Venera 的本地收藏 |
| 链接 | `zh.hentaipaw.com/articles/{id}` 可以直接在 Venera 中打开 |

## 使用须知

- **请求限速**：站点在 Cloudflare 后面，短时间发很多请求会触发人机验证。插件把发往站点的请求排成队列，间隔 1.5 秒。
- **人机验证**：出现“需要 Cloudflare 验证 / Cloudflare verification required”时点 **Verify**，Venera 会打开网页完成验证，然后自动重试。
- **分类页数据**：热门标签等列表在启动时后台更新，缓存 7 天；也可以在漫画源的设置里点“更新分类数据”立即刷新。第一次启动后的几秒内这部分可能是空的。
- 站点没有账号系统，不涉及登录。

## 接口分析

站点是 Next.js 14（App Router），没有公开的 JSON API。后端是 JSON:API 风格，但只在服务器内部调用。每个页面都把数据以 React Server Components 载荷的形式内嵌在 HTML 里（`self.__next_f.push([1, "..."])`），插件解析的就是它。带 `RSC: 1` 请求头可以直接拿到载荷（`text/x-component`），但命中 Cloudflare 缓存时返回的仍是 HTML，所以插件统一请求 HTML。

| 页面 | 载荷里的数据 |
| --- | --- |
| `/?page=N` | `articles`：最新 30 条的原始对象；趋势前 10 是渲染好的卡片 |
| `/articles/{id}` | `#article-details` 区块：标题、7 组实体链接、每页缩略图 |
| `/viewer?articleId={id}&page=1` | `slides`：整本所有原图的地址，一次拿全 |
| `/articles/search?keyword=&type=popular&page=N` | 渲染好的卡片，每页 30 条 |
| `/articles/rank?t=daily\|weekly\|monthly\|all_time&page=N` | 渲染好的卡片，每页 30 条 |
| `/{type}/{id}?page=N[&type=popular]` | `articles`：该实体下的作品 |
| `/{type}/popular` | 实体索引，每页 100 个，按作品数排序 |

`type` 取值：`tags`、`artists`、`parodies`、`characters`、`groups`（两种页面都有），`languages`、`categories`（只有作品列表页，没有索引页）。

列表项的原始对象形如 `{"id": 4330719, "attributes": {"title", "thumbnail": "4330719/thumbnails/cover.webp", "language_id": 3}}`。

图片都在 `cdn.imagedeliveries.com`，不校验 UA 和 Referer：

- 缩略图：`/{id}/thumbnails/cover.webp`、`/{id}/thumbnails/{n}.webp`。老作品是 `.jpg`，所以地址要从详情页里取，不能拼。
- 原图：`/{id}/{每页独立的 40 位 hash}/{n}.webp`。hash 是固定的内容哈希，但推算不出来，只能从 `slides` 里取。

几个容易踩的坑，插件里都已经处理：

- 不存在的作品返回的 HTTP 状态是 200，只能靠 `<title>404` 判断。
- 载荷里的文本记录（`id:T<hex 长度>,<文本>`）按长度截断，结尾没有换行，下一条记录紧跟在同一行。
- 实体名称的数据里常带尾部回车符，需要 trim。
- 分类页的动态部分（`type: "dynamic"`）的 `loader` 必须是同步函数，所以数据要提前缓存。

防护方面：只拦非浏览器的 User-Agent，Venera 发请求默认带浏览器 UA，可以过。大约 20 秒内发 16 个以上的请求会触发 Cloudflare 托管质询（HTTP 429），纯 HTTP 客户端过不去，冷却几分钟后恢复。

## 测试

`test/` 下有一套模拟 Venera JS API 的测试，会向站点发约 20 个请求，需要能通过代理访问站点：

```sh
node test/run.js                      # Node
OFFLINE=1 node test/run.js <目录>     # 只解析 <目录> 里保存的页面，不发请求
```

Venera 用的是 QuickJS 引擎，和 Node 的 V8 不完全一样，所以同一套测试还可以在真实的 QuickJS 里跑一遍。需要 [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten)，它不是本项目的依赖：

```sh
npm install --prefix /tmp/qjs quickjs-emscripten
QUICKJS_MODULE=/tmp/qjs/node_modules/quickjs-emscripten node test/quickjs.js
```

环境变量：`HTTPS_PROXY`（默认 `http://127.0.0.1:7890`）、`LOCALE`（默认 `zh_CN`）。

测试输出只有 id、数量和字段长度，不包含站点内容。
