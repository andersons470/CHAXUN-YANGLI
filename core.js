(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.GoatDashboardCore = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  const CONFIG = Object.freeze({
    chainId: 56n,
    rpc: Object.freeze([
      "https://bsc-rpc.publicnode.com",
      "https://bsc.rpc.blxrbdn.com",
      "https://bsc-dataseed.bnbchain.org"
    ]),
    token: "0x4Cc3Ce00CFE15E160258008F09f42a647C317777",
    taxVault: "0x3742D27F00F3F03462bE7d6c569Ce5e1567c68eA",
    taxHelper: "0x53841c73217735F37BC1775538b03b23feFD8346",
    businessVault: "0xb5BaC0346fABF2ceeDA3317fD302b240C1Af126F",
    prize: "0xbd16dD5DD8E1ea65D14b2ee0a6C2b18B2f3E045D",
    rewards: "0x4fC76f0DEe0DAB659372A875917cC38fA67E86A0",
    buyback: "0xdE6f5A169aF9c7006D728A55bf90d3822813f9ED",
    keeper: "0xfCaeb5C7F9779b619b09265666accf96824EAF46",
    buybackStartBlock: 139295309,
    historyConfirmations: 12,
    historyChunkSize: 5000
  });

  const ABI = Object.freeze({
    taxVault: [
      "function coin() view returns(address)",
      "function opsWallet() view returns(address)",
      "function pools() view returns(uint256 dungNow,uint256 burnNow,uint256 opsNow,uint256 coinsHeld,uint256 income,uint256 vaultVolume,uint256 moves)"
    ],
    taxHelper: [
      "function getTaxTokenInfo(address) view returns(tuple(uint16 marketBps,uint16 deflationBps,uint16 lpBps,uint16 dividendBps,uint16 taxRate,uint256 burntTokenAmount,uint256 totalQuoteSentToDividend,uint256 totalQuoteAddedToLiquidity,uint256 totalTokenAddedToLiquidity,uint256 totalQuoteSentToMarketing,address marketingWallet,address quoteToken,uint256 minimumShareBalance))"
    ],
    vault: [
      "function businessReady() view returns(bool)",
      "function projectToken() view returns(address)",
      "function prizePool() view returns(address)",
      "function rewardDistributor() view returns(address)",
      "function buybackExecutor() view returns(address)"
    ],
    prize: [
      "function vault() view returns(address)",
      "function projectToken() view returns(address)",
      "function tokenUnallocatedBalance(uint8) view returns(uint256)",
      "function tokenOutstandingRewards(uint8) view returns(uint256)"
    ],
    rewards: [
      "function founderPoolBalance() view returns(uint256)",
      "function founderOutstandingRewards() view returns(uint256)"
    ],
    buyback: ["function pendingBurnBuybackBNB() view returns(uint256)"],
    token: ["function decimals() view returns(uint8)", "function symbol() view returns(string)"],
    burnEvents: [
      "event BurnBuybackExecuted(uint256 bnbSpent,uint256 tokensBought,uint256 tokensReceivedByDead)",
      "event TaxBuybackExecuted(uint256 indexed day,uint256 bnbSpent,uint256 tokensBought,uint256 tokensReceivedByDead,uint256 remainingBudget)"
    ],
    taxWorldEvents: [
      "event SwapRetryCompleted(bytes32 indexed jobKey,uint8 indexed kind,uint256 indexed sourceId,uint256 epoch,uint256 bnbAmount,uint256 tokenAmount)"
    ]
  });

  const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  const cacheIdentity = () => [
    CONFIG.chainId, CONFIG.token, CONFIG.taxVault, CONFIG.taxHelper, CONFIG.businessVault,
    CONFIG.prize, CONFIG.rewards, CONFIG.buyback, CONFIG.keeper, CONFIG.buybackStartBlock
  ].map(value => String(value).toLowerCase()).join(":");

  function assertAddress(actual, expected) {
    if (!same(actual, expected)) throw new Error("链上合约关联与看板配置不一致");
  }

  function assertBlock(block) {
    if (!block || !Number.isSafeInteger(block.number) || !Number.isSafeInteger(block.timestamp) ||
        !/^0x[0-9a-f]{64}$/i.test(block.hash || "")) {
      throw new Error("节点未返回有效区块");
    }
  }

  async function checkedBlock(provider) {
    const rawChainId = await provider.send("eth_chainId", []);
    if (BigInt(rawChainId) !== CONFIG.chainId) throw new Error("读取节点不是 BSC 主网");
    const block = await provider.getBlock("latest");
    assertBlock(block);
    return block;
  }

  async function verifyBlock(provider, block) {
    const check = await provider.getBlock(block.number);
    assertBlock(check);
    if (!same(check.hash, block.hash)) throw new Error("读取期间区块发生变化");
  }

  function snapshot(block, values, extra = {}) {
    return {
      version: 1,
      blockNumber: block.number,
      blockHash: block.hash,
      blockTimestamp: block.timestamp,
      savedAt: Date.now(),
      configIdentity: cacheIdentity(),
      values: Object.fromEntries(Object.entries(values).map(([key, value]) =>
        [key, value == null ? null : String(value)])),
      ...extra
    };
  }

  async function readTax(ethers, provider) {
    const block = await checkedBlock(provider);
    const options = { blockTag: block.number };
    const taxVault = new ethers.Contract(CONFIG.taxVault, ABI.taxVault, provider);
    const helper = new ethers.Contract(CONFIG.taxHelper, ABI.taxHelper, provider);
    const [coin, opsWallet, pools, tax] = await Promise.all([
      taxVault.coin(options), taxVault.opsWallet(options), taxVault.pools(options),
      helper.getTaxTokenInfo(CONFIG.token, options)
    ]);
    assertAddress(coin, CONFIG.token);
    assertAddress(opsWallet, CONFIG.businessVault);
    assertAddress(tax.marketingWallet, CONFIG.taxVault);
    assertAddress(tax.quoteToken, ethers.ZeroAddress);
    await verifyBlock(provider, block);
    return snapshot(block, {
      taxTotal: tax.totalQuoteSentToMarketing,
      marketBalance: pools.dungNow,
      opsPending: pools.opsNow
    });
  }

  async function readEcosystem(ethers, provider) {
    const block = await checkedBlock(provider);
    const options = { blockTag: block.number };
    const vault = new ethers.Contract(CONFIG.businessVault, ABI.vault, provider);
    const prize = new ethers.Contract(CONFIG.prize, ABI.prize, provider);
    const rewards = new ethers.Contract(CONFIG.rewards, ABI.rewards, provider);
    const buyback = new ethers.Contract(CONFIG.buyback, ABI.buyback, provider);
    const token = new ethers.Contract(CONFIG.token, ABI.token, provider);
    const [ready, vaultToken, vaultPrize, vaultRewards, vaultBuyback, prizeVault, prizeToken,
      decimals, symbol, founderPool, founderOutstanding, keeperBalance, burnBudget, poolRows] = await Promise.all([
      vault.businessReady(options), vault.projectToken(options), vault.prizePool(options),
      vault.rewardDistributor(options), vault.buybackExecutor(options), prize.vault(options),
      prize.projectToken(options), token.decimals(options), token.symbol(options),
      rewards.founderPoolBalance(options), rewards.founderOutstandingRewards(options),
      provider.getBalance(CONFIG.keeper, block.number), buyback.pendingBurnBuybackBNB(options),
      Promise.all([5, 6, 7].map(async id => {
        const [unallocated, outstanding] = await Promise.all([
          prize.tokenUnallocatedBalance(id, options), prize.tokenOutstandingRewards(id, options)
        ]);
        return { id, unallocated, outstanding };
      }))
    ]);
    if (ready !== true) throw new Error("业务金库尚未就绪");
    assertAddress(vaultToken, CONFIG.token);
    assertAddress(vaultPrize, CONFIG.prize);
    assertAddress(vaultRewards, CONFIG.rewards);
    assertAddress(vaultBuyback, CONFIG.buyback);
    assertAddress(prizeVault, CONFIG.businessVault);
    assertAddress(prizeToken, CONFIG.token);
    const tokenDecimals = Number(decimals);
    if (!Number.isInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 36) {
      throw new Error("代币精度读取异常");
    }
    const tokenSymbol = typeof symbol === "string" && symbol.trim() ? symbol.trim().slice(0, 16) : "代币";
    const values = {
      founderPool, founderOutstanding, keeperBalance, burnBudget, burnTotal: null,
      taxWorldTokens: null, taxWorldBNB: null
    };
    for (const row of poolRows) {
      values[`pool${row.id}Total`] = row.unallocated + row.outstanding;
      values[`pool${row.id}Unallocated`] = row.unallocated;
      values[`pool${row.id}Outstanding`] = row.outstanding;
    }
    await verifyBlock(provider, block);
    return snapshot(block, values, { tokenDecimals, tokenSymbol, history: null });
  }

  function formatAmount(value, decimals = 18, maxFraction = 6, fixedFraction = false) {
    let raw;
    try { raw = BigInt(value); } catch { return "—"; }
    if (raw < 0n || !Number.isInteger(decimals) || decimals < 0 || decimals > 36 ||
        !Number.isInteger(maxFraction) || maxFraction < 0 || maxFraction > 36) return "—";
    const scale = 10n ** BigInt(decimals);
    const whole = raw / scale;
    const digits = decimals === 0 ? "" : (raw % scale).toString().padStart(decimals, "0").slice(0, maxFraction);
    const fraction = fixedFraction ? digits.padEnd(maxFraction, "0") : digits.replace(/0+$/, "");
    if (raw > 0n && whole === 0n && !/[1-9]/.test(fraction)) {
      return maxFraction === 0 ? "< 1" : `< 0.${"0".repeat(maxFraction - 1)}1`;
    }
    return `${whole.toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
  }

  function parseHistoryCache(raw, targetBlock) {
    if (!raw) return null;
    try {
      const item = JSON.parse(raw);
      if (item.version !== 1 || item.chainId !== "56" ||
          !same(item.buyback, CONFIG.buyback) || !same(item.token, CONFIG.token) ||
          item.startBlock !== CONFIG.buybackStartBlock ||
          !Number.isSafeInteger(item.blockNumber) || item.blockNumber < CONFIG.buybackStartBlock ||
          item.blockNumber > targetBlock || !/^0x[0-9a-f]{64}$/i.test(item.blockHash || "") ||
          typeof item.total !== "string" || !/^\d{1,78}$/.test(item.total) ||
          !Number.isSafeInteger(item.eventCount) || item.eventCount < 0) return null;
      return { ...item, total: BigInt(item.total) };
    } catch {
      return null;
    }
  }

  function saveHistoryCache(storage, item) {
    if (!storage) return;
    try {
      storage.setItem("goat-fortunes-burn-history-v1", JSON.stringify({
        version: 1, chainId: "56", buyback: CONFIG.buyback, token: CONFIG.token,
        startBlock: CONFIG.buybackStartBlock, blockNumber: item.blockNumber,
        blockHash: item.blockHash, total: String(item.total), eventCount: item.eventCount
      }));
    } catch {}
  }

  async function readBurnHistory(ethers, provider, snapshotBlock, storage, onProgress = () => {}) {
    const target = snapshotBlock.number - CONFIG.historyConfirmations;
    if (!Number.isSafeInteger(target) || target < CONFIG.buybackStartBlock) {
      throw new Error("回购历史尚无足够确认区块");
    }
    let raw = null;
    try { raw = storage?.getItem("goat-fortunes-burn-history-v1"); } catch {}
    let cached = parseHistoryCache(raw, target);
    if (cached) {
      const anchor = await provider.getBlock(cached.blockNumber);
      assertBlock(anchor);
      if (!same(anchor.hash, cached.blockHash)) cached = null;
    }
    let total = cached?.total ?? 0n;
    let eventCount = cached?.eventCount ?? 0;
    let next = cached ? cached.blockNumber + 1 : CONFIG.buybackStartBlock;
    let lastAnchorHash = cached?.blockHash;
    const iface = new ethers.Interface(ABI.burnEvents);
    const topics = [
      iface.getEvent("BurnBuybackExecuted").topicHash,
      iface.getEvent("TaxBuybackExecuted").topicHash
    ];
    while (next <= target) {
      const last = Math.min(next + CONFIG.historyChunkSize - 1, target);
      const logs = await provider.getLogs({
        address: CONFIG.buyback, topics: [topics], fromBlock: next, toBlock: last
      });
      const seen = new Set();
      for (const log of logs) {
        if (log.removed || !same(log.address, CONFIG.buyback) ||
            !Number.isSafeInteger(log.blockNumber) || log.blockNumber < next || log.blockNumber > last ||
            !/^0x[0-9a-f]{64}$/i.test(log.transactionHash || "") ||
            !Number.isSafeInteger(log.index) || log.index < 0) {
          throw new Error("回购销毁事件数据异常");
        }
        const key = `${log.transactionHash.toLowerCase()}:${log.index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const parsed = iface.parseLog(log);
        if (!parsed || !["BurnBuybackExecuted", "TaxBuybackExecuted"].includes(parsed.name) ||
            typeof parsed.args.tokensReceivedByDead !== "bigint") {
          throw new Error("回购销毁事件解析失败");
        }
        total += parsed.args.tokensReceivedByDead;
        eventCount++;
      }
      const anchor = await provider.getBlock(last);
      assertBlock(anchor);
      lastAnchorHash = anchor.hash;
      saveHistoryCache(storage, { blockNumber: last, blockHash: anchor.hash, total, eventCount });
      onProgress({ current: last, target, start: CONFIG.buybackStartBlock });
      next = last + 1;
    }
    const targetBlock = await provider.getBlock(target);
    assertBlock(targetBlock);
    if (!same(lastAnchorHash, targetBlock.hash)) {
      throw new Error("回购历史区块发生变化");
    }
    saveHistoryCache(storage, { blockNumber: target, blockHash: targetBlock.hash, total, eventCount });
    await verifyBlock(provider, snapshotBlock);
    return { total, blockNumber: target, blockHash: targetBlock.hash, eventCount };
  }

  function parseTaxWorldHistoryCache(raw, targetBlock) {
    if (!raw) return null;
    try {
      const item = JSON.parse(raw);
      if (item.version !== 1 || item.chainId !== "56" ||
          !same(item.buyback, CONFIG.buyback) || !same(item.token, CONFIG.token) ||
          !same(item.prize, CONFIG.prize) || item.startBlock !== CONFIG.buybackStartBlock ||
          !Number.isSafeInteger(item.blockNumber) || item.blockNumber < CONFIG.buybackStartBlock ||
          item.blockNumber > targetBlock || !/^0x[0-9a-f]{64}$/i.test(item.blockHash || "") ||
          typeof item.bnb !== "string" || !/^\d{1,78}$/.test(item.bnb) ||
          typeof item.tokens !== "string" || !/^\d{1,78}$/.test(item.tokens) ||
          !Number.isSafeInteger(item.eventCount) || item.eventCount < 0) return null;
      return { ...item, bnb: BigInt(item.bnb), tokens: BigInt(item.tokens) };
    } catch {
      return null;
    }
  }

  function saveTaxWorldHistoryCache(storage, item) {
    if (!storage) return;
    try {
      storage.setItem("goat-fortunes-tax-world-history-v1", JSON.stringify({
        version: 1, chainId: "56", buyback: CONFIG.buyback, token: CONFIG.token,
        prize: CONFIG.prize, startBlock: CONFIG.buybackStartBlock,
        blockNumber: item.blockNumber, blockHash: item.blockHash,
        bnb: String(item.bnb), tokens: String(item.tokens), eventCount: item.eventCount
      }));
    } catch {}
  }

  async function readTaxWorldHistory(ethers, provider, snapshotBlock, storage, onProgress = () => {}) {
    const target = snapshotBlock.number - CONFIG.historyConfirmations;
    if (!Number.isSafeInteger(target) || target < CONFIG.buybackStartBlock) {
      throw new Error("礼池回购历史尚无足够确认区块");
    }
    let raw = null;
    try { raw = storage?.getItem("goat-fortunes-tax-world-history-v1"); } catch {}
    let cached = parseTaxWorldHistoryCache(raw, target);
    if (cached) {
      const anchor = await provider.getBlock(cached.blockNumber);
      assertBlock(anchor);
      if (!same(anchor.hash, cached.blockHash)) cached = null;
    }
    let bnb = cached?.bnb ?? 0n;
    let tokens = cached?.tokens ?? 0n;
    let eventCount = cached?.eventCount ?? 0;
    let next = cached ? cached.blockNumber + 1 : CONFIG.buybackStartBlock;
    let lastAnchorHash = cached?.blockHash;
    const iface = new ethers.Interface(ABI.taxWorldEvents);
    const topic = iface.getEvent("SwapRetryCompleted").topicHash;
    const taxWorldKind = ethers.zeroPadValue(ethers.toBeHex(2), 32);
    while (next <= target) {
      const last = Math.min(next + CONFIG.historyChunkSize - 1, target);
      const logs = await provider.getLogs({
        address: CONFIG.buyback, topics: [topic, null, taxWorldKind], fromBlock: next, toBlock: last
      });
      const seen = new Set();
      for (const log of logs) {
        if (log.removed || !same(log.address, CONFIG.buyback) ||
            !Number.isSafeInteger(log.blockNumber) || log.blockNumber < next || log.blockNumber > last ||
            !/^0x[0-9a-f]{64}$/i.test(log.transactionHash || "") ||
            !Number.isSafeInteger(log.index) || log.index < 0) {
          throw new Error("礼池回购事件数据异常");
        }
        const key = `${log.transactionHash.toLowerCase()}:${log.index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const parsed = iface.parseLog(log);
        if (!parsed || parsed.name !== "SwapRetryCompleted" || parsed.args.kind !== 2n ||
            typeof parsed.args.bnbAmount !== "bigint" || parsed.args.bnbAmount <= 0n ||
            typeof parsed.args.tokenAmount !== "bigint" || parsed.args.tokenAmount <= 0n) {
          throw new Error("礼池回购事件解析失败");
        }
        bnb += parsed.args.bnbAmount;
        tokens += parsed.args.tokenAmount;
        eventCount++;
      }
      const anchor = await provider.getBlock(last);
      assertBlock(anchor);
      lastAnchorHash = anchor.hash;
      saveTaxWorldHistoryCache(storage, { blockNumber: last, blockHash: anchor.hash, bnb, tokens, eventCount });
      onProgress({ current: last, target, start: CONFIG.buybackStartBlock });
      next = last + 1;
    }
    const targetBlock = await provider.getBlock(target);
    assertBlock(targetBlock);
    if (!same(lastAnchorHash, targetBlock.hash)) throw new Error("礼池回购历史区块发生变化");
    await verifyBlock(provider, snapshotBlock);
    saveTaxWorldHistoryCache(storage, { blockNumber: target, blockHash: targetBlock.hash, bnb, tokens, eventCount });
    return { bnb, tokens, blockNumber: target, blockHash: targetBlock.hash, eventCount };
  }

  return {
    CONFIG, ABI, same, cacheIdentity, checkedBlock, verifyBlock, readTax, readEcosystem,
    readBurnHistory, readTaxWorldHistory, formatAmount, parseHistoryCache, parseTaxWorldHistoryCache
  };
});
