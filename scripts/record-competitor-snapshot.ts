// 已停用（2026-12-29）。这个脚本原来把主页指标快照写进旧 Supabase；正式库已迁走，
// 写进旧库不会报错，但线上看板永远看不到。旧实现见 git 历史，不要恢复。
console.error(`record-competitor-snapshot.ts 已停用：它只会写进旧 Supabase，线上看不到，本次没有写入任何数据。
改用：技能 competitor-metrics-weekly-pull 的 scripts/weekly.py。简介里提到的子账号不再自动建档，在后台手动添加。`)
process.exit(1)

export {}
