/* ================================
   food-library.js
   食物库独立页面：列表 / 编辑 / Excel导入
================================ */

let foodLibItems = [];
let foodLibEditingId = null;
let foodLibImportRows = [];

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
    payload.base_amount = 100;
    payload.serving_label = null;
    payload.serving_size = null;
    payload.serving_unit = null;
    return payload;
  }
  if (unit === "ml" && amt === 100) {
    payload.base_type = "100ml";
    payload.base_amount = 100;
    payload.serving_label = null;
    payload.serving_size = null;
    payload.serving_unit = null;
    return payload;
  }
  if (unit === "g") {
    payload.base_type = "serving";
    payload.base_amount = 1;
    payload.serving_label = null;
    payload.serving_size = amt ?? 1;
    payload.serving_unit = "g";
    return payload;
  }
  if (unit === "ml") {
    payload.base_type = "serving";
    payload.base_amount = 1;
    payload.serving_label = null;
    payload.serving_size = amt ?? 1;
    payload.serving_unit = "ml";
    return payload;
  }
  // 自定义单位，如 个/碗
  payload.base_type = "serving";
  payload.base_amount = 1;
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
    box.innerHTML = '<div class="body-empty">还没有食物，可以先导入或新建。</div>';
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

function flResetEditor() {
  foodLibEditingId = null;
  ["foodId","foodName","foodUnitName","foodAmount","foodCalories","foodProtein","foodFat","foodCarbs","foodNote"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (["foodCalories","foodProtein","foodFat","foodCarbs"].includes(id)) el.value = "0";
    else el.value = "";
  });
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
  const details = document.getElementById("foodEditorDetails");
  if (details) details.open = true;
  details?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function flSave() {
  const name = (document.getElementById("foodName")?.value || "").trim();
  const unitName = (document.getElementById("foodUnitName")?.value || "").trim();
  const amount = flNum(document.getElementById("foodAmount")?.value);
  const calories = flNum(document.getElementById("foodCalories")?.value) ?? 0;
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

/* ---------- Excel 导入 ---------- */

function flParseImportRowsFromSheet(sheet) {
  const json = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  return json.map((row, idx) => {
    const norm = {};
    Object.keys(row).forEach((k) => { norm[String(k).trim()] = row[k]; });
    const pick = (...keys) => {
      for (const k of keys) {
        if (norm[k] !== undefined && norm[k] !== "") return norm[k];
        // 宽松匹配
        const found = Object.keys(norm).find((nk) => nk.replace(/\s/g,"") === k.replace(/\s/g,""));
        if (found && norm[found] !== "") return norm[found];
      }
      return "";
    };
    return {
      _row: idx + 2,
      name: String(pick("食物名称","名称","name")).trim(),
      unitName: String(pick("单位","unit")).trim(),
      amount: flNum(pick("分量","数量","amount")),
      calories: flNum(pick("热量","热量kcal","kcal","calories")),
      protein: flNum(pick("蛋白质","蛋白质g","protein")),
      fat: flNum(pick("脂肪","脂肪g","fat")),
      carbs: flNum(pick("碳水","碳水化合物","碳水g","carbs")),
      note: String(pick("备注","note","说明")).trim(),
    };
  }).filter((r) => r.name || r.unitName || r.amount != null || r.calories != null);
}

function flParseCsv(text) {
  // 简单 CSV 解析（支持逗号/Tab/分号，含引号）
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes("\t") ? "\t" : (lines[0].includes(";") ? ";" : ",");
  const parseLine = (line) => {
    const out = []; let cur = ""; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i+1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else {
        if (ch === '"') q = true;
        else if (ch === sep) { out.push(cur); cur = ""; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const headers = parseLine(lines[0]);
  return lines.slice(1).map((line, idx) => {
    const cols = parseLine(line);
    const row = {};
    headers.forEach((h, i) => { row[h] = cols[i] ?? ""; });
    return { _row: idx + 2, ...row };
  }).map((norm, i) => {
    const pick = (...keys) => {
      for (const k of keys) {
        if (norm[k] !== undefined && norm[k] !== "") return norm[k];
        const found = Object.keys(norm).find((nk) => String(nk).replace(/\s/g,"") === k.replace(/\s/g,""));
        if (found && norm[found] !== "") return norm[found];
      }
      return "";
    };
    return {
      _row: norm._row,
      name: String(pick("食物名称","名称","name")).trim(),
      unitName: String(pick("单位","unit")).trim(),
      amount: flNum(pick("分量","数量","amount")),
      calories: flNum(pick("热量","热量kcal","kcal","calories")),
      protein: flNum(pick("蛋白质","蛋白质g","protein")),
      fat: flNum(pick("脂肪","脂肪g","fat")),
      carbs: flNum(pick("碳水","碳水化合物","碳水g","carbs")),
      note: String(pick("备注","note","说明")).trim(),
    };
  }).filter((r) => r.name || r.unitName || r.amount != null || r.calories != null);
}

async function flReadImportFile() {
  const input = document.getElementById("importFile");
  const file = input?.files?.[0];
  if (!file) throw new Error("请先选择 Excel/CSV 文件。");
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv")) {
    const text = await file.text();
    if (typeof XLSX !== "undefined") {
      const workbook = XLSX.read(text, { type: "string" });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) throw new Error("文件里没有工作表。");
      return flParseImportRowsFromSheet(workbook.Sheets[sheetName]);
    }
    return flParseCsv(text);
  }
  if (typeof XLSX === "undefined") {
    throw new Error("Excel 解析组件未加载。请检查网络后刷新页面，或先把文件另存为 CSV 再导入。");
  }
  const data = await file.arrayBuffer();
  const workbook = XLSX.read(data, { type: "array" });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error("文件里没有工作表。");
  return flParseImportRowsFromSheet(workbook.Sheets[sheetName]);
}

async function foodPreviewImport() {
  const box = document.getElementById("importPreview");
  try {
    const rows = await flReadImportFile();
    foodLibImportRows = rows;
    if (!rows.length) {
      box.textContent = "没有识别到数据行。请确认第一行是表头（食物名称/单位/分量/热量/蛋白质/脂肪/碳水）。";
      return;
    }
    const bad = rows.filter((r) => !r.name || !r.unitName || r.amount == null || r.amount <= 0);
    const preview = rows.slice(0, 5).map((r) => `${r.name} / ${r.unitName} / ${r.amount} / ${r.calories ?? 0}kcal`).join("；");
    box.innerHTML = `共识别 <strong>${rows.length}</strong> 行。${bad.length ? `<span style="color:#c0392b">其中 ${bad.length} 行缺少名称/单位/分量，将被跳过。</span>` : "格式看起来正常。"}<br><span class="muted">预览：${flEscape(preview)}${rows.length > 5 ? "..." : ""}</span>`;
  } catch (error) {
    console.error("预览导入失败：", error);
    foodLibImportRows = [];
    box.textContent = "预览失败：" + (error?.message || String(error));
  }
}

async function foodConfirmImport() {
  const box = document.getElementById("importPreview");
  try {
    if (!foodLibImportRows.length) {
      await foodPreviewImport();
      if (!foodLibImportRows.length) return;
    }
    const valid = foodLibImportRows.filter((r) => r.name && r.unitName && r.amount != null && r.amount > 0);
    if (!valid.length) {
      alert("没有可导入的有效行。");
      return;
    }
    if (!confirm(`将导入 ${valid.length} 条食物到食物库。继续吗？`)) return;

    const payloads = valid.map((r) => {
      const p = flSimpleToDb({
        name: r.name,
        unitName: r.unitName,
        amount: r.amount,
        calories: r.calories ?? 0,
        protein: r.protein ?? 0,
        fat: r.fat ?? 0,
        carbs: r.carbs ?? 0,
        note: r.note || "",
      });
      p.is_active = true;
      return p;
    });

    // 分批插入，避免请求过大
    const chunkSize = 50;
    let inserted = 0;
    for (let i = 0; i < payloads.length; i += chunkSize) {
      const chunk = payloads.slice(i, i + chunkSize);
      await supabaseRequest("foods", { method: "POST", body: chunk });
      inserted += chunk.length;
      box.textContent = `正在导入... ${inserted}/${payloads.length}`;
    }

    foodLibImportRows = [];
    const input = document.getElementById("importFile");
    if (input) input.value = "";
    await flLoadFoods();
    flRenderList();
    flStatus(`导入完成，共 ${inserted} 条。`, "ok");
    box.textContent = `导入完成，共 ${inserted} 条。`;
  } catch (error) {
    console.error("导入失败：", error);
    alert("导入失败：" + (error?.message || String(error)));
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
