#!/usr/bin/env node
// 已停用（2026-12-29）。这个脚本原来把画面风格描述写进旧 Supabase；正式库已迁走，
// 写进旧库不会报错，但线上看板永远看不到。旧实现见 git 历史，不要恢复。
console.error(`record-style-description.mjs 已停用：它只会写进旧 Supabase，线上看不到，本次没有写入任何数据。
改用：正式站的「新增描述」。流程见技能 capture-analyze。`)
process.exit(1)

export {}
