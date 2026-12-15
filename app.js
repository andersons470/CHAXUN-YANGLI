(function () {
  "use strict";

  const core = window.GoatDashboardCore;
  const sections = {
    tax: { node: document.getElementById("tax-section"), cacheKey: "goat-dashboard-v1-tax", snapshot: null, started: false, busy: false },
    ecosystem: { node: document.getElementById("ecosystem-section"), cacheKey: "goat-dashboard-v1-ecosystem", snapshot: null, started: false, busy: false }
  };
  const timeFormat = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  let providers = null;
  let storage = null;
  try { storage = window.localStorage; } catch {}

  function storageRead(key) {
    try { return storage?.getItem(key) ?? null; } catch { return null; }
  }

  function storageWrite(key, value) {
    try {
      if (!storage) return false;
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  function isSnapshot(value, kind) {
    if (!core || !value || value.configIdentity !== core.cacheIdentity() ||
        value.version !== 1 || !Number.isSafeInteger(value.blockNumber) ||
        !Number.isSafeInteger(value.blockTimestamp) || !Number.isFinite(value.savedAt) ||
        !/^0x[0-9a-f]{64}$/i.test(value.blockHash || "") || !value.values) return false;
    const keys = kind === "tax"
      ? ["taxTotal", "marketBalance", "opsPending"]
      : ["pool5Total", "pool6Total", "pool7Total", "pool5Unallocated", "pool6Unallocated",
        "pool7Unallocated", "pool5Outstanding", "pool6Outstanding", "pool7Outstanding",
        "founderPool", "founderOutstanding", "keeperBalance", "burnBudget"];
    if (keys.some(key => typeof value.values[key] !== "string" || !/^\d{1,78}$/.test(value.values[key]))) return false;
    if (kind === "ecosystem") {
      if (!Number.isInteger(value.tokenDecimals) || value.tokenDecimals < 0 || value.tokenDecimals > 36 ||
          typeof value.tokenSymbol !== "string" || value.tokenSymbol.length > 16) return false;
      if (value.values.burnTotal !== null &&
          (typeof value.values.burnTotal !== "string" || !/^\d{1,78}$/.test(value.values.burnTotal))) return false;
      if (value.values.burnTotal !== null &&
          (!value.history || !Number.isSafeInteger(value.history.blockNumber))) return false;
      const tokens = value.values.taxWorldTokens;
      const bnb = value.values.taxWorldBNB;
      if (tokens !== undefined || bnb !== undefined || value.taxWorldHistory != null) {
        if (tokens === null && bnb === null && value.taxWorldHistory == null) return true;
        if (typeof tokens !== "string" || !/^\d{1,78}$/.test(tokens) ||
            typeof bnb !== "string" || !/^\d{1,78}$/.test(bnb) ||
            !value.taxWorldHistory || !Number.isSafeInteger(value.taxWorldHistory.blockNumber) ||
            !Number.isSafeInteger(value.taxWorldHistory.eventCount) ||
            value.taxWorldHistory.eventCount < 0) return false;
      }
    }
    return true;
  }

  function readCached(kind) {
    try {
      const data = JSON.parse(storageRead(sections[kind].cacheKey) || "null");
      return isSnapshot(data, kind) ? data : null;
    } catch {
      return null;
    }
  }

  function makeProviders() {
    if (providers) return providers;
    if (!window.ethers || !core) throw new Error("只读数据组件未加载，请检查网络后刷新页面");
    providers = core.CONFIG.rpc.map(url => {
      const request = new window.ethers.FetchRequest(url);
      request.timeout = 20000;
      return new window.ethers.JsonRpcProvider(request, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
    });
    return providers;
  }

  async function withProviders(reader) {
    let lastError;
    for (const provider of makeProviders()) {
      try {
        return { value: await reader(provider), provider };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("主网节点不可用");
  }

  async function readHistoryWithFallback(primary, snapshot, progress, reader) {
    const targetBlock = {
      number: snapshot.blockNumber,
      hash: snapshot.blockHash,
      timestamp: snapshot.blockTimestamp
    };
    const choices = [primary, ...makeProviders().filter(provider => provider !== primary)];
    let lastError;
    for (const provider of choices) {
      try {
        const chainId = await provider.send("eth_chainId", []);
        if (BigInt(chainId) !== core.CONFIG.chainId) throw new Error("读取节点不是 BSC 主网");
        const anchor = await provider.getBlock(snapshot.blockNumber);
        if (!anchor || !core.same(anchor.hash, snapshot.blockHash)) throw new Error("节点区块不一致");
        return await reader(window.ethers, provider, targetBlock, storage, progress);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("回购历史暂不可用");
  }

  function setStatus(kind, message, error = false) {
    const node = document.getElementById(`${kind}-status`);
    node.textContent = message;
    node.classList.toggle("is-error", error);
  }

  function showValue(key, value, decimals = 18, maxFraction = 6, fixedFraction = false) {
    const node = document.querySelector(`[data-value="${key}"]`);
    if (!node) return;
    const available = value !== null && value !== undefined;
    node.textContent = available ? core.formatAmount(value, decimals, maxFraction, fixedFraction) : "暂不可用";
    node.classList.toggle("is-error", !available);
  }

  function updateHistory(snapshot) {
    const node = document.getElementById("history-status");
    const info = snapshot.history;
    const scope = "仅统计业务回购合约实际转入黑洞，不含直接转入及做市合约销毁。";
    if (!info || snapshot.values.burnTotal === null) {
      node.textContent = `历史事件暂不可用，未显示不完整的累计值。${scope}`;
      node.classList.add("is-error");
      return;
    }
    const prefix = info.stale ? "历史更新失败，保留上次缓存" : `已核对 ${info.eventCount} 笔销毁事件`;
    node.textContent = `${prefix}，统计至区块 ${info.blockNumber.toLocaleString("en-US")}（至少落后 12 个区块）。${scope}`;
    node.classList.toggle("is-error", Boolean(info.stale));
  }

  function updateTaxWorldHistory(snapshot) {
    const node = document.getElementById("tax-world-history-status");
    const info = snapshot.taxWorldHistory;
    if (snapshot.values.taxWorldTokens === undefined) {
      node.textContent = "新指标尚未统计，点击生态总览右上角刷新。";
      node.classList.remove("is-error");
      return;
    }
    if (!info || snapshot.values.taxWorldTokens === null || snapshot.values.taxWorldBNB === null) {
      node.textContent = "礼池回购历史暂不可用，未显示不完整的累计值。";
      node.classList.add("is-error");
      return;
    }
    const prefix = info.stale ? "历史更新失败，保留上次缓存" : `已核对 ${info.eventCount} 笔成功回购`;
    node.textContent = `${prefix}，统计至区块 ${info.blockNumber.toLocaleString("en-US")}（至少落后 12 个区块）。`;
    node.classList.toggle("is-error", Boolean(info.stale));
  }

  function render(kind, snapshot) {
    const data = snapshot.values;
    const block = document.getElementById(`${kind}-block`);
    block.textContent = `区块 ${snapshot.blockNumber.toLocaleString("en-US")} · 读取于 ${timeFormat.format(new Date(snapshot.savedAt))}（北京时间）`;
    if (kind === "tax") {
      for (const key of ["taxTotal", "marketBalance", "opsPending"]) showValue(key, data[key]);
      return;
    }
    const decimals = snapshot.tokenDecimals;
    document.querySelectorAll("[data-token-unit]").forEach(node => { node.textContent = snapshot.tokenSymbol; });
    for (const id of [5, 6, 7]) {
      showValue(`pool${id}Total`, data[`pool${id}Total`], decimals, 2, true);
      const detail = document.querySelector(`[data-detail="pool${id}"]`);
      detail.textContent = `待分配 ${core.formatAmount(data[`pool${id}Unallocated`], decimals, 2, true)} · 已划拨未领取 ${core.formatAmount(data[`pool${id}Outstanding`], decimals, 2, true)}`;
    }
    showValue("taxWorldTokens", data.taxWorldTokens, decimals, 2, true);
    showValue("taxWorldBNB", data.taxWorldBNB);
    updateTaxWorldHistory(snapshot);
    for (const key of ["founderPool", "keeperBalance", "burnBudget"]) showValue(key, data[key]);
    showValue("burnTotal", data.burnTotal, decimals, 2, true);
    document.querySelector('[data-detail="founderPool"]').textContent =
      `待分配；另有已划拨未领取 ${core.formatAmount(data.founderOutstanding)} BNB。`;
    updateHistory(snapshot);
  }

  function setBusy(kind, busy) {
    const state = sections[kind];
    state.busy = busy;
    const button = state.node.querySelector("[data-refresh]");
    button.disabled = busy;
    button.classList.toggle("is-loading", busy);
    button.setAttribute("aria-busy", String(busy));
  }

  async function refresh(kind) {
    const state = sections[kind];
    if (!state || state.busy) return;
    state.started = true;
    const old = state.snapshot;
    setBusy(kind, true);
    setStatus(kind, "正在读取链上数据…");
    try {
      const reader = kind === "tax" ? core.readTax : core.readEcosystem;
      const { value: result, provider } = await withProviders(p => reader(window.ethers, p));
      if (kind === "ecosystem") {
        const historyNode = document.getElementById("history-status");
        historyNode.textContent = "正在核对回购销毁历史…";
        historyNode.classList.remove("is-error");
        try {
          const history = await readHistoryWithFallback(provider, result, progress => {
            const done = progress.current - progress.start + 1;
            const total = progress.target - progress.start + 1;
            historyNode.textContent = `正在核对回购销毁历史：${Math.min(100, Math.floor(done * 100 / total))}%`;
          }, core.readBurnHistory);
          result.values.burnTotal = String(history.total);
          result.history = { blockNumber: history.blockNumber, eventCount: history.eventCount, stale: false };
        } catch {
          result.values.burnTotal = old?.values?.burnTotal ?? null;
          result.history = old?.history ? { ...old.history, stale: true } : null;
        }
        const taxWorldNode = document.getElementById("tax-world-history-status");
        taxWorldNode.textContent = "正在核对礼池税收回购历史…";
        taxWorldNode.classList.remove("is-error");
        try {
          const history = await readHistoryWithFallback(provider, result, progress => {
            const done = progress.current - progress.start + 1;
            const total = progress.target - progress.start + 1;
            taxWorldNode.textContent = `正在核对礼池税收回购历史：${Math.min(100, Math.floor(done * 100 / total))}%`;
          }, core.readTaxWorldHistory);
          result.values.taxWorldTokens = String(history.tokens);
          result.values.taxWorldBNB = String(history.bnb);
          result.taxWorldHistory = { blockNumber: history.blockNumber, eventCount: history.eventCount, stale: false };
        } catch {
          result.values.taxWorldTokens = old?.values?.taxWorldTokens ?? null;
          result.values.taxWorldBNB = old?.values?.taxWorldBNB ?? null;
          result.taxWorldHistory = old?.taxWorldHistory ? { ...old.taxWorldHistory, stale: true } : null;
        }
      }
      state.snapshot = result;
      const saved = storageWrite(state.cacheKey, JSON.stringify(result));
      render(kind, result);
      if (kind === "ecosystem" && (result.history?.stale || result.taxWorldHistory?.stale)) {
        setStatus(kind, "余额已更新 · 部分历史保留缓存", true);
      } else if (kind === "ecosystem" &&
          (result.values.burnTotal === null || result.values.taxWorldTokens === null)) {
        setStatus(kind, "余额已更新 · 部分历史不可用", true);
      } else {
        setStatus(kind, saved ? "已更新 · 手动刷新" : "已更新 · 缓存不可用");
      }
    } catch (error) {
      if (old) {
        render(kind, old);
        setStatus(kind, "更新失败 · 保留上次缓存", true);
      } else {
        setStatus(kind, "读取失败 · 点击重试", true);
        if (kind === "ecosystem") {
          const node = document.getElementById("history-status");
          node.textContent = "暂无法读取数据，请点击右上角重试。";
          node.classList.add("is-error");
        }
      }
      console.warn(`看板 ${kind} 读取失败`, error?.shortMessage || error?.message || "未知错误");
    } finally {
      setBusy(kind, false);
    }
  }

  function startSection(kind) {
    const state = sections[kind];
    if (!state || state.started) return;
    state.started = true;
    if (state.snapshot) {
      render(kind, state.snapshot);
      setStatus(kind, "已缓存 · 点击刷新");
      return;
    }
    void refresh(kind);
  }

  for (const [kind, state] of Object.entries(sections)) {
    state.snapshot = readCached(kind);
    if (state.snapshot && core) {
      render(kind, state.snapshot);
      setStatus(kind, "已缓存 · 点击刷新");
    }
    state.node.querySelector("[data-refresh]").addEventListener("click", () => void refresh(kind));
  }

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        startSection(entry.target.dataset.section);
        observer.unobserve(entry.target);
      }
    }, { threshold: 0 });
    for (const state of Object.values(sections)) observer.observe(state.node);
  } else {
    const checkVisible = () => {
      for (const [kind, state] of Object.entries(sections)) {
        const rect = state.node.getBoundingClientRect();
        if (!state.started && rect.top < window.innerHeight && rect.bottom > 0) startSection(kind);
      }
    };
    window.addEventListener("scroll", checkVisible, { passive: true });
    window.addEventListener("resize", checkVisible, { passive: true });
    checkVisible();
  }
})();
