-- 竞品截图加直播清晰度两列：采集那一刻读到的画质档位，及是否为「自动」档。
-- 老截图两列均为 null（= 未知），界面显示「清晰度未知」。可重复执行。
alter table competitor_shots
  add column if not exists quality_tier text check (quality_tier in ('original', '720p', '540p', '360p')),
  add column if not exists quality_auto boolean;

comment on column competitor_shots.quality_tier is '截图时直播画质档位：original / 720p / 540p / 360p；null = 未知（老图或读不出）';
comment on column competitor_shots.quality_auto is '该档位是否来自「自动」选项；quality_tier 为 null 时恒为 null';

-- @applied-migrations-ledger（由 npm run migrations:stamp 生成，勿手改；改了上面的 SQL 要重新生成）
insert into public.applied_migrations (filename, checksum)
values ('20261127124106_competitor_shots_quality.sql', '2f366464bcd44f81c05b52b3e3af759c7cf0974f8cd258a210994363dbda1887')
on conflict (filename) do update
  set checksum = excluded.checksum, applied_at = now(), backfilled = false;
