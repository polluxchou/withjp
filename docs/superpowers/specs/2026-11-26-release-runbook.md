# 竞品截图库 + 截图清晰度 · 上线执行手册

- 日期：2026-11-26
- 适用分支：`worktree-competitor-shot-library`
- 顺序：**迁移 → 数据库核对 → 上线网站 → 重新加载扩展 → 真机验证**。迁移只加可为空的两列，旧代码在新库上照常运行，所以迁移一定在代码之前。

## 1. 迁移前核对（Supabase SQL Editor，只读）

```sql
-- 应该返回 0 行：库里还没有任何 quality 开头的列
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'competitor_shots' and column_name like 'quality%';

-- 账本表存在
select to_regclass('public.applied_migrations');
```

如果第一条返回了行：停下来，别执行迁移（`add column if not exists` 会静默跳过已有的同名列，旧的约束会留着）。

## 2. 执行迁移

把 `supabase/migrations/20261127124106_competitor_shots_quality.sql` 的**整个文件**（含末尾的登记语句）粘进 SQL Editor 执行。可重复执行。

## 3. 迁移后核对（SQL Editor，只读）

```sql
-- 应该返回 2 行：quality_tier text、quality_auto boolean
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'competitor_shots' and column_name in ('quality_tier', 'quality_auto');

-- 约束应是格式校验（original 或 NNNp[FF]），不是枚举
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.competitor_shots'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%quality_tier%';

-- 账本里应有这一条
select filename, applied_at from public.applied_migrations where filename = '20261127124106_competitor_shots_quality.sql';

-- 约束的正反例：前三个 true，后三个 false
select '1080p60' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as a, 'original' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as b, '720p' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as c,
       '4k' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as d, 'auto' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as e, '720p 60' ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$' as f;
```

本地再跑一次 `npm run audit:migrations`，确认没有未登记的迁移文件。

## 4. 真实数据库上的翻页核对（本机，只读脚本）

需要 `.env.local` 里有 Supabase 地址和 service key（变量名见 `.env.local.example`）。脚本只会读，写操作会被拦截。

```bash
npm run verify:shot-search
```

数据少于 61 行时，翻页不会越过边界，换小页：

```bash
npm run verify:shot-search -- --page-size 7
```

要看的结果：

- A 列存在；B 翻页结果与不翻页的完整排序逐条相同；C 有并列行或空值时仍无漏无重；D 带 `+00:00` 和微秒的时间戳写法被 PostgREST 接受；E 清晰度筛选与游标一起用时每页都满足筛选；F 已存的档位都符合格式。
- 最后一行是 `ALL CHECKS PASSED` 才算过。失败时把整段输出贴给我。
- 脚本运行期间别往 `competitor_shots` 写入，否则翻页对比可能误报，重跑即可。

## 5. 上线网站

执行完 1 到 4 之后再部署。

## 6. 加载 0.4.0 扩展（真机）

1. 打开 `chrome://extensions`，打开右上角「开发者模式」。
2. 如果已装过旧版：点它的「重新加载」。没装过：「加载已解压的扩展程序」，选目录
   `/Users/polluxchou/Documents/code/withjp/.claude/worktrees/competitor-shot-library/extensions/live-shot`
   （合并进 main 后，改选主仓库里的同名目录）。
3. 确认扩展详情里版本是 **0.4.0**。

## 7. 真机验证清单（在已登录 TikTok 的直播间）

对每一项，通过打 √，不过的把现象告诉我。

1. 手选一个档位（如 360p）截一张；弹窗详情页显示「清晰度 360p」。
2. 切到 Auto，等画面恢复，截一张；详情页显示「清晰度 xxxp（Auto）」，括号里的档位与你点开菜单看到的 `Auto(…)` 一致。
3. 手选 Original、再选一个带帧率的档位（如 1080p60/720p60，视房间提供而定）各截一张，显示正确。
4. 读取过程中没有看到设置面板闪一下，画面没有抖，视频没有停，音量没变。
5. 看已截的图：至少 10 张（一半手选、一半 Auto），图里没有设置面板、播放器控制条或齿轮提示条的痕迹；再拿一张 0.3.0 扩展截的图对比。
6. 控制台执行 `document.querySelectorAll('[role=dialog][class*=tux-popover]').length` 应为 0，页面里没有残留的 `opacity:0!important` 样式。
7. 读取时长：点击图标到弹窗出结果，正常不到 1 秒；忙的房间也应在 4 秒内。
8. `document.activeElement` 仍是 `BODY`。
9. 记下中文、日文 TikTok 界面里 Original 和 Auto(…) 的写法，发给我（现在只认英文 Original 和 `Auto(…)`，其他写法会读成「未知」，不会读错）。
10. 面板关着时，`document.querySelectorAll('[role=menuitemradio][aria-checked=true]').length` 应为 0。
11. `document.querySelectorAll('[data-e2e="control-setting"]').length` 应为 1；PK、连麦布局里也看一次。
12. 点图标后马上关弹窗再打开，页面上没有残留。
13. 如果弹窗出现「⚠ 读清晰度时播放器设置面板没有及时收起（已保持透明），请看一眼缩略图里有没有面板」：看缩略图里有没有面板，把截图和当时的操作发给我。这条提示出现得多，说明扩展发出的事件没能让面板正常收起。

## 8. 网站验证

1. 打开 `/zh/competitors/shots`：地址栏自动补上最近 30 天的日期；能选主播（主账号和子账号），清晰度筛选、场次分组、滚动加载正常；每张缩略图角上有带「清晰度：」字样的标签（旧图显示「清晰度：未知」），分组标题行里没有清晰度（清晰度只按图显示）；点开灯箱能看到同样带「清晰度：」字样的标签。
2. 用 `competitors` 范围的受限账号登录：能进这个页面并查询；别的页面被带回竞品首页。
3. 老版本（0.3.0）扩展上传一张：成功，清晰度为空；0.4.0 上传一张：清晰度被存下来。
4. 要让扩展上传的截图在分组标题行里显示场次时长与点赞，运营必须先在扩展里对该主播（锚点）执行「读开播记录」导入开播历史：扩展截图不带自报开播时刻，靠 `captured_at` 落进导入场次才会并组；没导入过的主播，截图仍在按日的「未归场次」组里（预期行为，不是故障）。
