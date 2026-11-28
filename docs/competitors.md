# 竞品监测 / 团播档案（Competitor Monitoring · TikTok）— 产品需求与技术实现

更新时间：2026-11-26
状态：已实现并上线（内部调研工具，位于「创作者」分组下的 `/competitors`）。

本文档是竞品监测能力的**权威参考**，合并了产品需求（PRD）与技术实现两部分，供后续调取。设计稿 / 实现计划见文末「参考」。

---

# 第一部分 · 产品需求（PRD）

## 1. 背景与要解决的问题

团队需要持续了解**日本区 TikTok 团播（多人团体直播）竞品**：它们是谁、长得怎么样、涨得怎么样、直播间在做什么内容（尤其**妆造 / 服饰**）。此前这些资料靠人工维护在 Lark 文档里，分散、不好比较、不好沉淀。

竞品监测把这套调研搬进 newWith，形成一个**归档可查、图为主**的竞品团播档案库。

## 2. 目标用户与定位

- 用户：内部运营 / 调研人员（所有登录用户，无需管理员）。
- 定位：**内部分析工具 + 临时调研能力**。按需驱动，不做线上定时跑数；只读公开信息 + 人工归档，不做直播间实时抓取。

## 3. 核心用户价值 / 能力

1. **竞品清单与档案**：以团播主账号为单位，记录团级档案字段（人数构成 / 本地·跨区 / 开团城市与日期 / MC 配置 / 在线人数观察 / 最新视频链接）。
2. **主页指标时间序列**：按天记录粉丝 / 获赞 / 作品数等，观察增长；卡片上给出**按周聚合的近 4 周粉丝曲线**。
3. **直播间截图归档（图为主）**：手动上传直播间截图（重点看妆造 / 服饰 / 场景），按团归档、按 ISO 周分组，大图展示、点击放大，不必逐张点开。
4. **团播主账号 → 主播子账号 两级层级**：一个团播主账号下挂它的主播个人号；首页只列主账号，主播子账号收在主账号的「关联主播」二级里（小图紧凑卡片），不平铺首页。
5. **关系维护**：既能自动（采集主账号时从其 bio 的 @提及下探发现主播），也能手动（添加时选父账号、存量卡片「归属」下拉改挂/移出）。

## 4. 关键用户流程

1. **加竞品**：粘贴 TikTok 主页链接或 `@handle` → 选「归属」（团播主账号 / 挂到某主账号下）→ 加入清单。
2. **采集一次打点（内部）**：用内置浏览器读主页指标 + bio → 跑采集脚本写快照；若 bio 里 @ 了其它主播，自动作为子账号挂进来（下探一跳）。
3. **上传直播间截图**：在某竞品卡片上传或 ⌘V 粘贴截图（客户端自动压缩），按拍摄日期归档。
4. **看趋势与档案**：卡片看最新指标 + 近 4 周粉丝曲线 + 截图墙；展开看完整团级字段 + 每日历史打点表。
5. **维护层级**：把主播子账号挂到正确的团播主账号下，或移出为独立主账号。

## 5. 范围与非目标

**范围**：单平台 TikTok；**以日区为主但不限于日区**（2026-08-19 核实：23 个顶层竞品里 `_k.queens` / `the_re_born` / `blank.s9` 是韩国团，简介自报 KST 与韩文成员名）；主页公开指标 + 人工上传截图 + 团级档案 + 两级层级。

> ⚠️ `region` 是**建档时人工填的**，采集从不刷新它。曾经 23 个账号被一律填成 `JP`（含上述 3 个韩国团），错了一个月没人发现——因为卡片上那个地区标签每张都一样，没人会去核。现在采集会额外带回主页语言（`competitor_snapshots.language`）做交叉校验，但它只是辅助参考，`competitors.region` 仍是唯一权威值。
>
> 2026-10 又冒出 3 个（`podo.page_x` / `sheesh.sh4` 实为韩国团，`nexgen1021` 是马来西亚团），根因是列默认值 `'JP'` 加上后台没地方选地区。之后的规则（迁移 `20261009183208`）：列**无默认值、可为空**；后台加主账号**必须选地区**，主播沿用所属团；采集脚本建档不带地区时留空，卡片头部显示「地区未填」、在展开档案的地区一行补。可选清单与校验在 `src/lib/competitors/regions.ts`。

**非目标（明确不做）**：
- 直播间实时数据（在线曲线、逐分钟人数、GMV 实时）——`online_note` 仅存人工观察近似值。
- 自动定时 / 线上爬虫跑数。
- 粉丝 / 视频量的完整历史趋势图（只留当前值 + 采集日期 + 按周聚合曲线）。
- 三级及以上层级（只允许「主账号 → 子账号」两级）。
- 单条视频 / 作品明细。
- 「一周妆造网格」（团 × 星期几 矩阵视图）——数据（带 `shot_on` 的截图）已备好，视图列为后续方向。

## 6. 权限

所有登录用户可读、可增删改（清单、团级字段、截图、归属）。service 层不做 `is_admin` 收紧，`canEdit` 恒为 `true`。快照写入只走 service-role 采集脚本。

---

# 第二部分 · 技术实现

## 7. 架构总览

沿用 newWith 既有分层，无新增架构范式：

```
supabase/migrations        建表 / 加列 / RLS / Storage 桶
src/lib/competitors/**     纯函数 + service.ts（ServiceResult<T>）
src/app/api/competitors/** REST（authGuard → service → NextResponse.json({data,error})）
src/app/[locale]/(app)/competitors/page.tsx   server page（force-dynamic）
src/components/competitors/**                  client 视图
scripts/record-competitor-snapshot.ts          service-role 采集脚本（唯一快照写入口）
```

技术栈：Next.js App Router、next-intl（zh/en/ja 三语 + parity 守卫）、Supabase（`@supabase/ssr` cookie 客户端 / service-role 脚本）、`node:test` + `--experimental-strip-types`、Tailwind、lucide-react。

## 8. 数据模型

### 8.1 迁移

| 迁移 | 内容 |
| --- | --- |
| `042_competitor_monitoring.sql` | `competitors` + `competitor_snapshots` 建表 + RLS `authenticated_only` |
| `043_competitor_dossier.sql` | `competitors` 补团级列；新建 `competitor_shots` + 索引 + RLS；建公开 Storage 桶 `competitor-shots` |
| `044_competitor_parent.sql` | `competitors` 加自引用 `parent_id`（`on delete cascade`）+ 索引 `idx_competitors_parent` |
| `20260818000000_competitor_shots_live_metrics.sql` | `competitor_shots` 加 `viewer_count` / `stream_started_at` / `captured_at`（直播态指标） |
| `20260819000000_competitor_snapshot_language.sql` | `competitor_snapshots` 加 `language`（主页语言，地区的辅助参考） |
| `20261009212901_competitor_quick_shot.sql` | 浏览器扩展一键上传：`competitor_shots` 加 `created_by`（→ users，上传人）+ 按人按天索引 + 去重部分唯一索引；新建 `competitor_viewer_readings`（在线人数读数）+ RLS |
| `20261127124106_competitor_shots_quality.sql` | `competitor_shots` 加 `quality_tier`（格式 check）/ `quality_auto`：截图那一刻读到的直播清晰度。两列均可为空，老截图为 null。**需在 Supabase 面板 SQL Editor 手动执行（尚未应用）**；文件末尾的账本登记段已由 `npm run migrations:stamp` 生成，执行时一并登记；数据库类型（`src/lib/supabase/database.types.ts`）已含这两列 |

> ⚠️ 迁移只能在 Supabase 面板 SQL Editor 手动跑（本仓库不本地 push 迁移）。042/043/044 均已应用；`20261127124106` **尚未应用**。部署顺序有容错：网页先上线、迁移没跑时，扩展 0.4.0 上传的 insert 因缺列被拒（`PGRST204` / `42703`），服务端（`quickShotService.ts`）会去掉两个清晰度键重插一次，上传仍然成功，只是这些图没有清晰度；仍建议先跑迁移再部署。
>
> **迁移前受影响的范围很窄**：截图库页面的默认视图（不带清晰度筛选）照常可用，因为列表按 `*` 取列、只有「带 `quality=` 筛选」才会把 `quality_tier` 写进查询条件（读回的行没有这两列时按 `null` 补，见 `withShotQuality`）；只有**按清晰度筛选**的检索请求会因找不到列而报错（500）。上传侧：扩展 0.4.0 带来的清晰度写不进库，insert 会被拒（PostgREST `PGRST204` / Postgres `42703`），服务端现在会**去掉 `quality_tier` / `quality_auto` 两个键重插一次**（图只上传一次，照常回 201 / 207；第一次失败的错误码与信息记进服务端日志），所以截图不会丢，只是这段时间没有清晰度；其他错误码不重试。老版本扩展不带这两个字段，不受影响。
>
> 尽管如此，**迁移仍应在部署之前执行**：先执行迁移，再部署网页、让运营更新扩展，这样清晰度从第一张截图起就有，也不依赖重试兜底。

### 8.2 表

**`competitors`（竞品清单 + 团级档案）** — 唯一键 `unique(platform, handle)`
- 基础：`id`、`platform`('tiktok' + check)、`handle`、`profile_url`、`display_name`、`note`、`created_at`
- 层级：`parent_id`（→ competitors.id，`on delete cascade`；空=团播主账号，非空=某主账号的主播子账号）
- 团级档案（043）：`avatar_url`、`region`(两位代码，无默认值、可为空——见上文 2026-10 说明)、`member_count`、`composition`（如「女子团·本地」）、`launch_city`、`launched_on`、`mc_note`、`online_note`、`latest_videos`(jsonb `[{url,title?}]`)

**`competitor_snapshots`（每日主页打点）** — 唯一键 `unique(competitor_id, captured_on)`
- `followers`、`likes`、`videos`、`following`、`display_name`、`bio`、`region`、`verified`、`raw`(jsonb)、`captured_at`
- `language`（20260819 加）：主页 rehydration JSON 的 `user.language`，即**账号的应用语言设置**。它是国别的代理指标而非权威值（日本团把语言设成 `en` 完全可能），只用于展示与和人工 `region` 交叉校验，**不自动覆盖 `region`**。判定逻辑在 `src/lib/competitors/profileLanguage.ts`：只有 `ja/ko/th/vi/id` 这类能明确推出地区的语言才提示不一致，`en` 这类跨地区语言一律不提示。⚠️ 快照的 `region` 列实测一直是空的（采集脚本不读它），所以展开档案里的「地区」回退到 `competitors.region`。
- 同日重采幂等覆盖（upsert）；`captured_on` 默认脚本运行时 UTC 当天。

**`competitor_shots`（手动上传截图）**
- `competitor_id`(→competitors, cascade)、`image_url`、`shot_on`(date)、`tag`（全妆/常服/主题；自动巡检 `live_auto`、扩展一键上传 `live_manual`；界面上这两个机器值分别显示为 自动巡检 / 插件（英文 Auto patrol / Extension，日文 自動巡回 / 拡張機能））、`caption`、`sort_order`、`created_at`
- 直播态（20260818）：`viewer_count`、`stream_started_at`、`captured_at`
- `created_by`（20261009，→ users，`on delete set null`）：扩展一键上传写入上传人；历史行与自动巡检为空。部分唯一索引 `(created_by, competitor_id, captured_at) where created_by is not null` 兜住重试与双击去重
- 清晰度（20261127，均可为空）：
  - `quality_tier`：截图那一刻从直播间播放器画质菜单读到的档位，规范化为小写，格式为 `original` 或 `<高度>p[<帧率>]`（如 `720p`、`1080p60`）。**不是固定列表**：可选档位由各直播间自己的流决定（已见过 Auto / Original / 720p / 540p / 360p，也见过多出 1080p60、720p60 的），所以 DB 只做格式 check（`^(original|[0-9]{3,4}p([0-9]{2,3})?)$`）而不是枚举，`quality.ts` 的 `parseQualityTier` 用同一个正则。选了 Auto 时存它当时落到的那一档（取自 `Auto(<档位>)`）
  - `quality_auto`：该档位是否来自「自动」选项。`quality_tier` 为空时恒为空（`parseShotQuality` 会一并置空）
  - **null = 未知**：老截图、老版本扩展上传的、读不出来的，两列都是 null，界面显示「未知」。**不会**用截图像素或视频高度去推断补值

**`competitor_viewer_readings`（在线人数读数，20261009）** — 唯一键 `unique(competitor_id, captured_at, source)`
- 扩展每次上传写：当前房间一行（`source='current'`，`viewer_source` 记 `room`/`anchored`/`sole` 三档来源）+ Following 侧栏里在库竞品各一行（`source='sidebar'`，同一时刻的横截面）
- `viewer_count`（解析并钳位到 int4，读不出为空）、`viewer_text`（页面原文，如 1.3K）、`shot_id`（→ competitor_shots，`on delete set null`）、`created_by`
- 同一账号同一时刻会同时有 `current` 与 `sidebar` 两行：两处刷新时刻不同，横向比较各房间统一用 `sidebar`

**Storage**：公开桶 `competitor-shots`（上传照搬 `items/photo` 套路，5MB + 图片类型校验）。

### 8.3 数据分工原则

随时间变化的身份/指标（`display_name`/`bio`/`region`/`language`/`verified`/`followers`/`likes`/`videos`）留在 `competitor_snapshots`，卡片取最新一条；团级稳定属性落在 `competitors`；粉丝曲线由 snapshots 按周聚合。

### 8.4 RLS

四表（含 `competitor_viewer_readings`）均 `authenticated_only`。写权限在 service 层放开给所有登录用户；快照写入走 service-role（绕 RLS）。

## 9. 域层（`src/lib/competitors/`）

| 文件 | 职责 | 测试 |
| --- | --- | --- |
| `metrics.ts` | `parseCount("1.2M"→1200000)` / `formatCount(n→"1.2M")`（零 import，脚本+视图共用） | `metrics.test.ts` |
| `chart.ts` | `buildWeeklyCurve(weekly)` → 0–100 百分比点集 + polyline 几何（含日期刻度） | `chart.test.ts` |
| `weekly.ts` | `weekStartOf(date)`（ISO 周一）/ `bucketFollowersByWeek(history)`（每周取最后一次快照，空值跳过） | `weekly.test.ts` |
| `regionRuler.ts` | `buildRegionRuler({competitors,region,timeZone,now,currentId})` 把同地区已采到开播时刻的账号摊到一条 24h 轴上：递归含子主播、按 region 过滤、只取近 14 天、每档画中位数 ±30min 段、`established` 标记是否达 3 场门槛；轴端按整点对齐且至少 8 小时宽 | `regionRuler.test.ts` |
| `regions.ts` | `REGION_CODES` 可选清单 / `normalizeRegion` 入参规整（只收清单内代码）/ `resolveNewRegion` 新建时取值（主账号必选、子账号沿用父账号）/ `regionOptions` 编辑下拉保留清单外现值 | `regions.test.ts` |
| `mentions.ts` | `extractMentionedHandles(bio, self)` 提取 bio 里 @ 的 handle（排除自身/邮箱域名/去尾点/大小写去重/上限20） | `mentions.test.ts` |
| `assemble.ts` | `parseHandleFromUrl` + `assembleBoard(competitors,snapshots,shots,canEdit)`：组装 latest/history/weekly/shots，并做**父子嵌套**（`parent_id` 空→顶层，非空→挂到父的 `related`；悬空 parent_id 回退顶层） | `assemble.test.ts` |
| `types.ts` | 领域类型（`Competitor`/`CompetitorSnapshot`/`CompetitorShot`/`WeeklyPoint`/`CompetitorWithHistory`(含 `related`)/`CompetitorBoard`） | — |
| `service.ts` | `ServiceResult<T>` + `getCompetitorBoard` / `addCompetitor` / `updateCompetitor` / `deleteCompetitor` / `addShot` / `updateShot` / `deleteShot` / `assertValidParent`；`CompetitorFields`（含 `parent_id`） | — |
| `liveProbe.ts` | 注入直播间页面的探针源码：在线人数三档判据、Following 侧栏横截面（可限定只读 Following 频道）、按 object-fit 算画面矩形（可选不静音）；扩展用法按频道标题认 Following，读数附带侧栏状态 `co_live_status` | `liveProbe.test.ts` |
| `pageReader.ts` | 扩展点击那一刻注入的一次性读取函数（复用 liveProbe，装在一次性宿主上、不留状态）；`renderReaderModule()` 生成 `extensions/live-shot/generated/page-reader.js` | `pageReader.test.ts`（含生成文件逐字一致） |
| `quickShot.ts` | 一键上传的纯函数：Bearer 解析、handle 规范化、读数时刻窗口、日本时间 `shot_on`、人数原文限长与 int4 钳位、侧栏条目解析、读数行组装 | `quickShot.test.ts` |
| `quickShotService.ts` | `/api/competitors/quick-shot` 业务逻辑（依赖注入，不 import next）：鉴权、不在库 404、重试幂等、207 部分成功、今日上传数（按上传时刻的日本时间自然日） | `quick-shot-api.integration.test.ts` |
| `quality.ts` | 清晰度解析与展示：`parseQualityTier`（只认 `original` / `高度p[帧率]`，大小写与空白规范化，其余 null）、`parseShotQuality`（档位 + 是否自动，读不出一并 null）、`compareQualityTier`（original 在前，其余按高度降序、同高度带帧率的在前）、`KNOWN_QUALITY_TIERS` 与 `qualityFilterOptions`（筛选项 = 常见档位 + 已选中但不在常见列表里的 + 未知）、`qualityDisplay`（original / 未知走 i18n，其余原样显示）、`qualityBadgeText`（角标的可见文字与悬停 / 读屏文字，可见文字带「清晰度：」前缀） | `quality.test.ts` |
| `shotSearchQuery.ts` | 截图库检索的参数解析 `parseShotSearchQuery`、游标编解码 `encodeCursor` / `decodeCursor`、游标过滤串 `cursorFilter`（空值排后的三键全序）、`expandCompetitorIds`（主账号带上子账号） | `shotSearchQuery.test.ts` |
| `shotSessions.ts` | `assignSessions`：给每张截图标 `session_key`（自报开播时刻，没有则用 `captured_at` 对导入场次），并汇总各场的开播 / 下播 / 点赞；`sessionQueryWindow`：本页要取的导入场次的时间窗口 | `shotSessions.test.ts` |
| `shotLibraryGroups.ts` | `mergePage`：把一页页检索结果合并成按场次分组的列表（跨页同场并组、去重、汇总该场出现过的全部档位） | `shotLibraryGroups.test.ts` |
| `shotSearchService.ts` | `/api/competitors/shots/search` 的业务逻辑（依赖注入，不 import next）：构造检索查询、取导入场次、标注场次、主播选择器候选 | `shot-search-api.integration.test.ts` |

> 迭代 Map/Set/matchAll 结果时用 `Array.from(...)` 包裹——本项目 tsconfig target 较低，`for...of` 直接迭代会触发 TS2802（strip-types 单测不报、build 才报）。

**父账号校验 `assertValidParent`**（只允许两级、天然防环）：父必须存在且本身是主账号（`parent_id` 为空）、不能选自己、已有子账号者不能再变成子账号。`addCompetitor` / `updateCompetitor` 在写入前校验。

## 10. API（`src/app/api/competitors/`）

| 方法 | 路由 | 说明 |
| --- | --- | --- |
| GET | `/api/competitors` | 看板（含 `canEdit`、嵌套 `related`、`weekly`、`shots`、`sessionShots`（全部历史的截图场次，每场一行）、`shotAxis`、`shotsLoadedFrom`）。截图默认只带最近 10 个有图日；`?since=YYYY-MM-DD` 把起点往前推 |
| GET | `/api/competitors/shots?from=&before=` | 往历史翻页时补取 [from, before) 的截图 |
| GET | `/api/competitors/shots/search` | 截图库检索：主播 / 日期范围 / 清晰度筛选，游标分页，附场次信息（见下） |
| POST | `/api/competitors` | 加竞品，body `{ url? \| handle?, platform?, ...团级字段, parent_id? }` |
| PATCH | `/api/competitors/[id]` | 改团级字段 / 归属（`parent_id`） |
| DELETE | `/api/competitors/[id]` | 删竞品（级联删其快照 / 截图 / 子账号） |
| POST | `/api/competitors/upload` | 截图文件 → Storage → 返回公开 URL |
| POST | `/api/competitors/[id]/shots` | 加一条截图记录 `{image_url, shot_on?, tag?, caption?, sort_order?}` |
| PATCH·DELETE | `/api/competitors/shots/[shotId]` | 改 / 删截图 |
| POST·GET | `/api/competitors/quick-shot` | 浏览器扩展专用（只认 `Authorization: Bearer`，不走 Cookie）：POST multipart 上传截图 + 人数读数；GET 返回本人今天（日本时间，按上传时刻）的上传数 |

**`GET /api/competitors/shots/search`**（20261127，实现：`shotSearchService.ts`，路由只绑依赖）

参数（均可选；列表型参数用重复的键，如 `competitor=a&competitor=b`）：

| 参数 | 含义 |
| --- | --- |
| `competitor` | 主播 `competitors.id`（uuid），可重复，最多 50 个（`too many competitors`）；不传 = 不限主播。主账号与子账号都能选 |
| `children` | 选中主账号时是否连同它的子账号一起查，默认 `1`；`0` / `false` 关闭。不选主播时无意义。展开时只读 `parent_id` 属于所选账号的行（不整表读竞品表），展开后账号数上限 300（`too many accounts`） |
| `from` / `to` | 按 `shot_on` 过滤的起止日期（`YYYY-MM-DD`，含两端，`shot_on` 本身就是直播当地日历日，不做时区换算）；要求 `from ≤ to`；空串当缺省 |
| `quality` | 清晰度，可重复：任一合法档位（`original` / `720p` / `1080p60` …，只认格式，不限于常见档位）或 `unknown`（`quality_tier` 为空）；多个取并集，与具体档位混选时 `unknown` 并进同一个 or；去重后最多 20 个，超过 `400 too many quality values` |
| `cursor` | 上一页返回的 `nextCursor`，不透明串（base64url 编码的 `[shot_on, captured_at, id]`） |

- **不带日期参数就返回全部**，含没有 `shot_on` 的（手动上传可能出现）；一设 `from` 或 `to`，`shot_on` 为空的行就不返回。「默认最近 30 天」是页面把日期写进网址实现的，接口本身不替你加。
- **排序与游标**：`shot_on` 倒序、`captured_at` 倒序（两列空值都排后）、`id` 倒序，保证全序；游标取上一页最后一行的这三个键，下一页是全序里严格位于游标之后的行（`cursorFilter` 把「空值排后」展开成一层 `or`，每个值进串前都校验过，防注入）。游标里的 `captured_at` 保留库里读回的原样写法（可能带微秒、`+00:00`），以免截断精度后等值比较失配。
- **页大小**：`SHOT_SEARCH_PAGE_SIZE = 60`，多取 1 行判断有没有下一页；没有下一页时 `nextCursor` 为 `null`。
- **鉴权与读取范围**：`authGuard({ allowScope: COMPETITORS_SCOPE })`，与 `/api/competitors/shots` 完全一致——受限账号（`competitors` 范围）可读，返回全部竞品的截图，不按账号做范围限制；接口只读、无写操作。
- **响应**：`{ data: { shots, sessions, nextCursor }, error: null }`。`shots` 是截图行（与看板同一组列，含 `quality_tier` / `quality_auto`、`uploader`），每行多一个 `session_key`；`sessions` 是本页涉及场次的字典，以 `session_key` 索引，值含 `startedAt` / `endedAt` / `approxEnd` / `likes` / `title`。
- **场次归属**（`shotSessions.ts`，判据与 `liveSessions.ts` 文件头一致）：截图自报的开播时刻 `stream_started_at` 落在某条**导入**场次（`source=history`）的 `[开播 − 10 分钟, 下播]` 内就属于该场（下沿放宽是因为直播间自报的开播时刻带秒、导入的是整分钟；断线重连后自报的更晚开播时刻也并进来）；落不进任何导入场次的，以它自己的开播时刻成一场（`approxEnd`，没有下播与点赞）。**没有（或读不出）`stream_started_at` 的图**（浏览器扩展上传的图都是这样，只有采集脚本会写自报开播时刻）：用 `captured_at` 当探针、套同一判据去对导入场次，对上就并入该场（带场次信息：时长、点赞与标题）；对不上、或 `captured_at` 也没有，就归入「未归场次」（界面「未归场次」），按 `shot_on` 分组，不按截图间隔合成场次。所以要在截图库里看到扩展截图的场次时长与点赞，需先用扩展「读开播记录」导入该主播的开播历史。有自报开播时刻的图行为不变（`captured_at` 不参与）。
- **错误**：非法参数 `400`，响应 `{ data: null, error: 'invalid competitor' | 'invalid children' | 'invalid from' | 'invalid to' | 'from after to' | 'invalid quality' | 'too many quality values' | 'too many competitors' | 'too many accounts' | 'invalid cursor' }`；未登录 / 范围不符沿用 `authGuard` 的状态码与响应体；库错误 `500`。

约定：`authGuard()` → `instanceof NextResponse` 兜 401 → service → `NextResponse.json({data,error})`。无 server action、无 `revalidatePath`；client 增删改后重取 `GET /api/competitors`。

## 11. 视图（`src/components/competitors/`）

- `CompetitorDossierView`：主视图。顶部添加框（输入 + 「归属」下拉：团播主账号 / 挂到某主账号）；只渲染顶层主账号；提供 `refresh` / `add` / `remove` / `assignParent`（PATCH `parent_id`）。
- `CompetitorCard`：单卡。档案条（头像 + 团名 + 认证 + @handle + `JP` + 一行指标）+ 「归属」下拉（叶子卡）+ 打开主页 + 展开 + 删除。
  - **主账号（顶层）**：1:3 双栏——左近 4 周粉丝曲线、右**半屏大图**截图墙；「关联主播 (N)」折叠区递归渲染子账号；展开区显示完整团级字段 + 每日历史打点表。
  - **子账号（nested，`compact`）**：紧凑堆叠——纤细一行粉丝曲线 + **小图**截图。
- `ShotAlbum`：截图相册。整页共用一条日期轴，一屏 5 天，每天一格；封面是当天最新一张，其余显示「+N」；点开进灯箱，默认停在封面。截图按日期窗口加载：首屏只取最近 10 个有图日，往前翻到离已加载边界不足一屏时后台补取下一段；还没取回的日期显示占位格，不提供补图入口。标签 `live_auto` / `live_manual` 按界面语言显示，其它 tag 原样显示。
- `ShotUploader`：上传格。点击选图或 ⌘V 粘贴（`compressImage` 客户端压缩后上传）；`compact` 小尺寸。
- `WeeklyFollowersCurve`：近 4 周粉丝曲线（复用 `chart.buildWeeklyCurve`）；`compact` 纤细一行。
- `compressImage.ts`：canvas 缩到长边 ≤1280 + 转 WebP(q0.82)，压不小则回退原图、GIF 跳过——降低 Supabase 存储 / 出网流量。

导航：侧栏「创作者」分组下 `/creators`（创作者列表）+ `/competitors`（竞品监测）。

### 11.1 截图库页面 `/competitors/shots`（20261127）

竞品监测页顶部 tab（`CompetitorTabs`：团播账号 / 竞品公司 / 开播时段 / **截图库**）里的第四个，独立路由；用来跨主播、跨场次浏览全部历史截图（看板卡片里的相册仍只按日期轴一屏屏往前翻，交互没改）。页面是 server page（`force-dynamic`，`authGuard({ allowScope: COMPETITORS_SCOPE })`，受限账号可进，只读）：服务端取好主播候选（`listCompetitorOptions`，全部竞品账号）和「今天」（按日区业务日 `HOME_ZONE`，与 `shot_on` 同一口径），交给客户端 `ShotLibraryView`。

- **筛选条**（`ShotFilterBar`）：主播（可搜索多选，主账号下缩进列出其子账号）、「包含关联主播」开关、起止日期、清晰度多选按钮（`original` / 1080p60 / 720p60 / 720p / 540p / 360p / 未知；网址里带了别的档位如 `quality=480p`，也会补进选项里，免得看不见也取消不掉）。
- **筛选写进网址**：参数名与检索接口一致（`competitor` / `children` / `from` / `to` / `quality`），改动用 `history.replaceState` 写回，不留历史、不触发服务端重取，可分享、可刷新保留；手改出来的非法值就地丢掉。`from` / `to` 总是写出来（空串 = 不限），所以「清除日期」后刷新不会被补回默认值。
- **默认最近 30 天**：首次进入网址没带日期，就把「含今天在内的最近 30 天」写进网址，写完再查（不先发一个不限日期的请求）。
- **按场次分组**：每组一个标题块——主播名 + `@handle`，第二行是开播时刻（按该账号所在地区的时区，没有地区时按界面语言时区）、时长与点赞（仅导入场次有，下播是推断值时不显示时长）、张数。**标题行不显示清晰度**：清晰度是每张图自己的状态，只在每张图的角标与灯箱里显示，不做场次级汇总。没归到场次的图标「未归场次」并按日期分组。场次归属规则（含 10 分钟容差）见 §10。分组顺序：先按分组所在日期倒序，同日按组内最近一张截图的时刻（`captured_at`）倒序，没有截图时刻的（含未归场次）垫在当日最后，没有日期的排在最后，`key` 兜底；这与接口按 `captured_at` 倒序的翻页同向，无限滚动只会往后追加分组，不会插到已看过的内容上方（标题行上仍显示开播时刻）；不同主播的场次可以交错。
- **跨页合并**：一场的截图会跨页，客户端 `mergePage` 把同一 `session_key` 的图并进已有分组，不另起标题行；同 id 只留一张。
- **清晰度角标**（`QualityBadge`）：每张缩略图右上角一个小标签，**画面文字带「清晰度：」字样**（如「清晰度：720p」，`original` 显示「清晰度：原画」；英文 `Quality: 720p`、日文「画質：720p」），不写「自动」（「自动」只在悬停提示与读屏文字里）；**读不到（`quality_tier` 为空）显示「清晰度：未知」，不隐藏**。老截图也都是「清晰度：未知」。可见文字由纯函数 `qualityBadgeText` 生成。
- **灯箱**：点缩略图打开 `ShotLightbox`（按组传入，下载文件名与开播时区只认一个账号）。灯箱底部信息层**始终显示清晰度**（同样带「清晰度：」字样，并在后面加「 · 自动」标记），没有直播态字段的截图（如手动上传）也显示「清晰度：未知」；看板相册里点开同一个灯箱，同样能看到。该页的灯箱只读（`canEdit=false`）。
- **无限滚动**：滚到离底 600px 时自动取下一页（`IntersectionObserver`），也有「加载更多」按钮；翻页失败不自动重试，出错误块与「重试」；换筛选时在途请求整组取消。空结果有空态；首屏加载失败有重试；到底显示「已经到底了」。

## 12. 采集与「下探」工作流

`scripts/record-competitor-snapshot.ts`（service-role，唯一快照写入口）：
1. 用内置浏览器逐个打开 TikTok 主页，读指标 + bio。
2. 组装 JSON 跑脚本：`node --env-file=.env.local --experimental-strip-types scripts/record-competitor-snapshot.ts < payload.json`
3. 脚本按 `(platform,handle)` upsert 竞品、按 `(competitor_id,captured_on)` upsert 当日快照；数字缺失用 `raw` 缩写经 `parseCount` 解析。
4. **下探一跳**：从该竞品 bio 用 `extractMentionedHandles` 提取 @主播，作为子账号 upsert（`parent_id=父`、`note=来自 @父 简介`，`ignoreDuplicates`——已存在则不动、不重挂）。只加条目不递归、不强抓数据。

> `ignoreDuplicates` 意味着**存量账号不会被自动改归属**；批量纠正存量归属需显式 `UPDATE competitors SET parent_id ... WHERE handle=...`（按 handle 精确匹配）。注意部分主播 handle 是日文昵称，bio 的 @提及未必与库内 handle 一致，需人工核对。

### 12.1 浏览器扩展一键上传

`extensions/live-shot/`（Chrome MV3，开发者模式加载）：人在 TikTok 直播间页面点图标，扩展截下竖屏直播画面、读当前房间与 Following 侧栏同期竞品的在线人数，用后台账号登录后上传到 `/api/competitors/quick-shot`。弹窗显示日本时间当日的截图数与上传数（上传数按上传时刻计）；没上传的截图在插件本地暂存最近 9 张，24 小时内补传仍按截图时刻归档。安装与已知限制见 `extensions/live-shot/README.md`（0.4.0 起还会读直播清晰度，见下），设计见 `docs/superpowers/specs/2026-10-09-live-shot-extension-design.md`，第二版见 `docs/superpowers/specs/2026-10-11-live-shot-extension-v2-design.md`。

#### 读取播放器画质菜单（清晰度，扩展 0.4.0）

截图那一刻，扩展随读数一起从直播间页面读出播放器当前的画质档位，一并上传。硬规则：**只认播放器菜单里的档位，绝不用视频高度（`videoHeight`）、截图像素尺寸去推断**；读不到就是 `null`（后台存空，界面显示「未知」）。真实页面核对记录见 `docs/superpowers/specs/2026-11-26-quality-recon.md`（菜单关闭时页面里读不到任何当前档位，所以必须展开菜单读）。

- **实现**：`liveProbe.ts` 的 `QUALITY_FACTORY_SRC`（字符串内零 import，与 `PROBE_FACTORY_SRC` / `CLIP_FACTORY_SRC` 并列），由 `pageReader.ts` 拼进注入函数、生成到 `extensions/live-shot/generated/page-reader.js`；画质读取放在整个读数的**最前**、独立 `try`（画面矩形、人数样本、缩放、视口宽度、`capturedAt` 都在它读完、面板关掉之后才量），读取函数是 async，`chrome.scripting.executeScript` 会等它跑完。
- **展开方式——合成悬停，不点击**：TikTok 播放器的设置面板是**悬停齿轮即展开**。往 `[data-e2e="control-setting"]`（及其 `[data-e2e="player-settings"]` 祖先）分发 `pointerover/pointerenter/mouseover/mouseenter/mousemove`，等面板里出现 Quality 行。全程**只发悬停 / 离开 / 移动事件**：不点齿轮、不点任何菜单项、不调用 `focus`、不碰 `video`，所以不会改画质、不抢焦点、不暂停播放。事件形状就是真机核对（quality-recon.md 2.7 / 2.8）时用的那种：只设 `bubbles` / `cancelable` / `composed`，**不带** `view`、`pointerType`、`button`、坐标（`clientX/Y` 取默认 0）。刻意不带坐标：离开事件若带着齿轮中心的坐标，floating-ui safePolygon 一类的逻辑会以为指针还在参照元素里、面板不关；悬停时的 `mousemove` 带播放器内坐标也可能唤出底部控制栏。每个事件各自 `try`，某一种事件构造器抛错不影响其它事件。页面上有多个齿轮（PK / 连麦布局）时，优先 `[data-e2e="player-settings"]` 里、离主 `<video>`（页面第一个 `video`）最近的那个，对不上就取第一个。`mousemove` 会不会顺带唤出播放器底部控制栏只能真机判断（见下方真机核对清单）。
- **看不见**：读取前往页面注入一段样式，让弹层（`[role="dialog"][class*="tux-popover"]`）`opacity:0`、`pointer-events:none`、去掉过渡与动画，面板虽然弹出但观看的人看不到任何闪动；读完后撤掉。插入后先确认 `style.sheet` 非空：页面 CSP 拦了内联样式时它是 `null`，此时**一个事件都不发**、直接 `quality: null`（面板藏不住就不能让它弹出来）。
- **读哪一行**：面板第一层的 Quality 行（`[role="menuitem"]`，右侧 `.text-UIText3` 里是当前值），先按行标签文字（Quality / 画质 / 畫質 / 清晰度）认行；界面语言不在词表里、标签一行都没认出时，才退而按值本身的格式（档位 / Auto）认行，且整个面板里这样的行必须**恰好一行**才采信，两行以上有歧义 → 读不到（`null`），绝不猜（避免 Orientation 之类别的设置行值也是 `Auto` 时被误认成画质；这些节点没有 `data-e2e` / `aria-*`，类名是不稳定的 Tailwind 原子类，只能靠文字与结构）。行必须在 `[role="dialog"][class*="tux-popover"]` 弹层里（隐藏样式只藏得住、关闭等待只等得到这种弹层），且这个弹层是设置面板（行在 `.setting-menu` 里）或悬停之后才出现的；Auto 子菜单的勾选项只认悬停之后才出现的弹层、或装着这行 Quality 的弹层里的 `menuitemradio`（不在任何弹层里的单选项，悬停前就有的不算）——页面上原本就勾着的别的单选项（如语言菜单）不会被误认成 Auto 的勾选项。
  - 值是 `original` 或 `NNNp[FF]`（如 `720p`、`1080p60`）→ `{ tier, auto: false }`，结束。
  - 第一层直接写成 `Auto(<档位>)`（含全角括号、「自动」「オート」前缀）→ 直接解析成 `{ tier: <档位>, auto: true }`，不进子菜单。
  - 值是纯 `Auto`（含「自动」「オート」；真机核对时第一层只显示 `Auto`）→ 不带实际档位。再往行内的 `[aria-haspopup]` 元素（不是整行）分发悬停，等子菜单出现，取 `aria-checked="true"` 那一项的文字，解析 `Auto(<档位>)` → `{ tier: <档位>, auto: true }`；括号里没有合格档位 → `null`，不猜。
- **收尾**：无论成败，`finally` 里分发离开事件，等设置面板与子菜单**自己关闭**（不需要 Esc、不点击），确认弹层都消失后才撤掉透明样式——否则随后的 `captureVisibleTab` 可能把仍在淡出的面板截进图里。没认出 Quality 行时弹层可能还没弹出来，要连续不在 300ms 才放行。等关闭时只看**悬停之前页面上没有的**弹层：悬停前先把已有的 `[role="dialog"][class*="tux-popover"]`（及单选项）元素引用存在本地数组里（不改页面 DOM、不打属性），无关的常驻弹层不会让每次读取都等满 1.5s；若原本就开着的那个正是我们读到 Quality 行的面板，仍然等它关。局限：透明样式的选择器分不出哪个是我们打开的，所以读取期间那个常驻弹层也会一并透明，读完撤样式即恢复。
- **面板关不掉（卡住）**：第一轮离开等满 1.5s 弹层还在，就再发一轮离开事件（这回也发给 Quality 行本身），外加一次落在页面左上角 `(0,0)` 的冒泡 `pointermove`/`mousemove`（发给 `document.body`，不点击），再等最多 0.5s。还在 = 卡住：**透明样式不撤**（面板仍看不见），读到的档位照样返回（档位是离开之前从我们自己的行 / 勾选项读的，卡住只说明面板没关），另报顶层 `panelStuck: true`；样式交给页内一个轮询（每 200ms 查一次）在我们打开的弹层消失后立刻撤，最多留 10s，到点无论如何都撤并停掉自己。轮询只认这一次读取自己的样式节点与「读取前已有的弹层」，状态都在这次调用的闭包里，两次读取重叠也互不干扰；`window` 上不挂任何东西。弹窗看到 `panelStuck` 照常截图（面板是透明的），通知栏多一句「读清晰度时播放器设置面板没有及时收起（已保持透明），请看一眼缩略图里有没有面板」。
- **时间上界（按真实时间）**：`QUALITY_WAIT`：轮询间隔 50ms；等面板最多 1s、等子菜单最多 1s、等弹层关闭最多 1.5s、重试离开再等最多 0.5s。所有等待按真实经过的时间计（页面里的 `performance.now()`，没有就 `Date.now()`）：悬停阶段（等面板、等子菜单）截止在开始后 2s；离开阶段第一段**总有自己完整的 1.5s**（悬停阶段被拖得再久也吃不掉，免得正常收起被误判成卡住）；重试那段不越过硬上界 `QUALITY_READ_HARD_MS = 5.5s`。正常时钟下最坏是 `QUALITY_READ_MAX_MS = 4s`；页面卡顿、后台标签页被节流、计时器严重迟到时最坏约 5.5s（再加最后一个迟到的轮询），不会因为「数轮询次数」被拖到十几秒。核对时面板约 0.2–0.3s 出现、子菜单约 0.1s 出现，正常情况远低于上界；Auto 比手选多一次子菜单悬停。弹窗另给 `chrome.scripting.executeScript` 套了 8s 时限（`lib/timeout.js`）：到点以专用的 `ReadTimeoutError` 失败，弹窗显示「读取超时，请重试」（带重试按钮）；executeScript 自己抛错仍是「没找到直播画面」。
- **失败行为**：找不到齿轮（页面不是直播间播放器）时什么都不碰，连样式都不注入；找不到 Quality 行、子菜单没出现、括号里没档位、任何一步抛错，都是 `quality: null`，**其它读数（人数、同期、画面矩形）照常**，截图与上传不受影响。上传时只有读到才带 `quality_tier` / `quality_auto`；后台对缺失、非法值一律按「没读到」处理（两列置空，`parseShotQuality`），**绝不因清晰度拒绝上传**。老版本扩展不传这两个字段，行为不变。服务端还兜了一层部署顺序：库里还没有这两列（迁移未执行）时，带档位的 insert 会以 `PGRST204` / `42703` 被拒，`quickShotService.ts` 此时去掉两个质量键重插一次（图只传一次，不二次上传；错误码与信息记日志，成功后照常 201 / 207）；别的错误码不重试。重复认领旧行时的档位补写失败同样只记日志、不影响上传结果。
- **弹窗**：确认页多一行「清晰度 720p」（自动档写「清晰度 720p（Auto）」；读不到写「清晰度 未知」）；这只是提示，不拦上传。暂存时档位只留合格式的字符串（`original` 或 `NNNp[FF]`，规范成小写），空串、乱码记 `null`。

**读取顺序与剩余限制**：画面矩形（`clip`）、人数样本、`visualScale`、`viewportWidth` 与 `capturedAt` 都是在画质读取**完成、面板已关**之后才测的，所以它们贴近随后 `captureVisibleTab` 的那一刻，不会被读画质的等待拖得过期。剩下的限制是读取本身：最坏要 ~4s（悬停、等面板、等关闭、重试离开；计时器严重迟到时约 5.5s），这段时间里页面不应滚动或缩放窗口；正常情况下读取很快，影响很小。

**真机核对清单（给人做的，下面每一项都还没做过，不要当成已验证）**：

1. 「加载已解压的扩展程序」加载 0.4.0，在真实直播间截图：手选档位时确认页显示该档位；选 Auto 时显示 `NNNp（Auto）`。
2. 至少查看 10 张截图（手选、Auto 各一半），确认图里没有设置面板、播放器底部控制栏、齿轮提示气泡的任何痕迹；拿 0.3.0 截的图对照。
3. 试一下只发 `mouseenter` / `mouseover`（不发 `mousemove`）时面板是否仍会展开——决定 `mousemove` 能不能去掉。
4. 读完后在页面控制台跑 `document.querySelectorAll('[role=dialog][class*=tux-popover]').length` 应为 0，且页面里没有残留的含 `opacity:0!important` 的 `<style>`。
5. 热闹的直播间里读取耗时在 ~4s 以内。
6. 读取前后 `document.activeElement` 都是 `BODY`，视频一直在播、音量不变。
7. 记下中文、日文 TikTok 界面里 Original 与 `Auto(…)` 分别叫什么（补进标签 / 档位正则）。
8. 面板关着时 `document.querySelectorAll('[role=menuitemradio][aria-checked=true]').length` 为 0。
9. `document.querySelectorAll('[data-e2e="control-setting"]').length` 为 1（PK / 连麦布局里也查一次）。
10. 点图标后立刻关掉弹窗、再打开：页面上什么都没留下（无弹层、无残留样式）。
11. 页面上插入的隐藏样式 `style.sheet` 非空（没有被 CSP 拦）。
12. 用扩展（隔离世界）发的悬停 / 离开事件，确认面板在离开等待（1.5s）之内自己收起，弹窗没有出现「设置面板没有及时收起」的提示。

> **验证状态（务必看）**
> - **已验证**：真实 TikTok 直播间里，**从页面控制台**跑的脚本——合成悬停能展开设置面板；透明样式下面板不可见；手选档位与 Auto（`Auto(360p)`）两种情形都读到正确值；分发离开事件后面板与子菜单 1.5s 内自己关闭；全程 `document.activeElement` 仍是 `BODY`、`video.paused` 一直为 false、播放时间正常前进，没有任何可见异常（记录见 quality-recon.md 2.7 / 2.8）。读取函数本身另有单元测试，用假 DOM 覆盖各分支、`finally` 收尾与时间上界。
> - **尚未验证**：**通过扩展注入（`chrome.scripting.executeScript`，默认 ISOLATED world）在真实直播间里读取**。上面的核对都是在页面自己的控制台里做的；从隔离世界分发的合成事件，页面的悬停处理是否照样响应、读到的结果是否一致，还没有在真实直播间里实测。因此「扩展 0.4.0 在真实直播间读到清晰度」目前**不能当作已验证**——上线前需要用实际加载的扩展在真实直播间验证一遍，并确认读取后画面、焦点、画质都没有被打扰。如果隔离世界里读不到，表现是所有截图的清晰度都是「未知」，不影响其它功能。
> - **同样未在真环境验证**：检索接口里游标 `captured_at` 带双引号时间戳写进 PostgREST `.or()` 的语法与微秒等值比较（只在内存替身里按语义验证过，需在真库上核对一次）；迁移 `20261127124106` 尚未在 Supabase 执行（见 §8.1）。

## 13. 测试与守卫

- 单测（`node:test`）：`metrics` / `chart` / `weekly` / `mentions` / `assemble`（含嵌套、悬空 parent、周聚合、截图排序）；截图库相关：`quality` / `shotSearchQuery`（含游标往返与过滤串）/ `shotSessions` / `shotLibraryGroups` / `shot-search-api.integration`；画质读取用假 DOM（`qualityFakeDom.ts`）测。
- 守卫：`test:i18n`（三语 key 对齐）、`test:no-bare-han`（tsx 无裸中文，全部走 `t()`）、`npx tsc --noEmit`、`npm run lint && npm run build`。

## 14. 当前边界与后续方向

**边界**：单平台 TikTok；截图为人工归档非实时；只两级层级；`captured_on` 按 UTC，可能与本地差一天；清晰度只对 0.4.0 及以后的扩展上传的新截图有值，历史截图不补（显示「未知」）；截图库不支持按标签、上传人筛选。

**后续方向**：多平台（快手/视频号，复用 `platform`）；半自动 / 定时采集；「一周妆造网格」聚合视图（数据已备）；竞品横向对比；与 Agent Service 结合做自然语言查询。

## 15. 参考

- 团播档案扩展设计：`docs/superpowers/specs/2026-07-28-competitor-live-dossier-design.md`
- 团播档案扩展实现计划：`docs/superpowers/plans/2026-07-28-competitor-live-dossier.md`
- 截图库与清晰度：设计 `docs/superpowers/specs/2026-11-26-competitor-shot-library-design.md`，实施计划 `docs/superpowers/plans/2026-11-26-competitor-shot-library.md`，画质菜单真实页面核对 `docs/superpowers/specs/2026-11-26-quality-recon.md`（读取算法以它为准）
- 相关 PR：#131（功能）、#132（更新日志）、#133（导航收进「创作者」）、#136（团播档案：截图/团级字段/按周曲线）、#137（配色可读 + 粘贴上传）、#138（大图 + 上传压缩）、#139（bio 下探关联主播）、#140（手动归属映射）、#141（措辞「团播主账号」）、#142（关联主播小图紧凑卡片）
