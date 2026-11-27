# TikTok 直播间画质菜单 · 真实页面核对（第一轮）

- 日期：2026-11-26
- 方式：用户在已登录 TikTok 的 Chrome 直播间里运行只读控制台查询（匹配 `quality|auto(|original|720p|540p|360p|画质|清晰度|画質` 的元素），菜单关闭、菜单打开各一次。
- 状态：**第一轮，结论不完整**，见 §4 的未决项。

## 1. 菜单关闭时：页面里没有任何可读的当前档位

- 没有一个可见元素的文字或属性含画质字样。命中的只有两个 `<script type="application/json">`（`__UNIVERSAL_DATA_FOR_REHYDRATION__`、`SIGI_STATE`，服务端渲染状态，内容里出现过相关词）、一堆布局 `div`、以及 lottie 动画里的 base64 `<image>`（属性里碰巧含 `720p` 之类的字符，是噪声）。
- 同一时刻 `video.videoWidth × videoHeight` 是 360 × 640。这个数字**按用户要求不用**，这里只记录它，不做推断。
- 结论：**不打开菜单，就读不到播放器当前档位**（至少在可见 DOM 里读不到）。设计文档 §4 的第二条路（自动展开菜单、读完立即收起）成为主路径，且必须满足「不闪、不改画质、不抢焦点」。

## 2. 设置面板打开时：画质行直接显示当前值

打开设置面板（`data-floating-ui-inert` 出现在页面根容器上，说明是 floating-ui 弹层）后，出现一行：

```html
<div class="box-border flex items-center">          <!-- 行容器 -->
  <div class="mr-8 flex items-center relative top-[-1px]"><svg …/></div>   <!-- 图标 -->
  <div class="text-inherit">Quality</div>                                  <!-- 行标签 -->
</div>
…
<div class="box-border flex items-center text-UIText3">                    <!-- 行右侧：当前值 -->
  <div class="mr-4 text-inherit flex items-center">360p</div>              <!-- 值文字 -->
  <svg class="flip-rtl" …/>                                                <!-- 向右箭头（有子菜单） -->
</div>
```

- 当前值在**第一层设置面板**里就能读到，不必再点进 Quality 子菜单。
- 这些节点没有 `data-e2e`、`aria-*`、`role`，类名是 Tailwind 原子类，不稳定。能依赖的只有：行标签文字（界面语言不同会变，需要中/英/日多语言标签表）、标签与值的相对结构。
- 本次读到的值是 `360p`。**没有出现 `Auto(…)` 字样**，所以尚不能确认「Auto 模式下这一行显示什么」。

## 2.5 另一个直播间的菜单：档位集合因直播间而异（用户截图）

设置面板第一层有 3 行：Orientation、**Quality（右侧显示当前值，如 `360p`，带向右箭头）**、Picture-in-picture。
点 Quality 后右侧弹出子菜单，从上到下：

`Auto` · `Original` · `1080p60` · `720p60` · `720p` · `540p` · `360p`（当前选中的带勾 ✓）

- 比第一个直播间多了 `1080p60`、`720p60`。**可选档位是每个直播间自己的流决定的，不是固定四档。**
- 所以档位不能再做白名单：`quality_tier` 存菜单里的档位文字（规范化小写），格式为 `original` 或 `<高度>p[<帧率>]`（如 `720p`、`1080p60`）。
- 设计文档 §4 / §6.1 与迁移里的 `check (quality_tier in (...))` 随之放宽成格式校验；筛选项不再写死四档，用「已知常见档位 + 未知」的有序列表。

## 2.6 第二轮（监听脚本，用户真实操作两遍）

| 项 | 观察 |
|---|---|
| 齿轮 | `[data-e2e="player-settings"][role="button"]` 里面是 `[data-e2e="control-setting"]` |
| 展开方式 | **悬停即展开**：鼠标进齿轮约 200ms 后面板出现，之后的点击才发生（两遍都是 hover 在前、DOM 出现在 click 之前）。展开时 `document.activeElement` 仍是 `BODY`，没抢焦点 |
| 面板 | `div[role="dialog"]`（类名含 `tux-popover`）→ `.setting-menu` → 若干 `div[role="menuitem"]`；Quality 行带 `aria-haspopup="dialog" aria-expanded="false"` |
| Quality 行 | 左：`div.text-inherit` = `Quality`；右：`div.text-UIText3` 里的 `div.mr-4` = 当前值。手选 360p 时值是 `360p`；**选 Auto 时第一层只显示 `Auto`，没有括号里的实际档位** |
| 子菜单 | 悬停 Quality 行即出现（没点行）；选项是 `div[role="menuitemradio"]`，文字在 `span.flex.justify-between` 里 |
| 收起 | 用户点了某个档位后约 0.5s 面板自己关；焦点停在被点的 `menuitemradio` 上（这是用户点击造成的，不是展开造成的） |
| 视频 | 展开面板期间 `video.paused` 为 false；选档位之后 paused 一度为 true（用户切画质导致，非读取造成） |

对实现的含义：
1. 手选档位：悬停齿轮 → 读第一层 Quality 行右侧文字即可。
2. Auto：第一层只有 `Auto`，要知道实际落到哪档，必须再悬停 Quality 行，读子菜单里 `Auto(…)` 的括号内容（待确认，见下一轮）。
3. 悬停展开不动画质、不抢焦点，但面板会可见地弹出；读取时要把面板在视觉上隐藏（注入样式使 `[role=dialog]` 弹层透明且不接收指针事件）再读，读完分发离开事件并撤掉样式。这需要在真实直播间验证：合成的悬停事件能否触发展开、面板是否确实不可见、是否能自己收回、画面与焦点有无变化。

## 2.7 第三轮（合成悬停试读，用户真实直播间，手选 360p，无任何可见异常）

- 往 `[data-e2e="control-setting"]` 及其 `[data-e2e="player-settings"]` 祖先分发 `pointerover/pointerenter/mouseover/mouseenter/mousemove`，约 220–260ms 后设置面板出现；读到 Quality 行值 `360p`。
- 读取前注入 `[role="dialog"][class*="tux-popover"]{opacity:0;pointer-events:none;transition:none;animation:none}`，面板 `opacity` 实测为 0，用户看不到任何闪动。
- 往 Quality 行里的 `[aria-haspopup]` 内层元素分发同样的悬停事件，约 110ms 后子菜单出现（分发给整行 `[role=menuitem]` 不行，要给内层 `[aria-haspopup]`）。内层元素 `aria-expanded` 变为 `true`。
- 子菜单项：`div[role="menuitemradio"][aria-checked="true|false"]`，文字在 `span.flex.justify-between`；选中的那项 `aria-checked="true"` 且多一个对勾 svg。本次顺序：`Auto, Original, 1080p60, 720p60, 720p, 540p, 360p`（选中 `360p`）。
- 分发 `pointerout/pointerleave/mouseout/mouseleave` 后面板与子菜单在 1.5s 内自己关闭（`row: false, radios: 0`）；不需要 Esc。
- 全程 `document.activeElement` 保持 `BODY`，`video.paused` 一直为 false，播放时间正常前进（876.18 → 878.02）。
- 结论：**「合成悬停 + 透明化弹层 + 读完分发离开」可行**，且满足不闪、不改画质、不抢焦点。
- 第一层行值在 Auto 时只有 `Auto`；Auto 的实际档位要从子菜单读（见 2.8）。

## 2.8 第四轮（同一脚本，画质选 Auto，无异常）

- 第一层 Quality 行值：`Auto`（不带括号）。
- 子菜单被勾选（`aria-checked="true"`）的是第一项，文字 **`Auto(360p)`**；其余项 `aria-checked="false"`，手选档位项文字就是档位本身（`Original`、`1080p60`、`720p60`、`720p`、`540p`、`360p`）。
- 面板展开 5ms 即读到（面板当时已是展开态），子菜单 160ms 内出现；收回、焦点、视频状态同 2.7，均无异常。

### 读取算法（Task 3 按此实现）

1. 往 `[data-e2e="control-setting"]` 及其 `[data-e2e="player-settings"]` 祖先分发悬停事件，等面板里出现 Quality 行（最多约 1s）。
2. 读第一层行值：命中 `original` 或 `NNNp[FF]` → `{tier, auto:false}`，结束。
3. 行值是 `Auto`（或本地化的自动）→ 往行内 `[aria-haspopup]` 分发悬停，等 `[role="menuitemradio"]` 出现，取 `aria-checked="true"` 项的文字，解析 `Auto(<档位>)` → `{tier:<档位>, auto:true}`；括号里读不到档位 → `null`（不猜）。
4. 读之前注入透明样式，`finally` 里分发离开事件、撤掉样式、等面板关闭；任何一步失败 → `quality: null`，其它读数照常。

## 3. 对 Task 3 实现的含义

1. 读取必须在设置面板打开时进行，所以要在截图流程里自动展开再收起面板。
2. 定位「画质行」要靠行标签文字匹配（多语言），再取同一行右侧的值节点；解析值文字：`original` / `720p` / `540p` / `360p`，`Auto(720p)` 解析成 `tier=720p, auto=true`，纯 `Auto`（括号里没值）解析成读不到。
3. 因为面板是 floating-ui 弹层，打开它可能改变页面根容器的 `inert`、抢焦点、让画面闪动——这正是反目标要防的，必须在真实直播间验证。

## 4. 未决项（需要第二轮核对才能动手写读取）

| # | 问题 | 为什么要知道 |
|---|---|---|
| 1 | 设置面板是**悬停**还是**点击**设置齿轮才打开？齿轮按钮的选择器/属性是什么？ | 决定扩展怎么展开，以及展开会不会抢焦点 |
| 2 | 面板打开后，**收起**靠什么（再次点击、移开鼠标、Esc）？收起后焦点回到哪里？ | 决定「读完立即收起」能不能做到不打扰 |
| 3 | 当画质选在 **Auto** 时，Quality 行右侧的值显示什么（`Auto(720p)`？`Auto`？） | 决定 `quality_auto` 与档位的解析 |
| 4 | 点进 Quality 子菜单后，4 个档位的 DOM 结构，勾选标记怎么表示 | 手选档位与 Auto 的区分可能要看子菜单 |
| 5 | 面板展开期间 `video` 是否停顿、画面是否抖动、`captureVisibleTab` 的画面是否被面板遮挡 | 决定读取与截图的先后顺序 |

如果 1、2、5 的结果是「展开一定会可见地打扰观看」，按设计文档 §4 的约定：**停下来找用户重新决定，不退回视频高度推断。**
