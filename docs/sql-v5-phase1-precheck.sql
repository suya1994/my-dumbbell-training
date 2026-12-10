/*
 * docs/sql-v5-phase1-precheck.sql
 * 第五版 · 第一阶段 · 只读预检（单条查询版）
 *
 * 为什么改成单条查询：
 *   Supabase SQL Editor 一次执行多条语句时只展示最后一个结果，
 *   而且遇到不存在的 cron.job 会整批中断。
 *   本文件只有一条 SELECT，不会因为 pg_cron 未安装而报错。
 *
 * 使用方法：
 *   整段复制到 Supabase SQL Editor 执行。
 *   把结果里 precheck_result 这一格的内容（一整段 JSON）发回即可。
 *
 * 安全说明：
 *   全部为 SELECT，不修改任何数据、不创建任何对象。
 */

with
whoami as (
  select jsonb_build_object(
    'current_user', current_user,
    'database', current_database(),
    'server_version', current_setting('server_version'),
    'cron_schema_exists', to_regclass('cron.job') is not null,
    'gen_random_uuid_available', to_regprocedure('gen_random_uuid()') is not null
  ) as v
),
roles_info as (
  select coalesce(jsonb_object_agg(
    rolname,
    jsonb_build_object(
      'super', rolsuper,
      'login', rolcanlogin,
      'bypass_rls', rolbypassrls
    )
  ), '{}'::jsonb) as v
  from pg_roles
  where rolname in (
    'postgres', 'anon', 'authenticated', 'service_role',
    'authenticator', 'supabase_admin', 'pgbouncer'
  )
),
cols as (
  select jsonb_agg(jsonb_build_object(
    'table', table_name,
    'column', column_name,
    'type', data_type,
    'udt', udt_name,
    'nullable', is_nullable,
    'default', column_default,
    'identity', is_identity,
    'identity_generation', identity_generation,
    'char_len', character_maximum_length,
    'num_precision', numeric_precision,
    'num_scale', numeric_scale
  ) order by table_name, ordinal_position) as v
  from information_schema.columns
  where table_schema = 'public'
    and table_name in (
      'training_counter',
      'workout_sessions',
      'workout_session_items',
      'training_plans',
      'training_plan_items',
      'exercises',
      'equipment_catalog',
      'body_metrics'
    )
),
cons as (
  select jsonb_agg(jsonb_build_object(
    'table', cl.relname,
    'name', c.conname,
    'type', c.contype,
    'definition', pg_get_constraintdef(c.oid)
  ) order by cl.relname, c.conname) as v
  from pg_constraint c
  join pg_class cl on cl.oid = c.conrelid
  join pg_namespace n on n.oid = cl.relnamespace
  where n.nspname = 'public'
    and cl.relname in (
      'training_counter',
      'workout_sessions',
      'workout_session_items',
      'training_plans',
      'training_plan_items',
      'exercises',
      'equipment_catalog',
      'body_metrics'
    )
),
idx as (
  select jsonb_agg(jsonb_build_object(
    'table', tablename,
    'index', indexname,
    'definition', indexdef
  ) order by tablename, indexname) as v
  from pg_indexes
  where schemaname = 'public'
    and tablename in (
      'training_counter',
      'workout_sessions',
      'workout_session_items',
      'training_plans',
      'training_plan_items',
      'exercises',
      'equipment_catalog',
      'body_metrics'
    )
),
rls as (
  select jsonb_agg(jsonb_build_object(
    'table', c.relname,
    'enabled', c.relrowsecurity,
    'forced', c.relforcerowsecurity
  ) order by c.relname) as v
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname in (
      'training_counter',
      'workout_sessions',
      'workout_session_items',
      'training_plans',
      'training_plan_items',
      'exercises',
      'equipment_catalog',
      'body_metrics'
    )
),
policies as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'table', tablename,
    'policy', policyname,
    'roles', roles,
    'cmd', cmd,
    'qual', qual,
    'with_check', with_check
  ) order by tablename, policyname), '[]'::jsonb) as v
  from pg_policies
  where schemaname = 'public'
),
grants as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'table', table_name,
    'grantee', grantee,
    'privilege', privilege_type,
    'grantable', is_grantable
  ) order by table_name, grantee, privilege_type), '[]'::jsonb) as v
  from information_schema.role_table_grants
  where table_schema = 'public'
    and table_name in (
      'training_counter',
      'workout_sessions',
      'workout_session_items',
      'training_plans',
      'training_plan_items',
      'exercises',
      'equipment_catalog',
      'body_metrics'
    )
    and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')
),
defacl as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'schema', n.nspname,
    'role', pg_get_userbyid(d.defaclrole),
    'object_type', d.defaclobjtype,
    'acl', d.defaclacl
  )), '[]'::jsonb) as v
  from pg_default_acl d
  join pg_namespace n on n.oid = d.defaclnamespace
  where n.nspname = 'public'
),
schema_acl as (
  select jsonb_agg(jsonb_build_object(
    'schema', nspname,
    'acl', nspacl
  )) as v
  from pg_namespace
  where nspname in ('public', 'extensions', 'cron')
),
owners as (
  select jsonb_agg(jsonb_build_object(
    'table', c.relname,
    'owner', pg_get_userbyid(c.relowner),
    'acl', c.relacl
  ) order by c.relname) as v
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
),
funcs as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', p.proname,
    'args', pg_get_function_identity_arguments(p.oid),
    'security_definer', p.prosecdef,
    'owner', pg_get_userbyid(p.proowner),
    'config', p.proconfig,
    'acl', p.proacl
  ) order by p.proname), '[]'::jsonb) as v
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
),
triggers as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'table', event_object_table,
    'trigger', trigger_name,
    'timing', action_timing,
    'event', event_manipulation,
    'statement', action_statement
  ) order by event_object_table, trigger_name), '[]'::jsonb) as v
  from information_schema.triggers
  where trigger_schema = 'public'
),
dups as (
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'session_id', session_id,
        'sort_order', sort_order,
        'count', n
      ))
      from (
        select session_id, sort_order, count(*) as n
        from public.workout_session_items
        group by session_id, sort_order
        having count(*) > 1
      ) x
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('session_no', session_no, 'count', n))
      from (
        select session_no, count(*) as n
        from public.workout_sessions
        group by session_no
        having count(*) > 1
      ) y
    ), '[]'::jsonb),
    'body_dates', coalesce((
      select jsonb_agg(jsonb_build_object('record_date', record_date, 'count', n))
      from (
        select record_date, count(*) as n
        from public.body_metrics
        group by record_date
        having count(*) > 1
      ) z
    ), '[]'::jsonb)
  ) as v
),
integrity as (
  select jsonb_build_object(
    'orphan_session_items', (
      select count(*)
      from public.workout_session_items i
      left join public.workout_sessions s on s.id = i.session_id
      where s.id is null
    ),
    'orphan_plan_items_plan', (
      select count(*)
      from public.training_plan_items i
      left join public.training_plans p on p.id = i.plan_id
      where p.id is null
    ),
    'orphan_plan_items_exercise', (
      select count(*)
      from public.training_plan_items i
      left join public.exercises e on e.id = i.exercise_id
      where e.id is null
    ),
    'null_sort_order_items', (
      select count(*) from public.workout_session_items where sort_order is null
    ),
    'null_workout_date_sessions', (
      select count(*) from public.workout_sessions where workout_date is null
    )
  ) as v
),
counts as (
  select jsonb_build_object(
    'counter', (select completed_count from public.training_counter where id = 1),
    'sessions', (select count(*) from public.workout_sessions),
    'min_session_no', (select min(session_no) from public.workout_sessions),
    'max_session_no', (select max(session_no) from public.workout_sessions),
    'items', (select count(*) from public.workout_session_items),
    'plans', (select count(*) from public.training_plans),
    'plan_items', (select count(*) from public.training_plan_items),
    'exercises', (select count(*) from public.exercises),
    'equipment', (select count(*) from public.equipment_catalog),
    'body_metrics', (select count(*) from public.body_metrics),
    'distinct_body_dates', (select count(distinct record_date) from public.body_metrics)
  ) as v
),
targets as (
  select coalesce(jsonb_agg(tablename order by tablename), '[]'::jsonb) as v
  from pg_tables
  where schemaname = 'public'
    and tablename in (
      'user_profile',
      'foods',
      'food_entries',
      'daily_steps',
      'run_records',
      'daily_energy'
    )
),
exts_avail as (
  select coalesce(jsonb_object_agg(
    name,
    jsonb_build_object(
      'default_version', default_version,
      'installed_version', installed_version
    )
  ), '{}'::jsonb) as v
  from pg_available_extensions
  where name in ('pg_cron', 'pgcrypto', 'pg_trgm')
),
exts_installed as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', extname,
    'version', extversion,
    'schema', extnamespace::regnamespace::text
  ) order by extname), '[]'::jsonb) as v
  from pg_extension
),
cron_settings as (
  select coalesce(jsonb_object_agg(name, setting), '{}'::jsonb) as v
  from pg_settings
  where name like 'cron.%'
)
select jsonb_build_object(
  'identity', (select v from whoami),
  'roles', (select v from roles_info),
  'columns', (select v from cols),
  'constraints', (select v from cons),
  'indexes', (select v from idx),
  'rls', (select v from rls),
  'policies', (select v from policies),
  'grants', (select v from grants),
  'default_acl', (select v from defacl),
  'schema_acl', (select v from schema_acl),
  'owners', (select v from owners),
  'functions', (select v from funcs),
  'triggers', (select v from triggers),
  'duplicates', (select v from dups),
  'integrity', (select v from integrity),
  'counts', (select v from counts),
  'existing_target_tables', (select v from targets),
  'extensions_available', (select v from exts_avail),
  'extensions_installed', (select v from exts_installed),
  'cron_settings', (select v from cron_settings)
) as precheck_result;

/* =========================================================
 * 附：pg_cron 明细（仅当上面 cron_schema_exists = true 时执行）
 * =========================================================
 *
 * select jobid, jobname, schedule, command, active, username, database
 * from cron.job
 * order by jobid;
 *
 * select jobid, jobname, status, return_message, start_time, end_time
 * from cron.job_run_details
 * order by start_time desc
 * limit 20;
 */
