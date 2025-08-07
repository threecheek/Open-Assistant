/*
Capitalism Lab — Snark Edition
A canvas-based single-player market simulator for learning finance with a side of sarcasm.
*/

(function () {
  "use strict";

  // ---------- Utility functions ----------
  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function formatMoney(value) {
    const sign = value < 0 ? "-" : "";
    const abs = Math.abs(value);
    let formatted;
    if (abs >= 1_000_000_000) {
      formatted = (abs / 1_000_000_000).toFixed(2) + "B";
    } else if (abs >= 1_000_000) {
      formatted = (abs / 1_000_000).toFixed(2) + "M";
    } else if (abs >= 1_000) {
      formatted = (abs / 1_000).toFixed(2) + "K";
    } else {
      formatted = abs.toFixed(2);
    }
    return sign + "$" + formatted;
  }

  function formatPct(value) {
    const percent = (value * 100).toFixed(2) + "%";
    return value >= 0 ? "+" + percent : percent;
  }

  function randomNormal() {
    // Box-Muller transform
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  function pickRandom(array) {
    return array[Math.floor(Math.random() * array.length)];
  }

  function nowMs() {
    return performance.now();
  }

  function withDpi(canvas, context) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return dpr;
  }

  // ---------- Game constants ----------
  const SIM_TICK_MS = 150; // 1 day per 150ms. Blink and another quarter passed.
  const PRICE_HISTORY_LENGTH = 600; // ~ 90 seconds of history at default speed
  const STARTING_CASH = 100_000;
  const COMMISSION_FLAT = 1.0;
  const COMMISSION_RATE = 0.001; // 0.1%
  const IMPACT_COEFFICIENT = 0.0006; // simplistic price impact per unit traded
  const SAVED_GAME_KEY = "caplab_snark_v1";

  // ---------- Types and initial data ----------
  function createInitialMarkets() {
    const markets = [
      { id: "TECH", name: "Tech Stock", type: "stock", price: 120, vol: 0.02, drift: 0.0005 },
      { id: "UTIL", name: "Utility Stock", type: "stock", price: 70, vol: 0.01, drift: 0.0002 },
      { id: "BOND", name: "10Y Gov Bond", type: "bond", price: 100, vol: 0.003, drift: 0.00005 },
      { id: "OIL", name: "Crude Oil", type: "commodity", price: 75, vol: 0.018, drift: 0.0 },
      { id: "WHEAT", name: "Wheat", type: "commodity", price: 6, vol: 0.012, drift: 0.0 },
      { id: "HOME", name: "Housing ETF", type: "etf", price: 50, vol: 0.012, drift: 0.00015 },
      { id: "CRYPTO", name: "Crypto", type: "crypto", price: 30_000, vol: 0.06, drift: 0.0008 },
    ];
    for (const m of markets) {
      m.history = new Array(PRICE_HISTORY_LENGTH).fill(m.price);
      m.liquidity = 1.0; // can modulate impact
      m.lastImpact = 0.0; // decaying trade impact
      m.change = 0.0;
    }
    return markets;
  }

  function createInitialMacro() {
    return {
      day: 0,
      inflation: 0.03,
      interestRate: 0.025,
      riskAppetite: 0.1, // -1 to +1, because humans are volatile
      sentiment: 0.0, // mean-zero fluff that moves prices more than it should
      news: [],
      speedMultiplier: 1,
    };
  }

  function createInitialPlayer(markets) {
    const holdings = {};
    for (const m of markets) holdings[m.id] = 0;
    return {
      cash: STARTING_CASH,
      holdings,
      selectedMarketId: markets[0].id,
      tradeSize: 10,
      pnlHistory: new Array(PRICE_HISTORY_LENGTH).fill(0),
      realizedPnl: 0,
      costBasis: {},
    };
  }

  // ---------- Persistence ----------
  function saveGame(state) {
    try {
      const serializable = {
        markets: state.markets.map(m => ({
          id: m.id,
          price: m.price,
          history: m.history,
          lastImpact: m.lastImpact,
          change: m.change,
        })),
        macro: state.macro,
        player: state.player,
        createdAt: Date.now(),
      };
      localStorage.setItem(SAVED_GAME_KEY, JSON.stringify(serializable));
    } catch (_) {
      // oh well
    }
  }

  function loadGame() {
    try {
      const raw = localStorage.getItem(SAVED_GAME_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const idToMarket = new Map();
      const templateMarkets = createInitialMarkets();
      for (const tm of templateMarkets) idToMarket.set(tm.id, tm);
      const restored = parsed.markets.map(m => {
        const t = idToMarket.get(m.id);
        const clone = { ...t };
        clone.price = m.price;
        clone.history = m.history && Array.isArray(m.history) ? m.history.slice(-PRICE_HISTORY_LENGTH) : new Array(PRICE_HISTORY_LENGTH).fill(clone.price);
        clone.lastImpact = m.lastImpact || 0;
        clone.change = m.change || 0;
        return clone;
      });
      return {
        markets: restored,
        macro: parsed.macro || createInitialMacro(),
        player: parsed.player || createInitialPlayer(restored),
      };
    } catch (_) {
      return null;
    }
  }

  // ---------- Game core ----------
  const Game = function (canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");

    const loaded = loadGame();
    if (loaded) {
      this.markets = loaded.markets;
      this.macro = loaded.macro;
      this.player = loaded.player;
    } else {
      this.markets = createInitialMarkets();
      this.macro = createInitialMacro();
      this.player = createInitialPlayer(this.markets);
      this.pushNews("Welcome to Capitalism Lab — where your dreams compound, and your mistakes compound faster.");
    }

    this.lastFrameMs = nowMs();
    this.accumulatorMs = 0;

    this.mouse = { x: 0, y: 0, down: false };
    this.ui = { buttons: [] };

    this.bindEvents();
    this.loop();
  };

  Game.prototype.pushNews = function (message) {
    const timestamp = `Day ${this.macro.day}`;
    this.macro.news.push({ t: timestamp, m: message });
    if (this.macro.news.length > 80) this.macro.news.shift();
  };

  Game.prototype.bindEvents = function () {
    const rectForEvent = () => this.canvas.getBoundingClientRect();

    this.canvas.addEventListener("mousemove", (e) => {
      const r = rectForEvent();
      this.mouse.x = e.clientX - r.left;
      this.mouse.y = e.clientY - r.top;
    });
    this.canvas.addEventListener("mousedown", () => {
      this.mouse.down = true;
      this.handleClick(this.mouse.x, this.mouse.y);
    });
    window.addEventListener("mouseup", () => {
      this.mouse.down = false;
    });
    window.addEventListener("resize", () => {
      withDpi(this.canvas, this.ctx);
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === " ") {
        e.preventDefault();
        this.toggleSpeed();
      }
      if (e.key.toLowerCase() === "b") this.tradeSelected(+1);
      if (e.key.toLowerCase() === "s") this.tradeSelected(-1);
      if (e.key === "+") this.adjustTradeSize(+1);
      if (e.key === "-") this.adjustTradeSize(-1);
      if (e.key.toLowerCase() === "r") this.resetGame();
    });
    withDpi(this.canvas, this.ctx);
  };

  Game.prototype.resetGame = function () {
    this.markets = createInitialMarkets();
    this.macro = createInitialMacro();
    this.player = createInitialPlayer(this.markets);
    this.pushNews("Fresh start! Because nothing says 'learning' like ignoring your past decisions.");
    saveGame(this);
  };

  Game.prototype.toggleSpeed = function () {
    const choices = [1, 2, 4, 8];
    const idx = choices.indexOf(this.macro.speedMultiplier);
    const next = choices[(idx + 1) % choices.length];
    this.macro.speedMultiplier = next;
    this.pushNews(`Time warp set to x${next}. Compounding now comes with motion blur.`);
  };

  Game.prototype.handleClick = function (x, y) {
    for (const b of this.ui.buttons) {
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        b.onClick();
        return;
      }
    }
  };

  Game.prototype.findMarket = function (id) {
    return this.markets.find(m => m.id === id);
  };

  Game.prototype.selectMarketByIndex = function (index) {
    const i = clamp(index, 0, this.markets.length - 1);
    this.player.selectedMarketId = this.markets[i].id;
  };

  Game.prototype.tradeSelected = function (direction) {
    const market = this.findMarket(this.player.selectedMarketId);
    const quantity = this.player.tradeSize;
    const price = market.price;
    const gross = price * quantity;
    const commission = COMMISSION_FLAT + COMMISSION_RATE * gross;
    const impact = IMPACT_COEFFICIENT * quantity / (market.liquidity || 1);
    const executionPrice = direction > 0 ? price * (1 + impact) : price * (1 - impact);
    const cost = executionPrice * quantity + commission * (direction > 0 ? 1 : 0);
    const proceeds = executionPrice * quantity - commission * (direction < 0 ? 1 : 0);

    if (direction > 0) {
      if (this.player.cash < cost) {
        this.pushNews("Buy failed. You are cash-poor. The market is not accepting vibes as collateral.");
        return;
      }
      this.player.cash -= cost;
      this.player.holdings[market.id] += quantity;
      const priorQty = (this.player.holdings[market.id] - quantity);
      const priorCost = this.player.costBasis[market.id] || 0;
      const newCost = priorCost + cost;
      this.player.costBasis[market.id] = newCost;
      if (priorQty === 0) {
        this.pushNews(`Opened position in ${market.name}. Welcome to the emotional rollercoaster.`);
      }
      market.lastImpact += impact * quantity;
    } else {
      const owned = this.player.holdings[market.id] || 0;
      if (owned < quantity) {
        this.pushNews("Sell failed. You can't sell what you don't own. This isn't social media.");
        return;
      }
      this.player.holdings[market.id] -= quantity;
      this.player.cash += proceeds;
      const avgCost = (this.player.costBasis[market.id] || 0) / Math.max(1, owned);
      const realized = (executionPrice - avgCost) * quantity - COMMISSION_FLAT - COMMISSION_RATE * executionPrice * quantity;
      this.player.realizedPnl += realized;
      this.player.costBasis[market.id] = avgCost * (owned - quantity);
      if (owned - quantity === 0) {
        this.pushNews(`Closed ${market.name}. May your next idea be less character-building.`);
      }
      market.lastImpact -= impact * quantity;
    }
  };

  Game.prototype.adjustTradeSize = function (delta) {
    const steps = [1, 5, 10, 25, 50, 100, 250, 500, 1000];
    let idx = steps.indexOf(this.player.tradeSize);
    if (idx === -1) idx = 2;
    idx = clamp(idx + delta, 0, steps.length - 1);
    this.player.tradeSize = steps[idx];
  };

  Game.prototype.update = function () {
    // Macro drifts
    const macro = this.macro;
    macro.day += 1;

    const inflationTarget = 0.02;
    const rateNeutral = 0.025;

    macro.inflation += 0.1 * (inflationTarget - macro.inflation) + 0.002 * randomNormal();
    macro.inflation = clamp(macro.inflation, -0.01, 0.15);

    macro.interestRate += 0.08 * (rateNeutral - macro.interestRate) + 0.0015 * randomNormal() + 0.2 * (macro.inflation - inflationTarget);
    macro.interestRate = clamp(macro.interestRate, -0.01, 0.15);

    macro.riskAppetite += 0.05 * (0 - macro.riskAppetite) + 0.02 * randomNormal();
    macro.riskAppetite = clamp(macro.riskAppetite, -1, 1);

    macro.sentiment += 0.2 * randomNormal();
    macro.sentiment *= 0.92;

    // Occasional events
    if (macro.day % 90 === 0) {
      const shock = 0.03 * randomNormal();
      macro.riskAppetite = clamp(macro.riskAppetite + shock, -1, 1);
      const headline = shock > 0
        ? "Central bank says 'soft landing'. Markets hear 'free dessert'."
        : "Unexpected policy twist. Translation: fun for volatility, cardio for traders.";
      this.pushNews(headline);
    }

    // Update markets
    for (const m of this.markets) {
      const prev = m.price;
      let delta = 0;

      const idio = m.vol * randomNormal();

      if (m.type === "stock" || m.type === "etf" || m.type === "crypto") {
        const drift = m.drift + 0.001 * macro.riskAppetite - 0.0005 * macro.interestRate + 0.0002 * macro.sentiment;
        const gbm = Math.exp(drift - 0.5 * m.vol * m.vol + m.vol * randomNormal());
        m.price = Math.max(0.1, m.price * gbm);
      } else if (m.type === "bond") {
        const dur = 7.0; // effective duration
        const rateMove = -dur * (macro.interestRate - rateNeutral) + idio;
        m.price = clamp(m.price * (1 + rateMove), 40, 140);
      } else if (m.type === "commodity") {
        const mean = m.id === "OIL" ? 70 : 6;
        const reversion = 0.02 * (mean - m.price);
        m.price = Math.max(0.1, m.price + reversion + idio * m.price * 0.05);
      }

      // Trade impact decays
      m.lastImpact *= 0.95;
      m.price *= (1 + m.lastImpact * 0.0005);

      // Inflation gently nudges nominal prices up
      m.price *= (1 + 0.25 * macro.inflation / 365);

      m.change = (m.price - prev) / prev;

      m.history.push(m.price);
      if (m.history.length > PRICE_HISTORY_LENGTH) m.history.shift();
    }

    // Cash accrual and debt cost
    const player = this.player;
    const equity = this.getEquity();
    const netCash = player.cash;
    const dailyRate = this.macro.interestRate / 365;
    if (netCash >= 0) {
      player.cash += netCash * dailyRate;
    } else {
      const borrowRate = (this.macro.interestRate + 0.04) / 365;
      player.cash += netCash * borrowRate; // negative cash grows (bad)
    }

    // PnL history
    const nw = this.getNetWorth();
    const pnl = nw - STARTING_CASH;
    player.pnlHistory.push(pnl);
    if (player.pnlHistory.length > PRICE_HISTORY_LENGTH) player.pnlHistory.shift();

    // Margin-like nudge (informational only)
    if (equity < 0) {
      this.pushNews("Pro tip: when equity is negative, you're not 'early', you're insolvent.");
    }

    // Autosave occasionally
    if (macro.day % 10 === 0) saveGame(this);
  };

  Game.prototype.getEquity = function () {
    const player = this.player;
    let equity = player.cash;
    for (const m of this.markets) {
      const qty = player.holdings[m.id] || 0;
      equity += qty * m.price;
    }
    return equity;
  };

  Game.prototype.getNetWorth = function () {
    return this.getEquity();
  };

  // ---------- Rendering ----------
  Game.prototype.layout = function () {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;

    const padding = 12;
    const leftPanelWidth = Math.max(280, cw * 0.28);
    const rightPanelWidth = Math.max(280, cw * 0.28);
    const centerWidth = cw - leftPanelWidth - rightPanelWidth - padding * 4;

    return {
      padding,
      header: { x: padding, y: padding, w: cw - padding * 2, h: 56 },
      left: { x: padding, y: padding * 2 + 56, w: leftPanelWidth, h: ch - (padding * 3 + 56) },
      center: { x: padding * 2 + leftPanelWidth, y: padding * 2 + 56, w: centerWidth, h: ch - (padding * 3 + 56) },
      right: { x: padding * 3 + leftPanelWidth + centerWidth, y: padding * 2 + 56, w: rightPanelWidth, h: ch - (padding * 3 + 56) },
      cw, ch,
    };
  };

  Game.prototype.clearUi = function () {
    this.ui.buttons.length = 0;
  };

  Game.prototype.draw = function () {
    const ctx = this.ctx;
    const dpi = withDpi(this.canvas, ctx);
    const L = this.layout();
    this.clearUi();

    ctx.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);

    // Header
    drawRoundedPanel(ctx, L.header, "#111318", "#1b1e26");
    this.drawHeader(L.header);

    // Left: Markets list
    drawRoundedPanel(ctx, L.left, "#0f1116", "#151922");
    this.drawMarkets(L.left);

    // Center: Chart
    drawRoundedPanel(ctx, L.center, "#0f1116", "#151922");
    this.drawCenter(L.center);

    // Right: Portfolio and actions
    drawRoundedPanel(ctx, L.right, "#0f1116", "#151922");
    this.drawRight(L.right);
  };

  Game.prototype.drawHeader = function (rect) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(rect.x + 16, rect.y + 18);
    ctx.fillStyle = "#e6e6e6";
    ctx.font = "600 20px Inter, system-ui, sans-serif";
    ctx.fillText("Capitalism Lab — Snark Edition", 0, 0);

    const cash = formatMoney(this.player.cash);
    const nw = formatMoney(this.getNetWorth());
    const inf = formatPct(this.macro.inflation);
    const rate = formatPct(this.macro.interestRate);
    const speed = `x${this.macro.speedMultiplier}`;

    ctx.font = "500 14px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#b8c1cc";
    const info = `Cash ${cash}   Net Worth ${nw}   Inflation ${inf}   Rate ${rate}   Day ${this.macro.day}   Speed ${speed}`;
    ctx.fillText(info, 0, 24);

    ctx.restore();
  };

  Game.prototype.drawMarkets = function (rect) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    const rowH = 40;
    const headerH = 32;

    ctx.fillStyle = "#93b4ff";
    ctx.font = "600 13px Inter, system-ui, sans-serif";
    ctx.fillText("Markets", rect.x + 12, rect.y + 20);

    const headerY = rect.y + headerH;
    ctx.fillStyle = "#7b8496";
    ctx.font = "600 12px Inter, system-ui, sans-serif";
    ctx.fillText("Asset", rect.x + 12, headerY);
    ctx.fillText("Price", rect.x + rect.w - 180, headerY);
    ctx.fillText("Change", rect.x + rect.w - 80, headerY);

    const startY = headerY + 12;

    const mx = this.mouse.x;
    const my = this.mouse.y;

    for (let i = 0; i < this.markets.length; i++) {
      const m = this.markets[i];
      const y = startY + i * rowH;
      const isHover = mx >= rect.x && mx <= rect.x + rect.w && my >= y && my <= y + rowH;
      const isSelected = this.player.selectedMarketId === m.id;

      if (isSelected) {
        fillRect(ctx, rect.x + 6, y + 4, rect.w - 12, rowH - 8, "#1b2640");
      } else if (isHover) {
        fillRect(ctx, rect.x + 6, y + 4, rect.w - 12, rowH - 8, "#151922");
      }

      ctx.fillStyle = "#e6e6e6";
      ctx.font = "500 14px Inter, system-ui, sans-serif";
      ctx.fillText(m.name, rect.x + 12, y + 24);

      ctx.fillStyle = "#b8c1cc";
      ctx.textAlign = "right";
      ctx.fillText(formatMoney(m.price), rect.x + rect.w - 90, y + 24);
      ctx.textAlign = "left";

      const changeColor = m.change >= 0 ? "#6ee7b7" : "#f87171";
      ctx.fillStyle = changeColor;
      ctx.textAlign = "right";
      ctx.fillText(formatPct(m.change), rect.x + rect.w - 12, y + 24);
      ctx.textAlign = "left";

      // Click area for row
      this.ui.buttons.push({
        x: rect.x, y, w: rect.w, h: rowH,
        onClick: () => { this.selectMarketByIndex(i); }
      });
    }

    ctx.restore();
  };

  Game.prototype.drawCenter = function (rect) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    const market = this.findMarket(this.player.selectedMarketId);
    const history = market.history;

    ctx.fillStyle = "#93b4ff";
    ctx.font = "600 13px Inter, system-ui, sans-serif";
    ctx.fillText(`${market.name} — ${formatMoney(market.price)}`, rect.x + 12, rect.y + 20);

    const chartX = rect.x + 12;
    const chartY = rect.y + 28;
    const chartW = rect.w - 24;
    const chartH = Math.max(100, rect.h * 0.5);

    drawChart(ctx, history, chartX, chartY, chartW, chartH, "#4f8cff");

    // PnL mini chart
    const pnlX = rect.x + 12;
    const pnlY = chartY + chartH + 18;
    const pnlW = rect.w - 24;
    const pnlH = rect.h - (chartH + 54);

    ctx.fillStyle = "#93b4ff";
    ctx.font = "600 13px Inter, system-ui, sans-serif";
    ctx.fillText(`P&L (unrealized + realized): ${formatMoney(this.player.pnlHistory[this.player.pnlHistory.length - 1])}`, pnlX, pnlY - 4);

    drawChart(ctx, this.player.pnlHistory, pnlX, pnlY, pnlW, pnlH, "#6ee7b7");

    ctx.restore();
  };

  Game.prototype.drawRight = function (rect) {
    const ctx = this.ctx;
    ctx.save();

    ctx.fillStyle = "#93b4ff";
    ctx.font = "600 13px Inter, system-ui, sans-serif";
    ctx.fillText("Portfolio & Actions", rect.x + 12, rect.y + 20);

    // Positions
    const posY = rect.y + 30;
    const rowH = 22;
    ctx.fillStyle = "#7b8496";
    ctx.font = "600 12px Inter, system-ui, sans-serif";
    ctx.fillText("Holdings", rect.x + 12, posY + 14);

    let y = posY + 30;
    ctx.font = "500 12px Inter, system-ui, sans-serif";
    for (const m of this.markets) {
      const qty = this.player.holdings[m.id] || 0;
      if (qty === 0) continue;
      ctx.fillStyle = "#b8c1cc";
      ctx.fillText(`${m.name}`, rect.x + 12, y);
      ctx.textAlign = "right";
      ctx.fillText(`${qty} @ ${formatMoney(m.price)}`, rect.x + rect.w - 12, y);
      ctx.textAlign = "left";
      y += rowH;
    }

    // Actions box
    const boxY = y + 8;
    const boxH = 150;
    fillRectRounded(ctx, rect.x + 8, boxY, rect.w - 16, boxH, 10, "#121520");

    const market = this.findMarket(this.player.selectedMarketId);

    ctx.fillStyle = "#e6e6e6";
    ctx.font = "600 14px Inter, system-ui, sans-serif";
    ctx.fillText(`Trade ${market.name}`, rect.x + 16, boxY + 24);

    ctx.fillStyle = "#7b8496";
    ctx.font = "500 12px Inter, system-ui, sans-serif";
    ctx.fillText(`Trade size: ${this.player.tradeSize}  ( +/- to adjust )`, rect.x + 16, boxY + 44);

    // Buttons
    const btnW = (rect.w - 16 - 16 - 8) / 2;
    const btnH = 36;
    const btnY = boxY + 60;
    this.drawButton(rect.x + 16, btnY, btnW, btnH, `Buy ${this.player.tradeSize}`, "#1d4ed8", () => this.tradeSelected(+1));
    this.drawButton(rect.x + 24 + btnW, btnY, btnW, btnH, `Sell ${this.player.tradeSize}`, "#b91c1c", () => this.tradeSelected(-1));

    // Tips
    ctx.fillStyle = "#7b8496";
    ctx.font = "500 11px Inter, system-ui, sans-serif";
    ctx.fillText("Hotkeys: B=Buy, S=Sell, +/-=Size, Space=Speed, R=Reset", rect.x + 16, btnY + btnH + 18);

    // News / Sarcasm feed
    const newsY = btnY + btnH + 40;
    const newsH = rect.y + rect.h - newsY - 8;
    fillRectRounded(ctx, rect.x + 8, newsY, rect.w - 16, newsH, 10, "#121520");
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x + 16, newsY + 10, rect.w - 32, newsH - 20);
    ctx.clip();
    ctx.fillStyle = "#93b4ff";
    ctx.font = "600 12px Inter, system-ui, sans-serif";
    ctx.fillText("News & Tips", rect.x + 16, newsY + 20);

    let ny = newsY + 40;
    ctx.font = "500 12px Inter, system-ui, sans-serif";
    for (let i = this.macro.news.length - 1; i >= 0; i--) {
      const item = this.macro.news[i];
      ctx.fillStyle = "#7b8496";
      ctx.fillText(item.t, rect.x + 16, ny);
      ctx.fillStyle = "#cbd5e1";
      wrapText(ctx, item.m, rect.x + 80, ny, rect.w - 96, 14);
      ny += 40;
      if (ny > newsY + newsH - 24) break;
    }
    ctx.restore();

    ctx.restore();
  };

  Game.prototype.drawButton = function (x, y, w, h, label, color, onClick) {
    const ctx = this.ctx;
    const isHover = this.mouse.x >= x && this.mouse.x <= x + w && this.mouse.y >= y && this.mouse.y <= y + h;
    const bg = isHover ? lighten(color, 0.12) : color;
    fillRectRounded(ctx, x, y, w, h, 8, bg);
    ctx.fillStyle = "#e6e6e6";
    ctx.font = "600 14px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w / 2, y + h / 2 + 1);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    this.ui.buttons.push({ x, y, w, h, onClick });
  };

  // ---------- Main loop ----------
  Game.prototype.loop = function () {
    const now = nowMs();
    const dt = now - this.lastFrameMs;
    this.lastFrameMs = now;

    this.accumulatorMs += dt;
    const stepMs = SIM_TICK_MS / this.macro.speedMultiplier;

    while (this.accumulatorMs >= stepMs) {
      this.update();
      this.accumulatorMs -= stepMs;
    }

    this.draw();
    requestAnimationFrame(this.loop.bind(this));
  };

  // ---------- Drawing helpers ----------
  function drawRoundedPanel(ctx, rect, fill, border) {
    fillRectRounded(ctx, rect.x, rect.y, rect.w, rect.h, 12, fill);
    strokeRectRounded(ctx, rect.x, rect.y, rect.w, rect.h, 12, border);
  }

  function fillRect(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }

  function fillRectRounded(ctx, x, y, w, h, r, color) {
    ctx.fillStyle = color;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fill();
  }

  function strokeRectRounded(ctx, x, y, w, h, r, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    roundRectPath(ctx, x, y, w, h, r);
    ctx.stroke();
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, Math.min(w, h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawChart(ctx, values, x, y, w, h, color) {
    if (!values || values.length < 2) return;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = Math.max(1, (max - min) * 0.1);
    const vmin = min - pad;
    const vmax = max + pad;

    // grid
    ctx.strokeStyle = "#1b2230";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gy = y + (i / 4) * h;
      ctx.beginPath();
      ctx.moveTo(x, gy);
      ctx.lineTo(x + w, gy);
      ctx.stroke();
    }

    ctx.beginPath();
    for (let i = 0; i < values.length; i++) {
      const vx = x + (i / (values.length - 1)) * w;
      const vy = y + h - ((values[i] - vmin) / (vmax - vmin)) * h;
      if (i === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = (text || "").split(" ");
    let line = "";
    for (let n = 0; n < words.length; n++) {
      const testLine = line + words[n] + " ";
      const metrics = ctx.measureText(testLine);
      if (metrics.width > maxWidth && n > 0) {
        ctx.fillText(line, x, y);
        line = words[n] + " ";
        y += lineHeight;
      } else {
        line = testLine;
      }
    }
    ctx.fillText(line, x, y);
  }

  function lighten(hexColor, amount) {
    const c = parseHex(hexColor);
    const lightenAmount = amount;
    const r = clamp(Math.floor(c.r + 255 * lightenAmount), 0, 255);
    const g = clamp(Math.floor(c.g + 255 * lightenAmount), 0, 255);
    const b = clamp(Math.floor(c.b + 255 * lightenAmount), 0, 255);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function parseHex(hex) {
    if (hex.startsWith("#")) hex = hex.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return { r, g, b };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
      return { r: 29, g: 78, b: 216 }; // fallback to blue
    }
    return { r, g, b };
  }

  // ---------- Boot ----------
  window.addEventListener("load", () => {
    const canvas = document.getElementById("game");
    const game = new Game(canvas);

    // A few starter tips with the trademark tone
    const tips = [
      "Buy low, sell high. Revolutionary, we know.",
      "Diversification: because picking winners is hard and denial is easy.",
      "Cash earns interest. Debt also earns interest, just for the other guy.",
      "Inflation: the silent tax that doesn't even say thank you.",
      "Never catch falling knives. Unless you enjoy character development.",
      "Bonds and rates dance. Usually not to your playlist.",
    ];
    for (const tip of tips) game.pushNews(tip);
  });
})();