-- =========================================================
-- 第五版补充迁移：跑步记录增加时长
--
-- 背景：
--   iPhone 健身记录常见字段为 距离 / 千卡 / 时间，不一定有跑步步数。
--   增加时长后，可配合步频（步/分钟）在前端估算跑步步数：
--     跑步步数 ≈ 步频 × 时长(分钟)
--   跑步卡路里仍然手动录入，不由程序计算。
--
-- 影响：
--   - 仅新增一个可空列 run_records.duration_min。
--   - 不改动、不删除任何现有数据。
--   - 可重复执行（if not exists）。
--   - 不影响现有消耗计算（计算仍使用 steps / calories_kcal / distance_km）。
-- =========================================================

alter table public.run_records
  add column if not exists duration_min numeric(6,1)
    check (duration_min is null or duration_min >= 0);

comment on column public.run_records.duration_min is
  '手动录入的跑步时长（分钟），可配合步频估算跑步步数。';
