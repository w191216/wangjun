/* PSS 助手前端（无构建，原生 JS） */
(() => {
  "use strict";

  const STORAGE_KEY = "pss_assistant_inventory_v1";
  const PREFS_KEY = "pss_assistant_prefs_v1";
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const STAT_LABELS = [
    ["hp", "生命值"], ["attack", "攻击"], ["pilot", "导航"], ["science", "科学"],
    ["engineering", "工程"], ["repair", "维修"], ["weapon", "武器"], ["fire_resist", "火抗"],
    ["speed", "速度"], ["training_cap", "训练上限"], ["equipment", "装备栏"],
  ];

  const ENH_LABELS = {
    Attack: "攻击", Hp: "生命", HP: "生命", Pilot: "导航", Science: "科学", Engineering: "工程", Engine: "引擎",
    Repair: "维修", Weapon: "武器", FireResistance: "火抗", Stamina: "耐力", Ability: "能力",
    FreezeAttackSkill: "冰冻攻击", Speed: "速度", None: "无",
  };
  const ENH_DESC = {
    Weapon: "提升船员的武器属性",
    Ability: "提升船员的能力（技能强度）",
    Stamina: "提升船员的耐力",
    Pilot: "提升船员的导航属性",
    Attack: "提升船员的攻击属性",
    Hp: "提升船员的生命值",
    Science: "提升船员的科学属性",
    Engine: "提升船员的引擎属性",
    Repair: "提升船员的维修属性",
    FireResistance: "提升船员的火抗",
    FreezeAttackSkill: "提升冰冻攻击相关效果",
  };
  const ITEM_CAT_ORDER = ["武器", "头部", "身体", "腿部", "饰品", "宠物", "材料", "其他"];
  // 品质（稀有度）中文名：与游戏内一致
  const RARITY_CN = { Common: "普通", Elite: "精英", Unique: "独特", Epic: "史诗", Hero: "英雄", Special: "特殊", Legendary: "传奇" };
  function rarityCn(r) { return RARITY_CN[r] || r || ""; }
  // 流派里默认拥有的船员（不计缺失）：船长（设计 ID 40，导航船长）
  const DEFAULT_OWNED_IDS = new Set([40]);
  // 社区常用昵称 → 船员设计 ID（方便搜索）
  const CREW_ALIASES = {
    434: ["米托"],
    483: ["电盾猫", "静电猫"],
    567: ["冰冻七星导航人", "7星导航人"],
    358: ["小鹿"],
    432: ["钢琴家"],
    40: ["导航船长"],
    147: ["猩猩"],
    350: ["火女"],
    383: ["tca", "联合执政官"],
    154: ["莱洛什"],
    566: ["莱洛什"],
    223: ["熊猫"],
    542: ["乐团科技人", "尼古拉特斯拉"],
    343: ["七夕", "织女"],
    344: ["七夕", "牛郎"],
    544: ["攻壳"],
    545: ["攻壳"],
    546: ["攻壳"],
    547: ["攻壳"],
    548: ["攻壳"],
  };

  const state = {
    designs: [],
    byId: new Map(),
    producible: [],
    inventory: [],
    selectedTargetId: null,
    lastResult: null,
    codexSelectedId: null,
    codexRecipesCache: new Map(),
    teams: [],
    teamByName: new Map(),
    addStar: 0,
    codexStar: 0,
    guideLoaded: false,
    buildsData: null,
    currentBuildId: null,
    items: [],
    itemById: new Map(),
    itemCatCounts: {},
    itemCat: "",
    itemRarityCounts: {},
    itemRarityOrder: ["Common", "Elite", "Unique", "Epic", "Hero", "Special", "Legendary"],
    itemRarity: "",
    itemEnhCounts: {},
    itemEnhOrder: ["Weapon", "Ability", "Stamina", "Pilot", "Attack", "Hp", "Science", "Engine", "Repair", "FireResistance", "FreezeAttackSkill"],
    itemEnhLabels: {},
    itemEnh: "",
    itemSelectedId: null,
    itemDetailCache: new Map(),
    itemsLoaded: false,
    bondFilter: "all",
    bondBuild: "",
    targetStar: 0,
    recommendations: [],
    recSig: "",
    recSeq: 0,
    recBuild: "",
    buildRec: null,
    planData: null,
    planSig: "",
    planSeq: 0,
    planPriorities: [],
    planPriorityPickId: null,
    planProtected: [],
    planProtectPickId: null,
    trainingData: null,
    trainingLoading: false,
    trainingSelected: null,
  };

  // ---------------- 基础工具 ----------------
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  function dispName(d) {
    return d?.cn_name || d?.name || `#${d?.id ?? "?"}`;
  }
  function enName(d) {
    return d?.en_name || d?.name || "";
  }
  // 我的船员展示名：优先使用从游戏内读取到的 CharacterName（含玩家自定义名称），否则用官方中文名
  function invName(d) {
    return d?.ingame_name || dispName(d);
  }
  function enSubHtml(d) {
    const cn = dispName(d), en = enName(d);
    return en && en.toLowerCase() !== String(cn).toLowerCase() ? `<span class="en-name">${esc(en)}</span>` : "";
  }

  function badge(d) {
    const r = d?.rarity || "Unknown";
    return `<span class="badge r-${esc(r)}" title="${esc(r)}">${esc(rarityCn(r))}</span>`;
  }

  function avatar(d, extra = "") {
    return `<img class="avatar ${extra}" src="/crew-images/${Number(d?.id) || 0}.png" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`;
  }

  function stars(d) {
    const n = Number(d?.star) || 0;
    if (!n) return "";
    return `<span class="stars" title="${n} 星 · ${esc(rarityCn(d?.rarity))}">${"★".repeat(n)}</span>`;
  }

  function starsShort(d) {
    const n = Number(d?.star) || 0;
    return n ? `<span class="stars-short" title="${esc(rarityCn(d?.rarity))}">${n}★</span>` : "";
  }

  function chip(d) {
    return `<span class="chip" title="${esc(enName(d))}">${avatar(d, "sm")}${badge(d)}<span class="nm">${esc(dispName(d))}</span></span>`;
  }

  function designOf(id) {
    return state.byId.get(Number(id)) || { id, name: `#${id}`, cn_name: `#${id}`, rarity: "Unknown", star: 0 };
  }

  function matchDesign(d, q) {
    if (!q) return true;
    const alias = (CREW_ALIASES[d.id] || []).join(" ");
    const hay = `${d.cn_name || ""} ${d.en_name || ""} ${d.name || ""} ${d.rarity || ""} ${d.skill_name_cn || ""} ${d.skill_name_en || ""} ${d.team_name || ""} ${d.special_ability_type || ""} ${alias}`.toLowerCase();
    return hay.includes(q);
  }

  function starPillsHtml(active, counts) {
    const stars = [1, 2, 3, 4, 5, 6, 7];
    const all = counts.total != null ? counts.total : Object.values(counts).reduce((a, b) => a + b, 0);
    const parts = [`<button class="star-pill ${active === 0 ? "active" : ""}" data-star="0">全部 <em>${all}</em></button>`];
    for (const s of stars) {
      const n = counts[s] || 0;
      parts.push(
        `<button class="star-pill ${active === s ? "active" : ""}" data-star="${s}" title="${s} 星"><span class="stars">${"★".repeat(s)}</span> <em>${n}</em></button>`
      );
    }
    return parts.join("");
  }

  // ---------------- 库存 ----------------
  function loadInventory() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      if (Array.isArray(raw)) {
        state.inventory = raw
          .filter((r) => r && state.byId.has(Number(r.design_id)))
          .map((r) => ({
            design_id: Number(r.design_id),
            count: Math.max(0, Number(r.count) || 0),
            reserved: Math.max(0, Number(r.reserved) || 0),
          }))
          .filter((r) => r.count > 0);
      }
    } catch {
      state.inventory = [];
    }
  }

  function saveInventory() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.inventory));
  }

  // 记住用户的流派 / 优先合成目标 / 禁止耗材 / 保留设置等，避免每次刷新或登录后重新选择
  function savePrefs() {
    try {
      const prefs = {
        recBuild: state.recBuild || "",
        planPriorities: state.planPriorities || [],
        planProtected: state.planProtected || [],
        allowLoss: !!$("#planAllowLoss")?.checked,
        targetId: state.selectedTargetId || null,
        targetStar: state.targetStar || 0,
        want: $("#wantInput") ? Math.max(1, Number($("#wantInput").value) || 1) : 1,
        lastTab: document.querySelector(".tab.active")?.dataset.tab || "",
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (e) { /* 忽略存储异常 */ }
  }

  function restorePrefs() {
    let prefs = null;
    try { prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || "null"); } catch (e) { prefs = null; }
    if (!prefs || typeof prefs !== "object") return;
    state.recBuild = typeof prefs.recBuild === "string" ? prefs.recBuild : "";
    state.planPriorities = Array.isArray(prefs.planPriorities)
      ? prefs.planPriorities.filter((p) => p && state.byId.has(Number(p.design_id))).map((p) => ({ design_id: Number(p.design_id), count: Math.max(1, Math.min(20, Number(p.count) || 1)) }))
      : [];
    state.planProtected = Array.isArray(prefs.planProtected)
      ? prefs.planProtected.map(Number).filter((id) => state.byId.has(id))
      : [];
    if (prefs.allowLoss) { const cb = $("#planAllowLoss"); if (cb) cb.checked = true; }
    state.targetStar = Number(prefs.targetStar) || 0;
    if (prefs.want) { const wi = $("#wantInput"); if (wi) wi.value = prefs.want; }
    if (prefs.targetId && state.byId.has(Number(prefs.targetId))) {
      try { selectTarget(prefs.targetId, true); } catch (e) { /* 忽略 */ }
    }
    renderPlanPriorityList();
    renderPlanProtectList();
  }

  function invTotalCount() {
    return state.inventory.reduce((s, r) => s + r.count, 0);
  }

  function addToInventory(designId, delta = 1) {
    const id = Number(designId);
    if (!state.byId.has(id)) return;
    let row = state.inventory.find((r) => r.design_id === id);
    if (!row) {
      row = { design_id: id, count: 0, reserved: 0 };
      state.inventory.push(row);
    }
    row.count = Math.max(0, row.count + delta);
    if (row.reserved > row.count) row.reserved = row.count;
    if (row.count === 0) state.inventory = state.inventory.filter((r) => r !== row);
    saveInventory();
    renderInventory();
  }

  function toggleReserved(designId) {
    const row = state.inventory.find((r) => r.design_id === Number(designId));
    if (!row) return;
    row.reserved = row.reserved >= row.count ? 0 : row.count;
    saveInventory();
    renderInventory();
  }

  function renderInventory() {
    const invTotal = $("#invTotal");
    if (invTotal) invTotal.textContent = state.inventory.length ? `共 ${invTotalCount()} 名 / ${state.inventory.length} 种` : "";
    const summary = $("#invSummary");
    if (summary) {
      summary.innerHTML = state.inventory.length
        ? `已导入 <b>${invTotalCount()}</b> 名 / <b>${state.inventory.length}</b> 种船员`
        : `<span class="muted">尚未导入船员，请先到「我的船员」从账号导入或导入 JSON</span>`;
    }
    const box = $("#invList");
    if (!box) return;
    if (!state.inventory.length) {
      box.innerHTML = `<div class="inv-empty">还没有船员。点右上角「从账号导入（登录）」读取你的船员，或「导入 JSON」恢复备份。</div>`;
      return;
    }
    const groups = new Map();
    for (const r of state.inventory) {
      const d = designOf(r.design_id);
      const s = d.star || 0;
      if (!groups.has(s)) groups.set(s, []);
      groups.get(s).push(r);
    }
    const starOrder = [...groups.keys()].sort((a, b) => b - a);
    const parts = [];
    for (const s of starOrder) {
      const rows = groups.get(s).sort((a, b) => dispName(designOf(a.design_id)).localeCompare(dispName(designOf(b.design_id))));
      const sample = rows.length ? designOf(rows[0].design_id) : null;
      parts.push(`<div class="inv-group-title"><span class="stars">${"★".repeat(s || 0)}</span> ${esc(rarityCn(sample?.rarity))} <em>${rows.length} 种</em></div>`);
      parts.push(
        rows
          .map((r) => {
            const d = designOf(r.design_id);
            const locked = r.reserved >= r.count && r.count > 0;
            return `<div class="inv-row read-only" data-id="${r.design_id}">
              ${avatar(d, "sm")}
              <span class="name" title="${esc(invName(d))}（官方名：${esc(dispName(d))} / ${esc(enName(d))}）">${esc(invName(d))} ${d.ingame_name && d.ingame_name !== dispName(d) ? `<span class="en-name">${esc(dispName(d))}</span>` : enSubHtml(d)}</span>
              <span class="cnt-static" title="实际船员数量（与导入来源一致）">${r.count} 名</span>
              <button class="lock ${locked ? "on" : ""}" data-act="lock" title="${locked ? "已锁定：合成时全部保留不消耗（点击解锁）" : "点击锁定：合成时全部保留不消耗"}">${locked ? "已保留" : "保留"}</button>
            </div>`;
          })
          .join("")
      );
    }
    box.innerHTML = parts.join("");
    renderCollectionStats();
    if (state.byId.size) loadRecommendations();
    if (state.currentBuildId && state.buildsData && document.querySelector("#tab-guide.active")) {
      renderBuildDetail(state.currentBuildId);
    }
    if (document.querySelector("#tab-bonds.active")) renderBonds();
  }

  function personRowHtml(d, extraHtml = "", addBtnText = "＋ 添加") {
    return `${avatar(d, "sm")}
      <span class="name-wrap"><span class="name">${esc(dispName(d))}</span> ${enSubHtml(d)}</span>
      ${starsShort(d)}
      ${extraHtml}
      ${addBtnText ? `<button class="btn tiny">${addBtnText}</button>` : ""}`;
  }

  function renderAddStarPills() {
    if (!$("#addStars")) return;
    const counts = {};
    for (const d of state.designs) {
      const s = d.star || 0;
      counts[s] = (counts[s] || 0) + 1;
    }
    counts.total = state.designs.length;
    $("#addStars").innerHTML = starPillsHtml(state.addStar, counts);
  }

  function renderAddResults() {
    const q = $("#addSearch").value.trim().toLowerCase();
    const star = state.addStar;
    const box = $("#addResults");
    if (!box) return;
    if (!q && !star) {
      box.innerHTML = "";
      return;
    }
    let list = state.designs.filter((d) => (!star || d.star === star) && matchDesign(d, q));
    list = list.slice(0, 100);
    if (!list.length) {
      box.innerHTML = `<div class="inv-empty">没有匹配的船员</div>`;
      return;
    }
    box.innerHTML = list.map((d) => `<div class="pick-row" data-add="${d.id}">${personRowHtml(d)}</div>`).join("");
  }

  function exportInventory() {
    const data = state.inventory.map((r) => {
      const d = designOf(r.design_id);
      return { design_id: r.design_id, name: d.name, cn_name: d.cn_name, rarity: d.rarity, star: d.star, count: r.count, reserved: r.reserved };
    });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "pss-inventory.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`已导出 ${data.length} 种船员`);
  }

  function importInventoryFromText(text) {
    let arr;
    try {
      arr = JSON.parse(text);
    } catch {
      throw new Error("JSON 格式不正确");
    }
    if (!Array.isArray(arr)) arr = arr.inventory;
    if (!Array.isArray(arr)) throw new Error('需要 JSON 数组，例如 [{ "design_id": 7, "count": 1 }]');
    const nameToId = new Map();
    for (const d of state.designs) {
      [d.name, d.cn_name, d.en_name].filter(Boolean).forEach((n) => nameToId.set(String(n).toLowerCase(), d.id));
    }
    const merged = new Map();
    for (const item of arr) {
      let id = Number(item.design_id ?? item.id);
      if (!state.byId.has(id) && item.name) {
        id = nameToId.get(String(item.name).toLowerCase()) || NaN;
      }
      if (!state.byId.has(id)) continue;
      const count = Math.max(0, Number(item.count ?? item.quantity ?? 1) || 0);
      if (!count) continue;
      const reserved = Math.min(count, Math.max(0, Number(item.reserved ?? item.locked ?? 0) || 0));
      const prev = merged.get(id) || { design_id: id, count: 0, reserved: 0 };
      prev.count += count;
      prev.reserved += reserved;
      merged.set(id, prev);
    }
    if (!merged.size) throw new Error("没有识别到有效的船员条目");
    state.inventory = [...merged.values()];
    saveInventory();
    renderInventory();
  }

  // ---------------- 手动添加船员（弹窗） ----------------
  function openAddModal() {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `<div class="modal wide">
      <h3>添加船员</h3>
      <p>搜索（中文名/英文名/技能/团队）或按星级筛选，点击「＋ 添加」加入我的船员。可连续添加多个，完成后点「完成」。</p>
      <input id="addSearch" type="search" placeholder="搜索船员…" autocomplete="off">
      <div id="addStars" class="star-pills" title="按星级筛选"></div>
      <div id="addResults" class="scroll-list add-results"></div>
      <div class="actions"><button class="btn primary" id="addDone">完成</button></div>
    </div>`;
    document.body.appendChild(mask);
    state.addStar = 0;
    renderAddStarPills();
    renderAddResults();
    $("#addSearch", mask).addEventListener("input", renderAddResults);
    $("#addStars", mask).addEventListener("click", (e) => {
      const b = e.target.closest("[data-star]");
      if (!b) return;
      state.addStar = Number(b.dataset.star) || 0;
      renderAddStarPills();
      renderAddResults();
    });
    $("#addResults", mask).addEventListener("click", (e) => {
      const row = e.target.closest("[data-add]");
      if (!row) return;
      addToInventory(row.dataset.add, 1);
      toast(`已添加 ${dispName(designOf(row.dataset.add))}`);
    });
    $("#addDone", mask).addEventListener("click", () => mask.remove());
    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    $("#addSearch", mask).focus();
  }

  // ---------------- 登录导入（可选） ----------------
  function applyImportedCrew(payload, mode) {
    // 始终按导入结果覆盖，保证库存数量与账号/备份完全一致
    const incoming = payload.crew || [];
    for (const c of incoming) {
      const d = state.byId.get(Number(c.design_id));
      if (d && c.ingame_name) d.ingame_name = c.ingame_name;
    }
    state.inventory = incoming.map((c) => ({ design_id: c.design_id, count: c.count, reserved: 0 }));
    saveInventory();
    renderInventory();
  }

  function crewPreviewHtml(payload) {
    const crew = payload.crew || [];
    if (!crew.length) return `<div class="inv-empty">账号下没有读取到船员数据。</div>`;
    const rows = crew
      .map((c) => {
        const d = designOf(c.design_id);
        const merged = { ...d, ...c, id: c.design_id };
        return `<div class="crew-prev-row">
          ${avatar(merged, "sm")}
          <span class="name-wrap"><span class="name">${esc(invName(merged))}</span> ${enSubHtml(merged)}</span>
          ${badge(merged)}
          ${starsShort(merged)}
          <span class="count-pill">${c.count} 名</span>
        </div>`;
      })
      .join("");
    return `<div class="crew-preview">${rows}</div>`;
  }

  async function openLoginModal() {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    document.body.appendChild(mask);
    const close = () => mask.remove();

    async function renderLoggedIn() {
      mask.innerHTML = `<div class="modal"><h3>从账号导入船员（可选）</h3><p>正在读取账号船员…</p></div>`;
      let payload;
      try {
        const resp = await fetch("/api/crew/import", { method: "POST" });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || "读取失败");
        payload = data;
      } catch (e) {
        mask.innerHTML = `<div class="modal">
          <h3>从账号导入船员（可选）</h3>
          <div class="alert err">${esc(e.message)}</div>
          <div class="actions">
            <button class="btn" id="mLogout">退出登录</button>
            <button class="btn primary" id="mClose">关闭</button>
          </div>
        </div>`;
        $("#mClose", mask).addEventListener("click", close);
        $("#mLogout", mask).addEventListener("click", async () => { await fetch("/api/auth/logout", { method: "POST" }); close(); toast("已退出登录"); });
        return;
      }
      const title = payload.username ? `${payload.username}（ID ${payload.user_id}）` : `用户 ID ${payload.user_id}`;
      mask.innerHTML = `<div class="modal wide">
        <h3>从账号导入船员（可选）</h3>
        <p>已读取 <b>${esc(title)}</b>：共 <b>${payload.total}</b> 名船员 / <b>${(payload.crew || []).length}</b> 种。确认导入后将替换当前库存，数量与账号保持一致：</p>
        ${crewPreviewHtml(payload)}
        <div class="actions spread">
          <button class="btn tiny danger" id="mLogout">退出登录</button>
          <span></span>
          <button class="btn" id="mCancel">取消</button>
          <button class="btn primary" id="mReplace">导入我的船员</button>
        </div>
      </div>`;
      $("#mCancel", mask).addEventListener("click", close);
      $("#mReplace", mask).addEventListener("click", () => {
        applyImportedCrew(payload, "replace");
        close();
        toast(`已导入 ${payload.crew.length} 种 / ${payload.total} 名船员${payload.names_updated ? `（同步 ${payload.names_updated} 个游戏内名称）` : ""}`);
      });
      $("#mLogout", mask).addEventListener("click", async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        close();
        toast("已退出登录");
      });
    }

    function renderForm(status) {
      mask.innerHTML = `<div class="modal">
        <h3>登录导入船员（可选）</h3>
        <p>登录后可直接读取你账号下的船员（含仓库库存）并一键导入，不需要手动录入。<br>
        密码只用于本次对本机后端的登录请求，不会保存、不会写日志；仅保存登录会话凭据到本机 <code>data/tokens.json</code>。只读接口，不做任何游戏内操作。</p>
        <label for="loginEmail">PSS 账号邮箱</label>
        <input type="email" id="loginEmail" placeholder="you@example.com" autocomplete="username" value="${esc(status?.email || "")}">
        <label for="loginPassword">PSS 账号密码</label>
        <input type="password" id="loginPassword" placeholder="密码" autocomplete="current-password">
        <div id="loginError" class="alert err" style="display:none;margin-top:10px"></div>
        <div class="actions">
          <button class="btn" id="mCancel">取消</button>
          <button class="btn primary" id="mSubmit">登录并读取船员</button>
        </div>
      </div>`;
      const errBox = $("#loginError", mask);
      const showErr = (msg) => { errBox.textContent = msg; errBox.style.display = "block"; };
      $("#mCancel", mask).addEventListener("click", close);
      const submit = async () => {
        const email = $("#loginEmail", mask).value.trim();
        const password = $("#loginPassword", mask).value;
        if (!email || !password) return showErr("请输入邮箱和密码");
        const btn = $("#mSubmit", mask);
        btn.disabled = true;
        btn.textContent = "登录中…";
        errBox.style.display = "none";
        try {
          const resp = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password }),
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.detail || "登录失败");
          $("#loginPassword", mask).value = "";
          const title = data.username ? `${data.username}（ID ${data.user_id}）` : `用户 ID ${data.user_id}`;
          mask.innerHTML = `<div class="modal wide">
            <h3>从账号导入船员（可选）</h3>
            <p>登录成功：<b>${esc(title)}</b>，共 <b>${data.total}</b> 名船员 / <b>${data.crew.length}</b> 种。确认导入后将替换当前库存，数量与账号保持一致：</p>
            ${crewPreviewHtml(data)}
            <div class="actions">
              <button class="btn" id="mCancel">取消</button>
              <button class="btn primary" id="mReplace">导入我的船员</button>
            </div>
          </div>`;
          $("#mCancel", mask).addEventListener("click", close);
          $("#mReplace", mask).addEventListener("click", () => {
            applyImportedCrew(data, "replace");
            close();
            toast(`已导入 ${data.crew.length} 种 / ${data.total} 名船员${data.names_updated ? `（同步 ${data.names_updated} 个游戏内名称）` : ""}`);
          });
        } catch (e) {
          showErr(e.message);
          btn.disabled = false;
          btn.textContent = "登录并读取船员";
        }
      };
      $("#mSubmit", mask).addEventListener("click", submit);
      $("#loginPassword", mask).addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    }

    try {
      const resp = await fetch("/api/auth/status");
      const status = await resp.json();
      if (status.logged_in) await renderLoggedIn();
      else renderForm(status);
    } catch {
      renderForm({});
    }
  }

  // ---------------- 推荐合成（根据我的船员） ----------------
  function inventorySignature() {
    return JSON.stringify(state.inventory.map((r) => [r.design_id, r.count, r.reserved]).sort((a, b) => a[0] - b[0]));
  }

  async function populateRecBuildSelect() {
    const sel = $("#recBuild");
    if (!sel) return;
    if (!state.buildsData) { try { await loadBuilds(); } catch (e) { /* ignore */ } }
    if (state.buildsData && sel.options.length <= 1) {
      const opts = (state.buildsData.builds || []).map((b) => `<option value="${esc(b.id)}">${esc(b.name)}（${esc(b.stage)}）</option>`).join("");
      sel.insertAdjacentHTML("beforeend", opts);
    }
    if (sel.value !== (state.recBuild || "")) sel.value = state.recBuild || "";
  }

  async function loadRecommendations(force = false) {
    const box = $("#recBody");
    const meta = $("#recMeta");
    if (!box) return;
    await populateRecBuildSelect();
    const sig = inventorySignature() + "|" + (state.recBuild || "");
    if (!force && sig === state.recSig) return;
    state.recSig = sig;
    if (!state.inventory.length) {
      state.recommendations = [];
      state.buildRec = null;
      meta.textContent = "";
      box.innerHTML = `<div class="muted">还没有导入船员。先在「我的船员」从账号导入或导入 JSON，这里会自动推荐可立即合成的目标。</div>`;
      return;
    }
    const seq = ++state.recSeq;
    box.innerHTML = `<div class="muted">正在根据你的船员${state.recBuild ? "和所选流派" : ""}计算推荐…</div>`;
    try {
      if (state.recBuild) {
        const resp = await fetch("/api/synthesis/build_recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ inventory: state.inventory.map((r) => ({ design_id: r.design_id, count: r.count, reserved: r.reserved })), build_id: state.recBuild }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (seq !== state.recSeq) return;
        state.buildRec = data;
        state.recommendations = [];
        if (data.has_requirements === false) {
          // 该流派没有固定船员搭配（如 10 级过渡流派/披萨/大降临）：给出说明并展示通用推荐
          const gr = await fetch("/api/synthesis/recommend", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inventory: state.inventory.map((r) => ({ design_id: r.design_id, count: r.count, reserved: r.reserved })), limit: 24 }),
          });
          const gd = await gr.json();
          if (seq !== state.recSeq) return;
          state.recommendations = gd.recommendations || [];
          state.buildRecGenericNote = `流派「${data.build.name}」没有固定船员搭配（以房间/个人搭配为主），以下为通用推荐：`;
          renderRecommendations();
        } else {
          state.buildRecGenericNote = "";
          renderBuildRecommendations();
        }
      } else {
        const resp = await fetch("/api/synthesis/recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ inventory: state.inventory.map((r) => ({ design_id: r.design_id, count: r.count, reserved: r.reserved })), limit: 24 }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (seq !== state.recSeq) return;
        state.recommendations = data.recommendations || [];
        state.buildRec = null;
        state.buildRecGenericNote = "";
        renderRecommendations();
      }
    } catch (e) {
      if (seq === state.recSeq) box.innerHTML = `<div class="alert err" style="margin:0">加载推荐失败：${esc(e.message)}</div>`;
    }
  }

  function renderBuildRecommendations() {
    const box = $("#recBody");
    const meta = $("#recMeta");
    const data = state.buildRec;
    if (!data) return;
    const deficits = data.deficits || [];
    const bname = data.build?.name || "";
    if (!deficits.length) {
      meta.textContent = `流派「${bname}」· 已满足`;
      box.innerHTML = `<div class="alert ok" style="margin:0">流派「${esc(bname)}」已匹配图鉴的船员需求已经全部满足！可以到「派系羁绊」或「流派参考」查看进度。</div>`;
      return;
    }
    const synth = data.synthesizable_count || 0;
    meta.textContent = `流派「${bname}」还缺 ${data.total_deficit} 名（${deficits.length} 种）· 其中 ${synth} 种现在可合成`;
    const parts = [];
    parts.push(`<div class="muted" style="margin-bottom:8px">${synth ? "排序：现在能用现有船员合成的排在前面——点击卡片即可计算完整路径；材料不足的卡片点击后会显示「查询缺失材料」。" : "当前库存还合不出这些缺的船员——点击卡片计算后会显示「查询缺失材料」，告诉你具体缺什么。"} 已按顺序占用库存：同一份船员（例如只有 1 个的神秘球）不会在多个方案里重复使用。</div>`);
    parts.push(`<div class="rec-grid">`);
    deficits.forEach((d, i) => {
      const tags = [];
      tags.push(`<span class="rec-tag owned">需 ×${d.need} · 已有 ×${d.owned} · 缺 ×${d.deficit}</span>`);
      if (d.synthesizable) {
        tags.push(`<span class="rec-tag new">现在可合成 · ${d.steps_count} 步</span>`);
        if (!d.lost || !d.lost.length) tags.push(`<span class="rec-tag safe">只用多余重复 · 每种至少还剩 1 份</span>`);
        else tags.push(`<span class="rec-tag risk">将消耗唯一一份：${d.lost.map((s) => esc(dispName(s))).join("、")}</span>`);
      } else if (!d.producible) {
        tags.push(`<span class="rec-tag owned">不可合成（只能掉落/活动等）</span>`);
      } else {
        tags.push(`<span class="rec-tag risk">材料不足 · 点击查询缺失</span>`);
      }
      const fs = d.synthesizable && d.first_step ? `<div class="rec-formula rec-last-step">${chip(d.first_step.a)}<span class="plus">＋</span>${chip(d.first_step.b)}<span class="arrow">→</span><span class="rec-target">${avatar(d, "md")}${badge(d)}<span class="nm">${esc(dispName(d))}</span>${starsShort(d)}</span></div>` : `<div class="rec-formula"><span class="rec-target">${avatar(d, "md")}${badge(d)}<span class="nm">${esc(dispName(d))}</span>${starsShort(d)}</span></div>`;
      const safeCls = d.synthesizable && (!d.lost || !d.lost.length);
      parts.push(`<button class="rec-suggest ${safeCls ? "safe" : "risk"}" data-build-rec="${i}" title="点击计算合成路径 / 查询缺失材料">
        ${fs}
        <div class="rec-tags">${tags.join("")}</div>
      </button>`);
    });
    parts.push(`</div>`);
    box.innerHTML = parts.join("");
  }

  function renderRecommendations() {
    const box = $("#recBody");
    const meta = $("#recMeta");
    const list = state.recommendations || [];
    if (!state.inventory.length) {
      meta.textContent = "";
      box.innerHTML = `<div class="muted">还没有导入船员。先在「我的船员」从账号导入或导入 JSON，这里会自动推荐可立即合成的目标。</div>`;
      return;
    }
    if (!list.length) {
      meta.textContent = "";
      const n0 = state.buildRecGenericNote ? `<div class="alert ok" style="margin:0 0 8px">${esc(state.buildRecGenericNote)}</div>` : "";
      box.innerHTML = n0 + `<div class="muted">当前库存里没有可以立即两两合成的组合（可能没有成对的配方，或相关船员被设为「保留」）。你仍可在下方手动选择目标船员计算多步路径。</div>`;
      return;
    }
    const noteHtml = state.buildRecGenericNote ? `<div class="alert ok" style="margin:0 0 8px">${esc(state.buildRecGenericNote)}</div>` : "";
    meta.textContent = `共 ${list.length} 条推荐 · 优先「用多余重复的船员合成新船员」· 各推荐之间不重复占用同一份船员`;
    box.innerHTML = noteHtml + `<div class="rec-grid">` + list.map((r, i) => {
      const t = r.target;
      const tagNew = r.target_owned === 0
        ? `<span class="rec-tag new">新船员</span>`
        : `<span class="rec-tag owned">已拥有 ×${r.target_owned}</span>`;
      const tagDup = r.duplicates_only
        ? `<span class="rec-tag safe">只用多余重复 · 每种至少还剩 1 份</span>`
        : `<span class="rec-tag risk">将消耗唯一一份：${r.singletons.map((s) => esc(dispName(s))).join("、")}</span>`;
      return `<button class="rec-suggest ${r.duplicates_only ? "safe" : "risk"}" data-rec="${i}" title="点击查看并计算这条合成路径">
        <div class="rec-formula">${chip(r.a)}<span class="plus">＋</span>${chip(r.b)}<span class="arrow">→</span><span class="rec-target">${avatar(t, "md")}${badge(t)}<span class="nm">${esc(dispName(t))}</span>${starsShort(t)}</span></div>
        <div class="rec-tags">${tagNew}${tagDup}</div>
      </button>`;
    }).join("") + `</div>`;
  }

  // ---------------- 目标选择 ----------------
  // 合成目标只展示 3★ / 4★ / 5★ / 7★（1★ / 2★ / 6★ 不出现在目标选择里）
  const TARGET_STARS = [3, 4, 5, 7];

  function targetCandidates() {
    return state.producible.filter((d) => TARGET_STARS.includes(d.star));
  }

  function renderTargetStarPills() {
    const box = $("#targetStars");
    if (!box) return;
    const cands = targetCandidates();
    const counts = {};
    for (const d of cands) counts[d.star] = (counts[d.star] || 0) + 1;
    const parts = [`<button class="star-pill ${state.targetStar === 0 ? "active" : ""}" data-star="0">全部 <em>${cands.length}</em></button>`];
    for (const st of TARGET_STARS) {
      parts.push(`<button class="star-pill ${state.targetStar === st ? "active" : ""}" data-star="${st}" title="${st} 星"><span class="stars">${"★".repeat(st)}</span> <em>${counts[st] || 0}</em></button>`);
    }
    box.innerHTML = parts.join("");
  }

  function renderTargetSuggest() {
    const input = $("#targetSearch");
    const box = $("#targetSuggest");
    const star = state.targetStar || 0;
    let raw = input.value.trim();
    // 聚焦时如果输入框里还是已选中的目标名字，就当作没输入，展示完整列表方便重新选择
    if (state.selectedTargetId != null) {
      const sd = state.byId.get(state.selectedTargetId);
      if (sd && (raw === dispName(sd) || raw === enName(sd) || raw === sd.name)) raw = "";
    }
    const q = raw.toLowerCase();
    let list = targetCandidates().filter((d) => (star === 0 || d.star === star) && matchDesign(d, q));
    const total = list.length;
    list = list.slice(0, 300);
    if (!list.length) {
      box.innerHTML = `<div class="inv-empty">${star ? "该星级" : "没有"}可合成的匹配船员</div>`;
    } else {
      box.innerHTML = `<div class="suggest-head"><span>可合成船员 ${total} 名${star ? `（${"★".repeat(star)}）` : ""}${q ? `，匹配“${esc(input.value.trim())}”` : ""}</span><span class="muted">点击选择</span></div>` +
        list.map((d) => `<div class="item" data-target="${d.id}">${avatar(d, "sm")}${badge(d)}<span class="nm">${esc(dispName(d))}</span> ${enSubHtml(d)} ${starsShort(d)}</div>`).join("");
    }
    box.classList.remove("hidden");
  }

  function selectTarget(id, silent = false) {
    const d = state.byId.get(Number(id));
    if (!d) return;
    state.selectedTargetId = d.id;
    $("#targetSearch").value = dispName(d);
    $("#targetSuggest").classList.add("hidden");
    $("#targetSelected").classList.remove("muted");
    $("#targetSelected").innerHTML = `已选择：${avatar(d, "md")} ${badge(d)} <span class="chosen">${esc(dispName(d))}</span> ${enSubHtml(d)} ${stars(d)}`;
    $("#solveBtn").disabled = false;
    if (!silent) { savePrefs(); renderTargetStarPills && renderTargetStarPills(); }
  }

  // ---------------- 求解与结果 ----------------
  async function solve() {
    if (!state.selectedTargetId) return;
    const want = Math.max(1, Number($("#wantInput").value) || 1);
    const btn = $("#solveBtn");
    btn.disabled = true;
    btn.textContent = "计算中…";
    try {
      const resp = await fetch("/api/synthesis/solve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inventory: state.inventory.map((r) => ({ design_id: r.design_id, count: r.count, reserved: r.reserved })),
          target_id: state.selectedTargetId,
          want,
        }),
      });
      if (!resp.ok) throw new Error(`请求失败 (${resp.status})`);
      state.lastResult = await resp.json();
      renderResult();
    } catch (e) {
      $("#resultBody").innerHTML = `<div class="alert err">计算出错：${esc(e.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "计算最优路径";
    }
  }

  async function queryMissing() {
    const r = state.lastResult;
    const box = $("#missingBox");
    if (!r || !box) return;
    box.innerHTML = `<div class="muted" style="margin-top:10px">正在分析缺口…</div>`;
    try {
      const resp = await fetch("/api/synthesis/missing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inventory: state.inventory.map((x) => ({ design_id: x.design_id, count: x.count, reserved: x.reserved })), target_id: r.target.id, want: r.want }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.reason || data.detail || "查询失败");
      renderMissing(data);
    } catch (e) {
      box.innerHTML = `<div class="alert err" style="margin-top:10px">查询缺失材料失败：${esc(e.message)}</div>`;
    }
  }

  function renderMissing(data) {
    const box = $("#missingBox");
    if (!box) return;
    const missing = data.missing || [];
    const parts = [];
    if (!missing.length) {
      parts.push(`<div class="alert ok" style="margin-top:10px">没有缺失的船员材料（检查是否有被「保留」锁定的船员）。</div>`);
      box.innerHTML = parts.join("");
      return;
    }
    parts.push(`<div class="missing-panel">
      <div class="missing-title">合成目标 ${chip(data.target)} ×${data.want} 还缺 <b>${data.total_missing}</b> 名船员材料：</div>
      <div class="missing-cards">`);
    for (const m of missing) {
      parts.push(`<button class="missing-card" data-missing-crew="${m.id}" title="点击查看 ${esc(dispName(m))} 的资料与合成配方">
        ${avatar(m, "md")}
        <div class="missing-card-body">
          <div class="missing-card-name">${badge(m)} <b>${esc(dispName(m))}</b> ${starsShort(m)}</div>
          <div class="muted">已有 ${m.owned} 名 · 还缺 <b class="lack-num">×${m.short}</b></div>
        </div>
        <span class="muted">查看 →</span>
      </button>`);
    }
    parts.push(`</div>`);
    if ((data.steps || []).length) {
      parts.push(`<div class="missing-steps-title muted">补齐上述材料后，可按以下 ${data.steps.length} 步合成（供参考）：</div><div class="missing-steps">`);
      parts.push(data.steps.map((st, i) => `<span class="missing-step"><i>${i + 1}.</i> ${esc(dispName(st.a))} ＋ ${esc(dispName(st.b))} → <b>${esc(dispName(st.to))}</b></span>`).join(""));
      parts.push(`</div>`);
    }
    parts.push(`</div>`);
    box.innerHTML = parts.join("");
  }

  function renderResult() {
    const r = state.lastResult;
    const box = $("#resultBody");
    const meta = $("#resultMeta");
    if (!r) {
      box.innerHTML = `<div class="empty">在左侧录入你的船员，选择目标船员后点击「计算最优路径」。</div>`;
      meta.textContent = "";
      return;
    }
    if (!r.feasible) {
      meta.textContent = "";
      const canQuery = (r.reason || "").includes("库存不足");
      box.innerHTML = `<div class="alert err">无法合成「${esc(dispName(r.target))}」×${r.want}：${esc(r.reason || "未知原因")}</div>` +
        (canQuery ? `<div class="missing-query-bar"><button class="btn primary" id="queryMissingBtn">查询缺失材料 →</button><span class="muted">看看还缺哪些船员、各缺几个（会给出补齐后的合成步骤）</span></div><div id="missingBox"></div>` : "");
      return;
    }
    meta.textContent = `共 ${r.total_steps} 步 · 目标 ${dispName(r.target)}`;
    const parts = [];
    parts.push(`<div class="alert ok">已找到合成路径：用 ${r.total_steps} 步新合成 ${chip(r.target)} ×${r.want}。</div>`);
    if (r.lost_designs.length) {
      parts.push(
        `<div class="alert warn">为了完成合成，以下船员的可用份数会被用完（如不想消耗请先到「我的船员」点「保留」或补充库存）：<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${r.lost_designs.map((d) => chip(d)).join("")}</div></div>`
      );
    }
    parts.push(`<div class="summary-row">
      <div class="stat"><div class="k">总步数</div><div class="v">${r.total_steps}</div></div>
      <div class="stat"><div class="k">新合成</div><div class="v">${r.want} × ${esc(dispName(r.target))}</div></div>
      <div class="stat"><div class="k">库存变化种类</div><div class="v">${r.final_changes.length}</div></div>
    </div>`);
    parts.push(`<h4 class="sec-title">操作步骤（按档位从低到高执行）</h4><div class="steps">`);
    parts.push(
      r.steps
        .map((s) => `<div class="step">
            <span class="no">#${s.index}</span>
            ${chip(s.a)}<span class="plus">＋</span>${chip(s.b)}<span class="arrow">→</span>${chip(s.to)}
          </div>`)
        .join("")
    );
    parts.push(`</div>`);
    if (r.final_changes.length) {
      parts.push(`<h4 class="sec-title">合成后库存变化</h4>`);
      parts.push(`<table class="changes"><thead><tr><th>船员</th><th>原有</th><th>合成后</th><th>保留数</th></tr></thead><tbody>`);
      parts.push(
        r.final_changes
          .map((c) => {
            const cls = c.after > c.before ? "up" : c.after < c.before ? "down" : "";
            return `<tr><td><span class="cell-crew">${avatar(c, "sm")}${badge(c)} ${esc(dispName(c))} ${starsShort(c)}</span></td><td class="num">${c.before}</td><td class="num ${cls}">${c.after}</td><td class="num">${c.reserved || 0}</td></tr>`;
          })
          .join("")
      );
      parts.push(`</tbody></table>`);
    }
    box.innerHTML = parts.join("");
  }

  // ---------------- 图鉴 ----------------
  function renderCodexStarPills() {
    const counts = {};
    for (const d of state.designs) {
      const s = d.star || 0;
      counts[s] = (counts[s] || 0) + 1;
    }
    counts.total = state.designs.length;
    $("#codexStars").innerHTML = starPillsHtml(state.codexStar, counts);
  }

  function renderCodexList() {
    const q = $("#codexSearch").value.trim().toLowerCase();
    const star = state.codexStar;
    const team = $("#codexTeam").value;
    const onlyProd = $("#codexProducible").checked;
    const list = state.designs.filter((d) => {
      if (star && d.star !== star) return false;
      if (team === "__none__" && d.team_name) return false;
      if (team && team !== "__none__" && d.team_name !== team) return false;
      if (onlyProd && !d.producible) return false;
      if (!matchDesign(d, q)) return false;
      return true;
    });
    $("#codexCount").textContent = `共 ${list.length} 名`;
    $("#codexList").innerHTML = list
      .map(
        (d) => `<div class="pick-row ${d.id === state.codexSelectedId ? "active" : ""}" data-codex="${d.id}">
          ${avatar(d, "sm")}
          <span class="name-wrap"><span class="name">${esc(dispName(d))}</span> ${enSubHtml(d)}</span>
          ${d.team_name ? `<span class="team-tag" title="团队：${esc(d.team_name)}">${esc(d.team_name)}</span>` : ""}
          ${starsShort(d)}
        </div>`
      )
      .join("");
  }

  function statsHtml(stats) {
    if (!stats) return "";
    const cells = STAT_LABELS.map(([k, label]) => `<div class="stat-cell"><span class="k">${label}</span><span class="v">${esc(stats[k] || "—")}</span></div>`).join("");
    return `<div class="stat-grid">${cells}</div>`;
  }

  function skillHtml(skill) {
    if (!skill || (!skill.name_cn && !skill.desc)) return `<div class="no-recipe">该船员没有特殊技能。</div>`;
    const nameLine = `<div class="skill-name">${esc(skill.name_cn || "")}${skill.name_en ? ` <span class="en-name">/ ${esc(skill.name_en)}</span>` : ""}</div>`;
    const strength = skill.strength ? `<div class="muted">技能强度（初 / 满）：${esc(skill.strength)}</div>` : "";
    let desc = "";
    if (skill.desc) desc += `<div class="desc-line"><span class="desc-tag">当前</span>${esc(skill.desc)}</div>`;
    if (skill.desc_max) desc += `<div class="desc-line"><span class="desc-tag max">上限</span>${esc(skill.desc_max)}</div>`;
    return `<div class="skill-box">${nameLine}${strength}${desc}</div>`;
  }

  function teamHtml(detail) {
    if (!detail.team_name || !detail.team) return `<div class="no-recipe">该船员没有团队 / 收集效果。</div>`;
    const t = detail.team;
    const members = (detail.team_members || [])
      .map((m) => `<button class="link-btn member-chip" data-goto="${m.id}">${avatar(m, "xs")}${esc(dispName(m))}</button>`)
      .join("");
    return `<div class="team-box">
      <div class="team-head"><span class="team-tag big">${esc(detail.team_name)}</span><span class="muted">${esc(t.size || "")}</span></div>
      <div class="desc-line"><span class="desc-tag">效果</span>${esc(t.effect || "—")}</div>
      <div class="desc-line"><span class="desc-tag">触发</span>${esc(t.trigger || "—")}</div>
      <div class="desc-line"><span class="desc-tag">机制</span>${esc(t.mechanics || "—")}</div>
      ${members ? `<div class="team-members"><div class="muted" style="margin-bottom:4px">同团队成员（点击查看）：</div><div class="member-list">${members}</div></div>` : ""}
    </div>`;
  }

  function recipeItemProduce(p, d) {
    const a = designOf(p.a), b = designOf(p.b);
    return `<div class="recipe-item">
      <button class="link-btn" data-goto="${a.id}">${avatar(a, "xs")}${esc(dispName(a))}</button>
      <span>＋</span>
      <button class="link-btn" data-goto="${b.id}">${avatar(b, "xs")}${esc(dispName(b))}</button>
      <span>→</span><span class="nm">${esc(dispName(d))}</span>
    </div>`;
  }
  function recipeItemUse(p, d) {
    const other = p.a === p.b ? p.a : p.a === d.id ? p.b : p.a;
    const o = designOf(other), to = designOf(p.to);
    return `<div class="recipe-item">
      <span class="nm">${esc(dispName(d))}</span><span>＋</span>
      <button class="link-btn" data-goto="${o.id}">${avatar(o, "xs")}${esc(dispName(o))}</button>
      <span>→</span>
      <button class="link-btn" data-goto="${to.id}">${avatar(to, "xs")}${esc(dispName(to))}</button>
    </div>`;
  }

  async function showCodexDetail(id) {
    const d = state.byId.get(Number(id));
    if (!d) return;
    state.codexSelectedId = d.id;
    renderCodexList();
    const box = $("#codexDetail");
    box.innerHTML = `<div class="empty">加载资料中…</div>`;
    let rec;
    try {
      if (!state.codexRecipesCache.has(d.id)) {
        const resp = await fetch(`/api/crew/${d.id}/recipes`);
        if (!resp.ok) throw new Error("加载失败");
        state.codexRecipesCache.set(d.id, await resp.json());
      }
      rec = state.codexRecipesCache.get(d.id);
    } catch (e) {
      box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`;
      return;
    }
    const detail = rec.detail || {};
    const html = [];
    html.push(`<div class="detail-head">${avatar(d, "lg")}<div>
      <h3>${esc(dispName(d))} ${badge(d)} ${stars(d)}</h3>
      <div class="en-name" style="font-size:14px">${esc(enName(d))}</div>
      <div class="meta">
        <span>编号：${d.id}</span>
        ${d.tier ? `<span>合成链第 ${d.tier} 档</span>` : ""}
        ${d.min_ship_level ? `<span>最小船等级：${d.min_ship_level}</span>` : ""}
        <span>${d.producible ? "可合成" : "不可合成"}</span>
      </div>
    </div></div>`);

    html.push(`<h4>属性（初始 / 满级）</h4>`);
    html.push(statsHtml(detail.stats));

    html.push(`<h4>技能</h4>`);
    html.push(skillHtml(detail.skill));

    html.push(`<h4>团队效果</h4>`);
    html.push(teamHtml(detail));

    html.push(`<h4>如何合成出来（作为产物，共 ${rec.produce.length} 种配方）</h4>`);
    if (!rec.produce.length) {
      html.push(`<div class="no-recipe">${d.rarity === "Special" || d.rarity === "Common" ? "该稀有度不参与合成。" : "没有可用的合成配方（不可合成）。"}</div>`);
    } else {
      html.push(`<div class="recipe-list" id="produceList">${rec.produce.slice(0, 100).map((p) => recipeItemProduce(p, d)).join("")}</div>`);
      if (rec.produce.length > 100) html.push(`<div style="margin-top:6px"><button class="btn tiny" id="showAllProduce">显示全部 ${rec.produce.length} 条</button></div>`);
    }

    html.push(`<h4>可以作为材料合成（共 ${rec.use.length} 种配方）</h4>`);
    if (!rec.use.length) {
      html.push(`<div class="no-recipe">${d.rarity === "Legendary" || d.rarity === "Special" ? "该稀有度不能作为合成材料。" : "没有以它为材料的配方。"}</div>`);
    } else {
      html.push(`<div class="recipe-list" id="useList">${rec.use.slice(0, 100).map((p) => recipeItemUse(p, d)).join("")}</div>`);
      if (rec.use.length > 100) html.push(`<div style="margin-top:6px"><button class="btn tiny" id="showAllUse">显示全部 ${rec.use.length} 条</button></div>`);
    }
    box.innerHTML = html.join("");

    const allBtn = $("#showAllProduce", box);
    if (allBtn) {
      allBtn.addEventListener("click", () => {
        $("#produceList", box).innerHTML = rec.produce.map((p) => recipeItemProduce(p, d)).join("");
        allBtn.remove();
      });
    }
    const allBtn2 = $("#showAllUse", box);
    if (allBtn2) {
      allBtn2.addEventListener("click", () => {
        $("#useList", box).innerHTML = rec.use.map((p) => recipeItemUse(p, d)).join("");
        allBtn2.remove();
      });
    }
  }

  // ---------------- 流派参考（结构化流派 + 成型进度） ----------------
  let buildsLoading = null;

  async function loadBuilds() {
    if (state.buildsData) return;
    if (buildsLoading) return buildsLoading;
    buildsLoading = (async () => {
      try {
        const resp = await fetch("/api/builds");
        if (!resp.ok) throw new Error("加载失败");
        state.buildsData = await resp.json();
        try { await ensureTeams(); } catch (e) { /* 团队数据加载失败不影响流派显示 */ }
        const note = $("#buildsNote");
        if (note && state.buildsData.note) note.textContent = state.buildsData.note;
        renderBuildsHome();
      } catch (e) {
        $("#buildsSections").innerHTML = `<div class="alert err">加载流派数据失败：${esc(e.message)}</div>`;
      } finally {
        buildsLoading = null;
      }
    })();
    return buildsLoading;
  }

  function ownedCount(designId) {
    if (!designId) return 0;
    const row = state.inventory.find((r) => r.design_id === Number(designId));
    return row ? row.count : 0;
  }

  /** 按顺序分配库存，计算一个流派的需求满足情况。 */
  function computeBuildProgress(build) {
    const remaining = new Map(state.inventory.map((r) => [r.design_id, r.count]));
    let need = 0, satisfied = 0, untracked = 0, trackedItems = 0;
    const missing = new Map(); // design_id -> {name, short}
    const groups = [];
    for (const g of build.requirements || []) {
      let gNeed = 0, gGot = 0, gUntracked = 0;
      const items = [];
      for (const it of g.items) {
        const id = it.design_id != null ? Number(it.design_id) : null;
        const owned = id != null ? (state.inventory.find((r) => r.design_id === id)?.count || 0) : null;
        let got = 0;
        if (id != null && DEFAULT_OWNED_IDS.has(id)) {
          // 默认拥有（船长）：始终计为已满足，不算缺失
          got = it.count;
          need += it.count;
          satisfied += got;
          gNeed += it.count;
          gGot += got;
          trackedItems += 1;
        } else if (id != null) {
          const rem = remaining.get(id) || 0;
          got = Math.min(rem, it.count);
          remaining.set(id, rem - got);
          need += it.count;
          satisfied += got;
          gNeed += it.count;
          gGot += got;
          trackedItems += 1;
          if (got < it.count) {
            const prev = missing.get(id) || { name: dispName(designOf(id)), short: 0 };
            prev.short += it.count - got;
            missing.set(id, prev);
          }
        } else {
          untracked += it.count;
          gUntracked += it.count;
        }
        items.push({ ...it, design: id != null ? designOf(id) : null, owned, got, short: id != null ? it.count - got : 0, tracked: id != null });
      }
      groups.push({ role: g.role, total: g.total, need: gNeed, got: gGot, untracked: gUntracked, items });
    }
    const pct = need > 0 ? Math.round((satisfied / need) * 100) : 0;
    return { need, satisfied, untracked, trackedItems, pct, complete: need > 0 && satisfied >= need, missing: [...missing.values()], groups };
  }

  function progressBarHtml(pct, cls = "") {
    return `<div class="prog-bar ${cls}"><span style="width:${Math.max(0, Math.min(100, pct))}%"></span></div>`;
  }

  function buildCrewIds(build) {
    const ids = new Set();
    for (const g of build.requirements || []) for (const it of g.items) if (it.design_id != null) ids.add(Number(it.design_id));
    return ids;
  }

  /** 计算一个流派阵容（不同船员）对应哪些团队羁绊、是否激活。 */
  function bondsForBuild(build) {
    const ids = buildCrewIds(build);
    const out = [];
    for (const team of state.teams) {
      const inLineup = (team.members || []).filter((m) => ids.has(m.id));
      if (!inLineup.length) continue;
      const [min, max] = parseTeamRange(team.size);
      const pm = parseTeamMechanics(team.mechanics);
      const n = inLineup.length;
      out.push({ team, inLineup, n, min, max, pm, active: n >= min });
    }
    out.sort((a, b) => (Number(b.active) - Number(a.active)) || (b.n - a.n) || a.team.name.localeCompare(b.team.name));
    return out;
  }

  function buildBondCardHtml(info) {
    const { team, inLineup, n, min, max, pm, active } = info;
    const ownedSet = new Set(state.inventory.filter((r) => r.count > 0).map((r) => r.design_id));
    DEFAULT_OWNED_IDS.forEach((id) => ownedSet.add(id));
    const ownedIn = inLineup.filter((m) => ownedSet.has(m.id)).length;
    const capped = Math.min(n, max);
    const pct = max > min ? Math.round(((capped - min) / (max - min)) * 100) : 100;
    const status = active
      ? (n >= max ? `<span class="req-status ok">✓ 已激活 · 最高档</span>` : `<span class="req-status ok">✓ 可激活（第 ${capped} 档）</span>`)
      : `<span class="req-status short">差 ${min - n} 人激活</span>`;
    const members = inLineup.map((m) => `<button class="link-btn member-chip ${ownedSet.has(m.id) ? "have" : "lack"}" data-build-crew="${m.id}" title="${ownedSet.has(m.id) ? "已拥有" : "未拥有"}">${avatar(m, "xs")}${esc(dispName(m))}${ownedSet.has(m.id) ? " ✓" : ""}</button>`).join("");
    return `<div class="bond-card compact ${active ? "active" : "inactive"}">
      <div class="bond-head"><div><div class="bond-name">${esc(team.name)}</div><div class="muted">${esc(team.size || "")}</div></div>${status}</div>
      <div class="bond-count"><span>流派阵容有效人数</span><b>${n} 人</b></div>
      ${active
        ? `<div class="bond-status-line max">流派阵容可激活此羁绊 <span class="muted">效果：${esc(tierEffectText(pm, capped, min) || team.effect || "—")}</span></div>`
        : `<div class="bond-status-line lack">该流派名单中只有 ${n} 名${esc(team.name)}船员，还需 ${min - n} 名才激活（激活需 ${min} 名不同船员）</div>`}
      ${n < max && active ? `<div class="bond-prog"><div class="prog-bar"><span style="width:${pct}%"></span></div><div class="bond-prog-text"><span>当前 ${n} 人</span><span>最高档 ${max} 人</span></div></div>` : ""}
      <div class="bond-members"><span class="muted">阵容成员（我的库存：${ownedIn}/${n}）：</span>${members}</div>
    </div>`;
  }

  function renderBuildsHome() {
    const data = state.buildsData;
    if (!data) return;
    const stages = ["10级过渡", "14级转型"];
    const html = [];
    for (const stage of stages) {
      const list = (data.builds || []).filter((b) => b.stage === stage);
      if (!list.length) continue;
      html.push(`<div class="builds-stage-title">${esc(stage)}${stage === "14级转型" ? `<span class="muted">（由 10 级流派转型）</span>` : ""}</div>`);
      html.push(`<div class="builds-grid">`);
      for (const b of list) {
        const prog = computeBuildProgress(b);
        const hasReq = (b.requirements || []).length > 0;
        html.push(`<div class="build-card" data-build="${esc(b.id)}">
          <div class="build-card-head"><span class="build-name">${esc(b.name)}</span><span class="team-tag">${esc(b.tag || b.stage)}</span></div>
          <div class="build-summary">${esc(b.summary || "")}</div>
          ${b.parent || b.cons ? `<div class="build-meta">${b.parent ? `<span>来自：${esc(b.parent)}</span>` : ""}${b.cons ? `<span class="cons" title="${esc(b.cons)}">注意：${esc(b.cons)}</span>` : ""}</div>` : ""}
          <div class="build-card-foot">
            ${hasReq
              ? `<div class="build-prog">
                   <div class="build-prog-text"><span>需要 ${prog.need + prog.untracked} 名船员</span><b>${prog.pct}%</b></div>
                   ${progressBarHtml(prog.pct, prog.complete ? "done" : "")}
                   <div class="muted">已满足 ${prog.satisfied}/${prog.need}（已匹配图鉴）${prog.untracked ? ` · 另有 ${prog.untracked} 名未匹配/借用` : ""}</div>
                 </div>`
              : `<div class="muted">无固定船员搭配（房间/个人搭配为主）</div>`}
          </div>
        </div>`);
      }
      html.push(`</div>`);
    }
    $("#buildsSections").innerHTML = html.join("");

    // 过渡船员推荐
    const recs = data.transitional_recs || {};
    const parts = [];
    const recRow = (r) => {
      const d = r.design_id != null ? designOf(r.design_id) : null;
      const owned = r.design_id != null ? ownedCount(r.design_id) : null;
      return `<div class="rec-item">
        ${d ? avatar(d, "md") : `<span class="rec-placeholder">?</span>`}
        <div class="rec-body">
          <div class="rec-name">${d ? `<button class="link-btn" data-rec-crew="${d.id}"><b>${esc(dispName(d))}</b></button> ${badge(d)} ${starsShort(d)}` : `<b>${esc(r.name)}</b> <span class="muted">未匹配图鉴</span>`}
            ${owned != null ? `<span class="owned-tag ${owned > 0 ? "have" : ""}">${owned > 0 ? `已拥有 ×${owned}` : "未拥有"}</span>` : ""}
          </div>
          <div class="muted">${esc(r.reason || "")}</div>
        </div>
      </div>`;
    };
    if ((recs.common_4star || []).length || (recs.common_5star || []).length) {
      parts.push(`<div class="card rec-card"><div class="card-head"><h2>推荐过渡船员</h2><span class="muted">所有流派通用</span></div>`);
      if ((recs.common_4star || []).length) parts.push(`<div class="rec-sub">4★ 过渡推荐</div>${recs.common_4star.map(recRow).join("")}`);
      if ((recs.common_5star || []).length) parts.push(`<div class="rec-sub">5★ 推荐（可用的毕业 / 过渡）</div>${recs.common_5star.map(recRow).join("")}`);
      parts.push(`</div>`);
    }
    if (recs.by_build) {
      const buildName = (k) => (data.builds.find((b) => b.id === k) || {}).name || k;
      parts.push(`<div class="card rec-card"><div class="card-head"><h2>各 10 级流派专属过渡 4★</h2></div>`);
      for (const [k, list] of Object.entries(recs.by_build)) {
        if (!list.length) continue;
        parts.push(`<div class="rec-sub">${esc(buildName(k))}</div>${list.map(recRow).join("")}`);
      }
      parts.push(`</div>`);
    }
    $("#transitionalRecs").innerHTML = parts.join("");
  }

  function buildItemRowHex(it, progItem) {
    // 未使用
  }

  function renderBuildDetail(buildId) {
    const data = state.buildsData;
    const b = (data?.builds || []).find((x) => x.id === buildId);
    if (!b) { showBuildsHome(); return; }
    state.currentBuildId = buildId;
    $("#guideHome").classList.add("hidden");
    $("#guideDetail").classList.remove("hidden");
    const prog = computeBuildProgress(b);
    const hasReq = (b.requirements || []).length > 0;
    const out = [];
    out.push(`<div class="build-detail-top"><button class="btn" id="buildBack">← 返回所有流派</button><button class="btn primary" id="openRecForBuild" data-rec-for="${esc(b.id)}" style="margin-left:8px">查看该流派的推荐合成路径 →</button><button class="btn" id="openPlanForBuild" data-plan-for="${esc(b.id)}" style="margin-left:8px">为该流派生成合成计划 →</button></div>`);
    out.push(`<div class="card build-detail-head">
      <div class="card-head"><h2>${esc(b.name)} <span class="team-tag" style="margin-left:6px">${esc(b.tag || b.stage)}</span></h2>
      <span class="muted">${esc(b.stage)}${b.parent ? ` · 来自：${esc(b.parent)}` : ""}</span></div>
      <p class="build-desc">${esc(b.summary || "")}</p>
      ${b.cons ? `<div class="build-cons"><b>缺点：</b>${esc(b.cons)}</div>` : ""}
      ${b.room ? `<div class="build-room"><b>主要房间搭配：</b>${esc(b.room)}</div>` : ""}
    </div>`);

    // 进度卡片
    if (hasReq) {
      out.push(`<div class="card build-progress-card">
        <div class="card-head"><h2>流派成型进度</h2><span class="muted">按「我的船员」当前库存统计</span></div>
        <div class="prog-big">
          <div class="prog-num ${prog.complete ? "done" : ""}">${prog.pct}%</div>
          <div class="prog-main">
            ${progressBarHtml(prog.pct, prog.complete ? "done" : "")}
            <div class="muted" style="margin-top:6px">已满足 <b>${prog.satisfied}</b> / <b>${prog.need}</b> 名（已匹配图鉴的船员）${prog.untracked ? `；另有 <b>${prog.untracked}</b> 名未匹配图鉴或需要借用，未计入进度` : ""}</div>
          </div>
        </div>
        ${state.inventory.length
          ? (prog.missing.length
              ? `<div class="missing-box"><b>还差：</b>${prog.missing.map((m) => `<span class="missing-chip">${esc(m.name)} ×${m.short}</span>`).join("")}</div>`
              : `<div class="alert ok" style="margin-top:10px">已匹配图鉴的船员全部满足！${prog.untracked ? "其余未匹配/借用项请自行核对。" : ""}</div>`)
          : `<div class="alert warn" style="margin-top:10px">你的「我的船员」库存为空，进度为 0%。先去录入或登录导入船员，这里会自动显示成型进度。<button class="btn tiny" id="goCrewFromBuild" style="margin-left:8px">去「我的船员」→</button></div>`}
      </div>`);
    }

    // 流派对应的派系羁绊
    if (hasReq) {
      const infos = bondsForBuild(b);
      if (infos.length) {
        const act = infos.filter((x) => x.active).length;
        out.push(`<h3 class="build-sec">流派对应的派系羁绊 <span class="muted" style="font-weight:400">按该流派阵容的不同船员计数 · 可激活 ${act} / ${infos.length} 项</span></h3>`);
        out.push(`<div class="bonds-grid compact">${infos.map(buildBondCardHtml).join("")}</div>`);
        out.push(`<div style="margin-top:8px"><button class="btn tiny" id="openBondsForBuild" data-bonds-for="${esc(b.id)}">在「派系羁绊」中查看该流派 →</button></div>`);
      }
    }

    // 需要船员
    if (hasReq) {
      out.push(`<h3 class="build-sec">需要的船员（共 ${prog.need + prog.untracked} 名）</h3>`);
      for (const g of prog.groups) {
        const gPct = g.need > 0 ? Math.round((g.got / g.need) * 100) : 0;
        out.push(`<div class="card build-group-card">
          <div class="card-head"><h2>${esc(g.role)} <span class="muted">需要 ${g.total} 名</span></h2>
          <span class="muted">${g.need > 0 ? `已满足 ${g.got}/${g.need}（${gPct}%）` : g.untracked ? `${g.untracked} 名未匹配/借用` : ""}</span></div>
          <div class="req-rows">`);
        for (const it of g.items) {
          const d = it.design;
          const status = !it.tracked
            ? `<span class="req-status na">${esc(it.note || "未匹配图鉴")}</span>`
            : it.short === 0
              ? `<span class="req-status ok">✓ 已满足</span>`
              : `<span class="req-status short">差 ${it.short} 名</span>`;
          const nameHtml = d
            ? `<button class="link-btn req-crew" data-build-crew="${d.id}">${avatar(d, "sm")}<span class="nm">${esc(dispName(d))}</span></button> ${badge(d)} ${starsShort(d)}`
            : `<span class="req-untracked-name">${esc(it.name)}</span>`;
          out.push(`<div class="req-row">
            <div class="req-name">${nameHtml}${it.note && it.tracked ? ` <span class="muted">（${esc(it.note)}）</span>` : ""}</div>
            <div class="req-nums">${it.tracked ? `<span>需要 <b>×${it.count}</b></span><span class="owned enough">${DEFAULT_OWNED_IDS.has(it.design_id) ? (it.owned > 0 ? `已有 ×${it.owned}` : "默认拥有") : `已有 ×${it.owned}`}</span>` : `<span>需要 <b>×${it.count}</b></span><span class="muted">不计入进度</span>`}${status}</div>
          </div>`);
        }
        out.push(`</div></div>`);
      }
    }

    // 传人等可选方案
    for (const v of b.variants || []) {
      out.push(`<h3 class="build-sec">${esc(v.title)}</h3><div class="variant-opts">`);
      for (const opt of v.options || []) {
        const rows = opt.items.map((it) => {
          const d = it.design_id != null ? designOf(it.design_id) : null;
          const owned = d ? ownedCount(d.id) : null;
          const okCls = owned == null ? "" : owned >= it.count ? "ok" : "short";
          return `<div class="variant-item">
            ${d ? `<button class="link-btn req-crew" data-build-crew="${d.id}">${avatar(d, "xs")}<span class="nm">${esc(dispName(d))}</span></button> ${badge(d)}` : `<span class="req-untracked-name">${esc(it.name)}</span>`}
            <span>×${it.count}</span>
            ${it.note ? `<span class="muted">（${esc(it.note)}）</span>` : ""}
            ${owned != null ? `<span class="req-status ${okCls === "ok" ? "ok" : "short"}">${owned >= it.count ? "已满足" : `已有 ${owned}`}</span>` : ""}
          </div>`;
        }).join("");
        out.push(`<div class="card variant-card"><div class="variant-title">${esc(opt.label)}</div>${rows}</div>`);
      }
      out.push(`</div>`);
    }

    if (b.notes) out.push(`<div class="card build-note-card"><b>说明：</b>${esc(b.notes)}</div>`);

    // 该流派的推荐过渡船员（10级流派）
    const recs = data.transitional_recs || {};
    if (b.rec_build_key) {
      const list = (recs.by_build && recs.by_build[b.rec_build_key]) || [];
      const recRow = (r) => {
        const d = r.design_id != null ? designOf(r.design_id) : null;
        const owned = r.design_id != null ? ownedCount(r.design_id) : null;
        return `<div class="rec-item">
          ${d ? avatar(d, "md") : `<span class="rec-placeholder">?</span>`}
          <div class="rec-body"><div class="rec-name">${d ? `<button class="link-btn" data-build-crew="${d.id}"><b>${esc(dispName(d))}</b></button> ${badge(d)} ${starsShort(d)}` : `<b>${esc(r.name)}</b> <span class="muted">未匹配图鉴</span>`}${owned != null ? `<span class="owned-tag ${owned > 0 ? "have" : ""}">${owned > 0 ? `已拥有 ×${owned}` : "未拥有"}</span>` : ""}</div>
          <div class="muted">${esc(r.reason || "")}</div></div></div>`;
      };
      out.push(`<h3 class="build-sec">推荐过渡船员（本流派）</h3><div class="card rec-card">${list.map(recRow).join("")}
        ${(recs.common_4star || []).length ? `<div class="rec-sub">全流派通用 4★ 过渡</div>${recs.common_4star.map(recRow).join("")}` : ""}
        ${(recs.common_5star || []).length ? `<div class="rec-sub">全流派通用 5★ 推荐</div>${recs.common_5star.map(recRow).join("")}` : ""}
      </div>`);
    }

    $("#guideDetail").innerHTML = out.join("");
    if (state.currentScrollY != null) window.scrollTo(0, 0);
  }

  function showBuildsHome() {
    state.currentBuildId = null;
    $("#guideDetail").classList.add("hidden");
    $("#guideHome").classList.remove("hidden");
    renderBuildsHome();
  }

  function openBuild(id) {
    // 与「合成计算 → 推荐合成」联动：选择流派后，合成计算的推荐自动切到该流派的缺口路径
    const b = (state.buildsData?.builds || []).find((x) => x.id === id);
    if (b) {
      state.recBuild = id;
      state.recSig = "";
      state.buildRecGenericNote = "";
      const sel = $("#recBuild");
      if (sel && [...sel.options].some((o) => o.value === id)) sel.value = id;
    }
    savePrefs();
    renderBuildDetail(id);
  }

  function openCrewFromBuild(id) {
    switchTab("codex");
    showCodexDetail(id);
  }

  // ---------------- 装备 ----------------
  function itemIcon(it, extra = "") {
    return `<img class="avatar item-icon ${extra}" src="/item-images/${Number(it?.id) || 0}.png" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`;
  }

  function enhText(it) {
    const t = it?.enhancement_type;
    const v = it?.enhancement_value;
    if (t == null || String(t) === "None" || v == null) return "";
    const label = ENH_LABELS[t] || t;
    const num = Number(v);
    const val = Number.isFinite(num) ? `${num >= 0 ? "+" : ""}${num}` : v;
    return `${label} ${val}`;
  }

  function rarityClass(r) {
    return `r-${r || "Unknown"}`;
  }

  async function loadItems() {
    if (state.itemsLoaded) return;
    const list = $("#itemList");
    list.innerHTML = `<div class="empty">加载装备数据中…</div>`;
    try {
      const resp = await fetch("/api/items");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.items = data.items || [];
      state.itemCatCounts = data.category_counts || {};
      state.itemRarityCounts = data.rarity_counts || {};
      if (data.rarity_order) state.itemRarityOrder = data.rarity_order;
      state.itemEnhCounts = data.enhancement_counts || {};
      if (data.enhancement_order) state.itemEnhOrder = data.enhancement_order;
      state.itemEnhLabels = data.enhancement_labels || {};
      state.itemById = new Map(state.items.map((it) => [it.id, it]));
      state.itemsLoaded = true;
      renderItemCats();
      renderItemRarities();
      renderItemEnhTypes();
      renderItems();
    } catch (e) {
      list.innerHTML = `<div class="alert err" style="margin:8px">加载装备数据失败：${esc(e.message)}</div>`;
    }
  }

  function renderItemRarities() {
    const counts = state.itemRarityCounts;
    const stars = { Common: 1, Elite: 2, Unique: 3, Epic: 4, Hero: 5, Special: 6, Legendary: 7 };
    const parts = [`<button class="star-pill ${state.itemRarity === "" ? "active" : ""}" data-rarity="">全部品质 <em>${state.items.length}</em></button>`];
    for (const r of state.itemRarityOrder) {
      if (!counts[r]) continue;
      const n = stars[r] || 0;
      parts.push(
        `<button class="star-pill ${state.itemRarity === r ? "active" : ""}" data-rarity="${esc(r)}" title="${n} 星 · ${esc(rarityCn(r))}（${esc(r)}）"><span class="stars">${"★".repeat(n)}</span> ${esc(rarityCn(r))} <em>${counts[r]}</em></button>`
      );
    }
    $("#itemRarities").innerHTML = parts.join("");
  }

  function renderItemCats() {
    const counts = state.itemCatCounts;
    const parts = [`<button class="star-pill ${state.itemCat === "" ? "active" : ""}" data-cat="">全部 <em>${state.items.length}</em></button>`];
    for (const c of ITEM_CAT_ORDER) {
      if (!counts[c]) continue;
      parts.push(`<button class="star-pill ${state.itemCat === c ? "active" : ""}" data-cat="${esc(c)}">${esc(c)} <em>${counts[c]}</em></button>`);
    }
    $("#itemCats").innerHTML = parts.join("");
  }

  function renderItemEnhTypes() {
    const counts = state.itemEnhCounts;
    const totalWith = Object.values(counts).reduce((a, b) => a + b, 0);
    const parts = [`<button class="star-pill ${state.itemEnh === "" ? "active" : ""}" data-enh="">全部属性 <em>${totalWith}</em></button>`];
    for (const t of state.itemEnhOrder) {
      if (!counts[t]) continue;
      const label = state.itemEnhLabels[t] || ENH_LABELS[t] || t;
      parts.push(`<button class="star-pill ${state.itemEnh === t ? "active" : ""}" data-enh="${esc(t)}" title="${esc(ENH_DESC[t] || label)}">${esc(label)} <em>${counts[t]}</em></button>`);
    }
    const box = $("#itemEnhTypes");
    if (box) box.innerHTML = parts.join("");
  }

  function renderItems() {
    if (!state.itemsLoaded) return;
    const q = ($("#itemSearch")?.value || "").trim().toLowerCase();
    const onlyCraft = $("#itemCraftableOnly")?.checked;
    const cat = state.itemCat;
    const rarity = state.itemRarity;
    const enh = state.itemEnh;
    const list = state.items.filter((it) => {
      if (cat && it.category !== cat) return false;
      if (rarity && it.rarity !== rarity) return false;
      if (enh && it.enhancement_type !== enh) return false;
      if (onlyCraft && !it.craftable) return false;
      if (q) {
        const hay = `${it.name} ${it.name_en || ""} ${it.category} ${it.rarity} ${rarityCn(it.rarity)} ${it.enhancement_type || ""} ${enhText(it)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    $("#itemCount").textContent = `共 ${list.length} 件`;
    const box = $("#itemList");
    if (!list.length) {
      box.innerHTML = `<div class="inv-empty">没有匹配的装备</div>`;
      return;
    }
    box.innerHTML = list
      .slice(0, 400)
      .map((it) => `<div class="pick-row ${it.id === state.itemSelectedId ? "active" : ""}" data-item="${it.id}">
        ${itemIcon(it, "sm")}
        <span class="name-wrap"><span class="name">${esc(it.name)}</span> ${it.name_en && it.name_en.toLowerCase() !== it.name.toLowerCase() ? `<span class="en-name">${esc(it.name_en)}</span>` : ""}</span>
        <span class="team-tag">${esc(it.category)}</span>
        ${it.limited ? `<span class="team-tag limited" title="月赛 / 活动 / 限定装备，较难获取">限定</span>` : ""}
        ${enhText(it) ? `<span class="enh-tag">${esc(enhText(it))}</span>` : ""}
        <span class="badge ${rarityClass(it.rarity)}" title="${esc(it.rarity || "")}">${esc(rarityCn(it.rarity))}</span>
        ${starsShort(it)}
      </div>`)
      .join("");
  }

  function craftTreeHtml(node, depth = 0) {
    if (!node) return "";
    const children = node.children || [];
    const cls = node.craftable ? "" : "leaf";
    const costs = [];
    if (node.mineral_cost) costs.push(`矿物 ${node.mineral_cost}`);
    if (node.gas_cost) costs.push(`气体 ${node.gas_cost}`);
    const tag = node.craftable
      ? `<span class="tree-tag craft">可合成</span>`
      : `<span class="tree-tag raw">基础材料</span>`;
    let html = `<li class="tree-node ${cls}">
      <div class="tree-line">
        ${itemIcon(node, "xs")}
        <button class="link-btn" data-item-goto="${node.id}"><span class="nm">${esc(node.name)}</span></button>
        <span class="tree-qty">×${node.qty}</span>
        ${tag}
        ${costs.length ? `<span class="muted">${costs.join(" / ")}</span>` : ""}
      </div>`;
    if (children.length) {
      html += `<ul class="tree-children">${children.map((c) => craftTreeHtml(c, depth + 1)).join("")}</ul>`;
    }
    html += `</li>`;
    return html;
  }

  async function showItemDetail(id) {
    const itemId = Number(id);
    state.itemSelectedId = itemId;
    renderItems();
    const box = $("#itemDetail");
    box.innerHTML = `<div class="empty">加载装备资料中…</div>`;
    let d;
    try {
      if (!state.itemDetailCache.has(itemId)) {
        const resp = await fetch(`/api/item/${itemId}`);
        if (!resp.ok) throw new Error("加载失败");
        state.itemDetailCache.set(itemId, await resp.json());
      }
      d = state.itemDetailCache.get(itemId);
    } catch (e) {
      box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`;
      return;
    }
    const html = [];
    html.push(`<div class="detail-head">${itemIcon(d, "lg")}<div>
      <h3>${esc(d.name)} <span class="badge ${rarityClass(d.rarity)}" title="${esc(d.rarity || "")}">${esc(rarityCn(d.rarity))}</span> ${stars(d)}</h3>
      <div class="en-name" style="font-size:14px">${esc(d.name_en || "")}</div>
      <div class="meta">
        <span>编号：${d.id}</span>
        <span>类别：${esc(d.category)}</span>
        <span>获取：${d.limited ? "月赛 / 活动 / 限定（较难获取）" : d.craftable ? "可合成" : (d.rarity === "Common" || d.rarity === "Elite") ? "常见" : "较稀有"}</span>
        ${d.level ? `<span>等级：${d.level}</span>` : ""}
        ${d.min_ship_level ? `<span>最小船等级：${d.min_ship_level}</span>` : ""}
        ${enhText(d) ? `<span>属性加成：<b>${esc(enhText(d))}</b></span>` : ""}
      </div>
    </div></div>`);
    if (d.description) html.push(`<div class="item-desc">${esc(d.description)}</div>`);

    // 装备属性
    if (enhText(d)) {
      const et = d.enhancement_type;
      const label = state.itemEnhLabels[et] || ENH_LABELS[et] || et;
      const num = Number(d.enhancement_value);
      const val = Number.isFinite(num) ? `${num >= 0 ? "+" : ""}${num}` : d.enhancement_value;
      html.push(`<h4>装备属性</h4>
        <div class="item-attr-box">
          <div class="item-attr-main"><span class="item-attr-name">${esc(label)}</span><span class="item-attr-val">${esc(val)}</span></div>
          <div class="muted">${esc(ENH_DESC[et] || (label + " 属性加成"))}</div>
        </div>`);
    } else {
      html.push(`<h4>装备属性</h4><div class="no-recipe">该物品没有属性加成（通常为材料或特殊道具）。</div>`);
    }

    if (d.craftable) {
      html.push(`<h4>合成所需材料（直接）</h4>`);
      html.push(
        `<div class="ingredient-grid">${d.direct_ingredients
          .map(
            (c) => `<button class="ingredient-chip" data-item-goto="${c.id}" title="点击查看 ${esc(c.name)}">
              ${itemIcon(c, "sm")}
              <span class="nm">${esc(c.name)}</span><span class="qty">×${c.qty}</span>
              <span class="team-tag">${esc(c.category)}</span>
              ${c.craftable ? `<span class="tree-tag craft">可合成</span>` : ""}
            </button>`
          )
          .join("")}</div>`
      );

      html.push(`<h4>总消耗</h4>`);
      html.push(`<div class="stat-grid">
        <div class="stat-cell"><span class="k">矿物</span><span class="v">${d.total_mineral || 0}</span></div>
        <div class="stat-cell"><span class="k">气体</span><span class="v">${d.total_gas || 0}</span></div>
        <div class="stat-cell"><span class="k">合成次数</span><span class="v">${d.steps.reduce((s, x) => s + x.times, 0)}</span></div>
        <div class="stat-cell"><span class="k">建造时间（秒·合计）</span><span class="v">${d.total_build_time || 0}</span></div>
      </div>`);

      html.push(`<h4>完整合成路径</h4>`);
      html.push(`<div class="craft-tree-box"><ul class="tree-root">${craftTreeHtml(d.tree)}</ul></div>`);

      if (d.base_materials.length) {
        html.push(`<h4>基础材料汇总（不含中间产物）</h4>`);
        html.push(
          `<div class="ingredient-grid">${d.base_materials
            .map(
              (c) => `<button class="ingredient-chip" data-item-goto="${c.id}">
                ${itemIcon(c, "sm")}
                <span class="nm">${esc(c.name)}</span><span class="qty">×${c.qty}</span>
                <span class="team-tag">${esc(c.category)}</span>
              </button>`
            )
            .join("")}</div>`
        );
      }

      html.push(`<h4>合成步骤（按顺序执行）</h4>`);
      html.push(
        `<ol class="craft-steps">${d.steps
          .map(
            (s, i) => `<li>
              <div class="craft-step-head">第 ${i + 1} 步：合成 ${itemIcon(s, "xs")} <b>${esc(s.name)}</b> ×${s.times}
                <span class="muted">（消耗 ${s.mineral ? `矿物 ${s.mineral}` : ""}${s.mineral && s.gas ? "、" : ""}${s.gas ? `气体 ${s.gas}` : ""}${!s.mineral && !s.gas ? "无" : ""}${s.build_time ? `；每次 ${s.build_time} 秒` : ""}）</span>
              </div>
              <div class="craft-step-ing">需要：${s.ingredients
                .map(
                  (c) => `<button class="link-btn" data-item-goto="${c.id}">${itemIcon(c, "xs")}${esc(c.name)}</button> ×${c.qty}`
                )
                .join("　")}</div>
            </li>`
          )
          .join("")}</ol>`
      );
    } else {
      html.push(`<h4>合成路径</h4><div class="no-recipe">该物品没有合成配方（不可制造），通常通过掉落、活动或商店获得。</div>`);
    }

    html.push(`<h4>用于合成（作为材料，共 ${d.used_by.length} 项）</h4>`);
    if (!d.used_by.length) {
      html.push(`<div class="no-recipe">没有以它为材料的合成配方。</div>`);
    } else {
      html.push(
        `<div class="ingredient-grid">${d.used_by
          .map(
            (u) => `<button class="ingredient-chip" data-item-goto="${u.id}">
              ${itemIcon(u, "sm")}
              <span class="nm">${esc(u.name)}</span><span class="qty">需 ×${u.qty}</span>
              <span class="team-tag">${esc(u.category)}</span>
            </button>`
          )
          .join("")}</div>`
      );
    }
    box.innerHTML = html.join("");
  }

  // ---------------- 合成计划 ----------------
  async function populatePlanBuildSelect() {
    const sel = $("#planBuild");
    if (!sel) return;
    if (!state.buildsData) { try { await loadBuilds(); } catch (e) { /* ignore */ } }
    if (state.buildsData && sel.options.length <= 1) {
      const opts = (state.buildsData.builds || []).map((b) => `<option value="${esc(b.id)}">${esc(b.name)}（${esc(b.stage)}）</option>`).join("");
      sel.insertAdjacentHTML("beforeend", opts);
    }
    if (sel.value !== (state.recBuild || "")) sel.value = state.recBuild || "";
  }

  function renderPlanPriorityList() {
    const box = $("#planPriorityList");
    if (!box) return;
    if (!state.planPriorities.length) { box.innerHTML = ""; return; }
    box.innerHTML = state.planPriorities.map((p, i) => {
      const d = designOf(p.design_id);
      return `<span class="priority-chip">${avatar(d, "xs")}${badge(d)}<b>${esc(dispName(d))}</b><span class="qty">×${p.count}</span><button class="chip-x" data-remove-priority="${i}" title="移除">×</button></span>`;
    }).join("") + `<button class="link-btn" id="planPriorityClear" style="font-size:12px;margin-left:4px">清空</button>`;
  }

  function planPrioritySuggest() {
    const input = $("#planPrioritySearch");
    const box = $("#planPrioritySuggest");
    if (!input || !box) return;
    const q = input.value.trim().toLowerCase();
    if (!q) { box.classList.add("hidden"); box.innerHTML = ""; return; }
    const list = state.producible.filter((d) => matchDesign(d, q)).slice(0, 40);
    box.innerHTML = list.length
      ? list.map((d) => `<div class="item" data-plan-pick="${d.id}">${avatar(d, "sm")}${badge(d)}<span class="nm">${esc(dispName(d))}</span> ${enSubHtml(d)} ${starsShort(d)}</div>`).join("")
      : `<div class="inv-empty">没有可合成的匹配船员</div>`;
    box.classList.remove("hidden");
  }

  function addPlanPriority() {
    let id = state.planPriorityPickId;
    const raw = $("#planPrioritySearch").value.trim();
    if (id == null && raw) {
      const q = raw.toLowerCase();
      const hit = state.producible.find((d) => dispName(d).toLowerCase() === q || enName(d).toLowerCase() === q || matchDesign(d, q));
      if (hit) id = hit.id;
    }
    if (id == null) { toast("请先搜索并选择一名可合成的船员"); return; }
    const qty = Math.max(1, Math.min(20, Number($("#planPriorityQty").value) || 1));
    const prev = state.planPriorities.find((p) => p.design_id === id);
    if (prev) prev.count = Math.min(20, prev.count + qty);
    else state.planPriorities.push({ design_id: id, count: qty });
    state.planPriorityPickId = null;
    $("#planPrioritySearch").value = "";
    $("#planPriorityQty").value = 1;
    renderPlanPriorityList();
    state.planSig = "";
    savePrefs();
    loadPlan(true);
  }

  function renderedBuildCrewRows() {
    const box = $("#planBuildCrew");
    if (!box) return;
    const data = state.buildsData;
    const build = state.recBuild && data ? (data.builds || []).find((b) => b.id === state.recBuild) : null;
    if (!build) { box.innerHTML = ""; return; }
    const needs = new Map();
    for (const g of build.requirements || []) {
      for (const it of g.items || []) {
        if (it.design_id == null) continue;
        const q = Number(it.count) || 0;
        if (q > 0) needs.set(Number(it.design_id), (needs.get(Number(it.design_id)) || 0) + q);
      }
    }
    if (!needs.size) { box.innerHTML = ""; return; }
    const rows = [...needs.entries()].map(([id, need]) => {
      const d = designOf(id);
      const owned = ownedCount(id);
      const isDefault = DEFAULT_OWNED_IDS.has(id);
      const deficit = isDefault ? 0 : Math.max(0, need - owned);
      return { id, need, owned, deficit, isDefault };
    }).sort((a, b) => (b.deficit - a.deficit) || ((designOf(b.id).tier || 0) - (designOf(a.id).tier || 0)) || dispName(designOf(a.id)).localeCompare(dispName(designOf(b.id))));
    const html = [`<div class="plan-build-crew-title"><b>流派「${esc(build.name)}」的船员</b><span class="muted">点击「选为优先目标」即可单独规划它的最优合成路径（可多次点击增加数量）</span></div><div class="plan-build-crew-list">`];
    for (const r of rows) {
      const d = designOf(r.id);
      const picked = state.planPriorities.find((p) => p.design_id === r.id);
      const status = r.isDefault ? `<span class="req-status ok">默认拥有</span>` : r.deficit === 0 ? `<span class="req-status ok">✓ 已满足</span>` : `<span class="req-status short">缺 ×${r.deficit}</span>`;
      const action = r.isDefault ? "" : `<button class="btn tiny ${picked ? "primary" : ""}" data-build-target="${r.id}">${picked ? `已选 ×${picked.count} · 再 +1` : "＋ 选为优先目标"}</button>`;
      html.push(`<div class="plan-build-crew-row">
        ${avatar(d, "sm")}<button class="link-btn req-crew" data-plan-crew="${d.id}"><span class="nm">${esc(dispName(d))}</span></button> ${badge(d)} ${starsShort(d)}
        <span class="plan-goal-nums">需 ×${r.need} · 已有 ×${r.owned}</span>${status}${action}
      </div>`);
    }
    html.push(`</div>`);
    box.innerHTML = html.join("");
  }

  function renderPlanProtectList() {
    const box = $("#planProtectList");
    if (!box) return;
    if (!state.planProtected.length) { box.innerHTML = ""; return; }
    box.innerHTML = state.planProtected.map((id, i) => {
      const d = designOf(id);
      return `<span class="priority-chip protect">${avatar(d, "xs")}${badge(d)}<b>${esc(dispName(d))}</b><span class="protect-tag">禁止耗材</span><button class="chip-x" data-unprotect="${i}" title="移除">×</button></span>`;
    }).join("") + `<button class="link-btn" id="planProtectClear" style="font-size:12px;margin-left:4px">清空</button>`;
  }

  function planProtectSuggest() {
    const input = $("#planProtectSearch");
    const box = $("#planProtectSuggest");
    if (!input || !box) return;
    const q = input.value.trim().toLowerCase();
    if (!q) { box.classList.add("hidden"); box.innerHTML = ""; return; }
    const list = state.designs.filter((d) => matchDesign(d, q)).slice(0, 40);
    box.innerHTML = list.length
      ? list.map((d) => `<div class="item" data-protect-pick="${d.id}">${avatar(d, "sm")}${badge(d)}<span class="nm">${esc(dispName(d))}</span> ${enSubHtml(d)} ${starsShort(d)}</div>`).join("")
      : `<div class="inv-empty">没有匹配的船员</div>`;
    box.classList.remove("hidden");
  }

  function addPlanProtected() {
    let id = state.planProtectPickId;
    const raw = $("#planProtectSearch").value.trim();
    if (id == null && raw) {
      const q = raw.toLowerCase();
      const hit = state.designs.find((d) => dispName(d).toLowerCase() === q || enName(d).toLowerCase() === q || matchDesign(d, q));
      if (hit) id = hit.id;
    }
    if (id == null) { toast("请先搜索并选择一名船员"); return; }
    if (!state.planProtected.includes(id)) state.planProtected.push(id);
    state.planProtectPickId = null;
    $("#planProtectSearch").value = "";
    renderPlanProtectList();
    state.planSig = "";
    savePrefs();
    loadPlan(true);
  }

  async function loadPlan(force = false) {
    const box = $("#planBody");
    const meta = $("#planMeta");
    if (!box) return;
    await populatePlanBuildSelect();
    renderedBuildCrewRows();
    const allowLoss = !!$("#planAllowLoss")?.checked;
    const prioSig = JSON.stringify(state.planPriorities.map((p) => [p.design_id, p.count]).sort((a, b) => a[0] - b[0]));
    const protSig = JSON.stringify([...state.planProtected].sort((a, b) => a - b));
    const sig = inventorySignature() + "|" + (state.recBuild || "") + "|" + (allowLoss ? "1" : "0") + "|" + prioSig + "|" + protSig;
    if (!force && sig === state.planSig && state.planData) return;
    state.planSig = sig;
    if (!state.inventory.length) {
      state.planData = null;
      meta.textContent = "";
      box.innerHTML = `<div class="alert warn">还没有导入船员。请先到「我的船员」从账号导入或导入 JSON，再生成合成计划。</div>`;
      return;
    }
    const seq = ++state.planSeq;
    box.innerHTML = `<div class="card"><div class="muted">正在根据你的船员${state.recBuild ? "和所选流派" : ""}规划合成方案，请稍候…</div></div>`;
    try {
      const resp = await fetch("/api/synthesis/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inventory: state.inventory.map((r) => ({ design_id: r.design_id, count: r.count, reserved: r.reserved })), build_id: state.recBuild || null, allow_loss: allowLoss, priority_goals: state.planPriorities.map((p) => ({ design_id: p.design_id, count: p.count })), protected_ids: state.planProtected }),
      });
      const data = await resp.json();
      if (seq !== state.planSeq) return;
      if (!resp.ok || !data.ok) throw new Error(data.reason || data.detail || "规划失败");
      state.planData = data;
      renderPlan(data);
    } catch (e) {
      if (seq === state.planSeq) box.innerHTML = `<div class="alert err">生成合成计划失败：${esc(e.message)}</div>`;
    }
  }

  function renderPlan(data) {
    const box = $("#planBody");
    const meta = $("#planMeta");
    const isBuild = data.mode === "build";
    const isCustom = data.mode === "custom";
    const focused = isBuild || isCustom;
    const plannedSum = (data.goals || []).reduce((s, g) => s + (g.planned || 0), 0);
    const bname = data.build?.name || "";
    meta.textContent = isCustom
      ? `${data.build ? `流派「${bname}」· ` : ""}优先目标 · 计划合成 ${plannedSum} 名 · 共 ${data.total_steps} 步`
      : (isBuild
        ? `流派「${bname}」· 计划补齐 ${plannedSum} 名 · 共 ${data.total_steps} 步`
        : `通用规划 · 计划合成 ${plannedSum} 种新船员 · 共 ${data.total_steps} 步`);
    const parts = [];
    if (data.notes) parts.push(`<div class="card build-note-card" style="margin-top:0;margin-bottom:12px">${esc(data.notes)}</div>`);
    if (data.fit_considered) parts.push(`<div class="muted" style="margin-bottom:8px">已结合流派${isBuild ? `「${esc(bname)}」` : ""}所需船员的属性与技能（导航人：导航+紧急加速/静滞护盾；武器人：武器+紧急加速（冰冻冲击/静滞护盾也可以）；科技人：科学+静滞护盾/冰冻冲击；引擎人：工程；跑修：维修+速度+血之渴望/紧急修复；传的人：血量+攻击+技能）：优先消耗对流派帮助较小的现有船员、保留高契合度船员；合成的过渡/中间船员也优先选择更符合流派需求的路径。</div>`);
    if (!data.total_steps) {
      parts.push(`<div class="alert warn">在现有库存下没有可以执行的合成步骤（按“不消耗每种船员的最后一份”规划）。${focused ? "指定的目标目前无法在不消耗独一份船员的前提下合成出来。" : "没有只靠多余重复船员就能完成的合成对。"}<br>如果愿意消耗独一份船员，请勾选上方「允许消耗每种船员的最后一份（尽力补齐）」后重新生成；也可以到「合成计算」手动点选目标并查询缺失材料。</div>`);
    } else {
      parts.push(`<div class="summary-row">
        <div class="stat"><div class="k">${isCustom ? "优先目标合成" : isBuild ? "计划补齐" : "新船员"}</div><div class="v">${plannedSum} 名</div></div>
        <div class="stat"><div class="k">总步数</div><div class="v">${data.total_steps}</div></div>
        <div class="stat"><div class="k">库存变化种类</div><div class="v">${data.final_changes.length}</div></div>
        <div class="stat"><div class="k">将被用光的种类</div><div class="v">${data.lost_designs.length}</div></div>
      </div>`);
    }
    if (data.lost_designs && data.lost_designs.length) {
      parts.push(`<div class="alert warn" style="margin-top:10px">为了完成计划，以下船员的可用份数会被用光（如不想消耗，请到「我的船员」点「保留」后重新生成）：
        <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${data.lost_designs.map((d) => `<button class="link-btn member-chip" data-plan-crew="${d.id}">${avatar(d, "xs")}${esc(dispName(d))}</button>`).join("")}</div></div>`);
    }
    // 目标完成情况
    const goals = data.goals || [];
    const unmet = data.unmet || [];
    if (focused && (goals.length || unmet.length)) {
      const title = isCustom ? "优先目标完成情况" : "流派缺口完成情况";
      const sub = isCustom ? "按你指定的优先合成目标规划" : `流派「${esc(bname)}」`;
      parts.push(`<div class="card" style="margin-top:14px"><div class="card-head"><h2>${title}</h2><span class="muted">${sub}</span></div><div class="plan-goals">`);
      for (const g of goals) {
        const status = g.planned >= g.cap
          ? `<span class="req-status ok">✓ 计划合成 ×${g.planned}</span>`
          : `<span class="req-status short">计划合成 ${g.planned}/${g.cap}${g.short ? ` · 还差 ×${g.short}` : ""}</span>`;
        parts.push(`<div class="plan-goal-row">
          <button class="link-btn req-crew" data-plan-crew="${g.id}">${avatar(g, "sm")}<span class="nm">${esc(g.cn_name || g.name)}</span></button> ${badge(g)} ${starsShort(g)}
          <span class="plan-goal-nums">${isCustom ? "目标" : "缺口"} ×${g.cap}</span>${status}
        </div>`);
      }
      parts.push(`</div></div>`);
    } else if (!focused && goals.length) {
      parts.push(`<div class="card" style="margin-top:14px"><div class="card-head"><h2>计划合成的新船员</h2><span class="muted">未拥有的可合成船员</span></div><div class="plan-goals">`);
      for (const g of goals) {
        parts.push(`<div class="plan-goal-row">
          <button class="link-btn req-crew" data-plan-crew="${g.id}">${avatar(g, "sm")}<span class="nm">${esc(g.cn_name || g.name)}</span></button> ${badge(g)} ${starsShort(g)}
          <span class="plan-goal-nums">合成 ×${g.planned}</span><span class="req-status ok">新船员</span>
        </div>`);
      }
      parts.push(`</div></div>`);
    }
    // 各目标的最优合成路径
    const gpaths = (data.goal_paths || []).filter((gp) => (gp.steps || []).length);
    if (gpaths.length) {
      parts.push(`<div class="card" style="margin-top:14px"><div class="card-head"><h2>各目标的最优合成路径</h2><span class="muted">根据当前库存为每个目标分配的步骤</span></div><div class="goal-paths">`);
      for (const gp of gpaths) {
        const t = gp.target;
        parts.push(`<div class="goal-path">
          <div class="goal-path-head"><button class="link-btn req-crew" data-plan-crew="${t.id}">${avatar(t, "sm")}<span class="nm">${esc(dispName(t))}</span></button> ${badge(t)} ${starsShort(t)} <span class="muted">· ${gp.steps.length} 步</span></div>
          <div class="steps compact">${gp.steps.map((s, i) => `<div class="step"><span class="no">${i + 1}.</span>${chip(s.a)}<span class="plus">＋</span>${chip(s.b)}<span class="arrow">→</span>${chip(s.to)}</div>`).join("")}</div>
        </div>`);
      }
      parts.push(`</div></div>`);
    }
    // 操作步骤
    if (data.total_steps) {
      parts.push(`<div class="card" style="margin-top:14px"><div class="card-head"><h2>整体执行顺序（合并所有目标，按档位从低到高）</h2></div><div class="steps">`);
      parts.push(data.steps.map((s, i) => `<div class="step"><span class="no">#${i + 1}</span>${chip(s.a)}<span class="plus">＋</span>${chip(s.b)}<span class="arrow">→</span>${chip(s.to)}</div>`).join(""));
      parts.push(`</div></div>`);
    }
    // 库存变化
    if (data.final_changes && data.final_changes.length) {
      parts.push(`<div class="card" style="margin-top:14px"><div class="card-head"><h2>计划完成后库存变化</h2></div><table class="changes"><thead><tr><th>船员</th><th>原有</th><th>计划后</th><th>保留数</th></tr></thead><tbody>`);
      parts.push(data.final_changes.map((c) => {
        const cls = c.after > c.before ? "up" : c.after < c.before ? "down" : "";
        return `<tr><td><span class="cell-crew">${avatar(c, "sm")}${badge(c)} ${esc(dispName(c))} ${starsShort(c)}</span></td><td class="num">${c.before}</td><td class="num ${cls}">${c.after}</td><td class="num">${c.reserved || 0}</td></tr>`;
      }).join(""));
      parts.push(`</tbody></table></div>`);
    }
    box.innerHTML = parts.join("");
  }

  // ---------------- 派系羁绊（阵容模拟） ----------------
  function ensureTeams() {
    if (state.teams.length) return Promise.resolve(state.teams);
    if (state._teamsPromise) return state._teamsPromise;
    state._teamsPromise = fetch("/api/teams").then((r) => r.json()).then((td) => {
      state.teams = td.teams || [];
      state.teamByName = new Map(state.teams.map((t) => [t.name, t]));
      const sel = $("#codexTeam");
      if (sel && sel.options.length <= 1) {
        const opts = state.teams.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}（${t.count}）</option>`).join("");
        sel.insertAdjacentHTML("beforeend", opts + `<option value="__none__">无团队（144）</option>`);
      }
      return state.teams;
    }).finally(() => { state._teamsPromise = null; });
    return state._teamsPromise;
  }

  function parseTeamRange(size) {
    const m = String(size || "").match(/(\d+)\s*[–\-—~]\s*(\d+)/);
    if (m) return [Number(m[1]), Number(m[2])];
    const one = String(size || "").match(/(\d+)/);
    if (one) return [Number(one[1]), Number(one[1])];
    return [2, 2];
  }

  function parseTeamMechanics(mech) {
    const s = String(mech || "");
    const num = (re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
    return {
      baseTrigger: num(/基础触发\s*([\d.]+)\s*%/),
      extraTrigger: num(/每额外\s*1\s*名\s*\+\s*([\d.]+)\s*%/),
      baseEffect: num(/基础效果\s*(-?[\d.]+)/),
      step: num(/每级\s*\+\s*(-?[\d.]+)/),
    };
  }

  function fmtNum(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); }

  function tierEffectText(pm, n, min) {
    const parts = [];
    if (pm.baseTrigger != null) parts.push(`触发 ${fmtNum(pm.baseTrigger + (n - min) * (pm.extraTrigger || 0))}%`);
    if (pm.baseEffect != null) parts.push(`效果 ${fmtNum(pm.baseEffect + (n - min) * (pm.step || 0))}`);
    return parts.join(" · ");
  }

  function ownedInTeam(team) {
    const ownedIds = new Set(state.inventory.filter((r) => r.count > 0).map((r) => r.design_id));
    return (team.members || []).filter((m) => ownedIds.has(m.id));
  }

  function teamCardHtml(team, lineupIds = null) {
    const [min, max] = parseTeamRange(team.size);
    const pm = parseTeamMechanics(team.mechanics);
    const ownedSet = new Set(state.inventory.filter((r) => r.count > 0).map((r) => r.design_id));
    if (lineupIds) DEFAULT_OWNED_IDS.forEach((id) => ownedSet.add(id));
    const pool = lineupIds ? (team.members || []).filter((m) => lineupIds.has(m.id)) : (team.members || []);
    const owned = pool.filter((m) => ownedSet.has(m.id));
    const n = pool.length;
    const active = n >= min;
    const capped = Math.min(n, max);
    const pctTier = max > min ? Math.round(((capped - min) / (max - min)) * 100) : 100;
    const tiers = [];
    for (let k = min; k <= max; k++) {
      const eff = tierEffectText(pm, k, min);
      tiers.push(`<div class="tier-row ${k === n ? "current" : k <= n ? "reached" : ""}"><span>${k} 人</span><span>${esc(eff || team.effect || "—")}${k === n ? " ← 当前" : ""}</span></div>`);
    }
    const ownedChips = owned.map((m) => `<button class="link-btn member-chip" data-bond-crew="${m.id}">${avatar(m, "xs")}${esc(dispName(m))}${lineupIds ? " ✓" : ""}</button>`).join("");
    let body = "";
    if (active) {
      if (n >= max) {
        body = `<div class="bond-status-line max">✓ 已达最高效果 <span class="muted">（最高档需要 ${max} 名不同船员，继续增加不增强）</span></div>
          <div class="bond-effect">当前效果：<b>${esc(tierEffectText(pm, capped, min) || team.effect || "—")}</b></div>`;
      } else {
        body = `<div class="bond-status-line next">再加 1 人可增强 <span class="muted">下一档增强：${n + 1} 名不同的${esc(team.name)}船员</span></div>
          <div class="bond-prog"><div class="prog-bar"><span style="width:${pctTier}%"></span></div><div class="bond-prog-text"><span>当前 ${n} 人</span><span>增强需 ${max} 人</span></div></div>
          <div class="bond-effect">当前效果：<b>${esc(tierEffectText(pm, capped, min) || team.effect || "—")}</b></div>
          <div class="bond-effect next">增强后：<b>${esc(tierEffectText(pm, Math.min(n + 1, max), min) || "—")}</b></div>`;
      }
    } else {
      body = `<div class="bond-status-line lack">🔒 还差 ${min - n} 人激活 <span class="muted">激活需要 ${min} 名不同的${esc(team.name)}船员</span></div>
        <div class="bond-prog"><div class="prog-bar"><span style="width:${min ? Math.round((n / min) * 100) : 0}%"></span></div><div class="bond-prog-text"><span>当前 ${n} 人</span><span>激活需 ${min} 人</span></div></div>
        <div class="bond-effect">激活效果：<b>${esc(tierEffectText(pm, min, min) || team.effect || "—")}</b></div>`;
    }
    const notOwnedCount = lineupIds ? 0 : (team.members || []).length - owned.length;
    return `<div class="bond-card ${active ? "active" : "inactive"}">
      <div class="bond-head"><div><div class="bond-name">${esc(team.name)}</div><div class="muted">${esc(team.size || "")} · ${lineupIds ? `流派阵容 ${n} 人 / 共 ${team.count} 名成员` : `共 ${team.count} 名成员`}</div></div>
        <span class="bond-badge ${active ? "active" : ""}">${active ? "✓ 已激活" : "未激活"}</span></div>
      <div class="bond-count"><span>${lineupIds ? "流派阵容有效人数" : "当前有效人数"}</span><b>${n} 人</b></div>
      ${body}
      <div class="bond-desc muted" title="${esc(team.effect || "")}">${esc((team.effect || "").slice(0, 70))}${(team.effect || "").length > 70 ? "…" : ""}</div>
      ${lineupIds
        ? `<div class="bond-members"><span class="muted">阵容成员（我的库存已拥有 ${owned.length}/${n}）：</span>${ownedChips || '<span class="muted">无</span>'}</div>`
        : (ownedChips ? `<div class="bond-members"><span class="muted">已拥有（计入人数）：</span>${ownedChips}</div>` : "")}
      ${notOwnedCount ? `<div class="muted" style="font-size:11.5px">还有 ${notOwnedCount} 名${esc(team.name)}船员未拥有</div>` : ""}
      <details class="bond-details"><summary>查看全部人数档位</summary><div class="tier-table">${tiers.join("")}</div>${pm.baseTrigger == null && pm.baseEffect == null ? `<div class="muted">${esc(team.mechanics || "")}</div>` : `<div class="muted">${esc(team.mechanics || "")}</div>`}</details>
    </div>`;
  }

  async function renderBonds() {
    const grid = $("#bondsGrid");
    if (!grid) return;
    if (!state.teams.length) {
      grid.innerHTML = `<div class="empty">加载团队数据中…</div>`;
      try { await ensureTeams(); } catch { grid.innerHTML = `<div class="alert err">加载团队数据失败</div>`; return; }
    }
    // 联动流派：下拉框列出全部流派
    if (!state.buildsData) {
      try { await loadBuilds(); } catch (e) { /* 流派数据不可用时忽略 */ }
    }
    const sel = $("#bondBuild");
    if (sel && state.buildsData && sel.options.length <= 1) {
      const opts = (state.buildsData.builds || []).map((b) => `<option value="${esc(b.id)}">流派：${esc(b.name)}</option>`).join("");
      sel.insertAdjacentHTML("beforeend", opts);
    }
    if (sel && sel.value !== (state.bondBuild || "")) sel.value = state.bondBuild || "";

    let infos, modeLabel;
    const build = state.bondBuild && state.buildsData ? (state.buildsData.builds || []).find((b) => b.id === state.bondBuild) : null;
    if (build) {
      const ids = buildCrewIds(build);
      infos = state.teams.map((t) => {
        const n = (t.members || []).filter((m) => ids.has(m.id)).length;
        const [min] = parseTeamRange(t.size);
        return { t, n, min, active: n >= min };
      }).filter((x) => x.n > 0);
      modeLabel = `流派「${build.name}」阵容`;
    } else {
      infos = state.teams.map((t) => { const [min] = parseTeamRange(t.size); const n = ownedInTeam(t).length; return { t, n, min, active: n >= min }; });
      modeLabel = "我的船员";
    }
    const act = infos.filter((x) => x.active).length;
    const sum = $("#bondsSummary");
    if (sum) sum.textContent = `${modeLabel}：可激活 ${act} 项 · 未激活 ${infos.length - act} 项`;
    const f = state.bondFilter || "all";
    const list = infos.filter((x) => f === "all" || (f === "active" ? x.active : !x.active)).sort((x, y) => (Number(y.active) - Number(x.active)) || (y.n - x.n) || x.t.name.localeCompare(y.t.name));
    const activeList = list.filter((x) => x.active);
    const inactiveList = list.filter((x) => !x.active);
    const lineupIds = build ? buildCrewIds(build) : null;
    const html = [];
    if (activeList.length) html.push(`<div class="bonds-section-title">${build ? "流派可激活的羁绊" : "已激活的羁绊"} ${activeList.length} 项</div><div class="bonds-grid">${activeList.map((x) => teamCardHtml(x.t, lineupIds)).join("")}</div>`);
    if (inactiveList.length) html.push(`<div class="bonds-section-title">${build ? "流派未达标的羁绊" : "未激活的羁绊"} ${inactiveList.length} 项</div><div class="bonds-grid">${inactiveList.map((x) => teamCardHtml(x.t, lineupIds)).join("")}</div>`);
    if (!list.length) html.push(`<div class="empty">${build ? "该流派阵容没有触发任何团队羁绊" : "没有符合条件的羁绊"}</div>`);
    grid.innerHTML = html.join("");
  }

  // ---------------- 船员训练 ----------------
  function trainingMatch(c, q) {
    if (!q) return true;
    const d = designOf(c.design_id);
    return `${c.name} ${c.cn_name} ${d.cn_name} ${d.en_name} ${c.rarity || ""}`.toLowerCase().includes(q);
  }

  function renderTraining() {
    const data = state.trainingData;
    const sumBox = $("#trainingSummary");
    const listBox = $("#trainingList");
    const meta = $("#trainingMeta");
    if (!data) return;
    const s = data.summary || {};
    meta.textContent = `${data.username || ""} · 共 ${s.count || 0} 名船员`;
    const pctAll = s.cap_total ? Math.round((s.used_total / s.cap_total) * 100) : 0;
    sumBox.innerHTML = `<div class="card" style="margin-bottom:14px">
      <div class="summary-row" style="margin-bottom:8px">
        <div class="stat"><div class="k">船员数</div><div class="v">${s.count || 0} 名</div></div>
        <div class="stat"><div class="k">总训练次数</div><div class="v">${s.used_total || 0} / ${s.cap_total || 0}</div></div>
        <div class="stat"><div class="k">总剩余次数</div><div class="v">${Number(s.remaining_total || 0)} 次</div></div>
        <div class="stat"><div class="k">已训满</div><div class="v">${s.full_count || 0} 名</div></div>
        <div class="stat"><div class="k">未训练</div><div class="v">${s.untrained_count || 0} 名</div></div>
      </div>
      <div class="prog-bar"><span style="width:${pctAll}%"></span></div>
      <div class="muted" style="margin-top:4px">全队训练进度 ${pctAll}%（已训练次数合计 / 训练上限合计）</div>
    </div>`;
    const q = ($("#trainingSearch")?.value || "").trim().toLowerCase();
    const onlyTrained = $("#trainingOnlyTrained")?.checked;
    const sort = $("#trainingSort")?.value || "pct_desc";
    let chars = (data.characters || []).filter((c) => trainingMatch(c, q) && (!onlyTrained || c.used > 0));
    chars = [...chars].sort((a, b) => {
      if (sort === "pct_desc") return b.pct - a.pct || b.used - a.used;
      if (sort === "remain_asc") return a.remaining - b.remaining;
      if (sort === "remain_desc") return b.remaining - a.remaining;
      if (sort === "level_desc") return (b.level || 0) - (a.level || 0) || b.pct - a.pct;
      return 0;
    });
    if (!chars.length) {
      listBox.innerHTML = `<div class="empty">没有匹配的船员</div>`;
      return;
    }
    listBox.innerHTML = `<div class="training-grid">` + chars.map((c) => {
      const d = designOf(c.design_id);
      const shown = { ...d, id: c.design_id, ingame_name: c.name && c.name !== d.cn_name ? c.name : d.ingame_name };
      const effects = (c.effects || []).map((e) => {
        let detail = "";
        if (e.base_max != null && e.boosted_max != null) detail = `<span class="eff-calc">满级 ${Math.round(e.base_max * 100) / 100} → ${Math.round(e.boosted_max * 100) / 100}</span>`;
        return `<span class="train-eff"><b>${esc(e.label)}</b> +${e.value}% ${detail}</span>`;
      }).join("");
      return `<div class="card train-card clickable" data-training-id="${esc(c.character_id)}" title="点击查看详细训练进度与效果">
        <div class="train-head">
          ${avatar(d, "md")}
          <div class="train-title">
            <div><b>${esc(invName(shown))}</b> ${badge(d)} ${starsShort(d)} <span class="muted">Lv.${c.level ?? "?"}</span></div>
            <div class="muted">${esc(dispName(d))}${c.in_training ? ' · <span class="train-ing">训练中…</span>' : ""}</div>
          </div>
          <div class="train-pct">${c.pct}%</div>
        </div>
        <div class="prog-bar ${c.remaining <= 0 ? "done" : ""}"><span style="width:${c.pct}%"></span></div>
        <div class="train-nums">
          <span>已训练 <b>${c.used}</b> / 上限 <b>${c.training_cap}</b> 次</span>
          <span class="remain ${c.remaining <= 0 ? "zero" : ""}">剩余 ${c.remaining} 次${c.remaining <= 0 ? "（已训满）" : ""}</span>
        </div>
        <div class="train-effects">${effects || `<span class="muted">尚未训练（0 次）</span>`}</div>
      </div>`;
    }).join("") + `</div>`;
  }

  function showTrainingMain() {
    state.trainingSelected = null;
    const d = $("#trainingDetail");
    if (d) { d.classList.add("hidden"); d.innerHTML = ""; }
    const s = $("#trainingSummary"), l = $("#trainingList");
    if (s) s.classList.remove("hidden");
    if (l) l.classList.remove("hidden");
  }

  function openTrainingDetail(characterId, keepScroll) {
    const data = state.trainingData;
    if (!data) return;
    const c = (data.characters || []).find((x) => String(x.character_id) === String(characterId));
    if (!c) return;
    state.trainingSelected = String(characterId);
    const d = designOf(c.design_id);
    const shown = { ...d, id: c.design_id, ingame_name: c.name && c.name !== d.cn_name ? c.name : d.ingame_name };
    const box = $("#trainingDetail");
    $("#trainingSummary").classList.add("hidden");
    $("#trainingList").classList.add("hidden");
    box.classList.remove("hidden");
    const fmt = (n) => (n == null ? "—" : String(Math.round(n * 100) / 100));
    const all = c.effects_all || c.effects || [];
    const rows = all.map((e) => {
      const trained = e.value > 0;
      const calc = e.base_max != null && e.boosted_max != null
        ? `${fmt(e.base_max)} → <b>${fmt(e.boosted_max)}</b>`
        : (e.key === "stamina" ? `<span class="muted">无基础属性（直接按百分比加成）</span>` : "—");
      return `<tr class="${trained ? "trained" : "untrained"}">
        <td>${esc(e.label)}</td>
        <td class="num">${trained ? `+${e.value} 次` : `<span class="muted">未训练</span>`}</td>
        <td class="num">${trained ? `+${e.value}%` : "—"}</td>
        <td class="num">${trained ? calc : `<span class="muted">${fmt(e.base_max)}</span>`}</td>
      </tr>`;
    }).join("");
    const loc = c.room_id === 0 ? "仓库" : "在船上";
    box.innerHTML = `<div class="build-detail-top"><button class="btn" id="trainingBack">← 返回训练列表</button></div>
      <div class="card">
        <div class="train-detail-head">
          ${avatar(d, "lg")}
          <div class="train-title">
            <h3>${esc(invName(shown))} ${badge(d)} ${stars(d)} <span class="muted" style="font-size:14px">Lv.${c.level ?? "?"}</span></h3>
            <div class="en-name" style="font-size:13px">${esc(dispName(d))} ${enSubHtml(d)}</div>
            <div class="meta">
              <span>位置：${loc}</span>
              <span>最大训练次数（训练上限）：<b>${c.training_cap}</b> 次</span>
              ${c.in_training ? `<span class="train-ing">训练中…</span>` : ""}
            </div>
          </div>
          <div class="train-detail-pct"><div class="train-pct">${c.pct}%</div><div class="muted">训练进度</div></div>
        </div>
        <div class="prog-bar ${c.remaining <= 0 ? "done" : ""}" style="margin-top:10px"><span style="width:${c.pct}%"></span></div>
        <div class="train-nums" style="margin-top:6px">
          <span>已训练 <b>${c.used}</b> / 上限 <b>${c.training_cap}</b> 次</span>
          <span class="remain ${c.remaining <= 0 ? "zero" : ""}">剩余 ${c.remaining} 次${c.remaining <= 0 ? "（已训满）" : ""}</span>
        </div>
        <div class="muted" style="margin-top:4px">训练上限取自游戏内官方数据（TrainingCapacity）；已训练次数 = 各属性训练加成之和。</div>
      </div>
      <div class="card" style="margin-top:14px">
        <div class="card-head"><h2>训练效果</h2><span class="muted">满级属性 ×（100 + 加成%）÷ 100</span></div>
        <table class="changes training-detail-table">
          <thead><tr><th>训练属性</th><th>已训练次数</th><th>加成</th><th>满级属性 → 训练后</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${!c.used ? `<div class="alert warn" style="margin-top:10px">这名船员还没有进行过训练（0 / ${c.training_cap} 次）。</div>` : ""}
        <div style="margin-top:10px"><button class="btn tiny" id="trainingGoCodex" data-training-codex="${c.design_id}">在图鉴中查看 ${esc(dispName(d))} →</button></div>
      </div>`;
    if (!keepScroll) window.scrollTo(0, 0);
  }

  async function loadTraining(force = false) {
    if (state.trainingLoading) return;
    if (state.trainingData && !force) {
      renderTraining();
      if (state.trainingSelected) openTrainingDetail(state.trainingSelected, true);
      return;
    }
    const listBox = $("#trainingList");
    state.trainingLoading = true;
    listBox.innerHTML = `<div class="empty">正在读取账号船员训练数据…</div>`;
    try {
      const resp = await fetch("/api/training");
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "读取失败");
      state.trainingData = data;
      renderTraining();
      if (state.trainingSelected) openTrainingDetail(state.trainingSelected, true);
    } catch (e) {
      const msg = String(e.message || "");
      if (msg.includes("尚未登录") || msg.includes("登录")) {
        listBox.innerHTML = `<div class="card"><div class="alert warn" style="margin:0">需要先登录账号才能读取船员训练数据。<button class="btn primary" id="trainingLoginBtn" style="margin-left:10px">从账号导入（登录）</button></div></div>`;
      } else {
        listBox.innerHTML = `<div class="alert err">读取训练数据失败：${esc(msg)}</div>`;
      }
    } finally {
      state.trainingLoading = false;
    }
  }

  // ---------------- 收藏进度 ----------------
  function renderCollectionStats() {
    const box = $("#collectionStats");
    if (!box) return;
    const owned = new Set(state.inventory.filter((r) => r.count > 0).map((r) => r.design_id));
    const total = state.designs.length;
    const got = [...owned].filter((id) => state.byId.has(id)).length;
    const byStar = {};
    for (const d of state.designs) { const s = d.star || 0; byStar[s] = byStar[s] || { got: 0, total: 0 }; byStar[s].total += 1; if (owned.has(d.id)) byStar[s].got += 1; }
    const pct = total ? Math.round((got / total) * 100) : 0;
    const chips = [1, 2, 3, 4, 5, 6, 7].filter((s) => byStar[s]).map((s) => `<span class="coll-chip ${byStar[s].got ? "has" : ""}"><span class="stars">${"★".repeat(s)}</span> ${byStar[s].got}/${byStar[s].total}</span>`).join("");
    box.innerHTML = `<div class="coll-head"><b>收藏进度</b><span class="muted">已收集 ${got} / ${total} 种（${pct}%）</span></div><div class="prog-bar"><span style="width:${pct}%"></span></div><div class="coll-chips">${chips}</div>`;
  }

  // ---------------- 事件绑定 ----------------
  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
    if (name === "guide") {
      if (state.buildsData) {
        if (state.currentBuildId) renderBuildDetail(state.currentBuildId);
        else renderBuildsHome();
      } else loadBuilds();
    }
    if (name === "items") loadItems();
    if (name === "bonds") renderBonds();
    if (name === "synthesis") loadRecommendations();
    if (name === "plan") loadPlan();
    if (name === "training") loadTraining();
  }

  function bindEvents() {
    document.querySelectorAll(".tab").forEach((btn) => btn.addEventListener("click", () => { switchTab(btn.dataset.tab); savePrefs(); }));
    $("#goCrewBtn").addEventListener("click", () => switchTab("crew"));

    // 我的船员（只读展示导入结果，只允许切换「保留」锁定状态）
    $("#loginBtn").addEventListener("click", openLoginModal);
    $("#invList").addEventListener("click", (e) => {
      const row = e.target.closest(".inv-row");
      const btn = e.target.closest("[data-act]");
      if (!row || !btn) return;
      if (btn.dataset.act === "lock") toggleReserved(Number(row.dataset.id));
    });
    $("#exportBtn").addEventListener("click", exportInventory);
    $("#clearBtn").addEventListener("click", () => {
      if (!state.inventory.length) return;
      if (confirm("确定清空所有已录入的船员吗？")) {
        state.inventory = [];
        saveInventory();
        renderInventory();
      }
    });
    $("#importBtn").addEventListener("click", () => $("#importFile").click());
    $("#importFile").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          importInventoryFromText(String(reader.result));
          toast("导入成功");
        } catch (err) {
          alert(`导入失败：${err.message}`);
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    // 查询缺失材料
    $("#resultBody").addEventListener("click", (e) => {
      if (e.target.closest("#queryMissingBtn")) { queryMissing(); return; }
      const c = e.target.closest("[data-missing-crew]");
      if (c) openCrewFromBuild(c.dataset.missingCrew);
    });

    // 推荐合成（通用 / 流派联动）
    $("#recBuild").addEventListener("change", (e) => {
      state.recBuild = e.target.value;
      state.planSig = "";
      savePrefs();
      loadRecommendations(true);
    });
    $("#recGoPlan").addEventListener("click", () => {
      state.planSig = "";
      switchTab("plan");
      loadPlan(true);
    });
    // 合成计划
    $("#planBuild").addEventListener("change", (e) => {
      state.recBuild = e.target.value;
      state.recSig = "";
      state.planSig = "";
      savePrefs();
      loadPlan(true);
    });
    $("#planRun").addEventListener("click", () => loadPlan(true));
    $("#planAllowLoss").addEventListener("change", () => { savePrefs(); loadPlan(true); });
    $("#planPrioritySearch").addEventListener("input", () => { state.planPriorityPickId = null; planPrioritySuggest(); });
    $("#planPrioritySearch").addEventListener("focus", planPrioritySuggest);
    $("#planPrioritySuggest").addEventListener("click", (e) => {
      const it = e.target.closest("[data-plan-pick]");
      if (!it) return;
      const d = state.byId.get(Number(it.dataset.planPick));
      if (!d) return;
      state.planPriorityPickId = d.id;
      $("#planPrioritySearch").value = dispName(d);
      $("#planPrioritySuggest").classList.add("hidden");
    });
    $("#planPriorityAdd").addEventListener("click", addPlanPriority);
    $("#planProtectSearch").addEventListener("input", () => { state.planProtectPickId = null; planProtectSuggest(); });
    $("#planProtectSearch").addEventListener("focus", planProtectSuggest);
    $("#planProtectSuggest").addEventListener("click", (e) => {
      const it = e.target.closest("[data-protect-pick]");
      if (!it) return;
      const d = state.byId.get(Number(it.dataset.protectPick));
      if (!d) return;
      state.planProtectPickId = d.id;
      $("#planProtectSearch").value = dispName(d);
      $("#planProtectSuggest").classList.add("hidden");
    });
    $("#planProtectAdd").addEventListener("click", addPlanProtected);
    $("#planProtectSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") addPlanProtected(); });
    $("#planProtectList").addEventListener("click", (e) => {
      if (e.target.closest("#planProtectClear")) {
        state.planProtected = [];
        renderPlanProtectList();
        state.planSig = "";
        savePrefs();
        loadPlan(true);
        return;
      }
      const rm = e.target.closest("[data-unprotect]");
      if (rm) {
        state.planProtected.splice(Number(rm.dataset.unprotect), 1);
        renderPlanProtectList();
        state.planSig = "";
        savePrefs();
        loadPlan(true);
      }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest(".plan-protect-box")) $("#planProtectSuggest").classList.add("hidden"); });
    $("#planPrioritySearch").addEventListener("keydown", (e) => { if (e.key === "Enter") addPlanPriority(); });
    $("#planPriorityList").addEventListener("click", (e) => {
      if (e.target.closest("#planPriorityClear")) {
        state.planPriorities = [];
        renderPlanPriorityList();
        state.planSig = "";
        savePrefs();
        loadPlan(true);
        return;
      }
      const rm = e.target.closest("[data-remove-priority]");
      if (rm) {
        state.planPriorities.splice(Number(rm.dataset.removePriority), 1);
        renderPlanPriorityList();
        state.planSig = "";
        savePrefs();
        loadPlan(true);
      }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest(".plan-priority-box")) $("#planPrioritySuggest").classList.add("hidden"); });
    $("#planBody").addEventListener("click", (e) => {
      const c = e.target.closest("[data-plan-crew]");
      if (c) { openCrewFromBuild(c.dataset.planCrew); return; }
    });
    $("#planBuildCrew").addEventListener("click", (e) => {
      const pc = e.target.closest("[data-plan-crew]");
      if (pc) { openCrewFromBuild(pc.dataset.planCrew); return; }
      const b = e.target.closest("[data-build-target]");
      if (!b) return;
      const id = Number(b.dataset.buildTarget);
      const prev = state.planPriorities.find((p) => p.design_id === id);
      if (prev) prev.count = Math.min(20, prev.count + 1);
      else state.planPriorities.push({ design_id: id, count: 1 });
      renderPlanPriorityList();
      state.planSig = "";
      savePrefs();
      loadPlan(true);
    });
    $("#recBody").addEventListener("click", (e) => {
      const bcard = e.target.closest("[data-build-rec]");
      if (bcard) {
        const d = (state.buildRec?.deficits || [])[Number(bcard.dataset.buildRec)];
        if (!d) return;
        state.targetStar = 0;
        renderTargetStarPills();
        selectTarget(d.id);
        solve();
        const body = $("#resultBody");
        if (body) body.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      const card = e.target.closest("[data-rec]");
      if (!card) return;
      const rec = state.recommendations[Number(card.dataset.rec)];
      if (!rec) return;
      state.targetStar = 0;
      renderTargetStarPills();
      selectTarget(rec.target.id);
      solve();
      const body = $("#resultBody");
      if (body) body.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    // 目标
    $("#targetSearch").addEventListener("input", () => {
      state.selectedTargetId = null;
      $("#solveBtn").disabled = true;
      $("#targetSelected").textContent = "尚未选择目标";
      $("#targetSelected").classList.add("muted");
      savePrefs();
      renderTargetSuggest();
    });
    $("#targetSearch").addEventListener("focus", renderTargetSuggest);
    $("#targetSearch").addEventListener("click", renderTargetSuggest);
    $("#targetToggle").addEventListener("click", (e) => {
      e.stopPropagation();
      const box = $("#targetSuggest");
      if (box.classList.contains("hidden")) { renderTargetSuggest(); $("#targetSearch").focus(); }
      else box.classList.add("hidden");
    });
    $("#targetStars").addEventListener("click", (e) => {
      const b = e.target.closest("[data-star]");
      if (!b) return;
      state.targetStar = Number(b.dataset.star) || 0;
      renderTargetStarPills();
      renderTargetSuggest();
      savePrefs();
      $("#targetSearch").focus();
    });
    $("#targetSuggest").addEventListener("click", (e) => {
      const item = e.target.closest("[data-target]");
      if (item) selectTarget(item.dataset.target);
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".combo")) $("#targetSuggest").classList.add("hidden");
    });
    $("#solveBtn").addEventListener("click", solve);
    $("#wantInput").addEventListener("keydown", (e) => { if (e.key === "Enter") solve(); });
    $("#wantInput").addEventListener("change", savePrefs);

    // 图鉴
    $("#codexSearch").addEventListener("input", renderCodexList);
    $("#codexProducible").addEventListener("change", renderCodexList);
    $("#codexTeam").addEventListener("change", renderCodexList);
    $("#codexStars").addEventListener("click", (e) => {
      const b = e.target.closest("[data-star]");
      if (!b) return;
      state.codexStar = Number(b.dataset.star) || 0;
      renderCodexStarPills();
      renderCodexList();
    });
    $("#codexList").addEventListener("click", (e) => {
      const row = e.target.closest("[data-codex]");
      if (row) showCodexDetail(row.dataset.codex);
    });
    $("#codexDetail").addEventListener("click", (e) => {
      const go = e.target.closest("[data-goto]");
      if (go) {
        showCodexDetail(go.dataset.goto);
        const list = $("#codexList");
        if (list) list.scrollTop = 0;
      }
    });

    // 装备
    $("#itemSearch").addEventListener("input", renderItems);
    $("#itemCraftableOnly").addEventListener("change", renderItems);
    $("#itemCats").addEventListener("click", (e) => {
      const b = e.target.closest("[data-cat]");
      if (!b) return;
      state.itemCat = b.dataset.cat;
      renderItemCats();
      renderItems();
    });
    $("#itemRarities").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rarity]");
      if (!b) return;
      state.itemRarity = b.dataset.rarity;
      renderItemRarities();
      renderItems();
    });
    $("#itemEnhTypes").addEventListener("click", (e) => {
      const b = e.target.closest("[data-enh]");
      if (!b) return;
      state.itemEnh = b.dataset.enh;
      renderItemEnhTypes();
      renderItems();
    });
    $("#itemList").addEventListener("click", (e) => {
      const row = e.target.closest("[data-item]");
      if (row) showItemDetail(row.dataset.item);
    });
    $("#itemDetail").addEventListener("click", (e) => {
      const go = e.target.closest("[data-item-goto]");
      if (go) {
        showItemDetail(go.dataset.itemGoto);
        const list = $("#itemList");
        if (list) list.scrollTop = 0;
      }
    });

    // 流派参考
    $("#buildsSections").addEventListener("click", (e) => {
      const card = e.target.closest("[data-build]");
      if (card) openBuild(card.dataset.build);
    });
    $("#transitionalRecs").addEventListener("click", (e) => {
      const c = e.target.closest("[data-rec-crew]");
      if (c) openCrewFromBuild(c.dataset.recCrew);
    });
    $("#guideDetail").addEventListener("click", (e) => {
      if (e.target.closest("#buildBack")) { showBuildsHome(); return; }
      if (e.target.closest("#goCrewFromBuild")) { switchTab("crew"); return; }
      const pf = e.target.closest("[data-plan-for]");
      if (pf) { state.recBuild = pf.dataset.planFor; state.recSig = ""; state.planSig = ""; const sel = $("#recBuild"); if (sel && [...sel.options].some((o) => o.value === pf.dataset.planFor)) sel.value = pf.dataset.planFor; savePrefs(); switchTab("plan"); loadPlan(true); return; }
      const rf = e.target.closest("[data-rec-for]");
      if (rf) { state.recBuild = rf.dataset.recFor; state.recSig = ""; state.buildRecGenericNote = ""; const sel = $("#recBuild"); if (sel && [...sel.options].some((o) => o.value === rf.dataset.recFor)) sel.value = rf.dataset.recFor; savePrefs(); switchTab("synthesis"); loadRecommendations(true); return; }
      const bf = e.target.closest("[data-bonds-for]");
      if (bf) { state.bondBuild = bf.dataset.bondsFor; state.bondFilter = "all"; document.querySelectorAll("#bondFilter .star-pill").forEach((x) => x.classList.toggle("active", x.dataset.bf === "all")); switchTab("bonds"); return; }
      const c = e.target.closest("[data-build-crew]");
      if (c) openCrewFromBuild(c.dataset.buildCrew);
    });

    // 船员训练
    $("#trainingLoadBtn").addEventListener("click", () => loadTraining(true));
    $("#trainingSearch").addEventListener("input", renderTraining);
    $("#trainingSort").addEventListener("change", renderTraining);
    $("#trainingOnlyTrained").addEventListener("change", renderTraining);
    $("#trainingList").addEventListener("click", (e) => {
      if (e.target.closest("#trainingLoginBtn")) { openLoginModal(); return; }
      const card = e.target.closest("[data-training-id]");
      if (card) openTrainingDetail(card.dataset.trainingId);
    });
    $("#trainingDetail").addEventListener("click", (e) => {
      if (e.target.closest("#trainingBack")) { showTrainingMain(); renderTraining(); return; }
      const gc = e.target.closest("[data-training-codex]");
      if (gc) openCrewFromBuild(gc.dataset.trainingCodex);
    });

    // 派系羁绊
    $("#bondBuild").addEventListener("change", (e) => {
      state.bondBuild = e.target.value;
      renderBonds();
    });
    $("#bondFilter").addEventListener("click", (e) => {
      const b = e.target.closest("[data-bf]");
      if (!b) return;
      state.bondFilter = b.dataset.bf;
      document.querySelectorAll("#bondFilter .star-pill").forEach((x) => x.classList.toggle("active", x === b));
      renderBonds();
    });
    $("#bondsGrid").addEventListener("click", (e) => {
      const c = e.target.closest("[data-bond-crew]");
      if (c) openCrewFromBuild(c.dataset.bondCrew);
    });
  }

  // ---------------- 启动 ----------------
  async function init() {
    bindEvents();
    try {
      const resp = await fetch("/api/crew/designs");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.designs = data.designs;
      state.byId = new Map(state.designs.map((d) => [d.id, d]));
      state.producible = state.designs.filter((d) => d.producible);
      restorePrefs();
      loadInventory();
      renderInventory();
      renderTargetStarPills();
      renderCodexStarPills();
      renderCodexList();
    } catch (e) {
      document.body.insertAdjacentHTML("afterbegin", `<div class="alert err" style="margin:12px">加载船员数据失败：${esc(e.message)}。请确认后端已启动。</div>`);
    }
    // 团队筛选下拉框
    try {
      const tr = await fetch("/api/teams");
      if (tr.ok) {
        const td = await tr.json();
        state.teams = td.teams;
        state.teamByName = new Map(state.teams.map((t) => [t.name, t]));
        const sel = $("#codexTeam");
        const opts = state.teams.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}（${t.count}）</option>`).join("");
        sel.insertAdjacentHTML("beforeend", opts + `<option value="__none__">无团队（144）</option>`);
      }
    } catch { /* 忽略 */ }
  }

  init();
})();
