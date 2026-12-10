-- =========================================================
-- 第五版补充迁移：食物库支持自定义单位（如“个/碗/片”）
--
-- 背景：
--   Excel 导入格式为：食物名称 / 单位 / 分量 / 热量 / 蛋白质 / 脂肪 / 碳水 / 备注
--   例如：水煮蛋 / 个 / 1 / 75 ...
--   现有 foods_serving_basis_check 要求 serving 类型必须有 serving_unit(g/ml)，
--   导致“个/碗/片”等自定义单位无法保存。
--
-- 变更：
--   放宽 foods_serving_basis_check：
--   base_type='serving' 时，允许 serving_unit 为空，但必须有 serving_label（单位名）或 serving_unit。
--
-- 影响：
--   - 只修改 foods 表一个 CHECK 约束，不改列、不改数据。
--   - 现有数据全部仍然满足新约束。
--   - 可重复执行（先 drop 再 add）。
-- =========================================================

alter table public.foods
  drop constraint if exists foods_serving_basis_check;

alter table public.foods
  add constraint foods_serving_basis_check check (
    base_type <> 'serving'
    or (
      serving_size is not null
      and (serving_unit is not null or serving_label is not null)
    )
  );

comment on constraint foods_serving_basis_check on public.foods is
  'serving 口径必须有分量；可用 g/ml 换算，也可用自定义单位名（如 个/碗/片）';
