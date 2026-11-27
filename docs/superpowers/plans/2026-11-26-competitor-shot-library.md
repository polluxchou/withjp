# 竞品截图库 + 截图清晰度 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增 `/competitors/shots` 截图库（按主播、时间、清晰度检索，按场次分组），并让浏览器扩展在截图时读取播放器画质菜单里的档位、随图保存、在界面展示。

**Architecture:** `competitor_shots` 加两列（`quality_tier`、`quality_auto`）；扩展注入页面的读取函数新增「读画质菜单」一段，经 `quick-shot` 上传接口落库；新增只读检索接口 `GET /api/competitors/shots/search`（游标分页，服务端给每张图标场次键），新页面客户端按场次分组、无限滚动，复用 `ShotLightbox`。

**Tech Stack:** Next.js 16 / React 19 / next-intl / Supabase (PostgREST) / `node --test --experimental-strip-types` / Chrome MV3 扩展。

**Spec:** `docs/superpowers/specs/2026-11-26-competitor-shot-library-design.md`

## Global Constraints

- 清晰度只读播放器画质菜单；**读不到存空，显示「未知」；禁止用视频高度、截图像素推断**。
- 读取不得让观看者察觉：不闪屏、不改画质选择、不抢焦点；读不出来不得让整次上传失败。
- 档位只认格式、不做枚举：`original` 或 `NNNp[FF]`（高度 + 可选帧率，如 `720p`、`1080p60`；与迁移里的 check 约束同一个正则）；Auto 模式存它当时落到的那一档，`quality_auto=true`。
- 迁移只能在 Supabase 面板手动跑；用 `npm run migrations:stamp` 登记，`npm run gen:types` 重生类型（连不上库时手改 `src/lib/supabase/database.types.ts` 的 `competitor_shots` Row/Insert/Update 并在提交说明里写明）。
- 文案 zh / en / ja 三语齐全（`messages/{zh,en,ja}.json` 的 `competitors` 命名空间）；过 `npm run test:copy`（i18n、无裸汉字、样式令牌、lint 零警告）。
- 新增的 `*.test.ts` 必须追加进 `package.json` 的 `test` 脚本文件清单，否则不会被跑。
- 扩展读取函数的生成物 `extensions/live-shot/generated/page-reader.js` 不手改：改 `src/lib/competitors/pageReader.ts` / `liveProbe.ts` 后跑 `node --experimental-strip-types scripts/gen-extension-reader.mjs`；读取在 ISOLATED world 执行，注入字符串内零 import、零 TS 语法。
- 检索接口守卫与 `GET /api/competitors/shots` 一致：`authGuard({ allowScope: COMPETITORS_SCOPE })`，返回全部竞品的截图，不做按账号限制；新页面在 `/competitors/` 之下。
- `shot_on` 是直播当地的日历日，日期过滤直接比 `YYYY-MM-DD`，不做时区换算；竞品开播时刻按账号地区时区显示（`regionTimeZone`）。
- 提交信息用仓库惯例（`feat(competitors): …` 中文说明），末尾加 `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。

## Review Focus

1. 老版本扩展不传清晰度字段 → 上传照常成功，两列为空（Task 4 测试）。
2. 传来格式不符（既不是 `original` 也不是 `NNNp[FF]`）的 `quality_tier`，或 `quality_auto` 不是布尔 → 只丢清晰度，其余照常成功（Task 2、4 测试）。
3. 同一天有多张截图、含 `captured_at` 为空的手动上传、含 `shot_on` 为空的截图时，游标分页不漏不重（Task 5 测试）。
4. 一场直播的截图跨页 → 客户端合并成一个分组，标题行不重复（Task 7 测试）。
5. 受限账号（`competitors` 范围）能打开页面、调用检索接口；未登录返回 401（Task 6 测试）。

---

## File Structure

| 文件 | 职责 |
|---|---|
| `supabase/migrations/<stamp>_competitor_shots_quality.sql`（新） | 加两列 + 约束 |
| `src/lib/competitors/quality.ts`（新） | 档位常量、解析、展示用键 |
| `docs/superpowers/specs/2026-11-26-quality-recon.md`（新） | 真实直播间核对结论（选择器、读法） |
| `src/lib/competitors/liveProbe.ts`、`pageReader.ts`（改） | 读画质菜单的页面函数、读数里加 `quality` |
| `extensions/live-shot/popup.js`、`lib/api.js`、`lib/stash.js`、`manifest.json`（改） | 上传新字段、暂存带上、版本号 |
| `src/lib/competitors/quickShot.ts`、`quickShotService.ts`、`quick-shot/route.ts`（改） | 解析并写入清晰度 |
| `src/lib/competitors/shotSearchQuery.ts`（新） | 检索参数解析、游标编解码、keyset 过滤串、主账号展开子账号 |
| `src/lib/competitors/shotSessions.ts`（新） | 给截图标场次键、汇总场次信息 |
| `src/lib/competitors/shotSearchService.ts`（新） | `searchShots`、`listCompetitorOptions` |
| `src/app/api/competitors/shots/search/route.ts`（新） | 检索路由 |
| `src/lib/competitors/shotLibraryGroups.ts`（新） | 客户端分页合并成场次分组 |
| `src/components/competitors/ShotLibraryView.tsx`、`ShotFilterBar.tsx`、`QualityBadge.tsx`（新） | 页面主体、筛选条、清晰度角标 |
| `src/app/[locale]/(app)/competitors/shots/page.tsx`（新） | 页面入口 |
| `CompetitorTabs.tsx`、`ShotLightbox.tsx`、`types.ts`（改） | 加 tab、灯箱显示清晰度、类型加两字段 |
| `docs/competitors.md`、`extensions/live-shot/README.md`（改） | 文档 |

---

### Task 1: 真实直播间核对（spike，先做，不进产品代码）

**Files:**
- Create: `docs/superpowers/specs/2026-11-26-quality-recon.md`
- Create: `src/lib/competitors/__fixtures__/quality-menu-closed.html`、`quality-menu-open.html`（从真实页面存下来的相关片段）

**Interfaces:**
- Produces: 结论文档，写明①菜单关闭时页面上有没有可读的当前档位（画质按钮文字、`aria-*`、`data-e2e`、播放器内部状态），选择器原文；②菜单打开时「当前选中项」和 `Auto(720p)` 括号值的选择器；③打开菜单的触发元素（设置齿轮）及展开、收起的方式；④展开期间画面是否闪、是否改画质、焦点去哪；⑤决定：直接读 / 展开再收起 / 两条都做不到（此时停下找用户，不往下做）。Task 3 依据它写。

- [ ] **Step 1:** 在一个已登录 TikTok 的浏览器里打开任一直播间，用开发者工具核对上面五点；用户自己的真实截图显示菜单项为 Auto(720p)、Original、720p、540p、360p，设置齿轮在播放器右下。执行者若没有可用的已登录浏览器，把需要在控制台跑的查询发给用户，由用户回贴结果。
- [ ] **Step 2:** 把关闭态、打开态下相关 DOM 片段各存一份 fixture（去掉无关个人信息），写结论文档。
- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs/2026-11-26-quality-recon.md src/lib/competitors/__fixtures__
git commit -m "docs(competitors): 直播间画质菜单读取核对结论"
```

### Task 2: 迁移、类型与清晰度解析

**Files:**
- Create: `supabase/migrations/<stamp>_competitor_shots_quality.sql`（用 `npm run migrations:stamp` 取名）、`src/lib/competitors/quality.ts`
- Modify: `src/lib/competitors/types.ts`（`CompetitorShot` 加 `quality_tier: QualityTier | null`、`quality_auto: boolean | null`）、`src/lib/supabase/database.types.ts`
- Test: `src/lib/competitors/quality.test.ts`

**Interfaces:**
- Produces（`quality.ts`）：
  - `type QualityTier = string`（已通过格式校验的档位文字）；`KNOWN_QUALITY_TIERS`（筛选项里常驻的已知档位，仅作展示用，不做白名单）；`compareQualityTier`（original 最前，其余按高度降序、同高度带帧率在前）
  - `parseQualityTier(raw: unknown): QualityTier | null`（只认 `original` 与 `NNNp[FF]` 格式，大小写与首尾空白规范化，其余 null）
  - `parseQualityAuto(raw: unknown): boolean | null`（认 `true/false` 与 `'true'/'false'/'1'/'0'`）
  - `parseShotQuality(tier: unknown, auto: unknown): { tier: QualityTier | null; auto: boolean | null }`（tier 为 null 时 auto 一并置 null）
  - `qualityLabelKey(tier: QualityTier | null | undefined): 'qualityOriginal' | 'qualityUnknown' | null`（只有 original 与未知有专用文案，其余档位直接显示档位文字）

- [ ] **Step 1: 写失败测试** `quality.test.ts`：`parseQualityTier('720P ')==='720p'`、`'1080p60'==='1080p60'`、`'auto'→null`、`undefined→null`；`parseQualityAuto('1')===true`、`'yes'→null`；`parseShotQuality('bogus', true)` → `{tier:null,auto:null}`；`qualityLabelKey(null)==='qualityUnknown'`。
- [ ] **Step 2:** 运行 `node --test --experimental-strip-types src/lib/competitors/quality.test.ts`，预期失败。
- [ ] **Step 3:** 实现 `quality.ts`；写迁移：`alter table competitor_shots add column quality_tier text check (quality_tier ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$'), add column quality_auto boolean;`（可重复执行：用 `if not exists`）；更新类型文件。
- [ ] **Step 4:** 把 `quality.test.ts` 追加进 `package.json` 的 `test` 清单；运行 `npm test` 与 `npm run test:migrations`，预期通过。
- [ ] **Step 5: Commit** `feat(competitors): 截图加清晰度两列与解析函数`

### Task 3: 扩展读取画质菜单

**Files:**
- Modify: `src/lib/competitors/liveProbe.ts`（新增 `QUALITY_FACTORY_SRC`，写法照 `CLIP_FACTORY_SRC`）、`src/lib/competitors/pageReader.ts`（`PAGE_READER_SRC` 返回值加 `quality`）、`extensions/live-shot/generated/page-reader.js`（重新生成）
- Test: `src/lib/competitors/pageReader.test.ts`（在现有假 DOM 上加场景）、`liveProbe.test.ts`

**Interfaces:**
- Consumes: Task 1 结论文档里的选择器与读法。
- Produces: 读数新增 `quality: { tier: string | null; auto: boolean | null } | null`，`tier` 取值已规范为 `original` 或 `NNNp[FF]` 格式的档位文字，或 null（规范化在页面函数里用与 `parseQualityTier` 同一套规则，不在扩展里另写判据）；读不到整个对象给 `null`；读取过程抛错也不得让整个读数失败（单独 try，失败即 `null`）。

- [ ] **Step 1: 写失败测试**：用 Task 1 的 fixture 内容造假 DOM，断言：关闭态（或结论文档约定的读法）读到 `{tier:'720p',auto:true}`（对应 `Auto(720p)`）；手选 540p 读到 `{tier:'540p',auto:false}`；Original 读到 `{tier:'original',auto:false}`；菜单读不到返回 `quality: null` 而 `viewer`、`clip` 等其它字段仍正常。
- [ ] **Step 2:** 运行 `node --test --experimental-strip-types src/lib/competitors/pageReader.test.ts`，预期新增用例失败。
- [ ] **Step 3:** 按 Task 1 的结论实现。若结论是展开再收起：展开、读取、收起放在同一个同步调用栈内，收起后恢复原焦点元素；`clip` 的画面矩形在展开前读取；不改 `video.muted`。重新生成 `page-reader.js`。
- [ ] **Step 4:** 运行 `node --test --experimental-strip-types src/lib/competitors/pageReader.test.ts src/lib/competitors/liveProbe.test.ts`，预期通过。
- [ ] **Step 5:** 在真实直播间手动验证（加载解压扩展，开发者模式）：三种画质设置下各截一张，弹窗读到的档位与播放器一致；肉眼确认读取时无闪屏、画质选择没变。把结果记进 `quality-recon.md` 末尾。
- [ ] **Step 6: Commit** `feat(competitors): 扩展读取播放器画质菜单`

### Task 4: 上传链路（扩展 → 接口 → 库）

**Files:**
- Modify: `extensions/live-shot/popup.js`（`captureNow` 把 `reading.quality` 放进暂存项；确认页多显示一行清晰度文字，读不到显示「未知」）、`extensions/live-shot/lib/api.js`（`upload` 里 `form.set('quality_tier', …)`、`form.set('quality_auto', …)`，没有就不设）、`extensions/live-shot/lib/stash.js`（暂存项序列化带上 `quality`）、`extensions/live-shot/manifest.json`（版本 `0.3.0`→`0.4.0`）、`src/lib/competitors/quickShot.ts`、`src/lib/competitors/quickShotService.ts`（`ShotRow` 加 `quality_tier: QualityTier | null`、`quality_auto: boolean | null`，用 `parseShotQuality(form.get('quality_tier'), form.get('quality_auto'))` 填）
- Test: `extensions/live-shot/lib/api.test.ts`、`extensions/live-shot/lib/stash.test.ts`、`src/app/api/competitors/quick-shot/quick-shot-api.integration.test.ts`（以及 `quickShotService` 现有测试文件，若有）

**Interfaces:**
- Consumes: `parseShotQuality`（Task 2）、读数 `quality`（Task 3）。
- Produces: `competitor_shots` 行带两列；老扩展不传字段 → 两列 null。

- [ ] **Step 1: 写失败测试**：`api.test.ts`——传 `reading.quality={tier:'720p',auto:true}` 时表单含 `quality_tier=720p`、`quality_auto=true`；`quality` 为空时表单**不含**这两个键。服务层/集成测试——带合法字段 → `insertShot` 收到对应值；不带字段 → 收到 `null,null`；`quality_tier=1080p` → 收到 `null,null` 且响应仍是 201、截图照常写入；`stash.test.ts`——暂存再取出 `quality` 不丢。
- [ ] **Step 2:** 运行这三个测试文件，预期新增用例失败。
- [ ] **Step 3:** 实现上述改动；服务层绝不因清晰度字段非法返回 4xx。
- [ ] **Step 4:** 运行 `npm test`，预期通过。
- [ ] **Step 5: Commit** `feat(competitors): 上传链路带上截图清晰度`

### Task 5: 检索参数、游标与场次标注（纯函数）

**Files:**
- Create: `src/lib/competitors/shotSearchQuery.ts`、`src/lib/competitors/shotSessions.ts`
- Test: `src/lib/competitors/shotSearchQuery.test.ts`、`src/lib/competitors/shotSessions.test.ts`

**Interfaces:**
- Produces（`shotSearchQuery.ts`）：
  - `SHOT_SEARCH_PAGE_SIZE = 60`
  - `interface ShotSearchFilters { competitorIds: string[]; includeChildren: boolean; from: string | null; to: string | null; qualities: (QualityTier | 'unknown')[] }`（`to` 含当天；`competitorIds` 为空 = 全部）
  - `interface ShotCursor { shotOn: string | null; capturedAt: string | null; id: string }`
  - `parseShotSearchQuery(params: URLSearchParams): { ok: true; filters: ShotSearchFilters; cursor: ShotCursor | null } | { ok: false; error: string }`（参数名：`competitor`（可重复）、`children`（默认 `1`）、`from`、`to`、`quality`（可重复，含 `unknown`）、`cursor`；日期用 `isValidShotDate` 校验；`from > to` 或非法游标 → `ok:false`）
  - `encodeCursor(c: ShotCursor): string` / `decodeCursor(raw: string): ShotCursor | null`（URL 安全，损坏返回 null）
  - `expandCompetitorIds(ids: string[], rows: { id: string; parent_id: string | null }[], includeChildren: boolean): string[]`（去重；ids 为空返回空数组表示「不限」）
  - `cursorFilter(c: ShotCursor): string`：产出 PostgREST `.or()` 过滤串，表示「按 `shot_on` 降序、`captured_at` 降序、`id` 降序，空值排后」的排序下严格位于游标之后的行。
- Produces（`shotSessions.ts`）：
  - `interface ShotSessionInfo { key: string; competitorId: string; startedAt: string | null; endedAt: string | null; approxEnd: boolean; likes: number | null; title: string }`
  - `assignSessions<T extends Pick<CompetitorShot,'competitor_id'|'stream_started_at'|'shot_on'>>(shots: T[], historySpans: Map<string, LiveSpan[]>): { shots: (T & { session_key: string })[]; sessions: Record<string, ShotSessionInfo> }`
  - 规则：`stream_started_at` 落在某导入场次 `[开播 − SHOT_MATCH_TOLERANCE_MS, 下播]` 内 → 键 `${competitor_id}|${该场开播ISO}`，信息取自导入记录；否则有 `stream_started_at` → 键 `${competitor_id}|${stream_started_at 的 toISOString()}`，信息只有开播时刻；都没有 → 键 `${competitor_id}|undated|${shot_on ?? 'none'}`，`startedAt` 为 null。`LiveSpan`、`SHOT_MATCH_TOLERANCE_MS` 来自现有 `liveSessions.ts`。

- [ ] **Step 1: 写失败测试**：`parseShotSearchQuery`——无参数时 `from/to` 为 null、`includeChildren` 为 true；`from=2026-11-10&to=2026-11-01` → `ok:false`；`quality=unknown&quality=720p` 解析为两项；`encodeCursor/decodeCursor` 往返相等、乱码返回 null；`expandCompetitorIds(['p'], rows, true)` 含 `p` 的子账号，`false` 时只有 `p`。`cursorFilter`——对下面每种游标，在一份内存里造的有序样本行上用同一规则模拟，断言「游标之后」的集合与按全序切出的集合一致，且相邻两页拼起来既不漏也不重：①三键都有值，同一 `shot_on` 下多张图；②`captured_at` 为 null（手动上传）夹在同一天里；③`shot_on` 为 null 的行（排在全部有日期的行之后）。`assignSessions`——落入导入场次容差内的两张图得到同一键；断线重连自报了更晚的开播时刻、仍落在导入场次内的图并入同一场；无 `stream_started_at` 的图键为 `…|undated|<shot_on>`。
- [ ] **Step 2:** 运行两个测试文件，预期失败。
- [ ] **Step 3:** 实现。`cursorFilter` 的分支按游标哪几个字段为空逐种展开；值进过滤串前必须已通过校验（日期用 `isValidShotDate`，时间戳用 `Date.parse` 回读比对，`id` 限 uuid 字符），防过滤串注入。
- [ ] **Step 4:** 两个测试文件追加进 `package.json` 的 `test` 清单；`npm test` 通过。
- [ ] **Step 5: Commit** `feat(competitors): 截图检索参数、游标与场次标注`

### Task 6: 检索服务与路由

**Files:**
- Create: `src/lib/competitors/shotSearchService.ts`、`src/app/api/competitors/shots/search/route.ts`
- Test: `src/app/api/competitors/shots/search/shot-search-api.integration.test.ts`（照 `quick-shot-api.integration.test.ts` 的写法）

**Interfaces:**
- Consumes: Task 5 全部、`BOARD_SHOT_COLUMNS`（`service.ts`）、`liveSpansOf` / `liveSessionRows`、`ServiceResult` 与 `ok/err`（`service.ts` 同款）。
- Produces:
  - `interface SearchShot extends CompetitorShot { session_key: string }`
  - `interface ShotSearchPage { shots: SearchShot[]; sessions: Record<string, ShotSessionInfo>; nextCursor: string | null }`
  - `searchShots(filters: ShotSearchFilters, cursor: ShotCursor | null): Promise<ServiceResult<ShotSearchPage>>`：展开主账号→子账号；日期范围按 `shot_on` 过滤，**设了 `from` 或 `to` 就不返回 `shot_on` 为空的行，都没设则包含**；清晰度过滤含 `unknown` = `quality_tier is null`；排序 `shot_on` 降序（空值排后）、`captured_at` 降序（空值排后）、`id` 降序；多取 1 行判断是否还有下一页，取 `SHOT_SEARCH_PAGE_SIZE` 行；对结果涉及的竞品取其导入场次（`competitor_live_sessions`，走 `fetchAllRows`）算场次。
  - `listCompetitorOptions(): Promise<ServiceResult<{ id: string; handle: string; display_name: string | null; parent_id: string | null; region: string | null }[]>>`
  - 路由：`GET /api/competitors/shots/search` → `{ data: ShotSearchPage, error: null }`；参数非法 400；未登录 401；错误码映射用现有 `httpStatusForError`。

- [ ] **Step 1: 写失败测试**：未登录 401；受限账号（`access_scope=competitors`）200；`from=…&to=…` 不返回 `shot_on` 为 null 的行、不带日期则返回；`quality=unknown` 只返回档位为空的行；非法 `cursor` 400；连续取两页（造 130 行，含同一天多张、含 `captured_at` 为空的行）拼起来恰好等于全集、无重复。
- [ ] **Step 2:** 运行该测试，预期失败。
- [ ] **Step 3:** 实现服务与路由，路由层沿用 `authGuard({ allowScope: COMPETITORS_SCOPE })` 的写法（参照 `shots/route.ts`）。
- [ ] **Step 4:** 追加进 `test` 清单；`npm test` 通过；`npm run audit:rls` 无新增告警（只读已有表）。
- [ ] **Step 5: Commit** `feat(competitors): 截图检索接口`

### Task 7: 截图库页面

**Files:**
- Create: `src/lib/competitors/shotLibraryGroups.ts`、`src/components/competitors/ShotLibraryView.tsx`、`ShotFilterBar.tsx`、`QualityBadge.tsx`、`src/app/[locale]/(app)/competitors/shots/page.tsx`
- Modify: `src/components/competitors/CompetitorTabs.tsx`（`CompetitorTab` 加 `'shots'`，`HREF.shots='/competitors/shots'`，`items` 加 `tabShots`）、`ShotLightbox.tsx`（在在线人数一行旁用 `QualityBadge` 展示 `selected.quality_tier`，读不到显示「未知」）、`messages/zh.json`、`en.json`、`ja.json`
- Test: `src/lib/competitors/shotLibraryGroups.test.ts`

**Interfaces:**
- Consumes: `ShotSearchPage`、`SearchShot`、`ShotSessionInfo`（Task 6）；`QualityTier`、`qualityLabelKey`（Task 2）。
- Produces（`shotLibraryGroups.ts`）：
  - `interface ShotGroup { key: string; competitorId: string; startedAt: string | null; info: ShotSessionInfo | null; shots: SearchShot[]; tiers: QualityTier[]; hasUnknown: boolean }`
  - `mergePage(groups: ShotGroup[], page: ShotSearchPage): ShotGroup[]`：同一 `session_key` 并入已有分组（不重复建分组、不重复同一张 `id`）；`tiers` 为出现过的全部档位，按 `compareQualityTier` 排序（original 在前，其余自高到低，如 1080p60、720p60、720p）；分组顺序按开播时刻倒序，无开播时刻的（未归场次）按其 `shot_on` 倒序排在对应日期位置、不报错。
  - `QualityBadge({ tier }: { tier: QualityTier | null })`

- [ ] **Step 1: 写失败测试** `shotLibraryGroups.test.ts`：两页里同一场的图（同一 `session_key`）合并成一个分组且分组数不变；同一 `id` 重复出现只保留一张；混有 720p 与 540p 的分组 `tiers===['720p','540p']`（按 `compareQualityTier` 排序）；有 `quality_tier` 为 null 的图时 `hasUnknown===true`；未归场次键的图按 `shot_on` 归组。
- [ ] **Step 2:** 运行该测试，预期失败。
- [ ] **Step 3:** 实现 `mergePage`；页面 `page.tsx`（服务端：`authGuard` 同首页、取 `listCompetitorOptions`，把选项传给客户端）；`ShotLibraryView`：筛选状态读写 URL 参数（与 Task 5 同名），**首次进入且 URL 没带日期时，把 `from/to` 设成最近 30 天写进 URL**；用 `IntersectionObserver` 触底加载下一页，空态、加载失败重试；分组标题行显示主播名、开播时间（`regionTimeZone(c.region, 界面时区)`）、时长/点赞（有则显示）、`tiers` 列表（有 `hasUnknown` 追加「未知」）；缩略图右上角 `QualityBadge`；点缩略图打开 `ShotLightbox`，用法照 `ShotAlbum.tsx`。`ShotFilterBar`：主账号/子账号可搜索多选、「含关联主播」开关（默认开）、日期范围、清晰度多选（常驻已知档位 + 读到过的其它档位 + 未知）、「清除日期」。
- [ ] **Step 4:** 补齐三语文案（tab 名、筛选标签、空态、重试、original 与「未知」的名称、未归场次）；追加测试进清单；运行 `npm test`、`npm run test:copy`、`npm run build`，预期通过。
- [ ] **Step 5:** 浏览器里手动验证：`npm run dev` 打开 `/competitors/shots`，选一个有子账号的主账号查历史、切换清晰度筛选、滚动到下一页、点开灯箱看清晰度，用一个受限账号登录确认能进入；窗口缩到手机宽度检查不横向滚动。
- [ ] **Step 6: Commit** `feat(competitors): 截图库页面`

### Task 8: 文档收尾

**Files:**
- Modify: `docs/competitors.md`（§8.2 `competitor_shots` 加两列说明、§10 加检索接口、§11 加截图库页面与清晰度角标、§12.1 加读画质菜单与读不到时的行为）、`extensions/live-shot/README.md`（0.4.0：新增清晰度读取、需要重新加载扩展）

- [ ] **Step 1:** 更新两份文档，并在 `docs/competitors.md` 的迁移表加上本次迁移一行（含「需在 Supabase 面板手动执行」）。
- [ ] **Step 2:** 运行 `npm test`、`npm run test:copy`、`npm run lint`，全部通过后再提交。
- [ ] **Step 3: Commit** `docs(competitors): 截图库与清晰度文档`

---

## Self-Review

- **Spec coverage:** 清晰度读取与存储（Task 1–4）；检索页的主播/时间/清晰度筛选、场次分组、无限滚动（Task 5–7）；灯箱与缩略图清晰度（Task 7）；权限（Task 6）；旧截图显示「未知」（Task 2、7）；文档与迁移登记（Task 2、8）。
- **Spec 的两处细化（请审阅时注意）：** ①检索接口不带日期参数时返回全部（含无 `shot_on` 的），「默认最近 30 天」由页面把日期写进 URL 实现；②游标按 `shot_on`/`captured_at`/`id` 三键，空值排后，写进了 Task 5/6 的测试。
- **Type consistency:** `QualityTier`/`parseShotQuality`（Task 2）→ Task 3、4、7 同名使用；`ShotSearchFilters`/`ShotCursor`（Task 5）→ Task 6；`SearchShot`/`ShotSearchPage`/`ShotSessionInfo`（Task 5/6）→ Task 7。
- **Risk:** Task 1 的结论决定 Task 3 的做法；若两条读法都做不到不打扰，停在 Task 1，找用户重新决定，不退回高度推断。
