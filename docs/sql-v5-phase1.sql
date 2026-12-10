/*
 * docs/sql-v5-phase1.sql
 * 第五版 · 第一阶段：基础结构迁移
 *
 * 内容：
 *   1) 新建 6 张表：user_profile / foods / food_entries /
 *      daily_steps / run_records / daily_energy
 *   2) training_plans 增加 2 个可空字段（每计划热量 / 时长配置）
 *   3) workout_sessions 增加 7 个可空字段（时长 / 热量 / 幂等 token）
 *   4) 新建索引（含 2 个唯一索引）
 *   5) user_profile 种子行（id=1，空配置）
 *   6) 新表启用 RLS + anon/authenticated 全量策略 + 显式授权
 *
 * 安全边界：
 *   - 只新增结构，不修改、不删除任何现有行；
 *   - 不修改 body_metrics；
 *   - 新表启用 RLS，策略与现有训练表一致（预检确认现有训练表均如此）；
 *   - 不创建 RPC（第四阶段）；
 *   - 不创建 pg_cron 任务（第五阶段）；
 *   - 不修改前端代码。
 *
 * 前提：
 *   先执行 docs/sql-v5-phase1-precheck.sql 并核对结果。
 *
 * 执行方式：
 *   在 Supabase SQL Editor 中整段执行（含 begin/commit）。
 *   任一语句失败会整体回滚，不会留下半成品。
 *
 * 重复执行：
 *   已建表/字段/索引均带 if not exists；若发现同名表但缺少关键字段，
 *   会在第一步主动报错停止，避免误用结构不同的旧表。
 */

begin;

-- =========================================================
-- 0. 防误跑：同名表结构冲突检查
-- =========================================================
do $$
declare
  t record;
begin
  for t in
    select *
    from (values
      ('user_profile', 'height_cm'),
      ('foods', 'base_type'),
      ('food_entries', 'base_calories'),
      ('daily_steps', 'walk_stride_cm_snapshot'),
      ('run_records', 'pace_sec_per_km_snapshot'),
      ('daily_energy', 'bmr_kcal_snapshot')
    ) as v(tablename, sentinel)
  loop
    if exists (
      select 1 from pg_tables
      where schemaname = 'public' and tablename = t.tablename
    ) and not exists (
      select 1 from information_schema.columns
      where table_schema = 'public'
        and table_name = t.tablename
        and column_name = t.sentinel
    ) then
      raise exception
        '表 public.% 已存在但缺少关键字段 %，疑似结构冲突，请停止并人工核对',
        t.tablename, t.sentinel;
    end if;
  end loop;
end $$;

-- =========================================================
-- 1. 用户配置（单行）
-- =========================================================
create table if not exists public.user_profile (
  id smallint primary key default 1 check (id = 1),

  height_cm numeric check (height_cm is null or height_cm > 0),
  sex text check (sex is null or sex in ('male', 'female')),
  birth_year integer check (birth_year is null or birth_year between 1900 and 2100),

  -- 步行参数
  walk_stride_cm numeric check (walk_stride_cm is null or walk_stride_cm > 0),
  walk_kcal_per_kg_km numeric default 0.4
    check (walk_kcal_per_kg_km is null or walk_kcal_per_kg_km > 0),

  -- 跑步参数
  run_stride_cm numeric check (run_stride_cm is null or run_stride_cm > 0),
  run_kcal_per_kg_km numeric default 0.9
    check (run_kcal_per_kg_km is null or run_kcal_per_kg_km > 0),
  default_run_pace_sec_per_km integer default 360
    check (default_run_pace_sec_per_km is null or default_run_pace_sec_per_km > 0),

  -- 营养目标（手动设置，可随时修改；历史饮食记录不依赖该值）
  calorie_target numeric check (calorie_target is null or calorie_target >= 0),
  protein_target_g numeric check (protein_target_g is null or protein_target_g >= 0),
  fat_target_g numeric check (fat_target_g is null or fat_target_g >= 0),
  carbs_target_g numeric check (carbs_target_g is null or carbs_target_g >= 0),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.user_profile is
  '用户基础资料与计算参数（单行，id=1）。修改只影响未来计算，历史日期使用各自快照。';
comment on column public.user_profile.walk_kcal_per_kg_km is
  '步行净消耗系数（kcal/kg/km，默认 0.4，不含全天静息，避免与 BMR 重复）';
comment on column public.user_profile.run_kcal_per_kg_km is
  '跑步净消耗系数（kcal/kg/km，默认 0.9，不含全天静息，避免与 BMR 重复）';

insert into public.user_profile (id)
values (1)
on conflict (id) do nothing;

-- =========================================================
-- 2. 食物库（归档制，不硬删除）
-- =========================================================
create table if not exists public.foods (
  id uuid primary key default gen_random_uuid(),

  name text not null,
  category text,

  -- 营养数据的基础口径：
  --   100g  = 每 100 克
  --   100ml = 每 100 毫升
  --   serving = 每 1 份
  base_type text not null
    check (base_type in ('100g', '100ml', 'serving')),

  -- 可选份量定义，用于“份 ↔ 克/毫升”换算
  serving_label text,
  serving_size numeric check (serving_size is null or serving_size > 0),
  serving_unit text check (serving_unit is null or serving_unit in ('g', 'ml')),

  calories numeric not null default 0 check (calories >= 0),
  protein_g numeric not null default 0 check (protein_g >= 0),
  fat_g numeric not null default 0 check (fat_g >= 0),
  carbs_g numeric not null default 0 check (carbs_g >= 0),

  note text,

  -- 归档：is_active=false 后不出现在日常搜索，但历史记录保留关联
  is_active boolean not null default true,
  archived_at timestamptz,
  last_used_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint foods_name_not_blank check (btrim(name) <> ''),

  -- “份”作为基础口径时，必须提供份量定义
  constraint foods_serving_basis_check check (
    base_type <> 'serving'
    or (serving_size is not null and serving_unit is not null)
  ),

  -- 100g 食物只允许用克定义份量
  constraint foods_serving_unit_100g_check check (
    base_type <> '100g' or serving_unit is null or serving_unit = 'g'
  ),

  -- 100ml 食物只允许用毫升定义份量
  constraint foods_serving_unit_100ml_check check (
    base_type <> '100ml' or serving_unit is null or serving_unit = 'ml'
  )
);

comment on table public.foods is
  '食物库。删除采用归档（is_active=false + archived_at），不硬删除。';
comment on column public.foods.base_type is
  '营养数据口径：100g / 100ml / serving；不提供密度字段，禁止克 ↔ 毫升互换';

create index if not exists foods_active_name_idx
  on public.foods (lower(name))
  where is_active = true;

create index if not exists foods_active_last_used_idx
  on public.foods (last_used_at desc nulls last)
  where is_active = true;

create index if not exists foods_archived_idx
  on public.foods (archived_at desc nulls last)
  where is_active = false;

-- =========================================================
-- 3. 饮食记录（保存营养快照）
-- =========================================================
create table if not exists public.food_entries (
  id uuid primary key default gen_random_uuid(),
  record_date date not null,
  meal text not null
    check (meal in ('breakfast', 'lunch', 'dinner', 'snack')),

  food_id uuid references public.foods(id) on delete set null,

  -- 添加时的食物名称与营养快照（修改食物库不影响历史）
  food_name text not null,
  base_type text not null
    check (base_type in ('100g', '100ml', 'serving')),
  base_calories numeric not null default 0 check (base_calories >= 0),
  base_protein_g numeric not null default 0 check (base_protein_g >= 0),
  base_fat_g numeric not null default 0 check (base_fat_g >= 0),
  base_carbs_g numeric not null default 0 check (base_carbs_g >= 0),

  serving_size_snapshot numeric
    check (serving_size_snapshot is null or serving_size_snapshot > 0),
  serving_unit_snapshot text
    check (serving_unit_snapshot is null or serving_unit_snapshot in ('g', 'ml')),

  amount numeric not null check (amount > 0),
  amount_unit text not null
    check (amount_unit in ('g', 'ml', 'serving')),

  -- 本次记录的营养值（快照计算结果）
  calories numeric not null default 0 check (calories >= 0),
  protein_g numeric not null default 0 check (protein_g >= 0),
  fat_g numeric not null default 0 check (fat_g >= 0),
  carbs_g numeric not null default 0 check (carbs_g >= 0),

  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint food_entries_food_name_not_blank check (btrim(food_name) <> ''),

  -- 基础口径与可用的记录单位
  -- 注意：amount_unit 列的内联 CHECK 会被自动命名为
  -- food_entries_amount_unit_check，所以这里必须换一个名字。
  constraint food_entries_amount_unit_allowed_check check (
    (base_type = '100g' and amount_unit in ('g', 'serving'))
    or (base_type = '100ml' and amount_unit in ('ml', 'serving'))
    or (base_type = 'serving' and amount_unit in ('serving', 'g', 'ml'))
  ),

  -- 单位换算前提：跨口径换算必须存在份量依据
  constraint food_entries_conversion_basis_check check (
    (amount_unit = 'serving' and (
      base_type = 'serving'
      or (base_type = '100g'
          and serving_size_snapshot is not null
          and serving_unit_snapshot = 'g')
      or (base_type = '100ml'
          and serving_size_snapshot is not null
          and serving_unit_snapshot = 'ml')
    ))
    or (amount_unit = 'g' and (
      base_type = '100g'
      or (base_type = 'serving'
          and serving_size_snapshot is not null
          and serving_unit_snapshot = 'g')
    ))
    or (amount_unit = 'ml' and (
      base_type = '100ml'
      or (base_type = 'serving'
          and serving_size_snapshot is not null
          and serving_unit_snapshot = 'ml')
    ))
  ),

  -- 份量快照单位必须与基础口径一致
  constraint food_entries_snapshot_unit_check check (
    serving_unit_snapshot is null
    or base_type = 'serving'
    or (base_type = '100g' and serving_unit_snapshot = 'g')
    or (base_type = '100ml' and serving_unit_snapshot = 'ml')
  )
);

comment on table public.food_entries is
  '每日饮食记录。保存添加时的营养与份量快照，修改食物库不影响历史。';
comment on constraint food_entries_conversion_basis_check on public.food_entries is
  '没有份量依据时禁止“份 ↔ 克/毫升”换算';

create index if not exists food_entries_date_idx
  on public.food_entries (record_date desc);

create index if not exists food_entries_food_idx
  on public.food_entries (food_id);

-- =========================================================
-- 4. 每日步数（只存输入与参数快照，不存派生热量）
-- =========================================================
create table if not exists public.daily_steps (
  record_date date primary key,
  steps integer not null check (steps >= 0),

  -- 计算步行消耗时使用的参数快照（历史不随配置变化）
  weight_kg_snapshot numeric
    check (weight_kg_snapshot is null or weight_kg_snapshot > 0),
  walk_stride_cm_snapshot numeric
    check (walk_stride_cm_snapshot is null or walk_stride_cm_snapshot > 0),
  walk_kcal_per_kg_km_snapshot numeric
    check (walk_kcal_per_kg_km_snapshot is null or walk_kcal_per_kg_km_snapshot > 0),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.daily_steps is
  '每天的全天总步数（含跑步步数）。不保存步行热量，跑步增删改后由应用按快照参数重算。';

-- =========================================================
-- 5. 每日能量快照（BMR / 日常非步数补偿）
-- =========================================================
create table if not exists public.daily_energy (
  record_date date primary key,

  weight_kg_snapshot numeric
    check (weight_kg_snapshot is null or weight_kg_snapshot > 0),
  bmr_kcal_snapshot numeric
    check (bmr_kcal_snapshot is null or bmr_kcal_snapshot >= 0),
  bmr_formula text not null default 'mifflin_st_jeor',

  -- 日常非步数活动补偿（手动，默认 0；按天保存，历史不变）
  non_step_kcal numeric not null default 0 check (non_step_kcal >= 0),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.daily_energy is
  '每日 BMR 与非步数补偿快照。已记录消耗 = BMR + 步行净消耗 + 跑步净消耗 + 力量净消耗 + 非步数补偿。';

-- =========================================================
-- 6. 跑步记录（距离 / 时间 / 参数快照）
-- =========================================================
create table if not exists public.run_records (
  id uuid primary key default gen_random_uuid(),
  record_date date not null,

  distance_km numeric check (distance_km is null or distance_km > 0),
  duration_seconds integer check (duration_seconds is null or duration_seconds > 0),

  -- 仅有时间时，用默认配速估算距离；估算结果与配速一并快照
  distance_is_estimated boolean not null default false,
  pace_sec_per_km_snapshot integer
    check (pace_sec_per_km_snapshot is null or pace_sec_per_km_snapshot > 0),

  calories_kcal numeric check (calories_kcal is null or calories_kcal >= 0),
  calories_method text
    check (calories_method is null or calories_method in ('distance', 'pace')),

  -- 计算时的参数快照（历史不随配置变化）
  weight_kg_snapshot numeric
    check (weight_kg_snapshot is null or weight_kg_snapshot > 0),
  run_stride_cm_snapshot numeric
    check (run_stride_cm_snapshot is null or run_stride_cm_snapshot > 0),
  run_kcal_per_kg_km_snapshot numeric
    check (run_kcal_per_kg_km_snapshot is null or run_kcal_per_kg_km_snapshot > 0),

  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint run_records_distance_or_duration_check check (
    distance_km is not null or duration_seconds is not null
  ),

  constraint run_records_estimated_distance_check check (
    not distance_is_estimated or distance_km is not null
  )
);

comment on table public.run_records is
  '手动跑步记录。优先按距离计算热量；仅有时间时按默认配速估算距离，并保存配速快照。';

create index if not exists run_records_date_idx
  on public.run_records (record_date desc);

-- =========================================================
-- 7. 训练计划：每计划热量 / 时长配置
-- =========================================================
alter table public.training_plans
  add column if not exists session_calories_kcal numeric
    check (session_calories_kcal is null or session_calories_kcal >= 0),
  add column if not exists session_duration_minutes numeric
    check (session_duration_minutes is null or session_duration_minutes > 0);

comment on column public.training_plans.session_calories_kcal is
  '本计划每次训练的净消耗（kcal）。为空表示未配置，完成训练时显示“未配置”且不计入。';
comment on column public.training_plans.session_duration_minutes is
  '本计划预计训练时长（分钟），仅用于展示与快照。';

-- =========================================================
-- 8. 训练会话：时长 / 热量快照 / 幂等 token
-- =========================================================
alter table public.workout_sessions
  add column if not exists duration_minutes numeric
    check (duration_minutes is null or duration_minutes > 0),
  add column if not exists duration_source text
    check (duration_source is null or duration_source in ('actual', 'plan_config')),
  add column if not exists calories_kcal numeric
    check (calories_kcal is null or calories_kcal >= 0),
  add column if not exists calories_source text
    check (calories_source is null or calories_source in ('plan_config')),
  add column if not exists plan_calories_snapshot numeric
    check (plan_calories_snapshot is null or plan_calories_snapshot >= 0),
  add column if not exists plan_duration_snapshot numeric
    check (plan_duration_snapshot is null or plan_duration_snapshot > 0),
  add column if not exists completion_token uuid;

comment on column public.workout_sessions.calories_kcal is
  '本次力量训练净消耗快照；为空表示计划未配置热量，不计入“已记录消耗”。';
comment on column public.workout_sessions.completion_token is
  '完成训练的幂等 token；同一 token 重复提交只生成一条会话。';

-- 普通唯一索引：允许多个 NULL，可被 ON CONFLICT (completion_token) 匹配
create unique index if not exists workout_sessions_completion_token_uidx
  on public.workout_sessions (completion_token);

-- 已通过只读检查确认当前无重复 (session_id, sort_order)
create unique index if not exists workout_session_items_session_order_uidx
  on public.workout_session_items (session_id, sort_order);

-- =========================================================
-- 9. RLS 与授权
--
--    预检结论（PostgreSQL 17.6）：
--      - 现有训练表均启用 RLS，并带有 anon/authenticated 的
--        using(true) 策略；
--      - postgres 角色在 public 的默认表权限不包含 anon 的
--        SELECT/INSERT/UPDATE/DELETE，必须显式授权；
--      - 项目存在 rls_auto_enable 函数，新建表可能被自动启用 RLS，
--        因此这里显式启用并创建策略，保证行为确定。
-- =========================================================
alter table public.user_profile enable row level security;
alter table public.foods        enable row level security;
alter table public.food_entries enable row level security;
alter table public.daily_steps  enable row level security;
alter table public.run_records  enable row level security;
alter table public.daily_energy enable row level security;

drop policy if exists user_profile_all on public.user_profile;
create policy user_profile_all on public.user_profile
  for all to anon, authenticated
  using (true) with check (true);

drop policy if exists foods_all on public.foods;
create policy foods_all on public.foods
  for all to anon, authenticated
  using (true) with check (true);

drop policy if exists food_entries_all on public.food_entries;
create policy food_entries_all on public.food_entries
  for all to anon, authenticated
  using (true) with check (true);

drop policy if exists daily_steps_all on public.daily_steps;
create policy daily_steps_all on public.daily_steps
  for all to anon, authenticated
  using (true) with check (true);

drop policy if exists run_records_all on public.run_records;
create policy run_records_all on public.run_records
  for all to anon, authenticated
  using (true) with check (true);

drop policy if exists daily_energy_all on public.daily_energy;
create policy daily_energy_all on public.daily_energy
  for all to anon, authenticated
  using (true) with check (true);

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete
  on public.user_profile,
     public.foods,
     public.food_entries,
     public.daily_steps,
     public.run_records,
     public.daily_energy
  to anon, authenticated, service_role;

commit;

-- =========================================================
-- 回滚（谨慎：仅在确认新表没有业务数据时使用）
-- 默认注释，避免误执行。
-- =========================================================
/*
begin;

drop index if exists public.workout_session_items_session_order_uidx;
drop index if exists public.workout_sessions_completion_token_uidx;

alter table public.workout_sessions
  drop column if exists completion_token,
  drop column if exists plan_duration_snapshot,
  drop column if exists plan_calories_snapshot,
  drop column if exists calories_source,
  drop column if exists calories_kcal,
  drop column if exists duration_source,
  drop column if exists duration_minutes;

alter table public.training_plans
  drop column if exists session_duration_minutes,
  drop column if exists session_calories_kcal;

drop table if exists public.daily_energy;
drop table if exists public.run_records;
drop table if exists public.daily_steps;
drop table if exists public.food_entries;
drop table if exists public.foods;
drop table if exists public.user_profile;

commit;
*/
