-- 竞品截图加直播清晰度两列：采集那一刻读到的画质档位，及是否为「自动」档。
-- 老截图两列均为 null（= 未知），界面显示「清晰度未知」。可重复执行。
alter table competitor_shots
  add column if not exists quality_tier text check (quality_tier ~ '^(original|[0-9]{3,4}p([0-9]{2,3})?)$'),
  add column if not exists quality_auto boolean;

comment on column competitor_shots.quality_tier is '截图时直播画质档位：original 或「高度p[帧率]」（如 720p、1080p60，集合因直播间而异）；null = 未知（老图或读不出）';
comment on column competitor_shots.quality_auto is '该档位是否来自「自动」选项；quality_tier 为 null 时恒为 null';

-- @applied-migrations-ledger（由 npm run migrations:stamp 生成，勿手改；改了上面的 SQL 要重新生成）
insert into public.applied_migrations (filename, checksum)
values ('20261127124106_competitor_shots_quality.sql', '916bbbfa8d86c678b945b767711276319db116a126b6aa0d89c0a3f7b8ea7e86')
on conflict (filename) do update
  set checksum = excluded.checksum, applied_at = now(), backfilled = false;
