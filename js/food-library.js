/* ================================
   food-library.js
   食物库独立页面：列表 / 编辑
================================ */

let foodLibItems = [];
let foodLibEditingId = null;

function flEscape(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}
function flNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function flFmt(v, digits = 1) {
  const n = flNum(v);
  if (n === null) return "—";
  return Number(n.toFixed(digits)).toString();
}
function flStatus(msg, type = "") {
  const box = document.getElementById("foodStatus");
  if (!box) return;
  if (!msg) {
    box.textContent = "";
    box.className = "status hidden";
    return;
  }
  box.className = "status " + type;
  box.textContent = msg;
}
function flNormalizeUnitName(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (["g", "克", "gram", "grams"].includes(lower)) return "g";
  if (["ml", "毫升", "milliliter", "millilitre"].includes(lower)) return "ml";
  return s;
}
function flUnitLabel(unitName) {
  if (unitName === "g") return "g";
  if (unitName === "ml") return "ml";
  return unitName || "份";
}

function flFoodToSimple(food) {
  // 把现有数据库格式转换成界面显示的：单位 + 分量
  const base = food?.base_type;
  if (base === "100g") {
    return { unitName: "g", amount: 100 };
  }
  if (base === "100ml") {
    return { unitName: "ml", amount: 100 };
  }
  // serving
  const size = flNum(food?.serving_size);
  const su = food?.serving_unit;
  const label = (food?.serving_label || "").trim();
  if (su === "g" || su === "ml") {
    return { unitName: su, amount: size ?? 1 };
  }
  // 自定义单位（个/碗/份...）
  return { unitName: label || "份", amount: size ?? 1 };
}

function flSimpleToDb({ name, unitName, amount, calories, protein, fat, carbs, note }) {
  const unit = flNormalizeUnitName(unitName);
  const amt = flNum(amount);
  const payload = {
    name: String(name || "").trim(),
    calories: flNum(calories) ?? 0,
    protein_g: flNum(protein) ?? 0,
    fat_g: flNum(fat) ?? 0,
    carbs_g: flNum(carbs) ?? 0,
    note: note ? String(note).trim() : null,
  };

  if (unit === "g" && amt === 100) {
    payload.base_type = "100g";
    payload.serving_label = null;
    payload.serving_size = null;
    payload.serving_unit = null;
    return payload;
  }
  if (unit === "ml" && amt === 100) {
    payload.base_type = "100ml";
    payload.serving_label = null;
    payload.serving_size = null;
    payload.serving_unit = null;
    return payload;
  }
  if (unit === "g") {
    payload.base_type = "serving";
    payload.serving_label = null;
    payload.serving_size = amt ?? 1;
    payload.serving_unit = "g";
    return payload;
  }
  if (unit === "ml") {
    payload.base_type = "serving";
    payload.serving_label = null;
    payload.serving_size = amt ?? 1;
    payload.serving_unit = "ml";
    return payload;
  }
  // 自定义单位，如 个/碗（需要 foods_serving_basis_check 允许 serving_unit 为空）
  payload.base_type = "serving";
  payload.serving_label = unit || "份";
  payload.serving_size = amt ?? 1;
  payload.serving_unit = null;
  return payload;
}

async function flLoadFoods() {
  const rows = await supabaseRequest("foods?select=*&order=is_active.desc,name.asc");
  foodLibItems = Array.isArray(rows) ? rows : [];
}

function flRenderList() {
  const box = document.getElementById("foodList");
  if (!box) return;
  if (!foodLibItems.length) {
    box.innerHTML = '<div class="body-empty">还没有食物，先新建一个吧。</div>';
    return;
  }
  box.innerHTML = foodLibItems.map((food) => {
    const simple = flFoodToSimple(food);
    const unit = flUnitLabel(simple.unitName);
    const inactive = food.is_active === false ? '<span class="body-badge">已归档</span>' : "";
    return `
      <div class="body-food-item">
        <div class="body-food-head">
          <div>
            <div class="body-food-name">${flEscape(food.name)} ${inactive}</div>
            <div class="body-food-meta">每 ${flFmt(simple.amount, 1)} ${flEscape(unit)} · ${flFmt(food.calories, 1)} kcal · P ${flFmt(food.protein_g, 1)} / F ${flFmt(food.fat_g, 1)} / C ${flFmt(food.carbs_g, 1)}</div>
          </div>
        </div>
        <div class="body-food-actions">
          <button type="button" class="mini-btn" onclick="flEdit('${flEscape(food.id)}')">编辑</button>
          ${food.is_active !== false ? `<button type="button" class="mini-btn" onclick="flArchive('${flEscape(food.id)}')">归档</button>` : `<button type="button" class="mini-btn" onclick="flRestore('${flEscape(food.id)}')">恢复</button>`}
        </div>
      </div>`;
  }).join("");
}

function flCaloriesToKcal(value, unit) {
  const n = flNum(value);
  if (n == null) return null;
  if (unit === "kj") return n / 4.184;
  return n;
}

function flSyncCaloriesHint() {
  const unit = document.getElementById("foodCaloriesUnit")?.value || "kcal";
  const raw = flNum(document.getElementById("foodCalories")?.value);
  const hint = document.getElementById("foodCaloriesHint");
  if (!hint) return;
  if (raw == null) { hint.textContent = ""; return; }
  if (unit === "kj") {
    hint.textContent = `≈ ${flFmt(raw / 4.184, 1)} kcal（保存时按 kcal 存储）`;
  } else {
    hint.textContent = raw > 0 ? `≈ ${flFmt(raw * 4.184, 1)} kJ` : "";
  }
}

function flResetEditor() {
  foodLibEditingId = null;
  ["foodId","foodName","foodUnitName","foodAmount","foodCalories","foodProtein","foodFat","foodCarbs","foodNote"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (["foodCalories","foodProtein","foodFat","foodCarbs"].includes(id)) el.value = "0";
    else el.value = "";
  });
  const unit = document.getElementById("foodCaloriesUnit");
  if (unit) unit.value = "kcal";
  flSyncCaloriesHint();
  const details = document.getElementById("foodEditorDetails");
  if (details) details.open = false;
}

function flEdit(id) {
  const food = foodLibItems.find((f) => String(f.id) === String(id));
  if (!food) return;
  foodLibEditingId = food.id;
  const simple = flFoodToSimple(food);
  const set = (eid, val) => { const el = document.getElementById(eid); if (el) el.value = val ?? ""; };
  set("foodId", food.id);
  set("foodName", food.name);
  set("foodUnitName", simple.unitName);
  set("foodAmount", simple.amount);
  set("foodCalories", food.calories ?? 0);
  set("foodProtein", food.protein_g ?? 0);
  set("foodFat", food.fat_g ?? 0);
  set("foodCarbs", food.carbs_g ?? 0);
  set("foodNote", food.note || "");
  const unit = document.getElementById("foodCaloriesUnit");
  if (unit) unit.value = "kcal"; // 数据库存储为 kcal
  flSyncCaloriesHint();
  const details = document.getElementById("foodEditorDetails");
  if (details) details.open = true;
  details?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function flSave() {
  const name = (document.getElementById("foodName")?.value || "").trim();
  const unitName = (document.getElementById("foodUnitName")?.value || "").trim();
  const amount = flNum(document.getElementById("foodAmount")?.value);
  const caloriesUnit = document.getElementById("foodCaloriesUnit")?.value || "kcal";
  const caloriesRaw = flNum(document.getElementById("foodCalories")?.value) ?? 0;
  const calories = flCaloriesToKcal(caloriesRaw, caloriesUnit) ?? 0;
  const protein = flNum(document.getElementById("foodProtein")?.value) ?? 0;
  const fat = flNum(document.getElementById("foodFat")?.value) ?? 0;
  const carbs = flNum(document.getElementById("foodCarbs")?.value) ?? 0;
  const note = (document.getElementById("foodNote")?.value || "").trim();

  if (!name) { alert("请填写食物名称。"); return; }
  if (!unitName) { alert("请填写单位（例如 g / ml / 个 / 碗）。"); return; }
  if (amount == null || amount <= 0) { alert("分量需要大于 0。"); return; }
  if ([calories, protein, fat, carbs].some((v) => v < 0)) { alert("营养值不能小于 0。"); return; }

  const payload = flSimpleToDb({ name, unitName, amount, calories, protein, fat, carbs, note });
  payload.updated_at = new Date().toISOString();

  try {
    if (foodLibEditingId) {
      await supabaseRequest(`foods?id=eq.${encodeURIComponent(foodLibEditingId)}`, {
        method: "PATCH", body: payload, prefer: "return=minimal",
      });
      flStatus("食物已更新。", "ok");
    } else {
      payload.is_active = true;
      await supabaseRequest("foods", { method: "POST", body: payload });
      flStatus("食物已保存。", "ok");
    }
    flResetEditor();
    await flLoadFoods();
    flRenderList();
  } catch (error) {
    console.error("保存食物失败：", error);
    alert("保存失败：" + (error?.message || String(error)));
  }
}

async function flArchive(id) {
  if (!id) return;
  if (!confirm("确定归档这个食物吗？历史记录不受影响。")) return;
  try {
    await supabaseRequest(`foods?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH", body: { is_active: false, updated_at: new Date().toISOString() }, prefer: "return=minimal",
    });
    await flLoadFoods();
    flRenderList();
    flStatus("已归档。", "ok");
  } catch (e) {
    alert("归档失败：" + (e?.message || String(e)));
  }
}

async function flRestore(id) {
  if (!id) return;
  try {
    await supabaseRequest(`foods?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH", body: { is_active: true, updated_at: new Date().toISOString() }, prefer: "return=minimal",
    });
    await flLoadFoods();
    flRenderList();
    flStatus("已恢复。", "ok");
  } catch (e) {
    alert("恢复失败：" + (e?.message || String(e)));
  }
}

// HTML 兼容别名
async function foodSave() { return flSave(); }
function foodResetEditor() { return flResetEditor(); }

async function flInit() {
  try {
    await flLoadFoods();
    flRenderList();
  } catch (error) {
    console.error("加载食物库失败：", error);
    flStatus("加载失败：" + (error?.message || String(error)), "error");
  }
}

document.addEventListener("DOMContentLoaded", flInit);
