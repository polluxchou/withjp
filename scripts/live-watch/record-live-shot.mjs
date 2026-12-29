#!/usr/bin/env node
// 已停用（2026-12-29）。这个脚本原来把直播截图写进旧 Supabase；正式库已迁走，
// 写进旧库不会报错，但线上看板永远看不到。旧实现见 git 历史，不要恢复。
console.error(`record-live-shot.mjs 已停用：它只会写进旧 Supabase，线上看不到，本次没有写入任何数据。
改用：竞品直播截图 Chrome 插件（在直播间页面点图标上传）。流程见技能 competitor-live-daily-shot。`)
process.exit(1)

export {}
