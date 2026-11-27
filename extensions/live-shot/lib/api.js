// 扩展与后台 / Supabase 的全部网络交互。fetch 与存储都可注入，便于 node 测试。
// 会话只存令牌（chrome.storage.local），密码只在 login() 的这一次请求里出现。
// 网络异常一律不向外抛：会话类返回 null / 'network'，接口类返回 { status: 0, body: { error: 'network_error' } }，
// 弹窗据此显示一句话，不会卡在「读取中」。
import { needsRefresh, sessionFromAuth } from './session.js'

const SESSION_KEY = 'session'
const QUICK_SHOT_PATH = '/api/competitors/quick-shot'
const QUICK_HISTORY_PATH = '/api/competitors/quick-history'

const networkError = () => ({ status: 0, body: { data: null, error: 'network_error' } })

export function createApi({ apiBase, supabaseUrl, anonKey, storage, fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  // 登录 / 续期共用一个请求，结果分三类：
  //   { session }   成功
  //   { rejected }  服务端明确拒绝（4xx：密码错、refresh token 已作废 / 被复用）——会话确实失效了
  //   { transient } 暂时性失败（断网、5xx、429、2xx 但返回体残缺）——会话本身不一定有问题
  async function authRequest(grant, body) {
    let res
    try {
      res = await fetchImpl(`${supabaseUrl}/auth/v1/token?grant_type=${grant}`, {
        method: 'POST',
        headers: { apikey: anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch {
      return { transient: true }
    }
    if (res.status >= 500 || res.status === 429) return { transient: true }
    if (!res.ok) return { rejected: true }
    const json = await res.json().catch(() => null)
    const session = sessionFromAuth(json, now())
    return session ? { session } : { transient: true }
  }

  // 'ok' | 'rejected' | 'network'，弹窗据此分别提示「邮箱或密码不对」/「网络不通，稍后再试」
  async function login(email, password) {
    const r = await authRequest('password', { email, password })
    if (r.session) {
      await storage.set(SESSION_KEY, r.session)
      return 'ok'
    }
    return r.rejected ? 'rejected' : 'network'
  }

  // 用旧会话的 refresh token 续期，并把结果落到存储：
  //   续期成功                → 存回（Supabase 会轮换 refresh token）并返回新会话
  //   续期被明确拒绝          → 清掉存储，{ session: null }
  //   续期暂时失败（断网/5xx） → 存储原样不动，{ session: null, transient: true, stale: 旧会话 }
  async function doRefresh(s) {
    const r = await authRequest('refresh_token', { refresh_token: s.refreshToken })
    if (r.session) {
      lastRotation = { from: s.refreshToken, to: r.session }
      await storage.set(SESSION_KEY, r.session)
      return { session: r.session }
    }
    if (r.rejected) {
      // 会话被明确作废：内存里的轮换记录一并丢掉，之后任何路径都不能用它把会话「复活」
      lastRotation = null
      await storage.remove(SESSION_KEY)
      return { session: null }
    }
    return { session: null, transient: true, stale: s }
  }

  // Supabase 会轮换 refresh token，两次并发续期拿同一个旧 token，后到的会被判复用而拒绝、
  // 把刚存好的新会话清掉——所以同一时刻只发一次续期，其余调用共用结果。
  let refreshing = null
  // 最近一次成功的轮换（旧 refresh token → 新会话），只放内存
  let lastRotation = null

  // 取可用会话，必要时续期。force=true 跳过「是否快过期」的判断，直接续期；
  // 强制续期撞上正在进行的续期时同样共用那一次。没有存过会话 → { session: null }。
  async function ensureSession(force = false) {
    let s = await storage.get(SESSION_KEY)
    // 读存储与续期完成之间的窗口：读到的是刚被轮换掉的旧会话时，直接用内存里的新会话，
    // 不再拿旧 refresh token 去续期
    if (lastRotation && s && s.refreshToken === lastRotation.from) s = lastRotation.to
    if (!s) return { session: null }
    if (!force && !needsRefresh(s, now())) return { session: s }
    if (!refreshing) refreshing = doRefresh(s).finally(() => { refreshing = null })
    return refreshing
  }

  // 续期暂时失败（断网/5xx）不算登出：会话还留着，弹窗照常进入，真正发请求时再如实报网络错误
  async function session() {
    const r = await ensureSession()
    return r.session || r.stale || null
  }

  // 先尽力在服务端吊销令牌（失败、超时都不拦着登出），再无条件清掉本地会话和内存里的轮换记录
  async function logout() {
    try {
      const s = await storage.get(SESSION_KEY)
      if (s && s.accessToken) {
        // scope=local：只吊销扩展自己这份会话。不带 scope 时 Supabase 默认 global，会把后台网页和另一个 Chrome 里的扩展一起登出
        await fetchImpl(`${supabaseUrl}/auth/v1/logout?scope=local`, {
          method: 'POST',
          headers: { apikey: anonKey, Authorization: `Bearer ${s.accessToken}` },
          signal: AbortSignal.timeout(5000), // 网络黑洞时别让「退出」按钮卡住
        })
      }
    } catch {
      // 吊销只是尽力而为：断网 / 超时 / 令牌已失效都照样登出
    }
    lastRotation = null
    await storage.remove(SESSION_KEY)
  }

  async function send(method, body, accessToken, query, path) {
    let res
    try {
      // FormData 不手写 Content-Type：要由 fetch 自己带上 multipart boundary；字符串 body 是 JSON
      const headers = { Authorization: `Bearer ${accessToken}` }
      if (typeof body === 'string') headers['Content-Type'] = 'application/json'
      res = await fetchImpl(`${apiBase}${path}${query}`, { method, headers, body })
    } catch {
      return networkError()
    }
    // 网关返回的 413/504 是 HTML，合法 JSON 也可能是 null / 数组：保留状态码，body 恒为普通对象，
    // 交给弹窗按「上传失败」处理
    const json = await res.json().catch(() => null)
    const bodyObj = json && typeof json === 'object' && !Array.isArray(json) ? json : { data: null, error: 'bad_response' }
    return { status: res.status, body: bodyObj }
  }

  async function call(method, body, query = '', path = QUICK_SHOT_PATH) {
    const r = await ensureSession()
    if (r.transient) return networkError()
    if (!r.session) return { status: 401, body: { data: null, error: 'unauthorized' } }
    const first = await send(method, body, r.session.accessToken, query, path)
    if (first.status !== 401) return first
    // 令牌被后端拒了：本地时钟偏慢时，存的过期时刻看着还有效，这里强制续期并只重发一次
    // （FormData 可以重复发送）。续期被拒时会话已清掉，原样返回 401。
    const r2 = await ensureSession(true)
    if (r2.session) return send(method, body, r2.session.accessToken, query, path)
    if (r2.transient) return networkError()
    return first
  }

  // 今日上传数，顺带核对暂存区：keys 是暂存截图的 shotKey，后台回答其中哪些已经有了（原样回传）。
  // uploaded 拿不到（请求失败、核对失败、后台还是不认 shots 参数的旧版本）一律给 null，表示「不知道」
  async function overview(keys = []) {
    const r = await call('GET', undefined, keys.length ? `?shots=${encodeURIComponent(keys.join(','))}` : '')
    const data = r.status === 200 && r.body && r.body.data ? r.body.data : null
    const uploaded = data && Array.isArray(data.uploaded) && data.uploaded.every((k) => typeof k === 'string') ? data.uploaded : null
    return { todayUploads: data ? data.today_uploads : null, uploaded }
  }

  async function todayUploads() {
    return (await overview()).todayUploads
  }

  function upload({ blob, handle, reading }) {
    const form = new FormData()
    form.set('file', blob, `${handle}.webp`)
    form.set('handle', handle)
    form.set('captured_at', String(reading.capturedAt))
    if (reading.viewer) form.set('viewer_text', reading.viewer)
    if (reading.viewerSource) form.set('viewer_source', reading.viewerSource)
    form.set('co_live', JSON.stringify(reading.coLive || []))
    // 清晰度读到才带；读不到不传，后台两列留空。档位是否合法由后台判断，非法值后台丢弃、不影响上传
    const q = reading.quality
    if (q && typeof q.tier === 'string' && q.tier !== '') {
      form.set('quality_tier', q.tier)
      if (typeof q.auto === 'boolean') form.set('quality_auto', String(q.auto))
    }
    return call('POST', form)
  }

  // 头像弹窗里的 History 原文交给后台解析入库（与后台「粘贴导入」同一套解析）。
  // timeZone 是页面所在浏览器的时区：TikTok 按它渲染时刻，后台据此换算
  function importHistory({ handle, text, timeZone }) {
    return call('POST', JSON.stringify({ handle, text, time_zone: timeZone }), '', QUICK_HISTORY_PATH)
  }

  return { login, session, logout, todayUploads, overview, upload, importHistory }
}
