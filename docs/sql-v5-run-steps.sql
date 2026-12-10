-- =========================================================
-- 第五版补充迁移：跑步记录增加手动步数
--
-- 背景：
--   跑步热量与步数改为全部手动录入（距离 / 步数 / 卡路里）。
--   跑步步数用于从全天总步数中扣除，避免步行消耗重复计算。
--
-- 影响：
--   - 仅新增一个可空列 run_records.steps。
--   - 不改动、不删除任何现有数据。
--   - 可重复执行（if not exists）。
-- =========================================================

alter table public.run_records
  add column if not exists steps integer
    check (steps is null or steps >= 0);

comment on column public.run_records.steps is
  '手动录入的跑步步数，用于从全天总步数中扣除，避免步行消耗重复计算。';
