// 自动生成，禁止手改。来源：src/lib/competitors/pageReader.ts
// 改了 liveProbe.ts / pageReader.ts 之后重跑：node --experimental-strip-types scripts/gen-extension-reader.mjs

export const PROBE_CONFIG = {
  "version": 1,
  "intervalMs": 0,
  "viewerRoomBox": [
    "[data-e2e=\"live-chat-container\"]"
  ],
  "viewerItem": [
    "[data-e2e=\"live-side-nav-item\"]"
  ],
  "viewerName": [
    "[data-e2e=\"live-side-nav-name\"]"
  ],
  "viewer": [
    "[data-e2e=\"person-count\"]",
    "[data-e2e=\"live-people-count\"]"
  ],
  "followers": [
    "[data-e2e=\"live-anchor-follower-count\"]",
    "[data-e2e=\"followers-count\"]"
  ],
  "likes": [
    "[data-e2e=\"live-like-count\"]",
    "[data-e2e=\"like-count\"]"
  ],
  "chatHost": [],
  "message": [
    "[data-e2e=\"chat-message\"]"
  ],
  "speaker": [
    "[data-e2e=\"message-owner-name\"]"
  ],
  "chatSubtree": true,
  "sidebarChannel": [
    "[data-e2e=\"live-side-nav-channel\"]"
  ],
  "sidebarChannelTitle": [
    "[data-e2e=\"live-side-nav-channel-title\"]"
  ],
  "followingTitles": [
    "following",
    "关注",
    "已关注",
    "正在关注",
    "追蹤中",
    "フォロー中",
    "フォロー"
  ]
}

// chrome.scripting.executeScript 会把这个函数序列化后注入页面，所以它必须自包含。
// 必须在 ISOLATED world 执行（executeScript 默认即是），不要改成 MAIN。
export async function readLivePage(cfg) {
  return (async function (win, doc, cfg) {
  var probeFactory = function (win, doc, cfg) {
  // 复用判据带上配置本身，不只看 version。改了选择器却忘了改版本号的话，页面里
  // 那个旧探针会被"复用"、静默沿用旧配置 —— 2026-09-16 真机运行就栽在这：
  // chatHost 候选已经修好了，但第一轮注入的旧探针还在，attached 一直 false，
  // 而日志和样本看起来一切正常。把配置纳入判据之后，这件事不可能再忘。
  var cfgKey = ''
  try { cfgKey = win.JSON.stringify(cfg) } catch (e) { cfgKey = String(cfg.version) }
  if (win.__lw) {
    if (win.__lw.version === cfg.version && win.__lw.cfgKey === cfgKey) {
      // 复用 = 不重建状态，**不等于**放弃挂载。首次注入时弹幕容器往往还没渲染出来
      // （SPA 进房后要等一会儿），attach 失败；如果这里直接返回，后续每次重注入都
      // 命中复用分支，attach() 再也不会被调用一次 —— observer_alive 会从头到尾是
      // false，而日志只会说"探针已复用"。2026-09-16 真机运行栽的就是这一层：
      // 配置改对了、容器也在页面上了，就是没人再试一次。
      if (!win.__lw.attached && typeof win.__lw.reattach === 'function') {
        win.__lw.attached = !!win.__lw.reattach()
      }
      return { reused: true, attached: !!win.__lw.attached, version: cfg.version }
    }
    // 版本变了要整个重建。先断开上一版的 observer —— 否则它会永远挂在旧节点上，
    // 对着一个再也没人读的计数器烧 CPU，每条弹幕烧一次，直到这个 tab 关掉。
    if (typeof win.__lw.disconnect === 'function') win.__lw.disconnect()
  }
  function textOf(node) {
    return node && node.textContent ? String(node.textContent).trim() : ''
  }
  function firstText(cands) {
    for (var i = 0; i < cands.length; i++) {
      var t = textOf(doc.querySelector(cands[i]))
      if (t) return { sel: cands[i], text: t }
    }
    return { sel: null, text: null }
  }
  // 「标签· 数字」：房间面板顶部就是这个形态（实测 "Viewers· 93"）。刻意不去匹配
  // "Viewers" 这个词 —— 那是界面语言，日文界面下会变。只认「少量非数字字符 +
  // 中点分隔符 + 数字」，语言换了照样过。
  var VIEWER_LABELED = /^[^0-9]{1,16}[\u00b7\u30fb\u2027]\s*([0-9][0-9.,]*\s*[KMkm]?)$/

  /**
   * 在线人数读哪一个 —— 2026-09-16 在 1tb.boiz 房间实测定下的三档。
   *
   * 背景：person-count 这个 data-e2e 在登录态下**全部来自左侧「已关注」侧栏**，
   * 每个在播的关注对象各一份（当时页面上有 5 份：105/90/6/1.3K/11）。裸
   * querySelector 取的是 DOM 顺序里第一条 —— 侧栏排序一变，读到的就是别人房间的
   * 人数，而且数据形态和真命中一模一样，看不出问题。
   *
   * 当前房间自己那份在右侧面板顶部（"Viewers· 93"），那一块**没有任何 data-e2e**，
   * 只能以 live-chat-container 为锚往里找形态。
   *
   * ① room   —— 房间面板。无条件属于当前房间，游客态也在，首选。
   * ② anchored —— 侧栏里 handle 等于 URL 里那个的那条。只有关注了对方才有。
   * ③ sole   —— 全页只有一个 person-count，无歧义。
   * 都不成立就报 null：宁可这一分钟没有人数，也不要把别人的写进对方档案。
   * 读到的来源记进 viewer_source，事后能查这个数是怎么来的。
   */
  function handleFromPath() {
    var loc = (doc && doc.location) || (win && win.location)
    var p = loc && loc.pathname
    if (!p) return null
    var m = String(p).match(/^\/@([^/]+)/)
    return m ? m[1].toLowerCase() : null
  }
  /**
   * 侧栏从哪儿读，返回 { root, status }。不设 sidebarChannel = 整页（分钟级采集器，一条不漏），
   * status 为 null；sidebarChannel 为空数组等同未设。
   * 设了 = 只读 Following：侧栏每个区块是一个频道容器，已登录时有 Following 与 Suggested。
   * 判定顺序（候选选择器按顺序试，第一个有匹配的就定案）：
   *   1. 一个频道都没有 → no_channels
   *   2. 有频道的标题是 Following（见 followingTitles）→ 读它，不论一共几个、排第几
   *   3. 标题都认不出、频道 ≥ 2 → 读第一个（标题文案改了时的兜底）
   *   4. 否则（只剩 1 个且标题不像 Following）→ no_following，绝不拿 Suggested 顶替
   * 首日真机就栽在第 4 步的旧版本上：侧栏只剩 Following 一个频道时，「不足 2 个就当只剩
   * 推荐区」把它也丢了，所以先按标题认。
   */
  function normTitle(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
  }
  function channelTitle(ch) {
    var sels = cfg.sidebarChannelTitle || []
    for (var i = 0; i < sels.length; i++) {
      var t = textOf(ch && ch.querySelector && ch.querySelector(sels[i]))
      if (t) return normTitle(t)
    }
    return ''
  }
  function isFollowing(ch) {
    var t = channelTitle(ch)
    if (!t) return false
    var titles = cfg.followingTitles || []
    for (var i = 0; i < titles.length; i++) {
      if (normTitle(titles[i]) === t) return true
    }
    return false
  }
  function sidebarRoot() {
    if (!cfg.sidebarChannel || !cfg.sidebarChannel.length) return { root: doc, status: null }
    var byTitle = !!(cfg.sidebarChannelTitle && cfg.sidebarChannelTitle.length && cfg.followingTitles && cfg.followingTitles.length)
    for (var k = 0; k < cfg.sidebarChannel.length; k++) {
      var chans = doc.querySelectorAll(cfg.sidebarChannel[k]) || []
      if (!chans.length) continue
      if (byTitle) {
        for (var c = 0; c < chans.length; c++) {
          if (isFollowing(chans[c])) return { root: chans[c], status: 'ok' }
        }
      }
      return chans.length >= 2 ? { root: chans[0], status: 'ok' } : { root: null, status: 'no_following' }
    }
    return { root: null, status: 'no_channels' }
  }
  /**
   * 顺手把左侧「已关注」侧栏整条抄下来 —— 那是**同一时刻**其它在播直播间的在线人数。
   *
   * 本来是当噪音要丢掉的（它正是 viewer 读错号的根源），但换个角度看：待在 A 房间
   * 的每一分钟，侧栏都白送一份 B/C/D/E 的同期横截面，零额外请求、零额外暴露面。
   * 单个房间的曲线只能说"它涨了"，配上同期别家的数就能说"是它涨了还是大盘涨了"。
   *
   * 只记 handle 与人数原文，不做解析也不做过滤（谁在竞品库里是入库时的事，
   * 这里多记几个非竞品账号的成本是零，漏记了却补不回来）。
   * 返回 { list, status }：list 没有就是 null；status 只在设了 sidebarChannel 时有值，
   * 找到了频道却一条带名字的都没有 → empty。
   */
  function sidebarReading() {
    var limited = !!(cfg.sidebarChannel && cfg.sidebarChannel.length)
    if (!doc.querySelectorAll) return { list: null, status: limited ? 'no_channels' : null }
    var r = sidebarRoot()
    if (!r.root || !r.root.querySelectorAll) return { list: null, status: r.status }
    var out = []
    for (var a = 0; a < cfg.viewerItem.length && !out.length; a++) {
      var items = r.root.querySelectorAll(cfg.viewerItem[a]) || []
      for (var i = 0; i < items.length; i++) {
        var nm = null
        for (var b = 0; b < cfg.viewerName.length && !nm; b++) {
          nm = textOf(items[i].querySelector && items[i].querySelector(cfg.viewerName[b])) || null
        }
        var pc = null
        for (var c = 0; c < cfg.viewer.length && !pc; c++) {
          pc = textOf(items[i].querySelector && items[i].querySelector(cfg.viewer[c])) || null
        }
        if (nm) out.push({ handle: nm, viewer: pc })
      }
    }
    return { list: out.length ? out : null, status: r.status === null ? null : (out.length ? 'ok' : 'empty') }
  }
  function viewerReading() {
    // ① 房间自己的面板
    var box = firstEl(cfg.viewerRoomBox).el
    if (box && box.querySelectorAll) {
      var nodes = box.querySelectorAll('div')
      for (var i = 0; i < nodes.length && i < 300; i++) {
        var t = textOf(nodes[i]).replace(/\s+/g, ' ')
        var m = t.match(VIEWER_LABELED)
        if (m) return { text: m[1].replace(/\s+/g, ''), source: 'room' }
      }
    }
    // ② 侧栏按 handle 锚定
    var handle = handleFromPath()
    if (handle && doc.querySelectorAll) {
      for (var a = 0; a < cfg.viewerItem.length; a++) {
        var items = doc.querySelectorAll(cfg.viewerItem[a]) || []
        for (var j = 0; j < items.length; j++) {
          var nm = null
          for (var b = 0; b < cfg.viewerName.length && !nm; b++) {
            nm = textOf(items[j].querySelector && items[j].querySelector(cfg.viewerName[b])) || null
          }
          if (!nm || nm.toLowerCase() !== handle) continue
          for (var c = 0; c < cfg.viewer.length; c++) {
            var pc = textOf(items[j].querySelector && items[j].querySelector(cfg.viewer[c]))
            if (pc) return { text: pc, source: 'anchored' }
          }
          // 对上了号却没读到人数 —— 不能继续往下找别的条目，那就是别人的
          return { text: null, source: null }
        }
      }
    }
    // ③ 全页唯一
    if (doc.querySelectorAll) {
      for (var d = 0; d < cfg.viewer.length; d++) {
        var all = doc.querySelectorAll(cfg.viewer[d]) || []
        if (all.length === 1) {
          var only = textOf(all[0])
          if (only) return { text: only, source: 'sole' }
        }
      }
    }
    return { text: null, source: null }
  }
  function firstEl(cands) {
    for (var i = 0; i < cands.length; i++) {
      var e = doc.querySelector(cands[i])
      if (e) return { sel: cands[i], el: e }
    }
    return { sel: null, el: null }
  }
  var st = { msgs: 0, seen: Object.create(null), nSpeakers: 0, buf: [],
             host: null, hostSel: null, obs: null, speakerSel: null, timer: null }
  // 只认真正的发言人选择器。以前这里有个「取首个冒号之前」的兜底，已经去掉：
  // 系统消息、礼物提示、正文里带 http:// 或时间比分的普通弹幕，都会被它编造成
  // 一个假发言人；不同真人发的相似内容又会被并成同一个。engagement 指标宁可为空
  // 也不能是编的 —— 没命中就让 speakers 报 null，selectorsOk.speaker 也报 null。
  function speakerOf(node) {
    if (!node || !node.querySelector) return null
    for (var i = 0; i < cfg.speaker.length; i++) {
      var w = textOf(node.querySelector(cfg.speaker[i]))
      if (w) { st.speakerSel = cfg.speaker[i]; return w }
    }
    return null
  }
  // 是不是一条真弹幕：节点自己命中、或它内部含一条。没配 message 判据时退回旧行为
  // （全都算），老配置的语义不被这次改动改变。
  function isMessage(node) {
    if (!cfg.message || !cfg.message.length) return true
    if (!node || node.nodeType !== 1) return false
    for (var i = 0; i < cfg.message.length; i++) {
      if (node.matches && node.matches(cfg.message[i])) return true
      if (node.querySelector && node.querySelector(cfg.message[i])) return true
    }
    return false
  }
  function count(node) {
    if (!isMessage(node)) return
    st.msgs += 1
    var who = speakerOf(node)
    if (who && !st.seen[who]) { st.seen[who] = 1; st.nSpeakers += 1 }
  }
  function attach() {
    // 重挂之前先断开旧的，否则 reattach 之后每条弹幕会被两个 observer 各数一次
    if (st.obs) { st.obs.disconnect(); st.obs = null }
    var f = firstEl(cfg.chatHost)
    if (!f.el) return false
    st.host = f.el
    st.hostSel = f.sel
    var obs = new win.MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        var added = recs[i].addedNodes || []
        for (var j = 0; j < added.length; j++) count(added[j])
      }
    })
    obs.observe(f.el, { childList: true, subtree: !!cfg.chatSubtree })
    st.obs = obs
    return true
  }
  function alive() {
    if (!st.host) return false
    return doc.contains ? !!doc.contains(st.host) : true
  }
  function tick() {
    var v = viewerReading()
    var side = sidebarReading()
    var f = firstText(cfg.followers)
    var l = firstText(cfg.likes)
    var sample = {
      t: win.Date.now(),
      viewer: v.text,
      viewer_source: v.source,
      // 同期其它在播房间的人数（来自左侧「已关注」侧栏），没有就是 null
      co_live: side.list,
      followers: f.text,
      likes: l.text,
      // 弹幕容器选择器没命中过就报 null，别把 0 当成"房间很安静"——跟下面 speakers 同一个道理
      msgs: st.hostSel ? st.msgs : null,
      // 没有可靠的发言人选择器就报 null，别把 0 当成「没人说话」
      speakers: st.speakerSel ? st.nSpeakers : null,
      observerAlive: alive(),
      selectorsOk: {
        viewer: v.source, followers: f.sel, likes: l.sel,
        chatHost: st.hostSel, speaker: st.speakerSel
      }
    }
    // 侧栏状态只给限定了频道的调用方（扩展）；分钟级采集器的样本结构一个键都不多
    if (side.status !== null) sample.co_live_status = side.status
    st.buf.push(sample)
    st.msgs = 0
    st.seen = Object.create(null)
    st.nSpeakers = 0
    // speakerSel 每分钟归零重猜：这分钟一条弹幕都没有时，它和真「选择器一直没
    // 命中过」长得一模一样，都是 speakers:null + selectorsOk.speaker:null。
    // 这是预期行为、不是缺陷 —— 靠同一行的 chat_msgs:0 才能分清是"没人说话"
    // 还是"选择器失配"，selectorsOk.speaker 本身不能当成逐分钟的选择器健康信号读。
    st.speakerSel = null
  }
  var ok = attach()
  win.__lw = {
    cfgKey: cfgKey,
    version: cfg.version,
    attached: ok,
    tick: tick,
    // 包一层而不是直接暴露 attach：attach() 只改内部 st，不回写 __lw.attached。
    // 2026-09-16 真机实测 reattach() 返回 true、__lw.attached 却还是 false ——
    // 看门狗和注入方都读这个标志位，于是"已经挂上了"这件事没人知道，
    // observer_alive 一路报 false。挂载成败必须落在同一个地方。
    reattach: function () {
      var ok2 = attach()
      if (win.__lw) win.__lw.attached = ok2
      return ok2
    },
    alive: alive,
    drain: function () { var out = st.buf; st.buf = []; return out },
    disconnect: function () {
      if (st.obs) { st.obs.disconnect(); st.obs = null }
      // 定时器和 observer 是同一族的泄漏：不清掉，旧版本的 tick 会永远往一个
      // 再也没人 drain 的 buf 里 push，直到 tab 关掉。上一轮只修了 observer 那半。
      if (st.timer !== null) { win.clearInterval(st.timer); st.timer = null }
    }
  }
  if (cfg.intervalMs > 0) st.timer = win.setInterval(tick, cfg.intervalMs)
  return { reused: false, attached: ok, version: cfg.version }
}
  var clipFactory = function (win, doc, opts) {
  function pct(s) { var n = parseFloat(s); return isFinite(n) ? n : 50 }
  // 无人值守采集要静音（挂一整场不能出声）；扩展是人正在看的时候点的，不能动播放器。
  // 不传 opts = 原行为（静音），scripts/live-watch 的调用方不受影响。
  var mute = !opts || opts.mute !== false
  var v = doc.querySelector('video')
  if (!v) return { hasVideo: false, ready: false, clip: null }
  if (mute) {
    v.muted = true
    v.volume = 0
  }
  var r = v.getBoundingClientRect()
  var cs = win.getComputedStyle(v)
  var iw = v.videoWidth, ih = v.videoHeight
  if (!iw || !ih) return { hasVideo: true, ready: false, muted: !!v.muted, clip: null }
  // readyState<2 = 有尺寸但还没画出第一帧。这时给出 clip 会诱使调用方拿它去截 ——
  // 截到的是黑帧。未就绪一律不给 clip，让「能不能截」只有 ready 一个判据。
  if (v.readyState < 2) return { hasVideo: true, ready: false, muted: !!v.muted, clip: null }
  var boxRatio = r.width / r.height, imgRatio = iw / ih
  var fit = cs.objectFit || 'contain'
  var w, h
  // fit 只认 cover/fill，其余（含 contain）一律按「按比例撑满盒子」处理。
  // none/scale-down 没实现 —— 它们要用视频原始尺寸而不是按比例适配，
  // 直播播放器几乎不会用这两个值，所以先不为没见过的分支加代码；
  // 把 fit 原样报回去（见下面 return 里的 fit 字段），Task 10 第一次真实
  // 运行核对页面计算出的 object-fit 究竟是什么，能证实这个假设或者推翻它。
  if (fit === 'cover') {
    if (imgRatio > boxRatio) { h = r.height; w = r.height * imgRatio }
    else { w = r.width; h = r.width / imgRatio }
  } else if (fit === 'fill') {
    w = r.width; h = r.height
  } else {
    if (imgRatio > boxRatio) { w = r.width; h = r.width / imgRatio }
    else { h = r.height; w = r.height * imgRatio }
  }
  var p = (cs.objectPosition || '50% 50%').split(' ')
  var fx = pct(p[0]) / 100
  var fy = pct(p[1]) / 100
  // 分别 round 位置和尺寸，误差会在远边叠加，最多把一整列黑边裁进画面
  // （实测：box 600x400、视频 200x569、contain 居中，真实右边缘 370.3，
  // 独立 round 会给出 371）。改成两条边各自 round、尺寸取差值。
  var x0 = Math.round(r.x + (r.width - w) * fx)
  var y0 = Math.round(r.y + (r.height - h) * fy)
  var x1 = Math.round(r.x + (r.width - w) * fx + w)
  var y1 = Math.round(r.y + (r.height - h) * fy + h)
  // fit/pos 原样报回去：这套算式建立在「fit 是 cover/contain/fill 之一、
  // pos 是 getComputedStyle 归一化过的百分比」两个假设上，报回去是为了让
  // 第一次真实运行能证实或推翻它们 —— 而不是继续靠猜。
  return {
    hasVideo: true,
    ready: true,
    muted: !!v.muted,
    fit: fit,
    pos: cs.objectPosition || '50% 50%',
    clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  }
}
  var qualityFactory = function (win, doc) {
  var POLL_MS = 50
  var PANEL_MS = 1000
  var SUBMENU_MS = 1000
  var LEAVE_MS = 1500
  var RETRY_LEAVE_MS = 500
  var SETTLE_MS = 300
  var CLEANUP_POLL_MS = 200
  var CLEANUP_MAX_MS = 10000
  var HOVER_MS = 2000
  var READ_HARD_MS = 5500
  var HIDE_CSS = "[role=\"dialog\"][class*=\"tux-popover\"]{opacity:0!important;pointer-events:none!important;transition:none!important;animation:none!important}"
  var POPOVER_SEL = "[role=\"dialog\"][class*=\"tux-popover\"]"
  // 与 quality.ts 的 TIER_RE 同一规则：trim、小写后整串匹配
  var TIER_RE = /^(?:original|(\d{3,4})p(\d{2,3})?)$/
  var LABEL_RE = /quality|画质|畫質|画質|清晰度/i
  // 本地化界面里 Original 档位的显示名，整串匹配后存成 original。原画 = 真实直播间简体中文界面实测；原畫 为繁体写法
  var ORIGINAL_RE = /^(?:原画|原畫)$/
  // 后面不能紧跟英文字母：automatic / autoplay 不是 Auto
  var AUTO_RE = /^(?:auto|自动|自動|オート)(?![a-z])/i
  var AUTO_TIER_RE = /^(?:auto|自动|自動|オート)\s*[（(]\s*([^）)]*?)\s*[）)]$/i
  // mousemove 刻意留在悬停序列里、发给哪些目标也不变：它会不会顺带唤出播放器底部控制栏（进而出现在截图里），
  // 只能在真实直播间里判断（见 docs/competitors.md §12.1 的真机核对清单），单测判断不了
  var HOVER = [['pointerover', true], ['pointerenter', false], ['mouseover', true], ['mouseenter', false], ['mousemove', true]]
  var LEAVE = [['pointerout', true], ['pointerleave', false], ['mouseout', true], ['mouseleave', false]]
  // 重试离开时往页面 body 发一次指针移动（不带坐标 = 默认 (0,0)，页面左上角）：floating-ui 这类弹层在 document 上听 mousemove 判断指针是否已离开
  var MOVE_AWAY = [['pointermove', true], ['mousemove', true]]

  function textOf(n) { return n && n.textContent ? String(n.textContent).trim() : '' }
  function parseTier(raw) {
    var v = String(raw || '').trim().toLowerCase()
    if (ORIGINAL_RE.test(v)) return 'original'
    return TIER_RE.test(v) ? v : null
  }
  function isAuto(raw) { return AUTO_RE.test(String(raw || '').trim()) }
  function snapshot(list) { return Array.prototype.slice.call(list || []) }

  // 真实时钟：performance.now()，没有就 Date.now()；两样都没有才退回「累计请求的等待时长」
  var clockFn = null
  try {
    if (win.performance && typeof win.performance.now === 'function') clockFn = function () { return win.performance.now() }
    else if (win.Date && typeof win.Date.now === 'function') clockFn = function () { return win.Date.now() }
  } catch (e) { clockFn = null }

  return async function readQuality() {
    var virt = 0
    function now() { return clockFn ? clockFn() : virt }
    function sleep(ms) { virt += ms; return new Promise(function (resolve) { win.setTimeout(resolve, ms) }) }
    // 悬停阶段（等面板、等子菜单）的截止；离开阶段第一段总有自己完整的 LEAVE_MS，重试那段不越过硬上界
    var started = now()
    var hoverDeadline = started + HOVER_MS
    var hardDeadline = started + READ_HARD_MS
    // 先立刻查一次（面板可能已是展开态），再每 POLL_MS 查一次；到 maxMs 或悬停阶段截止就停（按真实经过的时间）
    async function waitFor(fn, maxMs) {
      var end = Math.min(now() + maxMs, hoverDeadline)
      var v = fn()
      if (v) return v
      while (now() < end) {
        await sleep(Math.max(1, Math.min(POLL_MS, end - now())))
        v = fn()
        if (v) return v
      }
      return null
    }
    // 事件形状就是真实直播间核对时用的那一种（quality-recon.md 2.7 / 2.8：展开、收回、不闪都在这个形状下验证过）：
    // 只有 bubbles（over/out/move 冒泡，enter/leave 不冒泡）、cancelable（与 bubbles 相同）、composed；
    // 不带 view、pointerType、button，也不带坐标（clientX/Y 取默认 0）。刻意不带坐标：离开事件若带着齿轮中心的坐标，
    // floating-ui safePolygon 一类的逻辑会认为指针还在参照元素里、面板不关；悬停时的 mousemove 带上播放器内的坐标
    // 也可能唤出底部控制栏。没验证过的形状不用。
    // 每个事件各自 try：某一种事件构造器抛错，不能让同一目标后面的事件也发不出去
    function fire(target, seq) {
      for (var i = 0; i < seq.length; i++) {
        try {
          var name = seq[i][0], bubbles = seq[i][1]
          var Ctor = name.indexOf('pointer') === 0 ? (win.PointerEvent || win.MouseEvent) : win.MouseEvent
          target.dispatchEvent(new Ctor(name, { bubbles: bubbles, cancelable: bubbles, composed: true }))
        } catch (e) {}
      }
    }
    // 逐个目标各自 try：齿轮与祖先任何一个分发抛错，不能让另一个、更不能让后面的离开事件也发不出去
    function fireAll(targets, seq) {
      for (var i = 0; i < targets.length; i++) { if (targets[i]) { try { fire(targets[i], seq) } catch (e) {} } }
    }
    // 齿轮：页面上只有一个就是它。PK / 连麦布局可能有多个：优先 [data-e2e="player-settings"] 里的，
    // 再从主 video（第一个 <video>）往上找，最先包住某个齿轮的那一层里的那个；都对不上就退回第一个
    function pickGear() {
      var gears = snapshot(doc.querySelectorAll('[data-e2e="control-setting"]'))
      if (!gears.length) return doc.querySelector('[data-e2e="player-settings"]')
      if (gears.length === 1) return gears[0]
      var pool = []
      for (var i = 0; i < gears.length; i++) { if (gears[i].closest && gears[i].closest('[data-e2e="player-settings"]')) pool.push(gears[i]) }
      if (!pool.length) pool = gears
      try {
        var video = doc.querySelector('video')
        for (var n = video ? video.parentNode : null; n && typeof n.contains === 'function'; n = n.parentNode) {
          for (var j = 0; j < pool.length; j++) { if (n.contains(pool[j])) return pool[j] }
        }
      } catch (e) {}
      return gears[0]
    }
    function popoverOf(n) { return n && n.closest ? n.closest(POPOVER_SEL) : null }
    function isNew(p) { return preExisting.indexOf(p) < 0 }
    // Quality 行：必须在 POPOVER_SEL 弹层里（隐藏样式只藏得住、关闭等待只等得到这种弹层），并且这个弹层是设置面板
    // （行在 .setting-menu 里）或悬停之后才出现的——页面上别的菜单里长得像的行不算；menuitem 里有 .text-UIText3 值节点且值非空。
    // 两遍找：
    //   第一遍只认标签命中多语言词（LABEL_RE）的行——Orientation 之类别的设置行值也可能是 Auto，不能因为值长得像就被当成画质；
    //   第一遍一行都没有（界面语言不在词表里）才走第二遍：值是档位/auto 格式的行，且整个面板里这样的行恰好一行才采信，
    //   有两行以上就是有歧义，返回 null（不猜）
    function findRow() {
      var rows = doc.querySelectorAll('[role="menuitem"]') || []
      var byValue = []
      for (var i = 0; i < rows.length; i++) {
        var pop = popoverOf(rows[i])
        if (!pop) continue
        var inMenu = rows[i].closest ? rows[i].closest('.setting-menu') : null
        if (!inMenu && !isNew(pop)) continue
        var valueNode = rows[i].querySelector('.text-UIText3')
        if (!valueNode) continue
        var value = textOf(valueNode)
        if (!value) continue
        var label = textOf(rows[i]).replace(value, '')
        if (LABEL_RE.test(label)) return { row: rows[i], value: value }
        if (parseTier(value) || isAuto(value)) byValue.push({ row: rows[i], value: value })
      }
      return byValue.length === 1 ? byValue[0] : null
    }
    function radios() { return doc.querySelectorAll('[role="menuitemradio"]') || [] }
    // 悬停之前就已经在页面上的弹层 / 单选项（别的功能的、常驻的）：只在本地数组里记着，不改页面 DOM、不打标记。
    // 等关闭时忽略它们，免得一个无关的常驻弹层让每次读取都等满 LEAVE_MS。
    // 已知局限：隐藏样式 HIDE_CSS 的选择器分不出哪个是我们打开的、哪个是原本就有的（不碰 DOM 就分不了），
    // 所以读取期间那个无关的常驻弹层也会被一并透明化；撤样式后立刻恢复，不留痕迹。
    var preExisting = []
    var preRadios = []
    // 弹层（设置面板或子菜单）与单选项都不在了；读取之前就有的不算
    function popoversGone() {
      var ps = snapshot(doc.querySelectorAll(POPOVER_SEL))
      for (var i = 0; i < ps.length; i++) { if (preExisting.indexOf(ps[i]) < 0) return false }
      var rs = radios()
      for (var j = 0; j < rs.length; j++) { if (preRadios.indexOf(rs[j]) < 0) return false }
      return true
    }
    // 原本就开着的弹层若正是我们读到的那个（行或勾选项就在里面），说明它是被我们的悬停撑着的，
    // 关闭时必须等它，不能当成无关的常驻弹层
    function claimOwn(node) {
      var p = node && node.closest ? node.closest(POPOVER_SEL) : null
      var k = p ? preExisting.indexOf(p) : -1
      if (k >= 0) preExisting.splice(k, 1)
      var r = node && node.getAttribute ? preRadios.indexOf(node) : -1
      if (r >= 0) preRadios.splice(r, 1)
    }
    // 弹层要连续不在 settleMs 才返回 true（settleMs=0 = 一不在就返回）；最多等 maxMs（至少 floorMs），超出 floorMs 的部分不越过硬上界。
    // 到点时弹层已经不在（只是还没连续够 settleMs）也算关了：没有可见的东西要藏
    // floorMs：这段等待至少有这么久（悬停阶段拖得再久也吃不掉），其余部分不越过硬上界
    async function waitGone(settleMs, maxMs, floorMs) {
      var t0 = now()
      var end = Math.max(t0 + floorMs, Math.min(t0 + maxMs, hardDeadline))
      var calmSince = null
      for (;;) {
        if (popoversGone()) {
          if (calmSince === null) calmSince = now()
          if (now() - calmSince >= settleMs) return true
        } else {
          calmSince = null
        }
        if (now() >= end) return calmSince !== null
        await sleep(Math.max(1, Math.min(POLL_MS, end - now())))
      }
    }
    // 面板卡住：样式留在页面上，由这一个轮询负责撤——弹层一消失就撤，最多 CLEANUP_MAX_MS 后无论如何都撤并停掉自己。
    // 只认这一次读取自己的样式节点与「读取前已有的弹层」，重叠的另一次读取有它自己的一份
    function deferCleanup(st) {
      var started = now()
      var ticks = 0
      var id = null
      var finished = false
      function finish() {
        if (finished) return
        finished = true
        try { if (id !== null && id !== undefined) win.clearInterval(id) } catch (e) {}
        try { if (st.parentNode) st.parentNode.removeChild(st) } catch (e) {}
      }
      function tick() {
        ticks++
        var gone = true
        try { gone = popoversGone() } catch (e) { gone = true }
        if (gone || ticks * CLEANUP_POLL_MS >= CLEANUP_MAX_MS || (clockFn && now() - started >= CLEANUP_MAX_MS)) finish()
      }
      try { id = win.setInterval(tick, CLEANUP_POLL_MS) } catch (e) { id = null }
      if (id === null || id === undefined) finish()
    }
    function radioText(r) {
      var sp = r.querySelector ? r.querySelector('span.flex.justify-between') : null
      return textOf(sp) || textOf(r)
    }
    // 子菜单的勾选项：只看悬停之后才出现的弹层、或装着我们那行 Quality 的弹层里的单选项；
    // 不在任何弹层里的单选项，读取前就有的不算。页面上原本就勾着的别的单选项（语言菜单之类）不会被误认
    function checkedRadio() {
      var rs = radios()
      for (var i = 0; i < rs.length; i++) {
        if (!(rs[i].getAttribute && rs[i].getAttribute('aria-checked') === 'true')) continue
        var p = popoverOf(rs[i])
        var ours = p ? (isNew(p) || (found && p.contains && p.contains(found.row))) : preRadios.indexOf(rs[i]) < 0
        if (ours) return rs[i]
      }
      return null
    }

    // 没有齿轮就什么都不碰：连样式都不注入
    var gear = pickGear()
    if (!gear) return { quality: null, panelStuck: false }
    var targets = [gear]
    var anc = gear.closest ? gear.closest('[data-e2e="player-settings"]') : null
    if (anc && anc !== gear) targets.push(anc)
    var style = null
    var inner = null
    var found = null
    var hovered = false
    var stuck = false
    var result = null
    try {
      style = doc.createElement('style')
      style.textContent = HIDE_CSS
      ;(doc.head || doc.documentElement).appendChild(style)
      // 页面 CSP 拦了内联样式时 <style> 插得进去但 sheet 是 null：面板藏不住，就一个事件都不发（finally 撤掉这个空样式）
      if (!style.sheet) return { quality: null, panelStuck: false }
      hovered = true
      // 悬停之前先记下已有的弹层（只存引用，不碰页面）
      try { preExisting = snapshot(doc.querySelectorAll(POPOVER_SEL)); preRadios = snapshot(radios()) } catch (e0) { preExisting = []; preRadios = [] }
      fireAll(targets, HOVER)
      found = await waitFor(findRow, PANEL_MS)
      if (found) {
        claimOwn(found.row)
        var tier = parseTier(found.value)
        // 第一层直接写成 Auto(<档位>)（与子菜单勾选项同一种写法）：不必再进子菜单
        var firstAuto = tier ? null : AUTO_TIER_RE.exec(found.value)
        var firstAutoTier = firstAuto ? parseTier(firstAuto[1]) : null
        if (tier) {
          result = { tier: tier, auto: false }
        } else if (firstAutoTier) {
          result = { tier: firstAutoTier, auto: true }
        } else if (isAuto(found.value)) {
          // Auto：第一层只显示 Auto，实际档位在子菜单被勾选项的括号里。发给行里的 [aria-haspopup]，发给整行没用
          inner = found.row.matches && found.row.matches('[aria-haspopup]') ? found.row : found.row.querySelector('[aria-haspopup]')
          if (inner) {
            fireAll([inner], HOVER)
            var checked = await waitFor(checkedRadio, SUBMENU_MS)
            claimOwn(checked)
            var m = checked ? AUTO_TIER_RE.exec(radioText(checked)) : null
            var t2 = m ? parseTier(m[1]) : null
            result = t2 ? { tier: t2, auto: true } : null
          }
        }
      }
    } catch (e) {
      result = null
    } finally {
      // 无论如何：分发离开事件、等弹层关掉（样式还在，关的过程中也看不见）、撤样式。
      // 等的是弹层本身，不是 Quality 行：行没认出来（新标签、值为空、面板迟到）时也不能提前撤样式，
      // 否则 popup 随后的 captureVisibleTab 会截到可见的面板。没认出行 = 弹层可能还没弹，要连续不在 settleMs 才放行。
      // 第一轮没等到：再发一轮离开（这回也发给 Quality 行本身，外加一次页面左上角的指针移动——不点击），再等一小段。
      // 还关不掉 = 卡住：样式不撤（面板仍然透明），交给 deferCleanup 稍后撤；读到的档位照样返回，panelStuck 报给 popup。
      try {
        if (hovered) {
          var settle = found ? 0 : SETTLE_MS
          fireAll([inner], LEAVE)
          fireAll(targets, LEAVE)
          var gone = await waitGone(settle, LEAVE_MS, LEAVE_MS)
          if (!gone) {
            fireAll([inner, found && found.row !== inner ? found.row : null], LEAVE)
            fireAll(targets, LEAVE)
            fireAll([doc.body || doc.documentElement], MOVE_AWAY)
            gone = await waitGone(settle, RETRY_LEAVE_MS, 0)
          }
          if (!gone) stuck = true
        }
      } catch (e2) {}
      if (stuck && style && style.parentNode) {
        deferCleanup(style)
      } else {
        try { if (style && style.parentNode) style.parentNode.removeChild(style) } catch (e3) {}
      }
    }
    // 卡住只说明面板没关、样式还压着它；档位是离开之前从我们自己的行/勾选项读的，照样返回
    return { quality: result, panelStuck: stuck }
  }
}
  // 画质：先读，且读完（面板已关、样式已撤；卡住时样式留着、面板仍透明）才往下走 —— 这一步最慢（最坏约 4s），而后面的画面矩形、
  // 人数、缩放、宽度、capturedAt 都是「截图那一刻」的快照，必须在它之后量，否则读的时候页面动了就过期。
  // 弹窗随后要 captureVisibleTab，也不能把面板截进去。单独一个 try：任何失败只让 quality 为 null
  var quality = null
  // 面板两轮离开都没关掉：档位照样用，隐藏样式留在页面上（面板仍透明）由页内轮询稍后撤，popup 据此提示
  var panelStuck = false
  try {
    var q = await qualityFactory(win, doc)()
    quality = q && q.quality ? q.quality : null
    panelStuck = !!(q && q.panelStuck)
  } catch (e) {
    quality = null
  }
  var clip = clipFactory(win, doc, { mute: false })
  // 探针装在一个临时宿主上而不是 window：读一次就扔，任何 window 上都不留 __lw——
  // 哪怕以后有人把注入改到 MAIN world，也碰不到分钟级采集器挂在页面上的那个 __lw
  var host = {
    JSON: win.JSON,
    Date: win.Date,
    MutationObserver: win.MutationObserver,
    location: win.location,
    setInterval: function (f, ms) { return win.setInterval(f, ms) },
    clearInterval: function (id) { return win.clearInterval(id) }
  }
  var sample = null
  try {
    probeFactory(host, doc, cfg)
    if (host.__lw) {
      host.__lw.tick()
      sample = host.__lw.drain()[0] || null
    }
  } finally {
    // 中途抛错也要断开（chatHost 非空时会挂 observer），不留尾巴
    if (host.__lw && typeof host.__lw.disconnect === 'function') host.__lw.disconnect()
  }
  var loc = (doc && doc.location) || win.location
  var vv = win.visualViewport
  return {
    href: loc && loc.href ? String(loc.href) : null,
    viewportWidth: win.innerWidth || 0,
    // 触控板双指缩放（visualViewport.scale≠1）时截图与元素坐标对不上，交给弹窗拒截
    visualScale: vv && vv.scale ? vv.scale : 1,
    capturedAt: win.Date.now(),
    clip: clip,
    viewer: sample ? sample.viewer : null,
    viewerSource: sample ? sample.viewer_source : null,
    coLive: sample ? sample.co_live : null,
    // 侧栏读没读到、为什么没读到（liveProbe 的 co_live_status）；弹窗据此提示
    coLiveStatus: sample && sample.co_live_status ? sample.co_live_status : null,
    // { tier, auto } 或 null（读不到就是 null，绝不用视频高度去猜）
    quality: quality,
    panelStuck: panelStuck
  }
})(window, document, cfg)
}
