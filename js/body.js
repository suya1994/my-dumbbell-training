/* ================================
   body.js
   身体管理页面

   负责：
   ① 饮食：食物库 + 四餐记录 + 营养快照
   ② 步数：全天总步数 + 步行净消耗（自动扣除跑步步数）
   ③ 跑步：距离 / 步数 / 卡路里（全部手动录入）
   ④ 能量：BMR 快照 + 已记录消耗
   ⑤ 设置：个人资料、营养目标、力量训练计划热量

   说明：
   - 纯静态页面，直接调用 Supabase REST。
   - 所有历史计算依赖录入时的快照，不随之后改配置而变化。
   - 力量训练热量由首页「完成本次训练」写入，本页只读取与配置。
=============================== */

const BODY_MEAL_OPTIONS = [
  { key: "breakfast", label: "早餐" },
  { key: "lunch", label: "午餐" },
  { key: "dinner", label: "晚餐" },
  { key: "snack", label: "加餐" },
];

const BODY_RETENTION_DAYS = 14;

/* 步行换算使用固定参数（不再在设置中开放修改）。
   录入时仍会写入快照，保证历史记录不受未来版本调整影响。
   体重取所选日期当天或之前最近一次记录的体重。 */
const BODY_WALK_STRIDE_CM = 60;
const BODY_WALK_KCAL_PER_KG_KM = 0.4;

let bodySelectedDate = "";
let bodyProfile = null;
let bodyFoods = [];
let bodyPlans = [];
let bodyRecentEntries = [];
let bodyEditingRunId = null;

let bodyDay = {
  entries: [],
  steps: null,
  runs: [],
  energy: null,
  sessions: [],
  weight: null,
};

let bodyRecentMetrics = [];

/* =========================================================
   基础工具
========================================================= */

function bodyPad2(value) {
  return String(value).padStart(2, "0");
}

function bodyTodayString() {
  const now = new Date();
  return `${now.getFullYear()}-${bodyPad2(now.getMonth() + 1)}-${bodyPad2(now.getDate())}`;
}

function bodyParseDate(dateString) {
  if (!dateString) return null;
  const parts = String(dateString).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function bodyDateAdd(dateString, delta) {
  const date = bodyParseDate(dateString);
  if (!date) return dateString;
  date.setDate(date.getDate() + delta);
  return `${date.getFullYear()}-${bodyPad2(date.getMonth() + 1)}-${bodyPad2(date.getDate())}`;
}

function bodyDateLabel(dateString) {
  const date = bodyParseDate(dateString);
  if (!date) return dateString || "—";
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return `${date.getFullYear()}-${bodyPad2(date.getMonth() + 1)}-${bodyPad2(date.getDate())}（${weekdays[date.getDay()]}）`;
}

function bodyShortDateLabel(dateString) {
  const date = bodyParseDate(dateString);
  if (!date) return dateString || "—";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function bodySyncDateUI() {
  const input = document.getElementById("bodyDate");
  if (input) input.value = bodySelectedDate || "";
  const label = document.getElementById("bodyDateLabel");
  if (label) label.textContent = bodyShortDateLabel(bodySelectedDate);
}

function bodyOpenDatePicker() {
  const input = document.getElementById("bodyDate");
  if (!input) return;
  if (typeof input.showPicker === "function") {
    input.showPicker();
  } else {
    input.focus();
    input.click();
  }
}

function bodyShortDate(dateString) {
  const date = bodyParseDate(dateString);
  if (!date) return dateString || "—";
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function bodyNum(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function bodyIntOrNull(value) {
  const number = bodyNum(value);
  return number === null ? null : Math.trunc(number);
}

function bodyNumOrNull(value) {
  return bodyNum(value);
}

function bodyFmt(value, digits = 0) {
  const number = bodyNum(value);
  if (number === null) return "—";
  return number.toFixed(digits);
}

function bodyFmtKcal(value) {
  const number = bodyNum(value);
  if (number === null) return "—";
  return Math.round(number).toLocaleString("zh-CN");
}

function bodyEscape(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function bodyNowIso() {
  return new Date().toISOString();
}

function bodyUnitLabel(unit) {
  if (unit === "g") return "克";
  if (unit === "ml") return "毫升";
  if (unit === "serving") return "份";
  return unit || "";
}

function bodyBaseLabel(food) {
  if (!food) return "";
  if (food.base_type === "100g") return "每 100 g";
  if (food.base_type === "100ml") return "每 100 ml";
  if (food.base_type === "serving") {
    const size = bodyNum(food.serving_size);
    const sizeText = size == null ? "1" : (Number.isInteger(size) ? String(size) : String(size));
    const label = (food.serving_label || "").trim();
    const unit = food.serving_unit === "g" ? "g" : food.serving_unit === "ml" ? "ml" : "";
    if (label) return `每 ${sizeText} ${label}`;
    if (unit) return `每 ${sizeText}${unit}`;
    return `每 ${sizeText} 份`;
  }
  return food.base_type || "";
}

function bodyMealLabel(key) {
  const found = BODY_MEAL_OPTIONS.find((m) => m.key === key);
  return found ? found.label : key || "未分类";
}

/* =========================================================
   状态提示
========================================================= */

let bodyStatusTimer = null;

function bodySetStatus(message, type = "") {
  const box = document.getElementById("bodyStatus");
  if (!box) return;
  if (bodyStatusTimer) {
    clearTimeout(bodyStatusTimer);
    bodyStatusTimer = null;
  }
  if (!message) {
    box.textContent = "";
    box.className = "status hidden";
    return;
  }
  box.classList.remove("hidden");
  box.textContent = message;
  box.className = "status " + type;
  bodyStatusTimer = setTimeout(() => {
    box.textContent = "";
    box.className = "status hidden";
  }, 5000);
}

/* =========================================================
   日期切换
========================================================= */

function bodyOnDateChange() {
  const input = document.getElementById("bodyDate");
  const value = input?.value;
  if (!value) return;
  bodySelectedDate = value;
  bodySyncDateUI();
  bodyReloadDay();
}

function bodyShiftDate(delta) {
  bodySelectedDate = bodyDateAdd(bodySelectedDate || bodyTodayString(), delta);
  bodySyncDateUI();
  bodyReloadDay();
}

function bodySetToday() {
  bodySelectedDate = bodyTodayString();
  bodySyncDateUI();
  bodyReloadDay();
}

function bodyPickDate(dateString) {
  if (!dateString) return;
  bodySelectedDate = dateString;
  bodySyncDateUI();
  bodyReloadDay();
}

/* =========================================================
   数据读取
========================================================= */

async function bodyLoadBaseData() {
  const [profileRows, foods, plans] = await Promise.all([
    supabaseRequest("user_profile?select=*&id=eq.1&limit=1"),
    supabaseRequest("foods?select=*&order=is_active.desc,name.asc"),
    supabaseRequest(
      "training_plans?select=id,plan_code,name,is_active,sort_order,session_calories_kcal&order=plan_code.asc,sort_order.asc,id.asc",
    ),
  ]);

  bodyProfile = Array.isArray(profileRows) && profileRows.length ? profileRows[0] : null;
  bodyFoods = Array.isArray(foods) ? foods : [];
  bodyPlans = Array.isArray(plans) ? plans : [];
}

async function bodyLoadDay(dateString) {
  await bodyAutoCleanupOldEntries();
  const retentionStart = bodyDateAdd(bodyTodayString(), -(BODY_RETENTION_DAYS - 1));

  const [entries, steps, runs, energy, sessions, weightRows, recent, recentMetrics, dayMetricRows] =
    await Promise.all([
      supabaseRequest(
        `food_entries?select=*&record_date=eq.${dateString}&order=created_at.asc`,
      ),
      supabaseRequest(
        `daily_steps?select=*&record_date=eq.${dateString}&limit=1`,
      ),
      supabaseRequest(
        `run_records?select=*&record_date=eq.${dateString}&order=created_at.asc`,
      ),
      supabaseRequest(
        `daily_energy?select=*&record_date=eq.${dateString}&limit=1`,
      ),
      supabaseRequest(
        `workout_sessions?select=id,session_no,plan_code,plan_name,calories_kcal,calories_source&workout_date=eq.${dateString}&order=session_no.asc`,
      ),
      supabaseRequest(
        `body_metrics?select=record_date,weight_kg&weight_kg=not.is.null&record_date=lte.${dateString}&order=record_date.desc&limit=1`,
      ),
      supabaseRequest(
        `food_entries?select=record_date,calories,protein_g,fat_g,carbs_g&record_date=gte.${retentionStart}&order=record_date.desc`,
      ),
      supabaseRequest(
        `body_metrics?select=record_date,weight_kg,waist_cm,hip_cm&order=record_date.desc&limit=2`,
      ),
      supabaseRequest(
        `body_metrics?select=*&record_date=eq.${dateString}&limit=1`,
      ),
    ]);

  bodyDay = {
    entries: Array.isArray(entries) ? entries : [],
    steps: Array.isArray(steps) && steps.length ? steps[0] : null,
    runs: Array.isArray(runs) ? runs : [],
    energy: Array.isArray(energy) && energy.length ? energy[0] : null,
    sessions: Array.isArray(sessions) ? sessions : [],
    weight:
      Array.isArray(weightRows) && weightRows.length
        ? bodyNum(weightRows[0].weight_kg)
        : null,
    metric:
      Array.isArray(dayMetricRows) && dayMetricRows.length
        ? dayMetricRows[0]
        : null,
  };

  bodyRecentEntries = Array.isArray(recent) ? recent : [];
  bodyRecentMetrics = Array.isArray(recentMetrics) ? recentMetrics : [];

  // 兼容：如果训练完成时计划还没配置热量，之后配置了，可自动补记到当天未配置的记录。
  await bodyBackfillMissingSessionCalories();
}

async function bodyBackfillMissingSessionCalories() {
  const sessions = Array.isArray(bodyDay.sessions) ? bodyDay.sessions : [];
  const planById = new Map((bodyPlans || []).map((p) => [String(p.id), p]));
  const planByCode = new Map(
    (bodyPlans || [])
      .filter((p) => p?.plan_code)
      .map((p) => [String(p.plan_code), p]),
  );
  const targets = sessions.filter((s) => {
    if (s.calories_kcal != null) return false;
    const plan =
      planById.get(String(s.plan_id)) || planByCode.get(String(s.plan_code));
    const kcal = bodyNum(plan?.session_calories_kcal);
    return !!(plan && kcal != null);
  });
  if (!targets.length) return;

  const results = await Promise.allSettled(
    targets.map((s) => {
      const plan =
        planById.get(String(s.plan_id)) || planByCode.get(String(s.plan_code));
      const kcal = bodyNum(plan?.session_calories_kcal);
      return supabaseRequest(
        `workout_sessions?id=eq.${encodeURIComponent(s.id)}&calories_kcal=is.null`,
        {
          method: "PATCH",
          body: {
            calories_kcal: kcal,
            calories_source: "plan_config",
            plan_calories_snapshot: kcal,
          },
          prefer: "return=minimal",
        },
      );
    }),
  );

  let changed = 0;
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      const s = targets[index];
      const plan =
        planById.get(String(s.plan_id)) || planByCode.get(String(s.plan_code));
      const kcal = bodyNum(plan?.session_calories_kcal);
      s.calories_kcal = kcal;
      s.calories_source = "plan_config";
      s.plan_calories_snapshot = kcal;
      changed += 1;
    } else {
      console.warn("补记训练热量失败（不影响页面）：", result.reason);
    }
  });

  if (changed > 0) {
    bodySetStatus(`已按当前计划补记 ${changed} 次训练热量。`, "ok");
  }
}

async function bodyReloadDay() {
  try {
    await bodyLoadDay(bodySelectedDate);
    bodyRenderAll();
  } catch (error) {
    console.error("读取当天身体管理数据失败：", error);
    bodySetStatus("读取失败：" + (error?.message || String(error)), "error");
  }
}

async function bodyReloadBaseAndDay() {
  try {
    await bodyLoadBaseData();
    await bodyLoadDay(bodySelectedDate);
    bodyRenderAll();
  } catch (error) {
    console.error("刷新身体管理数据失败：", error);
    bodySetStatus("刷新失败：" + (error?.message || String(error)), "error");
  }
}

/* =========================================================
   计算
========================================================= */

function bodyComputeBmr(weightKg, profile, dateString) {
  const weight = bodyNum(weightKg);
  const height = bodyNum(profile?.height_cm);
  const sex = profile?.sex;
  const birthYear = bodyNum(profile?.birth_year);

  if (!weight || !height || !sex || !birthYear) return null;

  const date = bodyParseDate(dateString) || new Date();
  const age = Math.max(0, date.getFullYear() - birthYear);
  const base = 10 * weight + 6.25 * height - 5 * age + (sex === "male" ? 5 : -161);

  return base > 0 ? base : null;
}

function bodyComputeDay() {
  const profile = bodyProfile || {};
  const stepsRow = bodyDay.steps;
  const energy = bodyDay.energy;
  const weight = bodyDay.weight;

  const bmrSaved = bodyNum(energy?.bmr_kcal_snapshot);
  const bmrLive = bodyComputeBmr(weight, profile, bodySelectedDate);
  const bmr = bmrSaved != null ? bmrSaved : bmrLive;
  const bmrIsSaved = bmrSaved != null;

  const walkStride =
    bodyNum(stepsRow?.walk_stride_cm_snapshot) ?? BODY_WALK_STRIDE_CM;
  const walkCoef =
    bodyNum(stepsRow?.walk_kcal_per_kg_km_snapshot) ?? BODY_WALK_KCAL_PER_KG_KM;
  const walkWeight = weight ?? bodyNum(stepsRow?.weight_kg_snapshot);

  const totalSteps = stepsRow ? Math.trunc(Number(stepsRow.steps)) : null;

  // 跑步步数用于从全天总步数中扣除；未填步数的跑步记录单独计数。
  let runSteps = 0;
  let runMissingSteps = 0;
  bodyDay.runs.forEach((run) => {
    const steps = bodyIntOrNull(run.steps);
    if (steps != null && steps >= 0) {
      runSteps += steps;
    } else {
      runMissingSteps += 1;
    }
  });

  const walkingSteps =
    totalSteps == null ? null : Math.max(0, totalSteps - runSteps);
  const walkKm =
    walkingSteps != null && walkStride
      ? (walkingSteps * walkStride) / 100000
      : null;
  const walkKcal =
    walkKm != null && walkWeight ? walkKm * walkWeight * walkCoef : null;

  let runKm = 0;
  let runKcal = 0;
  let runMissingKcal = 0;

  bodyDay.runs.forEach((run) => {
    const distance = bodyNum(run.distance_km);
    if (distance != null) runKm += distance;

    const stored = bodyNum(run.calories_kcal);
    if (stored != null) {
      runKcal += stored;
    } else {
      runMissingKcal += 1;
    }
  });

  let strengthKcal = 0;
  let strengthConfigured = 0;
  let strengthMissing = 0;

  bodyDay.sessions.forEach((session) => {
    const kcal = bodyNum(session.calories_kcal);
    if (kcal != null) {
      strengthKcal += kcal;
      strengthConfigured += 1;
    } else {
      strengthMissing += 1;
    }
  });

  const totalKcal =
    bmr != null ? bmr + (walkKcal ?? 0) + runKcal + strengthKcal : null;

  let intake = 0;
  let protein = 0;
  let fat = 0;
  let carbs = 0;

  bodyDay.entries.forEach((entry) => {
    intake += bodyNum(entry.calories) ?? 0;
    protein += bodyNum(entry.protein_g) ?? 0;
    fat += bodyNum(entry.fat_g) ?? 0;
    carbs += bodyNum(entry.carbs_g) ?? 0;
  });

  return {
    bmr,
    bmrIsSaved,
    walkStride,
    walkCoef,
    walkWeight,
    totalSteps,
    runSteps,
    runMissingSteps,
    walkingSteps,
    walkKm,
    walkKcal,
    runKm,
    runKcal,
    runMissingKcal,
    strengthKcal,
    strengthConfigured,
    strengthMissing,
    totalKcal,
    intake,
    protein,
    fat,
    carbs,
    entryCount: bodyDay.entries.length,
    runCount: bodyDay.runs.length,
    sessionCount: bodyDay.sessions.length,
  };
}

/* =========================================================
   渲染：总览
========================================================= */

function bodyRow(label, value, sub = "", muted = false) {
  return `
    <div class="body-row">
      <div class="body-row-label">
        <div class="body-row-main">${label}</div>
        ${sub ? `<div class="body-row-sub">${sub}</div>` : ""}
      </div>
      <div class="body-row-value${muted ? " is-muted" : ""}">${value}</div>
    </div>
  `;
}

function bodyRenderRecentMetrics() {
  const box = document.getElementById("overviewBodyRecent");
  if (!box) return;
  if (!bodyRecentMetrics.length) {
    box.innerHTML = '<div class="muted">暂无身体数据。</div>';
    return;
  }
  const fmtMetric = (label, v, unit) => {
    const n = bodyNum(v);
    return n != null && n > 0 ? `${label} ${bodyFmt(n, 1)} ${unit}` : null;
  };
  box.innerHTML = bodyRecentMetrics.map((m) => {
    const date = bodyEscape(bodyShortDateLabel(m.record_date || ""));
    const parts = [
      fmtMetric("体重", m.weight_kg, "kg"),
      fmtMetric("腰围", m.waist_cm, "cm"),
      fmtMetric("臀围", m.hip_cm, "cm"),
    ].filter(Boolean);
    return `
      <div class="body-row">
        <div class="body-row-label">
          <div class="body-row-main">${date}</div>
          <div class="body-row-sub">${parts.length ? parts.join(" · ") : "当天没有有效身体数据"}</div>
        </div>
      </div>`;
  }).join("");
}

function bodyRenderOverview() {
  const c = bodyComputeDay();
  bodyRenderRecentMetrics();

  const totalEl = document.getElementById("overviewTotal");
  if (totalEl) {
    totalEl.textContent =
      c.totalKcal != null ? `${bodyFmtKcal(c.totalKcal)} kcal` : "未配置";
  }

  const breakdown = document.getElementById("overviewBreakdown");
  if (breakdown) {
    const bmrDetail = bodyBmrDetail(
      bodyDay.energy?.weight_kg_snapshot ?? bodyDay.weight,
      bodyProfile,
      bodySelectedDate,
    );
    const walkDetail = bodyWalkDetail(c);
    const rows = [
      bodyRow(
        "基础代谢 BMR",
        c.bmr != null ? `${bodyFmtKcal(c.bmr)} kcal` : "未配置",
        c.bmr == null
          ? "请先在设置填写身高 / 性别 / 出生年份，并记录体重"
          : `${c.bmrIsSaved ? "已保存当日快照" : "按当前资料估算；保存当天步数或饮食后固定"}${
              bmrDetail ? `<br><span class="muted">${bodyEscape(bmrDetail)}</span>` : ""
            }`,
        c.bmr == null,
      ),
      bodyRow(
        "步行净消耗",
        c.walkKcal != null ? `${bodyFmtKcal(c.walkKcal)} kcal` : "未配置",
        c.walkKcal != null
          ? `步行 ${c.walkingSteps} 步 · ${bodyFmt(c.walkKm, 2)} km${
              walkDetail ? `<br><span class="muted">${bodyEscape(walkDetail)}</span>` : ""
            }`
          : c.walkingSteps != null
            ? "体重未记录，无法计算"
            : "未录入全天步数",
        c.walkKcal == null,
      ),
      bodyRow(
        "跑步净消耗",
        `${bodyFmtKcal(c.runKcal)} kcal`,
        c.runCount
          ? `${c.runCount} 条 · ${bodyFmt(c.runKm, 2)} km · ${c.runSteps} 步${
              c.runMissingSteps ? "（部分未填步数）" : ""
            }${c.runMissingKcal ? ` · ${c.runMissingKcal} 条未填热量` : ""}`
          : "当天没有跑步记录",
        c.runCount === 0,
      ),
      bodyRow(
        "力量训练净消耗",
        c.sessionCount ? `${bodyFmtKcal(c.strengthKcal)} kcal` : "0 kcal",
        c.sessionCount
          ? `${c.sessionCount} 次${
              c.strengthMissing ? ` · ${c.strengthMissing} 次未配置` : ""
            }`
          : "当天没有力量训练记录",
        c.sessionCount === 0,
      ),
    ];
    breakdown.innerHTML = rows.join("");
  }

  const warning = document.getElementById("overviewWarning");
  if (warning) {
    const messages = [];
    if (c.bmr == null) {
      messages.push("BMR 未配置，已记录消耗暂时无法合计。");
    }
    if (c.totalSteps != null && c.walkKcal == null) {
      messages.push("体重未配置，无法计算步行净消耗。");
    }
    if (c.runMissingSteps) {
      messages.push(
        `${c.runMissingSteps} 条跑步记录未填步数，步行消耗可能略偏高（可用时长 × 步频估算步数）。`,
      );
    }
    if (c.runMissingKcal) {
      messages.push(`${c.runMissingKcal} 条跑步记录缺少热量，未计入。`);
    }
    if (c.strengthMissing) {
      messages.push(`${c.strengthMissing} 次力量训练未配置热量，未计入。`);
    }
    if (messages.length) {
      warning.classList.remove("hidden");
      warning.textContent = messages.join(" ");
    } else {
      warning.classList.add("hidden");
      warning.textContent = "";
    }
  }

  const intakeEl = document.getElementById("overviewIntake");
  if (intakeEl) intakeEl.textContent = `${bodyFmtKcal(c.intake)} kcal`;

  const macros = document.getElementById("overviewMacros");
  if (macros) {
    const target = bodyProfile || {};
    const macroRow = (label, value, targetValue) =>
      bodyRow(
        label,
        `${bodyFmt(value, 1)} g`,
        bodyNum(targetValue) != null ? `目标 ${bodyFmt(targetValue, 1)} g` : "未设置目标",
        false,
      );
    macros.innerHTML = [
      macroRow("蛋白质", c.protein, target.protein_target_g),
      macroRow("脂肪", c.fat, target.fat_target_g),
      macroRow("碳水", c.carbs, target.carbs_target_g),
    ].join("");
  }

  const balance = document.getElementById("overviewBalance");
  if (balance) {
    if (c.totalKcal != null) {
      const diff = c.intake - c.totalKcal;
      const diffText = `${diff > 0 ? "+" : ""}${bodyFmtKcal(diff)} kcal`;
      let text = `摄入 ${bodyFmtKcal(c.intake)} − 已记录消耗 ${bodyFmtKcal(
        c.totalKcal,
      )} = ${diffText}`;
      const targetKcal = bodyNum((bodyProfile || {}).calorie_target);
      if (targetKcal != null) {
        const remaining = targetKcal - c.intake;
        text += `<br>热量目标 ${bodyFmtKcal(targetKcal)} kcal，${
          remaining >= 0
            ? `还可以摄入约 ${bodyFmtKcal(remaining)} kcal`
            : `已超出约 ${bodyFmtKcal(Math.abs(remaining))} kcal`
        }`;
      }
      balance.innerHTML = text;
    } else {
      balance.textContent = "BMR 未配置，暂不能计算热量差。";
    }
  }

  const summary = document.getElementById("overviewSummary");
  if (summary) {
    summary.innerHTML = [
      bodyRow(
        "步数",
        c.totalSteps != null ? `${c.totalSteps} 步` : "未记录",
        c.walkingSteps != null ? `其中步行 ${c.walkingSteps} 步` : "",
        c.totalSteps == null,
      ),
      bodyRow(
        "跑步",
        c.runCount ? `${bodyFmt(c.runKm, 2)} km` : "未记录",
        c.runCount ? `${c.runCount} 条记录` : "",
        c.runCount === 0,
      ),
      bodyRow(
        "力量训练",
        c.sessionCount ? `${c.sessionCount} 次` : "无记录",
        c.sessionCount
          ? `已配置 ${c.strengthConfigured} 次 · 未配置 ${c.strengthMissing} 次`
          : "",
        c.sessionCount === 0,
      ),
      bodyRow(
        "饮食",
        c.entryCount ? `${c.entryCount} 条` : "未记录",
        c.entryCount ? `合计 ${bodyFmtKcal(c.intake)} kcal` : "",
        c.entryCount === 0,
      ),
    ].join("");
  }
}

/* =========================================================
   食物单位与营养计算
========================================================= */

function bodyGetFoodById(id) {
  return bodyFoods.find((food) => String(food.id) === String(id)) || null;
}

function bodyFoodUnitOptions(food) {
  if (!food) return [];
  const options = [];

  if (food.base_type === "100g") {
    options.push({ value: "g", label: "克" });
    if (food.serving_size != null && food.serving_unit === "g") {
      options.push({
        value: "serving",
        label: food.serving_label || "份",
      });
    }
  } else if (food.base_type === "100ml") {
    options.push({ value: "ml", label: "毫升" });
    if (food.serving_size != null && food.serving_unit === "ml") {
      options.push({
        value: "serving",
        label: food.serving_label || "份",
      });
    }
  } else {
    options.push({ value: "serving", label: food.serving_label || "份" });
    if (food.serving_size != null && food.serving_unit === "g") {
      options.push({ value: "g", label: "克" });
    }
    if (food.serving_size != null && food.serving_unit === "ml") {
      options.push({ value: "ml", label: "毫升" });
    }
  }

  return options;
}

function bodyComputeEntryNutrition(food, amount, unit) {
  const value = bodyNum(amount);
  if (!food || value == null || value <= 0) return null;

  let factor = null;

  if (food.base_type === "100g") {
    if (unit === "g") {
      factor = value / 100;
    } else if (unit === "serving") {
      if (!food.serving_size || food.serving_unit !== "g") return null;
      factor = (value * bodyNum(food.serving_size)) / 100;
    }
  } else if (food.base_type === "100ml") {
    if (unit === "ml") {
      factor = value / 100;
    } else if (unit === "serving") {
      if (!food.serving_size || food.serving_unit !== "ml") return null;
      factor = (value * bodyNum(food.serving_size)) / 100;
    }
  } else if (food.base_type === "serving") {
    if (unit === "serving") {
      factor = value;
    } else if (unit === "g" && food.serving_unit === "g" && food.serving_size) {
      factor = value / bodyNum(food.serving_size);
    } else if (
      unit === "ml" &&
      food.serving_unit === "ml" &&
      food.serving_size
    ) {
      factor = value / bodyNum(food.serving_size);
    }
  }

  if (factor == null || !Number.isFinite(factor)) return null;

  return {
    factor,
    calories: (bodyNum(food.calories) ?? 0) * factor,
    protein_g: (bodyNum(food.protein_g) ?? 0) * factor,
    fat_g: (bodyNum(food.fat_g) ?? 0) * factor,
    carbs_g: (bodyNum(food.carbs_g) ?? 0) * factor,
  };
}

/* =========================================================
   渲染：饮食
========================================================= */

function bodyRenderFoodSelect() {
  const select = document.getElementById("entryFood");
  if (!select) return;

  const previous = select.value;
  const keyword = (document.getElementById("entryFoodSearch")?.value || "")
    .trim()
    .toLowerCase();
  const activeFoods = bodyFoods.filter((food) => {
    if (food.is_active === false) return false;
    if (!keyword) return true;
    const hay = `${food.name || ""} ${food.serving_label || ""} ${food.note || ""}`.toLowerCase();
    return hay.includes(keyword);
  });

  if (!activeFoods.length) {
    select.innerHTML = '<option value="">没有匹配的食物</option>';
    bodyOnEntryFoodChange();
    return;
  }

  select.innerHTML = activeFoods
    .map(
      (food) =>
        `<option value="${bodyEscape(food.id)}">${bodyEscape(
          food.name,
        )}（${bodyEscape(bodyBaseLabel(food))}）</option>`,
    )
    .join("");

  if (previous && activeFoods.some((food) => String(food.id) === previous)) {
    select.value = previous;
  } else {
    select.value = String(activeFoods[0].id);
  }

  bodyOnEntryFoodChange();
}

function bodyOnFoodSearch() {
  bodyRenderFoodSelect();
}

function bodyOnEntryFoodSelected() {
  bodyOnEntryFoodChange();

  // 选完食物后把数量重置为 1，方便直接填写实际份数。
  const amountInput = document.getElementById("entryAmount");
  if (amountInput) amountInput.value = "1";
  bodyUpdateEntryPreview();
}

function bodyOnEntryFoodChange() {
  const foodSelect = document.getElementById("entryFood");
  const unitSelect = document.getElementById("entryUnit");
  const amountInput = document.getElementById("entryAmount");
  if (!foodSelect || !unitSelect) return;

  const food = bodyGetFoodById(foodSelect.value);
  const options = bodyFoodUnitOptions(food);
  const previousUnit = unitSelect.value;

  unitSelect.innerHTML = options.length
    ? options
        .map(
          (option) =>
            `<option value="${option.value}">${bodyEscape(
              option.label,
            )}</option>`,
        )
        .join("")
    : '<option value="">—</option>';

  if (previousUnit && options.some((o) => o.value === previousUnit)) {
    unitSelect.value = previousUnit;
  }

  if (amountInput) {
    const nextUnit = unitSelect.value;
    const defaultAmount = food?.base_type === "serving" ? 1 : 100;
    if (!amountInput.value || Number(amountInput.value) <= 0) {
      amountInput.value = String(defaultAmount);
    } else if (nextUnit && previousUnit && nextUnit !== previousUnit) {
      // 克/毫升 ↔ 份 切换时给出合理的默认值
      amountInput.value = nextUnit === "serving" ? "1" : "100";
    }
  }

  const hint = document.getElementById("entryHint");
  if (hint) {
    if (!food) {
      hint.textContent = "";
    } else if (food.serving_size != null && food.serving_unit) {
      hint.textContent = `份量参考：1 ${
        food.serving_label || "份"
      } = ${bodyFmt(food.serving_size, 1)} ${
        food.serving_unit === "g" ? "克" : "毫升"
      }`;
    } else {
      hint.textContent = "该食物没有份量定义，只能按克 / 毫升或基础份记录。";
    }
  }

  const noteBox = document.getElementById("entryFoodNote");
  if (noteBox) {
    const note = (food?.note || "").trim();
    noteBox.textContent = note ? `备注：${note}` : "";
  }

  bodyUpdateEntryPreview();
}

function bodyUpdateEntryPreview() {
  const box = document.getElementById("entryPreview");
  if (!box) return;

  const food = bodyGetFoodById(document.getElementById("entryFood")?.value);
  const amount = document.getElementById("entryAmount")?.value;
  const unit = document.getElementById("entryUnit")?.value;

  if (!food) {
    box.textContent = "请先在食物库新建食物。";
    return;
  }

  const nutrition = bodyComputeEntryNutrition(food, amount, unit);
  if (!nutrition) {
    box.textContent = "当前数量 / 单位无法换算，请检查份量定义。";
    return;
  }

  box.textContent = `${bodyFmt(amount, 1)} ${bodyUnitLabel(
    unit,
  )} ≈ ${bodyFmtKcal(nutrition.calories)} kcal · 蛋白质 ${bodyFmt(
    nutrition.protein_g,
    1,
  )} g · 脂肪 ${bodyFmt(nutrition.fat_g, 1)} g · 碳水 ${bodyFmt(
    nutrition.carbs_g,
    1,
  )} g`;
}

function bodyRenderDiet() {
  const dateLabel = document.getElementById("dietDateLabel");
  if (dateLabel) {
    dateLabel.textContent = `正在记录：${bodyDateLabel(bodySelectedDate)}`;
  }

  bodyRenderFoodSelect();
  bodyRenderDietEntries();
  bodyRenderDietRecent();
}

function bodyRenderDietEntries() {
  const box = document.getElementById("dietEntries");
  const totalsBox = document.getElementById("dietTotals");
  if (!box) return;

  if (!bodyDay.entries.length) {
    box.innerHTML = '<div class="body-empty">当天还没有饮食记录。</div>';
    if (totalsBox) totalsBox.textContent = "";
    return;
  }

  const groups = {};
  BODY_MEAL_OPTIONS.forEach((meal) => {
    groups[meal.key] = [];
  });
  bodyDay.entries.forEach((entry) => {
    if (!groups[entry.meal]) groups[entry.meal] = [];
    groups[entry.meal].push(entry);
  });

  box.innerHTML = BODY_MEAL_OPTIONS.map((meal) => {
    const list = groups[meal.key] || [];
    if (!list.length) return "";
    return `
      <div class="body-meal">
        <div class="body-meal-title">${meal.label}</div>
        ${list.map(bodyRenderEntry).join("")}
      </div>
    `;
  }).join("");

  const c = bodyComputeDay();
  if (totalsBox) {
    totalsBox.innerHTML = `合计：${bodyFmtKcal(c.intake)} kcal · 蛋白质 ${bodyFmt(
      c.protein,
      1,
    )} g · 脂肪 ${bodyFmt(c.fat, 1)} g · 碳水 ${bodyFmt(c.carbs, 1)} g`;
  }
}

function bodyRenderEntry(entry) {
  const id = bodyEscape(entry.id);
  const name = bodyEscape(entry.food_name || "未命名食物");
  const amount = `${bodyFmt(entry.amount, 1)} ${bodyUnitLabel(
    entry.amount_unit,
  )}`;
  const note = entry.note
    ? `<div class="body-entry-sub">备注：${bodyEscape(entry.note)}</div>`
    : "";

  return `
    <div class="body-entry">
      <div class="body-entry-info">
        <div class="body-entry-name">${name}</div>
        <div class="body-entry-sub">${amount} · 蛋白质 ${bodyFmt(
          entry.protein_g,
          1,
        )} g · 脂肪 ${bodyFmt(entry.fat_g, 1)} g · 碳水 ${bodyFmt(
          entry.carbs_g,
          1,
        )} g</div>
        ${note}
      </div>
      <div class="body-entry-kcal">
        ${bodyFmtKcal(entry.calories)} kcal
        <div>
          <button type="button" class="mini-btn" onclick="bodyDeleteFoodEntry('${id}')">删除</button>
        </div>
      </div>
    </div>
  `;
}

function bodyRenderDietRecent() {
  const box = document.getElementById("dietRecent");
  if (!box) return;

  const today = bodyTodayString();
  const totals = {};

  bodyRecentEntries.forEach((entry) => {
    const key = entry.record_date;
    if (!totals[key]) {
      totals[key] = { calories: 0, protein: 0, fat: 0, carbs: 0, count: 0 };
    }
    totals[key].calories += bodyNum(entry.calories) ?? 0;
    totals[key].protein += bodyNum(entry.protein_g) ?? 0;
    totals[key].fat += bodyNum(entry.fat_g) ?? 0;
    totals[key].carbs += bodyNum(entry.carbs_g) ?? 0;
    totals[key].count += 1;
  });

  const rows = [];
  for (let i = 0; i < BODY_RETENTION_DAYS; i += 1) {
    const date = bodyDateAdd(today, -i);
    const item = totals[date];
    const active = date === bodySelectedDate ? " is-active" : "";
    const meta = item
      ? `${bodyFmtKcal(item.calories)} kcal`
      : "无记录";
    const sub = item
      ? `蛋白质 ${bodyFmt(item.protein, 1)} g · 脂肪 ${bodyFmt(
          item.fat,
          1,
        )} g · 碳水 ${bodyFmt(item.carbs, 1)} g`
      : "";
    rows.push(`
      <button type="button" class="body-recent-item${active}" onclick="bodyPickDate('${date}')">
        <span class="body-recent-date">${bodyShortDate(date)}${
          date === today ? " · 今天" : ""
        }</span>
        <span class="body-recent-meta">${meta}${
          sub ? `<br>${sub}` : ""
        }</span>
      </button>
    `);
  }

  box.innerHTML = rows.join("");
}

/* =========================================================
   饮食操作
========================================================= */

function bodySyncQuickCaloriesHint() {
  const unit = document.getElementById("quickCaloriesUnit")?.value || "kcal";
  const raw = bodyNum(document.getElementById("quickCalories")?.value);
  const hint = document.getElementById("quickCaloriesHint");
  if (!hint) return;
  if (raw == null) { hint.textContent = ""; return; }
  if (unit === "kj") {
    hint.textContent = `≈ ${bodyFmt(raw / 4.184, 1)} kcal（保存时按 kcal 存储）`;
  } else {
    hint.textContent = raw > 0 ? `≈ ${bodyFmt(raw * 4.184, 1)} kJ` : "";
  }
}

async function bodyAddQuickEntry() {
  const meal = document.getElementById("quickMeal")?.value || "snack";
  const name = (document.getElementById("quickName")?.value || "").trim() || "快速记录";
  const caloriesRaw = bodyNum(document.getElementById("quickCalories")?.value);
  const caloriesUnit = document.getElementById("quickCaloriesUnit")?.value || "kcal";
  const calories =
    caloriesRaw == null
      ? null
      : caloriesUnit === "kj"
        ? caloriesRaw / 4.184
        : caloriesRaw;
  const protein = bodyNum(document.getElementById("quickProtein")?.value);
  const fat = bodyNum(document.getElementById("quickFat")?.value);
  const carbs = bodyNum(document.getElementById("quickCarbs")?.value);

  if ([calories, protein, fat, carbs].some((v) => v != null && v < 0)) {
    alert("营养值不能小于 0。");
    return;
  }

  // 允许只填部分字段，未填按 0
  const cal = calories ?? 0;
  const p = protein ?? 0;
  const f = fat ?? 0;
  const c = carbs ?? 0;

  const payload = {
    record_date: bodySelectedDate,
    meal,
    food_id: null,
    food_name: name,
    base_type: "serving",
    base_calories: cal,
    base_protein_g: p,
    base_fat_g: f,
    base_carbs_g: c,
    serving_size_snapshot: null,
    serving_unit_snapshot: null,
    amount: 1,
    amount_unit: "serving",
    calories: cal,
    protein_g: p,
    fat_g: f,
    carbs_g: c,
  };

  try {
    await supabaseRequest("food_entries", { method: "POST", body: payload });
    ["quickName","quickCalories","quickProtein","quickFat","quickCarbs"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    const quickUnit = document.getElementById("quickCaloriesUnit");
    if (quickUnit) quickUnit.value = "kcal";
    bodySyncQuickCaloriesHint();
    bodySetStatus("快速记录已添加。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("快速记录失败：", error);
    alert("添加失败：" + (error?.message || String(error)));
  }
}

async function bodyAddFoodEntry() {
  const food = bodyGetFoodById(document.getElementById("entryFood")?.value);
  const meal = document.getElementById("entryMeal")?.value;
  const amount = document.getElementById("entryAmount")?.value;
  const unit = document.getElementById("entryUnit")?.value;

  if (!food) {
    alert("请先在食物库新建并选择食物。");
    return;
  }
  if (!["breakfast", "lunch", "dinner", "snack"].includes(meal)) {
    alert("请选择餐次。");
    return;
  }

  const nutrition = bodyComputeEntryNutrition(food, amount, unit);
  if (!nutrition) {
    alert("当前数量 / 单位无法换算，请检查食物的份量定义。");
    return;
  }

  const body = {
    record_date: bodySelectedDate,
    meal,
    food_id: food.id,
    food_name: food.name,
    base_type: food.base_type,
    base_calories: bodyNum(food.calories) ?? 0,
    base_protein_g: bodyNum(food.protein_g) ?? 0,
    base_fat_g: bodyNum(food.fat_g) ?? 0,
    base_carbs_g: bodyNum(food.carbs_g) ?? 0,
    serving_size_snapshot: bodyNum(food.serving_size),
    serving_unit_snapshot: food.serving_unit || null,
    amount: bodyNum(amount),
    amount_unit: unit,
    calories: nutrition.calories,
    protein_g: nutrition.protein_g,
    fat_g: nutrition.fat_g,
    carbs_g: nutrition.carbs_g,
  };

  try {
    await supabaseRequest("food_entries", { method: "POST", body });
    try {
      await supabaseRequest(`foods?id=eq.${encodeURIComponent(food.id)}`, {
        method: "PATCH",
        body: { last_used_at: bodyNowIso(), updated_at: bodyNowIso() },
        prefer: "return=minimal",
      });
    } catch (error) {
      console.warn("更新食物最近使用时间失败（不影响记录）：", error);
    }
    try {
      await bodyEnsureEnergySnapshot(bodySelectedDate, bodyDay.weight);
    } catch (error) {
      console.warn("保存当天 BMR 快照失败（不影响记录）：", error);
    }
    bodySetStatus("已添加饮食记录。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("添加饮食失败：", error);
    alert("添加饮食失败：\n" + (error?.message || String(error)));
  }
}

async function bodyDeleteFoodEntry(entryId) {
  if (!entryId) return;
  if (!confirm("确定删除这条饮食记录吗？")) return;
  try {
    await supabaseRequest(`food_entries?id=eq.${encodeURIComponent(entryId)}`, {
      method: "DELETE",
      prefer: "return=minimal",
    });
    bodySetStatus("已删除饮食记录。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("删除饮食失败：", error);
    alert("删除失败：" + (error?.message || String(error)));
  }
}

let bodyCleanupDate = "";

async function bodyAutoCleanupOldEntries() {
  const today = bodyTodayString();
  if (bodyCleanupDate === today) return;

  const cutoff = bodyDateAdd(today, -(BODY_RETENTION_DAYS - 1));
  try {
    await supabaseRequest(`food_entries?record_date=lt.${cutoff}`, {
      method: "DELETE",
      prefer: "return=minimal",
    });
    bodyCleanupDate = today;
  } catch (error) {
    console.warn("自动清理过期饮食记录失败（不影响使用）：", error);
  }
}

/* =========================================================
   食物库
========================================================= */

function bodyOnFoodBaseTypeChange() {
  const base = document.getElementById("foodBaseType")?.value;
  const unitSelect = document.getElementById("foodServingUnit");
  if (!unitSelect) return;

  if (base === "100g") {
    unitSelect.innerHTML =
      '<option value="">未定义</option><option value="g">克</option>';
  } else if (base === "100ml") {
    unitSelect.innerHTML =
      '<option value="">未定义</option><option value="ml">毫升</option>';
  } else {
    unitSelect.innerHTML =
      '<option value="">未定义</option><option value="g">克</option><option value="ml">毫升</option>';
  }
}

function bodyResetFoodForm() {
  bodyEditingFoodId = null;
  const fields = {
    foodId: "",
    foodName: "",
    foodServingLabel: "",
    foodServingSize: "",
    foodNote: "",
    foodCalories: "0",
    foodProtein: "0",
    foodFat: "0",
    foodCarbs: "0",
  };
  Object.entries(fields).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element) element.value = value;
  });
  const base = document.getElementById("foodBaseType");
  if (base) base.value = "100g";
  bodyOnFoodBaseTypeChange();
  const unit = document.getElementById("foodServingUnit");
  if (unit) unit.value = "";
}

let bodyEditingFoodId = null;

function bodyEditFood(foodId) {
  const food = bodyGetFoodById(foodId);
  if (!food) return;
  bodyEditingFoodId = food.id;

  const set = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.value = value ?? "";
  };

  set("foodId", food.id);
  set("foodName", food.name);
  set("foodBaseType", food.base_type || "100g");
  bodyOnFoodBaseTypeChange();
  set("foodServingLabel", food.serving_label);
  set("foodServingSize", food.serving_size);
  set("foodServingUnit", food.serving_unit);
  set("foodCalories", food.calories ?? 0);
  set("foodProtein", food.protein_g ?? 0);
  set("foodFat", food.fat_g ?? 0);
  set("foodCarbs", food.carbs_g ?? 0);
  set("foodNote", food.note);

  const details = document.getElementById("foodEditorDetails");
  if (details) details.open = true;
  document
    .getElementById("foodEditorDetails")
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function bodySaveFood() {
  const name = (document.getElementById("foodName")?.value || "").trim();
  const baseType = document.getElementById("foodBaseType")?.value || "100g";
  const servingLabel = (
    document.getElementById("foodServingLabel")?.value || ""
  ).trim();
  const servingSize = bodyNumOrNull(
    document.getElementById("foodServingSize")?.value,
  );
  const servingUnit = document.getElementById("foodServingUnit")?.value || null;
  const note = (document.getElementById("foodNote")?.value || "").trim();

  if (!name) {
    alert("请填写食物名称。");
    return;
  }

  const calories = bodyNum(document.getElementById("foodCalories")?.value);
  const protein = bodyNum(document.getElementById("foodProtein")?.value);
  const fat = bodyNum(document.getElementById("foodFat")?.value);
  const carbs = bodyNum(document.getElementById("foodCarbs")?.value);

  if ([calories, protein, fat, carbs].some((value) => value != null && value < 0)) {
    alert("营养值不能小于 0。");
    return;
  }

  if (baseType === "serving" && (!servingSize || !servingUnit)) {
    alert("“每 1 份”需要填写份量大小和份量单位。");
    return;
  }

  if (baseType === "100g" && servingUnit && servingUnit !== "g") {
    alert("每 100 克的食物，份量单位只能是克。");
    return;
  }

  if (baseType === "100ml" && servingUnit && servingUnit !== "ml") {
    alert("每 100 毫升的食物，份量单位只能是毫升。");
    return;
  }

  const payload = {
    name,
    base_type: baseType,
    serving_label: servingLabel || null,
    serving_size: servingSize,
    serving_unit: servingUnit,
    calories: calories ?? 0,
    protein_g: protein ?? 0,
    fat_g: fat ?? 0,
    carbs_g: carbs ?? 0,
    note: note || null,
    updated_at: bodyNowIso(),
  };

  try {
    if (bodyEditingFoodId) {
      await supabaseRequest(
        `foods?id=eq.${encodeURIComponent(bodyEditingFoodId)}`,
        { method: "PATCH", body: payload, prefer: "return=minimal" },
      );
      bodySetStatus("食物已更新。", "ok");
    } else {
      await supabaseRequest("foods", {
        method: "POST",
        body: { ...payload, is_active: true },
      });
      bodySetStatus("食物已创建。", "ok");
    }
    bodyResetFoodForm();
    await bodyReloadBaseAndDay();
  } catch (error) {
    console.error("保存食物失败：", error);
    alert("保存食物失败：\n" + (error?.message || String(error)));
  }
}

async function bodyArchiveFood(foodId, archive) {
  if (!foodId) return;
  try {
    await supabaseRequest(`foods?id=eq.${encodeURIComponent(foodId)}`, {
      method: "PATCH",
      body: archive
        ? { is_active: false, archived_at: bodyNowIso(), updated_at: bodyNowIso() }
        : { is_active: true, archived_at: null, updated_at: bodyNowIso() },
      prefer: "return=minimal",
    });
    bodySetStatus(archive ? "食物已归档。" : "食物已恢复。", "ok");
    await bodyReloadBaseAndDay();
  } catch (error) {
    console.error("更新食物状态失败：", error);
    alert("操作失败：" + (error?.message || String(error)));
  }
}

function bodyRenderFoodList() {
  const box = document.getElementById("foodList");
  if (!box) return;

  if (!bodyFoods.length) {
    box.innerHTML = '<div class="body-empty">食物库还是空的，先在上方新建一个食物。</div>';
    return;
  }

  const sorted = [...bodyFoods].sort((a, b) => {
    const activeDiff = Number(b.is_active !== false) - Number(a.is_active !== false);
    if (activeDiff !== 0) return activeDiff;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });

  box.innerHTML = sorted
    .map((food) => {
      const active = food.is_active !== false;
      const id = bodyEscape(food.id);
      const serving =
        food.serving_size != null && food.serving_unit
          ? ` · 1 ${food.serving_label || "份"} = ${bodyFmt(
              food.serving_size,
              1,
            )} ${food.serving_unit === "g" ? "克" : "毫升"}`
          : "";
      return `
        <div class="body-food-item${active ? "" : " is-archived"}">
          <div class="body-food-head">
            <div>
              <div class="body-food-name">
                ${bodyEscape(food.name)}
                ${active ? "" : '<span class="body-badge">已归档</span>'}
              </div>
              <div class="body-food-meta">
                ${bodyEscape(bodyBaseLabel(food))} · 热量 ${bodyFmt(
                  food.calories,
                  1,
                )} kcal · 蛋白质 ${bodyFmt(food.protein_g, 1)} g · 脂肪 ${bodyFmt(
                  food.fat_g,
                  1,
                )} g · 碳水 ${bodyFmt(food.carbs_g, 1)} g${serving}
              </div>
              ${
                food.note
                  ? `<div class="body-food-meta">备注：${bodyEscape(food.note)}</div>`
                  : ""
              }
            </div>
          </div>
          <div class="body-food-actions">
            <button type="button" class="mini-btn" onclick="bodyEditFood('${id}')">编辑</button>
            <button type="button" class="mini-btn" onclick="bodyArchiveFood('${id}', ${
              active ? "true" : "false"
            })">${active ? "归档" : "恢复"}</button>
          </div>
        </div>
      `;
    })
    .join("");
}

/* =========================================================
   步数 / 跑步
========================================================= */

async function bodyEnsureEnergySnapshot(dateString, weightKg) {
  const bmr = bodyComputeBmr(weightKg, bodyProfile, dateString);
  const rows = await supabaseRequest(
    `daily_energy?select=*&record_date=eq.${dateString}&limit=1`,
  );
  const existing = Array.isArray(rows) && rows.length ? rows[0] : null;

  if (existing) {
    if (existing.bmr_kcal_snapshot == null && bmr != null) {
      await supabaseRequest(
        `daily_energy?record_date=eq.${dateString}`,
        {
          method: "PATCH",
          body: {
            bmr_kcal_snapshot: bmr,
            weight_kg_snapshot:
              bodyNum(existing.weight_kg_snapshot) ?? weightKg ?? null,
            updated_at: bodyNowIso(),
          },
          prefer: "return=minimal",
        },
      );
      return { ...existing, bmr_kcal_snapshot: bmr };
    }
    return existing;
  }

  const payload = {
    record_date: dateString,
    weight_kg_snapshot: weightKg ?? null,
    bmr_kcal_snapshot: bmr ?? null,
  };
  const created = await supabaseRequest("daily_energy", {
    method: "POST",
    body: payload,
  });
  return Array.isArray(created) && created.length ? created[0] : payload;
}

async function bodySaveSteps() {
  const raw = document.getElementById("stepsInput")?.value;
  if (raw === "" || raw == null) {
    alert("请填写当天总步数。");
    return;
  }
  const steps = bodyIntOrNull(raw);
  if (steps == null || steps < 0) {
    alert("步数必须是不小于 0 的整数。");
    return;
  }

  const existingSteps = bodyDay.steps;
  const weight = bodyDay.weight ?? bodyNum(existingSteps?.weight_kg_snapshot);
  const walkStride = BODY_WALK_STRIDE_CM;
  const walkCoef = BODY_WALK_KCAL_PER_KG_KM;

  try {
    await supabaseRequest("daily_steps?on_conflict=record_date", {
      method: "POST",
      body: {
        record_date: bodySelectedDate,
        steps,
        weight_kg_snapshot: weight,
        walk_stride_cm_snapshot: walkStride,
        walk_kcal_per_kg_km_snapshot: walkCoef,
        updated_at: bodyNowIso(),
      },
      prefer: "return=representation,resolution=merge-duplicates",
    });
    await bodyEnsureEnergySnapshot(bodySelectedDate, weight);
    bodySetStatus("步数已保存。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("保存步数失败：", error);
    alert("保存步数失败：\n" + (error?.message || String(error)));
  }
}

async function bodyAutoCalcRunSteps() {
  const hint = document.getElementById("runStepsHint");
  const duration = bodyNum(document.getElementById("runDuration")?.value);
  const cadence = bodyNum(document.getElementById("runCadence")?.value);

  if (duration != null && duration > 0 && cadence != null && cadence > 0) {
    const steps = Math.round(duration * cadence);
    const input = document.getElementById("runSteps");
    if (input) input.value = String(steps);
    if (hint) {
      hint.textContent = `已按 步频 × 时长 估算：${bodyFmt(steps, 0)} 步（可手动修改）。`;
    }
    return;
  }

  if (hint) {
    hint.textContent = "跑步步数可留空；填写“时长 + 步频”会自动估算。";
  }
}

async function bodySaveRun() {
  const distance = bodyNum(document.getElementById("runDistance")?.value);
  const calories = bodyNum(document.getElementById("runCalories")?.value);
  const duration = bodyNum(document.getElementById("runDuration")?.value);
  const cadence = bodyNum(document.getElementById("runCadence")?.value);
  let steps = bodyIntOrNull(document.getElementById("runSteps")?.value);

  if (distance == null || distance <= 0) {
    alert("请填写大于 0 的跑步距离。");
    return;
  }
  if (calories == null || calories < 0) {
    alert("请填写不小于 0 的消耗卡路里。");
    return;
  }
  if (duration != null && duration < 0) {
    alert("跑步时长不能小于 0。");
    return;
  }
  if (steps != null && steps < 0) {
    alert("跑步步数不能小于 0。");
    return;
  }

  // 步数留空时，如果填了时长和步频，自动估算。
  if (steps == null && duration != null && duration > 0 && cadence != null && cadence > 0) {
    steps = Math.round(duration * cadence);
  }

  const payload = {
    record_date: bodySelectedDate,
    distance_km: distance,
    steps: steps,
    calories_kcal: calories,
    duration_min: duration,
    updated_at: bodyNowIso(),
  };

  try {
    await bodyPersistRun(payload);
    bodySetStatus(
      steps == null
        ? "跑步记录已保存（未填步数，步行消耗可能略偏高）。"
        : "跑步记录已保存。",
      "ok",
    );
    await bodyAfterRunSaved();
  } catch (error) {
    console.error("保存跑步失败：", error);
    const message = String(error?.message || error);

    // 时长列还没有执行 SQL 时，先按旧字段保存，避免整个跑步记录无法录入。
    if (
      message.includes("duration_min") &&
      /column|PGRST204/i.test(message)
    ) {
      const fallback = { ...payload };
      delete fallback.duration_min;
      try {
        await bodyPersistRun(fallback);
        alert(
          "数据库还没有 run_records.duration_min 字段，本次已先保存距离 / 步数 / 卡路里。\n请执行 docs/sql-v5-run-duration.sql 后，重新编辑保存即可补上时长。",
        );
        await bodyAfterRunSaved();
        return;
      } catch (innerError) {
        alert("保存跑步失败：\n" + String(innerError?.message || innerError));
        return;
      }
    }

    if (message.includes("steps") && /column|PGRST204/i.test(message)) {
      alert(
        "保存失败：数据库还没有 run_records.steps 字段。\n请先在 Supabase SQL Editor 执行 docs/sql-v5-run-steps.sql。",
      );
    } else {
      alert("保存跑步失败：\n" + message);
    }
  }
}

async function bodyPersistRun(payload) {
  if (bodyEditingRunId) {
    await supabaseRequest(
      `run_records?id=eq.${encodeURIComponent(bodyEditingRunId)}`,
      { method: "PATCH", body: payload, prefer: "return=minimal" },
    );
    return;
  }
  await supabaseRequest("run_records", { method: "POST", body: payload });
}

async function bodyAfterRunSaved() {
  try {
    await bodyEnsureEnergySnapshot(bodySelectedDate, bodyDay.weight);
  } catch (error) {
    console.warn("保存当天 BMR 快照失败（不影响记录）：", error);
  }
  bodyResetRunForm();
  await bodyReloadDay();
}

function bodyResetRunForm() {
  bodyEditingRunId = null;
  ["runDistance", "runCalories", "runDuration", "runCadence", "runSteps"].forEach(
    (id) => {
      const element = document.getElementById(id);
      if (element) element.value = "";
    },
  );
  const hint = document.getElementById("runStepsHint");
  if (hint) hint.textContent = "";
  const button = document.getElementById("saveRunButton");
  if (button) button.textContent = "保存跑步";
  const cancel = document.getElementById("cancelRunEditButton");
  if (cancel) cancel.classList.add("hidden");
}

function bodyEditRun(runId) {
  const run = bodyDay.runs.find((item) => String(item.id) === String(runId));
  if (!run) return;

  bodyEditingRunId = run.id;
  const set = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.value = value ?? "";
  };
  set("runDistance", run.distance_km);
  set("runCalories", run.calories_kcal);
  set("runDuration", run.duration_min);
  set("runCadence", "");
  set("runSteps", run.steps);
  bodyAutoCalcRunSteps();

  const button = document.getElementById("saveRunButton");
  if (button) button.textContent = "保存修改";
  const cancel = document.getElementById("cancelRunEditButton");
  if (cancel) cancel.classList.remove("hidden");
  document
    .getElementById("runDistance")
    ?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function bodyDeleteRun(runId) {
  if (!runId) return;
  if (!confirm("确定删除这条跑步记录吗？删除后步行消耗会自动重算。")) return;
  try {
    await supabaseRequest(`run_records?id=eq.${encodeURIComponent(runId)}`, {
      method: "DELETE",
      prefer: "return=minimal",
    });
    bodySetStatus("跑步记录已删除。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("删除跑步失败：", error);
    alert("删除失败：" + (error?.message || String(error)));
  }
}

function bodyRenderActivity() {
  const stepsInput = document.getElementById("stepsInput");
  if (stepsInput) {
    stepsInput.value =
      bodyDay.steps?.steps != null ? String(bodyDay.steps.steps) : "";
  }

  const c = bodyComputeDay();

  const hint = document.getElementById("stepsHint");
  if (hint) {
    if (bodyDay.steps) {
      const missing = c.runMissingSteps
        ? ` · ${c.runMissingSteps} 条跑步未填步数（步行消耗可能略偏高）`
        : "";
      hint.textContent = `已保存 ${c.totalSteps} 步 · 跑步扣除 ${c.runSteps} 步 · 步行 ${c.walkingSteps} 步 · 体重 ${bodyFmt(
        c.walkWeight,
        1,
      )} kg${missing}`;
    } else {
      hint.textContent = "尚未保存当天步数。保存时会记录当时的体重快照。";
    }
  }

  bodyRenderRunList();

  const summary = document.getElementById("activitySummary");
  if (summary) {
    summary.innerHTML = [
      bodyRow(
        "全天步数",
        c.totalSteps != null ? `${c.totalSteps} 步` : "未记录",
        "",
        c.totalSteps == null,
      ),
      bodyRow(
        "跑步步数",
        `${c.runSteps} 步`,
        c.runMissingSteps
          ? `${c.runMissingSteps} 条跑步未填步数，步行消耗可能略偏高`
          : "用于从全天步数中扣除",
        c.runMissingSteps > 0,
      ),
      bodyRow(
        "步行步数",
        c.walkingSteps != null ? `${c.walkingSteps} 步` : "—",
        "",
        c.walkingSteps == null,
      ),
      bodyRow(
        "步行距离",
        c.walkKm != null ? `${bodyFmt(c.walkKm, 2)} km` : "—",
        "",
        c.walkKm == null,
      ),
      bodyRow(
        "步行净消耗",
        c.walkKcal != null ? `${bodyFmtKcal(c.walkKcal)} kcal` : "—",
        c.walkKcal != null ? bodyEscape(bodyWalkDetail(c)) : "",
        c.walkKcal == null,
      ),
      bodyRow("跑步净消耗", `${bodyFmtKcal(c.runKcal)} kcal`, `${c.runCount} 条`),
      bodyRow(
        "活动净消耗合计",
        `${bodyFmtKcal((c.walkKcal ?? 0) + c.runKcal)} kcal`,
        "不含 BMR",
      ),
    ].join("");
  }
}

function bodyRenderRunList() {
  const box = document.getElementById("runList");
  if (!box) return;

  if (!bodyDay.runs.length) {
    box.innerHTML = '<div class="body-empty">当天还没有跑步记录。</div>';
    return;
  }

  box.innerHTML = bodyDay.runs
    .map((run) => {
      const id = bodyEscape(run.id);
      const distance =
        run.distance_km != null
          ? `${bodyFmt(run.distance_km, 2)} km`
          : "距离未记录";
      const steps =
        run.steps != null ? `${bodyFmt(run.steps, 0)} 步` : "步数未记录";
      const kcal =
        run.calories_kcal != null
          ? `${bodyFmtKcal(run.calories_kcal)} kcal`
          : "热量未记录";
      const duration =
        run.duration_min != null
          ? ` · ${bodyFmt(run.duration_min, 1)} 分钟`
          : "";
      return `
        <div class="body-food-item">
          <div class="body-food-head">
            <div>
              <div class="body-food-name">
                🏃 ${distance}
              </div>
              <div class="body-food-meta">
                ${steps} · ${kcal}${duration}
              </div>
            </div>
          </div>
          <div class="body-food-actions">
            <button type="button" class="mini-btn" onclick="bodyEditRun('${id}')">编辑</button>
            <button type="button" class="mini-btn" onclick="bodyDeleteRun('${id}')">删除</button>
          </div>
        </div>
      `;
    })
    .join("");
}

/* =========================================================
   设置
========================================================= */

function bodyFillProfileForm() {
  const profile = bodyProfile || {};
  const set = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.value = value ?? "";
  };

  set("profileHeight", profile.height_cm);
  set("profileSex", profile.sex);
  set("profileBirthYear", profile.birth_year);

  set("targetCalories", profile.calorie_target);
  set("targetProtein", profile.protein_target_g);
  set("targetFat", profile.fat_target_g);
  set("targetCarbs", profile.carbs_target_g);
}

function bodyBmrDetail(weightKg, profile, dateString) {
  const weight = bodyNum(weightKg);
  const height = bodyNum(profile?.height_cm);
  const sex = profile?.sex;
  const birthYear = bodyNum(profile?.birth_year);
  if (!weight || !height || !sex || !birthYear) return "";
  const date = bodyParseDate(dateString) || new Date();
  const age = Math.max(0, date.getFullYear() - birthYear);
  const sexTerm = sex === "male" ? 5 : -161;
  const base = 10 * weight + 6.25 * height - 5 * age + sexTerm;
  const sexText = sex === "male" ? "+ 5" : "− 161";
  return `10×${bodyFmt(weight, 1)} + 6.25×${bodyFmt(height, 1)} − 5×${age} ${sexText} = ${bodyFmtKcal(base)} kcal`;
}

function bodyWalkDetail(c) {
  if (
    c.walkingSteps == null ||
    c.walkKm == null ||
    c.walkKcal == null ||
    c.walkWeight == null
  ) {
    return "";
  }
  return `${c.walkingSteps}步 × ${bodyFmt(c.walkStride, 0)}cm ÷ 100000 = ${bodyFmt(c.walkKm, 2)}km；${bodyFmt(c.walkKm, 2)} × ${bodyFmt(c.walkWeight, 1)}kg × ${bodyFmt(c.walkCoef, 2)} = ${bodyFmtKcal(c.walkKcal)} kcal`;
}

function bodyUpdateProfileBmrPreview() {
  const box = document.getElementById("profileBmrPreview");
  if (!box) return;

  const weight = bodyDay.weight;
  const bmr = bodyComputeBmr(weight, bodyProfile, bodySelectedDate);
  if (bmr == null) {
    box.textContent = `BMR 预览：—（需要身高、性别、出生年份和体重；当前可用体重：${
      weight != null ? bodyFmt(weight, 1) + " kg" : "未记录"
    }）`;
    return;
  }
  const detail = bodyBmrDetail(weight, bodyProfile, bodySelectedDate);
  box.textContent = `BMR 预览：约 ${bodyFmtKcal(bmr)} kcal / 天（Mifflin-St Jeor）${
    detail ? `\n${detail}` : ""
  }`;
}

function bodyRenderMetricForm() {
  const m = bodyDay.metric || {};
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ""; };
  set("metricWeight", m.weight_kg ?? "");
  set("metricWaist", m.waist_cm ?? "");
  set("metricHip", m.hip_cm ?? "");
}

async function bodySaveMetrics() {
  const weight = bodyNum(document.getElementById("metricWeight")?.value);
  const waist = bodyNum(document.getElementById("metricWaist")?.value);
  const hip = bodyNum(document.getElementById("metricHip")?.value);

  if (weight == null && waist == null && hip == null) {
    alert("请至少填写一项身体数据。");
    return;
  }
  if (weight != null && weight <= 0) { alert("体重需要大于 0。"); return; }
  if (waist != null && waist <= 0) { alert("腰围需要大于 0。"); return; }
  if (hip != null && hip <= 0) { alert("臀围需要大于 0。"); return; }

  const payload = {
    record_date: bodySelectedDate,
    weight_kg: weight,
    waist_cm: waist,
    hip_cm: hip,
  };

  try {
    const existing = await supabaseRequest(
      `body_metrics?select=id&record_date=eq.${bodySelectedDate}&limit=1`,
    );

    if (Array.isArray(existing) && existing.length) {
      await supabaseRequest(`body_metrics?id=eq.${existing[0].id}`, {
        method: "PATCH",
        body: payload,
      });
    } else {
      await supabaseRequest("body_metrics", {
        method: "POST",
        body: payload,
      });
    }

    bodySetStatus("身体数据已保存。", "ok");
    await bodyReloadDay();
  } catch (error) {
    console.error("保存身体数据失败：", error);
    alert("保存失败：" + (error?.message || String(error)));
  }
}

function bodyRenderSettings() {
  bodyFillProfileForm();
  bodyUpdateProfileBmrPreview();
  bodyRenderMetricForm();

  const box = document.getElementById("planCalorieList");
  if (!box) return;

  if (!bodyPlans.length) {
    box.innerHTML = '<div class="body-empty">还没有训练计划。</div>';
    return;
  }

  box.innerHTML = bodyPlans
    .map((plan) => {
      const id = Number(plan.id);
      const code = bodyEscape(plan.plan_code || "?");
      const name = bodyEscape(plan.name || "未命名计划");
      const inactive =
        plan.is_active === false ? '<span class="body-badge">已停用</span>' : "";
      return `
        <div class="body-plan-item">
          <div class="body-plan-head">${code}｜${name}${inactive}</div>
          <div class="body-plan-grid">
            <label>
              每次净消耗 kcal
              <input id="planKcal_${id}" type="number" step="1" min="0" value="${
                plan.session_calories_kcal ?? ""
              }" placeholder="未配置">
            </label>
          </div>
          <div class="body-plan-actions">
            <button type="button" class="mini-btn" onclick="bodySavePlanCalories(${id})">保存该计划</button>
          </div>
        </div>
      `;
    })
    .join("");
}

async function bodySaveProfile() {
  const height = bodyNumOrNull(document.getElementById("profileHeight")?.value);
  const sex = document.getElementById("profileSex")?.value || null;
  const birthYear = bodyIntOrNull(
    document.getElementById("profileBirthYear")?.value,
  );

  if (height != null && height <= 0) {
    alert("身高需要大于 0。");
    return;
  }
  if (birthYear != null && (birthYear < 1900 || birthYear > 2100)) {
    alert("出生年份需要在 1900 - 2100 之间。");
    return;
  }

  const payload = {
    height_cm: height,
    sex,
    birth_year: birthYear,
    updated_at: bodyNowIso(),
  };

  try {
    await supabaseRequest("user_profile?id=eq.1", {
      method: "PATCH",
      body: payload,
      prefer: "return=minimal",
    });
    bodySetStatus("个人资料已保存。之后的历史仍按各自快照计算。", "ok");
    await bodyReloadBaseAndDay();
  } catch (error) {
    console.error("保存个人资料失败：", error);
    alert("保存失败：" + (error?.message || String(error)));
  }
}

async function bodySaveTargets() {
  const calorieTarget = bodyNumOrNull(
    document.getElementById("targetCalories")?.value,
  );
  const proteinTarget = bodyNumOrNull(
    document.getElementById("targetProtein")?.value,
  );
  const fatTarget = bodyNumOrNull(document.getElementById("targetFat")?.value);
  const carbsTarget = bodyNumOrNull(
    document.getElementById("targetCarbs")?.value,
  );

  if (
    [calorieTarget, proteinTarget, fatTarget, carbsTarget].some(
      (value) => value != null && value < 0,
    )
  ) {
    alert("营养目标不能小于 0。");
    return;
  }

  try {
    await supabaseRequest("user_profile?id=eq.1", {
      method: "PATCH",
      body: {
        calorie_target: calorieTarget,
        protein_target_g: proteinTarget,
        fat_target_g: fatTarget,
        carbs_target_g: carbsTarget,
        updated_at: bodyNowIso(),
      },
      prefer: "return=minimal",
    });
    bodySetStatus("营养目标已保存。", "ok");
    await bodyReloadBaseAndDay();
  } catch (error) {
    console.error("保存营养目标失败：", error);
    alert("保存失败：" + (error?.message || String(error)));
  }
}

async function bodySavePlanCalories(planId) {
  const kcal = bodyNumOrNull(
    document.getElementById(`planKcal_${planId}`)?.value,
  );

  if (kcal != null && kcal < 0) {
    alert("热量不能小于 0。");
    return;
  }

  try {
    await supabaseRequest(`training_plans?id=eq.${encodeURIComponent(planId)}`, {
      method: "PATCH",
      body: {
        session_calories_kcal: kcal,
      },
      prefer: "return=minimal",
    });
    bodySetStatus(
      kcal == null
        ? "该计划已设为未配置热量。"
        : "计划热量已保存，下次完成训练时写入快照。",
      "ok",
    );
    await bodyReloadBaseAndDay();
  } catch (error) {
    console.error("保存计划热量失败：", error);
    alert("保存失败：" + (error?.message || String(error)));
  }
}

/* =========================================================
   Tab 与渲染入口
========================================================= */

function bodyShowTab(tabId, button) {
  ["overviewTab", "dietTab", "activityTab", "settingsTab"].forEach((id) => {
    const section = document.getElementById(id);
    if (section) section.classList.add("hidden");
  });

  const target = document.getElementById(tabId);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".body-tabs .tab").forEach((tab) => {
    tab.classList.remove("active");
  });
  if (button) button.classList.add("active");
}

function bodySwitchToTab(name) {
  const map = {
    overview: { id: "overviewTab", index: 0 },
    diet: { id: "dietTab", index: 1 },
    activity: { id: "activityTab", index: 2 },
    settings: { id: "settingsTab", index: 3 },
  };
  const target = map[name];
  if (!target) return;
  const buttons = document.querySelectorAll(".body-tabs .tab");
  bodyShowTab(target.id, buttons[target.index]);
}

function bodyRenderAll() {
  bodyRenderOverview();
  bodyRenderDiet();
  bodyRenderActivity();
  bodyRenderSettings();
}

/* =========================================================
   初始化
========================================================= */

async function bodyInit() {
  try {
    await bodyLoadBaseData();
    await bodyLoadDay(bodySelectedDate);
    bodyRenderAll();
    bodySetStatus("");
  } catch (error) {
    console.error("身体管理初始化失败：", error);
    bodySetStatus(
      "读取失败：" +
        (error?.message || String(error)) +
        "（请确认已执行第五版第一阶段迁移）",
      "error",
    );
  }
}

document.addEventListener("DOMContentLoaded", function () {
  bodySelectedDate = bodyTodayString();
  bodySyncDateUI();

  const todayBox = document.getElementById("bodyToday");
  if (todayBox) {
    todayBox.textContent = new Date().toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "long",
    });
  }

  bodyInit();
});
