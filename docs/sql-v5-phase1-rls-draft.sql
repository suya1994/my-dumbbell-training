/*
 * docs/sql-v5-phase1-rls-draft.sql
 * 第五版 · 第一阶段 · RLS 草案（已定稿，仅作说明存档）
 *
 * 预检结论（PostgreSQL 17.6，2026-12-10）：
 *   - workout_sessions / workout_session_items / training_plans /
 *     training_plan_items / training_counter / exercises /
 *     equipment_catalog 全部启用 RLS；
 *   - 训练相关表均有 anon/authenticated 的 using(true) 全量策略；
 *   - postgres 角色在 public 的默认表权限不含 anon 的 CRUD，
 *     必须显式 GRANT；
 *   - 项目内存在 rls_auto_enable 函数，新建表可能被自动启用 RLS。
 *
 * 因此第一阶段采用方案 B：
 *   新表启用 RLS + anon/authenticated 全量策略 + 显式授权。
 *
 * 实际执行 SQL 已合并进 docs/sql-v5-phase1.sql 第 9 节。
 * 本文件只保留说明，不需要单独执行。
 */

-- =========================================================
-- 方案 B（已合并进主迁移文件，此处仅存档）
-- =========================================================
/*
begin;

alter table public.user_profile   enable row level security;
alter table public.foods          enable row level security;
alter table public.food_entries   enable row level security;
alter table public.daily_steps    enable row level security;
alter table public.run_records    enable row level security;
alter table public.daily_energy   enable row level security;

create policy user_profile_all on public.user_profile
  for all to anon, authenticated
  using (true) with check (true);

create policy foods_all on public.foods
  for all to anon, authenticated
  using (true) with check (true);

create policy food_entries_all on public.food_entries
  for all to anon, authenticated
  using (true) with check (true);

create policy daily_steps_all on public.daily_steps
  for all to anon, authenticated
  using (true) with check (true);

create policy run_records_all on public.run_records
  for all to anon, authenticated
  using (true) with check (true);

create policy daily_energy_all on public.daily_energy
  for all to anon, authenticated
  using (true) with check (true);

commit;
*/
