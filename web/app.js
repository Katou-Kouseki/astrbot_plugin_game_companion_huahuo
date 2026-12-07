(() => {
  "use strict";

  const match = window.location.pathname.match(/\/room\/([A-Za-z0-9_-]{8,80})\/?$/);
  const accessToken = match ? match[1] : "";
  const storageKey = `game-companion:${accessToken}:visitor`;
  const rememberIdentityKey = "game-companion:remember-identity";

  // 房间页常被嵌在 iframe 里打开，有些部署下同源策略不允许访问 localStorage，
  // 裸读会抛 SecurityError 并中断整个脚本（页面直接白屏、什么都点不了）。
  // 这里统一兜底：读不到就当没有，写不进去就忽略——偏好记不住是小事，
  // 房间打不开才是大事。
  function readPreference(key) {
    try {
      const store = window.localStorage;
      return store ? store.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }
  function writePreference(key, value) {
    try {
      const store = window.localStorage;
      if (store) store.setItem(key, value);
    } catch (_) { /* 存不进去不影响本次会话 */ }
  }

  let ucPrevMyTurn = false;         // 上一帧本机是否处于发言轮，用于“轮到你了”提醒
  let ucTurnBannerDone = new Set();  // 已弹出“轮到 X号 发言”提示的 `${轮次}:${玩家号}`（按局重置），被“花火选词”遮罩延迟时也能补弹
  const ucSpeechTyping = {};         // key `${gameUid}:${round}:${pn}` -> {text,node,idx,started,done}，发言文字“逐字加速打出”动画
  let ucSpeechTypingRaf = null;
  let ucResultShownKey = "";         // 已展示过结算动画的本局标识（防重复弹出）
  let ucVoteRevealSet = new Set();   // 已播放票数揭晓动画的轮次号（防重复）
  let ucVoteBannerDone = new Set();  // 已弹出“投票开始”提示的 `${轮次}${pk}`（按局重置）
  let ucShownOutSet = new Set();      // 已播放淘汰动画的玩家编号（防重复，按局重置）
  let ucLastGameUid = "";             // 上一帧对局 uid（用于新一局重置动画/提示状态）
  let ucLastRoundCount = 0;          // 上一帧时间线已渲染的轮次数（用于新轮高亮）
  let ucVoteFlipTimeout = null;       // 票数「？」→数字翻拍的延时句柄
  let ucRevealLockTimer = null;       // 身份卡确认按钮的解锁倒计时句柄（按发词准备时长锁定）
  let ucLastHostScalesKey = "";        // 上次渲染的房主阵营比例键（用于仅在校验变化时回填输入框）
  let ucLastResult = null;             // 本局结果快照，供「分享战报」canvas 生成 PNG
  let ucShownResultUid = "";           // 当前结算卡已展示的游戏 uid（用于跨轮询只在换局时重置按钮状态）
  let ucRecapCache = {};               // uid -> 复盘文案：同局缓存，不重复请求 LLM
  let boardResultShownKey = "";        // 已展示过棋类结算弹窗的本局标识（game_type:completed_games）
  let boardLastResult = null;          // 棋类本局结果快照，供「分享战报」「通知到群」使用
  let ucPrevMyOut = false;             // 上一帧本机是否已出局（用于触发出局提示）
  const ucRevealNodeCache = {};        // key `${gameUid}:${round}` -> {node, at}，让票数揭晓动画跨轮询存活

  // ==== 上游 v0.15.0 新游戏模块（只追加，不改花火原有 10 款） ====
  const V4_GAMES = ["liars_dice", "battleship", "mastermind", "twenty_questions"];
  const V5_GAMES = ["fate_roulette", "ludo", "liars_bar", "old_maid", "custom_board", "truth_or_dare"];
  const V7_COOP_GAMES = ["hanabi", "bomb_defusal", "boss_raid", "coop_minesweeper", "codenames_duet", "the_mind"];
  const V9_GAMES = ["laser_chess", "azul", "chain_reaction", "tsuro", "peggle"];
  const V10_GAMES = ["werewolf", "avalon", "uno", "draw_relay", "texas_holdem"];
  const V13_GAMES_A = ["chess", "go", "hive", "game_2048", "doudizhu", "mahjong"];
  const V13_GAMES_B = ["splendor", "love_letter", "da_vinci_code", "exploding_kittens", "wavelength", "micro_mystery"];
  const V13_GAMES = [...V13_GAMES_A, ...V13_GAMES_B];
  const V15_A_GAMES = ["starlight_auction", "mini_monopoly", "starlight_settlers", "auto_battler", "starlight_chase"];
  const V15_B_GAMES = ["blokus", "carcassonne", "starlight_court", "mini_trpg"];
  const V15_C_GAMES = ["planet_merge", "word_connections", "starlight_echo", "starlight_rhythm", "spire_climb"];
  const V15_GAMES = [...V15_A_GAMES, ...V15_B_GAMES, ...V15_C_GAMES];
  const NEW_GAMES = [
    ...V4_GAMES, ...V5_GAMES, ...V7_COOP_GAMES, ...V9_GAMES,
    ...V10_GAMES, ...V13_GAMES, ...V15_GAMES,
  ];
  // game_type -> 专属舞台 DOM id（谁是卧底用花火自己的舞台，不在此列）
  const NEW_GAME_STAGES = {
    liars_dice: "liarsDiceStage", battleship: "battleshipStage",
    mastermind: "mastermindStage", twenty_questions: "twentyQStage",
    fate_roulette: "fateRouletteStage", ludo: "ludoStage", liars_bar: "liarsBarStage",
    old_maid: "oldMaidStage", custom_board: "customBoardStage", truth_or_dare: "truthOrDareStage",
    hanabi: "hanabiStage", bomb_defusal: "bombDefusalStage", boss_raid: "bossRaidStage",
    coop_minesweeper: "coopMinesweeperStage", codenames_duet: "codenamesDuetStage",
    the_mind: "theMindStage", laser_chess: "laserChessStage", azul: "azulStage",
    chain_reaction: "chainReactionStage", tsuro: "tsuroStage", peggle: "peggleStage",
    werewolf: "werewolfStage", avalon: "avalonStage", uno: "unoStage",
    draw_relay: "drawRelayStage", texas_holdem: "texasHoldemStage",
  };
  let v4Games = null, v5Games = null, v7Games = null, v9Games = null, v10Games = null;
  let v13GamesA = null, v13GamesB = null, v15GamesA = null, v15GamesB = null, v15GamesC = null;
  let v4Features = null;

  // 发言文字“逐字加速打出”：驱动所有在播的发言节点按“先慢后快”的进度曲线逐字展示。
  // 时间线每次轮询会重建 DOM，因此这里缓存节点并在重建时重新挂载，保证动画跨轮询连续。
  // 时间线自动跟随：仅在“贴底”（用户在看最新消息）时把滚动条钉在最底部；
  // 玩家向上翻看历史时绝不强制下拉，不干扰手动滑动。
  function ucAutoFollowTimeline(el) {
    if (!el || !el.isConnected) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 64) {
      el.scrollTop = el.scrollHeight;
    }
  }
  function ucDriveSpeechTyping() {
    const now = performance.now();
    let active = false;
    let typingInTimeline = false;
    for (const k in ucSpeechTyping) {
      const t = ucSpeechTyping[k];
      if (!t.text || !t.node || !t.node.isConnected) { t.done = true; t.node = null; continue; }
      if (t.done) continue;
      if (t.node.closest && t.node.closest("#ucTimeline")) typingInTimeline = true;
      const duration = Math.min(2400, 360 + t.text.length * 55); // 越短越快，一两秒内打完
      const p = Math.min(1, (now - t.started) / duration);
      const revealed = Math.floor(Math.pow(p, 1.7) * t.text.length); // 先慢后快 = 逐字加速
      if (revealed !== t.idx) { t.idx = revealed; t.node.textContent = t.text.slice(0, revealed); }
      if (p < 1) { active = true; }
      else { t.done = true; t.node.textContent = t.text; t.node = null; }
    }
    // 打字过程会让时间线高度缓慢增长：贴底跟随的玩家保持在最新一行可见
    if (typingInTimeline) ucAutoFollowTimeline(document.getElementById("ucTimeline"));
    if (active) { ucSpeechTypingRaf = requestAnimationFrame(ucDriveSpeechTyping); }
    else { ucSpeechTypingRaf = null; }
  }
  function ucStartSpeechTyping(key, text, container) {
    const span = document.createElement("span");
    span.className = "uc-speech-typing";
    container.appendChild(span);
    ucSpeechTyping[key] = { text, node: span, idx: 0, started: performance.now(), done: false };
    if (ucSpeechTypingRaf == null) ucSpeechTypingRaf = requestAnimationFrame(ucDriveSpeechTyping);
  }
  const mobileVisitorToken = new URLSearchParams(window.location.search).get("visitor_token") || "";
  const board = document.getElementById("board");
  const boardStage = document.querySelector(".board-stage");
  const boardColumn = document.querySelector(".board-column");
  const soupStage = document.getElementById("soupStage");
  const diceStage = document.getElementById("diceStage");
  const blackjackStage = document.getElementById("blackjackStage");
  const drawStage = document.getElementById("drawStage");
  const undercoverStage = document.getElementById("undercoverStage");
  const drawCanvas = document.getElementById("drawCanvas");
  const drawContext = drawCanvas.getContext("2d");
  const chatInput = document.getElementById("chatInput");
  const context = board.getContext("2d");
  const toast = document.getElementById("toast");
  let visitorToken = accessToken
    ? readPreference(storageKey) || mobileVisitorToken
    : "";
  let room = null;
  let selectedSide = "human_black";
  let selectedPiece = null;
  let pollTimer = 0;
  let toastTimer = 0;
  let busy = false;
  let chatBusy = false;
  let pendingMove = null;
  let activeRoomView = "game";
  let lastSeenMessageId = 0;
  let renderedDiceSequence = 0;
  let dicePrevHumanScore = null;   // 上一帧玩家分数（用于加分动效）
  let dicePrevBotScore = null;     // 上一帧花火分数（用于加分动效）
  let diceSpinTimer = null;        // 掷骰滚动动画的句柄
  let bjPrevDealerCount = -1;      // 上一帧庄家牌数（-1 表示首次，全量发牌动画）
  let bjPrevHandCounts = new Map(); // 上一帧各手牌牌数：key = uid 或 number
  let bjPrevFinished = null;       // 上一帧是否已结算（用于识别新一局重置）
  let drawStrokes = [];
  let activeDrawStroke = null;
  let drawSyncBusy = false;
  let drawSyncPromise = null;
  let drawDirty = false;
  let drawRevision = -1;
  // 开局换边提醒：按「玩法 + 已完成局数 + 我的执色」去重，保证一局只弹一次
  let sideBannerKey = "";
  let sideBannerPrimed = false;
  let sideBannerTimer = 0;

  /* ============================================================
     Canvas 游戏（五子棋/井字棋/象棋/你画我猜）深/浅配色
     - 所有颜色按"暗色 vs 浅色"分别给值
     - 每个 canvas 重绘函数取对应 palette
     ============================================================ */
  function isDarkTheme() {
    return document.body.classList.contains("dark");
  }

  function getGamePalette(gameType) {
    const dark = isDarkTheme();
    switch (gameType) {
      case "tictactoe":
        return dark
          ? {
              bg: "#2a2a2e",
              line: "#d2d7d4",
              x: "#e07b71",
              o: "#6fb8d0",
              lastMoveHint: "rgba(85, 192, 150, .16)",
            }
          : {
              bg: "#f3f0e8",
              line: "#3e4a44",
              x: "#a33d35",
              o: "#236a72",
              lastMoveHint: "rgba(33, 92, 69, .09)",
            };
      case "gomoku":
        return dark
          ? {
              board: "#3a3530",
              line: "#cbb998",
              star: "#b3a48b",
              blackStone: "#151514",
              whiteStone: "#e9ecef",
              whiteEdge: "#6b7271",
              lastMoveDot: "#e6857c",
            }
          : {
              board: "#d4a85f",
              line: "#5d472c",
              star: "#4a3823",
              blackStone: "#242724",
              whiteStone: "#f7f8f5",
              whiteEdge: "#9da39e",
              lastMoveDot: "#b8483c",
            };
      case "weiqi":
        return dark
          ? {
              board: "#3a352d",
              line: "#a99a7d",
              star: "#948f7f",
              blackStone: "#12140f",
              whiteStone: "#eef1ec",
              whiteEdge: "#7d857f",
              lastMoveDot: "#e6857c",
              hint: "rgba(190, 205, 195, .34)",
            }
          : {
              board: "#dcc089",
              line: "#6b5636",
              star: "#5a472c",
              blackStone: "#22251f",
              whiteStone: "#fbfcf8",
              whiteEdge: "#9aa19b",
              lastMoveDot: "#b8483c",
              hint: "rgba(74, 96, 84, .30)",
            };
      case "xiangqi":
        return dark
          ? {
              board: "#37332a",
              line: "#ccb48a",
              river: "#a58d60",
              red: "#e08a79",
              blackText: "#cdd8d3",
              pieceBg: "#2d2b27",
              pieceRing: "#7a684a",
              legalHint: "rgba(85, 192, 150, .72)",
              lastBox: "#e6857c",
            }
          : {
              board: "#d7a85d",
              line: "#563c23",
              river: "#654528",
              red: "#8b2b24",
              blackText: "#1e2220",
              pieceBg: "#f1d49a",
              pieceRing: "#704e22",
              legalHint: "rgba(28, 104, 70, .72)",
              lastBox: "#b43e35",
            };
      default:
        return null;
    }
  }

  /* ============================================================
     花火打字机动画 + 思考中占位
     - TYPED_PROGRESS：key -> { shownChars, timerId, fullText }
     - TYPED_DONE：已显示完整的消息 key（下次 render 直接跳过动画）
     ============================================================ */
  const TYPED_PROGRESS = new Map();
  const TYPED_DONE = new Set();
  // 每 tick 推进的字符数：1 时平稳，2 时偶尔加速，更有真人感
  const TYPING_BASE_MS = 22;
  const TYPING_JITTER_MS = 18;
  // 长句按总时长压速：短句保持原来的手速，超过 ~90 字就逐步加速，
  // 否则一条 200 字的解说要打 5 秒，看着就像「慢半拍」。
  function typingPace(length) {
    return Math.max(7, Math.min(TYPING_BASE_MS, 2000 / Math.max(1, length)));
  }
  // 思考中占位超时阈值：最后一条玩家消息超过 N 秒还没有 bot 回复，就不再显示了
  const THINKING_TIMEOUT_SEC = 90;

  /** 消息稳定ID（同一消息跨 refresh 不变，用于延续打字机进度） */
  function messageKey(message) {
    const tsMs = Math.round(Number(message.ts || 0) * 1000);
    const sender = String(
      message.role === "bot" ? "花火" : (message.sender_name || message.sender_number || "?")
    );
    const raw = String(message.content || "");
    // 首 24 字符参与指纹，避免长文本拼接过慢
    const head = raw.length > 24 ? raw.slice(0, 24) + raw.length.toString(36) : raw;
    return `${tsMs.toString(36)}|${sender.length.toString(36)}|${head}`;
  }

  /**
   * 停止并清理所有现存打字机定时器（每次 replaceChildren 全量重绘前必须调用，
   * 避免旧 DOM 上的定时器继续跑造成内存泄漏）
   */
  function teardownAllTypingTimers() {
    for (const state of TYPED_PROGRESS.values()) {
      if (state.timerId) {
        clearTimeout(state.timerId);
        state.timerId = null;
      }
    }
  }

  /** 某条 bot 消息的打字机主循环：按自然间隔推进一步，然后 setTimeout 自调度 */
  function runTypingTick(contentEl, key, fullText, onProgress) {
    const state = TYPED_PROGRESS.get(key);
    if (!state) return;
    const pace = state.paceMs || TYPING_BASE_MS;
    if (state.shownChars >= fullText.length) {
      state.timerId = null;
      TYPED_DONE.add(key);
      TYPED_PROGRESS.delete(key);
      onProgress?.(fullText, /* done */ true);
      return;
    }
    // 偶尔在句末 / 标点后多停顿一下，模仿真人思考节奏
    const nextChar = fullText.charAt(state.shownChars);
    const isPunctuation = /[。，、！？!?.;:：；,.]/.test(nextChar);
    const step = isPunctuation ? 1 : (Math.random() < 0.15 ? 2 : 1);
    state.shownChars = Math.min(fullText.length, state.shownChars + step);
    const currentText = fullText.slice(0, state.shownChars);
    // 推进后调用回调：更新 content 文本 + 滚到底
    onProgress?.(currentText, false);
    if (state.shownChars >= fullText.length) {
      state.timerId = null;
      TYPED_DONE.add(key);
      TYPED_PROGRESS.delete(key);
      onProgress?.(fullText, true);
      return;
    }
    const delay = isPunctuation
      ? pace + 110 * (pace / TYPING_BASE_MS) + Math.floor(Math.random() * TYPING_JITTER_MS * (pace / TYPING_BASE_MS))
      : pace + Math.floor(Math.random() * TYPING_JITTER_MS * (pace / TYPING_BASE_MS));
    state.timerId = setTimeout(() => runTypingTick(contentEl, key, fullText, onProgress), delay);
  }

  /**
   * 是否需要展示"花导思考中…"占位：
   * 条件：
   * 1. 有历史消息
   * 2. 最后一条非 system 消息是玩家（user）发的
   * 3. 距该条玩家消息发出时间 < THINKING_TIMEOUT_SEC 秒
   * 4. 该条玩家消息之后再也没有 bot 的发言
   */
  function shouldShowThinking(messages, nowSec) {
    if (!messages || !messages.length) return false;
    let lastBotIdx = -1;
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      const role = messages[i].role || "system";
      if (lastBotIdx === -1 && role === "bot") { lastBotIdx = i; continue; }
      if (lastUserIdx === -1 && role === "user") { lastUserIdx = i; continue; }
      if (lastBotIdx !== -1 && lastUserIdx !== -1) break;
    }
    if (lastUserIdx === -1) return false;
    // 最近一条是 bot 回复了 → 不再思考
    if (lastBotIdx > lastUserIdx) return false;
    const ts = Number(messages[lastUserIdx].ts || 0);
    if (!ts) return false;
    return nowSec - ts < THINKING_TIMEOUT_SEC;
  }

  /* ============================================================
     文本过滤：去掉 QQ 表情代码(如 &&happy&&)，统一 Bot→花火，
     统一 "游戏伴侣"→"花火陪你玩"
     ============================================================ */
  const EMOTICON_MAP = {
    happy: "😊", laugh: "😂", smile: "🙂", grin: "😁", cheerful: "😄", joy: "🤗",
    love: "🥰", like: "❤️", heart: "💗", kiss: "😘", shy: "🥺", cute: "😽",
    sad: "😢", cry: "😭", disappointed: "😞",
    angry: "😠", mad: "😡",
    confused: "😕", thinking: "🤔", hmm: "🧐", worry: "😟",
    sigh: "😮‍💨", sighing: "😮‍💨", helpless: "😔",
    surprised: "😲", shocked: "😱",
    cool: "😎", sunglasses: "🕶️",
    sleepy: "😴", tired: "😩",
    sick: "🤒",
    playful: "😜", tease: "😝", naughty: "😈",
    clap: "👏", nice: "👍", good: "✨", star: "⭐", luck: "🍀",
    sorry: "💦", sweat: "💧",
  };
  // 单/双 `&` 都算：模型偶发输出 `&sigh&&` 这种少一个 & 的写法，不能漏掉
  const EMOTICON_REGEX = /&+([A-Za-z0-9_\u4e00-\u9fa5]{1,16})&+/g;

  /** 清洗显示文本：表情、Bot 字样、旧品牌名。对非字符串安全返回原值 */
  // 插进 innerHTML 的文本必须转义：sanitizeDisplayText 会把 &lt; 还原成 "<"（那是给
  // textContent 用的），直接拼进 HTML 就变成注入点（QQ 昵称可改成 <img onerror=…>）。
  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeDisplayText(value) {
    if (value == null) return value;
    if (typeof value !== "string") return value;
    let out = value
      // 模型偶发把 & 输出成 HTML 实体，先还原，避免 `&amp;&amp;confused&&` 无法命中
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    out = out.replace(EMOTICON_REGEX, (_match, key) => {
      const k = String(key).toLowerCase();
      return EMOTICON_MAP[k] ?? "";
    });
    // 独立的 Bot 字样替换为花火（避免影响变量名，但此处只在展示文本中调用，安全）
    out = out.replace(/\bBot\b/g, "花火");
    out = out.replace(/游戏伴侣/g, "花火陪你玩");
    return out;
  }

  /* ============================================================
     主题 & 背景外观（localStorage 持久化）
     ============================================================ */
  const THEME_KEY = "game-companion:theme";
  const APPEARANCE_KEY = "game-companion:appearance";
  // 双主题皮肤：默认开启星光观星台；关闭后回到花火经典外观。
  const SKIN_KEY = "game-companion:skin";
  // 精简/华丽模式：服务端 lite_ui_default 给默认值，用户顶栏切换后覆盖并记住。
  const PERF_KEY = "game-companion:perf";
  let explicitPerfChoice = null;
  let currentPerf = "full";
  let starlightAssetsLoaded = false;
  // 棋盘背景：只换棋盘底色（图片垫在网格线下面），棋子和线照旧。
  const BOARD_BG_KEY = "game-companion:board-bg";
  // 木纹棋盘：默认开启；用户可在外观设置里关掉回到纯色底。
  const BOARD_WOOD_KEY = "game-companion:board-wood";
  const DEFAULT_BG_URL = new URL("../../assets/background.webp", window.location.href).href;

  const DEFAULT_APPEARANCE = Object.freeze({
    enabled: true,   // 是否启用自定义背景
    dataUrl: null,   // 用户上传的 dataURL，null = 用内置默认图
    blur: 14,        // 0 ~ 30 px
    overlay: 0.75,   // 0 ~ 1 蒙层不透明度（1 = 纯主题色）
  });

  let appearance = loadAppearance();

  // 棋盘背景：{ dataUrl, opacity, image }。image 是加载好的 Image 对象，
  // 只在 dataUrl 变化时重建，每次画棋盘直接复用。
  let boardBackdrop = loadBoardBackdrop();
  let boardWoodEnabled = loadBoardWood();
  let woodPattern = null;  // canvas Pattern 缓存

  function loadBoardWood() {
    const raw = readPreference(BOARD_WOOD_KEY);
    return raw === null || raw === undefined ? true : raw === "1" || raw === "true";
  }

  function saveBoardWood() {
    writePreference(BOARD_WOOD_KEY, boardWoodEnabled ? "1" : "0");
  }

  function loadBoardBackdrop() {
    try {
      const raw = readPreference(BOARD_BG_KEY);
      if (!raw) return { dataUrl: null, opacity: 1, image: null, loadingUrl: "", failedUrl: "" };
      const parsed = JSON.parse(raw);
      return {
        dataUrl: typeof parsed.dataUrl === "string" && parsed.dataUrl ? parsed.dataUrl : null,
        opacity: Number.isFinite(parsed.opacity)
          ? Math.max(0, Math.min(1, parsed.opacity))
          : 1,
        image: null,
        loadingUrl: "",
        failedUrl: "",
      };
    } catch (_e) {
      return { dataUrl: null, opacity: 1, image: null, loadingUrl: "", failedUrl: "" };
    }
  }

  function saveBoardBackdrop() {
    try {
      writePreference(BOARD_BG_KEY, JSON.stringify({
        dataUrl: boardBackdrop.dataUrl,
        opacity: boardBackdrop.opacity,
      }));
      return true;
    } catch (_err) {
      return false;
    }
  }

  // 图片异步加载好后重画一次棋盘；失败就退回默认底色，不阻塞界面。
  function ensureBoardBackdropImage() {
    const url = boardBackdrop.dataUrl;
    if (!url) {
      boardBackdrop.image = null;
      boardBackdrop.loadingUrl = "";
      return;
    }
    // 同一张图加载失败过就不再反复重试，否则每次重绘都会新建一个 Image
    if (boardBackdrop.image || boardBackdrop.loadingUrl === url || boardBackdrop.failedUrl === url) {
      return;
    }
    boardBackdrop.loadingUrl = url;
    const image = new Image();
    image.onload = () => {
      if (boardBackdrop.loadingUrl !== url) return;
      boardBackdrop.image = image;
      boardBackdrop.failedUrl = "";
      drawBoard();
    };
    image.onerror = () => {
      if (boardBackdrop.loadingUrl !== url) return;
      boardBackdrop.image = null;
      boardBackdrop.loadingUrl = "";
      boardBackdrop.failedUrl = url;
    };
    image.src = url;
  }

  /**
   * 铺棋盘底色：先画原底色，再把用户图片按 cover 裁进画布。
   * 图片不透明度可调，调低就露出原底色；网格线与棋子由调用方继续画在上面。
   */
  // 生成木纹图案：暖色底 + 不规则纵向纹理 + 细木射线，缓存成 Pattern 复用。
  function getWoodPattern(ctx) {
    if (woodPattern) return woodPattern;
    const tile = document.createElement("canvas");
    tile.width = 256; tile.height = 256;
    const t = tile.getContext("2d");
    // 底色渐变
    const baseGrad = t.createLinearGradient(0, 0, 256, 0);
    baseGrad.addColorStop(0, "#c99a58");
    baseGrad.addColorStop(0.35, "#d9ac6b");
    baseGrad.addColorStop(0.7, "#c99a58");
    baseGrad.addColorStop(1, "#d4a25e");
    t.fillStyle = baseGrad; t.fillRect(0, 0, 256, 256);
    // 木纹条带（用确定性的正弦叠加，避免每次随机导致棋盘闪烁）
    for (let i = 0; i < 46; i += 1) {
      const x = (i * 37) % 256;
      const amp = 3 + (i % 5) * 2.2;
      const freq = 0.012 + (i % 4) * 0.004;
      t.beginPath();
      for (let y = 0; y <= 256; y += 4) {
        const px = x + Math.sin(y * freq + i) * amp + Math.sin(y * 0.031 + i * 1.7) * 2;
        if (y === 0) t.moveTo(px, y); else t.lineTo(px, y);
      }
      t.strokeStyle = i % 3 === 0 ? "rgba(110, 74, 32, 0.13)" : "rgba(160, 116, 58, 0.10)";
      t.lineWidth = i % 4 === 0 ? 2.2 : 1.1;
      t.stroke();
    }
    // 细木射线
    for (let i = 0; i < 90; i += 1) {
      const x = (i * 71) % 256;
      const y = (i * 113) % 256;
      t.fillStyle = "rgba(120, 84, 40, 0.07)";
      t.fillRect(x, y, 1, 8 + (i % 3) * 6);
    }
    woodPattern = ctx.createPattern(tile, "repeat");
    return woodPattern;
  }

  function paintBoardBackdrop(ctx, width, height, base) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, width, height);
    if (boardWoodEnabled) {
      ctx.save();
      const pattern = getWoodPattern(ctx);
      if (pattern) { ctx.globalAlpha = 0.9; ctx.fillStyle = pattern; ctx.fillRect(0, 0, width, height); }
      ctx.restore();
    }
    if (!boardBackdrop.dataUrl) return;
    ensureBoardBackdropImage();
    const image = boardBackdrop.image;
    if (!image || !image.naturalWidth) return;
    const alpha = Math.max(0, Math.min(1, Number(boardBackdrop.opacity) || 0));
    if (alpha <= 0) return;
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const drawWidth = image.naturalWidth * scale;
    const drawHeight = image.naturalHeight * scale;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(
      image,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    ctx.restore();
  }

  function syncBoardBackdropControls() {
    const opacityRange = document.getElementById("boardBgOpacity");
    const opacityValue = document.getElementById("boardBgOpacityValue");
    const fileLabel = document.getElementById("boardBgFileLabel");
    const percent = Math.round((Number(boardBackdrop.opacity) || 0) * 100);
    if (opacityRange) opacityRange.value = String(percent);
    if (opacityValue) opacityValue.textContent = `${percent}%`;
    if (fileLabel) {
      fileLabel.textContent = boardBackdrop.dataUrl
        ? "已使用我的棋盘图（点击可更换）"
        : "上传棋盘背景图（只换底色，线格保留）";
    }
  }

  function applyBoardBackdrop() {
    ensureBoardBackdropImage();
    syncBoardBackdropControls();
    drawBoard();
  }

  // 上传大图先压到 1200px 以内再存：localStorage 只有 5MB，原图直接塞会溢出。
  function boardImageDataUrl(file, done) {
    const reader = new FileReader();
    reader.onerror = () => done("");
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => done("");
      image.onload = () => {
        const maxSide = 1200;
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        // 先垫白底：PNG 的透明区域转成 JPEG 时不会发黑
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0, width, height);
        try {
          done(canvas.toDataURL("image/jpeg", 0.85));
        } catch (_e) {
          done("");
        }
      };
      image.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  }

  function loadTheme() {
    const saved = readPreference(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    // 首次进入默认深靛蓝观星台，顶栏月亮可切到古星图手卷羊皮纸昼间。
    return "dark";
  }

  function applyTheme(theme) {
    document.body.classList.toggle("dark", theme === "dark");
    // 观星台日间/夜间配色挂 html[data-theme]，canvas 与 CSS 必须一起切
    document.documentElement.dataset.theme = theme;
    window.StarlightSky?.setTheme?.(theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#050916" : "#f1eadb");
    const themeToggle = document.getElementById("themeToggle");
    if (themeToggle) {
      themeToggle.setAttribute(
        "title",
        theme === "dark" ? "切换古星图手卷浅色主题" : "切换星光观星台深色主题"
      );
    }
    setButtonIcon(themeToggle, theme === "dark" ? "sun" : "moon");
    render();
  }

  function saveTheme(theme) {
    writePreference(THEME_KEY, theme);
  }

  function applyPerfMode(mode, persist = false) {
    currentPerf = mode === "lite" ? "lite" : "full";
    if (currentPerf === "lite") document.documentElement.dataset.perf = "lite";
    else delete document.documentElement.dataset.perf;
    if (persist) {
      explicitPerfChoice = currentPerf;
      writePreference(PERF_KEY, currentPerf);
    }
    const btn = document.getElementById("perfToggle");
    if (btn) {
      const lite = currentPerf === "lite";
      const label = lite ? "切换华丽模式（开启完整动效）" : "切换精简模式（关闭光效与重动画）";
      btn.setAttribute("aria-pressed", lite ? "true" : "false");
      btn.setAttribute("title", label);
      btn.setAttribute("aria-label", label);
      setButtonIcon(btn, lite ? "zap" : "sparkles");
    }
    window.StarlightSky?.setLite?.(currentPerf === "lite");
    render();
  }

  let starlightCssEl = null;
  let starlightCompatEl = null;
  let starlightScriptEl = null;

  function syncStarlight() {
    if (!document.body.classList.contains("skin-starlight")) return;
    const theme = document.body.classList.contains("dark") ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    window.StarlightSky?.setTheme?.(theme);
    if (room) window.StarlightSky?.syncRoom?.(room);
  }

  function loadStarlightAssets() {
    const root = document.getElementById("starlightLayerRoot");
    if (root) root.hidden = false;
    const constellation = document.getElementById("slHeaderConstellation");
    if (constellation) constellation.hidden = false;
    const replay = document.getElementById("replaySkyBtn");
    if (replay) replay.hidden = false;
    if (starlightAssetsLoaded) {
      window.StarlightSky?.setLite?.(currentPerf === "lite");
      syncStarlight();
      return;
    }
    starlightCssEl = document.createElement("link");
    starlightCssEl.id = "starlightCss";
    starlightCssEl.rel = "stylesheet";
    starlightCssEl.href = "../../assets/starlight.css";
    starlightCssEl.onerror = () => {
      // 单次加载失败不能把开关永久锁死，下次开关允许重试
      starlightCssEl?.remove();
      starlightCompatEl?.remove();
      starlightScriptEl?.remove();
      starlightCssEl = null;
      starlightCompatEl = null;
      starlightScriptEl = null;
      starlightAssetsLoaded = false;
    };
    document.head.appendChild(starlightCssEl);
    // 花火旧变量与结构兼容层必须后加载，否则观星台只换到 --gc-*，
    // game-panel / brand 仍按花火旧 CSS 渲染成白卡片和错位标题。
    starlightCompatEl = document.createElement("link");
    starlightCompatEl.id = "starlightCompatCss";
    starlightCompatEl.rel = "stylesheet";
    starlightCompatEl.href = "../../assets/starlight_compat.css";
    document.head.appendChild(starlightCompatEl);
    starlightScriptEl = document.createElement("script");
    starlightScriptEl.id = "starlightSkyScript";
    starlightScriptEl.src = "../../assets/starlight_sky.js";
    starlightScriptEl.defer = true;
    starlightScriptEl.onload = () => {
      starlightAssetsLoaded = true;
      window.StarlightSky?.setLite?.(currentPerf === "lite");
      syncStarlight();
    };
    starlightScriptEl.onerror = () => {
      starlightScriptEl?.remove();
      starlightScriptEl = null;
      starlightAssetsLoaded = false;
    };
    document.head.appendChild(starlightScriptEl);
  }

  function unloadStarlightAssets() {
    const root = document.getElementById("starlightLayerRoot");
    if (root) root.hidden = true;
    const constellation = document.getElementById("slHeaderConstellation");
    if (constellation) constellation.hidden = true;
    const replay = document.getElementById("replaySkyBtn");
    if (replay) replay.hidden = true;
    window.StarlightSky?.setLite?.(true);
    starlightCssEl?.remove();
    starlightCompatEl?.remove();
    starlightScriptEl?.remove();
    starlightCssEl = null;
    starlightCompatEl = null;
    starlightScriptEl = null;
    starlightAssetsLoaded = false;
  }

  function applySkin(enabled) {
    document.body.classList.toggle("skin-starlight", !!enabled);
    const input = document.getElementById("starlightSkin");
    if (input) input.checked = !!enabled;
    if (enabled) loadStarlightAssets();
    else unloadStarlightAssets();
  }

  function loadAppearance() {
    try {
      const raw = readPreference(APPEARANCE_KEY);
      // 首次访问：默认直接启用内置背景图（写入 localStorage，避免后续 load/save 不一致）
      if (!raw) {
        const defaults = { ...DEFAULT_APPEARANCE };
        try {
          writePreference(APPEARANCE_KEY, JSON.stringify(defaults));
        } catch (_) { /* ignore */ }
        return defaults;
      }
      const parsed = JSON.parse(raw);
      return {
        enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_APPEARANCE.enabled,
        dataUrl: typeof parsed.dataUrl === "string" ? parsed.dataUrl : DEFAULT_APPEARANCE.dataUrl,
        blur: Number.isFinite(parsed.blur) ? Math.max(0, Math.min(30, parsed.blur)) : DEFAULT_APPEARANCE.blur,
        overlay: Number.isFinite(parsed.overlay) ? Math.max(0, Math.min(1, parsed.overlay)) : DEFAULT_APPEARANCE.overlay,
      };
    } catch (_e) {
      return { ...DEFAULT_APPEARANCE };
    }
  }

  function saveAppearance() {
    try {
      writePreference(APPEARANCE_KEY, JSON.stringify({
        enabled: appearance.enabled,
        // 如果图片太大导致 localStorage 溢出，至少其他参数能保住
        dataUrl: null,
        blur: appearance.blur,
        overlay: appearance.overlay,
      }));
      // 尝试把 dataUrl 塞进去（失败则降级为无图）
      if (appearance.dataUrl) {
        const tmp = JSON.stringify({
          enabled: appearance.enabled,
          dataUrl: appearance.dataUrl,
          blur: appearance.blur,
          overlay: appearance.overlay,
        });
        writePreference(APPEARANCE_KEY, tmp);
      }
    } catch (err) {
      // 配额溢出：清除 dataUrl，至少保留开关和模糊度
      appearance.dataUrl = null;
      try {
        writePreference(APPEARANCE_KEY, JSON.stringify({
          enabled: appearance.enabled,
          dataUrl: null,
          blur: appearance.blur,
          overlay: appearance.overlay,
        }));
      } catch (_) { /* ignore */ }
      showToast("图片太大，无法保存到浏览器；本次已启用，但刷新后会回到内置图。");
    }
  }

  /**
   * 通过 CSS 自定义属性 + body class（bg-on）来驱动背景外观。
   * 不能再用 <style> 动态注入整段文本 —— 浏览器 CSP "style-src 'self'" 会直接拦截，
   * 背景完全不生效还会报错。改用 classList.toggle + CSSOM.setProperty 这两个 CSP 不拦截的操作。
   */
  function applyAppearance() {
    const root = document.documentElement;
    const body = document.body;
    // 1. 开关：控制伪元素显示与否、body 是否透明露出背景图
    body.classList.toggle("bg-on", !!appearance.enabled);
    // 2. 背景图：设置 CSS 变量。 URL 中含引号先转义防止 url("…") 闭合逃逸。
    const imageUrl = (appearance.dataUrl || DEFAULT_BG_URL).replace(/"/g, '\\"');
    root.style.setProperty("--bg-image", `url("${imageUrl}")`);
    // 3. 模糊度
    root.style.setProperty("--bg-blur", `${appearance.blur}px`);
    // 4. 蒙层不透明度（写在 CSS 渐变里的 rgba alpha 中）
    root.style.setProperty("--bg-opacity", String(appearance.overlay));

    // 同步 UI 控件显示
    const bgEnabled = document.getElementById("bgEnabled");
    const blurRange = document.getElementById("blurRange");
    const blurValue = document.getElementById("blurValue");
    const overlayRange = document.getElementById("overlayRange");
    const overlayValue = document.getElementById("overlayValue");
    const fileLabel = document.getElementById("bgFileLabel");
    if (bgEnabled) bgEnabled.checked = appearance.enabled;
    if (blurRange) blurRange.value = String(appearance.blur);
    if (blurValue) blurValue.textContent = `${appearance.blur} px`;
    if (overlayRange) overlayRange.value = String(Math.round(appearance.overlay * 100));
    if (overlayValue) overlayValue.textContent = appearance.overlay.toFixed(2);
    if (fileLabel) {
      fileLabel.textContent = appearance.dataUrl
        ? "已使用我的背景图（点击可更换）"
        : "上传自己的背景图（推荐 16:9 ）";
    }
  }

  function initAppearance() {
    const theme = loadTheme();
    // 先应用主题，再应用背景（背景需要知道暗色/亮色）
    applyTheme(theme);
    applyAppearance();
    const savedPerf = readPreference(PERF_KEY);
    if (savedPerf === "lite" || savedPerf === "full") explicitPerfChoice = savedPerf;
    applyPerfMode(explicitPerfChoice || "full");
    applySkin(readPreference(SKIN_KEY) !== "0");
    // 棋盘背景与主题无关，但要在首次绘制前准备好图片
    applyBoardBackdrop();
  }

  function bindAppearanceControls() {
    const themeToggle = document.getElementById("themeToggle");
    if (themeToggle) {
      themeToggle.addEventListener("click", () => {
        const current = document.body.classList.contains("dark") ? "dark" : "light";
        const next = current === "dark" ? "light" : "dark";
        saveTheme(next);
        applyTheme(next);
        // 主题变化后，背景的蒙层颜色也要重绘
        applyAppearance();
      });
    }

    const panel = document.getElementById("appearancePanel");
    const openBtn = document.getElementById("appearanceBtn");
    const closeBtn = document.getElementById("appearanceClose");
    const mask = document.getElementById("appearanceMask");
    const openPanel = () => { if (panel) panel.hidden = false; icons(); };
    const closePanel = () => { if (panel) panel.hidden = true; };
    if (openBtn) openBtn.addEventListener("click", openPanel);
    if (closeBtn) closeBtn.addEventListener("click", closePanel);
    if (mask) mask.addEventListener("click", closePanel);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && panel && !panel.hidden) closePanel();
    });

    const starlightSkin = document.getElementById("starlightSkin");
    if (starlightSkin) {
      starlightSkin.addEventListener("change", (event) => {
        const enabled = !!event.target.checked;
        writePreference(SKIN_KEY, enabled ? "1" : "0");
        applySkin(enabled);
      });
    }

    const boardWoodToggle = document.getElementById("boardWoodToggle");
    if (boardWoodToggle) {
      boardWoodToggle.checked = boardWoodEnabled;
      boardWoodToggle.addEventListener("change", (event) => {
        boardWoodEnabled = !!event.target.checked;
        saveBoardWood();
        applyBoardBackdrop();
      });
    }

    const perfToggle = document.getElementById("perfToggle");
    if (perfToggle) {
      perfToggle.addEventListener("click", () => {
        const next = currentPerf === "lite" ? "full" : "lite";
        applyPerfMode(next, true);
        showToast(next === "lite" ? "已切换为精简模式（关闭光效与重动画）" : "已切换为华丽模式（开启完整动效）");
      });
    }

    // 观星台脚本自带完整玩法手卷；花火经典模式下用现有规则数据兜底。
    const guideDialog = document.getElementById("gameGuideDialog");
    const guideButton = document.getElementById("guideButton");
    if (guideButton && guideDialog) {
      guideButton.addEventListener("click", () => {
        if (starlightAssetsLoaded) return;
        const key = (room && room.game_type) || "";
        const meta = UC_GAME_META[key] || { name: GAME_LABELS[key] || "当前玩法", rules: [] };
        const kicker = document.getElementById("guideModalKicker");
        const title = document.getElementById("guideModalTitle");
        const body = document.getElementById("guideBody");
        if (kicker) kicker.textContent = "花火手卷 · 玩法指南";
        if (title) title.textContent = meta.name || "当前玩法";
        if (body) {
          body.textContent = "";
          const list = document.createElement("ul");
          (meta.rules || []).forEach((rule) => {
            const li = document.createElement("li");
            li.textContent = rule;
            list.appendChild(li);
          });
          body.appendChild(list);
        }
        guideDialog.showModal();
      });
      document.getElementById("guideClose")?.addEventListener("click", () => guideDialog.close());
      document.getElementById("guideDoneBtn")?.addEventListener("click", () => guideDialog.close());
    }

    const bgEnabled = document.getElementById("bgEnabled");
    if (bgEnabled) {
      bgEnabled.addEventListener("change", (event) => {
        appearance.enabled = !!event.target.checked;
        saveAppearance();
        applyAppearance();
      });
    }

    const blurRange = document.getElementById("blurRange");
    if (blurRange) {
      blurRange.addEventListener("input", (event) => {
        appearance.blur = Math.max(0, Math.min(30, parseInt(event.target.value || "0", 10)));
        applyAppearance();
      });
      blurRange.addEventListener("change", () => saveAppearance());
    }

    const overlayRange = document.getElementById("overlayRange");
    if (overlayRange) {
      overlayRange.addEventListener("input", (event) => {
        const v = parseInt(event.target.value || "0", 10) / 100;
        appearance.overlay = Math.max(0, Math.min(1, v));
        applyAppearance();
      });
      overlayRange.addEventListener("change", () => saveAppearance());
    }

    const bgFile = document.getElementById("bgFile");
    if (bgFile) {
      bgFile.addEventListener("change", (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = ""; // 允许下次选择相同文件
        if (!file) return;
        if (!/^image\//.test(file.type)) {
          showToast("请选择图片格式文件");
          return;
        }
        const reader = new FileReader();
        reader.onerror = () => showToast("图片读取失败");
        reader.onload = () => {
          appearance.dataUrl = String(reader.result || "");
          appearance.enabled = true;
          saveAppearance();
          applyAppearance();
          showToast("背景已应用并保存在本机浏览器");
        };
        reader.readAsDataURL(file);
      });
    }

    const bgUseBuiltin = document.getElementById("bgUseBuiltin");
    if (bgUseBuiltin) {
      bgUseBuiltin.addEventListener("click", () => {
        appearance.dataUrl = null;
        appearance.enabled = true;
        saveAppearance();
        applyAppearance();
        showToast("已恢复内置默认背景图");
      });
    }
    const bgClear = document.getElementById("bgClear");
    if (bgClear) {
      bgClear.addEventListener("click", () => {
        appearance.dataUrl = null;
        saveAppearance();
        applyAppearance();
        showToast("已清除我的背景图，现使用内置默认图");
      });
    }

    // ---- 棋盘背景 ----
    const boardBgFile = document.getElementById("boardBgFile");
    if (boardBgFile) {
      boardBgFile.addEventListener("change", (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = ""; // 允许下次选同一张
        if (!file) return;
        if (!/^image\//.test(file.type)) {
          showToast("请选择图片格式文件");
          return;
        }
        boardImageDataUrl(file, (dataUrl) => {
          if (!dataUrl) {
            showToast("这张图读不出来，换一张试试");
            return;
          }
          boardBackdrop.dataUrl = dataUrl;
          boardBackdrop.image = null;
          boardBackdrop.loadingUrl = "";
          boardBackdrop.failedUrl = "";
          if (!saveBoardBackdrop()) {
            boardBackdrop.dataUrl = null;
            showToast("图片太大存不下，换张小一点的图");
            applyBoardBackdrop();
            return;
          }
          applyBoardBackdrop();
          showToast("棋盘背景已应用（只换底色，线格保留）");
        });
      });
    }
    const boardBgClear = document.getElementById("boardBgClear");
    if (boardBgClear) {
      boardBgClear.addEventListener("click", () => {
        boardBackdrop.dataUrl = null;
        boardBackdrop.image = null;
        boardBackdrop.loadingUrl = "";
        boardBackdrop.failedUrl = "";
        saveBoardBackdrop();
        applyBoardBackdrop();
        showToast("已恢复默认棋盘底色");
      });
    }
    const boardBgOpacity = document.getElementById("boardBgOpacity");
    if (boardBgOpacity) {
      boardBgOpacity.addEventListener("input", (event) => {
        const value = Math.max(0, Math.min(100, parseInt(event.target.value || "0", 10)));
        boardBackdrop.opacity = value / 100;
        syncBoardBackdropControls();
        drawBoard();
      });
      boardBgOpacity.addEventListener("change", () => saveBoardBackdrop());
    }
  }

  // 上游模块需要的宿主工具：花火用不上的做轻量实现，保证模块可安全创建/渲染
  function roundedRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
  function isLiteEffects() { return false; }
  function currentServerSeconds() { return Date.now() / 1000; }
  function startBoardAnimation() { /* 花火棋盘动画由原有逻辑驱动 */ }
  function setButtonIcon(container, iconName, iconId = "") {
    if (!container) return;
    const node = document.createElement("i");
    if (iconId) node.id = iconId;
    node.setAttribute("data-lucide", iconName);
    container.replaceChildren(node);
    icons();
  }
  function botDisplayName() { return "花火"; }
  function showMilestoneBanner() { /* 花火不启用上游里程碑横幅 */ }
  function launchCelebration() { /* 花火沿用自己的结算动画 */ }
  const SoundFX = new Proxy({}, { get: () => () => {} });

  function icons() {
    if (window.lucide?.createIcons) window.lucide.createIcons();
  }

  // lucide.createIcons() 会把 <i> 换成 <svg>，原 id 随之消失；切换图标时要重建节点。
  function setButtonIcon(button, name) {
    if (!button) return;
    button.querySelectorAll("svg, i[data-lucide]").forEach((node) => node.remove());
    const icon = document.createElement("i");
    icon.setAttribute("data-lucide", name);
    button.prepend(icon);
    icons();
  }

  function endpoint(action, query = "") {
    return new URL(`../../api/room/${accessToken}/${action}${query}`, window.location.href).toString();
  }

  function showToast(message, duration = 2600) {
    if (!toast) return;
    window.clearTimeout(toastTimer);
    toast.textContent = sanitizeDisplayText(message);
    toast.hidden = false;
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, Math.max(800, Number(duration) || 2600));
  }

  /* ============================================================
     房间动态提醒（顶部窄条浮层）
     - 事件：进入房间 / 离开房间 / 从观众席入座 / 从玩家席退回观众席
     - 只做一个 20px 头像 + 名字 + 一句话的细条，pointer-events:none，不遮棋盘点击
     - 同一访客同一类动作用 CD 兜住（默认 15 秒），频繁进出不会刷屏
     ============================================================ */
  const ACTIVITY_COOLDOWN_MS = 15000;
  const ACTIVITY_GAP_MS = 800;
  const ACTIVITY_LIFE_MS = 3400;
  const ACTIVITY_MAX_VISIBLE = 3;
  const ACTIVITY_TEXT = {
    join: "进入了房间",
    leave: "离开了房间",
    return: "回到了房间",
    "seat-in": "坐上了玩家席",
    "seat-out": "退回了观众席",
  };
  // 进场/离场/回场共用一个桶，入座/退席共用一个桶：既不会漏掉「刚进来又坐下」，
  // 也不会被同一人反复进出刷屏
  const ACTIVITY_BUCKET = {
    join: "presence",
    leave: "presence",
    return: "presence",
    "seat-in": "seat",
    "seat-out": "seat",
  };
  let activityCooldown = new Map();
  let activityQueue = [];
  let activityTimer = 0;
  let activityPrimed = false;

  function activityAllowed(visitor, kind, cooldownMs = ACTIVITY_COOLDOWN_MS) {
    const key = `${rosterKey(visitor)}:${ACTIVITY_BUCKET[kind] || kind}`;
    const now = Date.now();
    const last = activityCooldown.get(key) || 0;
    if (cooldownMs > 0 && now - last < cooldownMs) return false;
    activityCooldown.set(key, now);
    if (activityCooldown.size > 240) {
      activityCooldown.forEach((stamp, mapKey) => {
        if (now - stamp > Math.max(cooldownMs, ACTIVITY_COOLDOWN_MS)) {
          activityCooldown.delete(mapKey);
        }
      });
    }
    return true;
  }

  function activityName(visitor) {
    const raw = sanitizeDisplayText(memberName(visitor)) || "观众";
    return { text: raw, initial: raw.slice(0, 1) || "观" };
  }

  function enqueueActivity(visitor, kind) {
    if (!ACTIVITY_TEXT[kind]) return;
    if (activityQueue.length >= 4) return;
    activityQueue.push({ visitor, kind });
    drainActivity();
  }

  function drainActivity() {
    if (activityTimer) return;
    const container = document.getElementById("roomActivity");
    if (!container || !activityQueue.length) return;
    if (container.childElementCount >= ACTIVITY_MAX_VISIBLE) {
      activityTimer = window.setTimeout(() => {
        activityTimer = 0;
        drainActivity();
      }, ACTIVITY_GAP_MS);
      return;
    }
    const item = activityQueue.shift();
    mountActivity(container, item);
    activityTimer = window.setTimeout(() => {
      activityTimer = 0;
      drainActivity();
    }, ACTIVITY_GAP_MS);
  }

  function mountActivity(container, item) {
    const name = activityName(item.visitor);
    const node = document.createElement("div");
    node.className = `room-activity-item ${item.kind}`;
    const avatar = document.createElement("span");
    avatar.className = "room-activity-avatar";
    const avatarUrl = String(item.visitor?.avatar_url || "");
    if (avatarUrl) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.addEventListener("error", () => {
        img.remove();
        avatar.textContent = name.initial;
      });
      img.src = avatarUrl;
      avatar.appendChild(img);
    } else {
      avatar.textContent = name.initial;
    }
    const text = document.createElement("span");
    text.className = "room-activity-text";
    const who = document.createElement("strong");
    who.textContent = name.text;
    who.title = name.text;
    const action = document.createElement("span");
    action.textContent = ACTIVITY_TEXT[item.kind];
    text.append(who, action);
    node.append(avatar, text);
    container.appendChild(node);
    window.requestAnimationFrame(() => node.classList.add("show"));
    window.setTimeout(() => {
      node.classList.remove("show");
      window.setTimeout(() => node.remove(), 240);
    }, ACTIVITY_LIFE_MS);
  }

  function rosterKey(visitor) {
    // uid 由服务端按访客 token 哈希下发：座位重编号、号码与花火座位撞号都不会认错人
    const uid = String(visitor?.uid || "");
    return uid || `n${Number(visitor?.number)}`;
  }

  function collectRosterEvents(previous, current) {
    if (!activityPrimed) {
      activityPrimed = true;
      return [];
    }
    if (!Array.isArray(previous) || !Array.isArray(current)) return [];
    const selfKey =
      String(room?.visitor_uid || "") || `n${Number(room?.visitor_number)}`;
    const events = [];
    const previousMap = new Map(previous.map((item) => [rosterKey(item), item]));
    current.forEach((visitor) => {
      const key = rosterKey(visitor);
      const before = previousMap.get(key);
      previousMap.delete(key);
      // 自己的进出/落座由自己的界面变化体现，机器人（花火）不提醒
      if (key === selfKey || visitor.is_ai) return;
      if (!before) {
        if (visitor.online) events.push({ visitor, kind: "join" });
        return;
      }
      if (!before.online && visitor.online) {
        // 只有「之前确认离开过」才提示回来了；切后台被节流的那次不提示，
        // 否则每次切回来都要弹一遍
        if (Number(before.left_at) > 0) {
          events.push({ visitor, kind: "return" });
        }
        return;
      }
      if (before.online && !visitor.online) {
        // 服务端只在「显式离开」（关页面 / 点离开）时写 left_at。
        // 没有 left_at 说明只是心跳超时（切后台/断网），静默处理，不再误报离开。
        if (Number(visitor.left_at) > 0) {
          events.push({ visitor, kind: "leave" });
        }
        return;
      }
      if (!visitor.online) return;
      if (!before.is_player && visitor.is_player) {
        events.push({ visitor, kind: "seat-in" });
      } else if (before.is_player && !visitor.is_player) {
        events.push({ visitor, kind: "seat-out" });
      }
    });
    previousMap.forEach((visitor) => {
      if (rosterKey(visitor) === selfKey || visitor.is_ai) return;
      if (!visitor.online) return;
      // 不再出现在名册里：只要上一帧还在线，就当作离开
      events.push({ visitor, kind: "leave" });
    });
    return events;
  }

  function handleRosterActivity(previous, current) {
    // 先做 diff（顺带建立基线），再按配置过滤，配置热改后下一轮就生效
    const events = collectRosterEvents(previous, current);
    if (!events.length) return;
    const config = room?.activity_toast || {};
    if (config.enabled === false) return;
    const cooldownSeconds = Number(config.cooldown_seconds);
    const cooldownMs = Number.isFinite(cooldownSeconds)
      ? Math.max(0, cooldownSeconds) * 1000
      : ACTIVITY_COOLDOWN_MS;
    // 「观众进出也提醒」关闭时：纯观众的出现/离开不弹，落座/退席与玩家的进出照旧
    const showSpectators = config.spectators !== false;
    events.forEach(({ visitor, kind }) => {
      if (ACTIVITY_BUCKET[kind] === "presence" && !showSpectators && !visitor.is_player) {
        return;
      }
      if (!activityAllowed(visitor, kind, cooldownMs)) return;
      enqueueActivity(visitor, kind);
    });
  }

  /* 通用二次确认弹层：返回 Promise<boolean>，取消 / ESC / 点遮罩都算 false。
     以后新增不可逆操作（认输、清空战绩等）直接复用，不要再弹 window.confirm。 */
  let confirmResolver = null;
  let confirmRestoreFocus = null;

  function askConfirm(options = {}) {
    const overlay = document.getElementById("confirmOverlay");
    const okButton = document.getElementById("confirmOk");
    const cancelButton = document.getElementById("confirmCancel");
    const title = options.title || "确认操作";
    const message = options.message || "";
    if (!overlay || !okButton || !cancelButton) {
      return Promise.resolve(window.confirm(message || title));
    }
    // 同一时刻只保留一个确认框：上一个未决的直接按取消处理，避免 Promise 泄漏
    if (confirmResolver) settleConfirm(false);
    const titleEl = document.getElementById("confirmTitle");
    const messageEl = document.getElementById("confirmMessage");
    if (titleEl) titleEl.textContent = title;
    if (messageEl) messageEl.textContent = message;
    okButton.textContent = options.confirmText || "确定";
    cancelButton.textContent = options.cancelText || "取消";
    confirmRestoreFocus = document.activeElement;
    overlay.hidden = false;
    // 默认聚焦「取消」：破坏性操作不应被一次回车误确认
    cancelButton.focus();
    return new Promise((resolve) => { confirmResolver = resolve; });
  }

  function settleConfirm(result) {
    if (!confirmResolver) return;
    const resolve = confirmResolver;
    confirmResolver = null;
    const overlay = document.getElementById("confirmOverlay");
    if (overlay) overlay.hidden = true;
    const restore = confirmRestoreFocus;
    confirmRestoreFocus = null;
    if (restore && typeof restore.focus === "function") restore.focus();
    resolve(Boolean(result));
  }

  function showUcIdentityReveal(my) {
    const overlay = document.getElementById("ucRevealOverlay");
    if (!overlay || !my || (!my.camp && !my.word)) return;
    // 结束预热，展示正式身份牌
    const preheat = document.getElementById("ucPreheat");
    if (preheat) preheat.hidden = true;
    const cardEl = document.getElementById("ucRevealCard");
    if (cardEl) cardEl.hidden = false;
    const decktop = document.querySelector(".uc-reveal-decktop");
    const campEl = document.getElementById("ucRevealCamp");
    const wordEl = document.getElementById("ucRevealWord");
    const hintEl = document.getElementById("ucRevealHint");
    const gameNoEl = document.getElementById("ucRevealGameNo");
    // 展示本局座位号（每局给玩家排的座次）
    if (gameNoEl) gameNoEl.textContent = my.player_number ? `本局座位号：${my.player_number} 号` : "";
    if (my.camp) {
      const campMap = {
        civilian: ["平民", "is-civilian", "你是平民：你的词条和大多数玩家一致。找到卧底，把卧底投票出局即可获胜。"],
        undercover: ["卧底", "is-undercover", "你是卧底：你的词条与多数人不同。隐藏好自己，把平民投票出局即可获胜。"],
        whiteboard: ["白板", "is-whiteboard", "你是白板：你没有词条。先模仿别人混入，等卧底全部出局后你就赢了。"],
      };
      const [campName, cls, hint] = campMap[my.camp] || [ucCampText(my.camp), "", "请妥善保管自己的词条，不要向其他玩家透露。"];
      if (decktop) decktop.textContent = "你的身份是";
      campEl.textContent = my.camp === "whiteboard" ? "白板" : campName;
      campEl.className = `uc-reveal-camp ${cls || ""}`;
      if (my.camp === "whiteboard") {
        wordEl.textContent = "无词条 · 靠猜";
      } else {
        wordEl.textContent = my.word || "—";
      }
      hintEl.textContent = hint;
    } else {
      // 关闭「告知身份」：只展示词条，不显示身份
      if (decktop) decktop.textContent = "本局你的词条";
      campEl.textContent = "词条已发放";
      campEl.className = "uc-reveal-camp is-word-only";
      wordEl.textContent = my.word || "—";
      hintEl.textContent = "本局未告知身份，请凭词条谨慎发言，不要向其他玩家透露。";
    }
    const card = document.getElementById("ucRevealCard");
    // 重新触发入场动画
    card.style.animation = "none";
    void card.offsetWidth;
    card.style.animation = "";
    overlay.hidden = false;
    // 「确认」按钮按「发词准备时长」锁定：倒计时结束后才可点击确认
    const btn = document.getElementById("ucRevealClose");
    const prepareSeconds = Math.max(
      0,
      Number((typeof room !== "undefined" && room && room.undercover_prepare_seconds) || 0)
    );
    window.clearInterval(ucRevealLockTimer);
    if (!btn) return;
    if (prepareSeconds <= 0) {
      btn.disabled = false;
      btn.textContent = "知道了，开始游戏";
      return;
    }
    btn.disabled = true;
    const end = Date.now() + prepareSeconds * 1000;
    const tick = () => {
      const remain = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      if (remain <= 0) {
        window.clearInterval(ucRevealLockTimer);
        btn.disabled = false;
        btn.textContent = "知道了，开始游戏";
      } else {
        btn.textContent = `${remain} 秒后可确认`;
      }
    };
    tick();
    ucRevealLockTimer = window.setInterval(tick, 500);
  }

  // 发词前先播放一段“甄选词条”预热，再弹出身份牌
  const UC_PREHEAT_MS = 6000;
  let ucPreheatTimer = null;
  let ucPreheatCounter = null;
  function showUcPreheatCountdown() {
    const secEl = document.getElementById("ucPreheatSec");
    if (!secEl) return;
    const end = Date.now() + UC_PREHEAT_MS;
    window.clearInterval(ucPreheatCounter);
    const tick = () => {
      const remain = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      secEl.textContent = remain > 0 ? `约 ${remain} 秒后发放…` : "";
    };
    tick();
    ucPreheatCounter = window.setInterval(tick, 500);
  }
  function revealUcIdentity(my) {
    if (!my || (!my.camp && !my.word)) return;
    const overlay = document.getElementById("ucRevealOverlay");
    if (!overlay) return;
    const cardEl = document.getElementById("ucRevealCard");
    const preheat = document.getElementById("ucPreheat");
    if (cardEl) cardEl.hidden = true;
    if (preheat) preheat.hidden = false;
    showUcPreheatCountdown();
    overlay.hidden = false;
    window.clearTimeout(ucPreheatTimer);
    ucPreheatTimer = window.setTimeout(() => {
      window.clearInterval(ucPreheatCounter);
      showUcIdentityReveal(my);
    }, UC_PREHEAT_MS);
  }

  /**
   * 按游戏类型展示的规则与标题：右侧通用「游戏规则 + 全局战绩」面板按当前游戏显示对应内容。
   */
  const UC_GAME_META = {
    gomoku: {
      name: "五子棋",
      rules: [
        "黑白双方轮流落子于 15×15 棋盘交叉点。",
        "任意方向率先连成五子的一方获胜。",
        "落子后不可悔棋（与花火对弈时由棋力决定强弱）。",
      ],
    },
    xiangqi: {
      name: "中国象棋",
      rules: [
        "按中国象棋标准规则，红黑双方轮流走子，红方先行。",
        "将死或困毙对方「将/帅」即获胜；提前认输或超时判负。",
        "可以两人同房各执一方，也能和花火对局（由 Pikafish 引擎走子）。",
      ],
    },
    weiqi: {
      name: "围棋",
      rules: [
        "黑白双方轮流在交叉点落子，黑方先行；被完全围住的棋子会被提走。",
        "禁止自杀与全局同形（劫），被提后不能立刻原位反提。",
        "双方连续「停一手」即终局，按中国规则数子（子 + 空，黑贴目）。",
        "终局前请把死子吃净——这里不做死活标记，界面右侧胜率只是形势估算。",
      ],
    },
    tictactoe: {
      name: "井字棋",
      rules: [
        "3×3 网格上双方轮流落子。",
        "任意一行、一列或一条对角线率先集满三子的一方获胜。",
      ],
    },
    othello: {
      name: "黑白棋",
      rules: [
        "8×8 棋盘，黑方先行；落子必须夹住并翻转至少一枚对方棋子。",
        "合法位置会显示提示点；一方无合法落子时自动跳过，由对方继续。",
        "棋盘填满或双方都无合法步时结算，棋子较多的一方获胜。",
      ],
    },
    turtle_soup: {
      name: "海龟汤",
      rules: [
        "主持人给出一个神秘汤面，你通过提问还原背后真相。",
        "只有能回答「是 / 否 / 无关」的问题才会被揭晓。",
        "可用提示、猜关键事实来逐步逼近完整汤底。",
      ],
    },
    pig_dice: {
      name: "贪心骰子",
      rules: [
        "轮流掷骰：只要不出「1」就把本轮点数累加，可随时「收手」稳拿积分。",
        "一旦掷出「1」，本轮累计点数全部作废。",
        "先达到目标分、或轮次结束时积分最高者获胜。",
      ],
    },
    draw_guess: {
      name: "你画我猜",
      rules: [
        "玩家按题目作画，花火根据画面猜答案。",
        "每次作答消耗一次猜测机会，限次内猜中即算合作成功。",
      ],
    },
    blackjack: {
      name: "二十一点",
      rules: [
        "目标：手牌点数尽量接近 21 且不超过 21（爆牌即输）。",
        "A 可作 1 或 11，J/Q/K 记为 10。",
        "你决定「要牌」或「停牌」，再与庄家（花火）比大小。",
      ],
    },
    undercover: {
      name: "谁是卧底",
      rules: [
        "【平民】找出混在玩家中所有的卧底和白板",
        "【卧底】隐藏自己，直到所有平民出局，或者存活至仅剩2人为止",
        "【白板】没有词条，根据其他玩家的发言推测词条，找出卧底或者存活到仅剩2人为止，白板不会出现在前两名发言玩家当中",
        "【词条】除了白板以外，其他玩家的发言中不允许出现词条本身。当白板的发言内容中包含任意一个词条时，白板获胜",
      ],
    },
    connect4: { name: "四子棋", rules: ["轮流选列落子，棋子落到该列最低空位。", "横向、纵向或斜向先连成四子者获胜。"] },
    liars_dice: { name: "大话骰", rules: ["轮流喊出骰子数量与点数，下一位可加注或质疑。", "质疑失败者扣一颗骰子，先失去全部骰子者输。"] },
    battleship: { name: "海战棋", rules: ["先暗中布置舰船，再轮流报坐标射击。", "先击沉对方全部舰船者获胜。"] },
    mastermind: { name: "珠玑妙算", rules: ["根据颜色排列得到的反馈，在有限轮次内推断秘密序列。"] },
    twenty_questions: { name: "20问", rules: ["用不超过限定次数的是非提问锁定谜底。", "花火主持时由系统判定，玩家想词时由玩家点选判定。"] },
    fate_roulette: { name: "命运轮盘", rules: ["转动轮盘，落到哪一格就执行对应事件。"] },
    ludo: { name: "飞行棋", rules: ["掷骰移动棋子，先把自己所有棋子送回终点者获胜。"] },
    liars_bar: { name: "骗子酒馆", rules: ["轮流出牌并做出声明，质疑失败者接受惩罚。"] },
    old_maid: { name: "抽鬼牌", rules: ["轮流抽取对手手牌并配对丢弃，最后拿着鬼牌的人输。"] },
    custom_board: { name: "自定义冒险棋", rules: ["在内置或自定义棋盘的格子间前进，触发格子上的事件。", "工坊里可编辑格子并保存自己的模板。"] },
    truth_or_dare: { name: "真心话大冒险", rules: ["选择真心话或大冒险，按抽到的题目完成。", "可在卡组工坊里编辑并使用自己的专属卡组。"] },
    hanabi: { name: "烟花协奏", rules: ["合作玩法：你看到别人的手牌却看不到自己的。", "用有限提示帮队友按颜色顺序打出完整烟花序列。"] },
    bomb_defusal: { name: "双人拆弹", rules: ["两人协作，按已核验手册操作面板模块。", "在倒计时结束前完成全部拆弹步骤。"] },
    boss_raid: { name: "秘境共斗", rules: ["组队挑战强敌，轮流出牌或释放技能。", "合力击败 Boss 即获胜。"] },
    coop_minesweeper: { name: "协力扫雷", rules: ["合作排雷，避开地雷并共同找出所有安全格。", "踩雷则全队失败。"] },
    codenames_duet: { name: "双人代号", rules: ["一人给出暗号，队友根据公开词表猜词。", "在限定次数内找齐目标词，注意避开危险词。"] },
    the_mind: { name: "心灵感应", rules: ["合作出牌，按数字从小到大依次打出。", "玩家之间不能明示手牌信息。"] },
    laser_chess: { name: "星镜折射", rules: ["布置或移动镜面，让光线按目标路径折射。"] },
    azul: { name: "琉璃花窗", rules: ["轮流抽取瓷砖铺到自己的图案板。", "按完整行列与套装计分，留下空格会扣分。"] },
    chain_reaction: { name: "量子链爆", rules: ["在格子上放置棋子，达到阈值即爆炸并波及相邻格。"] },
    tsuro: { name: "星河航道", rules: ["放置路径板块，让自己的标记沿路径前进。", "走出边界即出局，最后留在盘上者获胜。"] },
    peggle: { name: "星辉弹珠", rules: ["弹射小球击打目标与特殊钉。", "利用反弹与连击拿到高分。"] },
    werewolf: { name: "月影狼人杀", rules: ["狼人夜间袭击，平民白天发言投票。", "找出并放逐所有狼人，或让狼人取得人数优势。"] },
    avalon: { name: "阿瓦隆", rules: ["好人阵营暗中完成任务，坏人设法破坏。", "根据发言与任务结果判断身份。"] },
    uno: { name: "霓虹UNO", rules: ["按颜色或数字出牌，先出完手牌者获胜。", "特殊牌可跳过、反转或罚抽。"] },
    draw_relay: { name: "灵魂画手传声筒", rules: ["依次作画与猜词，把最初的词传到最后一位玩家。"] },
    texas_holdem: { name: "星曜德州扑克", rules: ["用底牌与公共牌组成最佳五张牌。", "按牌力大小争夺筹码。"] },
    chess: { name: "国际象棋", rules: ["按国际象棋标准规则轮流走子，将死对方王获胜。"] },
    go: { name: "迷你围棋", rules: ["轮流落子围地，提走被围住的棋子，终局围地多者获胜。"] },
    hive: { name: "昆虫棋", rules: ["围绕蜂巢放置与移动虫子，包围对方蜂后获胜。"] },
    game_2048: { name: "星穹2048", rules: ["合并相同数字的方块，目标是合成 2048。"] },
    doudizhu: { name: "斗地主", rules: ["三名玩家中一人当地主，另外两人组成农民。", "先出完手中牌的一方获胜。"] },
    mahjong: { name: "星穹麻将", rules: ["摸牌、出牌并凑成和牌牌型，率先胡牌者获胜。"] },
    splendor: { name: "璀璨宝石", rules: ["收集宝石筹码与开发卡牌，先达到目标声望者获胜。"] },
    love_letter: { name: "星穹密信", rules: ["使用效果各异的角色牌，猜中对方手牌即可得分。"] },
    da_vinci_code: { name: "达芬奇密码", rules: ["通过有限提问与推理确定对方手中的数字牌。"] },
    exploding_kittens: { name: "超新星炸弹猫", rules: ["抽牌时避免抽到炸弹，用解救牌化险为夷。"] },
    wavelength: { name: "星盘波长", rules: ["根据模糊线索在光谱上定位目标位置，越接近得分越高。"] },
    micro_mystery: { name: "迷你搜证推理", rules: ["通过搜证与提问还原事件真相。"] },
    planet_merge: { name: "行星大合成", rules: ["合成同类行星，逐步解锁更高级星球。"] },
    word_connections: { name: "星穹连词", rules: ["找出词语之间的关联并正确分组。"] },
    starlight_echo: { name: "星盘回响", rules: ["根据星盘留下的回声线索推理答案。"] },
    starlight_rhythm: { name: "星轨节拍", rules: ["跟随节奏点击，精准命中节拍得分。"] },
    spire_climb: { name: "星穹爬塔", rules: ["逐层爬塔，选择卡牌与路线击败守关者。"] },
    starlight_auction: { name: "星穹拍卖行", rules: ["在预算内竞价拍得物品，取得最高总价值者获胜。"] },
    mini_monopoly: { name: "迷你星际大富翁", rules: ["掷骰走格、购置地产，促使对手破产。"] },
    starlight_settlers: { name: "星海拓荒", rules: ["布局与经营资源，抢占星域据点得分。"] },
    auto_battler: { name: "星穹迷你自走棋", rules: ["布置阵容后自动战斗，击败对手队伍。"] },
    starlight_chase: { name: "星海追凶", rules: ["根据线索追踪并锁定目标。"] },
    blokus: { name: "星界拼砖", rules: ["轮流放置多格拼块，拼块只能角接触。", "无法落子即结束，占地最多者获胜。"] },
    carcassonne: { name: "星界卡卡颂", rules: ["拼接板块并派出随从占领城市、道路与修道院。", "板块用尽后按占领情况计分。"] },
    starlight_court: { name: "星穹荒诞法庭", rules: ["轮流陈述与裁决，争取判罚倾向自己。"] },
    mini_trpg: { name: "10回合微跑团", rules: ["在十回合内做出选择推进剧情，达成目标结局。"] },
  };

  /**
   * 渲染全局胜场榜（跨房间汇总当前游戏类型数据，按胜场降序，最多前 10 名）。
   */
  function renderLeaderboard(room) {
    const board = document.getElementById("ucLeaderboard");
    if (!board) return;
    const list = Array.isArray(room.leaderboard) ? room.leaderboard : [];
    board.innerHTML = "";
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "uc-lb-empty";
      empty.textContent = "暂无全局战绩，快来打一局吧～";
      board.appendChild(empty);
      return;
    }
    const medals = ["🥇", "🥈", "🥉"];
    list.slice(0, 10).forEach((row, idx) => {
      const el = document.createElement("div");
      el.className = "uc-lb-row" + (idx === 0 ? " is-top" : "");
      const rank = document.createElement("span");
      rank.className = "uc-lb-rank";
      rank.textContent = medals[idx] || `${idx + 1}`;
      const name = document.createElement("span");
      name.className = "uc-lb-name";
      name.textContent = sanitizeDisplayText(String(row.name || "未知玩家"));
      const wins = document.createElement("span");
      wins.className = "uc-lb-wins";
      // 棋类玩法带胜率（games 与 winrate 由后端提供）；其余玩法只显示胜场
      const games = Number(row.games) || 0;
      const winrate = Number(row.winrate) || 0;
      wins.textContent = games
        ? `${Number(row.wins) || 0} 胜 · ${winrate.toFixed(0)}%`
        : `${Number(row.wins) || 0} 胜`;
      el.appendChild(rank);
      el.appendChild(name);
      el.appendChild(wins);
      board.appendChild(el);
    });
  }

  /**
   * 按当前游戏类型刷新右栏「游戏规则 + 全局战绩」的内容（规则文案、标题、排行榜）。
   */
  // ===== 终局复盘条：逐步回看五子棋/象棋/井字棋/黑白棋/四子棋 =====
  const REPLAY_GAMES = ["gomoku", "xiangqi", "tictactoe", "othello", "connect4"];
  let replaySteps = [];
  let replayIndex = 0;
  let replayKey = "";
  let replayTimer = 0;

  function stopReplayPlay() {
    if (replayTimer) { window.clearInterval(replayTimer); replayTimer = 0; }
    const label = document.getElementById("replayPlayLabel");
    if (label) label.textContent = "回放";
  }

  function replayBoardAt(stepCount) {
    const game = room?.game;
    if (!game || !REPLAY_GAMES.includes(room.game_type)) return null;
    const limit = Math.max(0, Math.min(replaySteps.length, stepCount));
    const last = limit > 0 ? replaySteps[limit - 1] : null;
    if (room.game_type === "xiangqi") {
      // 从初始盘按已选步数重建盘面
      const base = ["rnbakabnr", ".........", ".c.....c.", "p.p.p.p.p", ".........", ".........", "P.P.P.P.P", ".C.....C.", ".........", "RNBAKABNR"];
      const cells = base.map((row) => row.split(""));
      for (let i = 0; i < limit; i += 1) {
        const st = replaySteps[i];
        if (!Array.isArray(st) && cells[st.from_row] && cells[st.to_row]) {
          cells[st.to_row][st.to_col] = cells[st.from_row][st.from_col];
          cells[st.from_row][st.from_col] = ".";
        }
      }
      return { board: cells, lastMove: last ? [last.from_row, last.from_col, last.to_row, last.to_col] : null };
    }
    const sizes = { gomoku: [15, 15], tictactoe: [3, 3], othello: [8, 8], connect4: [6, 7] };
    const [rows, cols] = sizes[room.game_type];
    const cells = Array.from({ length: rows }, () => Array(cols).fill(0));
    if (room.game_type === "othello") {
      cells[3][3] = 2; cells[3][4] = 1; cells[4][3] = 1; cells[4][4] = 2;
      for (let i = 0; i < limit; i += 1) {
        const st = replaySteps[i];
        if (!Array.isArray(st)) continue;
        if (cells[st.row] && cells[st.row][st.col] !== undefined) cells[st.row][st.col] = st.color;
        (st.flips || []).forEach(([fr, fc]) => { if (cells[fr] && cells[fr][fc] !== undefined) cells[fr][fc] = st.color; });
      }
    } else {
      for (let i = 0; i < limit; i += 1) {
        const st = replaySteps[i];
        if (!st) continue;
        // 后端 move_history 是对象（{row,col,color}），不是数组；
        // 旧代码把对象全跳过，导致复盘棋盘一直是空盘。
        const row = st?.row ?? st?.[0];
        const col = st?.col ?? st?.[1];
        const val = room.game_type === "tictactoe" ? (st.mark ?? st.color) : st.color;
        if (cells[row] && cells[row][col] !== undefined) cells[row][col] = val;
      }
    }
    return { board: cells, lastMove: last && last.row !== undefined ? [last.row, last.col] : null };
  }

  function setReplayStep(index) {
    if (!replaySteps.length) return;
    replayIndex = Math.max(0, Math.min(replaySteps.length, Number(index)));
    const bar = document.getElementById("replayBar");
    if (bar && bar.hidden) return;
    const slider = document.getElementById("replaySlider");
    if (slider) slider.value = String(replayIndex);
    const step = replayIndex > 0 ? replaySteps[replayIndex - 1] : null;
    const caption = document.getElementById("replayCaption");
    if (caption) caption.textContent = step
      ? `第 ${replayIndex} / ${replaySteps.length} 手 · ${step.label || ""}`
      : `第 0 / ${replaySteps.length} 手 · 开局盘面`;
    ["replayFirst", "replayPrev"].forEach((id) => {
      const el = document.getElementById(id); if (el) el.disabled = replayIndex <= 0;
    });
    ["replayNext", "replayLast"].forEach((id) => {
      const el = document.getElementById(id); if (el) el.disabled = replayIndex >= replaySteps.length;
    });
    replayOverride = replayIndex < replaySteps.length ? replayBoardAt(replayIndex) : null;
    drawBoard();
  }

  function syncReplayBar() {
    const bar = document.getElementById("replayBar");
    if (!bar) return;
    const game = room?.game;
    const finished = Boolean(game && (game.finished || game.winner || game.draw || room.status === "finished"));
    const supported = Boolean(
      finished && game?.replay_supported
      && Array.isArray(game.move_history) && game.move_history.length > 0
      && REPLAY_GAMES.includes(room?.game_type)
    );
    if (!supported) {
      stopReplayPlay();
      replaySteps = []; replayIndex = 0; replayKey = ""; replayOverride = null;
      bar.hidden = true;
      return;
    }
    const key = `${room.room_id}:${room.game_type}:${game.move_history.length}`;
    if (key !== replayKey) {
      stopReplayPlay();
      replayKey = key;
      replaySteps = game.move_history.slice();
      replayIndex = replaySteps.length;
      replayOverride = null;
      bar.hidden = false;
      const slider = document.getElementById("replaySlider");
      if (slider) { slider.max = String(replaySteps.length); slider.value = String(replayIndex); }
      setReplayStep(replayIndex);
    }
  }

  // ===== 棋盘 HUD：回合状态 + 黑白棋子数平衡条（源自上游 0.3.0） =====
  // 落子输入指示 + 回合计时：轮到玩家时脉冲提示，附剩余秒数
  function boardTurnIndicator(game, turnLabel) {
    if (game?.winner || game?.draw || room?.status !== "active") {
      return game?.winner ? "<span class=\"hud-indicator done\">对局已结束</span>" : "";
    }
    const deadline = Number(room?.turn_deadline || 0);
    const serverBase = Number(room?.server_time || 0);
    const takenAt = Number(room?._snapshot_local_ms || Date.now()) / 1000;
    const nowServer = serverBase + ((Date.now() / 1000) - takenAt);
    const remain = deadline ? Math.max(0, Math.ceil(deadline - nowServer)) : 0;
    const myTurn = Boolean(room?.is_player && (
      game?.turn === "human" || game?.turn === myColor()
      || (game?.turn === "red" && room?.game_type === "xiangqi" && myColor() === "red")
      || (game?.turn === "black" && room?.game_type === "xiangqi" && myColor() === "black")
    ));
    const cls = myTurn ? "mine" : "waiting";
    const dot = `<i class="hud-dot ${cls}" aria-hidden="true"></i>`;
    const label = myTurn ? "轮到你落子" : (turnLabel ? `${turnLabel}思考中` : "对局进行中");
    const timer = deadline && remain > 0 ? ` · <span class="hud-countdown">${remain}s</span>` : "";
    return `${dot}<span>${label}</span>${timer}`;
  }

  function renderBoardHud() {
    const HUD_GAMES = ["gomoku", "xiangqi", "tictactoe", "othello", "weiqi", "connect4"];
    const hud = document.getElementById("boardHud");
    if (!hud) return;
    hud.hidden = !HUD_GAMES.includes(room?.game_type);
    if (hud.hidden) return;
    const primary = document.getElementById("boardHudPrimary");
    const secondary = document.getElementById("boardHudSecondary");
    const bal = document.getElementById("othelloBalance");
    if (bal) bal.hidden = room.game_type !== "othello";
    const game = room.game || {};
    const moves = Number(game.move_count || 0);
    if (!game || !moves) {
      if (primary) primary.textContent = statusLabel(room.status);
      if (secondary) secondary.textContent = room.is_player ? "选择先后手后即可开局" : "等待玩家入座";
      return;
    }
    const turnLabel = game.turn === "red" ? "红方" : game.turn === "black" ? "黑方"
      : game.turn === "human" ? "我方" : game.turn === "bot" ? "花火"
      : game.turn === "X" || game.turn === 1 ? "X" : game.turn === "O" || game.turn === 2 ? "O" : "";
    if (primary) primary.textContent = game.winner ? "对局结束"
      : `第 ${moves} 手 · ${turnLabel ? `${turnLabel}回合` : "进行中"}`;
    if (secondary) secondary.innerHTML = boardTurnIndicator(game, turnLabel);
    if (room.game_type === "othello" && bal) {
      const black = Number(game.black_count ?? 2);
      const white = Number(game.white_count ?? 2);
      const total = Math.max(1, black + white);
      const bc = document.getElementById("othelloBlackCount");
      const wc = document.getElementById("othelloWhiteCount");
      const bb = document.getElementById("othelloBarBlack");
      const wb = document.getElementById("othelloBarWhite");
      if (bc) bc.textContent = String(black);
      if (wc) wc.textContent = String(white);
      if (bb) bb.style.width = `${(black / total) * 100}%`;
      if (wb) wb.style.width = `${(white / total) * 100}%`;
    }
  }

  function renderGameInfoPanel(room) {
    const meta = UC_GAME_META[(room && room.game_type) || ""] || {
      name: "当前",
      rules: ["暂未配置该玩法的规则说明。", "可以在房间对话里让花火换一种玩法。"],
    };
    const rulesBody = document.getElementById("ucRulesBody");
    if (rulesBody) {
      rulesBody.innerHTML = "";
      meta.rules.forEach((t) => {
        const p = document.createElement("p");
        p.textContent = t;
        rulesBody.appendChild(p);
      });
    }
    const rulesToggle = document.getElementById("ucRulesToggle");
    const boardToggle = document.getElementById("ucBoardToggle");
    if (rulesToggle) {
      const span = rulesToggle.querySelector("span");
      if (span) span.textContent = `📜 ${meta.name}游戏规则`;
    }
    if (boardToggle) {
      const span = boardToggle.querySelector("span");
      if (span) span.textContent = `🏆 ${meta.name}全局战绩`;
    }
    renderLeaderboard(room);
  }

  // 时间线票数揭晓：先让数字滚动翻转，再下落砸走问号、错峰停到最终值，节奏放缓
  function scheduleUcVoteFlip(roundNumber) {
    window.clearTimeout(ucVoteFlipTimeout);
    ucVoteFlipTimeout = window.setTimeout(() => {
      const block = document.querySelector(`.uc-votes-block[data-round-reveal="${roundNumber}"]`);
      if (!block) return;
      const cells = block.querySelectorAll(".uc-vote-count.is-question");
      cells.forEach((cell) => {
        const finalVal = cell.dataset.count || "0";
        const delay = Number(cell.style.getPropertyValue("--d")) || 0;
        window.setTimeout(() => {
          // 前置滚动：数字 0-9 快速翻转约 4 拍，制造“抽盲盒”感
          let ticks = 0;
          const rollTimer = window.setInterval(() => {
            cell.textContent = String(Math.floor(Math.random() * 10));
            ticks++;
            if (ticks >= 4) {
              window.clearInterval(rollTimer);
              cell.textContent = finalVal;
              cell.classList.remove("is-question", "is-rolling");
              cell.classList.add("is-flipped");
              if (finalVal === "0") cell.classList.add("is-zero");
            }
          }, 90);
        }, delay);
      });
      ucVoteFlipTimeout = null;
    }, 320);
  }

  /**
   * 结算获胜动画卡片（所有玩家/观众都能看到）
   * 进入 finished 时弹出，展示获胜阵营、结语、双方词条与全体身份揭晓，并播放彩带。
   */
  function showUndercoverResultOverlay(snap, players) {
    const overlay = document.getElementById("ucResultOverlay");
    const card = document.getElementById("ucResultCard");
    if (!overlay || !card) return;
    const winner = snap.winner || {};
    const camp = winner.camp || "unknown";
    const campMeta = {
      civilian: ["平民获胜", "is-civilian", "🛡️"],
      undercover: ["卧底获胜", "is-undercover", "🕵️"],
      whiteboard: ["白板获胜", "is-whiteboard", "📋"],
    };
    const [title, cls, icon] = campMeta[camp] || ["本局结束", "", "🏆"];
    const titleEl = document.getElementById("ucResultTitle");
    titleEl.textContent = title;
    titleEl.className = `uc-result-title ${cls || ""}`;
    card.className = `uc-result-card ${cls || ""}`;
    document.getElementById("ucResultBadge").textContent = icon;
    document.getElementById("ucResultMessage").textContent =
      sanitizeDisplayText(winner.message || "本局对局结束，胜负已分。");

    // 平民词条 vs 卧底词条对比
    const wordsBox = document.getElementById("ucResultWords");
    wordsBox.innerHTML = "";
    const addWord = (label, value, wordCls) => {
      const chip = document.createElement("div");
      chip.className = `uc-result-word ${wordCls || ""}`;
      const tag = document.createElement("span");
      tag.textContent = label;
      const text = document.createElement("strong");
      text.textContent = sanitizeDisplayText(value || "—");
      chip.appendChild(tag);
      chip.appendChild(text);
      wordsBox.appendChild(chip);
    };
    if (winner.civilian_word || winner.undercover_word) {
      addWord("平民词条", winner.civilian_word, "is-civilian");
      addWord("卧底词条", winner.undercover_word, "is-undercover");
    }

    // 全体身份揭晓
    const list = document.getElementById("ucResultPlayers");
    list.innerHTML = "";
    (Array.isArray(players) ? players : []).forEach((p) => {
      const row = document.createElement("div");
      row.className = `uc-result-player is-${p.camp || ""}`;
      if (p.is_out) row.classList.add("is-out");
      const name = document.createElement("span");
      name.className = "uc-rp-name";
      name.textContent = `${p.player_number}号${p.display_name ? " · " + sanitizeDisplayText(p.display_name) : ""}`;
      const role = document.createElement("span");
      role.className = "uc-rp-role";
      role.textContent = p.camp
        ? `${ucCampText(p.camp)}${p.word ? "「" + sanitizeDisplayText(p.word) + "」" : ""}`
        : "—";
      row.appendChild(name);
      row.appendChild(role);
      list.appendChild(row);
    });

    // 彩带
    const confetti = document.getElementById("ucResultConfetti");
    if (confetti) {
      confetti.innerHTML = "";
      const colors = ["var(--green)", "var(--red)", "var(--gold)", "#4f8ef7", "#c084fc"];
      for (let i = 0; i < 28; i++) {
        const piece = document.createElement("i");
        piece.className = "uc-confetti";
        piece.style.left = `${(Math.random() * 100).toFixed(2)}%`;
        piece.style.setProperty("--cf-color", colors[i % colors.length]);
        piece.style.setProperty("--cf-drift", `${(Math.random() * 120 - 60).toFixed(1)}px`);
        piece.style.animationDelay = `${(Math.random() * 1.6).toFixed(2)}s`;
        piece.style.animationDuration = `${(2.4 + Math.random() * 1.8).toFixed(2)}s`;
        confetti.appendChild(piece);
      }
    }

    // 重新触发入场动画
    card.style.animation = "none";
    void card.offsetWidth;
    card.style.animation = "";
    overlay.hidden = false;
    // 记下本局结果，供「分享战报」按钮生成 PNG 卡片
    const seatsMap = {};
    (Array.isArray(room?.player_seats) ? room.player_seats : []).forEach((s) => {
      seatsMap[Number(s.number)] = s;
    });
    const myNumber = Number(room.visitor_number || 0);
    ucLastResult = {
      title,
      icon,
      camp,
      message: winner.message || "",
      civilian_word: winner.civilian_word || "",
      undercover_word: winner.undercover_word || "",
      players: (Array.isArray(players) ? players : []).map((p) => {
        const n = Number(p.player_number);
        const seat = seatsMap[n] || {};
        return {
          player_number: n,
          display_name: p.display_name || seat.display_name || "",
          camp: p.camp || "",
          is_out: !!p.is_out,
          avatar_url: seat.avatar_url || "",
          is_me: n === myNumber,
        };
      }),
      // 屏幕前这位玩家的信息：座位号、名字、身份（用于“以我视角”的分享文案）
      me: {
        number: myNumber,
        name: seatsMap[myNumber]?.display_name || "",
        camp: (Array.isArray(players) ? players : [])
          .find((p) => Number(p.player_number) === myNumber)?.camp || "",
      },
    };
    const shareBtn = document.getElementById("ucResultShare");
    const recapBtn = document.getElementById("ucResultRecapBtn");
    const recapBox = document.getElementById("ucResultRecap");
    const announceBtn = document.getElementById("ucResultAnnounce");
    const uid = String((snap || {}).game_uid || "");
    if (shareBtn) shareBtn.hidden = false;
    // 换局时才重置按钮状态与复盘展示；同局（轮询重复渲染）保持现状，避免打断已展示内容
    if (uid !== ucShownResultUid) {
      ucShownResultUid = uid;
      if (recapBtn) { recapBtn.hidden = false; recapBtn.disabled = false; recapBtn.textContent = "✨ 花火复盘"; }
      if (recapBox) { recapBox.hidden = true; recapBox.textContent = ""; }
      if (announceBtn) {
        // 只有玩家席上的玩家能往群里发（后端同样校验），观众不显示这个按钮
        announceBtn.hidden = !room?.is_player;
        announceBtn.disabled = false;
        announceBtn.textContent = "📢 通知到群";
      }
      // 本局已有缓存的复盘则直接展示
      if (recapBox && uid && ucRecapCache[uid]) {
        recapBox.textContent = ucRecapCache[uid];
        recapBox.hidden = false;
      }
      if (announceBtn && !uid) announceBtn.hidden = true;
    }
  }

  /**
   * 从座位号解析头像：已绑定 QQ（identity_confirmed）用 QQ 头像；
   * AI 座位/未绑定则回退显示名字首字。
   * @param {number} number 座位号
   * @param {string} size 尺寸，small | medium | big（用于 CSS 类）
   * @param {boolean} [isMine] 是否本人（强调高亮）
   * @returns {string} 头像 HTML 片段
   */
  // 首字占位头像的稳定底色：用名字+座号做哈希，让每个 AI 玩家有自己专属的底色区分
  function ucAvatarHueClass(name, number, isAi) {
    if (!isAi) return "uc-avatar-tone-neutral"; // 未绑定真人：中性底色 + 强对比文字
    const seed = String(name || "") + ":" + String(number);
    let hash = 0;
    for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    return `uc-avatar-hue-${hash % 6}`;
  }

  function ucSeatAvatarHtml(number, size = "medium", isMine = false) {
    const seats = Array.isArray(room?.player_seats) ? room.player_seats : [];
    const seat = seats.find((s) => Number(s.number) === Number(number));
    const name = seat && seat.display_name ? String(seat.display_name) : "";
    const url = seat && seat.avatar_url ? String(seat.avatar_url) : "";
    const isAi = seat ? !!seat.is_ai : false;
    const cls = ["uc-avatar", `uc-avatar-${size}`];
    if (isMine) cls.push("is-me");
    if (url) {
      return `<span class="${cls.join(" ")}"><img src="${url}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`;
    }
    // AI / 未绑定：首字占位，AI 用专属底色区分
    const letter = (name || (Number(number) >= 0 ? `${number}` : "？")).trim().charAt(0) || "？";
    cls.push("uc-avatar-text", ucAvatarHueClass(name, number, isAi));
    return `<span class="${cls.join(" ")}">${letter}</span>`;
  }

  // 复用已加载的 QQ 头像 <img> 节点：玩家网格每次轮询都会重建卡片，
  // 若不复用 img，移动端会反复重新请求 qlogo 导致头像闪烁。
  const ucAvatarImgCache = {}; // 座位号 -> {src, el}
  const ucAvatarImgFailed = new Set(); // 座位号：头像加载失败过，本轮回退首字占位（刷新页面后重试）

  // img 加载失败 → 用首字占位替换，避免显示破图/空白
  function ucAvatarFallbackNode(span, name, number, isAi, isMine, cls) {
    span.replaceChildren();
    const letter = (name || (Number(number) >= 0 ? `${number}` : "？")).trim().charAt(0) || "？";
    span.textContent = letter;
    span.className = [...cls, "uc-avatar-text", ucAvatarHueClass(name, number, isAi)].join(" ");
  }
  function ucSeatAvatarNode(number, size = "medium", isMine = false) {
    const seats = Array.isArray(room?.player_seats) ? room.player_seats : [];
    const seat = seats.find((s) => Number(s.number) === Number(number));
    const name = seat && seat.display_name ? String(seat.display_name) : "";
    const url = seat && seat.avatar_url ? String(seat.avatar_url) : "";
    const isAi = seat ? !!seat.is_ai : false;
    const cls = ["uc-avatar", `uc-avatar-${size}`];
    const span = document.createElement("span");
    if (isMine) cls.push("is-me");
    if (url && !ucAvatarImgFailed.has(Number(number))) {
      span.className = cls.join(" ");
      let cached = ucAvatarImgCache[Number(number)];
      let img;
      if (cached && cached.src === url) {
        img = cached.el; // 复用同一 img，避免重新下载
        // 同一 img 不能同时挂在两处：若正被座位面板占用则克隆一份，避免元素被移走
        if (img.isConnected) img = img.cloneNode(true);
      } else {
        img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        ucAvatarImgCache[Number(number)] = { src: url, el: img };
      }
      img.onerror = () => {
        if (!img._ucFallbackApplied) {
          img._ucFallbackApplied = true;
          ucAvatarImgFailed.add(Number(number));
          if (span.isConnected) ucAvatarFallbackNode(span, name, number, isAi, isMine, cls);
        }
      };
      span.appendChild(img);
      return span;
    }
    const letter = (name || (Number(number) >= 0 ? `${number}` : "？")).trim().charAt(0) || "？";
    cls.push("uc-avatar-text", ucAvatarHueClass(name, number, isAi));
    span.className = cls.join(" ");
    span.textContent = letter;
    return span;
  }

  /**
   * 醒目弹出“轮到谁发言”全屏动画通知（所有玩家/观众都能看到）
   * 传入 nextNumber：true 表示显示“接下来谁发言”，false 表示当前发言者本人。
   */
  function showSpeechTurnNotification(playerNumber, isMine) {
    const old = document.querySelector(".speech-turn-notification");
    if (old) old.remove();
    const note = document.createElement("div");
    note.className = "speech-turn-notification";
    note.dataset.live = "1";
    const avatarHtml = ucSeatAvatarHtml(Number(playerNumber), "big", isMine);
    if (isMine) {
      note.innerHTML = `${avatarHtml}<div class="stn-text"><span>到你发言了！</span><strong>${playerNumber}号</strong><em class="speech-sec"></em></div>`;
    } else {
      note.innerHTML = `${avatarHtml}<div class="stn-text"><span>接下来发言</span><strong>${playerNumber}号</strong><em class="speech-sec"></em></div>`;
    }
    document.body.appendChild(note);
    // 弹出动画结束后，逐渐缩小收缩到棋盘顶部，持续显示发言倒计时（由每秒 tick 同步）
    window.setTimeout(() => {
      if (note && document.contains(note)) note.classList.add("is-dock");
    }, 1800);
  }

  /**
   * 醒目弹出“投票开始”全屏动画通知（与发言提示同布局、紫红配色以明显区分）。
   * 投票为全房间同时进行、不分先后：玩家提示“请投票”，观众/已淘汰提示“投票进行中”。
   */
  function showVoteTurnNotification(my) {
    const old = document.querySelector(".speech-turn-notification");
    if (old) old.remove();
    const note = document.createElement("div");
    note.className = "speech-turn-notification vote-turn-notification";
    note.dataset.live = "1";
    const canVote = !!(my && my.is_player && !my.is_out);
    const title = canVote ? "请投票！" : "投票进行中";
    note.innerHTML = `<div class="stn-text"><strong>🗳️ ${title}</strong><em class="speech-sec"></em></div>`;
    document.body.appendChild(note);
    window.setTimeout(() => {
      if (note && document.contains(note)) note.classList.add("is-dock");
    }, 1800);
  }

  function rememberIdentity() {
    return readPreference(rememberIdentityKey) !== "0";
  }

  function setRoom(nextRoom) {
    if (!nextRoom) {
      room = nextRoom;
      return;
    }
    if (room) {
      [
        "trusted_browser_available",
        "trusted_browser_active",
        "trusted_browser_expires_at",
        "trusted_browser_ttl_days",
        "lite_ui_default",
      ].forEach((key) => {
        if (nextRoom[key] === undefined) nextRoom[key] = room[key];
      });
    }
    nextRoom._snapshot_local_ms = Date.now();
    room = nextRoom;
    if (explicitPerfChoice === null) {
      const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const serverLite = nextRoom.lite_ui_default === true || reduceMotion;
      applyPerfMode(serverLite ? "lite" : "full");
      explicitPerfChoice = currentPerf;
    }
  }

  // 快照指纹一致（服务端判定「内容没变」）时的轻量更新：
  // 只同步时钟与「正在打字」标记，再重绘一次——棋盘回合倒计时的文案是在 render 里算的，
  // 完全不渲染会把它冻住；但消息列表/棋盘有签名短路，这一步很便宜。
  function applyUnchangedState(payload) {
    if (!room) return;
    const serverTime = Number(payload?.server_time || 0);
    if (serverTime > 0) {
      room.server_time = serverTime;
      room._snapshot_local_ms = Date.now();
    }
    if (payload?.rev) room.rev = payload.rev;
    room.bot_typing = Boolean(payload?.bot_typing);
    room.bot_chat_typing = Boolean(payload?.bot_chat_typing);
    render();
  }

  // 每秒刷新棋类 HUD 的回合倒计时与落子指示（不重绘棋盘，仅更新文本）
  window.setInterval(() => {
    const HUD_GAMES = ["gomoku", "xiangqi", "tictactoe", "othello", "weiqi", "connect4"];
    if (!room || !HUD_GAMES.includes(room.game_type)) return;
    const secondary = document.getElementById("boardHudSecondary");
    if (!secondary || secondary.hidden) return;
    const game = room.game || {};
    if (!Number(game.move_count || 0)) return;
    const turnLabel = game.turn === "red" ? "红方" : game.turn === "black" ? "黑方"
      : game.turn === "human" ? "我方" : game.turn === "bot" ? "花火"
      : game.turn === "X" || game.turn === 1 ? "X" : game.turn === "O" || game.turn === 2 ? "O" : "";
    secondary.innerHTML = boardTurnIndicator(game, turnLabel);
  }, 1000);

  // 每秒刷新 谁是卧底 setup 阶段倒计时（不用等长轮询）
  window.setInterval(() => {
    if (!room || room.game_type !== "undercover") {
      const cc = document.getElementById("ucStartCountdown");
      if (cc) cc.hidden = true;
      return;
    }
    const big = document.getElementById("ucStartCountdown");
    if (big) big.hidden = room.status !== "setup";
    const note = document.getElementById("seatNote");
    if (note) note.hidden = room.status === "setup"; // 大字倒计时显示时隐去小字
    if (room.status !== "setup") return;
    const deadline = Number(room.turn_deadline || 0);
    const capacity = playerCapacity(room, 0);
    const current = (room.player_seats || []).length;
    const serverBase = Number(room.server_time || 0);
    const takenAt = Number(room._snapshot_local_ms || Date.now()) / 1000;
    const nowServer = serverBase + ((Date.now() / 1000) - takenAt);
    const remain = deadline ? Math.max(0, Math.ceil(deadline - nowServer)) : 0;
    const capacityText = capacity > 0 ? `${current}/${capacity}` : `${current}`;
    // 全员就绪：进入确认窗口，提示“马上开始”
    const seats = Array.isArray(room.player_seats) ? room.player_seats : [];
    const liveSeats = seats.filter((s) => s.is_ai || s.identity_confirmed);
    const allReady = liveSeats.length >= Number(room.undercover_min_players || 2)
      && liveSeats.every((s) => s.ready);
    const remainingText = allReady
      ? "玩家均已准备，马上开始…"
      : (deadline && remain > 0
        ? (capacity > 0 && current >= capacity ? "人满，即将开局" : `${remain} 秒后自动开局`)
        : "等待更多玩家加入...");
    if (big) {
      const mainNum = allReady
        ? "准备开局"
        : (capacity > 0 && current >= capacity ? "准备开局" : (deadline && remain > 0 ? `${remain}` : "--"));
      big.innerHTML = allReady
        ? `所有玩家均已准备 · <strong>马上开始</strong>`
        : `开始倒计时 · <strong>${mainNum}</strong> ${(capacity > 0 && current >= capacity) || !(deadline && remain > 0) ? "" : "秒"}`;
      big.setAttribute("data-detail", `已入座 ${capacityText} 人 · ${remainingText}`);
    }
  }, 1000);

  // 每秒刷新 谁是卧底 对局中的轮次/发言/投票倒计时（不等长轮询）
  window.setInterval(() => {
    if (!room || room.game_type !== "undercover" || room.status !== "active") return;
    const timer = document.getElementById("ucTurnTimer");
    if (!timer) return;
    const game = room.game || {};
    const deadline = Number(room.turn_deadline || 0);
    const serverBase = Number(room.server_time || 0);
    const takenAt = Number(room._snapshot_local_ms || Date.now()) / 1000;
    const nowServer = serverBase + ((Date.now() / 1000) - takenAt);
    const remain = deadline ? Math.max(0, Math.ceil(deadline - nowServer)) : 0;
    const timerActive = deadline && remain > 0;
    const phase = game.phase;
    let text = "";
    if (phase === "speech" || phase === "pk") {
      // “轮到 X号 发言”由 ucExpectedSpeaker 展示，这里只补充倒计时，避免重复
      const who = game.expected_speaker_number;
      text = who ? (timerActive ? `（剩余 ${remain} 秒）` : "（不限时）") : "";
    } else if (phase === "voting") {
      const voted = Array.isArray(game.voted_this_round_player_numbers)
        ? game.voted_this_round_player_numbers.length
        : 0;
      const rnds = game.rounds_public || [];
      const cur = rnds.length ? rnds[rnds.length - 1] : null;
      const voters = Array.isArray(cur ? cur.vote_player_numbers : null)
        ? cur.vote_player_numbers.length
        : 0;
      text = timerActive
        ? `已投 ${voted}/${voters || "-"} · 剩余 ${remain} 秒`
        : `已投 ${voted}/${voters || "-"}`;
    } else if (phase === "finished") {
      text = "";
    } else {
      text = "";
    }
    timer.textContent = text;
    // 同步顶部停靠的“轮到 X号”发言 / “投票”倒计时；离开对应阶段时自动收起
    const dock = document.querySelector(".speech-turn-notification.is-dock");
    if (dock) {
      const secEl = dock.querySelector(".speech-sec");
      if (dock.classList.contains("vote-turn-notification")) {
        // 投票停靠条：只显示投票阶段倒计时，阶段切走即收起
        if (phase !== "voting") {
          dock.remove();
        } else {
          if (secEl) secEl.textContent = timerActive ? `⏳ 剩余 ${remain}s` : "不限时";
          dock.classList.toggle("is-urgent", timerActive && remain > 0 && remain <= 30);
        }
      } else if (!["speech", "pk"].includes(phase)) {
        dock.remove();
      } else {
        if (secEl) secEl.textContent = timerActive ? `⏳ ${remain}s` : "不限时";
        // 倒计时 ≤30 秒：加剧横幅波动以催促玩家发言
        dock.classList.toggle("is-urgent", timerActive && remain > 0 && remain <= 30);
      }
    }
    // 时间线自动跟随：贴底时持续钉在最新消息（新发言/揭晓动画/新轮次增长都会触发）
    ucAutoFollowTimeline(document.getElementById("ucTimeline"));
  }, 1000);

  // fetch 默认没有超时：网络半死时请求会一直挂着，界面停在上一帧、busy 永远不释放
  const REQUEST_TIMEOUT_MS = 12000;
  // 海龟汤问答要排队（上一条还在判、或同时在问的人多），服务端会一直排到
  // 轮上为止（最多 3 分钟），这里必须比它更长，否则页面先弹「请求超时」。
  const SOUP_JUDGE_TIMEOUT_MS = 240000;
  // 海龟汤难度对应的「猜中条件」文案；具体次数由服务端快照给出，
  // 前端不再各写一套数字，避免两边对不上。
  const SOUP_DIFFICULTY_TEXT = {
    entertainment: { solve: "部分正确也算过" },
    easy: { solve: "核心推理正确即可" },
    normal: { solve: "核心推理正确即可" },
    hard: { solve: "必须完全还原" },
  };

  async function timedFetch(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (typeof AbortController !== "function") return window.fetch(url, init);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await window.fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("请求超时，请检查网络");
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function request(method, action, payload = {}, timeoutMs) {
    const response = await timedFetch(endpoint(action), {
      method,
      headers: method === "POST" ? { "Content-Type": "application/json" } : {},
      body: method === "POST" ? JSON.stringify(payload) : undefined,
      cache: "no-store",
    }, timeoutMs);
    let data = null;
    try { data = await response.json(); } catch (_error) { data = null; }
    if (!response.ok || data?.status === "error") {
      throw new Error(data?.message || data?.error || "请求失败");
    }
    return data?.data ?? data;
  }

  async function join() {
    if (!accessToken) throw new Error("房间链接无效");
    const data = await request("POST", "join", {
      visitor_token: visitorToken,
      remember_identity: rememberIdentity(),
    });
    visitorToken = String(data.visitor_token || "");
    writePreference(storageKey, visitorToken);
    setRoom(data.room);
    lastSeenMessageId = latestMessageId(room);
    syncGameUi();
    render();
  }

  // 轮询失败时的遮罩只是「临时提示」：网络恢复后必须自己撤掉。
  // 以前设了 hidden=false 就没有任何地方设回去，网络抖一下棋盘会被永久盖住。
  function showTransientOverlay(title, text) {
    const overlay = document.getElementById("boardOverlay");
    const titleEl = document.getElementById("overlayTitle");
    const textEl = document.getElementById("overlayText");
    if (titleEl) titleEl.textContent = title;
    if (textEl) textEl.textContent = text;
    if (!overlay) return;
    overlay.dataset.transient = "1";
    overlay.hidden = false;
  }

  function clearTransientOverlay() {
    const overlay = document.getElementById("boardOverlay");
    if (!overlay || overlay.dataset.transient !== "1") return;
    overlay.hidden = true;
    delete overlay.dataset.transient;
  }

  async function poll() {
    window.clearTimeout(pollTimer);
    if (!visitorToken) return;
    try {
      await loadState();
      setConnection("online", "已连接");
      clearTransientOverlay();
      // 花火正在生成解说 / 正在写聊天回复时也提速：聊天接口改成异步后，
      // 回复只能靠轮询捞回来，1 秒的间隔会让「刚发完就看到回复」变成明显等待。
      const fastPolling = (
        room?.game_type === "pig_dice" && room.game?.turn === "bot"
      ) || (
        room?.game_type === "blackjack" && room.game?.phase === "dealer_turn"
      ) || Boolean(room?.bot_typing) || Boolean(room?.bot_chat_typing)
        // 花火算棋时也提速：秒表要跟上服务端的真实耗时，1 秒的间隔会让
        // 落子瞬间从 4.2 秒跳回 3.0 秒。思考期间内容指纹不变，多问几次很便宜
        || Boolean(room?.bot_think?.active);
      const interval = fastPolling ? 300 : 1000;
      pollTimer = window.setTimeout(poll, interval);
    } catch (error) {
      const message = String(error?.message || "");
      // 访客记录被回收（长时间离线后房间访客表清理）时，旧令牌已经不存在了：
      // 自动重新入房拿一个新身份，不要让用户看着「房间不可用」干等。
      if (message.includes("访客身份")) {
        try {
          await join();
          setConnection("online", "已连接");
          clearTransientOverlay();
          pollTimer = window.setTimeout(poll, 600);
          return;
        } catch (_error) {
          /* 连 join 都失败：按普通错误处理 */
        }
      }
      setConnection("error", "连接中断");
      showTransientOverlay("房间不可用", error?.message || "链接已失效");
      pollTimer = window.setTimeout(poll, 3000);
    }
  }

  async function loadState() {
    // 带上上一条快照的指纹：内容没变时服务端只回一个小包，省掉 20KB 的全量传输
    const revParam = room?.rev
      ? `&rev=${encodeURIComponent(String(room.rev))}`
      : "";
    const response = await timedFetch(
      endpoint(
        "state",
        `?visitor_token=${encodeURIComponent(visitorToken)}&remember_identity=${rememberIdentity() ? "1" : "0"}${revParam}`,
      ),
      { cache: "no-store" },
    );
    let data = null;
    try {
      data = await response.json();
    } catch (_error) {
      throw new Error("房间状态返回异常，正在重试");
    }
    // 服务端可能用 200 + status:"error" 表示房间已失效：不校验会把 room 置空，
    // 名册差量会误报「全员离开房间」
    if (!response.ok || data?.status === "error") {
      throw new Error(data?.message || data?.error || "房间状态不可用");
    }
    if (data?.data?.unchanged) {
      applyUnchangedState(data.data);
      return;
    }
    const previousType = room?.game_type;
    const previousMessageId = latestMessageId(room);
    const previousVisitors = Array.isArray(room?.visitors) ? room.visitors : [];
    setRoom(data?.data?.room);
    handleRosterActivity(
      previousVisitors,
      Array.isArray(room?.visitors) ? room.visitors : [],
    );
    if (previousType !== room?.game_type) {
      selectedPiece = null;
      pendingMove = null;
      drawStrokes = [];
      drawDirty = false;
      drawRevision = -1;
      // 换玩法后清掉上一款游戏的结算弹窗与结果快照，避免残留「五子棋谁赢」这类内容
      boardResultShownKey = "";
      boardLastResult = null;
      soupResultShownKey = "";
      const overlay = document.getElementById("boardResultOverlay");
      if (overlay) overlay.hidden = true;
      // 时间线「查看全部」弹层是独立节点，不随汤面板隐藏；
      // 不关掉会留下 body.soup-sheet-open，换玩法后整页滚动被锁死。
      closeSoupSheet();
      syncGameUi();
    }
    syncDrawState();
    if (
      activeRoomView !== "chat"
      && latestMessageId(room) > Math.max(previousMessageId, lastSeenMessageId)
    ) {
      document.getElementById("chatUnread").hidden = false;
    }
    render();
  }

  function notifyLeave() {
    if (!visitorToken) return;
    const body = JSON.stringify({ visitor_token: visitorToken });
    if (typeof window.navigator.sendBeacon === "function") {
      const payload = new Blob([body], { type: "application/json" });
      if (window.navigator.sendBeacon(endpoint("leave"), payload)) return;
    }
    window.fetch(endpoint("leave"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true,
    }).catch(() => {});
  }

  function setConnection(mode, label) {
    document.getElementById("connectionDot").className = `connection-dot ${mode}`;
    document.getElementById("roomStatus").textContent = label;
  }

  function statusLabel(status) {
    return {
      waiting: "等待玩家", setup: "等待开局", active: "对局中", paused: "已暂停",
      finished: "本局结束", rematch_pending: "等待 花火 回应", closed: "房间已结束",
    }[status] || "等待中";
  }

  function latestMessageId(currentRoom) {
    const messages = Array.isArray(currentRoom?.messages) ? currentRoom.messages : [];
    return messages.reduce((latest, message) => {
      const value = Number(message.id || 0);
      return Number.isFinite(value) ? Math.max(latest, value) : latest;
    }, 0);
  }

  function setRoomView(view) {
    activeRoomView = view === "chat" ? "chat" : "game";
    document.body.classList.toggle("room-view-chat", activeRoomView === "chat");
    document.getElementById("gameWorkspace").classList.toggle("room-view-hidden", activeRoomView !== "game");
    document.getElementById("chatPanel").classList.toggle("room-view-hidden", activeRoomView !== "chat");
    document.querySelectorAll("[data-room-view]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.roomView === activeRoomView);
    });
    if (activeRoomView === "chat") {
      lastSeenMessageId = latestMessageId(room);
      document.getElementById("chatUnread").hidden = true;
      window.setTimeout(() => chatInput.focus(), 0);
    }
  }

  function difficultyLabel(value) {
    return { easy: "简单", normal: "普通", hard: "困难", nightmare: "噩梦" }[value] || "普通";
  }

  // 与游戏管理台保持同一份中文名，避免新并入的 53 款玩法显示成「棋类游戏」。
  const GAME_LABELS = {
    gomoku: "五子棋",
    xiangqi: "中国象棋",
    weiqi: "围棋",
    tictactoe: "井字棋",
    othello: "黑白棋",
    turtle_soup: "海龟汤",
    pig_dice: "贪心骰子",
    draw_guess: "你画我猜",
    blackjack: "二十一点",
    undercover: "谁是卧底",
    connect4: "四子棋",
    liars_dice: "大话骰",
    battleship: "海战棋",
    mastermind: "珠玑妙算",
    twenty_questions: "20问",
    fate_roulette: "命运轮盘",
    ludo: "飞行棋",
    liars_bar: "骗子酒馆",
    old_maid: "抽鬼牌",
    custom_board: "自定义冒险棋",
    truth_or_dare: "真心话大冒险",
    hanabi: "烟花协奏",
    bomb_defusal: "双人拆弹",
    boss_raid: "秘境共斗",
    coop_minesweeper: "协力扫雷",
    codenames_duet: "双人代号",
    the_mind: "心灵感应",
    laser_chess: "星镜折射",
    azul: "琉璃花窗",
    chain_reaction: "量子链爆",
    tsuro: "星河航道",
    peggle: "星辉弹珠",
    werewolf: "月影狼人杀",
    avalon: "阿瓦隆",
    uno: "霓虹UNO",
    draw_relay: "灵魂画手传声筒",
    texas_holdem: "星曜德州扑克",
    chess: "国际象棋",
    go: "迷你围棋",
    hive: "昆虫棋",
    game_2048: "星穹2048",
    doudizhu: "斗地主",
    mahjong: "星穹麻将",
    splendor: "璀璨宝石",
    love_letter: "星穹密信",
    da_vinci_code: "达芬奇密码",
    exploding_kittens: "超新星炸弹猫",
    wavelength: "星盘波长",
    micro_mystery: "迷你搜证推理",
    planet_merge: "行星大合成",
    word_connections: "星穹连词",
    starlight_echo: "星盘回响",
    starlight_rhythm: "星轨节拍",
    spire_climb: "星穹爬塔",
    starlight_auction: "星穹拍卖行",
    mini_monopoly: "迷你星际大富翁",
    starlight_settlers: "星海拓荒",
    auto_battler: "星穹迷你自走棋",
    starlight_chase: "星海追凶",
    blokus: "星界拼砖",
    carcassonne: "星界卡卡颂",
    starlight_court: "星穹荒诞法庭",
    mini_trpg: "10回合微跑团",
  };

  function gameLabel() {
    return GAME_LABELS[room?.game_type] || "棋类游戏";
  }

  // 计算「是否轮到我操作」：聚合各玩法的「轮到你」状态，供标签页标题提醒使用。
  function computeMyTurn() {
    if (!room || room.status !== "active") return false;
    const gt = room.game_type;
    const game = room.game;
    // 棋类对弈（五子棋/黑白棋/象棋/围棋）：落座玩家 + 轮到我执方 + 未分胜负
    if (isDuelGame(room)) {
      if (!room.is_player || !game || game.winner || game.draw) return false;
      return gt === "xiangqi" ? game.turn === mySide() : game.turn === myColor();
    }
    // 井字棋：轮到我执子
    if (gt === "tictactoe") {
      return Boolean(room.is_player && game && !game.winner && !game.draw && game.turn === game.human_mark);
    }
    // 贪心骰子：玩家 vs 花火，轮到玩家掷骰
    if (gt === "pig_dice") {
      return Boolean(room.is_player && game && !game.finished && game.turn === "human");
    }
    // 二十一点：闲家回合轮到我（庄家补牌 / 已结算不算）
    if (gt === "blackjack") {
      return Boolean(game && !game.finished && game.phase !== "dealer_turn" && room.is_current_player);
    }
    // 海龟汤：提问 / 给线索轮到我（后端 current_player）
    // 自由提问模式下没有轮次，「轮到你」的标题提醒反而是噪音
    if (gt === "turtle_soup") {
      return Boolean(room.is_current_player) && !room.soup_free_questioning;
    }
    // 你画我猜：轮到我作画（花火看图中 / 已猜中不算）
    if (gt === "draw_guess") {
      return Boolean(room.is_player && game && !game.processing && !game.solved && !game.finished);
    }
    // 谁是卧底：发言轮轮到我（ucPrevMyTurn 已在 renderUndercover 里更新）
    if (gt === "undercover") {
      return Boolean(ucPrevMyTurn);
    }
    return false;
  }

  // 标签页标题提醒：轮到我时改标题，切到别的标签页也能一眼看到「轮到你」
  function updateDocumentTitle() {
    document.title = sanitizeDisplayText(
      computeMyTurn() ? `🔔 轮到你 · ${gameLabel()}` : `花火陪你玩 · ${gameLabel()}`,
    );
  }

  // 每种玩法对应一块独立的 stage（棋盘/牌桌/汤面板/骰子/画板/卧底面板）。
  // 换游戏后必须按新 game_type 重新切可见性——以前只在 join 和 loadState 检测到
  // 「game_type 变化」时才调 syncGameUi，而投票换游戏、管理台切换这些动作走的是
  // setRoom 直接 render 的路径，根本没触发 syncGameUi，于是从象棋切到二十一点时
  // 棋盘还留在页面上。抽成独立函数后在每次 render 都调一次，杜绝残留。
  function applyGameStageVisibility() {
    if (!room) return;
    const xiangqi = room.game_type === "xiangqi";
    const weiqi = room.game_type === "weiqi";
    const tictactoe = room.game_type === "tictactoe";
    const othello = room.game_type === "othello";
    const turtleSoup = room.game_type === "turtle_soup";
    const pigDice = room.game_type === "pig_dice";
    const drawGuess = room.game_type === "draw_guess";
    const blackjack = room.game_type === "blackjack";
    const undercover = room.game_type === "undercover";
    document.title = sanitizeDisplayText(`花火陪你玩 · ${gameLabel()}`);
    document.getElementById("gameTitle").textContent = sanitizeDisplayText(gameLabel());
    document.getElementById("brandIcon").setAttribute(
      "data-lucide",
      turtleSoup ? "shell" : (pigDice ? "dice-5" : (blackjack ? "spade" : (undercover ? "spy" : (drawGuess ? "paintbrush" : (xiangqi || othello || weiqi ? "circle-dot" : (tictactoe ? "badge-x" : "grid-3x3")))))),
    );
    boardStage.hidden = turtleSoup || pigDice || blackjack || drawGuess || undercover;
    // 棋盘现在包在 .board-column 里（对局双方头像 + 棋盘），隐藏棋盘时
    // 必须连外层列一起隐藏，否则空列仍占住左栏，把海龟汤/骰子/你画我猜/
    // 二十一点/谁是卧底这些玩法挤到右栏，布局就乱了。
    if (boardColumn) boardColumn.hidden = boardStage.hidden;
    const turnPanel = document.querySelector("section.turn-panel");
    if (turnPanel) {
      // 谁是卧底、二十一点各有专属阶段/状态显示，隐藏通用"当前回合 走棋"面板
      turnPanel.hidden = blackjack || undercover;
    }
    soupStage.hidden = !turtleSoup;
    diceStage.hidden = !pigDice;
    blackjackStage.hidden = !blackjack;
    drawStage.hidden = !drawGuess;
    undercoverStage.hidden = !undercover;

    // 上游新游戏：显示专属舞台，隐藏花火棋盘
    const isNewGame = NEW_GAMES.includes(room.game_type);
    for (const [gameType, stageId] of Object.entries(NEW_GAME_STAGES)) {
      const el = document.getElementById(stageId);
      if (el) el.hidden = room.game_type !== gameType;
    }
    const v13Stage = document.getElementById("v13Stage");
    if (v13Stage) v13Stage.hidden = !V13_GAMES.includes(room.game_type);
    const v15Stage = document.getElementById("v15Stage");
    if (v15Stage) v15Stage.hidden = !V15_GAMES.includes(room.game_type);
    boardStage.hidden = boardStage.hidden || isNewGame;
    if (boardColumn) boardColumn.hidden = boardStage.hidden;
    boardStage.classList.toggle("xiangqi", xiangqi);
    boardStage.classList.toggle("weiqi", weiqi);
    boardStage.classList.toggle("tictactoe", tictactoe);
    boardStage.classList.toggle("othello", othello);
    board.width = xiangqi ? 720 : 760;
    board.height = xiangqi ? 800 : 760;
    board.setAttribute(
      "aria-label",
      turtleSoup
        ? "海龟汤问答区"
        : pigDice
        ? "贪心骰子操作区"
        : blackjack
        ? "二十一点牌桌"
        : weiqi
        ? "围棋棋盘"
        : xiangqi
        ? "九乘十中国象棋棋盘"
        : drawGuess
        ? "你画我猜作画区"
        : (tictactoe ? "三乘三井字棋棋盘" : othello ? "八乘八黑白棋棋盘" : "十五乘十五五子棋棋盘"),
    );
  }

  // 只有这些玩法在共享座位面板里提供「先后手 / 执方」选择。其余玩法要么没有执方
  // 概念（抽鬼牌、合作类、派对类），要么在自己的专属设置区里选模式（20 问、珠玑妙算、
  // v13/v15 对弈），共享按钮对它们无意义甚至会误导。后端 start_game 真正消费 side 的
  // 也就是这几款 + connect4（红黄，下面一并给出正确文案）。
  const SIDE_CHOICE_GAMES = new Set([
    "gomoku", "othello", "xiangqi", "weiqi", "tictactoe", "connect4",
  ]);

  function syncGameUi() {
    if (!room) return;
    applyGameStageVisibility();
    const xiangqi = room.game_type === "xiangqi";
    const tictactoe = room.game_type === "tictactoe";
    const othello = room.game_type === "othello";
    const weiqi = room.game_type === "weiqi";
    const connect4 = room.game_type === "connect4";
    // 只改共享座位面板里的按钮，别误伤 duelSeatA/B 等也带 data-side 的节点
    const buttons = Array.from(document.querySelectorAll("#sideChoice [data-side]"));
    let values = [["human_black", "我先手"], ["bot_black", "花火先手"], ["random", "随机"]];
    if (xiangqi) {
      values = [["human_red", "我执红"], ["human_black", "我执黑"], ["random", "随机"]];
    } else if (tictactoe) {
      values = [["human_x", "我执 X"], ["human_o", "我执 O"], ["random", "随机"]];
    } else if (connect4) {
      values = [["human_red", "我执红"], ["bot_red", "我执黄"], ["random", "随机"]];
    } else if (othello || weiqi) {
      values = [["human_black", "我执黑"], ["bot_black", "我执白"], ["random", "随机"]];
    }
    selectedSide = values[0][0];
    buttons.forEach((button, index) => {
      button.dataset.side = values[index][0];
      button.textContent = values[index][1];
      button.classList.toggle("is-active", index === 0);
    });
    icons();
    syncDrawState();
  }

  // 防窥屏：未绑定 QQ 的访客整页遮挡，仅展示绑定引导；绑定后自动进入观众席
  function renderPeekGate() {
    const gate = document.getElementById("peekGate");
    if (!gate) return;
    const blocked = Boolean(room) && room.status !== "closed" && !room.player_confirmed;
    gate.hidden = !blocked;
    if (!blocked || !room) return;
    const challenge = document.getElementById("peekChallenge");
    const rememberOption = document.getElementById("peekRememberOption");
    const rememberInput = document.getElementById("peekRemember");
    const statusEl = document.getElementById("peekStatus");
    const headerTitle = document.querySelector("#peekGate .peek-header h2");
    const description = document.querySelector("#peekGate .peek-desc");
    if (headerTitle) {
      headerTitle.textContent = room.admin_room
        ? "等待管理员绑定玩家"
        : "绑定 QQ 加入对局";
    }
    if (description) {
      description.textContent = room.admin_room
        ? "这是管理员创建的房间，不提供自助绑定码；请联系管理员在管理台绑定玩家，或使用已登录 AstrBot 的浏览器刷新。"
        : "请先绑定你的 QQ 身份，绑定成功后即可进入房间查看对局。";
    }
    const token = room.identity_token || "";
    document.getElementById("peekToken").textContent = token || "--------";
    const inline = document.getElementById("peekTokenInline");
    if (inline) inline.textContent = token || "--------";
    const note = document.getElementById("peekTokenNote");
    if (room.admin_room) {
      challenge.hidden = true;
      if (statusEl) {
        statusEl.textContent = room.trusted_browser_available
          ? "若此浏览器已登录 AstrBot，刷新页面会自动识别身份并允许自己入座；否则管理员可在游戏管理台为你绑定 QQ。"
          : "管理员将在游戏管理台为你绑定 QQ，绑定成功后自动进入观众席。";
      }
    } else if (!token) {
      challenge.hidden = false;
      note.textContent = "绑定码已过期，刷新页面后重新获取";
      if (statusEl) statusEl.textContent = "";
    } else {
      challenge.hidden = false;
      note.textContent = room.source === "group"
        ? `群内直接发送：/绑定玩家 ${token}；或点击上方「一键复制」直接粘贴到群里发送即可。`
        : `私聊里发送：/绑定玩家 ${token}；或点击上方「一键复制」直接粘贴发送即可。`;
      if (statusEl) statusEl.textContent = "绑定成功后页面会自动切换为观众席。";
    }
    rememberOption.hidden = !(challenge.hidden === false && room.trusted_browser_available);
    if (rememberInput) rememberInput.checked = rememberIdentity();
  }

  function render() {
    // 渲染内部任何一处抛错都会被这层吃掉：以前 render() 在 busy=true 和
    // try/finally 之间调用，抛错会让 busy 永远为 true，之后所有按钮都点不动。
    try {
      renderInner();
      syncStarlight();
    } catch (error) {
      console.error("[room] 渲染失败", error);
    }
  }

  function renderInner() {
    if (!room) return;
    // 每次渲染都按当前 game_type 重切 stage 可见性：换游戏（投票/管理台/群指令）
    // 走 setRoom 直接 render 的路径，不经过 syncGameUi，得在这里兜住，避免棋盘残留。
    applyGameStageVisibility();
    // 提子动画按「手数变化」触发，必须在画棋盘之前同步状态
    syncCaptureFx();
    syncXiangqiSeal();
    syncXiangqiCaptureFx();
    syncOthelloFlipFx();
    renderBoardHud();
    syncReplayBar();
    // 谁是卧底房间：隐藏通用「玩家/平局/花火」比分（多人语音局不适用），右侧由战绩榜与阶段条接管
    document.body.classList.toggle("room-undercover", room.game_type === "undercover");
    // 右栏「游戏规则 + 全局战绩」面板：按当前游戏类型动态展示对应内容
    renderGameInfoPanel(room);
    // 房间内「投票换游戏」：每秒轮询都要刷新票数与倒计时
    renderGameVote();
    // 本局身份卡只属于谁是卧底，其它玩法的右侧面板不显示它
    const ucIdCard = document.getElementById("ucIdentityCard");
    if (ucIdCard) ucIdCard.hidden = room.game_type !== "undercover";
    renderPeekGate();
    document.getElementById("roomId").textContent = room.room_id || "";
    document.getElementById("roomStatus").textContent = statusLabel(room.status);
    document.getElementById("visitorLabel").textContent = room.visitor_number
      ? (room.visitor_display_name
        ? `${room.visitor_display_name}（${room.visitor_number}号）`
        : `${room.visitor_number} 号`)
      : "访客";
    document.getElementById("chatIdentity").textContent = room.is_player
      ? (room.visitor_display_name
        ? `${room.visitor_display_name}（玩家）`
        : `${room.visitor_number || "?"}号玩家`)
      : room.player_confirmed
      ? (room.visitor_display_name
        ? `${room.visitor_display_name}（观众）`
        : `${room.visitor_number || "?"}号观众`)
      : `匿名观众（${room.visitor_number || "?"}号）`;
    chatInput.placeholder = room.game_type === "turtle_soup"
      ? "提问、给线索，或和 花火 聊天"
      : "和 花火 说点什么";
    document.getElementById("chatSend").disabled = chatBusy;
    const pigDice = room.game_type === "pig_dice";
    const drawGuess = room.game_type === "draw_guess";
    document.getElementById("difficulty").textContent = pigDice
      ? ({ easy: "稳健", normal: "均衡", hard: "大胆" }[room.difficulty] || "均衡")
      : difficultyLabel(room.difficulty);
    // 难度可调的玩法（棋类/贪心骰子/二十一点）：落座玩家可自选难度；
    // 棋类还需「对面不是真人」（真人对真人没有花火可调）
    const difficultyPicker = document.getElementById("difficultyPicker");
    const difficultyBadge = document.getElementById("difficulty");
    const canPickDifficulty =
      Boolean(room.difficulty_adjustable) &&
      Boolean(room.is_player) &&
      !(isDuelGame(room) && hasHumanOpponent(room));
    if (difficultyPicker) {
      difficultyPicker.hidden = !canPickDifficulty;
      difficultyPicker
        .querySelectorAll("[data-difficulty]")
        .forEach((btn) => {
          const d = btn.getAttribute("data-difficulty");
          // 「噩梦」是五子棋专属：其它玩法不显示，避免选到不存在的档位
          if (d === "nightmare") btn.hidden = room.game_type !== "gomoku";
          // 贪心骰子的难度叫「风格」：稳健/均衡/大胆
          btn.textContent = pigDice
            ? ({ easy: "稳健", normal: "均衡", hard: "大胆" }[d] || d)
            : ({ easy: "简单", normal: "普通", hard: "困难", nightmare: "噩梦" }[d] || d);
          const selected = d === room.difficulty;
          btn.classList.toggle("is-active", selected);
          btn.setAttribute("aria-pressed", selected ? "true" : "false");
          btn.disabled = busy;
        });
    }
    difficultyBadge.hidden = canPickDifficulty;
    renderRematchChoice();
    document.getElementById("humanScore").textContent = room.score?.human ?? 0;
    document.getElementById("botScore").textContent = room.score?.bot ?? 0;
    document.getElementById("drawScore").textContent = room.score?.draws ?? 0;
    const turtleSoup = room.game_type === "turtle_soup";
    const playerHostedSoup = turtleSoup && room.turtle_soup_mode === "player_host";
    document.getElementById("humanScoreLabel").textContent = drawGuess ? "猜中" : turtleSoup ? (playerHostedSoup ? "玩家" : "解开") : "玩家";
    document.getElementById("drawScoreLabel").textContent = drawGuess ? "总轮数" : turtleSoup ? "总题数" : (pigDice ? "总局数" : "平局");
    document.getElementById("botScoreLabel").textContent = drawGuess ? "未猜中" : turtleSoup ? (playerHostedSoup ? "花火 猜中" : "放弃") : "花火";
    if (turtleSoup || pigDice || drawGuess) document.getElementById("drawScore").textContent = room.score?.games ?? 0;
    if (isDuelGame(room)) {
      // 两人对弈的比分是「1 号座位 vs 2 号座位」，标题按座位昵称显示
      const seats = roomSeats();
      const seatLabel = (seat) => (
        seat
          ? (seat.is_ai ? "花火" : (seat.display_name || "").trim() || `${seat.number}号`)
          : "空位"
      );
      // 比分列固定跟「座位序号」走：后端 human_wins/bot_wins 按 1 号 / 2 号座位记分
      // （见 room_manager._finish_game），前端列标题也必须对齐座位序号。
      // 棋类换先或玩家执白时，若按执色（黑/白）定位列标题会跟记分错位，
      // 出现「花火赢却记在玩家列」的错觉。
      const firstSeat = seats[0];
      const secondSeat = seats[1];
      document.getElementById("humanScoreLabel").textContent = seatLabel(firstSeat);
      document.getElementById("botScoreLabel").textContent = seatLabel(secondSeat);
      document.getElementById("drawScoreLabel").textContent = "平局";
    }
    renderSeat();
    renderUcReady();
    renderPeople();
    renderMessages();
    renderTurtleSoup();
    renderPigDice();
    renderBlackjack();
    renderDrawGuess();
    renderUndercover();
    // 上游新游戏模块渲染（各方法内部按当前 game_type 自判，非本玩法直接返回）
    try {
      v4Games?.renderLiarsDice?.();
      v4Games?.renderBattleship?.();
      v4Games?.renderMastermind?.();
      v4Games?.renderTwentyQuestions?.();
      v5Games?.renderFateRoulette?.();
      v5Games?.renderLudo?.();
      v5Games?.renderLiarsBar?.();
      v5Games?.renderOldMaid?.();
      v5Games?.renderCustomBoard?.();
      v5Games?.renderTruthOrDare?.();
      v7Games?.renderHanabi?.();
      v7Games?.renderBombDefusal?.();
      v7Games?.renderBossRaid?.();
      v7Games?.renderCoopMinesweeper?.();
      v7Games?.renderCodenamesDuet?.();
      v7Games?.renderTheMind?.();
      v9Games?.renderLaserChess?.();
      v9Games?.renderAzul?.();
      v9Games?.renderChainReaction?.();
      v9Games?.renderTsuro?.();
      v9Games?.renderPeggle?.();
      // 卧底使用花火自有舞台，v10 模块的 #ucLobby/#ucArena 节点不存在，避免重复渲染报错
      if (room.game_type !== "undercover") v10Games?.render?.();
      if (V13_GAMES.includes(room.game_type)) v13GamesA?.render?.(room);
      if (V13_GAMES.includes(room.game_type)) v13GamesB?.render?.(room);
      if (V15_GAMES.includes(room.game_type)) {
        if (V15_A_GAMES.includes(room.game_type)) v15GamesA?.render?.(room);
        else if (V15_B_GAMES.includes(room.game_type)) v15GamesB?.render?.(room);
        else if (V15_C_GAMES.includes(room.game_type)) v15GamesC?.render?.(room);
      }
    } catch (err) {
      console.warn("新游戏舞台渲染跳过：", err);
    }
    drawBoard();
    renderTurn();
    renderBotThink();
    renderEvalPanel();
    renderWeiqiBoard();
    renderDuelSeats();
    renderBoardResult();
    maybeShowSideBanner();
    icons();
    updateDocumentTitle();
  }

  function renderSeat() {
    const badge = document.getElementById("seatBadge");
    // 当前浏览者头像：优先本人座位头像，观众则显示首字占位
    const myAvatar = document.getElementById("mySeatAvatar");
    if (myAvatar) {
      const vNum = Number(room.visitor_number || 0);
      const seats = Array.isArray(room.player_seats) ? room.player_seats : [];
      // 优先按访客 token 匹配本人座位：观众/离席后 visitor_number 可能残留旧座位号，
      // 若直接按号匹配，会把该座位上「别人」的头像当成自己的显示出来
      const mySeat = seats.find((s) => isMySeat(s))
        || (room.is_player ? seats.find((s) => Number(s.number) === vNum) : null);
      const vName = room.visitor_display_name || "";
      // 头像曾加载失败（本轮回退首字占位），避免反复请求破图/空白；刷新页面后重试
      const seatAvatarFailed = !!(mySeat && mySeat.avatar_url && ucAvatarImgFailed.has(Number(mySeat.number)));
      if (mySeat && mySeat.avatar_url && !seatAvatarFailed) {
        const url = String(mySeat.avatar_url);
        const n = Number(mySeat.number);
        // 本面板用独立常驻的 img 节点（存在元素上），不共享玩家网格的缓存 img：
        // 网格的 img 一直连接在文档里，若这里去 clone 它，每次轮询都会生成一个
        // 全新的 <img> 重新下载 qlogo，移动端就会闪烁。各自持有一份、复用即可。
        let img = myAvatar._ucSeatImg;
        if (!img) {
          img = document.createElement("img");
          img.alt = "";
          img.referrerPolicy = "no-referrer";
          myAvatar._ucSeatImg = img;
        }
        // 仅当 src 变化才触发加载；同一 URL 不重复设置，避免反复重新下载
        if (img.getAttribute("src") !== url) {
          img.src = url;
          img.loading = "lazy";
          img._ucFallbackApplied = false;
        }
        // 头像加载失败：回退首字占位，避免空白/破图
        img.onerror = () => {
          if (!img._ucFallbackApplied) {
            img._ucFallbackApplied = true;
            ucAvatarImgFailed.add(n);
            myAvatar.replaceChildren();
            const fName = room.visitor_display_name || "";
            const fNum = Number(room.visitor_number || 0);
            myAvatar.textContent = fName.trim().charAt(0) || (fNum ? String(fNum).charAt(0) : "?");
            myAvatar.classList.add("uc-avatar-text");
          }
        };
        // 只在本面板尚未挂载该 img 时才挂载，重复 replaceChildren 会中断加载闪烁
        if (!myAvatar.contains(img)) myAvatar.replaceChildren(img);
      } else if (mySeat && (mySeat.is_ai || seatAvatarFailed)) {
        // AI 或头像加载失败：首字占位
        const fallbackName = seatAvatarFailed ? vName : (mySeat.display_name || "AI");
        myAvatar.textContent = fallbackName.trim().charAt(0) || (vNum ? String(vNum).charAt(0) : "?");
      } else if (vName) {
        myAvatar.textContent = vName.trim().charAt(0) || "?";
      } else {
        myAvatar.innerHTML = vNum ? `<strong class="uc-avatar-fallback-num">${vNum}</strong>` : "?";
      }
      // 头像正常显示时去掉占位文字样式；失败回退/无头像时保留
      myAvatar.classList.toggle("uc-avatar-text", seatAvatarFailed || !(mySeat && mySeat.avatar_url));
    }
    const action = document.getElementById("seatAction");
    const note = document.getElementById("seatNote");
    const identityChallenge = document.getElementById("identityChallenge");
    const identityToken = document.getElementById("identityToken");
    const identityTokenNote = document.getElementById("identityTokenNote");
    const rememberOption = document.getElementById("rememberIdentityOption");
    const rememberInput = document.getElementById("rememberIdentity");
    const trustedStatus = document.getElementById("trustedIdentityStatus");
    const trustedText = document.getElementById("trustedIdentityText");
    const forgetIdentity = document.getElementById("forgetIdentity");
    const sideChoice = document.getElementById("sideChoice");
    const identityTokenInline = document.getElementById("identityTokenInline");
    badge.textContent = room.is_player ? "玩家席" : "观众席";
    badge.className = `seat-badge ${room.is_player ? "player" : ""}`;
    // 两人对弈只有在「一个人坐着、还没约花火」时才能选先后手；
    // 已经有对手（真人或花火）时，执色由座位决定，不再提供切换。
    const duelSoloSetup = isDuelGame(room)
      && room.is_player
      && room.status === "setup"
      && !hasAiOpponent(room)
      && roomSeats().length < playerCapacity(room, 2);
    sideChoice.hidden = !SIDE_CHOICE_GAMES.has(room.game_type) || (isDuelGame(room) && !duelSoloSetup) || !(["waiting", "setup", "finished"].includes(room.status));
    action.hidden = false;
    action.disabled = busy;
    const identityRequired = !room.admin_room && !room.player_confirmed;
    identityChallenge.hidden = !identityRequired;
    rememberOption.hidden = !(identityRequired && room.trusted_browser_available);
    rememberInput.checked = rememberIdentity();
    trustedStatus.hidden = !(room.trusted_browser_available && room.player_confirmed);
    if (!trustedStatus.hidden) {
      // 对局进行中禁止解绑：置灰并提示，避免误触导致房间状态错乱
      const inPlay = room.status === "active";
      if (inPlay) {
        trustedText.textContent = "对局进行中，结束后才能解绑玩家";
        forgetIdentity.hidden = false;
        forgetIdentity.disabled = true;
        forgetIdentity.title = "对局进行中，结束后才能解绑玩家";
      } else {
        trustedText.textContent = room.trusted_browser_active
          ? "此浏览器已记住你的身份"
          : "身份仅在当前房间有效";
        forgetIdentity.disabled = false;
        forgetIdentity.title = "解绑玩家，回到绑定引导界面";
        forgetIdentity.hidden = !room.trusted_browser_active;
      }
    }
    if (identityRequired) {
      const token = room.identity_token || "--------";
      identityToken.textContent = token;
      if (identityTokenInline) identityTokenInline.textContent = token;
      if (!room.identity_token) {
        identityTokenNote.textContent = "绑定码已过期，刷新页面后重新获取";
      } else if (room.source === "group") {
        identityTokenNote.textContent = `群内直接发送：/绑定玩家 ${token}；或点击上方「一键复制」直接粘贴到群里发送即可。`;
      } else {
        identityTokenNote.textContent = `私聊里发送：/绑定玩家 ${token}；或点击上方「一键复制」直接粘贴发送即可。`;
      }
    }
    if (!room.is_player && room.admin_room && !room.player_confirmed) {
      // 管理台房间：没有身份的人才需要管理员手动安排；已绑定的访客可以自己入座
      action.innerHTML = '<i data-lucide="clock-3"></i><span>等待管理员安排</span>';
      action.disabled = true;
      note.textContent = "管理员将在游戏管理台为你绑定玩家序号与 QQ；若你的浏览器已登录 AstrBot，刷新页面即可自动识别身份。";
    } else if (!room.is_player) {
      const inPlay = room.status === "active" || room.status === "paused";
      const capacity = playerCapacity(room, 1);
      const seated = Math.max(
        Number((room.player_numbers || []).length),
        Number((room.player_seats || []).length),
      );
      // 两人对弈里，花火占的座位不算「真满」：对局结束后观众可以直接接替花火入座
      // （后端 claim 会先把花火请下座位、再把这位观众安进去，随后立即开局）。
      const vacatableAi = isDuelGame(room) && hasAiOpponent(room) && !inPlay;
      const full = capacity > 0 && seated >= capacity && !vacatableAi;
      // 海龟汤是多人合力解谜：局中加入只是多一个能提问的人，不会打乱棋局/记账，
      // 所以允许随时进；棋类、21 点、卧底中途塞人会让座位号与局内号错位，仍然拦住。
      const lateJoinable = inPlay && room.game_type === "turtle_soup";
      if (inPlay && !lateJoinable) {
        action.innerHTML = '<i data-lucide="eye"></i><span>本局进行中</span>';
        action.disabled = true;
        note.textContent = "这一局已经开始了，等这局结束后再加入玩家席。";
      } else if (lateJoinable) {
        action.innerHTML = '<i data-lucide="log-in"></i><span>中途加入</span>';
        action.disabled = busy || full || identityRequired;
        note.textContent = full
          ? "玩家席已满，可以先在网页看问答时间线。"
          : identityRequired
          ? "请先用页面令牌在 QQ 中绑定身份。"
          : `本局已开始，也能随时加入玩家席（${seated} / ${capacity || "不限"} 人），进来就能提问或交推理。`;
      } else {
        action.innerHTML = vacatableAi
          ? '<i data-lucide="log-in"></i><span>我来对弈</span>'
          : '<i data-lucide="log-in"></i><span>加入对局</span>';
        action.disabled = busy || full || identityRequired;
        note.textContent = full
          ? (room.game_type === "undercover"
            ? "玩家席已满，请等待有玩家离席后再加入。"
            : "玩家席已满，可向席内玩家申请交换。")
          : identityRequired
          ? "请先用页面令牌在 QQ 中绑定身份。"
          : vacatableAi
          ? "花火这局已结束，你可以接替花火的位置，和对面玩家对弈。"
          : isDuelGame(room)
          ? `玩家席 ${seated} / ${capacity || 2}，加入后可以等对手，也能直接和花火对局。`
          : room.multiplayer_enabled
          ? `玩家席 ${seated} / ${capacity || "不限"}，加入后按顺序轮流操作。`
          : room.player_number ? `${room.player_number} 号正在玩家席。` : "第一个加入玩家席的人开始对局。";
      }
    } else if (room.status === "setup") {
      if (room.game_type === "undercover") {
        // 谁是卧底：倒计时自动开，不需要任何按钮
        action.hidden = true;
        const capacity = playerCapacity(room, 0);
        const current = (room.player_seats || []).length;
        const deadline = Number(room.turn_deadline || 0);
        const serverNow = Number(room.server_time || Date.now() / 1000);
        const remain = Math.max(0, Math.ceil(deadline - serverNow));
        const capacityText = capacity > 0 ? ` ${current}/${capacity} 人` : ` ${current} 人`;
        const remainText = remain > 0
          ? ((capacity > 0 && current >= capacity) ? "，人满立即开始" : `，约 ${remain} 秒后自动开始（人满立即开）`)
          : "，等待开始...";
        note.textContent = `已入座${capacityText}${remainText}。`;
      } else if (isDuelGame(room)) {
        // 两人对弈：一个人坐着时，位置可以留给朋友，也可以直接约花火
        const capacity = playerCapacity(room, 2);
        const seated = roomSeats().length;
        // 兜底：setup 状态下如果对局其实已经落过子，就别再给「开局」入口
        const running = Boolean(room.game) && Number(room.game?.move_count || 0) > 0;
        if (running) {
          action.hidden = true;
          note.textContent = "对局进行中，走完这一局再开始新的一局。";
        } else if (hasAiOpponent(room) || seated >= capacity) {
          action.innerHTML = '<i data-lucide="play"></i><span>开始新一局</span>';
          note.textContent = "花火已经就座，随时可以开局。";
        } else {
          action.innerHTML = '<i data-lucide="sparkles"></i><span>和花火对局</span>';
          const mySideText = sideLabel(mySide(room), room);
          note.textContent = `已就座（你执${mySideText}），还差一位对手；也可以直接和花火对局。`;
        }
      } else {
        action.innerHTML = room.game_type === "turtle_soup"
          ? room.turtle_soup_mode === "player_host"
            ? '<i data-lucide="message-circle-question"></i><span>开始让 花火 猜</span>'
            : '<i data-lucide="sparkles"></i><span>开始出题</span>'
          : room.game_type === "pig_dice"
          ? '<i data-lucide="dice-5"></i><span>开始掷骰</span>'
          : room.game_type === "draw_guess"
          ? '<i data-lucide="paintbrush"></i><span>开始作画</span>'
          : room.game_type === "blackjack"
          ? '<i data-lucide="spade"></i><span>开始发牌</span>'
          : '<i data-lucide="play"></i><span>开始新一局</span>';
        if (room.game_type === "turtle_soup") {
          // 多人海龟汤已改为手动开局：说清楚可以等人齐，别以为点了才开始一个人玩
          const seatedNow = roomSeats().length;
          const cap = playerCapacity(room, 0);
          note.textContent = `已入座 ${seatedNow}${cap > 0 ? ` / ${cap}` : ""} 人，`
            + "可以等其他玩家进来，也可以现在开始。";
        } else {
          note.textContent = room.player_confirmed ? "身份已确认。" : "身份尚未通过 QQ 确认，暂不允许进入玩家席。";
        }
      }
    } else if (room.status === "finished") {
      if (isDuelGame(room)) {
        // 两人对弈不需要花火批准，直接重开；座位保留、黑白互换
        action.innerHTML = '<i data-lucide="rotate-ccw"></i><span>再来一局</span>';
        // 文案跟着「换边方式」走：保持执色时不要再说「双方换先」
        note.textContent = room.side_rotation?.mode === "fixed"
          ? "座位保留，再来一局保持执色（不自动换边）。"
          : hasHumanOpponent(room)
            ? "座位保留，再来一局双方换先（黑白互换）。"
            : "座位保留，再来一局换边（你会改执对方的颜色）。";
      } else {
        action.innerHTML = room.game_type === "turtle_soup"
          ? '<i data-lucide="rotate-ccw"></i><span>再来一局</span>'
          : '<i data-lucide="rotate-ccw"></i><span>申请再来一局</span>';
        // 海龟汤不再让模型决定要不要接着开：点一下回到准备状态，
        // 玩家可以继续点「开始出题」，也可以抢「我来出题」。
        note.textContent = room.game_type === "turtle_soup"
          ? "座位保留，回到准备状态：可以让花火出题，也可以自己出题。"
          : "花火 会结合当前人格决定是否接受。";
      }
    } else if (room.status === "rematch_pending") {
      action.innerHTML = '<i data-lucide="loader-circle"></i><span>等待 花火 回应</span>';
      action.disabled = true;
      note.textContent = "";
    } else {
      action.hidden = true;
      note.textContent = room.player_confirmed ? "身份已确认。" : "请先在 QQ 中绑定页面令牌。";
    }
    renderSeatLeave();
    renderSeatWait();
  }

  // 「等对手来」：把花火请下座位，把位置留给真人。只在两人对弈、局间、
  // 且花火确实坐着时出现——界面上不出现「移除 AI」这类配置说法。
  function renderSeatWait() {
    const row = document.getElementById("seatWaitRow");
    if (!row) return;
    const visible = Boolean(
      room?.is_player
      && isDuelGame(room)
      && hasAiOpponent(room)
      && !["active", "paused"].includes(room.status),
    );
    row.hidden = !visible;
    const button = document.getElementById("seatWaitButton");
    if (button) button.disabled = Boolean(busy);
  }

  /**
   * 房间是否已开启玩家席（多人上座）。
   *
   * 海龟汤 / 二十一点 / 谁是卧底，以及两人对弈的五子棋 / 黑白棋 / 象棋都返回 true；
   * 井字棋、骰子、你画我猜仍是「玩家 vs AI」单人局。
   * 前端不再按玩法名判断，只看快照里的 player_mode。
   */
  function roomSupportsSeats(target = room) {
    const mode = target?.player_mode;
    if (mode === "multiplayer") return true;
    if (mode === "solo_ai") return false;
    // 兼容 0.5.15 之前的快照（只有 multiplayer_enabled 布尔值）
    return Boolean(target?.multiplayer_enabled);
  }

  // 两人对弈玩法（五子棋 / 黑白棋 / 中国象棋）：固定 2 席，座位顺序决定执方，
  // 空位可以等真人，也可以让花火坐下（对外只说「和花火对局」，不出现 AI 配置说法）。
  const DUEL_GAMES = ["gomoku", "othello", "xiangqi", "weiqi"];
  function isDuelGame(target = room) {
    return DUEL_GAMES.includes(target?.game_type);
  }

  function roomSeats(target = room) {
    return Array.isArray(target?.player_seats) ? target.player_seats : [];
  }

  // 玩家席上限：0 表示不限（海龟汤已经不限制人数）。
  // 这里不能用 `|| 默认值` —— 0 会被当成「没配置」而回退成 1，观众就进不来了。
  function playerCapacity(target = room, fallback = 0) {
    const raw = target?.player_capacity;
    if (raw === undefined || raw === null || raw === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  }

  // 按快照时间戳推算当前服务器时间，用于回合倒计时每秒刷新
  function serverNowSeconds() {
    const base = Number(room?.server_time || 0);
    if (!base) return Date.now() / 1000;
    const takenAt = Number(room?._snapshot_local_ms || Date.now()) / 1000;
    return base + (Date.now() / 1000 - takenAt);
  }

  // 棋类对弈的状态后缀：剩余时间 / 掉线暂停
  function duelClockSuffix(target = room) {
    if (!isDuelGame(target) || target.status !== "active") return "";
    const remain = Number(target.turn_deadline || 0)
      ? Math.max(0, Math.ceil(Number(target.turn_deadline) - serverNowSeconds()))
      : 0;
    if (target.duel_paused) {
      return remain > 0
        ? ` · 掉线暂停，等待重连（${remain} 秒后判负）`
        : " · 掉线暂停，等待重连";
    }
    return remain > 0 ? ` · 剩余 ${remain} 秒` : "";
  }

  // 某个座位是不是我：服务端不下发原始 visitor_token（那是身份凭证），
  // 只给不可逆的 short uid，按 uid 和自己的 room.visitor_uid 比。
  function isMySeat(seat, target = room) {
    if (!seat) return false;
    const mine = String(target?.visitor_uid || "");
    const seatUid = String(seat.uid || "");
    return Boolean(mine) && Boolean(seatUid) && mine === seatUid;
  }

  // 当前浏览器占的座位（观众返回 null）
  function mySeat(target = room) {
    return roomSeats(target).find((seat) => isMySeat(seat, target)) || null;
  }

  // 我在棋盘上执什么颜色（1 黑 / 2 白）：两人对弈按座位 side，其余回退引擎下发值
  function myColor(target = room) {
    const seat = mySeat(target);
    if (seat?.side === "black") return 1;
    if (seat?.side === "white") return 2;
    return Number(target?.game?.human_color || 1);
  }

  // 我在棋盘上执哪一方（象棋 red/black，棋类 black/white）
  function mySide(target = room) {
    const seat = mySeat(target);
    if (seat?.side) return seat.side;
    return target?.game?.viewer_side || target?.game?.human_side || "red";
  }

  // 执方文案：象棋说红/黑，五子棋与黑白棋说黑/白
  function sideLabel(side, target = room) {
    if (target?.game_type === "xiangqi") {
      return side === "red" ? "红" : "黑";
    }
    return side === "black" ? "黑" : "白";
  }

  function hasAiOpponent(target = room) {
    return roomSeats(target).some((seat) => seat.is_ai);
  }

  // 对面是否坐着另一位真人：决定「对局中能不能退出」
  function hasHumanOpponent(target = room) {
    return roomSeats(target).some(
      (seat) => !seat.is_ai && Boolean(seat.uid) && !isMySeat(seat, target),
    );
  }

  // 对局进行中是否禁止退席：两人对弈只有「对面是真人」才禁止；
  // 卧底/黑杰克/海龟汤仍按多人玩法一律禁止。
  function seatLeaveLocked(target = room) {
    if (!target || target.status !== "active") return false;
    if (isDuelGame(target)) return hasHumanOpponent(target);
    return roomSupportsSeats(target);
  }

  // 「退出对局（回到观众席）」是所有玩法通用的次级操作。
  // 早期实现把它塞进了「谁是卧底集结准备区」(ucReadyArea) 里，而那个区域只有
  // 卧底 setup 阶段才显示，于是棋类/海龟汤/骰子/二十一点房间只剩「加入对局」，
  // 玩家入座后找不到退席入口。这里改成独立区块，只要人在玩家席就显示。
  function renderSeatLeave() {
    const row = document.getElementById("seatLeaveRow");
    const button = document.getElementById("ucLeaveSeatButton");
    if (!row || !button) return;
    const inSeat = Boolean(room?.is_player) && room?.status !== "closed";
    row.hidden = !inSeat;
    if (!inSeat) return;
    // 对局进行中：两人对弈里「对面是真人」时禁止退席（会破坏棋局）；
    // 和花火对局时允许退出，但点击时会先弹二次确认（见 leavePlayerSeat）。
    const locked = seatLeaveLocked(room);
    button.disabled = Boolean(busy) || locked;
    button.title = locked
      ? "对手还在对局中，结束后才能退出"
      : "退出对局，回到观众席";
    const label = button.querySelector("span");
    if (label) {
      label.textContent = locked ? "对局进行中，结束后可退出" : "退出对局（回到观众席）";
    }
  }

  // 谁是卧底集结阶段：玩家准备按钮（默认未准备；全员就绪自动开局，倒计时为强制开启兜底）
  function renderUcReady() {
    const area = document.getElementById("ucReadyArea");
    const btn = document.getElementById("ucReadyButton");
    if (!area || !btn) return;
    const inSetup = room.game_type === "undercover" && room.status === "setup";
    area.hidden = !(inSetup && room.is_player);
    if (!inSetup || !room.is_player) return;
    const seats = Array.isArray(room.player_seats) ? room.player_seats : [];
    const mySeat = seats.find((s) => isMySeat(s))
      || seats.find((s) => Number(s.number) === Number(room.visitor_number))
      || null;
    const myReady = !!mySeat?.ready;
    btn.classList.toggle("is-ready", myReady);
    // 按钮保持图标+文字居中（不塞进度，避免偏移），进度单独显示在下方
    btn.innerHTML = myReady
      ? '<i data-lucide="check-check"></i><span>已准备</span>'
      : '<i data-lucide="check-check"></i><span>准备</span>';
    btn.dataset.ready = myReady ? "1" : "0";
    const readyCount = seats.filter((s) => s.ready).length;
    btn.setAttribute("data-progress", `${readyCount}/${seats.length}`);
    const progEl = document.getElementById("ucReadyProgress");
    if (progEl) progEl.textContent = `${readyCount}/${seats.length} 人已准备`;
  }

  // 随机英文名：未绑定 QQ 的成员显示“观众-<英文>”，根据成员号稳定生成，避免每次重绘变化
  const _FAKE_ADJ = ["Clear", "Swift", "Bright", "Quiet", "Bold", "Calm", "Crimson", "Ever", "Frost", "Grand"];
  const _FAKE_NOUN = ["River", "Fox", "Pine", "Comet", "Lark", "North", "Echo", "Cedar", "Mist", "Raven"];
  function fakeEnglishName(seed) {
    let h = 0;
    const s = String(seed == null ? "" : seed);
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return _FAKE_ADJ[h % _FAKE_ADJ.length] + _FAKE_NOUN[(h >>> 3) % _FAKE_NOUN.length];
  }
  // 房间成员显示名：绑定了 QQ 显示其昵称；否则显示“观众-<英文>”。一律不带座位号，避免与游戏内玩家号码混淆
  function memberName(visitor) {
    return visitor.identity_confirmed && visitor.display_name
      ? visitor.display_name
      : `观众-${fakeEnglishName(visitor.number)}`;
  }

  function renderPeople() {
    const list = document.getElementById("peopleList");
    list.replaceChildren();
    const visitors = Array.isArray(room.visitors) ? room.visitors : [];
    // 已入座的玩家始终保留；离线/已关闭页面残留的观众不再计入，避免“莫名其妙多出的观众”
    const players = visitors.filter((v) => v.is_player);
    const spectators = visitors.filter((v) => !v.is_player && v.online);
    const countParts = [
      players.length ? `玩家${players.length}` : "",
      spectators.length ? `观众${spectators.length}` : "",
    ].filter(Boolean).join(" / ");
    // 总人数只统计“仍在场的”：已入座玩家 + 在线观众；已关闭页面的离线观众不计入
    const total = players.length + spectators.length;
    document.getElementById("peopleCount").textContent =
      `${total} 人${countParts ? " · " + countParts : ""}`;
    const groups = [
      { label: "玩家", members: players },
      { label: "观众", members: spectators },
    ];
    groups.forEach((group) => {
      if (!group.members.length) return;
      const head = document.createElement("div");
      head.className = "people-group";
      const labelSpan = document.createElement("span");
      labelSpan.className = "people-group-label";
      labelSpan.textContent = group.label;
      const countSpan = document.createElement("span");
      countSpan.className = "people-group-count";
      countSpan.textContent = group.members.length;
      head.appendChild(labelSpan);
      head.appendChild(countSpan);
      list.appendChild(head);
      group.members.forEach((visitor) => {
        const chip = document.createElement("span");
        chip.className = `person-chip ${visitor.online ? "online" : ""} ${group.label === "玩家" ? "player" : ""}`;
        // 绑定了显示 QQ 昵称，未绑定显示“观众-<英文>”，不再显示座位号；
        // 名字单独包一层，长昵称在窄侧栏里能自动换行而不是溢出
        const name = document.createElement("span");
        name.className = "person-name";
        name.textContent = memberName(visitor);
        chip.appendChild(name);
        if (room.multiplayer_enabled && !room.is_player && visitor.is_player) {
          // 谁是卧底不提供席位交换（入座即按座位号发言/投票，交换无意义），隐藏入口；
          // 花火坐的座位后端不接受交换，也不显示按钮，避免点了才报错
          if (room.game_type !== "undercover" && !visitor.is_ai) {
            const request = document.createElement("button");
            request.type = "button";
            request.textContent = "申请交换";
            const cooldown = Number(room.swap_cooldown_until || 0);
            request.disabled = !room.player_confirmed || Boolean(room.outgoing_swap_request) || (cooldown && cooldown > (room.server_time || Date.now() / 1000));
            request.addEventListener("click", () => requestSeatSwap(visitor.number));
            chip.appendChild(request);
          }
        }
        if (room.multiplayer_enabled && room.game_type !== "undercover" && visitor.number === room.visitor_number && room.is_player) {
          (room.incoming_swap_requests || []).forEach((swap) => {
            const accept = document.createElement("button");
            accept.type = "button";
            accept.textContent = `${swap.requester_number}号申请，接受`;
            accept.addEventListener("click", () => respondSeatSwap(swap.request_id, true));
            chip.appendChild(accept);
            const decline = document.createElement("button");
            decline.type = "button";
            decline.textContent = "拒绝";
            decline.addEventListener("click", () => respondSeatSwap(swap.request_id, false));
            chip.appendChild(decline);
          });
        }
        list.appendChild(chip);
      });
    });
  }

  async function requestSeatSwap(targetNumber) {
    if (busy || room?.is_player) return;
    busy = true;
    try {
      const data = await request("POST", "seat/swap/request", {
        visitor_token: visitorToken,
        target_number: targetNumber,
      });
      setRoom(data.room);
      showToast("交换申请已发送");
    } catch (error) {
      showToast(error?.message || "无法发送交换申请");
    } finally {
      busy = false;
      render();
    }
  }

  async function respondSeatSwap(requestId, accepted) {
    if (busy || !room?.is_player) return;
    busy = true;
    try {
      const data = await request("POST", "seat/swap/respond", {
        visitor_token: visitorToken,
        request_id: requestId,
        accepted,
      });
      setRoom(data.room);
      showToast(accepted ? "席位已交换" : "已拒绝交换申请");
    } catch (error) {
      showToast(error?.message || "无法处理交换申请");
    } finally {
      busy = false;
      render();
    }
  }

  // 玩家主动从玩家席退到观众席
  async function leavePlayerSeat() {
    if (busy || !room?.is_player) return;
    // 对局中退席会让本局直接作废（后端清空棋局、房间回到等待），先确认。
    // 暂停（paused）也保留着棋局，同样算进行中。对面是真人时按钮已被
    // renderSeatLeave 置灰，走不到这里的确认。
    const inProgress = room.status === "active" || room.status === "paused";
    if (inProgress && !seatLeaveLocked(room)) {
      const confirmed = await askConfirm({
        title: "退出当前对局？",
        message: "退出后这一局立即作废，不记录胜负，房间会回到等待状态。",
        confirmText: "仍要退出",
        cancelText: "继续对局",
      });
      // 弹窗期间房间状态可能已变化（例如对局刚好结束），落库前再兜一次
      if (!confirmed || busy || !room?.is_player) return;
    }
    busy = true;
    try {
      const data = await request("POST", "seat/leave", {
        visitor_token: visitorToken,
      });
      setRoom(data.room);
      showToast("已退出对局，回到观众席");
    } catch (error) {
      showToast(error?.message || "退出失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function forgetTrustedIdentity() {
    if (busy || !room?.trusted_browser_active) return;
    if (room.status === "active") {
      showToast("对局进行中，结束后才能解绑玩家");
      return;
    }
    busy = true;
    try {
      const data = await request("POST", "identity/forget", {
        visitor_token: visitorToken,
        unbind: true,
      });
      setRoom(data.room);
      writePreference(rememberIdentityKey, "0");
      showToast("已解绑玩家，请重新绑定 QQ 身份");
    } catch (error) {
      showToast(error?.message || "解绑失败");
    } finally {
      busy = false;
      render();
    }
  }

  // 消息区内容签名：消息没变化时跳过全量重建，避免每秒 replaceChildren
  // 打断正在进行的文字选区/复制，也避免打字机被反复拆掉重启。
  let lastChatSignature = "";
  function chatSignature(room) {
    const messages = Array.isArray(room?.messages) ? room.messages : [];
    const last = messages[messages.length - 1];
    const thinking = shouldShowThinking(messages, Date.now() / 1000);
    return [
      messages.length,
      last?.id ?? last?.ts ?? "",
      last?.role ?? "",
      last?.sender_name ?? "",
      last?.sender_number ?? "",
      last?.content ?? "",
      room?.bot_typing ? 1 : 0,
      room?.bot_chat_typing ? 1 : 0,
      thinking ? 1 : 0,
    ].join("|");
  }

  function renderMessages() {
    const list = document.getElementById("messages");
    const sig = chatSignature(room);
    if (sig === lastChatSignature) {
      // 内容没变：跳过重建，只同步「回到底部」按钮（滚动位置可能被用户手动改变）
      updateChatScrollButton();
      return;
    }
    lastChatSignature = sig;
    // 全量重绘前必须清掉旧 DOM 上的打字机定时器，避免泄漏
    teardownAllTypingTimers();
    const prevScrollTop = list.scrollTop;
    const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    list.replaceChildren();
    const messages = Array.isArray(room.messages) ? room.messages : [];
    // 用户是否主动留在底部附近（打字机推进时滚动跟随需要实时判断）
    const userStaysNearBottom = () =>
      list.scrollHeight - list.scrollTop - list.clientHeight < 80;

    if (!messages.length) {
      const empty = document.createElement("span");
      empty.className = "empty-message";
      empty.textContent = "房间对话会显示在这里";
      list.appendChild(empty);
      return;
    }

    messages.slice(-60).forEach((message) => {
      const role = message.role || "system";
      // 「我发的」还是「别人发的」：只有 user 消息分左右与颜色，system 居中、bot 恒靠左
      // 认「人」不认「这一次连接」：身份失效自动重新 join 后 token 会换，
      // 只用 sender_uid 会把自己的历史消息全归成别人。绑定过身份就用稳定的
      // identity 比较，匿名/老消息再回退到 token 派生的 uid。
      const mine = role === "user" && (
        room.visitor_identity && message.sender_identity
          ? message.sender_identity === room.visitor_identity
          : Boolean(message.sender_uid) && message.sender_uid === room.visitor_uid
      );
      const item = document.createElement("article");
      item.className = `message ${role} ${message.message_type || "chat"}${
        role === "user" ? (mine ? " mine" : " other") : ""
      }`;
      if (role !== "system") {
        const head = document.createElement("div");
        head.className = "message-head";
        const meta = document.createElement("span");
        meta.className = "message-meta";
        if (role === "bot") {
          meta.textContent = "花火";
        } else {
          const sender = String(message.sender_name || "匿名观众");
          meta.textContent = message.sender_number
            ? `${sender}（${message.sender_number}号）`
            : sender;
        }
        head.appendChild(meta);
        const time = messageTimeNode(message.at);
        if (time) head.appendChild(time);
        item.appendChild(head);
      }
      const content = document.createElement("p");
      content.className = "message-content";
      const rawText = sanitizeDisplayText(String(message.content || ""));

      if (role === "bot" && rawText.length > 0) {
        // —— 花火的消息：打字机动画
        const key = messageKey(message);
        if (TYPED_DONE.has(key)) {
          // 之前已完整显示过 → 秒显
          content.textContent = rawText;
        } else {
          // 从现有进度继续（如果有），否则从 0 开始
          const cached = TYPED_PROGRESS.get(key);
          const startShown = cached ? cached.shownChars : 0;
          const safeStart = Math.max(0, Math.min(rawText.length, startShown));
          if (!cached) {
            TYPED_PROGRESS.set(key, {
              shownChars: safeStart,
              timerId: null,
              fullText: rawText,
              paceMs: typingPace(rawText.length),
            });
          } else {
            // 文本变化？（极少发生）强制重置进度
            if (cached.fullText !== rawText) {
              cached.shownChars = 0;
              cached.fullText = rawText;
            } else {
              cached.shownChars = safeStart;
            }
            cached.timerId = null;
          }
          content.textContent = rawText.slice(0, safeStart);
          if (safeStart < rawText.length) {
            // 打字中：加闪烁光标 class
            content.classList.add("typing-active");
            // 用短延迟启动第一个 tick，保证首次渲染后再跑动画
            const state = TYPED_PROGRESS.get(key);
            if (state) {
              state.timerId = setTimeout(() => {
                runTypingTick(content, key, rawText, (_shown, done) => {
                  // 进度回调：刷新文本 + 用户没手动滑上去就跟随滚动
                  content.textContent = done ? rawText : _shown;
                  if (done) content.classList.remove("typing-active");
                  if (userStaysNearBottom()) {
                    list.scrollTop = list.scrollHeight;
                  }
                });
              }, 60);
            }
          }
        }
      } else {
        // 玩家消息 / system 消息：一次性直接显示
        content.textContent = rawText;
      }
      item.appendChild(content);
      if (role === "system") {
        const time = messageTimeNode(message.at);
        if (time) {
          time.classList.add("system-time");
          item.appendChild(time);
        }
      }
      list.appendChild(item);
    });

    // —— 思考中占位：玩家刚发完消息，花火还没回复时显示
    const nowSec = Date.now() / 1000;
    const thinking = shouldShowThinking(messages, nowSec);
    if (thinking) {
      const think = document.createElement("article");
      think.className = "message bot chat thinking-wrap";
      const meta = document.createElement("span");
      meta.className = "message-meta";
      meta.textContent = "花火";
      think.appendChild(meta);
      const indicator = document.createElement("p");
      indicator.className = "message-content typing-indicator";
      indicator.innerHTML = [
        "<span class=\"thinking-label\">花导思考中</span>",
        "<span class=\"dots\"><b></b><b></b><b></b></span>",
      ].join("");
      think.appendChild(indicator);
      list.appendChild(think);
    } else if (room?.bot_typing || room?.bot_chat_typing) {
      // 花火正在写解说（开局 / 关键局面）或正在回聊天：先给一行占位，别让对话框空着等
      const think = document.createElement("article");
      think.className = "message bot chat thinking-wrap";
      const meta = document.createElement("span");
      meta.className = "message-meta";
      meta.textContent = "花火";
      think.appendChild(meta);
      const indicator = document.createElement("p");
      indicator.className = "message-content typing-indicator";
      const botTypingLabel = room?.bot_chat_typing
        ? "花火正在打字"
        : ({
          blackjack: "花火正在思考要不要牌",
          pig_dice: "花火正在掷骰",
          turtle_soup: "花火正在思考",
          draw_guess: "花火正在看图",
          undercover: "花火正在思考",
        }[room.game_type] || "花火正在看着棋盘");
      indicator.innerHTML = [
        `<span class="thinking-label">${botTypingLabel}</span>`,
        "<span class=\"dots\"><b></b><b></b><b></b></span>",
      ].join("");
      think.appendChild(indicator);
      list.appendChild(think);
    }

    // 保持用户滚动位置：本来就在底部则跟随新消息滚到底；往上翻了就原地恢复，别把「爬楼」拽回底部
    if (wasNearBottom) {
      list.scrollTop = list.scrollHeight;
    } else {
      list.scrollTop = prevScrollTop;
    }
    if (activeRoomView === "chat") lastSeenMessageId = latestMessageId(room);
    updateChatScrollButton();
  }

  // 每条消息的精确时间（本地时区，精确到秒）。跨天的消息补上日期，
  // 免得半夜跨局后分不清「23:58 发的」还是「今天 00:02 发的」。
  function formatMessageTime(at) {
    const value = Number(at) || 0;
    if (value <= 0) return "";
    const date = new Date(value * 1000);
    const now = new Date();
    const pad = (num) => String(num).padStart(2, "0");
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    const sameDay = date.getFullYear() === now.getFullYear()
      && date.getMonth() === now.getMonth()
      && date.getDate() === now.getDate();
    return sameDay
      ? clock
      : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
  }

  function messageTimeNode(at) {
    const text = formatMessageTime(at);
    if (!text) return null;
    const time = document.createElement("time");
    time.className = "message-time";
    time.dateTime = new Date(Number(at) * 1000).toISOString();
    time.textContent = text;
    return time;
  }

  function updateChatScrollButton() {
    const list = document.getElementById("messages");
    const button = document.getElementById("chatScrollBottom");
    if (!list || !button) return;
    const away = list.scrollHeight - list.scrollTop - list.clientHeight > 80;
    button.classList.toggle("is-visible", away);
  }

  // 海龟汤问答记录签名：内容没变化时跳过重建，避免每秒 replaceChildren 打断复制
  let lastSoupHistorySignature = "";

  // 主时间线只显示最近几条，其余进「查看全部」弹层（弹层里才滚动）
  const SOUP_HISTORY_PREVIEW = 5;
  const SOUP_COMPOSER_MODES = {
    question: {
      placeholder: "问一个是/否问题，例如：和灯塔有关吗？",
      send: "发送",
    },
    answer: {
      placeholder: "说出你推断的完整真相，提交会计入推理次数",
      send: "提交推理",
    },
  };
  let soupComposerMode = "question";
  let soupComposerBusy = false;

  function soupEmptyNode(game) {
    const empty = document.createElement("span");
    empty.className = "soup-empty";
    empty.textContent = game?.preparing
      ? "题目生成并校验后会显示在这里"
      : "还没有公开问答";
    return empty;
  }

  /** 座位的人名标签：有昵称就用「昵称 · 2 号」，没昵称退回「2 号」 */
  function soupSeatLabel(number) {
    const n = Number(number || 0);
    if (!n) return "玩家";
    const seat = (Array.isArray(room?.player_seats) ? room.player_seats : [])
      .find((s) => Number(s.number) === n);
    const name = String(seat?.display_name || "").trim();
    return name ? `${name} · ${n} 号` : `${n} 号`;
  }

  /**
   * 一条问答：左边是谁，右边说了什么。
   * 以前只有「1 号问题：…」，一屏十几条全靠数字认人；现在直接挂座位头像，
   * QQ 头像能拉到就用真的，拉不到退回首字；提示/花火自己问的用金色小人。
   */
  function soupEntryNode(entry) {
    const item = document.createElement("article");
    // 判定结果给个自己的颜色：是=绿、否=红、部分正确=橙、无关=灰、复合提问=蓝。
    // 提示已经是黄色、推理是红色，判定如果全用同一种绿，一眼看不出问的结果。
    // 只给「提问」上色：推理条目也带 verdict（答对=yes/未中=partial），
    // 加了类会把推理原本的红色盖掉。
    const verdict = entry.kind === "question"
      ? String(entry.verdict || "").trim()
      : "";
    item.className = [
      "soup-entry",
      entry.kind || "question",
      entry.pending ? "pending" : "",
      verdict ? `v-${verdict}` : "",
    ].filter(Boolean).join(" ");

    const avatar = document.createElement("span");
    avatar.className = "soup-entry-avatar";
    const number = Number(entry.player_number || 0);
    if (number > 0) {
      avatar.appendChild(ucSeatAvatarNode(number, "small"));
    } else {
      const bot = document.createElement("span");
      bot.className = "uc-avatar uc-avatar-small soup-avatar-bot";
      bot.textContent = entry.kind === "hint" ? "提" : "花";
      avatar.appendChild(bot);
    }

    const prompt = document.createElement("p");
    prompt.className = "prompt";
    let promptText;
    if (entry.kind === "reverse") {
      promptText = `${soupSeatLabel(entry.player_number)} 线索/回答：${entry.prompt || ""}`;
    } else if (entry.kind === "hint") {
      promptText = "玩家申请了提示";
    } else if (entry.kind === "answer") {
      promptText = `${soupSeatLabel(entry.player_number)}${entry.prompt || ""}`;
    } else {
      promptText = `${soupSeatLabel(entry.player_number)}提问：${entry.prompt || ""}`;
    }
    prompt.textContent = promptText;
    // 推理给个醒目徽章：和提问一样是「N 号 + 一句话」，不标出来很容易看混
    if (entry.kind === "answer") {
      const kindBadge = document.createElement("span");
      kindBadge.className = "soup-kind-badge soup-kind-answer";
      kindBadge.textContent = "推理";
      prompt.prepend(kindBadge, " ");
    }
    // 群里问的和网页问的混在一起时，得能分清来源，否则会以为是自己问过
    if (entry.source === "qq") {
      const badge = document.createElement("span");
      badge.className = "soup-qq-badge";
      badge.textContent = "QQ";
      prompt.append(" ", badge);
    }
    const response = document.createElement("p");
    response.className = "response";
    response.textContent = entry.kind === "reverse" && entry.pending
      ? sanitizeDisplayText(entry.response || "花火 推理中")
      : entry.kind === "reverse"
      ? `花火 ${entry.bot_action === "guess" ? "猜测" : "提问"}：${sanitizeDisplayText(entry.response || "")}`
      : sanitizeDisplayText(entry.response || "花火 判断中");

    const body = document.createElement("div");
    body.className = "soup-entry-body";
    body.append(prompt, response);
    item.append(avatar, body);
    return item;
  }

  function syncSoupHistoryHead(entries) {
    const button = document.getElementById("soupHistoryAll");
    if (!button) return;
    // 条数不够就没有「全部」可言，别在只有三条的时候也摆个按钮
    button.hidden = entries.length <= SOUP_HISTORY_PREVIEW;
    const total = document.getElementById("soupHistoryTotal");
    if (total) total.textContent = String(entries.length);
  }

  function renderSoupSheetBody(entries) {
    const list = document.getElementById("soupSheetList");
    if (!list) return;
    const prevScrollTop = list.scrollTop;
    list.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("span");
      empty.className = "soup-empty";
      empty.textContent = "还没有公开问答";
      list.appendChild(empty);
    } else {
      entries.forEach((entry) => list.appendChild(soupEntryNode(entry)));
    }
    list.scrollTop = prevScrollTop;
    const count = document.getElementById("soupSheetCount");
    if (count) count.textContent = `${entries.length} 条 · 最新的在下面`;
  }

  function soupEntries() {
    return Array.isArray(room?.game?.entries) ? room.game.entries : [];
  }

  function openSoupSheet() {
    const sheet = document.getElementById("soupHistorySheet");
    if (!sheet) return;
    const entries = soupEntries();
    renderSoupSheetBody(entries);
    sheet.hidden = false;
    document.body.classList.add("soup-sheet-open");
    // 打开就停在最新一条，翻旧账往上滑
    const list = document.getElementById("soupSheetList");
    if (list) list.scrollTop = list.scrollHeight;
    document.getElementById("soupSheetClose")?.focus();
  }

  function closeSoupSheet() {
    const sheet = document.getElementById("soupHistorySheet");
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    document.body.classList.remove("soup-sheet-open");
  }

  function soupPlayerHosted(game) {
    return game?.mode === "player_host" || room?.turtle_soup_mode === "player_host";
  }

  /** 输入条只在「我坐着 + 局在进行 + 不是我在出题」时出现 */
  function syncSoupComposer(game, playerHosted) {
    const form = document.getElementById("soupComposer");
    if (!form) return;
    const canUse = room?.game_type === "turtle_soup"
      && !!room.is_player
      && !playerHosted
      && room.status === "active"
      && game?.phase === "ready"
      && !game?.finished;
    form.hidden = !canUse;
    // 移动端默认隐藏按钮文字，判定中要把「判断中…」露出来
    const sendButton = document.getElementById("soupComposerSend");
    if (sendButton) sendButton.classList.toggle("is-busy", soupComposerBusy);
    if (!canUse) return;
    const answering = soupComposerMode === "answer";
    form.classList.toggle("is-answer", answering);
    form.querySelectorAll("[data-soup-mode]").forEach((btn) => {
      const active = btn.getAttribute("data-soup-mode") === soupComposerMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    const input = document.getElementById("soupComposerInput");
    if (input) {
      if (soupComposerBusy) {
        input.placeholder = "花火判断中，稍等…";
      } else if (!input.value.trim()) {
        input.placeholder = SOUP_COMPOSER_MODES[soupComposerMode].placeholder;
      }
    }
    const sendText = document.getElementById("soupComposerSendText");
    if (sendText) {
      sendText.textContent = soupComposerBusy
        ? "判断中…"
        : SOUP_COMPOSER_MODES[soupComposerMode].send;
    }
  }

  async function submitSoupComposer(event) {
    event.preventDefault();
    if (soupComposerBusy || !room) return;
    const input = document.getElementById("soupComposerInput");
    const text = String(input?.value || "").trim();
    if (!text) return;
    const mode = soupComposerMode;
    // 推理提交会直接拿去判对错，太短的基本是误触；提问则不限（一问一句很正常）
    if (mode === "answer" && text.length < 6) {
      showToast("推理请写完整一些，一句话说不清汤底");
      return;
    }
    soupComposerBusy = true;
    const send = document.getElementById("soupComposerSend");
    if (send) send.disabled = true;
    // 提交后立刻清空输入框并给出「判断中」反馈：用户可以接着输入下一句，
    // 不用等判定返回；按钮变「判断中…」，输入框占位符提示在等 LLM。
    if (input) input.value = "";
    render();
    // 排队可能要好一会儿：12 秒还没回来就先说一声，别让玩家以为卡死了。
    const queueHint = window.setTimeout(() => {
      showToast("前面还有人在问，花火正在排队，这条一定会判，请稍等一下");
    }, 12000);
    try {
      // 判定可能要排队（上一条还在判），服务端会一直排到轮上为止
      const data = await request(
        "POST",
        mode === "answer" ? "soup/answer" : "soup/question",
        { visitor_token: visitorToken, text },
        SOUP_JUDGE_TIMEOUT_MS,
      );
      if (data?.room) setRoom(data.room);
      const reply = String(data?.reply || "").trim();
      if (data?.limited && reply) showToast(reply);
      else if (mode === "answer" && data?.solved) showToast("汤底解开了");
    } catch (error) {
      // 提交前就清空了输入框，失败/超时要把原文还回去，别让用户重打一整段推理
      if (input && !input.value.trim()) input.value = text;
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "提交失败");
    } finally {
      window.clearTimeout(queueHint);
      soupComposerBusy = false;
      if (send) send.disabled = false;
      render();
    }
  }

  function renderTurtleSoup() {
    if (room?.game_type !== "turtle_soup") return;
    const game = room.game;
    const puzzle = game?.puzzle;
    const playerHosted = game?.mode === "player_host" || room.turtle_soup_mode === "player_host";
    document.getElementById("soupTitle").textContent = playerHosted
      ? "玩家出题 · 花火 猜"
      : sanitizeDisplayText(puzzle?.title || "正在准备题目");
    document.getElementById("soupSurface").textContent = playerHosted
      ? "玩家轮流提供公开线索或回答 花火 的问题；花火 不会提前看到隐藏汤底。"
      : sanitizeDisplayText(puzzle?.surface || (game?.failure_reason ? "花火 正在重新整理题目。" : "花火 正在构思一道新的海龟汤。"));
    // 题目出处：让玩家知道这道题是内置的、谁投的，还是现场编的
    const soupSource = document.getElementById("soupSource");
    if (soupSource) {
      const origin = String(game?.puzzle_source_label || "").trim();
      soupSource.textContent = origin
        ? `题目来源：${origin}`
        : (game?.phase === "preparing" ? "题目正在生成…" : "题目来源：—");
    }
    document.getElementById("soupContentLevel").textContent = {
      all_ages: "全年龄", normal: "普通", unrestricted: "不限制",
    }[puzzle?.content_level || game?.content_level] || "普通";
    document.getElementById("soupQuestionCount").textContent = game?.question_count ?? 0;
    document.getElementById("soupHintCount").textContent = playerHosted
      ? `${room.player_numbers?.length || 0} 人`
      : `${game?.hints_used ?? 0} / ${game?.hint_limit ?? 0}`;
    const hintButton = document.getElementById("soupHintButton");
    const hintLabel = document.getElementById("soupHintLabel");
    if (playerHosted) {
      hintButton.hidden = true;
    } else {
      hintButton.hidden = false;
      // 提示次数是本局总量（不是每人一份）：不同玩家申请到的一定不是同一条
      const hintLeft = Math.max(0, game?.hint_left ?? 0);
      const canHint = room.is_player && room.status === "active"
        && game?.phase === "ready" && !game?.processing && hintLeft > 0;
      hintButton.disabled = !canHint;
      hintLabel.textContent = hintLeft > 0
        ? `获取提示（本局剩 ${hintLeft} 次）`
        : "提示已用完";
    }
    // 推理额度两种出题模式都生效：花火出题走模型判定，玩家出题由出题人裁决，
    // 都是「猜够次数就收题」。
    const soupAnswerLimit = Number(room.soup_answer_limit || 0);
    document.getElementById("soupAnswerCount").textContent = soupAnswerLimit > 0
      ? `${game?.answer_attempts ?? 0} / ${soupAnswerLimit}`
      : (game?.answer_attempts ?? 0);
    document.getElementById("soupFactCount").textContent = playerHosted
      ? game?.turn_count ?? 0
      : `${game?.discovered_fact_count ?? 0} / ${game?.key_fact_count ?? 0}`;
    const progressLabels = document.querySelectorAll(".soup-progress dt");
    if (progressLabels.length === 4) {
      progressLabels[0].textContent = playerHosted ? "花火 提问" : "提问";
      progressLabels[1].textContent = playerHosted ? "参与玩家" : "提示";
      progressLabels[2].textContent = playerHosted ? "花火 猜测" : "答案尝试";
      progressLabels[3].textContent = playerHosted ? "公开回合" : "关键事实";
    }

    // 难度：四个档位都会改变提问/提示/推理次数与猜中条件，坐下的人可随时切
    const soupDifficultyRow = document.getElementById("soupDifficultyRow");
    const soupDifficultyPicker = document.getElementById("soupDifficultyPicker");
    const soupDifficultyHint = document.getElementById("soupDifficultyHint");
    if (soupDifficultyRow && soupDifficultyPicker) {
      soupDifficultyRow.hidden = !room.is_player;
      // 对局中不许改难度：中途换档等于给先问的人换了一套规则
      const difficultyLocked = ["active", "paused"].includes(String(room.status || ""));
      soupDifficultyPicker
        .querySelectorAll("[data-soup-difficulty]")
        .forEach((btn) => {
          const value = btn.getAttribute("data-soup-difficulty");
          const active = value === room.difficulty;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
          btn.disabled = busy || difficultyLocked;
        });
      if (soupDifficultyHint) {
        const solve = (SOUP_DIFFICULTY_TEXT[room.difficulty] || SOUP_DIFFICULTY_TEXT.normal).solve;
        // 提示数要对齐「上面那个计数」：档位说 15 条，但题库只写了 3 条时，
        // 实际可用就是 3 条。这里用对局的 hint_limit，避免同屏出现「提示 15」和「0 / 3」。
        const hintText = Number.isFinite(Number(game?.hint_limit))
          ? Number(game.hint_limit)
          : Number(room.soup_hint_limit ?? 0);
        soupDifficultyHint.textContent = [
          `提问 ${room.soup_question_limit || "不限"}`,
          `提示 ${hintText || "不限"}`,
          `推理 ${room.soup_answer_limit || "不限"}`,
          solve,
          difficultyLocked ? "本局进行中，结束后可调" : "",
        ].filter(Boolean).join(" · ");
      }
    }

    const turn = document.getElementById("soupTurn");
    const remaining = room.turn_deadline
      ? Math.max(0, Math.ceil(room.turn_deadline - Number(room.server_time || 0)))
      : 0;
    const currentPlayerLabel = room.current_player_name
      ? `${room.current_player_name}（${room.current_player_number}号）`
      : (room.current_player_number ? `${room.current_player_number}号` : "未知玩家");
    // 进度尾巴：网页这边和群里看到的是同一组数字（后端 _soup_progress 算的）
    const soupLimit = Number(room.soup_question_limit || 0);
    const soupAsked = Number(game?.question_count || 0);
    const soupAskedLabel = soupLimit > 0
      ? `已问 ${soupAsked}/${soupLimit}`
      : (soupAsked ? `已问 ${soupAsked} 次` : "");
    turn.textContent = room.soup_free_questioning
      ? ["自由提问 · 玩家席谁都可以问，不用等轮次", soupAskedLabel].filter(Boolean).join(" · ")
      : room.current_player_number
      ? `当前轮到 ${currentPlayerLabel}${remaining ? ` · 剩余 ${remaining} 秒` : ""}${room.is_current_player ? " · 轮到你" : ""}${soupAskedLabel ? ` · ${soupAskedLabel}` : ""}`
      : "等待玩家加入";

    const history = document.getElementById("soupHistory");
    const entries = Array.isArray(game?.entries) ? game.entries : [];
    const sig = JSON.stringify({
      p: game?.preparing ? 1 : 0,
      e: entries.map((entry) => [
        entry.kind ?? "",
        entry.pending ? 1 : 0,
        entry.player_number ?? "",
        entry.bot_action ?? "",
        entry.source ?? "",
        entry.verdict ?? "",
        entry.prompt ?? "",
        entry.response ?? "",
      ]),
    });
    if (sig !== lastSoupHistorySignature) {
      lastSoupHistorySignature = sig;
      const soupPrevScrollTop = history.scrollTop;
      const soupWasNearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 48;
      history.replaceChildren();
      if (!entries.length) {
        history.appendChild(soupEmptyNode(game));
      } else {
        // 默认只留最近几条：以前几十条全塞进来，容器钉死 330px，四五条就开始内部滚动，
        // 想翻旧账只能在这条窄缝里慢慢滑。现在主时间线只看最新，翻旧账走「查看全部」。
        entries.slice(-SOUP_HISTORY_PREVIEW).forEach((entry) => {
          history.appendChild(soupEntryNode(entry));
        });
        // 和聊天窗一致：在底部才跟随滚到底，上滑翻历史则原地恢复，别把「爬楼」拽回底部
        if (history.scrollHeight > history.clientHeight + 4 && soupWasNearBottom) {
          history.scrollTop = history.scrollHeight;
        } else {
          history.scrollTop = soupPrevScrollTop;
        }
      }
      syncSoupHistoryHead(entries);
      // 抽屉关着就不用维护里面那几十条 DOM，打开时 openSoupSheet 会现渲染
      if (document.getElementById("soupHistorySheet")?.hidden === false) {
        renderSoupSheetBody(entries);
      }
    }
    syncSoupComposer(game, playerHosted);

    // 揭晓汤底：不是投降，是「这题到此为止」；多人房需要过半玩家同意
    const revealButton = document.getElementById("soupRevealButton");
    const revealLabel = document.getElementById("soupRevealLabel");
    const reveal = game?.reveal || {};
    const revealVotes = Number(reveal.votes || 0);
    const revealRequired = Number(reveal.required || 0);
    const canReveal = !playerHosted
      && room.is_player
      && room.status === "active"
      && game?.phase === "ready"
      && !game?.processing
      && (!revealRequired || revealVotes < revealRequired);
    if (revealButton) {
      revealButton.hidden = playerHosted || !room.is_player;
      revealButton.disabled = !canReveal;
      if (revealLabel) {
        revealLabel.textContent = reveal?.requested
          ? `同意揭晓（${revealVotes}/${revealRequired || 1}）`
          : "揭晓汤底";
      }
      if (revealButton) {
        revealButton.title = reveal?.requested
          ? "已经发起表决：再点一下表示你同意。表决期间照常提问，不消耗回合。"
          : "多人局需要过半玩家同意才揭晓；发起后你仍然可以继续提问。";
      }
    }

    const solution = document.getElementById("soupSolution");
    solution.hidden = playerHosted || !puzzle?.solution;
    document.getElementById("soupSolutionText").textContent = sanitizeDisplayText(puzzle?.solution || "");

    renderSoupHost(game);
    renderSoupResult(game);
  }

  // 设置骰子的点数（1-6）或回到「尚未掷骰」的 waiting 态
  function applyDiceValue(cube, value) {
    const v = Number(value) || 0;
    for (let i = 1; i <= 6; i += 1) cube.classList.remove(`value-${i}`);
    cube.classList.remove("waiting");
    if (v >= 1 && v <= 6) {
      cube.classList.add(`value-${v}`);
      cube.setAttribute("aria-label", `骰子点数 ${v}`);
    } else {
      cube.classList.add("waiting");
      cube.setAttribute("aria-label", "尚未掷骰");
    }
  }

  // 收手存分时：分数放大高亮 + 一个「+N」浮动标签，让加分更明显
  function flashDiceScore(el, delta) {
    if (!el || !(delta > 0)) return;
    el.classList.remove("score-pop");
    void el.offsetWidth; // 强制重排，确保动画能重播
    el.classList.add("score-pop");
    const bump = document.createElement("span");
    bump.className = "score-bump";
    bump.textContent = `+${delta}`;
    el.appendChild(bump);
    window.setTimeout(() => bump.remove(), 1400);
  }

  // 掷骰：先快速轮换随机点数模拟滚动，约 630ms 后定格到最终点数
  function animateDiceRoll(cube, finalValue) {
    if (diceSpinTimer) {
      window.clearInterval(diceSpinTimer);
      diceSpinTimer = null;
    }
    cube.classList.add("is-spinning");
    const values = [1, 2, 3, 4, 5, 6];
    let tick = 0;
    diceSpinTimer = window.setInterval(() => {
      tick += 1;
      const randomValue = values[Math.floor(Math.random() * values.length)];
      applyDiceValue(cube, randomValue);
      if (tick >= 7) {
        window.clearInterval(diceSpinTimer);
        diceSpinTimer = null;
        applyDiceValue(cube, Number(finalValue) || 0);
        cube.classList.remove("is-spinning");
      }
    }, 90);
  }

  function renderPigDice() {
    if (room?.game_type !== "pig_dice") return;
    const game = room.game;
    if (!game) renderedDiceSequence = 0;
    document.getElementById("diceTarget").textContent = game?.target_score ?? 50;
    const humanEl = document.getElementById("diceHumanScore");
    const botEl = document.getElementById("diceBotScore");
    const hs = game?.human_score ?? 0;
    const bs = game?.bot_score ?? 0;
    // 只在分数变化时更新文本 + 触发动效；其余帧不碰 textContent，
    // 否则会把正在往上飘的「+N」标签一并清掉（导致动效时有时无）
    if (game) {
      if (dicePrevHumanScore === null) {
        humanEl.textContent = hs;
      } else if (hs !== dicePrevHumanScore) {
        humanEl.textContent = hs;
        if (hs > dicePrevHumanScore) flashDiceScore(humanEl, hs - dicePrevHumanScore);
      }
      if (dicePrevBotScore === null) {
        botEl.textContent = bs;
      } else if (bs !== dicePrevBotScore) {
        botEl.textContent = bs;
        if (bs > dicePrevBotScore) flashDiceScore(botEl, bs - dicePrevBotScore);
      }
    } else {
      humanEl.textContent = 0;
      botEl.textContent = 0;
    }
    dicePrevHumanScore = game ? hs : null;
    dicePrevBotScore = game ? bs : null;
    document.getElementById("diceTurnTotal").textContent = game?.turn_total ?? 0;
    document.getElementById("diceRisk").textContent = `花火 风格：${{
      cautious: "稳健", balanced: "均衡", bold: "大胆",
    }[game?.risk_style] || "均衡"}`;

    const cube = document.getElementById("diceCube");
    const value = Number(game?.last_roll || 0);
    const seq = game?.action_count || 0;
    const lastAction = (Array.isArray(game?.history) && game.history.length)
      ? game.history[game.history.length - 1].action
      : null;

    // 新对局（action_count 重新从 0 计）时清掉残留的滚动动画
    if (game && seq < renderedDiceSequence) {
      renderedDiceSequence = 0;
      if (diceSpinTimer) {
        window.clearInterval(diceSpinTimer);
        diceSpinTimer = null;
      }
      cube.classList.remove("is-spinning");
    }

    if (diceSpinTimer) {
      // 滚动动画进行中，交给 setInterval 控制，本帧不覆盖点数
    } else if (seq !== renderedDiceSequence) {
      renderedDiceSequence = seq;
      if (lastAction === "roll" && value) {
        animateDiceRoll(cube, value);
      } else {
        applyDiceValue(cube, value);
      }
    } else if (renderedDiceSequence === 0) {
      applyDiceValue(cube, value);
    }

    const status = document.getElementById("diceStatus");
    if (!game) status.textContent = "等待开局";
    else if (game.finished) status.textContent = game.winner === "human" ? "玩家获胜" : "花火 获胜";
    else if (room.status === "paused") status.textContent = "对局已暂停";
    else status.textContent = game.turn === "human" ? "轮到玩家" : "花火 正在掷骰";

    const history = document.getElementById("diceHistory");
    history.replaceChildren();
    const entries = Array.isArray(game?.history) ? game.history.slice(-10).reverse() : [];
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "dice-empty";
      empty.textContent = "开局后，每次掷骰和存分都会记录在这里。";
      history.appendChild(empty);
    } else {
      entries.forEach((entry) => {
        const item = document.createElement("div");
        item.className = `dice-event ${entry.actor || "human"} ${entry.action || "roll"}`;
        const actor = entry.actor === "human" ? "玩家" : "花火";
        let text = `${actor} 掷出 ${entry.value}`;
        if (entry.action === "bust") text = `${actor} 掷出 1，损失 ${entry.lost || 0} 分`;
        if (entry.action === "hold") text = `${actor} 收手，存下 ${entry.banked || 0} 分`;
        if (entry.action === "win") text = `${actor} 存下 ${entry.banked || 0} 分并获胜`;
        if (entry.action === "resign") text = "玩家投降，本局结束";
        item.textContent = text;
        history.appendChild(item);
      });
    }

    const canAct = Boolean(
      room.is_player && room.status === "active" && game && !game.finished
      && game.turn === "human" && !busy
    );
    document.getElementById("diceRollAction").disabled = !canAct;
    document.getElementById("diceHoldAction").disabled = !canAct || !(game?.turn_total > 0);
  }

  function blackjackCardNode(card, hidden = false) {
    const node = document.createElement("span");
    const red = card && (card.suit === "♥" || card.suit === "♦");
    node.className = `playing-card ${hidden ? "face-down" : ""} ${red ? "red" : ""}`;
    if (hidden || !card) {
      node.textContent = "?";
      node.setAttribute("aria-label", "庄家暗牌");
      return node;
    }
    node.setAttribute("aria-label", `${card.rank}${card.suit}`);
    const rank = document.createElement("strong");
    rank.textContent = card.rank;
    const suit = document.createElement("span");
    suit.textContent = card.suit;
    node.append(rank, suit);
    return node;
  }

  function renderBlackjack() {
    if (room?.game_type !== "blackjack") return;
    const game = room.game || {};
    document.getElementById("blackjackDifficulty").textContent = difficultyLabel(room.difficulty);

    const dealerArr = Array.isArray(game.dealer_cards) ? game.dealer_cards : [];
    // 新对局检测：上一帧已结算、这一帧未结算（再来一局），或庄家牌数回退（重新发牌）
    const newRound = (bjPrevFinished === true && game.finished !== true)
      || (bjPrevDealerCount >= 0 && dealerArr.length < bjPrevDealerCount);
    if (newRound) {
      bjPrevDealerCount = -1;
      bjPrevHandCounts.clear();
    }
    bjPrevFinished = game.finished ? true : false;

    const dealerCards = document.getElementById("blackjackDealerCards");
    dealerCards.replaceChildren();
    dealerArr.forEach((card, idx) => {
      const node = blackjackCardNode(card);
      if (idx >= (bjPrevDealerCount < 0 ? 0 : bjPrevDealerCount)) {
        node.classList.add("deal-in");
      }
      dealerCards.appendChild(node);
    });
    if (game.dealer_hidden) dealerCards.appendChild(blackjackCardNode(null, true));
    bjPrevDealerCount = dealerArr.length;
    document.getElementById("blackjackDealerTotal").textContent = game.dealer_hidden
      ? "?"
      : String(game.dealer_total ?? "?");
    if (game.dealer_blackjack) {
      document.getElementById("blackjackDealerTotal").textContent += " · 21点";
    }

    const resultLabels = { blackjack_win: "21点获胜", win: "赢", push: "平", loss: "输" };
    const statusLabels = {
      playing: "进行中", stand: "停牌", bust: "爆牌", blackjack: "21点", surrendered: "已投降",
    };
    const hands = document.getElementById("blackjackHands");
    hands.replaceChildren();
    Object.values(game.hands || {})
      .sort((left, right) => Number(left.number) - Number(right.number))
      .forEach((hand) => {
        const number = String(hand.number);
        const own = Boolean(hand.uid)
          ? hand.uid === room.visitor_uid
          : number === String(room.visitor_number);
        const current = room.is_current_player && number === String(room.current_player_number);
        const item = document.createElement("article");
        item.className = `blackjack-hand ${hand.status || "playing"} ${own ? "own" : ""} ${current ? "current" : ""}`;
        const header = document.createElement("header");
        const title = document.createElement("strong");
        const label = (room.player_labels || []).find((entry) => entry.includes(`${number}号`)) || `${number}号`;
        title.textContent = own ? `${label}（你）` : label;
        const badge = document.createElement("span");
        badge.className = `hand-status ${hand.status || "playing"}`;
        badge.textContent = statusLabels[hand.status] || "进行中";
        header.append(title, badge);
        const cards = document.createElement("div");
        cards.className = "playing-cards";
        const handKey = hand.uid || String(hand.number);
        const handCards = Array.isArray(hand.cards) ? hand.cards : [];
        const prevCount = bjPrevHandCounts.get(handKey) || 0;
        handCards.forEach((card, idx) => {
          const node = blackjackCardNode(card);
          if (idx >= prevCount) node.classList.add("deal-in");
          cards.appendChild(node);
        });
        bjPrevHandCounts.set(handKey, handCards.length);
        const footer = document.createElement("footer");
        const total = document.createElement("strong");
        // 摊牌前别人的手牌只给状态，没有牌面与点数（服务端也不下发）
        total.textContent = typeof hand.value === "number" ? `${hand.value} 点` : "暗牌";
        const result = document.createElement("span");
        result.className = `hand-result ${hand.result || "none"}`;
        result.textContent = resultLabels[hand.result] || "";
        footer.append(total, result);
        item.append(header, cards, footer);
        hands.appendChild(item);
      });

    const turn = document.getElementById("blackjackTurn");
    const remaining = room.turn_deadline
      ? Math.max(0, Math.ceil(room.turn_deadline - Number(room.server_time || 0)))
      : 0;
    if (game.finished) {
      turn.textContent = "本局已经结算";
    } else if (game.phase === "dealer_turn") {
      turn.textContent = "庄家已经开牌，正在按规则补牌";
    } else {
      const currentLabel = room.current_player_name
        ? `${room.current_player_name}（${room.current_player_number}号）`
        : `${room.current_player_number || "?"}号`;
      turn.textContent = room.is_current_player
        ? `轮到你：要牌还是停牌${remaining ? ` · 剩余 ${remaining} 秒` : ""}`
        : `轮到 ${currentLabel}${remaining ? ` · 剩余 ${remaining} 秒` : ""}`;
    }

    const history = document.getElementById("blackjackHistory");
    history.replaceChildren();
    const events = Array.isArray(game.history) ? game.history.slice(-12).reverse() : [];
    if (!events.length) {
      const empty = document.createElement("p");
      empty.className = "blackjack-empty";
      empty.textContent = "发牌后，要牌、停牌和庄家补牌都会记录在这里。";
      history.appendChild(empty);
    } else {
      events.forEach((entry) => {
        const item = document.createElement("div");
        item.className = `blackjack-event ${entry.action || ""}`;
        let text;
        if (entry.action === "hit") {
          text = `${entry.number} 号要牌 ${entry.card?.rank || ""}${entry.card?.suit || ""}，${entry.value} 点`;
        } else if (entry.action === "stand") {
          text = `${entry.number} 号停牌，${entry.value} 点`;
        } else if (entry.action === "surrender") {
          text = `${entry.number} 号投降`;
        } else if (entry.action === "dealer_hit") {
          text = `庄家补牌 ${entry.card?.rank || ""}${entry.card?.suit || ""}，${entry.dealer_total} 点`;
        } else if (entry.action === "settle") {
          text = `本局结算，庄家 ${entry.dealer_total} 点`;
        } else {
          text = "牌局进展";
        }
        item.textContent = text;
        history.appendChild(item);
      });
    }

    const hand = Object.values(game.hands || {}).find((entry) =>
      entry.uid
        ? entry.uid === room.visitor_uid
        : String(entry.number) === String(room.visitor_number)
    );
    const canAct = Boolean(
      room.is_current_player
      && room.is_player
      && room.status === "active"
      && game.phase === "player_turns"
      && !game.finished
      && hand?.status === "playing"
      && !busy
    );
    document.getElementById("blackjackHitAction").disabled = !canAct;
    document.getElementById("blackjackStandAction").disabled = !canAct;

    // 结算横幅：针对「自己」的手牌结果，结算时在牌桌顶部醒目提示输赢
    const banner = document.getElementById("blackjackResultBanner");
    if (banner) {
      const ownResult = hand?.result || "";
      if (game.finished && ownResult) {
        const isWin = ownResult === "win" || ownResult === "blackjack_win";
        const isPush = ownResult === "push";
        const text = isWin ? "你赢了！" : isPush ? "平局" : "你输了";
        banner.hidden = false;
        banner.className = `blackjack-result-banner ${ownResult}`;
        banner.textContent = text;
      } else {
        banner.hidden = true;
      }
    }
  }

  async function blackjackAction(action) {
    if (busy) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "blackjack/action", {
        visitor_token: visitorToken,
        action,
      });
      setRoom(data.room);
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法完成操作");
    } finally {
      busy = false;
      render();
    }
  }

  function syncDrawState() {
    if (room?.game_type !== "draw_guess") return;
    const serverGame = room.game || {};
    if (
      !activeDrawStroke
      && !drawSyncBusy
      && !drawDirty
      && Number(serverGame.revision ?? -1) >= drawRevision
    ) {
      drawStrokes = Array.isArray(serverGame.strokes) ? serverGame.strokes : [];
      drawRevision = Number(serverGame.revision ?? 0);
    }
  }

  function ucCampText(camp) {
    return { civilian: "平民", undercover: "卧底", whiteboard: "白板" }[camp] || camp || "未公布";
  }
  function ucPlayerLabel(player) {
    const base = `${player.player_number}号${player.display_name ? " · " + player.display_name : ""}`;
    if (player.camp && room?.status === "finished") {
      return `${base}（${ucCampText(player.camp)}）`;
    }
    return base;
  }

  function renderUndercover() {
    if (!room || room.game_type !== "undercover") return;
    const snap = room.game || {};
    const stage = document.getElementById("undercoverStage");
    if (stage.hidden) return;

    // 新一局开始（game_uid 变化）：重置“上一帧”状态，保证淘汰动画、发言提示按新对局重新触发
    if (snap.game_uid && ucLastGameUid !== snap.game_uid) {
      ucLastGameUid = snap.game_uid;
      ucShownOutSet.clear();
      ucVoteRevealSet.clear();
      ucVoteBannerDone.clear();
      ucPrevMyTurn = false;
      ucTurnBannerDone.clear();
      ucLastRoundCount = 0;
      ucPrevMyOut = false;
      for (const k of Object.keys(ucRevealNodeCache)) delete ucRevealNodeCache[k];
      for (const k of Object.keys(ucSpeechTyping)) delete ucSpeechTyping[k];
      window.clearTimeout(ucVoteFlipTimeout);
      ucVoteFlipTimeout = null;
    }

    // 1. 顶部 round label + 阵营统计
    const roundNumber = Number(snap.current_round_number || 0);
    const phaseText = {
      idle: "等待玩家入座",
      preparing: "发词准备",
      speech: "发言轮",
      pk: "PK 子轮",
      voting: "投票轮",
      finished: "本局结束",
    }[snap.phase] || snap.phase || "等待开始";
    document.getElementById("ucRoundLabel").textContent = roundNumber
      ? `第 ${roundNumber} 轮 · ${phaseText}`
      : `${phaseText}`;

    const campCounts = snap.camp_info?.counts_live || snap.camp_info?.counts_all || {};
    const campUl = document.getElementById("ucCampCounts");
    campUl.innerHTML = "";
    const campOrder = ["civilian", "undercover", "whiteboard"];
    campOrder.forEach((camp) => {
      const total = Number(snap.camp_info?.counts_all?.[camp] || 0);
      const live = Number(campCounts[camp] || 0);
      // 白板即使未配置也始终展示（0/0）
      const li = document.createElement("li");
      li.className = `uc-camp-${camp}`;
      li.innerHTML = `<span>${ucCampText(camp)}</span><strong>${live}/${total}</strong>`;
      campUl.appendChild(li);
    });

    // 1b. 房主阵营自定义面板 + 手动添AI按钮
    const hostCard = document.getElementById("ucHostCampCard");
    if (hostCard) {
      const waiting = ["waiting", "setup"].includes(room.status || "");
      const canCustomize = !!room.undercover_allow_host_customize_camp_scales;
      const seats = Array.isArray(room.player_seats) ? room.player_seats : [];
      // 房主定义：第一个绑定QQ身份的真人玩家；admin_room 直接取第一个非AI入座者作为管理权限
      let hostSeat = null;
      if (!!room.admin_room) {
        hostSeat = seats.find((s) => !s.is_ai) || seats[0] || null;
      } else {
        hostSeat = seats.find((s) => !s.is_ai && !!s.identity_confirmed) || null;
      }
      const amHost = !!hostSeat && isMySeat(hostSeat);
      hostCard.hidden = !(waiting && (canCustomize || !!room.admin_room) && amHost);
      if (!hostCard.hidden) {
        const hostHint = document.getElementById("ucHostCampHint");
        const civ = document.getElementById("ucHostCivInput");
        const uc = document.getElementById("ucHostUcInput");
        const wb = document.getElementById("ucHostWbInput");
        const save = document.getElementById("ucHostCampSave");
        const addAi = document.getElementById("ucHostAddAi");
        const removeAi = document.getElementById("ucHostRemoveAi");
        const seatCount = document.getElementById("ucHostSeatCount");
        const defaultScales = (room.undercover_host_camp_scales || "4 1 0")
          .split(/[\s:：,，]+/).map((x) => Number(x) || 0);
        if (defaultScales.length < 3) defaultScales.push(0, 0, 0);
        // 只在「房主已保存的比例」发生变化时才回填输入框；否则不做任何覆盖。
        // 这样玩家在中途编辑（哪怕已失焦还没点保存）时，数字不会因每次轮询被重置回默认。
        const scalesKey = String(room.undercover_host_camp_scales || "4 1 0").trim();
        if (ucLastHostScalesKey !== scalesKey) {
          ucLastHostScalesKey = scalesKey;
          civ.value = String(defaultScales[0] || 4);
          uc.value = String(defaultScales[1] || 1);
          wb.value = String(defaultScales[2] || 0);
        }
        if (hostHint) hostHint.textContent = `当前比例：${civ.value} 民 ${uc.value} 卧 ${wb.value} 白（按实际人数按比例折算）`;
        const capacity = playerCapacity(room, 0);
        const current = seats.length;
        if (seatCount) seatCount.textContent = capacity > 0
          ? `当前 ${current}/${capacity} 人 · 至少 ${Number(room.undercover_min_players || 2)} 人开局`
          : `当前 ${current} 人 · 至少 ${Number(room.undercover_min_players || 2)} 人开局`;
        // —— 房主「告知身份」开关：本局生效，开局前可随时更改
        const revealCheck = document.getElementById("ucHostRevealCheck");
        const revealHint = document.getElementById("ucHostRevealHint");
        if (revealCheck) {
          const revealOn = room.undercover_reveal_identity !== false;
          if (document.activeElement !== revealCheck) revealCheck.checked = revealOn;
          if (revealHint) revealHint.textContent = revealOn
            ? "开启：发放身份 + 词条；关闭：只发词条、不告知平民/卧底身份（白板不受影响）"
            : "当前已关闭：开场只发放词条，不告知平民/卧底身份（白板不受影响）。";
          if (!revealCheck.dataset.bound) {
            revealCheck.dataset.bound = "1";
            revealCheck.addEventListener("change", async () => {
              if (!accessToken || !visitorToken) {
                showToast("请先进入玩家席");
                revealCheck.checked = !revealCheck.checked;
                return;
              }
              const next = revealCheck.checked;
              try {
                revealCheck.disabled = true;
                const res = await request(
                  "POST",
                  "undercover/reveal",
                  { visitor_token: visitorToken, reveal_identity: next }
                );
                if (res?.room) {
                  setRoom(res.room);
                  render();
                  showToast(next ? "已开启「告知身份」：开场发放身份 + 词条" : "已关闭「告知身份」：开场只发放词条");
                } else if (res?.error) {
                  showToast(res.error);
                  revealCheck.checked = !next;
                }
              } catch (err) {
                showToast(err?.message || "设置失败");
                revealCheck.checked = !next;
              } finally {
                revealCheck.disabled = false;
              }
            });
          }
        }
        // —— 保存房间设置
        if (save && !save.dataset.bound) {
          save.dataset.bound = "1";
          save.addEventListener("click", async () => {
            const civN = Math.max(1, Math.min(20, Number(civ.value) || 1));
            const ucN = Math.max(1, Math.min(10, Number(uc.value) || 1));
            const wbN = Math.max(0, Math.min(5, Number(wb.value) || 0));
            if (!accessToken || !visitorToken) {
              showToast("请先进入玩家席");
              return;
            }
            try {
              save.disabled = true;
              const res = await request(
                "POST",
                "undercover/camp_scales",
                { visitor_token: visitorToken, camp_scales: `${civN} ${ucN} ${wbN}` }
              );
              if (res?.camp_scales && res?.room) {
                setRoom(res.room);
                render();
                showToast(`已保存房间设置：${res.camp_scales.raw}`);
              } else if (res?.error) {
                showToast(res.error);
              } else {
                showToast("保存失败");
              }
            } catch (err) {
              showToast(err?.message || "保存失败");
            } finally {
              save.disabled = false;
            }
          });
        }
        // —— 添加一位 AI 玩家
        if (addAi && !addAi.dataset.bound) {
          addAi.dataset.bound = "1";
          addAi.addEventListener("click", async () => {
            if (!accessToken || !visitorToken) {
              showToast("请先进入玩家席");
              return;
            }
            try {
              addAi.disabled = true;
              const res = await request(
                "POST",
                "undercover/add_ai",
                { visitor_token: visitorToken }
              );
              if (res?.room) {
                setRoom(res.room);
                render();
                showToast(res?.display_name
                  ? `已加入 ${res.display_name}（现在 ${res.live_count || current + 1} 人）`
                  : "已添加 AI 玩家");
              } else if (res?.error) {
                showToast(res.error);
              } else {
                showToast("添加失败");
              }
            } catch (err) {
              showToast(err?.message || "添加失败");
            } finally {
              addAi.disabled = false;
            }
          });
        }
        // —— 移除一位 AI 玩家（房主可随时增减补位人数）
        if (removeAi && !removeAi.dataset.bound) {
          removeAi.dataset.bound = "1";
          removeAi.addEventListener("click", async () => {
            if (!accessToken || !visitorToken) {
              showToast("请先进入玩家席");
              return;
            }
            try {
              removeAi.disabled = true;
              const res = await request(
                "POST",
                "undercover/remove_ai",
                { visitor_token: visitorToken }
              );
              if (res?.room) {
                setRoom(res.room);
                render();
                showToast(res?.removed
                  ? `已移除 ${res.display_name || `${res.number}号`}（现在 ${res.live_count || 0} 人）`
                  : "已移除 AI 玩家");
              } else if (res?.error) {
                showToast(res.error);
              } else {
                showToast("移除失败");
              }
            } catch (err) {
              showToast(err?.message || "移除失败");
            } finally {
              removeAi.disabled = false;
            }
          });
        }
      }
    }

    // 2. 玩家卡片网格
    const grid = document.getElementById("ucPlayersGrid");
    grid.innerHTML = "";
    const players = snap.players_public || [];
    const expectedSpeaker = snap.expected_speaker_number;
    const voterNumber = snap.voter_player_number;
    // 座位准备状态（按座位号映射，集结阶段展示）
    const seatReadyMap = new Map(
      (Array.isArray(room.player_seats) ? room.player_seats : []).map((s) => [
        Number(s.number),
        !!s.ready,
      ])
    );
    const inAssembly = room.status === "setup" && (!snap.phase || snap.phase === "idle");
    players.forEach((p) => {
      const card = document.createElement("article");
      card.className = "uc-player-card";
      if (p.is_out) card.classList.add("is-out");
      if (expectedSpeaker === p.player_number && !p.is_out) card.classList.add("is-speaking");
      if (snap.phase === "voting" && voterNumber && p.player_number !== voterNumber && !p.is_out) {
        card.classList.add("can-vote-target");
      }
      // 是否本轮被投最高（平票）
      if ((snap.last_pk_targets || []).includes(p.player_number)) {
        card.classList.add("is-pk");
      }
      // 刚被淘汰的玩家卡片：播放叉掉动画（仅对局进行中、且该玩家头一次以出局状态出现，保证只播一次）
      if (p.is_out && room.status === "active" && !ucShownOutSet.has(p.player_number)) {
        card.classList.add("is-just-out");
        ucShownOutSet.add(p.player_number);
      }
      const headRow = document.createElement("div");
      headRow.className = "uc-pn-head";
      card.appendChild(headRow);
      headRow.appendChild(ucSeatAvatarNode(Number(p.player_number), "medium", (room.visitor_number && p.player_number === room.visitor_number)));
      const nameLine = document.createElement("strong");
      nameLine.className = "uc-pn-name";
      nameLine.textContent = `${p.player_number}号${p.display_name ? " · " + sanitizeDisplayText(p.display_name) : ""}`;
      headRow.appendChild(nameLine);
      // 如果 visitor 是本人，要高亮显示
      if (room.visitor_number && p.player_number === room.visitor_number) {
        card.classList.add("is-me");
      }
      const meta = document.createElement("div");
      meta.className = "uc-pn-meta";
      const statusChip = document.createElement("span");
      statusChip.className = p.is_out ? "chip chip-out" : "chip chip-live";
      statusChip.textContent = p.is_out ? "已出局" : "存活";
      meta.appendChild(statusChip);
      if (p.autopilot && !p.is_out) {
        const afkChip = document.createElement("span");
        afkChip.className = "chip chip-afk";
        afkChip.textContent = "离线·托管";
        afkChip.title = "该玩家已掉线，由花火代为发言与投票；重新连接后自动解除";
        meta.appendChild(afkChip);
      }
      if (inAssembly && seatReadyMap.has(Number(p.player_number))) {
        const readyChip = document.createElement("span");
        readyChip.className = seatReadyMap.get(Number(p.player_number))
          ? "chip chip-ready"
          : "chip chip-not-ready";
        readyChip.textContent = seatReadyMap.get(Number(p.player_number)) ? "已准备" : "未准备";
        meta.appendChild(readyChip);
      }
      if (p.camp && room?.status === "finished") {
        const campSpan = document.createElement("span");
        campSpan.className = "chip chip-camp";
        campSpan.textContent = ucCampText(p.camp);
        meta.appendChild(campSpan);
      }
      if (p.word && room?.status === "finished") {
        const wordSpan = document.createElement("span");
        wordSpan.className = "chip chip-word";
        wordSpan.textContent = `词条「${p.word}」`;
        meta.appendChild(wordSpan);
      }
      // 藏品/护身符徽章：独立成行展示，与身份/词条徽章分开，避免结算后与词条挤在同一行
      if (room?.game_type === "undercover" && Array.isArray(room.player_seats)) {
        const seatBadges = (room.player_seats.find((s) => Number(s.number) === Number(p.player_number)) || {}).badges;
        const badges = Array.isArray(seatBadges) ? seatBadges : [];
        if (badges.length) {
          const badgeRow = document.createElement("div");
          badgeRow.className = "uc-badge-row";
          badges.forEach((badge) => {
            const wrap = document.createElement("span");
            wrap.className = "uc-badge-wrap";
            const chip = document.createElement("span");
            chip.className = `chip uc-badge uc-badge-mini uc-badge-${badge.tone || ""}`;
            chip.textContent = badge.emoji || "🏅";
            const tip = document.createElement("span");
            tip.className = "uc-badge-tip";
            // 荣誉段位（gold）按总胜场描述，阵营徽章才写“该阵营已胜”
            tip.textContent = badge.tone === "gold"
              ? `${badge.label || "徽章"} · 累计获胜 ${badge.wins || 0} 局`
              : `${badge.label || "徽章"} · 该阵营已胜 ${badge.wins || 0} 局`;
            wrap.appendChild(chip);
            wrap.appendChild(tip);
            // 移动端没有悬停：点按切换提示窗
            wrap.addEventListener("click", (e) => {
              e.stopPropagation();
              const active = document.querySelectorAll(".uc-badge-wrap.active");
              active.forEach((n) => { if (n !== wrap) n.classList.remove("active"); });
              wrap.classList.toggle("active");
            });
            badgeRow.appendChild(wrap);
          });
          card.appendChild(badgeRow);
        }
      }
      // 被投票数（进行中只在投票阶段显示各目标得票，不显示投手；全员投完后才揭晓数字）
      if (
        snap.vote_tally_live &&
        snap.phase === "voting" &&
        snap.voting_all_voted
      ) {
        const votes = Number(snap.vote_tally_live[p.player_number] || 0);
        if (votes > 0) {
          const v = document.createElement("span");
          v.className = "chip chip-votes";
          v.textContent = `${votes} 票`;
          meta.appendChild(v);
        }
      }
      card.appendChild(meta);
      grid.appendChild(card);
    });

    // 3. 我的身份卡（只有本人能看到 camp/word）
    const my = snap.my || {};
    const idCardEl = document.getElementById("ucIdentityCard");
    // 本机刚被淘汰：弹出居中的离场提示（过渡到本局身份卡收尾交给关闭按钮处理）
    if (!!my.is_out && !ucPrevMyOut && room.status === "active") {
      const outOverlay = document.getElementById("ucOutOverlay");
      if (outOverlay) {
        const card = document.getElementById("ucOutCard");
        if (card) {
          card.style.animation = "none";
          void card.offsetWidth;
          card.style.animation = "";
        }
        outOverlay.hidden = false;
      } else {
        showToast("很遗憾，你被票出局了。剩下的交给队友吧。", 3600);
      }
    }
    ucPrevMyOut = !!my.is_out;
    const campEl = document.getElementById("ucMyCamp");
    const wordEl = document.getElementById("ucMyWord");
    const hintEl = document.getElementById("ucCampHint");
    campEl.className = "uc-id-camp";
    if (!my.is_player) {
      campEl.textContent = "观众席";
      wordEl.textContent = "—";
      hintEl.textContent = "仅玩家能看到身份词条；请先绑定并加入玩家席。";
    } else if (my.is_out && my.camp) {
      // 已出局：身份卡变灰并提示离场
      campEl.classList.add("is-word-only");
      const campName = ucCampText(my.camp);
      campEl.textContent = `${campName} · 已出局`;
      wordEl.textContent = my.word || "—";
      hintEl.textContent = "你已被淘汰，接下来只能观战聆听，为队友加油吧。";
    } else if (my.camp === "whiteboard") {
      campEl.classList.add("is-whiteboard");
      campEl.textContent = "白板";
      wordEl.textContent = "无词条 · 靠猜";
      hintEl.textContent = "你是白板：你没有词条；先模仿他人描述混入，等卧底全出局后你就赢了。";
    } else if (my.camp && my.word) {
      const campName = ucCampText(my.camp);
      campEl.classList.add(`is-${my.camp}`);
      campEl.textContent = campName;
      wordEl.textContent = my.word;
      const map = {
        civilian: "你是平民：你的词条和大多数玩家一致，找到卧底并把他们投出局就赢了。",
        undercover: "你是卧底：你的词条与多数人不同，隐藏自己并把平民投票出局即可获胜。",
        whiteboard: "你是白板：你没有词条；先模仿他人描述混入，等卧底全出局后你就赢了。",
      };
      hintEl.textContent = map[my.camp] || "请妥善保管自己的词条，不要向其他玩家透露。";
    } else if (my.word && !my.camp) {
      // 关闭「告知身份」：只展示词条，不显示身份
      campEl.classList.add("is-word-only");
      campEl.textContent = "词条已发放";
      wordEl.textContent = my.word;
      hintEl.textContent = "本局未告知身份，请凭词条谨慎发言，不要向其他玩家透露。";
    } else {
      // 开局抽选身份词条时的提示
      const dealing =
        my.is_player &&
        room.status === "active" &&
        roundNumber >= 1 &&
        ["speech", "pk", "preparing"].includes(snap.phase) &&
        !my.camp &&
        !my.word;
      if (dealing) {
        campEl.textContent = "抽选中";
        wordEl.textContent = "…";
        hintEl.textContent = "花火 正在抽选你的身份词条卡，请稍候…";
      } else {
        campEl.textContent = "未开始";
        wordEl.textContent = "—";
        hintEl.textContent = "对局开始后这里将显示你个人的身份与词条。";
      }
    }

    // 4. 发言 & 投票时间线
    const timeline = document.getElementById("ucTimeline");
    // 重建前记录“是否贴底”：贴底说明在跟随最新消息，重建后自动滚回底部看新信息；
    // 玩家向上翻看历史（未贴底）时保持原位，不做强制滚动。
    const ucWasNearBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 64;
    timeline.innerHTML = "";
    const rounds = snap.rounds_public || [];
    const currentRoundIdx = rounds.length ? rounds.length - 1 : -1;
    rounds.forEach((r, roundIdx) => {
      // 每一轮包进统一条目，便于双列平铺布局（第1轮左、第2轮右，依自然列流左右交替）
      const roundBox = document.createElement("div");
      roundBox.className = "uc-round";
      const header = document.createElement("header");
      header.className = "uc-round-header";
      const title = document.createElement("h4");
      title.textContent = r.is_pk
        ? `第 ${r.round_number} 轮 · PK 子轮`
        : `第 ${r.round_number} 轮`;
      header.appendChild(title);
      if (r.out_player_number) {
        const outBadge = document.createElement("span");
        outBadge.className = "chip chip-out";
        outBadge.textContent = `${r.out_player_number}号 被淘汰`;
        header.appendChild(outBadge);
      }
      if (r.pk_reason) {
        const pkBadge = document.createElement("span");
        pkBadge.className = "chip chip-pk";
        pkBadge.textContent = "平票 → PK";
        header.appendChild(pkBadge);
      }
      roundBox.appendChild(header);
      const ul = document.createElement("ul");
      ul.className = "uc-round-list";
      // 发言列表（按 speaking_order 顺序）
      (r.speech_order || []).forEach((pn) => {
        const sp = (r.speeches || []).find((s) => Number(s.player_number) === Number(pn));
        const li = document.createElement("li");
        li.className = "uc-round-speech";
        const head = document.createElement("strong");
        head.textContent = `${pn}号`;
        const content = document.createElement("div");
        content.className = "uc-speech-content" + ((r.skipped_player_numbers || []).includes(Number(pn)) ? " is-skipped" : "");
        const skipped = (r.skipped_player_numbers || []).includes(Number(pn));
        if (sp) {
          // 已发言：文字“逐字加速打出”（先慢后快），跨轮询复用节点保持动画连续
          const typeText = sanitizeDisplayText(sp.content);
          const typeKey = `${snap.game_uid}:${r.round_number}:${Number(pn)}`;
          const cached = ucSpeechTyping[typeKey];
          if (cached && cached.text === typeText) {
            if (cached.done) { content.textContent = typeText; }
            else if (cached.node) { content.appendChild(cached.node); }
          } else {
            ucStartSpeechTyping(typeKey, typeText, content);
          }
        } else if (skipped) {
          content.textContent = "（发言超时，已跳过）";
        } else if (
          roundIdx === currentRoundIdx &&
          Number(pn) === Number(expectedSpeaker) &&
          ["speech", "pk"].includes(snap.phase)
        ) {
          // 当前正在发言的玩家：展示“思考中”状态
          content.classList.add("is-thinking");
          content.textContent = "我正在思考中…";
          li.classList.add("is-now");
        } else {
          content.textContent = "（尚未发言）";
        }
        li.appendChild(head);
        li.appendChild(content);
        ul.appendChild(li);
      });
      // 投票列表（管理台开启「展示具体投票人」时显示逐票明细，否则只显示得票统计）
      const votes = r.votes || [];
      const voteHeaderLi = document.createElement("li");
      voteHeaderLi.className = "uc-round-votes";
      const vh = document.createElement("strong");
      // 完成态依据「该轮应投票的人数」而非 phase：投票是实时写入 r.votes 的，phase 在最后一票后立刻推进，
      // 因此不能用 phase/voting_all_voted 判断，否则揭晓动画永不触发。
      const expectedVoters = (r.vote_player_numbers || []).length;
      const votesComplete = expectedVoters > 0 && votes.length >= expectedVoters;
      const isLatestRound = roundIdx === currentRoundIdx;
      // 正在投票：仅当前轮、仍在投票阶段、票未集齐时展示（不暴露任何数字）
      const stillVoting = isLatestRound && snap.phase === "voting" && !votesComplete && expectedVoters > 0;
      // 统一格式化「X号·昵称」
      const fmtPn = (n) => {
        const p = players.find((x) => Number(x.player_number) === Number(n));
        const label = p ? p.display_name || "" : "";
        return `${n}号${label && label !== `${n}号` ? " · " + label : ""}`;
      };
      if (stillVoting) {
        // 投票进行中：只显示「正在投票」，不提前暴露任何票数数字
        vh.textContent = "投票进行中…";
        const votingBlock = document.createElement("div");
        votingBlock.className = "uc-votes-block is-voting";
        const line = document.createElement("div");
        line.className = "uc-vote-row is-tally";
        const who = document.createElement("span");
        who.className = "uc-target";
        who.textContent = "正在投票中";
        const num = document.createElement("em");
        num.className = "uc-vote-count is-placeholder";
        num.textContent = "…";
        line.appendChild(who);
        line.appendChild(num);
        votingBlock.appendChild(line);
        voteHeaderLi.appendChild(vh);
        voteHeaderLi.appendChild(votingBlock);
      } else if (votesComplete && votes.length) {
        // 这一轮刚集齐票：给投票块播放「放大→票数从？翻成数字」的揭晓动画（每轮只播一次）
        // 注意：此处只读 justRevealed 用于 show_voters 分支；集齐标记的写入在各自分支内完成，
        // 避免在进入票数统计分支前就提前把标记置为“已揭晓”而导致下图动画被跳过。
        const preclude = !ucVoteRevealSet.has(r.round_number);
        if (snap.show_voters) {
          if (preclude) ucVoteRevealSet.add(r.round_number);
          vh.textContent = "投票结果（含投票人）";
          const voteBlock = document.createElement("div");
          voteBlock.className = "uc-votes-block" + (preclude ? " uc-reveal-pop" : "");
          if (preclude) voteBlock.dataset.roundReveal = String(r.round_number);
          votes.forEach((v) => {
            const row = document.createElement("div");
            row.className = "uc-vote-row is-flow";
            const voter = document.createElement("span");
            voter.className = "uc-voter";
            voter.textContent = fmtPn(v.voter_number);
            const arrow = document.createElement("i");
            arrow.className = "uc-vote-arrow";
            arrow.textContent = "→";
            const target = document.createElement("span");
            target.className = "uc-target";
            target.textContent = fmtPn(v.target_number);
            row.appendChild(voter);
            row.appendChild(arrow);
            row.appendChild(target);
            voteBlock.appendChild(row);
          });
          voteHeaderLi.appendChild(vh);
          voteHeaderLi.appendChild(voteBlock);
        } else {
          vh.textContent = "投票结果（票数统计）";
          const tally = {};
          votes.forEach((v) => {
            tally[v.target_number] = (tally[v.target_number] || 0) + 1;
          });
          const voterNums = (r.vote_player_numbers || []).slice();
          if (!voterNums.length) {
            Object.keys(tally).forEach((k) => voterNums.push(Number(k)));
          }
          // 揭晓帧缓存：时间线每轮询会清空重建，若直接重建会立刻杀死正在播放的动画。
          // 这里把刚集齐票的投票块缓存起来，在揭晓进行期间复用同一个 DOM 节点（动画不中断）。
          const cacheKey = `${snap.game_uid}:${r.round_number}`;
          const REVEAL_TTL = 2000;
          const cached = ucRevealNodeCache[cacheKey];
          const justRevealed = !ucVoteRevealSet.has(r.round_number);
          const nowMs = Date.now();
          let voteBlock;
          if (justRevealed) {
            ucVoteRevealSet.add(r.round_number);
            voteBlock = document.createElement("div");
            voteBlock.className = "uc-votes-block uc-reveal-pop";
            voteBlock.dataset.roundReveal = String(r.round_number);
            let tallyIdx = 0;
            voterNums.forEach((n) => {
              const count = Number(tally[n] || 0);
              const row = document.createElement("div");
              row.className = "uc-vote-row is-tally";
              const who = document.createElement("span");
              who.className = "uc-target";
              who.textContent = fmtPn(Number(n));
              const num = document.createElement("em");
              num.className = "uc-vote-count is-question";
              num.dataset.count = String(count);
              num.style.setProperty("--d", `${tallyIdx * 130}ms`);
              num.textContent = "？";
              row.appendChild(who);
              row.appendChild(num);
              voteBlock.appendChild(row);
              tallyIdx++;
            });
            ucRevealNodeCache[cacheKey] = { node: voteBlock, at: nowMs };
            scheduleUcVoteFlip(r.round_number);
          } else if (cached && nowMs - cached.at < REVEAL_TTL) {
            // 揭晓动画仍在进行：复用缓存的节点，保持动画连续
            voteBlock = cached.node;
          } else {
            if (cached) delete ucRevealNodeCache[cacheKey];
            voteBlock = document.createElement("div");
            voteBlock.className = "uc-votes-block";
            let tallyIdx = 0;
            voterNums.forEach((n) => {
              const count = Number(tally[n] || 0);
              const row = document.createElement("div");
              row.className = "uc-vote-row is-tally";
              const who = document.createElement("span");
              who.className = "uc-target";
              who.textContent = fmtPn(Number(n));
              const num = document.createElement("em");
              num.className = "uc-vote-count" + (count === 0 ? " is-zero" : "");
              num.textContent = `${count}`;
              row.appendChild(who);
              row.appendChild(num);
              voteBlock.appendChild(row);
              tallyIdx++;
            });
          }
          voteHeaderLi.appendChild(vh);
          voteHeaderLi.appendChild(voteBlock);
        }
      }
      if (voteHeaderLi.childNodes.length > 0) ul.appendChild(voteHeaderLi);
      roundBox.appendChild(ul);
      // 新进入的一轮：给整轮时间线淡入动画（仅轮次新增时触发一次，避免每次轮询闪烁）
      if (rounds.length && r.is_pk === false && roundIdx === rounds.length - 1 && rounds.length > ucLastRoundCount) {
        roundBox.classList.add("uc-round-new");
      }
      timeline.appendChild(roundBox);
    });

    // 记录本轮时间线轮次数（供新轮淡入动画判断）
    ucLastRoundCount = rounds.length;

    // 新信息出现时自动跟随到底部（仅贴底时滚动，向上翻看历史时保持不动）
    if (ucWasNearBottom) {
      timeline.scrollTop = timeline.scrollHeight;
      // 布局稳定后再补滚一帧，防止移动端滚动锚定/淡入动画把位置拉回
      window.requestAnimationFrame(() => ucAutoFollowTimeline(timeline));
    }

    // 5. 操作区：发言 / 投票 / PK banner
    document.getElementById("ucPhase").textContent = phaseText;

    // 5b. 发词阶段的提示 + 开场身份卡动画
    if (snap.phase === "preparing") {
      document.getElementById("ucPhase").textContent = "发词中… 花火正在抽选你的身份词条卡";
    }
    if (
      snap.phase === "speech" &&
      roundNumber === 1 &&
      my.is_player &&
      (my.camp || my.word) &&
      room.status !== "finished"
    ) {
      // 身份卡只在本局首次发放时弹出一次；标记写入 localStorage（键含房间令牌 + 本局 uid），
      // 刷新页面 / 重新打开链接后不会重复弹出，新一局 uid 变化会再次弹出。
      // 关闭「告知身份」时，card 只展示词条（revealUcIdentity 内部处理）。
      const revealKey = `uc:revealed:${accessToken}:${snap.game_uid || ""}`;
      let alreadyRevealed = false;
      try {
        alreadyRevealed = !!readPreference(revealKey);
        if (!alreadyRevealed) writePreference(revealKey, "1");
      } catch (_err) {
        alreadyRevealed = false; // localStorage 不可用时退回“总是弹出”
      }
      if (!alreadyRevealed) revealUcIdentity(my);
    }
    const expectedSpan = document.getElementById("ucExpectedSpeaker");
    if (expectedSpeaker && snap.phase !== "finished") {
      const nextNumber = snap.next_speaker_number;
      expectedSpan.textContent = `轮到 ${expectedSpeaker}号 发言` +
        (nextNumber ? ` · 下一位 ${nextNumber}号` : "");
    } else {
      expectedSpan.textContent = "";
    }
    const speechBox = document.getElementById("ucSpeechBox");
    const voteBox = document.getElementById("ucVoteBox");
    const pkBanner = document.getElementById("ucPkBanner");
    const speechBtn = document.getElementById("ucSpeechSubmit");
    const input = document.getElementById("ucSpeechInput");
    const counter = document.getElementById("ucSpeechCount");
    const isMyTurn = my.is_player && my.player_number && expectedSpeaker && Number(my.player_number) === Number(expectedSpeaker);
    const canSpeak = ["speech", "pk"].includes(snap.phase) && isMyTurn;
    // 开场身份卡/“花火选词”遮罩是否仍打开：发词期间不叠加“轮到谁发言”的提示，
    // 避免刚开局时“花火选词”转圈和发言提示同时弹出来。
    const revealOverlayOpen = !(document.getElementById("ucRevealOverlay")?.hidden ?? true);
    // 轮到你发言时的提醒（进入发言轮才提示，避免每次 render 都弹）
    if (canSpeak && !revealOverlayOpen && !ucPrevMyTurn) {
      const myCampName = my.camp ? ucCampText(my.camp) : "";
      showToast(
        `本轮轮到你发言${myCampName ? "（你是" + myCampName + "）" : ""}！请在下方描述你的词条。`,
        3400
      );
    }
    ucPrevMyTurn = canSpeak && !revealOverlayOpen;
    // 发言切换的醒目全屏提示：每位发言者在本轮只弹一次；若被“花火选词”遮罩延迟，
    // 会在遮罩关闭后的下一帧补弹（不再因遮罩期间已“见过”该玩家而永久吞掉首个发言横幅）。
    if (
      ["speech", "pk"].includes(snap.phase) &&
      !revealOverlayOpen &&
      expectedSpeaker
    ) {
      const turnKey = `${roundNumber}:${expectedSpeaker}`;
      if (!ucTurnBannerDone.has(turnKey)) {
        ucTurnBannerDone.add(turnKey);
        showSpeechTurnNotification(expectedSpeaker, isMyTurn);
      }
    }
    // 投票环节开始的醒目提示：每轮只弹一次（与发言提示同布局、紫红配色区分）
    if (snap.phase === "voting" && !revealOverlayOpen) {
      const voteKey = `r${roundNumber}${snap.pending_pk_targets && snap.pending_pk_targets.length ? "pk" : ""}`;
      if (!ucVoteBannerDone.has(voteKey)) {
        ucVoteBannerDone.add(voteKey);
        showVoteTurnNotification(my);
      }
    }
    speechBox.hidden = !["speech", "pk", "preparing"].includes(snap.phase) || !!my.is_out;
    speechBtn.disabled = !canSpeak || input.value.trim().length < 1;
    input.disabled = !canSpeak;
    input.placeholder = canSpeak
      ? "轮到你发言：输入 1-500 字描述你的词条，不要直接点名词条本身。"
      : "当前不是你的发言轮次。";
    counter.textContent = `${(input.value || "").length}/500`;

    // 投票卡（已被淘汰的玩家不能再投）
    voteBox.hidden = snap.phase !== "voting" || !my.is_player || !!my.is_out;
    const voteGrid = document.getElementById("ucVoteGrid");
    voteGrid.innerHTML = "";
    if (!voteBox.hidden && my.is_player) {
      const alreadyVoted =
        Array.isArray(snap.voted_this_round_player_numbers) &&
        snap.voted_this_round_player_numbers.includes(Number(my.player_number));
      const canVote =
        !alreadyVoted &&
        my.camp !== "whiteboard"
          ? true
          : !alreadyVoted; // 所有人都能投（包括白板），Theresa3rd 允许白板投票
      // PK 子轮的投票：只能投重新发言的平票候选人
      const pkOnlyTargets = (snap.pending_pk_targets || []).map((n) => Number(n));
      players.forEach((p) => {
        if (Number(p.player_number) === Number(my.player_number)) return; // 不能投自己
        if (p.is_out) return; // 不能投已出局
        if (pkOnlyTargets.length && !pkOnlyTargets.includes(Number(p.player_number))) return; // PK 只投平票者
        const card = document.createElement("button");
        card.type = "button";
        card.className = "uc-vote-card";
        card.dataset.target_number = String(p.player_number);
        card.disabled = !canVote;
        const votedCount = Number(snap.vote_tally_live?.[p.player_number] || 0);
        // 投票进行中不暴露票数（显示「？」），全员投完后才揭晓真实票数
        const revealed = !!snap.voting_all_voted;
        card.classList.toggle("uc-vote-revealed", revealed);
        const numCls = revealed ? "uc-vote-num" : "uc-vote-num is-placeholder";
        const numText = revealed ? `${votedCount}` : "？";
        if (!revealed && votedCount > 0) card.classList.add("has-votes");
        card.innerHTML = `<strong>${Number(p.player_number) || 0}号</strong><span>${escapeHtml(sanitizeDisplayText(p.display_name || ""))}</span><em class="${numCls}">${numText}</em>`;
        voteGrid.appendChild(card);
      });
      if (alreadyVoted) {
        const tip = document.createElement("p");
        tip.className = "uc-vote-tip";
        // 全员投完前仅提示等待；投完后给出「投票结束」提示
        tip.textContent = snap.voting_all_voted
          ? "本轮投票已结束，正在揭晓结果…"
          : "你已完成本轮投票，正在等待其他玩家投票…";
        voteGrid.appendChild(tip);
      }
    }

    // PK banner
    const pkTargets = snap.pending_pk_targets || [];
    if (pkTargets.length && snap.phase !== "finished") {
      pkBanner.hidden = false;
      pkBanner.textContent = `平票！${pkTargets.map((n) => n + "号").join("、")} 需要补充发言 PK，稍后重新投票。`;
    } else {
      pkBanner.hidden = true;
    }

    // 操作区状态引导：当发言框 / 投票卡 / PK 横幅全部收起时，用一个引导块填补空白（idle/setup/voting观众/finished）
    const opGuide = document.getElementById("ucOpGuide");
    if (opGuide) {
      const opGuidesAllHidden = speechBox.hidden && voteBox.hidden && pkBanner.hidden;
      opGuide.hidden = !opGuidesAllHidden;
      if (!opGuide.hidden) {
        const badgeEl = document.getElementById("ucOpGuideBadge");
        const titleEl = document.getElementById("ucOpGuideTitle");
        const textEl = document.getElementById("ucOpGuideText");
        const winner = snap.winner || {};
        const seatsArr = Array.isArray(room.player_seats) ? room.player_seats : [];
        // 已入座人数：AI 恒计入；真人按是否已绑定身份计入（简化口径，仅用于引导提示）
        const liveSeats = seatsArr.filter((s) => s.is_ai || s.identity_confirmed).length;
        let badge = "🌀", title = "", text = "";
        if (room.status === "finished" || snap.phase === "finished") {
          badge = "🏆";
          title = "本局已结束";
          text = sanitizeDisplayText(winner.message || "胜负已分，可申请再来一局或退出对局。");
        } else if (my.is_out && my.is_player) {
          badge = "👀";
          title = "已出局 · 观战中";
          text = "你已被淘汰，正在观战，为仍在场的队友加油吧。";
        } else if (snap.phase === "voting") {
          badge = "🗳️";
          title = "玩家正在投票";
          text = "票数结果将在全员投出后揭晓，稍安勿躁。";
        } else if (room.status === "setup") {
          const capacity = playerCapacity(room, 0);
          badge = "⏳";
          title = "集结中 · 等待开局";
          text = `已入座 ${liveSeats}/${capacity || "不限"} 人 · 点击「准备」参与本局，全员就绪或倒计时结束自动开局。`;
        } else {
          badge = "🌀";
          title = "等待玩家入座";
          text = "绑定 QQ 并加入玩家席后，即可开始一局谁是卧底。";
        }
        if (badgeEl) badgeEl.textContent = badge;
        if (titleEl) titleEl.textContent = title;
        if (textEl) textEl.textContent = text;
      }
    }

    // 游戏结束结算动画：进入 finished 时每局只弹出一次，新对局开始后重置
    const resultOverlay = document.getElementById("ucResultOverlay");
    if (snap.phase === "finished" && room.status === "finished") {
      const key = `g${Number(room.score?.games || 0)}`;
      if (ucResultShownKey !== key) {
        ucResultShownKey = key;
        showUndercoverResultOverlay(snap, players);
      }
    } else if (ucResultShownKey) {
      // 离开结束态（申请再来一局/新对局开局）时清除标记并收起结算卡
      ucResultShownKey = "";
      if (resultOverlay && !resultOverlay.hidden) resultOverlay.hidden = true;
    }
  }

  function renderDrawGuess() {
    if (room?.game_type !== "draw_guess") return;
    syncDrawState();
    const game = room.game || {};
    const remaining = room.status === "paused"
      ? Number(game.remaining_seconds || 0)
      : Math.max(0, Math.ceil(Number(game.deadline || 0) - Number(room.server_time || Date.now() / 1000)));
    document.getElementById("drawTimer").textContent = !room.game
      ? "等待开始"
      : game.finished
      ? (game.solved ? "已猜中" : game.timed_out ? "已超时" : "本轮结束")
      : `${remaining} 秒`;
    document.getElementById("drawGuessCount").textContent = `猜测 ${game.guess_count || 0} / ${game.max_guesses || 5}`;
    const prompt = document.getElementById("drawPrompt");
    if (game.finished && game.answer) {
      prompt.textContent = sanitizeDisplayText(`答案是“${game.answer}”。${game.solved ? "这轮合作成功。" : "下一轮可以换个画法。"}`);
    } else if (game.answer && room.is_player) {
      prompt.textContent = sanitizeDisplayText(`题目：${game.answer}。请把它画出来，观众和 花火 不会看到答案。`);
    } else if (game.processing) {
      prompt.textContent = "花火 正在看图，只会消耗一次猜测。";
    } else if (!room.game) {
      prompt.textContent = room.is_player ? "开始后，你会在这里看到题目。" : "等待玩家开始新一轮。";
    } else {
      prompt.textContent = room.is_player ? "画出题目后，点击“让 花火 猜”；可以继续补画。" : "玩家正在作画，你可以在对话区和 花火 聊天。";
    }
    drawContext.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawContext.fillStyle = isDarkTheme() ? "#22282d" : "#fffdf8";
    drawContext.fillRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawStrokes.forEach(drawStroke);
    const readonly = busy || !room.is_player || room.status !== "active" || game.processing || game.finished;
    document.getElementById("drawColor").disabled = readonly;
    document.getElementById("drawWidth").disabled = readonly;
    document.getElementById("drawUndo").disabled = readonly || !drawStrokes.length || drawSyncBusy;
    document.getElementById("drawClear").disabled = readonly || !drawStrokes.length || drawSyncBusy;
    document.getElementById("drawGuessAction").disabled = readonly || !drawStrokes.length || drawSyncBusy;
    const overlay = document.getElementById("drawCanvasOverlay");
    overlay.hidden = !(room.status === "waiting" || room.status === "setup") || !room.is_player;
    document.getElementById("drawOverlayTitle").textContent = room.status === "waiting" ? "先加入玩家席" : "准备开始作画";
    document.getElementById("drawOverlayText").textContent = room.status === "waiting" ? "绑定身份后点击加入对局" : "点击右侧开始作画";
    const history = document.getElementById("drawHistory");
    history.replaceChildren();
    const guesses = Array.isArray(game.guesses) ? game.guesses : [];
    if (!guesses.length) {
      const empty = document.createElement("p");
      empty.className = "draw-empty";
      empty.textContent = "花火 的每次猜测会显示在这里";
      history.appendChild(empty);
    } else {
      guesses.forEach((item) => {
        const entry = document.createElement("div");
        entry.className = `draw-guess ${item.correct ? "correct" : "wrong"}`;
        entry.textContent = sanitizeDisplayText(`第 ${item.number} 次：${item.guess}${item.correct ? " · 猜中" : " · 不对"}`);
        history.appendChild(entry);
      });
    }
  }

  function drawStroke(stroke) {
    const points = Array.isArray(stroke?.points) ? stroke.points : [];
    if (!points.length) return;
    drawContext.beginPath();
    drawContext.strokeStyle = stroke.color || "#202522";
    drawContext.lineWidth = Number(stroke.width || 5);
    drawContext.lineCap = "round";
    drawContext.lineJoin = "round";
    points.forEach(([x, y], index) => {
      const px = Number(x) * drawCanvas.width;
      const py = Number(y) * drawCanvas.height;
      if (index === 0) drawContext.moveTo(px, py);
      else drawContext.lineTo(px, py);
    });
    if (points.length === 1) drawContext.lineTo(Number(points[0][0]) * drawCanvas.width + .1, Number(points[0][1]) * drawCanvas.height + .1);
    drawContext.stroke();
  }

  function drawPoint(event) {
    const rect = drawCanvas.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    ];
  }

  function beginDrawing(event) {
    if (busy || !room?.is_player || room.status !== "active" || room.game?.processing || room.game?.finished) return;
    event.preventDefault();
    drawCanvas.setPointerCapture?.(event.pointerId);
    activeDrawStroke = {
      color: document.getElementById("drawColor").value || "#202522",
      width: Number(document.getElementById("drawWidth").value || 5),
      points: [drawPoint(event)],
    };
    drawStrokes.push(activeDrawStroke);
    drawDirty = true;
    renderDrawGuess();
  }

  function continueDrawing(event) {
    if (!activeDrawStroke) return;
    event.preventDefault();
    activeDrawStroke.points.push(drawPoint(event));
    renderDrawGuess();
  }

  async function finishDrawing(event) {
    if (!activeDrawStroke) return;
    event.preventDefault();
    activeDrawStroke = null;
    drawDirty = true;
    await syncDrawing();
  }

  function syncDrawing() {
    if (!room?.is_player) return Promise.resolve(false);
    if (drawSyncPromise) return drawSyncPromise;
    if (!drawDirty) return Promise.resolve(true);
    drawSyncBusy = true;
    renderDrawGuess();
    drawSyncPromise = (async () => {
      try {
        while (drawDirty) {
          drawDirty = false;
          const strokes = drawStrokes.map((stroke) => ({
            color: stroke.color,
            width: stroke.width,
            points: stroke.points.map((point) => [...point]),
          }));
          const data = await request("POST", "draw/strokes", { visitor_token: visitorToken, strokes });
          setRoom(data.room);
          drawRevision = Number(room.game?.revision ?? drawRevision);
        }
        return true;
      } catch (error) {
        drawDirty = true;
        showToast(error?.message || "画布同步失败");
        return false;
      } finally {
        drawSyncBusy = false;
        drawSyncPromise = null;
        render();
      }
    })();
    return drawSyncPromise;
  }

  async function changeDrawing(nextStrokes) {
    if (busy || !room?.is_player || room.status !== "active" || room.game?.processing || room.game?.finished) return;
    drawStrokes = nextStrokes;
    drawDirty = true;
    await syncDrawing();
  }

  async function guessDrawing() {
    if (busy || !room?.is_player || room.status !== "active" || !drawStrokes.length) return;
    busy = true;
    renderDrawGuess();
    try {
      if (activeDrawStroke) {
        activeDrawStroke = null;
        drawDirty = true;
      }
      if (!(await syncDrawing())) return;
      const format = drawCanvas.toDataURL("image/webp", 0.78);
      const data = await request("POST", "draw/guess", { visitor_token: visitorToken, image_data_url: format });
      setRoom(data.room);
      showToast(data.correct ? "花火 猜中了" : `花火 猜：${data.guess}`);
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "花火 暂时无法看图");
    } finally {
      busy = false;
      render();
    }
  }

  async function soupHint() {
    if (busy || room?.game_type !== "turtle_soup") return;
    busy = true;
    try {
      const data = await request("POST", "soup/hint", { visitor_token: visitorToken });
      setRoom(data.room);
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "获取提示失败");
    } finally {
      busy = false;
      render();
    }
  }

  // 海龟汤「揭晓汤底」：单人房直接生效；多人房发起后需过半玩家同意（不是投降）
  async function soupReveal() {
    if (busy || room?.game_type !== "turtle_soup") return;
    const game = room.game;
    if (!game || game.phase !== "ready") return;
    const requested = Boolean(game?.reveal?.requested);
    busy = true;
    const btn = document.getElementById("soupRevealButton");
    if (btn) btn.disabled = true;
    try {
      const data = await request("POST", "soup/reveal", {
        visitor_token: visitorToken,
        action: requested ? "vote" : "request",
        agree: true,
      });
      if (data?.room) setRoom(data.room);
      showToast(
        data?.revealed
          ? "本题已揭晓，汤底在下方"
          : String(data?.text || "已发起揭晓，等待其他玩家同意"),
      );
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "发起揭晓失败");
    } finally {
      busy = false;
      render();
    }
  }

  // 本局海龟汤结果：优先读服务端冻结的快照（点「再来一道」后仍能分享上一局）
  function buildSoupResult() {
    const snap = room?.soup_result;
    if (snap && typeof snap === "object" && (snap.title || snap.surface)) {
      return {
        title: String(snap.title || "海龟汤"),
        // 参与玩家（花火是主持人，服务端快照里已剔除 AI 座位）
        players: (Array.isArray(snap.players) ? snap.players : [])
          .map((entry) => ({
            number: Number(entry?.number || 0),
            name: String(entry?.name || "").trim(),
            avatar_url: String(entry?.avatar_url || ""),
          }))
          .filter((entry) => entry.name),
        surface: String(snap.surface || ""),
        questions: Number(snap.question_count || 0),
        hints: Number(snap.hints_used || 0),
        attempts: Number(snap.answer_attempts || 0),
        facts: Number(snap.key_fact_count || 0),
        discovered: Number(snap.discovered_fact_count || 0),
        solved: Boolean(snap.solved),
        endReason: String(snap.end_reason || ""),
        entries: Array.isArray(snap.entries) ? snap.entries : [],
      };
    }
    const game = room?.game;
    const puzzle = game?.puzzle;
    if (!game || !puzzle) return null;
    return {
      title: String(puzzle.title || "海龟汤"),
      surface: String(puzzle.surface || ""),
      questions: Number(game.question_count || 0),
      hints: Number(game.hints_used || 0),
      attempts: Number(game.answer_attempts || 0),
      facts: Number(game.key_fact_count || 0),
      discovered: Number(game.discovered_fact_count || 0),
      solved: Boolean(game.solved),
      endReason: String(game.end_reason || ""),
      entries: Array.isArray(game.entries) ? game.entries : [],
    };
  }

  // 只挑问出过关键事实的提问（去重后不够再从全部提问补齐）
  // 同一问题不同玩家可能各问一遍，战报「他们问过」里去重，只保留最早一条
  function pickSoupQuestions(result, limit = 4) {
    const all = (result?.entries || []).filter(
      (entry) => entry && entry.kind === "question" && entry.prompt,
    );
    if (!all.length) return [];
    const strong = all.filter((entry) =>
      ["yes", "partial", "compound"].includes(String(entry.verdict || "")),
    );
    const picked = [];
    const seen = new Set();
    const take = (entries) => {
      for (const entry of entries) {
        if (picked.length >= limit) break;
        const key = String(entry.prompt || "")
          .replace(/\s+/g, "")
          .replace(/[？?！!，,。.、：:]/g, "");
        if (!key || seen.has(key)) continue;
        seen.add(key);
        picked.push(entry);
      }
    };
    // 从旧到新遍历，重复问题保留最早那一条；去重后不够条数再从全部提问里补齐
    take(strong.length ? strong : all);
    if (picked.length < limit) take(all);
    return picked;
  }

  let soupResultShownKey = "";
  function renderSoupResult(game) {
    const panel = document.getElementById("soupResultPanel");
    if (!panel) return;
    const finished = room?.game_type === "turtle_soup"
      && room.status === "finished" && Boolean(game?.puzzle);
    panel.hidden = !finished;
    const recapBox = document.getElementById("soupResultRecap");
    const recapBtn = document.getElementById("soupResultRecapBtn");
    if (!finished) {
      if (soupResultShownKey) {
        soupResultShownKey = "";
        if (recapBox) { recapBox.hidden = true; recapBox.textContent = ""; }
        if (recapBtn) { recapBtn.disabled = false; recapBtn.textContent = "✨ 花火复盘"; }
      }
      return;
    }
    const result = buildSoupResult();
    if (!result) { panel.hidden = true; return; }
    // 只在「换了一局」时重置按钮与复盘区，避免每秒轮询把已展示的复盘清掉
    const key = `soup:${Number(room.score?.games || 0)}`;
    if (soupResultShownKey !== key) {
      soupResultShownKey = key;
      if (recapBox) { recapBox.hidden = true; recapBox.textContent = ""; }
      if (recapBtn) { recapBtn.disabled = false; recapBtn.textContent = "✨ 花火复盘"; }
    }
    const badge = document.getElementById("soupResultBadge");
    const title = document.getElementById("soupResultTitle");
    const summary = document.getElementById("soupResultSummary");
    if (badge) badge.textContent = result.solved ? "🏆" : "🌫️";
    if (title) {
      title.textContent = result.solved
        ? "汤底被解开了"
        : (result.endReason === "timeout" ? "没人解开，超时揭晓" : "没人解开，已揭晓汤底");
    }
    if (summary) {
      summary.textContent = [
        `提问 ${result.questions} 次`,
        `提示 ${result.hints} 次`,
        `推理 ${result.attempts} 次`,
        result.facts ? `关键事实 ${result.discovered}/${result.facts}` : "",
      ].filter(Boolean).join(" · ");
    }
    const announceBtn = document.getElementById("soupResultAnnounce");
    if (announceBtn) {
      announceBtn.hidden = !room?.is_player;
      if (room?.soup_announced) {
        announceBtn.disabled = true;
        announceBtn.textContent = "✅ 已通知（本局一次）";
      } else {
        announceBtn.disabled = false;
        announceBtn.textContent = "📢 通知到群";
      }
    }
  }

  // 玩家出题：申请 / 填题 / 裁决（默认仍是花火出题，这里整块都是可选项）
  function renderSoupHost(game) {
    const panel = document.getElementById("soupHostPanel");
    if (!panel) return;
    const myNumber = Number(room?.player_number || 0);
    const hostNumber = Number(game?.host_number || 0);
    const applied = Number(room?.soup_host_number || 0);
    const finished = Boolean(game?.finished);
    const inPlay = hostNumber > 0 && !finished;
    // rematch_pending 也算空闲：玩家此时更想自己出题，后端会把待定的
    // 「再来一局」作废（否则会出现「我在出题，结果又开了花火的题」）
    const soupIdle = ["waiting", "setup", "finished", "rematch_pending"].includes(String(room?.status || ""));
    const canApply = room?.game_type === "turtle_soup"
      && Boolean(room?.is_player)
      && !hostNumber
      && !applied
      && soupIdle;
    // 还在观众席也想出题：按钮留着但禁用，并直接说清要先入座，
    // 否则点了没反应，用户会以为是坏了（0.5.72 的实际反馈）
    const needSeat = room?.game_type === "turtle_soup"
      && !room?.is_player
      && !hostNumber
      && !applied
      && soupIdle;
    const isHost = inPlay && myNumber > 0 && myNumber === hostNumber;
    const isApplicant = applied > 0 && applied === myNumber;
    // 花火是否作为普通参与者一起猜：由插件配置决定，房间快照里带下来
    const botJoins = room?.soup_bot_join !== false;

    panel.hidden = !(canApply || needSeat || applied > 0 || inPlay || isHost);
    const hint = document.getElementById("soupHostHint");
    const applyRow = document.getElementById("soupHostApplyRow");
    const applyBtn = document.getElementById("soupHostApply");
    const withdraw = document.getElementById("soupHostWithdraw");
    const form = document.getElementById("soupHostForm");
    if (applyBtn) {
      applyBtn.hidden = !(canApply || needSeat);
      applyBtn.disabled = needSeat;
    }
    if (applyRow) applyRow.hidden = !(canApply || needSeat || isApplicant);
    if (withdraw) withdraw.hidden = !isApplicant;
    if (form) form.hidden = !isApplicant;
    if (hint) {
      if (isApplicant) {
        hint.textContent = botJoins
          ? "填好汤面和汤底就能开局，其他人和花火一起猜。"
          : "填好汤面和汤底就能开局，其他人来猜。";
      } else if (applied > 0) {
        hint.textContent = `${applied} 号正在出题，等 TA 提交题目。`;
      } else if (inPlay) {
        hint.textContent = isHost
          ? "你是本局出题人：回答其他人的问题、判断推理对不对。"
          : `本局由 ${hostNumber} 号出题，${botJoins ? "花火也会一起猜。" : "由其他玩家来猜。"}`;
      } else if (needSeat) {
        hint.textContent = "想自己出题请先加入玩家席（右侧「加入玩家席」），再回来点这里。";
      } else {
        hint.textContent = "默认花火出题；想自己出题就点下面。";
      }
    }

    const judge = document.getElementById("soupJudgePanel");
    if (!judge) return;
    judge.hidden = !isHost;
    if (!isHost) return;
    const pending = game?.pending_judge || null;
    const title = document.getElementById("soupJudgeTitle");
    const judgeHint = document.getElementById("soupJudgeHint");
    const text = document.getElementById("soupJudgeText");
    const actions = document.getElementById("soupJudgeActions");
    if (!pending) {
      if (title) title.textContent = "等待提问";
      if (judgeHint) judgeHint.textContent = "其他人提问后，这里会出现是 / 否按钮。";
      if (text) text.textContent = "";
      if (actions) { actions.replaceChildren(); delete actions.dataset.key; }
      return;
    }
    const asker = pending.for_bot
      ? "花火"
      : `${pending.asker_name || "玩家"}（${pending.asker_number || "?"}号）`;
    const isAnswer = pending.kind === "answer";
    if (title) title.textContent = isAnswer ? "有人提交了推理" : "有人提问";
    if (judgeHint) judgeHint.textContent = `${asker} 提出 · 由你裁决`;
    if (text) text.textContent = String(pending.text || "");
    const key = `${pending.kind}:${pending.text}`;
    if (actions && actions.dataset.key !== key) {
      actions.dataset.key = key;
      actions.replaceChildren();
      const options = isAnswer
        ? [["correct", "✅ 猜对了"], ["wrong", "❌ 还不对"]]
        : [["yes", "是"], ["no", "否"], ["irrelevant", "无关"], ["partial", "部分正确"]];
      options.forEach(([verdict, label]) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = verdict === "correct" || verdict === "yes"
          ? "primary-action"
          : "secondary-action";
        btn.textContent = label;
        btn.addEventListener("click", () => soupJudge(verdict));
        actions.appendChild(btn);
      });
    }
  }

  async function soupHostAction(action, extra = {}) {
    const data = await request("POST", "soup/host", {
      visitor_token: visitorToken,
      action,
      ...extra,
    });
    if (data?.room) setRoom(data.room);
    render();
    return data;
  }

  async function soupHostApply() {
    const btn = document.getElementById("soupHostApply");
    if (btn) btn.disabled = true;
    try {
      await soupHostAction("apply");
      showToast("已申请出题，填好汤面就能开始");
    } catch (error) {
      showToast(error?.message || "申请出题失败");
    } finally {
      if (btn) btn.disabled = false;
      render();
    }
  }

  async function soupHostWithdraw() {
    try {
      await soupHostAction("cancel");
      showToast("已撤回，改回花火出题");
    } catch (error) {
      showToast(error?.message || "撤回失败");
    } finally {
      render();
    }
  }

  async function soupHostSubmit(event) {
    event?.preventDefault?.();
    const title = String(document.getElementById("soupHostTitle")?.value || "").trim();
    const surface = String(document.getElementById("soupHostSurface")?.value || "").trim();
    const solution = String(document.getElementById("soupHostSolution")?.value || "").trim();
    const hintRaw = String(document.getElementById("soupHostHints")?.value || "");
    if (surface.length < 8 || solution.length < 8) {
      showToast("汤面和汤底都要写清楚（至少 8 个字）");
      return;
    }
    const hints = hintRaw.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 3);
    const btn = document.getElementById("soupHostSubmit");
    if (btn) btn.disabled = true;
    try {
      await soupHostAction("submit", { title, surface, solution, hints });
      ["soupHostTitle", "soupHostSurface", "soupHostSolution", "soupHostHints"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });
      showToast("题目已开局，等其他人来猜吧");
    } catch (error) {
      showToast(error?.message || "出题失败");
    } finally {
      if (btn) btn.disabled = false;
      render();
    }
  }

  async function soupJudge(verdict) {
    try {
      const data = await request("POST", "soup/judge", {
        visitor_token: visitorToken,
        verdict,
      });
      if (data?.room) setRoom(data.room);
      showToast(data?.finished ? "本局结束" : "已记录你的裁决");
    } catch (error) {
      showToast(error?.message || "裁决失败");
    } finally {
      render();
    }
  }

  // 海龟汤战报：汤面 + 提问摘录 + 结果，刻意不画汤底（保留悬念）
  // options.jpeg=true 导出 JPEG：通知到群要把它塞进 JSON 请求体，
  // 1280 宽的 PNG 轻易到几 MB，会直接撞上传体积上限。
  async function soupSharePosterUrl(result, options = {}) {
    if (!result) return "";
    const scale = 2;
    const W = 640;
    const M = 30;
    const fontOf = (bold, px) =>
      `${bold ? "bold " : ""}${px}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    const measure = document.createElement("canvas").getContext("2d");
    const surfaceLines = wrapPosterLines(measure, result.surface, W - M * 2, fontOf(false, 21), 8);
    const questions = pickSoupQuestions(result, 4);
    // 提问摘录：问题左对齐换行、判定右对齐到同一列，读起来像一张流水账
    const questionFont = fontOf(false, 16);
    const verdictFont = fontOf(true, 15);
    const blocks = questions.map((entry) => {
      const verdict = String(entry.response || "已答").trim();
      measure.font = verdictFont;
      const verdictW = Math.max(40, measure.measureText(verdict).width);
      const lines = wrapPosterLines(
        measure,
        `「${String(entry.prompt || "").trim()}」`,
        W - M * 2 - 28 - verdictW - 16,
        questionFont,
        2,
      );
      return { lines, verdict };
    });
    const questionsH = blocks.length
      ? 46 + blocks.reduce((sum, block) => sum + block.lines.length * 24 + 10, 0) + 8
      : 0;
    // 参与玩家：头像 + 昵称单独一块，放在结果条上方（花火是主持人，不在名单里）
    const players = Array.isArray(result.players) ? result.players.slice(0, 8) : [];
    const avatarMap = players.length
      ? await loadPosterAvatars(
          players
            .filter((player) => player.avatar_url)
            .map((player) => ({ number: player.number, url: player.avatar_url })),
        )
      : new Map();
    // 一两个人横排：竖排单人会在整屏宽里孤零零飘着，人多了才铺格子
    const inlinePlayers = players.length > 0 && players.length <= 2;
    const avatarDia = 52;
    const perRow = Math.min(6, Math.max(1, players.length));
    const playerRows = players.length ? Math.ceil(players.length / perRow) : 0;
    const playersH = !players.length
      ? 0
      : inlinePlayers ? 84 : 30 + playerRows * (avatarDia + 22) + 8;

    // 高度按各区块实际占用累加，别用固定尾巴——底部留一大块空白最显乱
    const surfaceTop = 194;
    const statsTop = surfaceTop + surfaceLines.length * 32 + 6;
    let cursorY = statsTop + 34;
    if (blocks.length) cursorY = cursorY - 8 + questionsH + 14;
    if (playersH) cursorY = cursorY - 8 + playersH + 12;
    const resultTop = cursorY - 4;
    const H = resultTop + 68 + 72;
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    const c = cv.getContext("2d");
    c.scale(scale, scale);
    const rr = (x, y, w, h, r) => {
      c.beginPath(); c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    };
    // 背景：深夜汤屋的暖棕，配顶部一点汤汽辉光
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#2b1d13"); g.addColorStop(1, "#140e09");
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    const glow = c.createRadialGradient(W / 2, 40, 10, W / 2, 40, 420);
    glow.addColorStop(0, "rgba(255, 209, 102, .18)"); glow.addColorStop(1, "rgba(255, 209, 102, 0)");
    c.fillStyle = glow; c.fillRect(0, 0, W, H);
    // 顶部横幅
    const hg = c.createLinearGradient(0, 0, W, 152);
    hg.addColorStop(0, "#4a3324"); hg.addColorStop(1, "#2a1c12");
    c.fillStyle = hg; c.fillRect(0, 0, W, 152);
    c.fillStyle = "#ffd166"; c.fillRect(0, 148, W, 4);
    c.textAlign = "left";
    c.fillStyle = "#e5c99a"; c.font = fontOf(false, 19);
    c.fillText("🥣 海龟汤 · 单局战报", M, 44);
    let titlePx = 42;
    const titleText = result.title || "海龟汤";
    c.font = fontOf(true, titlePx);
    while (titlePx > 24 && c.measureText(titleText).width > W - M * 2) {
      titlePx -= 4;
      c.font = fontOf(true, titlePx);
    }
    c.fillStyle = "#ffffff";
    c.fillText(truncatePosterText(c, titleText, W - M * 2), M, 108);
    // 汤面
    let y = surfaceTop;
    c.fillStyle = "#f0e4d2"; c.font = fontOf(false, 21);
    surfaceLines.forEach((line) => { c.fillText(line, M, y); y += 32; });
    // 统计
    c.fillStyle = "#c0a887"; c.font = fontOf(false, 16);
    const facts = result.facts ? ` · 关键事实 ${result.discovered}/${result.facts}` : "";
    c.fillText(`提问 ${result.questions} 次 · 提示 ${result.hints} 次 · 推理 ${result.attempts} 次${facts}`, M, statsTop);
    y = statsTop + 34;
    // 提问摘录（卡片式）：问题左对齐，判定右对齐成一列
    if (blocks.length) {
      const qTop = y - 8;
      rr(M, qTop, W - M * 2, questionsH, 12);
      c.fillStyle = "rgba(255,255,255,.05)"; c.fill();
      c.strokeStyle = "rgba(255,209,102,.22)"; c.lineWidth = 1; c.stroke();
      c.textAlign = "left";
      c.fillStyle = "#e5c99a"; c.font = fontOf(false, 15);
      c.fillText("他们问过", M + 14, qTop + 24);
      let qy = qTop + 46;
      blocks.forEach((block) => {
        const firstBaseline = qy;
        c.textAlign = "left";
        c.fillStyle = "#dccdb6"; c.font = questionFont;
        block.lines.forEach((line) => { c.fillText(line, M + 14, qy); qy += 24; });
        c.textAlign = "right";
        c.fillStyle = "#ffd166"; c.font = verdictFont;
        c.fillText(block.verdict, W - M - 14, firstBaseline);
        c.textAlign = "left";
        qy += 10;
      });
      y = qTop + questionsH + 14;
    }
    // 玩家板块（圆形头像 + 昵称），排布在结果条上方
    if (players.length) {
      const cardTop = y - 8;
      rr(M, cardTop, W - M * 2, playersH, 12);
      c.fillStyle = "rgba(255,255,255,.05)"; c.fill();
      c.strokeStyle = "rgba(255,209,102,.22)"; c.lineWidth = 1; c.stroke();
      c.textAlign = "left";
      c.fillStyle = "#e5c99a"; c.font = fontOf(false, 15);
      c.fillText("本局玩家", M + 14, cardTop + 24);
      if (inlinePlayers) {
        // 一两个人：头像与昵称横排，靠左，别在整屏宽里居中飘着
        players.forEach((player, index) => {
          const cx = M + 14 + 94 + index * 176;
          const cy = cardTop + 46;
          drawSoupAvatar(
            c, cx, cy, 38, player, avatarMap.get(Number(player.number)),
          );
          c.textAlign = "left";
          c.fillStyle = "#f0e4d2"; c.font = fontOf(true, 16);
          c.fillText(
            truncatePosterText(c, String(player.name || ""), 112),
            cx + 26,
            cy + 6,
          );
        });
      } else {
        const innerW = W - M * 2 - 28;
        const cellW = Math.min(84, innerW / perRow);
        const startX = M + 14 + cellW / 2;
        players.forEach((player, index) => {
          const cx = startX + (index % perRow) * cellW;
          const cy = cardTop + 30 + avatarDia / 2 + Math.floor(index / perRow) * (avatarDia + 22);
          drawSoupAvatar(
            c, cx, cy, avatarDia, player, avatarMap.get(Number(player.number)),
          );
          c.textAlign = "center";
          c.fillStyle = "#dccdb6"; c.font = fontOf(false, 13);
          c.fillText(
            truncatePosterText(c, String(player.name || ""), cellW - 6),
            cx,
            cy + avatarDia / 2 + 16,
          );
          c.textAlign = "left";
        });
      }
      y = cardTop + playersH + 12;
    }
    // 结果条：解开与没解开是两种话术，别在「已解开」下面写「先卖个关子」
    const solved = Boolean(result.solved);
    rr(M, resultTop, W - M * 2, 68, 12);
    c.fillStyle = solved ? "rgba(255,209,102,.16)" : "rgba(255,255,255,.06)";
    c.fill();
    c.textAlign = "left";
    c.fillStyle = solved ? "#ffd166" : "#c9bda8";
    c.font = fontOf(true, 22);
    c.fillText(solved ? "🏆 汤底被解开了" : "🌫 这道题没人解开", M + 16, resultTop + 32);
    c.fillStyle = "rgba(240,228,210,.6)"; c.font = fontOf(false, 13);
    c.fillText(
      solved ? "汤底已揭晓 · 回群里看看正确答案" : "汤底？先卖个关子。",
      M + 16,
      resultTop + 54,
    );
    // 底部
    c.textAlign = "center";
    c.fillStyle = "#ffd166"; c.font = fontOf(true, 18);
    c.fillText("花火陪你玩 · 想知道答案，就自己来试一局", W / 2, H - 44);
    c.fillStyle = "rgba(229,201,154,.55)"; c.font = fontOf(false, 13);
    c.fillText(new Date().toISOString().slice(0, 10), W / 2, H - 20);
    return options.jpeg ? cv.toDataURL("image/jpeg", 0.9) : cv.toDataURL("image/png");
  }

  async function diceAction(action) {
    if (busy || room?.game_type !== "pig_dice") return;
    busy = true;
    renderPigDice();
    try {
      const data = await request("POST", "dice/action", { visitor_token: visitorToken, action });
      setRoom(data.room);
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "骰子操作失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function submitChat(event) {
    event.preventDefault();
    if (chatBusy || !room) return;
    const rawText = chatInput.value;
    const text = rawText.trim();
    if (!text) return;
    chatBusy = true;
    // 发送前立即清空输入框，解决"回车后文字不消失"的问题
    chatInput.value = "";
    chatInput.style.height = "";
    const optimisticId = `pending-${Date.now()}`;
    if (!Array.isArray(room.messages)) room.messages = [];
    room.messages.push({
      id: optimisticId,
      role: "user",
      message_type: "chat",
      at: Date.now() / 1000,
      content: text,
      sender_name: room.player_confirmed ? (room.visitor_display_name || "已绑定观众") : "匿名观众",
      sender_number: room.visitor_number,
    });
    render();
    const soupQueue = room?.game_type === "turtle_soup";
    const queueHint = soupQueue
      ? window.setTimeout(() => {
          showToast("前面还有人在问，花火正在排队，这条一定会判，请稍等一下");
        }, 12000)
      : 0;
    try {
      // 海龟汤的判定可能要排队（上一条还在判），服务端会一直排到轮上为止。
      const chatTimeout = soupQueue ? SOUP_JUDGE_TIMEOUT_MS : undefined;
      const data = await request("POST", "chat", { visitor_token: visitorToken, text }, chatTimeout);
      setRoom(data.room);
    } catch (error) {
      // 发送失败：恢复输入框中的原文，方便用户重试
      chatInput.value = rawText;
      chatInput.style.height = "auto";
      chatInput.style.height = `${Math.min(chatInput.scrollHeight, 126)}px`;
      room.messages = room.messages.filter((message) => message.id !== optimisticId);
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "消息发送失败");
    } finally {
      window.clearTimeout(queueHint);
      chatBusy = false;
      render();
    }
  }

  // Bot 最近一手的思考耗时：只在棋盘类房间显示，换玩法后自动隐藏。
  // 正在思考时换成跳动的秒表：服务端给「已经想了几毫秒」当基准，
  // 轮询间隔内由本地 ticker 继续往上走，否则 3 秒的引擎思考只看到一帧。
  let botThinkTicker = 0;
  let botThinkBaseMs = 0;
  let botThinkBaseAt = 0;

  function stopBotThinkTicker() {
    if (botThinkTicker) {
      window.clearInterval(botThinkTicker);
      botThinkTicker = 0;
    }
  }

  function paintBotThink() {
    const el = document.getElementById("turnThink");
    if (!el || el.hidden) {
      stopBotThinkTicker();
      return;
    }
    const elapsed = Math.max(0, botThinkBaseMs + (Date.now() - botThinkBaseAt));
    el.textContent = `思考中 ${(elapsed / 1000).toFixed(1)} 秒`;
  }

  function renderBotThink() {
    const el = document.getElementById("turnThink");
    if (!el) return;
    const kind = String(room?.game_type || "");
    const boardGame = ["gomoku", "weiqi", "xiangqi", "othello", "tictactoe"].includes(kind);
    const info = room?.bot_think || {};
    const ms = Number(info.ms || 0);
    if (boardGame && info.active) {
      // 服务端基准只会往前走；比本地推算还小说明拿到的是旧快照，
      // 这时不能把秒表拽回去，继续用本地那份。
      const serverMs = Number(info.elapsed_ms || 0);
      const localMs = botThinkBaseAt ? botThinkBaseMs + (Date.now() - botThinkBaseAt) : 0;
      if (!botThinkBaseAt || serverMs > localMs) {
        botThinkBaseMs = serverMs;
        botThinkBaseAt = Date.now();
      }
      el.classList.add("is-live");
      el.hidden = false;
      paintBotThink();
      if (!botThinkTicker) botThinkTicker = window.setInterval(paintBotThink, 100);
      return;
    }
    stopBotThinkTicker();
    el.classList.remove("is-live");
    botThinkBaseMs = 0;
    botThinkBaseAt = 0;
    if (!boardGame || !(ms > 0)) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    const seconds = ms >= 1000 ? (ms / 1000).toFixed(1) : (ms / 1000).toFixed(2);
    el.textContent = `上一手思考 ${seconds} 秒`;
    el.hidden = false;
  }

  function renderTurn() {
    const stone = document.getElementById("turnStone");
    const label = document.getElementById("turnLabel");
    stone.className = "turn-stone";
    stone.textContent = "";
    if (room.game_type === "turtle_soup") {
      stone.classList.add("o");
      stone.textContent = "?";
      const game = room.game;
      label.textContent = game?.preparing
        ? "花火 出题中"
        : game?.processing
          ? "花火 判断中"
          : room.status === "finished"
            ? (game?.mode === "player_host" ? (game?.bot_solved ? "花火 已猜中" : "出题结束") : (game?.solved ? "已经解开" : "汤底揭晓"))
            : room.status === "paused"
              ? "已经暂停"
              : game?.phase === "ready"
                ? `轮到 ${room.current_player_name ? `${room.current_player_name}（${room.current_player_number}号）` : `${room.current_player_number || "?"}号`}${game?.mode === "player_host" ? "给线索" : "提问"}`
                : statusLabel(room.status);
      return;
    }
    if (room.game_type === "draw_guess") {
      stone.classList.add("o");
      stone.textContent = room.game?.solved ? "✓" : "✎";
      label.textContent = room.game?.processing
        ? "花火 看图中"
        : room.status === "finished"
        ? (room.game?.solved ? "合作猜中" : "本轮结束")
        : room.is_player ? "轮到你作画" : "观看玩家作画";
      return;
    }
    if (room.game_type === "pig_dice") {
      stone.classList.add("o");
      stone.textContent = room.game?.last_roll || "?";
      label.textContent = room.game?.finished
        ? (room.game.winner === "human" ? "玩家获胜" : "花火 获胜")
        : room.status === "paused"
          ? "已经暂停"
          : room.game?.turn === "human" ? "玩家回合" : "花火 回合";
      return;
    }
    if (room.game_type === "blackjack") {
      const game = room.game;
      stone.classList.add("o");
      stone.textContent = "♠";
      if (room.status === "finished" || game?.finished) {
        label.textContent = game?.winner ? (game.winner === "player" ? "闲家赢" : "庄家赢") : "本局结束";
      } else if (room.status === "paused") {
        label.textContent = "已暂停";
      } else {
        label.textContent = game?.phase === "dealer_turn"
          ? "庄家补牌"
          : `闲家回合 ${game?.hand_count || 0}/${room.player_numbers?.length || 1}`;
      }
      return;
    }
    if (room.game_type === "undercover") {
      stone.textContent = "·";
      label.textContent = statusLabel(room.status);
      return;
    }
    if (!room.game) {
      label.textContent = statusLabel(room.status);
      return;
    }
    const xiangqi = room.game_type === "xiangqi";
    const tictactoe = room.game_type === "tictactoe";
    const othello = room.game_type === "othello";
    const humanSide = xiangqi
      ? mySide()
      : (tictactoe ? room.game.human_mark : myColor());
    const humanTurn = room.game.turn === humanSide;
    // 观众没有座位，myColor() 会回退到「玩家」的执色，不能跟着「你/对手」走；
    // 观众统一按执方显示「轮到黑/白/红方」，只有真正落座者才说「轮到你」。
    const isViewerSeated = Boolean(room.is_player);
    const turnSideText = xiangqi
      ? (room.game.turn === "red" ? "红" : "黑")
      : tictactoe
        ? (room.game.turn === 1 ? "X" : "O")
        : (room.game.turn === 1 ? "黑" : "白");
    // 两人对弈时对手有名字，不再一律叫「花火」
    const opponentLabel = hasHumanOpponent(room) ? "对手" : "花火";
    const iWinText = hasHumanOpponent(room) ? "你赢了" : "玩家获胜";
    if (pendingMove) {
      label.textContent = `${opponentLabel} 思考中`;
    } else {
      // 玩家都退席后，座位里查不到胜者，单靠执色会把真人胜者误判成「花火获胜」；
      // 观众（未落座）优先读终局快照里的真实胜者名。
      const frozenWinner = room.board_result?.winner_name || "";
      label.textContent = room.game.winner
        ? (!room.is_player && frozenWinner
          ? `${frozenWinner} 获胜`
          : (room.game.winner === humanSide ? iWinText : `${opponentLabel}获胜`))
        : (room.game.draw
          ? "平局"
          : (isViewerSeated
            ? (humanTurn ? "轮到你走棋" : `等待${opponentLabel}落子`)
            : `轮到${turnSideText}方`));
    }
    if (xiangqi) {
      stone.classList.add(room.game.turn === "red" ? "red" : "black");
    } else if (tictactoe) {
      stone.classList.add(room.game.turn === 1 ? "x" : "o");
      stone.textContent = room.game.turn === 1 ? "X" : "O";
    } else if (othello) {
      stone.classList.add(room.game.turn === 1 ? "black" : "white");
      const black = Number(room.game.black_count || 0);
      const white = Number(room.game.white_count || 0);
      if (room.game.winner || room.game.draw) {
        const outcome = room.game.draw
          ? "平局"
          : (!room.is_player && frozenWinner
            ? `${frozenWinner} 获胜`
            : (room.game.winner === humanSide ? iWinText : `${opponentLabel}获胜`));
        label.textContent = `${outcome} · 黑 ${black} : 白 ${white}`;
      } else if (pendingMove) {
        label.textContent = `${opponentLabel} 思考中 · 黑 ${black} : 白 ${white}`;
      } else {
        const side = room.game.turn === 1 ? "黑" : "白";
        label.textContent = isViewerSeated
          ? `${room.game.turn === humanSide ? "你" : opponentLabel}走${side} · 黑 ${black} : 白 ${white}${room.game.last_passed ? " · 对方跳过" : ""}`
          : `轮到${side}方 · 黑 ${black} : 白 ${white}${room.game.last_passed ? " · 对方跳过" : ""}`;
      }
    } else {
      stone.classList.add(room.game.turn === 1 ? "black" : "white");
    }
    // 棋类对弈：追加回合倒计时 / 掉线暂停提示
    label.textContent += duelClockSuffix();
    // 围棋提子数已挪到右侧「棋盘路数」卡片里，用棋子图标展示，这里不再重复文字
  }

  // —— 实时胜率面板：默认收起成一行「实时胜率 XX%」，点开才看完整条 ——
  // 玩家默认收起（落子时条在动会抢注意力），观众默认展开；玩家手动展开 20 秒后自动收回。
  let evalCollapsed = null;
  let evalCollapseTimer = 0;
  const evalPaint = { black: -1, white: -1, lead: "", ahead: "" };
  let evalPaintRoom = "";
  let evalWasPlayer = false;

  function applyEvalCollapsed() {
    const panel = document.getElementById("evalPanel");
    const toggle = document.getElementById("evalToggle");
    if (!panel) return;
    panel.classList.toggle("is-collapsed", Boolean(evalCollapsed));
    if (toggle) toggle.setAttribute("aria-expanded", evalCollapsed ? "false" : "true");
  }

  function setEvalCollapsed(collapsed, { auto = false } = {}) {
    evalCollapsed = Boolean(collapsed);
    applyEvalCollapsed();
    window.clearTimeout(evalCollapseTimer);
    if (!evalCollapsed && room?.is_player && !auto) {
      evalCollapseTimer = window.setTimeout(() => {
        evalCollapsed = true;
        applyEvalCollapsed();
      }, 20000);
    }
  }

  // 「再来一局」换边方式：只有坐着的玩家、且对面不是真人时才能改。
  // 真人对局里这一行不出现，规则始终按插件配置走。
  function renderRematchChoice() {
    const wrap = document.getElementById("rematchChoice");
    if (!wrap) return;
    const show = Boolean(room) && isDuelGame(room) && Boolean(room.side_rotation?.configurable);
    wrap.hidden = !show;
    if (!show) return;
    const mode = room.side_rotation?.mode === "fixed" ? "fixed" : "auto";
    wrap.querySelectorAll("[data-rotation]").forEach((btn) => {
      const selected = btn.getAttribute("data-rotation") === mode;
      btn.classList.toggle("is-active", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
      btn.disabled = busy;
    });
  }

  // —— 房间内投票换游戏 ——
  // 可选玩法、通过门槛、冷却都由后端算好下发，这里只负责展示与发请求。
  function renderGameVote() {
    const panel = document.getElementById("gameVotePanel");
    if (!panel) return;
    const games = Array.isArray(room?.switchable_games) ? room.switchable_games : [];
    if (!room || !room.game_vote_enabled || !games.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const vote = room.game_vote || null;
    const idle = document.getElementById("gameVoteIdle");
    const active = document.getElementById("gameVoteActive");
    const headline = document.getElementById("gameVoteHeadline");
    const hint = document.getElementById("gameVoteHint");
    const inPlay = room.status === "active" || room.status === "paused";
    const allowedNow = !inPlay || Boolean(room.game_vote_allow_while_playing);
    const now = Number(room.server_time) || Date.now() / 1000;
    const cooldownLeft = Math.max(
      0,
      Math.ceil(Number(room.game_vote_cooldown_until || 0) - now),
    );

    idle.hidden = Boolean(vote);
    active.hidden = !vote;

    if (!vote) {
      headline.textContent = "一起投票决定下一款玩法";
      // 换可选玩法时才重建下拉，避免每秒轮询把用户的选择冲掉
      const select = document.getElementById("gameVoteTarget");
      const signature = games.map((g) => `${g.key}:${g.label}`).join(",");
      if (select && select.dataset.signature !== signature) {
        const previous = select.value;
        select.replaceChildren();
        games.forEach((g) => {
          const option = document.createElement("option");
          option.value = g.key;
          option.textContent = g.label;
          select.appendChild(option);
        });
        if (previous && games.some((g) => g.key === previous)) select.value = previous;
        select.dataset.signature = signature;
      }
      const propose = document.getElementById("gameVotePropose");
      const blocked = busy || !allowedNow || cooldownLeft > 0;
      if (propose) propose.disabled = blocked;
      hint.textContent = !allowedNow
        ? "对局进行中，等这一局结束后再发起换游戏投票。"
        : cooldownLeft > 0
          ? `换游戏投票冷却中，还要等 ${cooldownLeft} 秒。`
          : "达到所需票数后立即切换到新玩法，座位与房间链接保持不变。";
      return;
    }

    const target = games.find((g) => g.key === vote.target_game);
    const targetLabel = target?.label || vote.target_game || "新玩法";
    const required = Number(vote.required) || 1;
    const inFavor = Number(vote.votes_for) || 0;
    const against = Number(vote.votes_against) || 0;
    const left = Math.max(0, Math.ceil(Number(vote.expires_at || 0) - now));
    headline.textContent = `投票中：换到《${targetLabel}》`;
    document.getElementById("gameVoteSummary").textContent =
      `${vote.proposer_name || "有人"} 发起 · 赞成 ${inFavor} / 需 ${required}` +
      (against ? ` · 反对 ${against}` : "") +
      ` · 剩 ${left} 秒`;

    const forBtn = document.getElementById("gameVoteFor");
    const againstBtn = document.getElementById("gameVoteAgainst");
    const cancelBtn = document.getElementById("gameVoteCancel");
    if (forBtn) {
      forBtn.disabled = busy || vote.my_vote === "for";
      forBtn.classList.toggle("is-active", vote.my_vote === "for");
    }
    if (againstBtn) {
      againstBtn.disabled = busy || vote.my_vote === "against";
      againstBtn.classList.toggle("is-active", vote.my_vote === "against");
    }
    if (cancelBtn) cancelBtn.hidden = !vote.is_proposer;
    hint.textContent = vote.is_proposer
      ? "你是提案人，可以随时撤回这条提案。"
      : "赞成票达到所需数量后，房间会立即换到新玩法。";
  }

  async function proposeGameVote() {
    if (busy || !room) return;
    const select = document.getElementById("gameVoteTarget");
    const target = select ? String(select.value || "") : "";
    if (!target) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "game/vote/propose", {
        visitor_token: visitorToken,
        game_type: target,
      });
      setRoom(data.room);
      showToast("已发起换游戏投票");
    } catch (error) {
      showToast(error?.message || "发起投票失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function castGameVote(approve) {
    if (busy || !room || !room.game_vote) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "game/vote/cast", {
        visitor_token: visitorToken,
        approve: Boolean(approve),
      });
      setRoom(data.room);
    } catch (error) {
      showToast(error?.message || "投票失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function cancelGameVote() {
    if (busy || !room || !room.game_vote) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "game/vote/cancel", {
        visitor_token: visitorToken,
      });
      setRoom(data.room);
      showToast("已撤回换游戏提案");
    } catch (error) {
      showToast(error?.message || "撤回失败");
    } finally {
      busy = false;
      render();
    }
  }

  // —— 开局「换边提醒」：每局开始时告诉玩家这一局执什么颜色 ——
  const SIDE_BANNER_MS = 3600;

  function hideSideBanner() {
    const banner = document.getElementById("sideBanner");
    if (!banner) return;
    banner.classList.remove("show");
    window.clearTimeout(sideBannerTimer);
    sideBannerTimer = window.setTimeout(() => { banner.hidden = true; }, 320);
  }

  function showSideBanner(side, first, note) {
    const banner = document.getElementById("sideBanner");
    const stone = document.getElementById("sideBannerStone");
    const title = document.getElementById("sideBannerTitle");
    const noteEl = document.getElementById("sideBannerNote");
    if (!banner || !stone || !title || !noteEl) return;
    const tone = side === "red" ? "red" : (side === "white" ? "white" : "black");
    stone.className = `side-banner-stone ${tone}`;
    title.textContent = `你执${sideLabel(side)} · ${first ? "先行" : "后行"}`;
    noteEl.textContent = note;
    banner.hidden = false;
    window.clearTimeout(sideBannerTimer);
    // 从 hidden 切到可见要给浏览器一帧，动画才会生效
    void banner.offsetWidth;
    banner.classList.add("show");
    sideBannerTimer = window.setTimeout(hideSideBanner, SIDE_BANNER_MS);
  }

  function maybeShowSideBanner() {
    if (!room) return;
    const inGame = isDuelGame(room)
      && room.is_player
      && room.status === "active"
      && Boolean(room.game);
    const side = inGame ? mySide() : "";
    // 还没开局时 key 留空：这样「刚坐下→开局」也能正常弹，不会被当成已经在局中
    const key = side
      ? `${room.game_type}:${Number(room.score?.games || 0)}:${side}`
      : "";
    if (!sideBannerPrimed) {
      // 进入页面时如果已经在局中，不补弹（避免每次刷新都弹一次）
      sideBannerPrimed = true;
      sideBannerKey = key;
      return;
    }
    if (!key || key === sideBannerKey) return;
    sideBannerKey = key;
    const firstSide = room.game_type === "xiangqi" ? "red" : "black";
    const otherSide = side === "red"
      ? "black"
      : side === "black"
        ? "white"
        : side === "white"
          ? "black"
          : "red";
    const otherSeat = roomSeats().find((seat) => seat.side === otherSide);
    const otherLabel = otherSeat
      ? (otherSeat.is_ai
        ? "花火"
        : (otherSeat.display_name || "").trim() || "对手")
      : (hasHumanOpponent(room) ? "对手" : "花火");
    const modeText = room.side_rotation?.mode === "fixed" ? "保持执色" : "每局换边";
    showSideBanner(
      side,
      side === firstSide,
      `${otherLabel}执${sideLabel(otherSide)} · ${modeText}`
    );
  }

  // 围棋实时胜率面板：黑/白百分比 + 目差 + 提子进度
  function renderEvalPanel() {
    const panel = document.getElementById("evalPanel");
    const actions = document.getElementById("weiqiActions");
    const isWeiqi = room?.game_type === "weiqi";
    const isOthello = room?.game_type === "othello";
    // 只有「子数/目数能直接换算成胜率」的棋类才给胜率条：
    // 五子棋、井字棋的胜负来自连成一线，没有连续量，硬套胜率反而误导。
    const supported = isWeiqi || isOthello;
    if (panel) panel.hidden = !supported;
    if (actions) actions.hidden = !isWeiqi;
    if (!supported || !panel) return;
    // 换了房间就清掉缓存，避免旧房间的数值把新房间的条形图卡住不动
    if (evalPaintRoom !== room?.room_id) {
      evalPaintRoom = room?.room_id || "";
      evalPaint.black = -1;
      evalPaint.white = -1;
      evalPaint.lead = "";
      evalPaint.ahead = "";
    }
    // 首次出现时按身份决定默认状态，之后尊重用户自己的选择
    if (room?.is_player) {
      // 观众中途入座：自动收起，别让条一直在思考时晃
      if (!evalWasPlayer) {
        evalWasPlayer = true;
        evalCollapsed = true;
        window.clearTimeout(evalCollapseTimer);
      }
    } else {
      evalWasPlayer = false;
    }
    if (evalCollapsed === null) evalCollapsed = Boolean(room?.is_player);
    applyEvalCollapsed();
    const data = room.game?.eval || {};
    const black = Math.max(0, Math.min(100, Number(data.black ?? 50)));
    const white = Math.max(0, Math.min(100, Number(data.white ?? (100 - black))));
    // A 方案：数字只取整，条形图也按整数百分比走，避免「心电图式」微小抖动
    const blackPct = Math.round(black);
    const whitePct = Math.round(white);
    if (blackPct !== evalPaint.black) {
      evalPaint.black = blackPct;
      const blackBar = document.getElementById("evalBlackBar");
      if (blackBar) blackBar.style.width = `${blackPct}%`;
      document.getElementById("evalBlack").textContent = `${blackPct}%`;
    }
    if (whitePct !== evalPaint.white) {
      evalPaint.white = whitePct;
      const whiteBar = document.getElementById("evalWhiteBar");
      if (whiteBar) whiteBar.style.width = `${whitePct}%`;
      document.getElementById("evalWhite").textContent = `${whitePct}%`;
    }
    const lead = Number(data.lead || 0);
    const unit = isWeiqi ? "目" : "子";
    // 围棋快照有 finished 字段；黑白棋用 winner/draw 表示终局，两者都收口到这里
    const ended = isWeiqi
      ? Boolean(room.game?.finished)
      : Boolean(room.game?.winner || room.game?.draw);
    const finishedText = room.game?.draw ? "和棋" : room.game?.winner === 1 ? "黑胜" : "白胜";
    const leadText = ended
      ? finishedText
      : lead > 0.5
      ? `黑领先 ${isWeiqi ? lead.toFixed(1) : Math.round(lead)} ${unit}`
      : lead < -0.5
      ? `白领先 ${isWeiqi ? Math.abs(lead).toFixed(1) : Math.round(Math.abs(lead))} ${unit}`
      : "形势接近";
    if (leadText !== evalPaint.lead) {
      evalPaint.lead = leadText;
      document.getElementById("evalLead").textContent = leadText;
    }
    // 只在明显领先时才给文字上色，50% 附近来回跳色比不动更烦
    const ahead = ended ? "" : blackPct >= 58 ? "black" : blackPct <= 42 ? "white" : "";
    if (ahead !== evalPaint.ahead) {
      evalPaint.ahead = ahead;
      panel.classList.toggle("is-black-ahead", ahead === "black");
      panel.classList.toggle("is-white-ahead", ahead === "white");
    }
    document.getElementById("evalNote").textContent = isWeiqi
      ? `中国规则数子 · 黑贴 ${room.game?.komi ?? 7.5} 目 · 未定区域按影响力估算`
      : `子数差估算 · 还剩 ${Number(data.empty ?? 0)} 格可下 · 空格越多波动越大`;
    const summary = document.getElementById("weiqiSummary");
    if (summary && isWeiqi) {
      const moves = Number(room.game?.move_count || 0);
      // 路数已经在上面的「棋盘路数」卡片里写着了，这里只说手数与轮次
      summary.textContent = room.status === "active" && room.game
        ? `第 ${moves + 1} 手 · 轮到${room.game.turn === 1 ? "黑" : "白"}方`
        : `已下 ${moves} 手 · ${statusLabel(room.status)}`;
    }
    const passButton = document.getElementById("weiqiPassAction");
    if (passButton) {
      const myTurn = room.status === "active"
        && Boolean(room.is_player)
        && room.game?.turn === myColor()
        && !busy;
      passButton.disabled = !myTurn;
      // 轮到自己时才点亮：实心绿 + 外发光，避免「停一手」藏在角落没人注意到
      passButton.classList.toggle("is-ready", myTurn);
      passButton.title = myTurn ? "本手不下，选择停一手" : "只有轮到你时才能停手";
    }
    const resignButton = document.getElementById("weiqiResignAction");
    if (resignButton) {
      // 认输不要求轮到自己：对局进行中随时可投子
      const canResign = room.status === "active" && Boolean(room.is_player) && !busy;
      resignButton.disabled = !canResign;
      resignButton.classList.toggle("is-ready", canResign);
    }
  }

  // 对局双方：棋盘上方显示「黑子是 X / 白子是 X」，头像复用座位面板的缓存头像
  const duelSeatPaint = { a: "", b: "" };
  let duelSeatPaintRoom = "";

  // 围棋盘路：首位入座的玩家能在开局前换 9/13/19 路，换完空棋盘立刻重铺
  let weiqiBoardSending = false;

  function renderWeiqiBoard() {
    const panel = document.getElementById("weiqiBoardPanel");
    if (!panel) return;
    const isWeiqi = room?.game_type === "weiqi";
    panel.hidden = !isWeiqi;
    if (!isWeiqi) return;
    const info = room?.weiqi || {};
    const size = Number(info.size || room?.game?.size || 13);
    const komi = Number(info.komi ?? room?.game?.komi ?? 7.5);
    const text = document.getElementById("weiqiBoardText");
    if (text) text.textContent = `${size} 路 · 黑贴 ${Number.isInteger(komi) ? komi.toFixed(1) : komi} 目`;
    const adjustable = Boolean(info.adjustable) && !weiqiBoardSending;
    const choices = document.getElementById("weiqiBoardChoices");
    if (choices) {
      choices.querySelectorAll("button").forEach((button) => {
        const active = Number(button.dataset.weiqiSize) === size;
        button.classList.toggle("is-active", active);
        button.disabled = !adjustable || active;
        button.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
    const hint = document.getElementById("weiqiBoardHint");
    const captures = room?.game?.captures || {};
    const blackCap = Number(captures.black || 0);
    const whiteCap = Number(captures.white || 0);
    const chipBlack = document.getElementById("captureBlack");
    const chipWhite = document.getElementById("captureWhite");
    if (chipBlack && chipBlack.textContent !== String(blackCap)) {
      chipBlack.textContent = String(blackCap);
    }
    if (chipWhite && chipWhite.textContent !== String(whiteCap)) {
      chipWhite.textContent = String(whiteCap);
    }
    chipBlack?.closest(".capture-chip")?.classList.toggle("is-live", blackCap > 0);
    chipWhite?.closest(".capture-chip")?.classList.toggle("is-live", whiteCap > 0);
    if (!hint) return;
    if (adjustable) {
      hint.textContent = Number(info.moves || 0) > 0
        ? "上一局已经结束：换路数会在下一局生效。"
        : "按你选的走向：换路数会立刻重铺空棋盘，落子后就不能再改。";
    } else if (Number(info.moves || 0) > 0) {
      hint.textContent = "对局已经开始，盘路只能在开局前调整。";
    } else if (room?.is_player) {
      hint.textContent = "只有最先入座的玩家可以调整盘路。";
    } else {
      hint.textContent = "入座后可以调整盘路（仅限最先入座的那位）。";
    }
  }

  async function changeWeiqiBoard(size) {
    if (weiqiBoardSending || busy) return;
    if (room?.game_type !== "weiqi") return;
    weiqiBoardSending = true;
    renderWeiqiBoard();
    try {
      const data = await request("POST", "weiqi/board", {
        visitor_token: visitorToken,
        size: Number(size),
      });
      setRoom(data.room);
      showToast(`棋盘已切到 ${Number(size)} 路`);
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法调整盘路");
    } finally {
      weiqiBoardSending = false;
      render();
    }
  }

  function duelSeatSideOrder() {
    // 象棋每局换先，用「红先黑后」排；其余棋类固定黑左白右
    return room?.game_type === "xiangqi" ? ["red", "black"] : ["black", "white"];
  }

  function renderDuelSeat(sideKey, seat, side, target) {
    const box = document.getElementById(`duelSeat${sideKey}`);
    if (!box) return;
    box.dataset.side = side;
    box.classList.toggle("is-empty", !seat);
    // 轮到这一方：只有对局进行中才点亮
    const turnSide = (() => {
      if (!room?.game || room.status !== "active") return "";
      const turn = room.game.turn;
      if (room.game_type === "xiangqi") return turn === "red" || turn === 1 ? "red" : "black";
      return Number(turn) === 1 ? "black" : "white";
    })();
    box.classList.toggle("is-active", Boolean(side) && turnSide === side);
    const tag = document.getElementById(`duelSeat${sideKey}Tag`);
    if (tag) tag.textContent = sideLabel(side);
    const nameEl = document.getElementById(`duelSeat${sideKey}Name`);
    const name = !seat
      ? "空位"
      : seat.is_ai
      ? "花火"
      : (String(seat.display_name || "").trim() || `${seat.number}号`);
    if (nameEl && nameEl.textContent !== name) nameEl.textContent = name;
    // 头像只在「座位/昵称/头像地址」变化时重绘，避免每秒轮询都重建 img
    const avatarKey = seat
      ? `${seat.number}|${seat.is_ai ? 1 : 0}|${seat.avatar_url || ""}|${name}`
      : "";
    if (duelSeatPaint[target] === avatarKey) return;
    duelSeatPaint[target] = avatarKey;
    const avatar = document.getElementById(`duelSeat${sideKey}Avatar`);
    if (!avatar) return;
    if (!seat) {
      avatar.classList.add("is-empty");
      avatar.textContent = "?";
      return;
    }
    avatar.classList.remove("is-empty");
    // 复用座位面板的头像节点（QQ 头像 / AI 首字占位都由它处理）
    avatar.replaceChildren(ucSeatAvatarNode(seat.number, "small"));
  }

  function renderDuelSeats() {
    const bar = document.getElementById("duelSeats");
    if (!bar) return;
    const duel = isDuelGame(room) && room.status !== "closed";
    bar.hidden = !duel;
    if (!duel) return;
    if (duelSeatPaintRoom !== room?.room_id) {
      duelSeatPaintRoom = room?.room_id || "";
      duelSeatPaint.a = "";
      duelSeatPaint.b = "";
    }
    const seats = roomSeats();
    const [firstSide, secondSide] = duelSeatSideOrder();
    let firstSeat = seats.find((seat) => seat.side === firstSide) || null;
    let secondSeat = seats.find((seat) => seat.side === secondSide) || null;
    // 还没开局时端上可能尚未写 side（管理台「安排玩家」只占座不分色），按座位顺序兜底
    if (!firstSeat && !secondSeat && seats.length) {
      firstSeat = seats[0] || null;
      secondSeat = seats[1] || null;
    }
    renderDuelSeat("A", firstSeat, firstSide, "a");
    renderDuelSeat("B", secondSeat, secondSide, "b");
  }

  /* ============================================================
     棋类结算弹窗：获胜后弹「分享战报 / 通知到群」，制造分享欲
     ============================================================ */
  function boardGameIcon(gt) {
    return { gomoku: "⚫⚪", othello: "🌗", xiangqi: "🐎", weiqi: "⚪" }[gt] || "♟️";
  }

  // 把「谁赢了」映射成一句话 + 名字 + 执方（复用座位 side；单人历史房间走 human_color 兜底）
  function buildBoardResult(target = room) {
    const game = target?.game || {};
    const gt = target?.game_type;
    const seats = roomSeats(target);
    const draw = !!game.draw;
    const winner = game.winner;
    const sideTextOf = (side) => {
      if (!side) return "";
      return gt === "xiangqi"
        ? (side === "red" ? "红" : "黑")
        : (side === "black" ? "黑" : "白");
    };
    let title = "平局";
    let badge = "🤝";
    let winnerName = "";
    let winnerSideText = "";
    let loserName = "";
    let loserSideText = "";
    // 终局快照（服务端 _finish_game 冻结的胜负双方）：玩家都退席后，座位里已经
    // 查不到胜者，单靠 human_color 兜底会把真人胜者误判成「花火」，所以优先读它。
    const boardResult = target?.board_result || null;
    if (!draw && winner !== null && winner !== undefined && winner !== 0 && winner !== "") {
      let winnerSide = "";
      if (gt === "xiangqi") winnerSide = winner;
      else winnerSide = winner === 1 ? "black" : "white";
      winnerSideText = sideTextOf(winnerSide);
      const winnerSeat = seats.find((s) => s.side === winnerSide) || null;
      badge = "🏆";
      if (winnerSeat) {
        winnerName = winnerSeat.is_ai
          ? "花火"
          : ((winnerSeat.display_name || "").trim() || `${winnerSeat.number}号`);
        title = winnerSeat.is_ai
          ? "花火 获胜"
          : (isMySeat(winnerSeat) ? "你赢了" : `${winnerName} 获胜`);
      } else if (boardResult && boardResult.winner_name) {
        winnerName = boardResult.winner_name;
        title = `${winnerName} 获胜`;
      } else {
        // 单人历史房间兜底：human_color / human_side 判胜负
        let humanWon;
        if (gt === "xiangqi") humanWon = winner === game.human_side;
        else humanWon = Number(winner) === Number(game.human_color);
        winnerName = humanWon ? "玩家" : "花火";
        title = humanWon ? "玩家获胜" : "花火 获胜";
      }
      // 败者：优先终局快照，否则从对家座位反推
      if (boardResult && boardResult.loser_name) {
        loserName = boardResult.loser_name;
        loserSideText = sideTextOf(boardResult.loser_side || "");
      } else if (winnerSeat) {
        const loserSeat = seats.find((s) => s !== winnerSeat) || null;
        if (loserSeat) {
          loserName = loserSeat.is_ai
            ? "花火"
            : ((loserSeat.display_name || "").trim() || `${loserSeat.number}号`);
          loserSideText = sideTextOf(loserSeat.side || "");
        }
      }
    }
    const mySideText = target?.is_player ? sideTextOf(mySide(target)) : "";
    const moveCount = Number(game.move_count || 0);
    const opponent = hasAiOpponent(target) ? "花火" : (hasHumanOpponent(target) ? "对手" : "");
    // 平局没有胜负方，但战报必须说清「谁跟谁下平的」：优先用服务端快照，
    // 座位在玩家退席后就查不到了，快照才是可靠来源。
    let drawNames = "";
    if (draw) {
      drawNames = String(boardResult?.draw_names || "").trim();
      if (!drawNames) {
        drawNames = seats.slice(0, 2).map((seat) => {
          const sideText = sideTextOf(seat.side || "");
          const name = seat.is_ai
            ? "花火"
            : ((seat.display_name || "").trim() || `${seat.number}号`);
          return sideText ? `${name}（执${sideText}）` : name;
        }).join(" vs ");
      }
    }
    return {
      game_type: gt,
      label: gameLabel(),
      icon: boardGameIcon(gt),
      title,
      badge,
      winner_name: winnerName,
      winner_side: winnerSideText,
      loser_name: loserName,
      loser_side: loserSideText,
      draw_names: drawNames,
      draw,
      move_count: moveCount,
      my_side: mySideText,
      opponent,
      board: game.board || null,
      size: game.size || (Array.isArray(game.board) ? game.board.length : 0),
      kind: game.kind || gt,
    };
  }

  // 在指定方形区域里画终局棋盘缩略图（弹窗与战报海报共用）
  function paintBoardThumb(c, result, px, py, size) {
    const cells = result.board || [];
    const n = cells.length;
    if (!n) {
      c.fillStyle = "#d4a85f";
      c.fillRect(px, py, size, size);
      return;
    }
    const gt = result.game_type;
    if (gt === "xiangqi") {
      const cols = (cells[0] || []).length || 9;
      const rows = n;
      const m = size * 0.07;
      const gx = (size - m * 2) / (cols - 1);
      const gy = (size - m * 2) / (rows - 1);
      c.fillStyle = "#d7a85d";
      c.fillRect(px, py, size, size);
      c.strokeStyle = "#563c23";
      c.lineWidth = Math.max(1, size / 220);
      for (let r = 0; r < rows; r += 1) {
        const y = py + m + r * gy;
        c.beginPath(); c.moveTo(px + m, y); c.lineTo(px + size - m, y); c.stroke();
      }
      for (let col = 0; col < cols; col += 1) {
        const x = px + m + col * gx;
        c.beginPath(); c.moveTo(x, py + m);
        if (col === 0 || col === cols - 1) c.lineTo(x, py + size - m);
        else { c.lineTo(x, py + m + 4 * gy); c.moveTo(x, py + m + 5 * gy); c.lineTo(x, py + size - m); }
        c.stroke();
      }
      const labels = { K: "帅", A: "仕", B: "相", N: "马", R: "车", C: "炮", P: "兵", k: "将", a: "士", b: "象", n: "马", r: "车", c: "炮", p: "卒" };
      // 棋子标签临时改用 middle 基线，循环结束后恢复默认值，避免污染后续海报文字
      const previousBaseline = c.textBaseline;
      cells.forEach((row, r) => row.forEach((piece, col) => {
        if (piece === ".") return;
        const x = px + m + col * gx;
        const y = py + m + r * gy;
        const isRed = piece === piece.toUpperCase();
        const rad = Math.min(gx, gy) * 0.38;
        c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2);
        c.fillStyle = "#f1d49a"; c.fill();
        c.strokeStyle = isRed ? "#8b2b24" : "#3a3a3a"; c.lineWidth = Math.max(1, size / 200); c.stroke();
        c.fillStyle = isRed ? "#8b2b24" : "#1e2220";
        c.font = `700 ${Math.floor(rad * 1.1)}px "Noto Serif SC","Songti SC",serif`;
        c.textAlign = "center"; c.textBaseline = "middle";
        c.fillText(labels[piece] || piece, x, y + 1);
      }));
      c.textBaseline = previousBaseline;
      return;
    }
    if (gt === "othello") {
      const cell = size / n;
      c.fillStyle = "#27754f";
      c.fillRect(px, py, size, size);
      c.strokeStyle = "rgba(14, 51, 34, .78)";
      c.lineWidth = Math.max(1, size / 200);
      for (let i = 0; i <= n; i += 1) {
        const x = px + i * cell;
        const y = py + i * cell;
        c.beginPath(); c.moveTo(x, py); c.lineTo(x, py + size); c.stroke();
        c.beginPath(); c.moveTo(px, y); c.lineTo(px + size, y); c.stroke();
      }
      cells.forEach((row, r) => row.forEach((v, col) => {
        if (!v) return;
        const x = px + col * cell + cell / 2;
        const y = py + r * cell + cell / 2;
        c.beginPath(); c.arc(x, y, cell * 0.4, 0, Math.PI * 2);
        if (v === 1) { c.fillStyle = "#1a1a1a"; c.fill(); }
        else { c.fillStyle = "#f4f4f2"; c.fill(); c.strokeStyle = "#9aa09b"; c.lineWidth = 1; c.stroke(); }
      }));
      return;
    }
    // gomoku / weiqi：网格 + 黑白子
    // 缩略图固定用浅色木纹底（海报背景恒为深色，主题色板在暗色下会跟背景糊成一团，
    // 只剩孤零零的网格线，看起来像「划线不完整 / 乱出线」）。
    const palette = {
      gomoku: { board: "#d4a85f", line: "#5d472c", blackStone: "#242724", whiteStone: "#f7f8f5", whiteEdge: "#9da39e" },
      weiqi: { board: "#dcc089", line: "#6b5636", blackStone: "#22251f", whiteStone: "#fbfcf8", whiteEdge: "#9aa19b" },
    }[gt] || { board: "#d4a85f", line: "#5d472c", blackStone: "#242724", whiteStone: "#f7f8f5", whiteEdge: "#9da39e" };
    const gap = (size - size * 0.1) / (n - 1);
    const m = size * 0.05;
    c.fillStyle = palette.board;
    c.fillRect(px, py, size, size);
    c.strokeStyle = palette.line;
    c.lineWidth = Math.max(1, size / 240);
    for (let i = 0; i < n; i += 1) {
      const x = px + m + i * gap;
      const y = py + m + i * gap;
      c.beginPath(); c.moveTo(px + m, y); c.lineTo(px + size - m, y); c.stroke();
      c.beginPath(); c.moveTo(x, py + m); c.lineTo(x, py + size - m); c.stroke();
    }
    cells.forEach((row, r) => row.forEach((v, col) => {
      if (!v) return;
      const x = px + m + col * gap;
      const y = py + m + r * gap;
      c.beginPath(); c.arc(x, y, gap * 0.45, 0, Math.PI * 2);
      if (v === 1) { c.fillStyle = palette.blackStone; c.fill(); }
      else { c.fillStyle = palette.whiteStone; c.fill(); c.strokeStyle = palette.whiteEdge; c.lineWidth = 1; c.stroke(); }
    }));
  }

  function drawBoardResultThumb(result) {
    const canvas = document.getElementById("boardResultBoard");
    if (!canvas) return;
    const c = canvas.getContext("2d");
    const W = canvas.width;
    c.clearRect(0, 0, W, W);
    paintBoardThumb(c, result, 0, 0, W);
  }

  function showBoardResult(result) {
    const overlay = document.getElementById("boardResultOverlay");
    if (!overlay) return;
    const badgeEl = document.getElementById("boardResultBadge");
    const titleEl = document.getElementById("boardResultTitle");
    const messageEl = document.getElementById("boardResultMessage");
    const announceBtn = document.getElementById("boardResultAnnounce");
    if (badgeEl) badgeEl.textContent = result.badge || "🏆";
    if (titleEl) {
      titleEl.textContent = result.title || "本局结束";
      titleEl.classList.toggle("is-undercover", false);
      titleEl.classList.toggle("is-whiteboard", false);
    }
    const parts = [result.label];
    if (result.my_side) parts.push(`你执${result.my_side}`);
    if (result.opponent) parts.push(`对手：${result.opponent}`);
    parts.push(`共 ${result.move_count} 手`);
    if (messageEl) messageEl.textContent = parts.join(" · ");
    const recapBox = document.getElementById("boardResultRecap");
    const recapBtn = document.getElementById("boardResultRecapBtn");
    if (recapBtn) { recapBtn.hidden = false; recapBtn.disabled = false; recapBtn.textContent = "✨ 花火复盘"; }
    if (recapBox) { recapBox.hidden = true; recapBox.textContent = ""; }
    if (announceBtn) {
      // 观众没有群发权限（后端会 403），干脆不显示
      announceBtn.hidden = !room?.is_player;
      // 花火获胜已自动通报过的这一局，「通知到群」置灰（再点会重复刷群）
      if (room?.board_announced) {
        announceBtn.disabled = true;
        announceBtn.textContent = "✅ 已通知（本局一次）";
      } else {
        announceBtn.disabled = false;
        announceBtn.textContent = "📢 通知到群";
      }
    }
    drawBoardResultThumb(result);
    // 彩带
    const confetti = document.getElementById("boardResultConfetti");
    if (confetti) {
      confetti.innerHTML = "";
      const colors = ["var(--green)", "var(--red)", "var(--gold)", "#4f8ef7", "#c084fc"];
      for (let i = 0; i < 28; i += 1) {
        const piece = document.createElement("i");
        piece.className = "uc-confetti";
        piece.style.left = `${(Math.random() * 100).toFixed(2)}%`;
        piece.style.setProperty("--cf-color", colors[i % colors.length]);
        piece.style.setProperty("--cf-drift", `${(Math.random() * 120 - 60).toFixed(1)}px`);
        piece.style.animationDelay = `${(Math.random() * 1.6).toFixed(2)}s`;
        piece.style.animationDuration = `${(2.4 + Math.random() * 1.8).toFixed(2)}s`;
        confetti.appendChild(piece);
      }
    }
    const card = document.getElementById("boardResultCard");
    if (card) {
      card.style.animation = "none";
      void card.offsetWidth;
      card.style.animation = "";
    }
    overlay.hidden = false;
  }

  function renderBoardResult() {
    const overlay = document.getElementById("boardResultOverlay");
    if (!overlay) return;
    const finished = isDuelGame(room) && room.status === "finished" && !!room.game;
    if (!finished) {
      if (boardResultShownKey) {
        boardResultShownKey = "";
        boardLastResult = null;
        if (!overlay.hidden) overlay.hidden = true;
      }
      return;
    }
    const key = `${room.game_type}:${Number(room.score?.games || 0)}`;
    if (boardResultShownKey === key) return;
    boardResultShownKey = key;
    boardLastResult = buildBoardResult(room);
    showBoardResult(boardLastResult);
  }

  // 棋类「分享战报」PNG 卡片：头部战报标题 + 大号胜负 + 终局棋盘缩略图 + 底部落款
  // 尺寸跟服务端 t2i 海报对齐（720 宽、近方形、棋盘 410）：同一局比赛，前端生成的
  // 和「通知到群」发出去的那张长得一样，不再是前端瘦长、服务端方正的两种版式。
  async function boardSharePosterUrl(result) {
    if (!result) return "";
    const scale = 2;
    const W = 720;
    const H = 720;
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    const c = cv.getContext("2d");
    c.scale(scale, scale);
    const font = (bold, px) => `${bold ? "bold " : ""}${px}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    const rr = (x, y, w, h, r) => {
      c.beginPath(); c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    };
    // 背景：深色暖调渐变 + 顶部辉光
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#1d3429"); g.addColorStop(1, "#101c16");
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    const glow = c.createRadialGradient(W / 2, 0, 10, W / 2, 0, 460);
    glow.addColorStop(0, "rgba(125, 211, 158, .16)"); glow.addColorStop(1, "rgba(125, 211, 158, 0)");
    c.fillStyle = glow; c.fillRect(0, 0, W, H);
    // 顶部横幅（高度按 720 方形版式收窄，给棋盘留够呼吸空间）
    const hg = c.createLinearGradient(0, 0, W, 150);
    hg.addColorStop(0, "#1f5a41"); hg.addColorStop(1, "#143b2c");
    c.fillStyle = hg; c.fillRect(0, 0, W, 150);
    c.fillStyle = "#7fd0aa"; c.fillRect(0, 146, W, 4);
    // 左右边距统一 46，与服务端海报（padding 32px 46px）对齐
    const M = 46;
    c.textAlign = "left";
    c.fillStyle = "#9fd6bc"; c.font = font(false, 20);
    c.fillText(`${result.icon || "♟️"} ${result.label} · 单局战报`, M, 46);
    c.fillStyle = "#ffffff";
    // 分享出去的图要给「胜者 vs 败者」：结算弹窗里「你赢了」对转发出去的人毫无意义，
    // 这里用真实昵称当大标题（平局除外）。
    const titleText = result.draw
      ? "平局"
      : (result.winner_name ? `${result.winner_name} 获胜` : (result.title || "本局结束"));
    const titleMaxW = W - M * 2;
    let titlePx = 48;
    c.font = font(true, titlePx);
    // 玩家昵称过长时逐档缩字号，仍超宽则截断加省略号，避免战报图「显示不全」
    while (titlePx > 24 && c.measureText(titleText).width > titleMaxW) {
      titlePx -= 4;
      c.font = font(true, titlePx);
    }
    c.fillText(truncatePosterText(c, titleText, titleMaxW), M, 110);
    // 副信息行
    c.fillStyle = "#cfe6d8"; c.font = font(false, 17);
    const sub = [];
    if (result.my_side) sub.push(`你执${result.my_side}`);
    if (result.opponent) sub.push(`对手：${result.opponent}`);
    sub.push(`共 ${result.move_count} 手`);
    c.fillText(sub.join(" · "), M, 178);
    // 败者单独一行：分享出去时谁赢谁输一眼看清；平局则写双方是谁
    if (result.draw) {
      if (result.draw_names) {
        c.fillStyle = "#e8b58a";
        c.fillText(
          truncatePosterText(c, `双方：${result.draw_names}`, titleMaxW),
          M,
          204,
        );
      }
    } else if (result.loser_name) {
      c.fillStyle = "#e8b58a";
      const loserText = `败方：${result.loser_name}` + (result.loser_side ? ` · 执${result.loser_side}` : "");
      c.fillText(truncatePosterText(c, loserText, titleMaxW), M, 204);
    }
    // 终局棋盘缩略图（居中，圆角卡片）。尺寸与服务端 t2i 模板的 410px 棋盘一致
    const boardSize = 410;
    const bx = (W - boardSize) / 2;
    const by = 222;
    c.save();
    rr(bx - 10, by - 10, boardSize + 20, boardSize + 20, 18);
    c.fillStyle = "rgba(255,255,255,.06)"; c.fill();
    c.restore();
    paintBoardThumb(c, result, bx, by, boardSize);
    // 底部落款
    c.textAlign = "center";
    c.fillStyle = "#7fd0aa"; c.font = font(true, 18);
    c.fillText("花火陪你玩 · 再来一局，等你约", W / 2, H - 46);
    c.fillStyle = "rgba(207,230,216,.6)"; c.font = font(false, 13);
    c.fillText(new Date().toISOString().slice(0, 10), W / 2, H - 20);
    return cv.toDataURL("image/png");
  }

  function drawBoard() {
    // 新玩法有专属 DOM 舞台时花火通用棋盘会被隐藏；此时 room.game.board
    // 可能是对象数组（如迷你星际大富翁的格子表），不能按棋子棋盘再画一遍。
    if (!boardStage || boardStage.hidden) return;
    if (["turtle_soup", "pig_dice", "draw_guess", "blackjack", "undercover"].includes(room?.game_type)) return;
    if (room?.game_type === "weiqi") drawWeiqi();
    else if (room?.game_type === "xiangqi") drawXiangqi();
    else if (room?.game_type === "tictactoe") drawTicTacToe();
    else if (room?.game_type === "othello") drawOthello();
    else drawGomoku();
  }

  function drawOthello() {
    const size = board.width;
    const margin = 34;
    const cell = (size - margin * 2) / 8;
    context.clearRect(0, 0, size, size);
    // 棋盘底色：用户上传了图就用图（线画在图上，照样看得见）
    paintBoardBackdrop(context, size, size, "#27754f");
    context.strokeStyle = "rgba(14, 51, 34, .78)";
    context.lineWidth = 2;
    for (let index = 0; index <= 8; index += 1) {
      const position = margin + index * cell;
      context.beginPath(); context.moveTo(position, margin); context.lineTo(position, size - margin); context.stroke();
      context.beginPath(); context.moveTo(margin, position); context.lineTo(size - margin, position); context.stroke();
    }
    const cells = boardCells().map((row) => Array.isArray(row) ? row.slice() : row);
    if (pendingMove?.kind === "othello") {
      const flips = othelloFlips(cells, pendingMove.row, pendingMove.column, pendingMove.color);
      cells[pendingMove.row][pendingMove.column] = pendingMove.color;
      flips.forEach(([row, column]) => { cells[row][column] = pendingMove.color; });
    }
    // 3D 翻子波浪：沿落子点距离递延启动，形成一圈圈翻面的波浪
    const flipMap = new Map();
    othelloFlipAnims.forEach((anim) => flipMap.set(`${anim.row},${anim.col}`, anim));
    const now = performance.now();
    cells.forEach((row, rowIndex) => row.forEach((color, columnIndex) => {
      if (!color) return;
      const anim = flipMap.get(`${rowIndex},${columnIndex}`);
      let renderColor = color;
      let scaleX = 1;
      if (anim) {
        const rawT = (now - anim.start) / anim.duration;
        if (rawT < 0) renderColor = anim.fromColor;
        else if (rawT < 1) {
          const t = Math.max(0, Math.min(1, rawT));
          renderColor = t < 0.5 ? anim.fromColor : anim.toColor;
          scaleX = Math.max(0.06, Math.abs(Math.cos(t * Math.PI)));
        }
      }
      drawOthelloDisk(rowIndex, columnIndex, renderColor, margin, cell, scaleX);
    }));
    const legal = Array.isArray(room?.game?.legal_moves) ? room.game.legal_moves : [];
    if (!pendingMove && room.status === "active" && room.game.turn === myColor() && room.is_player) {
      legal.forEach(([row, column]) => {
        context.beginPath();
        context.arc(margin + (column + 0.5) * cell, margin + (row + 0.5) * cell, 5, 0, Math.PI * 2);
        context.fillStyle = "rgba(245, 250, 246, .52)";
        context.fill();
      });
    }
    const lastMove = pendingMove?.kind === "othello"
      ? [pendingMove.row, pendingMove.column]
      : room?.game?.last_move;
    if (Array.isArray(lastMove)) {
      const x = margin + (lastMove[1] + 0.5) * cell;
      const y = margin + (lastMove[0] + 0.5) * cell;
      context.beginPath();
      context.arc(x, y, cell * 0.46, 0, Math.PI * 2);
      context.strokeStyle = "#d69c3d";
      context.lineWidth = 4;
      context.stroke();
    }
  }

  function drawOthelloDisk(row, column, color, margin, cell, scaleX = 1) {
    const x = margin + (column + 0.5) * cell;
    const y = margin + (row + 0.5) * cell;
    const radius = cell * 0.39;
    if (scaleX < 0.999) {
      context.save();
      context.translate(x, y);
      context.scale(Math.max(0.06, scaleX), 1);
      context.translate(-x, -y);
    }
    const gradient = context.createRadialGradient(x - radius * 0.3, y - radius * 0.36, radius * 0.08, x, y, radius);
    if (color === 1) {
      gradient.addColorStop(0, "#555b56");
      gradient.addColorStop(1, "#111512");
    } else {
      gradient.addColorStop(0, "#ffffff");
      gradient.addColorStop(1, "#d8ddd8");
    }
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = gradient;
    context.fill();
    context.strokeStyle = color === 1 ? "#090c0a" : "#aab2ac";
    context.lineWidth = 1.5;
    context.stroke();
    if (scaleX < 0.999) context.restore();
  }

  function othelloFlips(cells, row, column, color) {
    const opponent = color === 1 ? 2 : 1;
    const directions = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
    const flips = [];
    directions.forEach(([dy, dx]) => {
      const line = [];
      let y = row + dy;
      let x = column + dx;
      while (y >= 0 && y < 8 && x >= 0 && x < 8 && cells[y][x] === opponent) {
        line.push([y, x]);
        y += dy;
        x += dx;
      }
      if (line.length && y >= 0 && y < 8 && x >= 0 && x < 8 && cells[y][x] === color) flips.push(...line);
    });
    return flips;
  }

  function drawTicTacToe() {
    const palette = getGamePalette("tictactoe");
    const size = board.width;
    const inset = 58;
    const playSize = size - inset * 2;
    const cell = playSize / 3;
    context.clearRect(0, 0, size, size);
    paintBoardBackdrop(context, size, size, palette.bg);
    context.strokeStyle = palette.line;
    context.lineWidth = 8;
    context.lineCap = "round";
    for (let index = 1; index < 3; index += 1) {
      const position = inset + index * cell;
      context.beginPath();
      context.moveTo(position, inset);
      context.lineTo(position, size - inset);
      context.stroke();
      context.beginPath();
      context.moveTo(inset, position);
      context.lineTo(size - inset, position);
      context.stroke();
    }
    const cells = boardCells().map((row) => Array.isArray(row) ? row.slice() : row);
    if (
      pendingMove?.kind === "tictactoe"
      && !cells?.[pendingMove.row]?.[pendingMove.column]
    ) {
      cells[pendingMove.row][pendingMove.column] = pendingMove.mark;
    }
    const lastMove = pendingMove?.kind === "tictactoe"
      ? [pendingMove.row, pendingMove.column]
      : room?.game?.last_move;
    if (Array.isArray(lastMove)) {
      context.fillStyle = palette.lastMoveHint;
      context.fillRect(
        inset + lastMove[1] * cell + 10,
        inset + lastMove[0] * cell + 10,
        cell - 20,
        cell - 20,
      );
    }
    cells.forEach((row, rowIndex) => row.forEach((mark, columnIndex) => {
      if (mark) drawTicTacToeMark(rowIndex, columnIndex, mark, inset, cell);
    }));
    const winLine = findTicTacToeWinLine(cells, room?.game?.winner);
    if (winLine) {
      const [[r1, c1], [r2, c2]] = winLine;
      drawWinBeam(inset + (c1 + 0.5) * cell, inset + (r1 + 0.5) * cell,
                  inset + (c2 + 0.5) * cell, inset + (r2 + 0.5) * cell, 14);
    }
  }

  function drawTicTacToeMark(row, column, mark, inset, cell) {
    const palette = getGamePalette("tictactoe");
    const centerX = inset + (column + 0.5) * cell;
    const centerY = inset + (row + 0.5) * cell;
    const radius = cell * 0.27;
    context.lineWidth = 15;
    context.lineCap = "round";
    if (mark === 1) {
      context.strokeStyle = palette.x;
      context.beginPath();
      context.moveTo(centerX - radius, centerY - radius);
      context.lineTo(centerX + radius, centerY + radius);
      context.moveTo(centerX + radius, centerY - radius);
      context.lineTo(centerX - radius, centerY + radius);
      context.stroke();
      return;
    }
    context.strokeStyle = palette.o;
    context.beginPath();
    context.arc(centerX, centerY, radius, 0, Math.PI * 2);
    context.stroke();
  }

  // ===== 棋类胜利金光连线（源自上游 0.3.0） =====
  function findGomokuWinLine(cells, winner) {
    if (!winner || !Array.isArray(cells) || cells.length !== 15) return null;
    const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (let r = 0; r < 15; r += 1) {
      for (let c = 0; c < 15; c += 1) {
        if (cells[r][c] !== winner) continue;
        for (const [dr, dc] of dirs) {
          const line = [[r, c]];
          let nr = r + dr, nc = c + dc;
          while (nr >= 0 && nr < 15 && nc >= 0 && nc < 15 && cells[nr][nc] === winner) {
            line.push([nr, nc]); nr += dr; nc += dc;
          }
          if (line.length >= 5) return [line[0], line[line.length - 1]];
        }
      }
    }
    return null;
  }

  function findTicTacToeWinLine(cells, winner) {
    if (!winner || !Array.isArray(cells) || cells.length !== 3) return null;
    const lines = [
      [[0,0],[0,2]], [[1,0],[1,2]], [[2,0],[2,2]],
      [[0,0],[2,0]], [[0,1],[2,1]], [[0,2],[2,2]],
      [[0,0],[2,2]], [[0,2],[2,0]],
    ];
    for (const [start, end] of lines) {
      const midR = (start[0] + end[0]) / 2;
      const midC = (start[1] + end[1]) / 2;
      if (cells[start[0]][start[1]] === winner && cells[midR][midC] === winner && cells[end[0]][end[1]] === winner) {
        return [start, end];
      }
    }
    return null;
  }

  function drawWinBeam(x1, y1, x2, y2, width = 10) {
    context.save();
    context.lineCap = "round";
    context.lineWidth = width;
    context.strokeStyle = "rgba(240, 185, 91, 0.92)";
    context.shadowColor = "rgba(240, 185, 91, 0.95)";
    context.shadowBlur = 18;
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
    context.lineWidth = width * 0.35;
    context.strokeStyle = "#fffbeb";
    context.stroke();
    context.restore();
  }

  function drawGomoku() {
    const palette = getGamePalette("gomoku");
    const size = board.width;
    const margin = 48;
    const gap = (size - margin * 2) / 14;
    context.clearRect(0, 0, size, size);
    paintBoardBackdrop(context, size, size, palette.board);
    context.strokeStyle = palette.line;
    context.lineWidth = 1.6;
    for (let index = 0; index < 15; index += 1) {
      const point = margin + index * gap;
      context.beginPath(); context.moveTo(margin, point); context.lineTo(size - margin, point); context.stroke();
      context.beginPath(); context.moveTo(point, margin); context.lineTo(point, size - margin); context.stroke();
    }
    context.fillStyle = palette.star;
    [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]].forEach(([row, column]) => {
      context.beginPath();
      context.arc(margin + column * gap, margin + row * gap, 4, 0, Math.PI * 2);
      context.fill();
    });
    const rawCells = boardCells();
    const cells = Array.isArray(rawCells) ? rawCells : [];
    cells.forEach((row, rowIndex) => {
      if (!Array.isArray(row)) return;
      row.forEach((color, columnIndex) => {
        if (color) drawGomokuStone(rowIndex, columnIndex, color, margin, gap);
      });
    });
    if (pendingMove?.kind === "gomoku" && !room?.game?.board?.[pendingMove.row]?.[pendingMove.column]) {
      drawGomokuStone(pendingMove.row, pendingMove.column, pendingMove.color, margin, gap);
    }
    const lastMove = pendingMove?.kind === "gomoku"
      ? [pendingMove.row, pendingMove.column]
      : room?.game?.last_move;
    if (Array.isArray(lastMove)) {
      context.beginPath();
      context.arc(margin + lastMove[1] * gap, margin + lastMove[0] * gap, 5, 0, Math.PI * 2);
      context.fillStyle = palette.lastMoveDot;
      context.fill();
    }
    const winLine = findGomokuWinLine(cells, room?.game?.winner);
    if (winLine) {
      const [[r1, c1], [r2, c2]] = winLine;
      drawWinBeam(margin + c1 * gap, margin + r1 * gap, margin + c2 * gap, margin + r2 * gap, 10);
    }
  }

  function drawGomokuStone(row, column, color, margin, gap) {
    const palette = getGamePalette("gomoku");
    const isBlack = color === 1;
    context.beginPath();
    context.arc(margin + column * gap, margin + row * gap, gap * 0.41, 0, Math.PI * 2);
    context.fillStyle = isBlack ? palette.blackStone : palette.whiteStone;
    context.fill();
    context.strokeStyle = isBlack ? palette.blackStone : palette.whiteEdge;
    context.lineWidth = 1.5;
    context.stroke();
  }

  // ===== 围棋：棋盘几何（棋盘线数随房间配置变化） =====
  function weiqiGeometry() {
    // 开局前还没有对局对象，也要按房间设置的路数画空棋盘
    const lines = Number(room?.game?.size || room?.weiqi?.size || 13);
    const margin = lines >= 19 ? 40 : lines >= 13 ? 46 : 56;
    const gap = (board.width - margin * 2) / (lines - 1);
    return { lines, margin, gap };
  }

  function hasNearbyStone(cells, row, column, radius) {
    for (let offsetRow = -radius; offsetRow <= radius; offsetRow += 1) {
      for (let offsetColumn = -radius; offsetColumn <= radius; offsetColumn += 1) {
        if (cells?.[row + offsetRow]?.[column + offsetColumn]) return true;
      }
    }
    return false;
  }

  // —— 提子可视化 ——
  // 后端在快照里给出被提棋子的坐标；这里按「手数变化」触发一段 1.5 秒的残影动画，
  // 并在落点旁边飘一个「提 N 子」气泡。纯前端 diff 不可靠（一次轮询可能合并两手），
  // 所以坐标一律以服务端为准。
  // ===== 中国象棋「將軍 / 絕殺」朱砂印章（源自上游 0.3.0） =====
  let xiangqiSealTimer = null;
  let xiangqiSealFadeTimer = null;
  let lastXiangqiSealKey = "";
  let replayOverride = null;  // 终局复盘当前步的盘面覆盖（null 表示显示实时盘面）
  let xiangqiPrevBoard = null;    // 上一帧棋盘，用于检测吃子
  let xiangqiCaptureFx = null;    // 吃子冲击波动画状态
  let xiangqiCaptureRaf = 0;      // 冲击波动画帧句柄
  let othelloPrevBoard = null;    // 黑白棋上一帧棋盘，用于检测翻子
  let othelloFlipAnims = [];      // 翻子波浪动画（每个子带波浪延迟）
  let othelloFlipRaf = 0;

  function boardCells() {
    if (replayOverride && Array.isArray(replayOverride.board)) return replayOverride.board;
    return room?.game?.board || [];
  }

  function findXiangqiGeneral(cells, side) {
    if (!Array.isArray(cells) || cells.length !== 10) return null;
    const target = side === "red" ? "K" : "k";
    for (let r = 0; r < 10; r += 1) {
      for (let c = 0; c < 9; c += 1) {
        if (cells[r]?.[c] === target) return [r, c];
      }
    }
    return null;
  }

  function isXiangqiSideInCheck(cells, side) {
    const pos = findXiangqiGeneral(cells, side);
    if (!pos) return false;
    const [kr, kc] = pos;
    const isRed = side === "red";
    const enemyR = isRed ? "r" : "R";
    const enemyC = isRed ? "c" : "C";
    const enemyN = isRed ? "n" : "N";
    const enemyP = isRed ? "p" : "P";
    const enemyK = isRed ? "k" : "K";
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [dr, dc] of dirs) {
      let r = kr + dr;
      let c = kc + dc;
      let screens = 0;
      while (r >= 0 && r < 10 && c >= 0 && c < 9) {
        const piece = cells[r]?.[c];
        if (piece && piece !== ".") {
          if (screens === 0) {
            if (piece === enemyR) return true;
            if (piece === enemyK && dc === 0) return true;
            screens = 1;
          } else {
            if (piece === enemyC) return true;
            break;
          }
        }
        r += dr; c += dc;
      }
    }
    const knightOffsets = [[-2,-1],[-2,1],[2,-1],[2,1],[-1,-2],[-1,2],[1,-2],[1,2]];
    for (const [dr, dc] of knightOffsets) {
      const nr = kr + dr, nc = kc + dc;
      if (nr < 0 || nr >= 10 || nc < 0 || nc >= 9) continue;
      if (cells[nr]?.[nc] !== enemyN) continue;
      const legR = Math.abs(dr) === 2 ? nr - Math.sign(dr) : nr;
      const legC = Math.abs(dc) === 2 ? nc - Math.sign(dc) : nc;
      if (cells[legR]?.[legC] === ".") return true;
    }
    if (isRed) {
      if (cells[kr - 1]?.[kc] === enemyP) return true;
      if (kr >= 5 && (cells[kr]?.[kc - 1] === enemyP || cells[kr]?.[kc + 1] === enemyP)) return true;
    } else {
      if (cells[kr + 1]?.[kc] === enemyP) return true;
      if (kr <= 4 && (cells[kr]?.[kc - 1] === enemyP || cells[kr]?.[kc + 1] === enemyP)) return true;
    }
    return false;
  }

  function hideXiangqiSeal() {
    window.clearTimeout(xiangqiSealTimer);
    window.clearTimeout(xiangqiSealFadeTimer);
    const seal = document.getElementById("xiangqiSeal");
    if (!seal) return;
    seal.hidden = true;
    seal.classList.remove("is-fading", "is-checkmate");
  }

  function showXiangqiSeal(isCheckmate = false) {
    const seal = document.getElementById("xiangqiSeal");
    if (!seal) return;
    window.clearTimeout(xiangqiSealTimer);
    window.clearTimeout(xiangqiSealFadeTimer);
    const text = document.getElementById("xiangqiSealText");
    const sub = document.getElementById("xiangqiSealSub");
    if (text) text.textContent = isCheckmate ? "絕殺" : "將軍";
    if (sub) sub.textContent = isCheckmate ? "CHECKMATE" : "CHECK";
    seal.className = `xiangqi-seal ${isCheckmate ? "is-checkmate" : ""}`;
    seal.hidden = false;
    const holdMs = isCheckmate ? 2500 : 1450;
    xiangqiSealTimer = window.setTimeout(() => {
      if (isLiteEffects()) { seal.hidden = true; return; }
      seal.classList.add("is-fading");
      xiangqiSealFadeTimer = window.setTimeout(() => {
        seal.hidden = true;
        seal.classList.remove("is-fading");
      }, 420);
    }, holdMs);
  }

  // ===== 象棋吃子检测：对比前后棋盘，找出被吃子的落点触发红金冲击波 =====
  // ===== 黑白棋翻子波浪检测：对比前后棋盘，按距落子点距离递延翻面 =====
  function syncOthelloFlipFx() {
    if (room?.game_type !== "othello") { othelloPrevBoard = null; othelloFlipAnims = []; return; }
    const board = room?.game?.board;
    if (!Array.isArray(board)) return;
    const snapshot = board.map((row) => Array.isArray(row) ? row.slice() : []);
    const prev = othelloPrevBoard;
    othelloPrevBoard = snapshot;
    if (!prev || prev.length !== snapshot.length || isLiteEffects()) return;
    const changed = [];
    for (let r = 0; r < snapshot.length; r += 1) {
      for (let c = 0; c < (snapshot[r]?.length || 0); c += 1) {
        if (prev[r]?.[c] && snapshot[r]?.[c] && prev[r][c] !== snapshot[r][c]) {
          changed.push({ row: r, col: c, fromColor: prev[r][c], toColor: snapshot[r][c] });
        }
      }
    }
    if (!changed.length) return;
    const lastMove = Array.isArray(room?.game?.last_move) ? room.game.last_move : null;
    const originRow = lastMove ? lastMove[0] : 3.5;
    const originCol = lastMove ? lastMove[1] : 3.5;
    const now = performance.now();
    othelloFlipAnims = changed.map((ch) => {
      const dist = Math.hypot(ch.row - originRow, ch.col - originCol);
      return { ...ch, start: now + Math.min(dist * 42, 260), duration: 360 };
    });
    if (!othelloFlipRaf) {
      const step = () => {
        othelloFlipRaf = 0;
        if (room?.game_type !== "othello") { othelloFlipAnims = []; return; }
        drawBoard();
        const maxEnd = othelloFlipAnims.reduce((m, a) => Math.max(m, a.start + a.duration), 0);
        if (performance.now() < maxEnd) othelloFlipRaf = window.requestAnimationFrame(step);
        else { othelloFlipAnims = []; drawBoard(); }
      };
      othelloFlipRaf = window.requestAnimationFrame(step);
    }
  }

  function syncXiangqiCaptureFx() {
    if (room?.game_type !== "xiangqi") { xiangqiPrevBoard = null; xiangqiCaptureFx = null; return; }
    const board = room?.game?.board;
    if (!Array.isArray(board)) return;
    const snapshot = board.map((row) => Array.isArray(row) ? row.slice() : []);
    const prev = xiangqiPrevBoard;
    xiangqiPrevBoard = snapshot;
    if (!prev || prev.length !== snapshot.length || isLiteEffects()) return;
    // 找出上一帧有子、这一帧空掉的格子（被吃的位置）
    const eaten = [];
    for (let r = 0; r < snapshot.length; r += 1) {
      for (let c = 0; c < (snapshot[r]?.length || 0); c += 1) {
        const before = prev[r]?.[c];
        const after = snapshot[r]?.[c];
        if (before && before !== "." && (!after || after === ".")) eaten.push([r, c]);
      }
    }
    if (!eaten.length) return;
    const [row, col] = eaten[0];
    const captured = prev[row][col];
    const major = "rncRNC".includes(String(captured));
    const sparks = Array.from({ length: 9 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 9 + (i % 2) * 0.18,
      speed: 0.42 + (i % 3) * 0.16,
      len: 0.12 + (i % 2) * 0.08,
      gold: i % 3 === 0,
    }));
    xiangqiCaptureFx = { row, col, major, sparks, start: performance.now(), duration: 620 };
    if (!xiangqiCaptureRaf) {
      const step = () => {
        xiangqiCaptureRaf = 0;
        if (room?.game_type !== "xiangqi") return;
        drawBoard();
        if (xiangqiCaptureFx && performance.now() - xiangqiCaptureFx.start < xiangqiCaptureFx.duration) {
          xiangqiCaptureRaf = window.requestAnimationFrame(step);
        } else {
          xiangqiCaptureFx = null;
          drawBoard();
        }
      };
      xiangqiCaptureRaf = window.requestAnimationFrame(step);
    }
  }

  function drawXiangqiCaptureFx(marginX, marginY, gapX, gapY) {
    if (!xiangqiCaptureFx || isLiteEffects()) return;
    const fx = xiangqiCaptureFx;
    const t = Math.max(0, Math.min(1, (performance.now() - fx.start) / fx.duration));
    const [dr, dc] = displayPoint(fx.row, fx.col);
    const cx = marginX + dc * gapX;
    const cy = marginY + dr * gapY;
    const easeOut = 1 - Math.pow(1 - t, 3);
    const alpha = Math.max(0, 1 - t);
    context.save();
    if (t < 0.35) {
      const flashAlpha = (1 - t / 0.35) * 0.52;
      const flashGrad = context.createRadialGradient(cx, cy, 4, cx, cy, gapX * 0.72);
      flashGrad.addColorStop(0, `rgba(255, 236, 179, ${flashAlpha})`);
      flashGrad.addColorStop(0.55, `rgba(239, 68, 68, ${flashAlpha * 0.7})`);
      flashGrad.addColorStop(1, "rgba(239, 68, 68, 0)");
      context.fillStyle = flashGrad;
      context.beginPath(); context.arc(cx, cy, gapX * 0.72, 0, Math.PI * 2); context.fill();
    }
    context.beginPath();
    context.arc(cx, cy, gapX * (0.28 + easeOut * (fx.major ? 0.92 : 0.74)), 0, Math.PI * 2);
    context.strokeStyle = `rgba(239, 68, 68, ${alpha * 0.92})`;
    context.lineWidth = 4.5 * (1 - t * 0.55);
    context.shadowColor = "rgba(239, 68, 68, 0.75)";
    context.shadowBlur = 12;
    context.stroke();
    context.beginPath();
    context.arc(cx, cy, gapX * (0.18 + easeOut * 0.56), 0, Math.PI * 2);
    context.strokeStyle = `rgba(240, 185, 91, ${alpha * 0.9})`;
    context.lineWidth = 2.4 * (1 - t * 0.4);
    context.shadowBlur = 0;
    context.stroke();
    context.lineCap = "round";
    fx.sparks.forEach((sp) => {
      const dist = easeOut * sp.speed * gapX;
      const x1 = cx + Math.cos(sp.angle) * dist;
      const y1 = cy + Math.sin(sp.angle) * dist;
      const len = sp.len * gapX * (1 - t * 0.6);
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x1 + Math.cos(sp.angle) * len, y1 + Math.sin(sp.angle) * len);
      context.strokeStyle = sp.gold ? `rgba(253, 224, 71, ${alpha})` : `rgba(248, 113, 113, ${alpha})`;
      context.lineWidth = sp.gold ? 2.6 : 2.2;
      context.stroke();
    });
    context.restore();
  }

  function syncXiangqiSeal() {
    if (room?.game_type !== "xiangqi") { hideXiangqiSeal(); lastXiangqiSealKey = ""; return; }
    const game = room.game || {};
    if (!Array.isArray(game.board)) return;
    if (game.winner) {
      const key = `mate:${game.move_count || 0}:${game.winner}`;
      if (key !== lastXiangqiSealKey) { lastXiangqiSealKey = key; showXiangqiSeal(true); }
    } else if (!game.draw && isXiangqiSideInCheck(game.board, game.turn)) {
      const key = `check:${game.move_count || 0}:${game.turn}`;
      if (key !== lastXiangqiSealKey) { lastXiangqiSealKey = key; showXiangqiSeal(false); }
    }
  }

  const CAPTURE_FX_MS = 1500;
  const captureFx = {
    roomId: "",
    moveCount: -1,
    points: [],
    anchor: null,
    count: 0,
    color: 0,
    startedAt: 0,
    raf: 0,
  };

  function syncCaptureFx() {
    const moves = Number(room?.game?.move_count || 0);
    if (captureFx.roomId !== (room?.room_id || "")) {
      captureFx.roomId = room?.room_id || "";
      captureFx.moveCount = moves;
      captureFx.points = [];
      captureFx.count = 0;
      return;
    }
    if (moves === captureFx.moveCount) return;
    const first = captureFx.moveCount < 0;
    captureFx.moveCount = moves;
    if (first) return;  // 刚进房间不要补播历史提子
    const points = Array.isArray(room?.game?.last_captured_points)
      ? room.game.last_captured_points
      : [];
    if (!points.length) {
      captureFx.points = [];
      captureFx.count = 0;
      return;
    }
    captureFx.points = points
      .map((point) => [Number(point?.[0]), Number(point?.[1])])
      .filter(([row, column]) => Number.isInteger(row) && Number.isInteger(column));
    captureFx.count = captureFx.points.length;
    captureFx.color = Number(room?.game?.last_captured_color || 0);
    captureFx.anchor = Array.isArray(room?.game?.last_move) ? room.game.last_move : null;
    captureFx.startedAt = performance.now();
    startCaptureLoop();
  }

  function startCaptureLoop() {
    if (captureFx.raf) return;
    const step = () => {
      captureFx.raf = 0;
      if (!captureFx.points.length) return;
      if (room?.game_type === "weiqi") drawWeiqi();
      if (performance.now() - captureFx.startedAt < CAPTURE_FX_MS) {
        captureFx.raf = window.requestAnimationFrame(step);
      } else {
        captureFx.points = [];
        captureFx.count = 0;
        if (room?.game_type === "weiqi") drawWeiqi();
      }
    };
    captureFx.raf = window.requestAnimationFrame(step);
  }

  function drawCaptureFx(margin, gap) {
    if (!captureFx.points.length) return;
    const elapsed = performance.now() - captureFx.startedAt;
    if (elapsed > CAPTURE_FX_MS) {
      captureFx.points = [];
      return;
    }
    const progress = elapsed / CAPTURE_FX_MS;
    const fade = 1 - progress;
    // 残影用被提棋子的同色：白提黑画黑影、黑提白画白影，别总画白影，
    // 否则「白提黑」会被看成「白在提自己的子」。
    const ghostColor = captureFx.color === 1
      ? `rgba(22, 24, 21, ${0.62 * fade})`
      : `rgba(255, 255, 255, ${0.55 * fade})`;
    // 被提位置：向内收的同色残影 + 向外扩散的红环，看得出「这几颗没了」
    captureFx.points.forEach(([row, column]) => {
      const x = margin + column * gap;
      const y = margin + row * gap;
      context.beginPath();
      context.arc(x, y, gap * 0.46 * (1 - progress * 0.55), 0, Math.PI * 2);
      context.fillStyle = ghostColor;
      context.fill();
      context.beginPath();
      context.arc(x, y, gap * (0.46 + progress * 0.55), 0, Math.PI * 2);
      context.strokeStyle = `rgba(206, 74, 62, ${0.9 * fade})`;
      context.lineWidth = 2.6;
      context.stroke();
    });
    // 「提 N 子」气泡：贴在刚落的那颗子旁边，1.5 秒里缓缓上浮
    if (!captureFx.anchor) return;
    const [row, column] = captureFx.anchor;
    const text = `提 ${captureFx.count} 子`;
    context.save();
    context.font = "600 20px system-ui, -apple-system, 'PingFang SC', sans-serif";
    const width = context.measureText(text).width + 26;
    const height = 34;
    let x = margin + column * gap + gap * 0.7;
    let y = margin + row * gap - gap * 0.9 - progress * 14;
    x = Math.min(Math.max(x, 6), board.width - width - 6);
    y = Math.min(Math.max(y, 6), board.height - height - 6);
    const radius = height / 2;
    context.beginPath();
    context.moveTo(x + radius, y);
    context.lineTo(x + width - radius, y);
    context.quadraticCurveTo(x + width, y, x + width, y + radius);
    context.lineTo(x + width, y + height - radius);
    context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    context.lineTo(x + radius, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - radius);
    context.lineTo(x, y + radius);
    context.quadraticCurveTo(x, y, x + radius, y);
    context.closePath();
    context.fillStyle = `rgba(184, 58, 48, ${0.92 * fade})`;
    context.fill();
    context.fillStyle = `rgba(255, 255, 255, ${Math.min(1, fade * 1.6)})`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, x + width / 2, y + height / 2);
    context.restore();
  }

  function drawWeiqi() {
    const palette = getGamePalette("weiqi");
    const size = board.width;
    const { lines, margin, gap } = weiqiGeometry();
    const game = room?.game || {};
    context.clearRect(0, 0, size, size);
    paintBoardBackdrop(context, size, size, palette.board);
    context.strokeStyle = palette.line;
    context.lineWidth = 1.3;
    for (let index = 0; index < lines; index += 1) {
      const point = margin + index * gap;
      context.beginPath(); context.moveTo(margin, point); context.lineTo(size - margin, point); context.stroke();
      context.beginPath(); context.moveTo(point, margin); context.lineTo(point, size - margin); context.stroke();
    }
    const starIndexes = lines >= 19 ? [3, 9, 15] : lines >= 13 ? [3, 6, 9] : [2, 4, 6];
    context.fillStyle = palette.star;
    starIndexes.forEach((row) => starIndexes.forEach((column) => {
      context.beginPath();
      context.arc(margin + column * gap, margin + row * gap, lines >= 19 ? 3 : 4, 0, Math.PI * 2);
      context.fill();
    }));
    const cells = Array.isArray(game.board) ? game.board : [];
    cells.forEach((row, rowIndex) => row.forEach((color, columnIndex) => {
      if (color) drawWeiqiStone(rowIndex, columnIndex, color, margin, gap);
    }));
    if (pendingMove?.kind === "weiqi" && !cells?.[pendingMove.row]?.[pendingMove.column]) {
      drawWeiqiStone(pendingMove.row, pendingMove.column, pendingMove.color, margin, gap);
    }
    // 合法落点只标在已有棋子附近，避免整盘小点盖住棋盘
    if (!pendingMove && room?.status === "active" && room.is_player && game.turn === myColor()) {
      const legal = Array.isArray(game.legal_moves) ? game.legal_moves : [];
      context.fillStyle = palette.hint;
      legal.forEach(([row, column]) => {
        if (!hasNearbyStone(cells, row, column, 2)) return;
        context.beginPath();
        context.arc(margin + column * gap, margin + row * gap, Math.max(2.4, gap * 0.13), 0, Math.PI * 2);
        context.fill();
      });
    }
    const lastMove = pendingMove?.kind === "weiqi"
      ? [pendingMove.row, pendingMove.column]
      : game.last_move;
    if (Array.isArray(lastMove)) {
      context.beginPath();
      context.arc(
        margin + lastMove[1] * gap,
        margin + lastMove[0] * gap,
        Math.max(5, gap * 0.5),
        0,
        Math.PI * 2,
      );
      context.strokeStyle = palette.lastMoveDot;
      context.lineWidth = 2.4;
      context.stroke();
    }
    drawCaptureFx(margin, gap);
  }

  function drawWeiqiStone(row, column, color, margin, gap) {
    const palette = getGamePalette("weiqi");
    const x = margin + column * gap;
    const y = margin + row * gap;
    const radius = gap * 0.46;
    const gradient = context.createRadialGradient(
      x - radius * 0.32, y - radius * 0.36, radius * 0.1, x, y, radius,
    );
    if (color === 1) {
      gradient.addColorStop(0, "#4a4f47");
      gradient.addColorStop(1, "#0d0f0c");
    } else {
      gradient.addColorStop(0, "#ffffff");
      gradient.addColorStop(1, "#d9ddd6");
    }
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = gradient;
    context.fill();
    context.strokeStyle = color === 1 ? "#0a0c09" : palette.whiteEdge;
    context.lineWidth = 1.2;
    context.stroke();
  }

  function xiangqiFlipped() {
    // 我执黑时把棋盘转 180°，让自己的棋子始终在下方
    return room?.game_type === "xiangqi" && mySide() === "black";
  }

  function displayPoint(row, column) {
    return xiangqiFlipped() ? [9 - row, 8 - column] : [row, column];
  }

  function modelPoint(displayRow, displayColumn) {
    return xiangqiFlipped() ? [9 - displayRow, 8 - displayColumn] : [displayRow, displayColumn];
  }

  function drawXiangqi() {
    const palette = getGamePalette("xiangqi");
    const width = board.width;
    const height = board.height;
    const marginX = 54;
    const marginY = 48;
    const gapX = (width - marginX * 2) / 8;
    const gapY = (height - marginY * 2) / 9;
    context.clearRect(0, 0, width, height);
    paintBoardBackdrop(context, width, height, palette.board);
    context.strokeStyle = palette.line;
    context.lineWidth = 1.7;
    for (let row = 0; row < 10; row += 1) {
      const y = marginY + row * gapY;
      context.beginPath(); context.moveTo(marginX, y); context.lineTo(width - marginX, y); context.stroke();
    }
    for (let column = 0; column < 9; column += 1) {
      const x = marginX + column * gapX;
      context.beginPath();
      context.moveTo(x, marginY);
      if (column === 0 || column === 8) {
        context.lineTo(x, height - marginY);
      } else {
        context.lineTo(x, marginY + 4 * gapY);
        context.moveTo(x, marginY + 5 * gapY);
        context.lineTo(x, height - marginY);
      }
      context.stroke();
    }
    [[0, 3, 2, 5], [0, 5, 2, 3], [7, 3, 9, 5], [7, 5, 9, 3]].forEach(([r1, c1, r2, c2]) => {
      const first = displayPoint(r1, c1);
      const second = displayPoint(r2, c2);
      context.beginPath();
      context.moveTo(marginX + first[1] * gapX, marginY + first[0] * gapY);
      context.lineTo(marginX + second[1] * gapX, marginY + second[0] * gapY);
      context.stroke();
    });
    context.save();
    context.fillStyle = palette.river;
    context.font = '600 29px "Noto Serif SC", "Songti SC", serif';
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(xiangqiFlipped() ? "漢界" : "楚河", width * 0.29, height / 2);
    context.fillText(xiangqiFlipped() ? "楚河" : "漢界", width * 0.71, height / 2);
    context.restore();

    const legal = Array.isArray(room?.game?.legal_moves) ? room.game.legal_moves : [];
    if (selectedPiece) {
      legal.filter((move) => move[0] === selectedPiece[0] && move[1] === selectedPiece[1]).forEach((move) => {
        const [row, column] = displayPoint(move[2], move[3]);
        context.beginPath();
        context.arc(marginX + column * gapX, marginY + row * gapY, 10, 0, Math.PI * 2);
        context.fillStyle = palette.legalHint;
        context.fill();
      });
    }

    const cells = boardCells().map((row) => Array.isArray(row) ? row.slice() : row);
    // 修：Bot 思考期间轮询可能回传「源格已空」的局面，盲目搬空源格会让刚走的棋子消失。
    // 仅当局面尚未步进（move_count 未超过提交时）才叠加乐观位置，且棋子优先用提交时快照。
    const xqPendingNotCommitted = Boolean(
      !replayOverride
      && pendingMove?.kind === "xiangqi"
      && Number(room?.game?.move_count || 0) <= Number(pendingMove.baseMoveCount ?? -1)
    );
    if (xqPendingNotCommitted) {
      const srcPiece = cells[pendingMove.from_row]?.[pendingMove.from_column];
      const movedPiece = (srcPiece && srcPiece !== ".") ? srcPiece : (pendingMove.piece || "");
      if (movedPiece && movedPiece !== ".") {
        cells[pendingMove.to_row][pendingMove.to_column] = movedPiece;
        cells[pendingMove.from_row][pendingMove.from_column] = ".";
      }
    }
    const checkedSide = (!room?.game?.winner && !room?.game?.draw && !replayOverride)
      ? (isXiangqiSideInCheck(cells, "red") ? "red" : isXiangqiSideInCheck(cells, "black") ? "black" : "")
      : "";
    cells.forEach((row, modelRow) => row.forEach((piece, modelColumn) => {
      if (piece !== ".") drawXiangqiPiece(modelRow, modelColumn, piece, marginX, marginY, gapX, gapY, checkedSide);
    }));
    drawXiangqiCaptureFx(marginX, marginY, gapX, gapY);
    const lastMove = pendingMove?.kind === "xiangqi"
      ? [pendingMove.from_row, pendingMove.from_column, pendingMove.to_row, pendingMove.to_column]
      : room?.game?.last_move;
    if (Array.isArray(lastMove)) {
      [[lastMove[0], lastMove[1]], [lastMove[2], lastMove[3]]].forEach(([modelRow, modelColumn]) => {
        const [row, column] = displayPoint(modelRow, modelColumn);
        context.strokeStyle = palette.lastBox;
        context.lineWidth = 3;
        context.strokeRect(
          marginX + column * gapX - gapX * 0.31,
          marginY + row * gapY - gapY * 0.31,
          gapX * 0.62,
          gapY * 0.62,
        );
      });
    }
  }

  function drawXiangqiPiece(modelRow, modelColumn, piece, marginX, marginY, gapX, gapY, checkedSide = "") {
    const palette = getGamePalette("xiangqi");
    const [row, column] = displayPoint(modelRow, modelColumn);
    const x = marginX + column * gapX;
    const y = marginY + row * gapY;
    const radius = Math.min(gapX, gapY) * 0.39;
    // 帅/将被将军时的朱红警示光环；终局胜方金环、负方红环
    const isCheckedGeneral = (checkedSide === "red" && piece === "K") || (checkedSide === "black" && piece === "k");
    const isWinningGeneral = room?.game?.winner && ((room.game.winner === "red" && piece === "K") || (room.game.winner === "black" && piece === "k"));
    if (isCheckedGeneral || (room?.game?.winner && (piece === "K" || piece === "k"))) {
      context.save();
      context.beginPath();
      context.arc(x, y, radius + 7, 0, Math.PI * 2);
      context.strokeStyle = isWinningGeneral ? "#f0b95b" : "#ef4444";
      context.lineWidth = 4.2;
      context.shadowColor = isWinningGeneral ? "rgba(240,185,91,.9)" : "rgba(239,68,68,.92)";
      context.shadowBlur = isCheckedGeneral ? 18 + Math.sin(performance.now() / 180) * 5 : 16;
      context.stroke();
      context.restore();
    }
    const isRed = piece === piece.toUpperCase();
    const labels = {
      K: "帅", A: "仕", B: "相", N: "马", R: "车", C: "炮", P: "兵",
      k: "将", a: "士", b: "象", n: "马", r: "车", c: "炮", p: "卒",
    };
    const textColor = isRed ? palette.red : palette.blackText;
    context.beginPath();
    context.arc(x, y, Math.min(gapX, gapY) * 0.39, 0, Math.PI * 2);
    context.fillStyle = palette.pieceBg;
    context.fill();
    context.strokeStyle = palette.pieceRing;
    context.lineWidth = 2.5;
    context.stroke();
    context.fillStyle = textColor;
    context.font = `700 ${Math.floor(Math.min(gapX, gapY) * 0.43)}px "Noto Serif SC", "Songti SC", serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(labels[piece] || piece, x, y + 1);
    if (selectedPiece?.[0] === modelRow && selectedPiece?.[1] === modelColumn) {
      context.strokeStyle = isDarkTheme() ? "#55c096" : "#176347";
      context.lineWidth = 4;
      context.stroke();
    }
  }

  async function seatAction() {
    if (busy || !room) return;
    busy = true;
    renderSeat();
    try {
      if (!room.is_player) {
        const claimPayload = { visitor_token: visitorToken, side: selectedSide };
        const claimed = await request("POST", "claim", claimPayload);
        // 对面坐着一个「页面开着但人走了」的玩家：先确认要不要顶替，
        // 避免一坐下就被锁进一局没人应手的棋（要等回合超时判负）。
        if (claimed?.need_confirm) {
          const idleMinutes = Math.max(
            1,
            Math.round(Number(claimed.opponent_idle_seconds || 0) / 60),
          );
          const agreed = await askConfirm({
            title: "对手长时间未操作",
            message:
              `对手 ${sanitizeDisplayText(claimed.opponent_name || "")} 已 ${idleMinutes} 分钟未操作，` +
              "是否顶替该座位？顶替后可以等另一位玩家，也可以直接和花火对局。",
            confirmText: "顶替座位",
            cancelText: "取消",
          });
          if (!agreed) return;
          await request("POST", "claim", { ...claimPayload, takeover: true });
        }
      } else if (
        isDuelGame(room)
        && room.status === "setup"
        && !hasAiOpponent(room)
        && roomSeats().length < playerCapacity(room, 2)
      ) {
        // 「和花火对局」：花火坐到空位上，凑齐两人立即开局
        await request("POST", "seat/ai", {
          visitor_token: visitorToken,
          action: "add",
          side: selectedSide,
        });
      } else if (room.status === "setup") {
        await request("POST", "start", { visitor_token: visitorToken, side: selectedSide });
      } else if (room.status === "finished") {
        // 两人对弈不需要花火批准，直接重开一局；其余玩法仍走人格化回应
        await request(
          "POST",
          isDuelGame(room) ? "start" : "rematch",
          { visitor_token: visitorToken, side: selectedSide },
        );
      }
      await loadState();
    } catch (error) {
      showToast(error?.message || "操作失败");
    } finally {
      busy = false;
      renderSeat();
    }
  }

  // 「等对手来」：请花火离座，把位置留给真人
  async function waitForOpponent() {
    if (busy || !room?.is_player || !isDuelGame(room)) return;
    busy = true;
    renderSeat();
    try {
      await request("POST", "seat/ai", {
        visitor_token: visitorToken,
        action: "remove",
      });
      await loadState();
      showToast("已收起棋盘，等对手入座");
    } catch (error) {
      showToast(error?.message || "操作失败");
    } finally {
      busy = false;
      renderSeat();
    }
  }

  async function moveAt(event) {
    if (busy || !room?.is_player || room.status !== "active" || !room.game) return;
    if (room.game_type === "pig_dice") return;
    if (room.game_type === "weiqi") await moveWeiqi(event);
    else if (room.game_type === "xiangqi") await moveXiangqi(event);
    else if (room.game_type === "tictactoe") await moveTicTacToe(event);
    else if (room.game_type === "othello") await moveOthello(event);
    else await moveGomoku(event);
  }

  async function moveOthello(event) {
    if (room.game.turn !== myColor()) return;
    const rect = board.getBoundingClientRect();
    const scaleX = board.width / rect.width;
    const scaleY = board.height / rect.height;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    const margin = 34;
    const cell = (board.width - margin * 2) / 8;
    const column = Math.floor((x - margin) / cell);
    const row = Math.floor((y - margin) / cell);
    if (row < 0 || row > 7 || column < 0 || column > 7) return;
    const legal = Array.isArray(room.game.legal_moves) ? room.game.legal_moves : [];
    if (!legal.some(([legalRow, legalColumn]) => legalRow === row && legalColumn === column)) {
      showToast("这里不能夹住对方棋子，请选择带提示点的位置");
      return;
    }
    busy = true;
    pendingMove = { kind: "othello", row, column, color: myColor() };
    render();
    try {
      const data = await request("POST", "move", { visitor_token: visitorToken, row, column });
      pendingMove = null;
      setRoom(data.room);
      render();
    } catch (error) {
      pendingMove = null;
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法落子");
    } finally {
      busy = false;
      render();
    }
  }

  async function moveTicTacToe(event) {
    if (room.game.turn !== room.game.human_mark) return;
    const rect = board.getBoundingClientRect();
    const scaleX = board.width / rect.width;
    const scaleY = board.height / rect.height;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    const inset = 58;
    const cell = (board.width - inset * 2) / 3;
    const column = Math.floor((x - inset) / cell);
    const row = Math.floor((y - inset) / cell);
    if (row < 0 || row > 2 || column < 0 || column > 2) return;
    if (room.game.board?.[row]?.[column]) {
      showToast("这个位置已经有棋子了");
      return;
    }
    busy = true;
    pendingMove = { kind: "tictactoe", row, column, mark: room.game.human_mark };
    render();
    try {
      const data = await request("POST", "move", { visitor_token: visitorToken, row, column });
      pendingMove = null;
      setRoom(data.room);
      render();
    } catch (error) {
      pendingMove = null;
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法落子");
    } finally {
      busy = false;
      render();
    }
  }

  async function moveGomoku(event) {
    if (room.game.turn !== myColor()) return;
    const rect = board.getBoundingClientRect();
    const scale = board.width / rect.width;
    const x = (event.clientX - rect.left) * scale;
    const y = (event.clientY - rect.top) * scale;
    const margin = 48;
    const gap = (board.width - margin * 2) / 14;
    const column = Math.round((x - margin) / gap);
    const row = Math.round((y - margin) / gap);
    if (row < 0 || row > 14 || column < 0 || column > 14) return;
    if (room.game.board?.[row]?.[column]) {
      showToast("这个位置已经有棋子了");
      return;
    }
    busy = true;
    pendingMove = { kind: "gomoku", row, column, color: myColor() };
    render();
    try {
      const data = await request("POST", "move", { visitor_token: visitorToken, row, column });
      pendingMove = null;
      setRoom(data.room);
      render();
    } catch (error) {
      pendingMove = null;
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法落子");
    } finally {
      busy = false;
      render();
    }
  }

  async function moveWeiqi(event) {
    if (room.game.turn !== myColor()) return;
    const rect = board.getBoundingClientRect();
    const scale = board.width / rect.width;
    const x = (event.clientX - rect.left) * scale;
    const y = (event.clientY - rect.top) * scale;
    const { lines, margin, gap } = weiqiGeometry();
    const column = Math.round((x - margin) / gap);
    const row = Math.round((y - margin) / gap);
    if (row < 0 || row >= lines || column < 0 || column >= lines) return;
    if (Math.hypot(x - (margin + column * gap), y - (margin + row * gap)) > gap * 0.55) return;
    if (room.game.board?.[row]?.[column]) {
      showToast("这个交叉点已经有棋子了");
      return;
    }
    const legal = Array.isArray(room.game.legal_moves) ? room.game.legal_moves : [];
    if (!legal.some(([legalRow, legalColumn]) => legalRow === row && legalColumn === column)) {
      showToast("这里不能落子（自杀或劫争禁着）");
      return;
    }
    busy = true;
    pendingMove = { kind: "weiqi", row, column, color: myColor() };
    render();
    try {
      const data = await request("POST", "move", { visitor_token: visitorToken, row, column });
      pendingMove = null;
      setRoom(data.room);
      render();
    } catch (error) {
      pendingMove = null;
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法落子");
    } finally {
      busy = false;
      render();
    }
  }

  async function passWeiqi() {
    if (busy || !room?.is_player || room.status !== "active" || room.game_type !== "weiqi") return;
    if (!room.game || room.game.turn !== myColor()) {
      showToast("还没轮到你");
      return;
    }
    busy = true;
    render();
    try {
      const data = await request("POST", "weiqi/pass", { visitor_token: visitorToken });
      setRoom(data.room);
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "无法停一手");
    } finally {
      busy = false;
      render();
    }
  }

  async function resignWeiqi() {
    if (busy || !room?.is_player || room.status !== "active" || room.game_type !== "weiqi") return;
    const confirmed = await askConfirm({
      title: "认输结束本局？",
      message: "认输后本局立即结束，判对方获胜并计入比分。",
      confirmText: "确认认输",
      cancelText: "继续对局",
    });
    if (!confirmed || busy || !room?.is_player) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "weiqi/resign", { visitor_token: visitorToken });
      setRoom(data.room);
      render();
    } catch (error) {
      try { await loadState(); } catch (_syncError) { /* polling will retry */ }
      showToast(error?.message || "认输失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function setDifficulty(difficulty) {
    // 难度可调的玩法（棋类/贪心骰子/二十一点）且本人在玩家席才能调；
    // 棋类还需「对面不是真人」
    if (
      busy
      || !room
      || !room.difficulty_adjustable
      || !room.is_player
      || (isDuelGame(room) && hasHumanOpponent(room))
    ) {
      return;
    }
    if (room.difficulty === difficulty) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "difficulty", {
        visitor_token: visitorToken,
        difficulty,
      });
      setRoom(data.room);
      const diffLabel = room.game_type === "pig_dice"
        ? ({ easy: "稳健", normal: "均衡", hard: "大胆" }[difficulty] || difficulty)
        : difficultyLabel(difficulty);
      showToast(`花火难度已切换为${diffLabel}`);
      render();
    } catch (error) {
      showToast(error?.message || "调整难度失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function setSideRotation(mode) {
    // 仅棋类、本人在玩家席、且对面不是真人时才能改「再来一局」的换边方式
    if (
      busy
      || !room
      || !isDuelGame(room)
      || !room.side_rotation?.configurable
    ) {
      return;
    }
    const current = room.side_rotation?.mode === "fixed" ? "fixed" : "auto";
    if (current === mode) return;
    busy = true;
    render();
    try {
      const data = await request("POST", "side-rotation", {
        visitor_token: visitorToken,
        mode,
      });
      setRoom(data.room);
      showToast(
        mode === "fixed"
          ? "再来一局保持执色（不再自动换边）"
          : "再来一局自动换边（黑白互换）"
      );
      render();
    } catch (error) {
      showToast(error?.message || "调整换边方式失败");
    } finally {
      busy = false;
      render();
    }
  }

  async function moveXiangqi(event) {
    if (room.game.turn !== mySide()) return;
    const rect = board.getBoundingClientRect();
    const scaleX = board.width / rect.width;
    const scaleY = board.height / rect.height;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    const marginX = 54;
    const marginY = 48;
    const gapX = (board.width - marginX * 2) / 8;
    const gapY = (board.height - marginY * 2) / 9;
    const displayColumn = Math.round((x - marginX) / gapX);
    const displayRow = Math.round((y - marginY) / gapY);
    if (displayRow < 0 || displayRow > 9 || displayColumn < 0 || displayColumn > 8) return;
    const [row, column] = modelPoint(displayRow, displayColumn);
    const legal = Array.isArray(room.game.legal_moves) ? room.game.legal_moves : [];
    if (selectedPiece) {
      const move = legal.find((item) => (
        item[0] === selectedPiece[0] && item[1] === selectedPiece[1]
        && item[2] === row && item[3] === column
      ));
      if (move) {
        busy = true;
        const xqBoard = room?.game?.board || [];
        pendingMove = {
          kind: "xiangqi", from_row: move[0], from_column: move[1], to_row: move[2], to_column: move[3],
          piece: xqBoard[move[0]]?.[move[1]] || "",
          baseMoveCount: Number(room?.game?.move_count || 0),
        };
        selectedPiece = null;
        render();
        try {
          const data = await request("POST", "move", { visitor_token: visitorToken, ...pendingMove });
          pendingMove = null;
          setRoom(data.room);
          render();
        } catch (error) {
          pendingMove = null;
          try { await loadState(); } catch (_syncError) { /* polling will retry */ }
          showToast(error?.message || "无法走棋");
        } finally {
          busy = false;
          render();
        }
        return;
      }
    }
    const selectable = legal.some((item) => item[0] === row && item[1] === column);
    selectedPiece = selectable ? [row, column] : null;
    if (!selectable && room.game.board?.[row]?.[column] !== ".") showToast("当前不能移动这枚棋子");
    drawBoard();
  }

  document.querySelectorAll("#sideChoice [data-side]").forEach((button) => {
    button.addEventListener("click", () => {
      selectedSide = button.dataset.side;
      document.querySelectorAll("#sideChoice [data-side]").forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
    });
  });
  document.querySelectorAll("[data-room-view]").forEach((button) => {
    button.addEventListener("click", () => setRoomView(button.dataset.roomView));
  });
  document.getElementById("seatAction").addEventListener("click", seatAction);
  document.getElementById("rememberIdentity").addEventListener("change", (event) => {
    writePreference(rememberIdentityKey, event.target.checked ? "1" : "0");
  });
  document.getElementById("forgetIdentity").addEventListener("click", forgetTrustedIdentity);
  document.getElementById("chatComposer").addEventListener("submit", submitChat);
  document.getElementById("messages").addEventListener("scroll", updateChatScrollButton);
  document.getElementById("chatScrollBottom").addEventListener("click", () => {
    const list = document.getElementById("messages");
    list.scrollTop = list.scrollHeight;
    updateChatScrollButton();
  });
  chatInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      document.getElementById("chatComposer").requestSubmit();
    }
  });
  chatInput.addEventListener("input", () => {
    chatInput.style.height = "auto";
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 126)}px`;
  });
  document.getElementById("diceRollAction").addEventListener("click", () => diceAction("roll"));
  document.getElementById("diceHoldAction").addEventListener("click", () => diceAction("hold"));
  document.getElementById("soupHintButton").addEventListener("click", soupHint);
  // 常驻输入条：提问 / 推理二选一，不用切到「聊天」页再打字
  const soupComposerEl = document.getElementById("soupComposer");
  if (soupComposerEl) {
    soupComposerEl.addEventListener("submit", submitSoupComposer);
    soupComposerEl.querySelectorAll("[data-soup-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        soupComposerMode = btn.getAttribute("data-soup-mode") === "answer"
          ? "answer"
          : "question";
        // 切到推理时把焦点直接给输入框：少点一次，手机上尤其明显
        const input = document.getElementById("soupComposerInput");
        if (input) input.focus();
        renderTurtleSoup();
      });
    });
  }
  document.getElementById("soupHistoryAll")?.addEventListener("click", openSoupSheet);
  document.getElementById("soupSheetClose")?.addEventListener("click", closeSoupSheet);
  document.querySelectorAll("[data-soup-sheet-close]").forEach((el) => {
    el.addEventListener("click", closeSoupSheet);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeSoupSheet();
  });
  const soupRevealButton = document.getElementById("soupRevealButton");
  if (soupRevealButton) {
    soupRevealButton.addEventListener("click", soupReveal);
  }
  const soupHostApplyBtn = document.getElementById("soupHostApply");
  if (soupHostApplyBtn) soupHostApplyBtn.addEventListener("click", soupHostApply);
  const soupHostWithdrawBtn = document.getElementById("soupHostWithdraw");
  if (soupHostWithdrawBtn) soupHostWithdrawBtn.addEventListener("click", soupHostWithdraw);
  const soupHostFormEl = document.getElementById("soupHostForm");
  if (soupHostFormEl) soupHostFormEl.addEventListener("submit", soupHostSubmit);
  const soupHostCancelFormBtn = document.getElementById("soupHostCancelForm");
  if (soupHostCancelFormBtn) {
    soupHostCancelFormBtn.addEventListener("click", () => {
      const el = document.getElementById("soupHostForm");
      if (el) el.hidden = true;
    });
  }
  // 海龟汤「花火复盘」：同局缓存（后端按 completed_games 记忆），点一下生成
  const soupResultRecapBtn = document.getElementById("soupResultRecapBtn");
  if (soupResultRecapBtn) {
    soupResultRecapBtn.addEventListener("click", async () => {
      const btn = soupResultRecapBtn;
      const recapBox = document.getElementById("soupResultRecap");
      btn.disabled = true;
      btn.textContent = "复盘生成中…";
      try {
        const data = await request("POST", "soup/recap", { visitor_token: visitorToken });
        const text = String(data?.recap || "").trim() || "暂未生成复盘，稍后再试试。";
        if (recapBox) { recapBox.textContent = text; recapBox.hidden = false; }
        btn.textContent = "✨ 花火复盘";
      } catch (error) {
        showToast(error?.message || "复盘生成失败");
        btn.textContent = "✨ 花火复盘";
      } finally {
        btn.disabled = false;
      }
    });
  }
  // 海龟汤「分享战报」：汤面 + 提问摘录（不画汤底）
  const soupResultShare = document.getElementById("soupResultShare");
  if (soupResultShare) {
    soupResultShare.addEventListener("click", async () => {
      const btn = soupResultShare;
      btn.disabled = true;
      try {
        const url = await soupSharePosterUrl(buildSoupResult());
        if (!url) throw new Error("empty");
        savePosterImage(url, `海龟汤战报_${new Date().toISOString().slice(0, 10)}.png`);
      } catch (_error) {
        showToast("生成战报失败：请稍后重试");
      } finally {
        btn.disabled = false;
      }
    });
  }
  // 海龟汤「通知到群」：带上战报图，后端按本局幂等
  const soupResultAnnounce = document.getElementById("soupResultAnnounce");
  if (soupResultAnnounce) {
    soupResultAnnounce.addEventListener("click", async () => {
      const btn = soupResultAnnounce;
      btn.disabled = true;
      btn.textContent = "通知中…";
      let image = "";
      try {
        // 通知到群要放进 JSON 请求体：用 JPEG 压一下，PNG 可能几 MB 传不上去
        image = await soupSharePosterUrl(buildSoupResult(), { jpeg: true }) || "";
      } catch (_imageError) { image = ""; }
      try {
        const data = await request("POST", "soup/announce", {
          image,
          visitor_token: visitorToken,
        });
        if (data?.announced) {
          btn.textContent = "✅ 已通知（本局一次）";
          showToast(data?.already ? "本局已通知过，未重复发送" : "已通知到群");
        } else {
          btn.textContent = "📢 通知到群";
          btn.disabled = false;
          showToast(
            data?.disabled === false
              ? "群发送失败（可能被禁言或机器人不在群里），稍后可以重试"
              : "群通知未开启：请在插件配置开启 turtle_soup.group_announce_enabled",
          );
        }
      } catch (error) {
        showToast(error?.message || "通知失败");
        btn.textContent = "📢 通知到群";
        btn.disabled = false;
      }
    });
  }
  document.getElementById("blackjackHitAction").addEventListener("click", () => blackjackAction("hit"));
  document.getElementById("blackjackStandAction").addEventListener("click", () => blackjackAction("stand"));
  drawCanvas.addEventListener("pointerdown", beginDrawing);
  drawCanvas.addEventListener("pointermove", continueDrawing);
  drawCanvas.addEventListener("pointerup", finishDrawing);
  drawCanvas.addEventListener("pointercancel", finishDrawing);
  document.getElementById("drawUndo").addEventListener("click", () => changeDrawing(drawStrokes.slice(0, -1)));
  document.getElementById("drawClear").addEventListener("click", () => changeDrawing([]));
  document.getElementById("drawGuessAction").addEventListener("click", guessDrawing);
  document.getElementById("weiqiPassAction").addEventListener("click", passWeiqi);
  document.getElementById("weiqiResignAction").addEventListener("click", resignWeiqi);
  document.getElementById("difficultyPicker").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-difficulty]");
    if (!button || button.disabled) return;
    setDifficulty(button.getAttribute("data-difficulty"));
  });

  // 海龟汤难度：切完立刻生效，次数与猜中条件都跟着变
  const soupDifficultyGroup = document.getElementById("soupDifficultyPicker");
  if (soupDifficultyGroup) {
    soupDifficultyGroup.addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-soup-difficulty]");
      if (!button || button.disabled || busy) return;
      const difficulty = button.getAttribute("data-soup-difficulty");
      if (!difficulty || difficulty === room?.difficulty) return;
      busy = true;
      render();
      try {
        const data = await request("POST", "soup/difficulty", {
          visitor_token: visitorToken,
          difficulty,
        });
        if (data?.room) setRoom(data.room);
        const limits = data?.limits || {};
        const name = { entertainment: "娱乐", easy: "简单", normal: "普通", hard: "困难" }[difficulty] || difficulty;
        showToast(
          `难度已切到${name}：提问 ${limits.questions || "不限"} · 提示 ${limits.hints ?? 0} · 推理 ${limits.answers || "不限"}`
        );
      } catch (error) {
        showToast(error?.message || "切换难度失败");
      } finally {
        busy = false;
        render();
      }
    });
  }
  document.getElementById("gameVotePropose").addEventListener("click", proposeGameVote);
  document.getElementById("gameVoteFor").addEventListener("click", () => castGameVote(true));
  document.getElementById("gameVoteAgainst").addEventListener("click", () => castGameVote(false));
  document.getElementById("gameVoteCancel").addEventListener("click", cancelGameVote);
  document.getElementById("rematchChoice").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-rotation]");
    if (!button || button.disabled) return;
    setSideRotation(button.getAttribute("data-rotation"));
  });
  document.getElementById("weiqiBoardChoices").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-weiqi-size]");
    if (!button || button.disabled) return;
    changeWeiqiBoard(Number(button.dataset.weiqiSize));
  });
  // 胜率面板折叠开关：玩家默认收起，点一下展开/收起
  document.getElementById("evalToggle")?.addEventListener("click", () => {
    setEvalCollapsed(!evalCollapsed);
  });
  // 绑定码一键复制
  const copyBindCommand = document.getElementById("copyBindCommand");
  if (copyBindCommand) {
    copyBindCommand.addEventListener("click", async () => {
      const token = (room?.identity_token || "").trim();
      if (!token) {
        showToast("当前没有可复制的绑定码");
        return;
      }
      const text = `/绑定玩家 ${token}`;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        showToast("已复制：" + text);
      } catch (err) {
        showToast("复制失败，请手动选择复制。");
      }
    });
  }
  // 防窥屏绑定码一键复制
  const copyPeekBind = document.getElementById("copyPeekBind");
  if (copyPeekBind) {
    copyPeekBind.addEventListener("click", async () => {
      const token = (room?.identity_token || "").trim();
      if (!token) {
        showToast("当前没有可复制的绑定码");
        return;
      }
      const text = `/绑定玩家 ${token}`;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        showToast("已复制：" + text);
      } catch (err) {
        showToast("复制失败，请手动选择复制。");
      }
    });
  }
  const peekRememberInput = document.getElementById("peekRemember");
  if (peekRememberInput) {
    peekRememberInput.addEventListener("change", (event) => {
      writePreference(rememberIdentityKey, event.target.checked ? "1" : "0");
    });
  }
  // 谁是卧底发言字数计数
  const ucSpeechInput = document.getElementById("ucSpeechInput");
  if (ucSpeechInput) {
    ucSpeechInput.addEventListener("input", () => {
      const counter = document.getElementById("ucSpeechCount");
      if (counter) counter.textContent = `${ucSpeechInput.value.length}/500`;
      const btn = document.getElementById("ucSpeechSubmit");
      if (btn) {
        const my = (room?.game?.my) || {};
        const expected = room?.game?.expected_speaker_number;
        const isMyTurn = my.is_player && my.player_number && expected && Number(my.player_number) === Number(expected);
        const canSpeak = room?.game && ["speech", "pk"].includes(room.game.phase) && isMyTurn;
        btn.disabled = !canSpeak || ucSpeechInput.value.trim().length < 1;
      }
    });
  }
  // 提交发言
  const ucSpeechSubmit = document.getElementById("ucSpeechSubmit");
  if (ucSpeechSubmit) {
    ucSpeechSubmit.addEventListener("click", async () => {
      if (!ucSpeechInput || !visitorToken || !accessToken) return;
      const content = ucSpeechInput.value.trim();
      if (!content) return;
      ucSpeechSubmit.disabled = true;
      try {
        const res = await request(
          "POST",
          "undercover/speech",
          { visitor_token: visitorToken, content }
        );
        if (res?.room) {
          setRoom(res.room);
          ucSpeechInput.value = "";
          const counter = document.getElementById("ucSpeechCount");
          if (counter) counter.textContent = "0/500";
          if (res?.notice) showToast(res.notice, 3200);
          render();
        } else if (res?.error) {
          showToast(res.error);
        }
      } catch (error) {
        // 词条拦截 / 相似度拦截等：提示玩家原因，并刷新到当前状态
        showToast(error?.message || "发言提交失败，请换个说法", 3200);
        try { await loadState(); render(); } catch (_syncError) { /* 轮询会重试 */ }
      } finally {
        ucSpeechSubmit.disabled = false;
      }
    });
  }
  // 发言框：仅在自己发言回合按回车提交（Shift+回车换行），其余情况保持默认
  const ucSpeechInputEl = document.getElementById("ucSpeechInput");
  if (ucSpeechInputEl) {
    ucSpeechInputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const submit = document.getElementById("ucSpeechSubmit");
        const my = (room?.game?.my) || {};
        const expected = room?.game?.expected_speaker_number;
        const isMyTurn = my.is_player && my.player_number && expected && Number(my.player_number) === Number(expected);
        const canSpeak = room?.game && ["speech", "pk"].includes(room.game.phase) && isMyTurn;
        if (canSpeak && submit && !submit.disabled) submit.click();
      }
    });
  }
  // 身份卡关闭
  const ucRevealClose = document.getElementById("ucRevealClose");
  if (ucRevealClose) {
    ucRevealClose.addEventListener("click", () => {
      const overlay = document.getElementById("ucRevealOverlay");
      if (overlay) overlay.hidden = true;
      window.clearTimeout(ucPreheatTimer);
      window.clearInterval(ucPreheatCounter);
      const preheat = document.getElementById("ucPreheat");
      if (preheat) preheat.hidden = true;
      const card = document.getElementById("ucRevealCard");
      if (card) card.hidden = false;
      // 发放身份卡收起后，让「本局身份卡」播放一次飞入动画（信息自然过渡到右侧面板）
      const idCard = document.getElementById("ucIdentityCard");
      if (idCard) {
        idCard.classList.remove("uc-identity-reveal");
        void idCard.offsetWidth; // 强制重排以重放动画
        idCard.classList.add("uc-identity-reveal");
      }
    });
  }
  // 结算卡关闭
  const ucResultClose = document.getElementById("ucResultClose");
  if (ucResultClose) {
    ucResultClose.addEventListener("click", () => {
      const overlay = document.getElementById("ucResultOverlay");
      if (overlay) overlay.hidden = true;
    });
  }
  // 分享战报：把本局结果画成 PNG 卡片并保存/分享
  const ucResultShare = document.getElementById("ucResultShare");
  if (ucResultShare) {
    ucResultShare.addEventListener("click", async () => {
      const btn = ucResultShare;
      btn.disabled = true;
      try {
        const url = await undercoverSharePosterUrl(ucLastResult);
        if (!url) throw new Error("empty");
        savePosterImage(url, `谁是卧底战报_${new Date().toISOString().slice(0, 10)}.png`);
      } catch (error) {
        showToast("生成战报失败：请稍后重试");
      } finally {
        btn.disabled = false;
      }
    });
  }

  // 保存分享图：
  // - 移动端（微信/TIM 内嵌 WebView）：弹出大图预览，支持长按保存/分享，预览内提供「系统分享」「下载图片」按钮。
  // - PC：直接下载图片，并尽量把图片复制进剪贴板，玩家 Ctrl+V 即可粘贴到聊天窗口。
  function savePosterImage(dataUrl, filename) {
    if (isMobileUA()) {
      openPosterPreview(dataUrl, filename);
      return;
    }
    // PC：下载 + 复制剪贴板，并提示可直接粘贴发送
    downloadPosterFile(dataUrl, filename);
    copyPosterToClipboard(dataUrl).then((copied) => {
      showToast(
        copied
          ? "战报已复制到剪贴板！打开聊天框按 Ctrl+V 粘贴即可发送"
          : "战报图片已保存到下载目录，可拖入聊天框发送",
        4500
      );
    });
  }
  function downloadPosterFile(dataUrl, filename) {
    // 安卓 WebView（QQ/TIM X5）对 data URL 的 <a download> 支持较差，会跳去浏览器下载；
    // 改用 Blob URL 触发下载，兼容性更好，下载完成后及时释放
    const blob = dataUrlToBlob(dataUrl);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  // 把 PNG 写入剪贴板（需安全上下文 + Chromium ClipboardItem）；失败静默返回 false
  function copyPosterToClipboard(dataUrl) {
    try {
      const blob = dataUrlToBlob(dataUrl);
      if (navigator.clipboard && navigator.clipboard.write && window.ClipboardItem) {
        return navigator.clipboard
          .write([new window.ClipboardItem({ "image/png": blob })])
          .then(() => true)
          .catch(() => false);
      }
    } catch (_clipError) { /* 不支持则跳过 */ }
    return Promise.resolve(false);
  }
  function isMobileUA() {
    return /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(
      (typeof navigator !== "undefined" && navigator.userAgent) || ""
    );
  }
  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || "").split(",");
    const meta = (parts[0] || "").match(/data:(.*?)(;|$)/);
    const mime = (meta && meta[1]) || "image/png";
    const bin = window.atob(parts[1] || "");
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  // 战报图片预览：移动端弹出大图，可长按保存/分享，另提供系统分享与下载按钮
  let posterPreviewCtx = null; // {dataUrl, filename}
  function openPosterPreview(dataUrl, filename) {
    posterPreviewCtx = { dataUrl, filename };
    const img = document.getElementById("posterPreviewImg");
    if (img) img.src = dataUrl;
    const overlay = document.getElementById("posterPreview");
    if (overlay) overlay.hidden = false;
    icons();
  }
  function closePosterPreview() {
    const overlay = document.getElementById("posterPreview");
    if (overlay) overlay.hidden = true;
    const img = document.getElementById("posterPreviewImg");
    if (img) img.src = "";
    posterPreviewCtx = null;
  }
  const posterPreviewClose = document.getElementById("posterPreviewClose");
  const posterPreviewShare = document.getElementById("posterPreviewShare");
  const posterPreviewDownload = document.getElementById("posterPreviewDownload");
  if (posterPreviewClose) posterPreviewClose.addEventListener("click", closePosterPreview);
  if (posterPreviewDownload) {
    posterPreviewDownload.addEventListener("click", () => {
      const ctx = posterPreviewCtx;
      if (!ctx) return;
      try {
        downloadPosterFile(ctx.dataUrl, ctx.filename);
        showToast("图片已开始下载，可在系统下载/相册中查看");
      } catch (_dlError) {
        window.open(ctx.dataUrl, "_blank");
      }
    });
  }
  if (posterPreviewShare) {
    posterPreviewShare.addEventListener("click", async () => {
      const ctx = posterPreviewCtx;
      if (!ctx) return;
      // 先提示，避免部分 WebView（安卓 X5）share 静默无反应时用户不知所措
      showToast("正在唤起系统分享…如无反应可长按图片保存");
      let shared = false;
      try {
        if (typeof navigator !== "undefined" && navigator.share && navigator.canShare) {
          const blob = dataUrlToBlob(ctx.dataUrl);
          const file = new File([blob], ctx.filename, { type: "image/png" });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: "谁是卧底战报" });
            shared = true;
          }
        }
      } catch (_shareError) { shared = false; }
      if (!shared) showToast("当前环境不支持系统分享，请长按图片保存");
    });
  }
  // 花火复盘：同局缓存，点击后展示，不重复请求 LLM
  const ucResultRecapBtn = document.getElementById("ucResultRecapBtn");
  if (ucResultRecapBtn) {
    ucResultRecapBtn.addEventListener("click", async () => {
      const btn = ucResultRecapBtn;
      const recapBox = document.getElementById("ucResultRecap");
      const uid = ucShownResultUid || "";
      if (uid && ucRecapCache[uid]) {
        if (recapBox) { recapBox.textContent = ucRecapCache[uid]; recapBox.hidden = false; }
        return;
      }
      btn.disabled = true;
      btn.textContent = "复盘生成中…";
      try {
        const data = await request("POST", "undercover/recap", { visitor_token: visitorToken });
        const text = String(data?.recap || "").trim() || "暂未生成复盘，稍后再试试。";
        if (uid) ucRecapCache[uid] = text;
        if (recapBox) { recapBox.textContent = text; recapBox.hidden = false; }
      } catch (error) {
        showToast(error?.message || "复盘生成失败");
      } finally {
        btn.disabled = false;
        btn.textContent = "✨ 花火复盘";
      }
    });
  }
  // 通知到群：本局一次性（后端按 game_uid 幂等），携带战报海报图按插件配置发送
  const ucResultAnnounce = document.getElementById("ucResultAnnounce");
  if (ucResultAnnounce) {
    ucResultAnnounce.addEventListener("click", async () => {
      const btn = ucResultAnnounce;
      btn.disabled = true;
      btn.textContent = "通知中…";
      let image = "";
      try {
        // 通知用「战况大字报」风格图（与分享战报完全不同的设计），随通知发给群
        image = await undercoverAnnouncePosterUrl(ucLastResult) || "";
      } catch (_imgError) { image = ""; }
      try {
        const data = await request("POST", "undercover/announce", { image, visitor_token: visitorToken });
        if (data?.announced) {
          btn.textContent = "✅ 已通知（本局一次）";
          showToast(data?.already ? "本局已通知过，未重复发送" : "已通知到群");
        } else {
          btn.textContent = "📢 通知到群";
          showToast(
            data?.disabled === false
              ? "群发送失败（可能被禁言或机器人不在群里），稍后可以重试"
              : "群通知未开启：请在插件配置开启 undercover.group_announce_enabled"
          );
          btn.disabled = false;
        }
      } catch (error) {
        showToast(error?.message || "通知失败");
        btn.textContent = "📢 通知到群";
        btn.disabled = false;
      }
    });
  }

  // 棋类结算弹窗：关闭
  const boardResultClose = document.getElementById("boardResultClose");
  if (boardResultClose) {
    boardResultClose.addEventListener("click", () => {
      const overlay = document.getElementById("boardResultOverlay");
      if (overlay) overlay.hidden = true;
    });
  }
  // 棋类「花火复盘」：按局缓存，点一下生成
  const boardResultRecapBtn = document.getElementById("boardResultRecapBtn");
  if (boardResultRecapBtn) {
    boardResultRecapBtn.addEventListener("click", async () => {
      const btn = boardResultRecapBtn;
      const recapBox = document.getElementById("boardResultRecap");
      btn.disabled = true;
      btn.textContent = "复盘生成中…";
      try {
        const data = await request("POST", "board/recap", { visitor_token: visitorToken });
        const text = String(data?.recap || "").trim() || "暂未生成复盘，稍后再试试。";
        if (recapBox) { recapBox.textContent = text; recapBox.hidden = false; }
        btn.textContent = "✨ 花火复盘";
      } catch (error) {
        showToast(error?.message || "复盘生成失败");
        btn.textContent = "✨ 花火复盘";
      } finally {
        btn.disabled = false;
      }
    });
  }
  // 棋类「分享战报」：画 PNG 卡片并保存/分享
  const boardResultShare = document.getElementById("boardResultShare");
  if (boardResultShare) {
    boardResultShare.addEventListener("click", async () => {
      const btn = boardResultShare;
      btn.disabled = true;
      try {
        const url = await boardSharePosterUrl(boardLastResult);
        if (!url) throw new Error("empty");
        const label = boardLastResult?.label || "棋局";
        savePosterImage(url, `${label}战报_${new Date().toISOString().slice(0, 10)}.png`);
      } catch (error) {
        showToast("生成战报失败：请稍后重试");
      } finally {
        btn.disabled = false;
      }
    });
  }
  // 棋类「通知到群」：本局一次性（后端按 completed_games 幂等），可随图发送
  const boardResultAnnounce = document.getElementById("boardResultAnnounce");
  if (boardResultAnnounce) {
    boardResultAnnounce.addEventListener("click", async () => {
      const btn = boardResultAnnounce;
      btn.disabled = true;
      btn.textContent = "通知中…";
      let image = "";
      try {
        image = await boardSharePosterUrl(boardLastResult) || "";
      } catch (_imgError) { image = ""; }
      try {
        const data = await request("POST", "board/announce", { image, visitor_token: visitorToken });
        if (data?.announced) {
          btn.textContent = "✅ 已通知（本局一次）";
          showToast(data?.already ? "本局已通知过，未重复发送" : "已通知到群");
        } else {
          btn.textContent = "📢 通知到群";
          showToast(
            data?.disabled === false
              ? "群发送失败（可能被禁言或机器人不在群里），稍后可以重试"
              : "群通知未开启：请在插件配置开启 board.group_announce_enabled"
          );
          btn.disabled = false;
        }
      } catch (error) {
        showToast(error?.message || "通知失败");
        btn.textContent = "📢 通知到群";
        btn.disabled = false;
      }
    });
  }

  // 单局「谁是卧底战报」PNG 卡片（纯前端 Canvas 绘制；2x 高清，iOS 相册里也清晰）
  async function undercoverSharePosterUrl(result) {
    if (!result) return "";
    const scale = 2;
    const W = 640, M = 24, rowH = 54, padTop = 252, headerH = 44, footerH = 72;
    const players = result.players || [];
    const H = padTop + headerH + players.length * rowH + footerH;
    // 预载诸位玩家的 QQ 头像：CORS 允许则绘制；否则回退到首字圆标（避免 canvas 被污染）
    const avatars = await loadPosterAvatars(
      players.filter((p) => p.avatar_url).map((p) => ({ number: p.player_number, url: p.avatar_url }))
    );
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    const c = cv.getContext("2d");
    c.scale(scale, scale); // 画布放大，全部按逻辑坐标绘制，输出为 2x 高清图
    const font = (bold, px) => `${bold ? "bold " : ""}${px}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    const rr = (x, y, w, h, r) => {
      c.beginPath(); c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    };
    const campCol = { civilian: "#34d399", undercover: "#c084fc", whiteboard: "#60a5fa" }[result.camp] || "#fbbf24";
    const campCn = { civilian: "平民", undercover: "卧底", whiteboard: "白板" }[result.camp] || result.title || "本局";

    // 背景（深蓝渐变 + 顶部辉光 + 右下装饰圆 + 暗角，避免大片纯色显得呆板）
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#17344f"); g.addColorStop(1, "#101d2a");
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    const glow = c.createRadialGradient(W / 2, 40, 10, W / 2, 40, 420);
    glow.addColorStop(0, "rgba(255,255,255,.10)"); glow.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = glow; c.fillRect(0, 0, W, H);
    c.save();
    c.globalAlpha = 0.06;
    c.strokeStyle = campCol; c.lineWidth = 2;
    c.beginPath(); c.arc(W + 60, H - 40, 150, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.arc(W + 90, H - 10, 90, 0, Math.PI * 2); c.stroke();
    c.restore();
    const vig = c.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.78);
    vig.addColorStop(0, "rgba(0,0,0,0)"); vig.addColorStop(1, "rgba(0,0,0,.34)");
    c.fillStyle = vig; c.fillRect(0, 0, W, H);

    // 顶部横幅
    const hg = c.createLinearGradient(0, 0, W, padTop);
    hg.addColorStop(0, "#1d4f86"); hg.addColorStop(1, "#14355a");
    c.fillStyle = hg; c.fillRect(0, 0, W, padTop);
    c.fillStyle = campCol; c.fillRect(0, padTop - 4, W, 4); // 主题色强调线
    c.save();
    c.globalAlpha = 0.08; c.font = font(true, 120); c.textAlign = "right";
    c.fillStyle = "#ffffff"; c.fillText(result.icon || "🕵️", W - 26, padTop - 28);
    c.restore();
    c.textAlign = "left";
    c.font = font(false, 20); c.fillStyle = "#9fc4ec"; c.fillText("🕵️ 谁是卧底 · 单局战报", M, 42);
    // 以“我”的视角生成一句有趣文案（随机多款）
    const headlineLines = wrapPosterLines(c, ucShareHeadline(result), W - 2 * M, font(true, 21), 2);
    headlineLines.forEach((line, li) => {
      c.fillStyle = "#ffffff"; c.font = font(true, 21);
      c.fillText(line, M, 86 + li * 30);
    });
    c.fillStyle = "#ffd9a0"; c.font = font(true, 16);
    c.fillText(`本局结果：${campCn} 获胜`, M, 156);
    c.font = font(false, 13); c.fillStyle = "#9fc4ec";
    c.fillText(truncatePosterText(c, result.message || result.title || "", W - 2 * M), M, 180);
    // 词条药丸
    const pill = (text, x, y, w, col, fg) => {
      rr(x, y, w, 30, 15); c.fillStyle = col; c.fill();
      c.font = font(true, 14); c.fillStyle = fg; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(text, x + w / 2, y + 15);
      c.textBaseline = "alphabetic";
    };
    if (result.civilian_word && result.undercover_word) {
      const cw = result.civilian_word, uw = result.undercover_word;
      const cwt = truncatePosterText(c, `🛡️ ${cw}`, 230);
      pill(cwt, M, padTop - 40, c.measureText(cwt).width + 28, "rgba(52,211,153,.18)", "#8ef0c2");
      const uwt = truncatePosterText(c, `🕵️ ${uw}`, 230);
      pill(uwt, M + 300, padTop - 40, c.measureText(uwt).width + 28, "rgba(192,132,252,.20)", "#e6d5ff");
    }

    // 表头（玩家列带头像空格）
    const yHeader = padTop;
    c.fillStyle = "rgba(255,255,255,.07)"; c.fillRect(0, yHeader, W, headerH);
    c.fillStyle = "#8fa8c4"; c.font = font(true, 14); c.textAlign = "left";
    ["玩家", "身份", "状态"].forEach((t, i) => {
      c.fillText(t, forShareCol(i + 1), yHeader + 27);
    });
    // 数据行（从表头下方开始，避免与表头文字重叠）
    players.forEach((p, i) => {
      const y = yHeader + headerH + i * rowH;
      if (i % 2 === 0) { c.fillStyle = "rgba(255,255,255,.028)"; c.fillRect(0, y, W, rowH); }
      // 头像圆标：优先 QQ 头像，回退首字；本人生成高亮金边
      const ax = forShareCol(0) + 19, ay = y + 27, r = 19;
      const img = avatars.get(p.player_number);
      if (img) {
        c.save();
        c.beginPath(); c.arc(ax, ay, r, 0, Math.PI * 2); c.clip();
        c.drawImage(img, ax - r, ay - r, r * 2, r * 2);
        c.restore();
        c.beginPath(); c.arc(ax, ay, r, 0, Math.PI * 2);
        c.strokeStyle = p.is_me ? "#ffd166" : "rgba(255,255,255,.32)"; c.lineWidth = p.is_me ? 2.5 : 1.5; c.stroke();
      } else {
        c.fillStyle = p.is_me ? "#f0c050" : i < 3 ? "#f0c050" : "rgba(255,255,255,.14)";
        c.beginPath(); c.arc(ax, ay, r, 0, Math.PI * 2); c.fill();
        c.fillStyle = "#14304a"; c.textAlign = "center"; c.fillStyle = p.is_me ? "#1c1c1c" : "#e8eef5";
        c.font = font(true, 16);
        const fc = (p.display_name || `${p.player_number}号`).trim().charAt(0) || "?";
        c.fillText(fc, ax, ay + 6);
      }
      // 名字（随头像列缩进）
      const nm = `${p.player_number}号${p.display_name ? " " + p.display_name : ""}`;
      c.fillStyle = "#e8eef5"; c.font = font(false, 15); c.textAlign = "left";
      c.fillText(truncatePosterText(c, nm, 170), forShareCol(1), y + 33);
      // 身份
      const campT = p.camp === "civilian" ? "平民" : p.camp === "undercover" ? "卧底" : p.camp === "whiteboard" ? "白板" : (p.camp || "—");
      c.fillStyle = { civilian: "#8ef0c2", undercover: "#e6d5ff", whiteboard: "#b9dcff" }[p.camp] || "#8fa8c4";
      c.font = font(true, 15); c.fillText(campT, forShareCol(2), y + 33);
      // 状态
      c.fillStyle = p.is_out ? "#7d8fa3" : "#ffd166";
      c.font = font(false, 14);
      c.fillText(p.is_out ? "✖ 已出局" : "● 存活", forShareCol(3), y + 33);
    });
    // 底部：分隔线 + 左侧标语 + 右下角水印
    c.fillStyle = "rgba(255,255,255,.08)"; c.fillRect(M, H - 42, W - 2 * M, 1);
    c.textAlign = "left";
    c.font = font(false, 13); c.fillStyle = "rgba(160,180,205,.75)";
    c.fillText("🕵️ 谁是卧底 · 花火陪你玩", M, H - 22);
    c.textAlign = "right";
    c.font = font(false, 14); c.fillStyle = "rgba(140,160,185,.65)";
    c.fillText("由 花火 监督生成", W - M, H - 22);
    return cv.toDataURL("image/png");
  }

  // 单局「战况大字报」PNG（通知到群专用）：与分享战报完全独立的设计——
  // 横幅式横版 + 超大获胜阵营字 + 醒目药丸词条，适合群里一眼看清战况
  async function undercoverAnnouncePosterUrl(result) {
    if (!result) return "";
    const scale = 1.5; // 720 -> 1080 宽，群里也足够清晰，同时控制 base64 体积
    const W = 720, H = 720, M = 46;
    const players = result.players || [];
    const camp = result.camp;
    const campCn = { civilian: "平民", undercover: "卧底", whiteboard: "白板" }[camp] || "";
    const campCol = { civilian: "#7dffb0", undercover: "#dda9ff", whiteboard: "#9ccbff" }[camp] || "#ffd166";
    const campName = { civilian: "平民", undercover: "卧底", whiteboard: "白板" };
    const cv = document.createElement("canvas");
    cv.width = W * scale; cv.height = H * scale;
    const c = cv.getContext("2d");
    c.scale(scale, scale); // 画布放大，全部按逻辑坐标绘制
    const font = (bold, px) => `${bold ? "bold " : ""}${px}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    const rr = (x, y, w, h, r) => {
      c.beginPath(); c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    };

    // 背景：深红「通知/大字报」暖调渐变（与分享战报的深蓝完全不同）
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#5a1c16"); g.addColorStop(1, "#200907");
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    // 斜纹装饰
    c.save();
    c.globalAlpha = 0.05; c.strokeStyle = "#ffffff"; c.lineWidth = 2;
    for (let i = -H; i < W + H; i += 36) {
      c.beginPath(); c.moveTo(i, 0); c.lineTo(i + H, H); c.stroke();
    }
    c.restore();
    // 底部主题色强调条
    c.fillStyle = campCol; c.fillRect(0, H - 10, W, 10);

    // 顶部标题行
    c.textAlign = "left";
    c.font = font(true, 22); c.fillStyle = "#ffd9a0";
    c.fillText("📢 谁是卧底 · 战况通知", M, 64);
    c.font = font(false, 16); c.fillStyle = "rgba(255,255,255,.6)";
    const titleTxt = truncatePosterText(c, result.title || "本局已结束", W - 2 * M - 200);
    c.textAlign = "right"; c.fillText(titleTxt, W - M, 64);
    c.textAlign = "left";

    // 中央大字：获胜阵营（超大字号 + 阵营色描边，大字报的醒目感）
    const bigText = `${campCn || "本局"} 获胜`;
    c.font = font(true, 88);
    let bigW = c.measureText(bigText).width;
    if (bigW > W - 2 * M) { c.font = font(true, 72); bigW = c.measureText(bigText).width; }
    c.textBaseline = "middle";
    c.lineJoin = "round";
    c.strokeStyle = "rgba(0,0,0,.5)"; c.lineWidth = 12;
    c.strokeText(bigText, (W - bigW) / 2, 215);
    c.fillStyle = campCol;
    c.fillText(bigText, (W - bigW) / 2, 215);
    c.textBaseline = "alphabetic";

    // 获胜玩家名单（金色大号，可换行最多 3 行；与大标题拉开足够间距）
    const winners = players
      .filter((p) => p.camp === camp)
      .map((p) => `${p.player_number}号${p.display_name || ""}`.trim());
    let wLineCount = 0;
    if (winners.length) {
      const wText = "🎉 " + winners.join(" · ");
      const wLines = wrapPosterLines(c, wText, W - 2 * M, font(true, 26), 3);
      wLineCount = wLines.length;
      c.fillStyle = "#ffe3b0";
      wLines.forEach((ln, i) => c.fillText(ln, (W - c.measureText(ln).width) / 2, 330 + i * 40));
    }

    // 词条双药丸（比分享战报更大更醒目；位置随胜利方行数下移；过宽时缩小字号分两行）
    const pillTop = 356 + Math.max(1, wLineCount) * 40;
    const pill = (text, x, y, w, col, fg, fs) => {
      rr(x, y, w, 46, 23); c.fillStyle = col; c.fill();
      c.font = font(true, fs); c.fillStyle = fg; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(text, x + w / 2, y + 23);
      c.textBaseline = "alphabetic";
    };
    if (result.civilian_word || result.undercover_word) {
      const cwT = `🛡️ 平民「${result.civilian_word}」`;
      const uwT = `🕵️ 卧底「${result.undercover_word}」`;
      c.font = font(true, 20);
      const cwW = c.measureText(truncatePosterText(c, cwT, 300)).width + 34;
      const uwW = c.measureText(truncatePosterText(c, uwT, 300)).width + 34;
      const gap = 20;
      const x0 = (W - (cwW + gap + uwW)) / 2;
      if (x0 >= M) {
        pill(truncatePosterText(c, cwT, 300), x0, pillTop, cwW, "rgba(125,255,176,.16)", "#b6ffd6", 20);
        pill(truncatePosterText(c, uwT, 300), x0 + cwW + gap, pillTop, uwW, "rgba(221,169,255,.16)", "#ecc9ff", 20);
      } else {
        // 一行放不下：缩小字号，分上下两行
        c.font = font(true, 18);
        const cw2 = truncatePosterText(c, cwT, 440);
        const uw2 = truncatePosterText(c, uwT, 440);
        const w1 = c.measureText(cw2).width + 34;
        const w2 = c.measureText(uw2).width + 34;
        pill(cw2, (W - w1) / 2, pillTop, w1, "rgba(125,255,176,.16)", "#b6ffd6", 18);
        pill(uw2, (W - w2) / 2, pillTop + 56, w2, "rgba(221,169,255,.16)", "#ecc9ff", 18);
      }
      c.textAlign = "left"; // 药丸内部置 center，画完恢复，避免后续文字错位
    }

    // 底部：失败方（灰白小字，带身份）
    const losers = players.filter((p) => p.camp && p.camp !== camp);
    if (losers.length) {
      const lText = "💔 败方：" + losers.map(
        (p) => `${p.player_number}号${p.display_name || ""}`.trim() + `（${campName[p.camp] || p.camp || "?"}）`
      ).join("、");
      c.font = font(false, 17); c.fillStyle = "rgba(255,255,255,.55)";
      const lLines = wrapPosterLines(c, lText, W - 2 * M - 150, font(false, 17), 2);
      lLines.forEach((ln, i) => c.fillText(ln, M, H - 84 + i * 26));
    }
    // 右下角水印
    c.textAlign = "right";
    c.font = font(false, 14); c.fillStyle = "rgba(255,255,255,.4)";
    c.fillText("由 花火 监督生成", W - M, H - 32);
    return cv.toDataURL("image/png");
  }

  function forShareCol(i) { return [24, 92, 360, 500][i]; }

  // 生成一句「以屏幕前玩家视角」的有趣分享文案（多款随机，丰富多样性）
  function ucShareHeadline(r) {
    const me = r.me || {};
    const ps = r.players || [];
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const t = `${hh}:${mm}`;
    const campCn = (c) => (c === "civilian" ? "平民" : c === "undercover" ? "卧底" : c === "whiteboard" ? "白板" : c || "?");
    const meName = me.name || `${me.number}号玩家`;
    const win = r.camp;
    const meWin = me.camp === win;
    const isSpectator = !me.camp; // 观众/未参与：不套用“我参战”文案
    if (isSpectator) {
      const pool = [
        `旁观了一场${t}的卧底对决：${campCn(win)}笑到了最后！`,
        `${t}围观完毕：这局${campCn(win)}更胜一筹，精彩！`,
        `${t}看完了这场谁是卧底，胜负已分——${campCn(win)}获胜！`,
      ];
      return pool[Math.floor(Math.random() * pool.length)];
    }
    const allies = ps
      .filter((p) => p.camp === win && p.camp !== me.camp && Number(p.player_number) !== me.number && !p.is_out)
      .map((p) => p.display_name || `${p.player_number}号`);
    const ally = allies[0];
    const pool = [];
    if (meWin) {
      if (win === "undercover") {
        pool.push(`在${t}的对局中，${meName}以卧底身份舌战群雄，凭一手演技瞒过全场、赢下本局！`);
        pool.push(`${t}，${meName}化身卧底，在细节与谎言间游走，笑到了最后！`);
      } else if (win === "civilian") {
        pool.push(ally
          ? `在${t}的对局中，${meName}以平民身份与「${ally}」并肩，成功揪出了卧底！`
          : `在${t}的对局中，${meName}以平民身份冷静判案，送卧底出局！`);
      } else {
        pool.push(`在${t}的对局中，${meName}以白板身份深藏不露，顶住压力存活到最后一刻，拿下这场难得的胜利！`);
        pool.push(`${t}，${meName}凭一腔白板身份稳到最后，这局赢得很有含金量！`);
      }
    } else {
      pool.push(`在${t}的对局中，${meName}憾负于${campCn(win)}，技不如人，下次再战！`);
      pool.push(`${t}，${meName}惜败给${campCn(win)}，看来水还是很深，认栽了。`);
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // 按最大宽度把长句折成若干行（最多 maxLines 行，超出补省略号）
  function wrapPosterLines(c, text, maxW, font, maxLines) {
    c.font = font;
    const out = [];
    let cur = "";
    for (const ch of String(text || "")) {
      const next = cur + ch;
      if (cur && c.measureText(next).width > maxW) { out.push(cur); cur = ch; }
      else cur = next;
    }
    if (cur) out.push(cur);
    if (out.length > maxLines) {
      out.splice(maxLines);
      out[maxLines - 1] = ((out[maxLines - 1] || "") + "…");
    }
    return out;
  }

  // 预载分享战报里的 QQ 头像：CORS 允许才返回可绘制图片，否则返回 null
  // （qlogo 未带 Access-Control-Allow-Origin 时会触发 onerror，从而避免污染 canvas）
  // 海龟汤战报的圆形头像：有 QQ 头像就贴图，没有就用首字圆牌（配色与服务端一致）
  const SOUP_AVATAR_COLORS = ["#8c5a3c", "#a8574b", "#6b7f4e", "#4f6f8c", "#7a5c8c", "#8c7a3c"];
  function soupAvatarColor(name, number) {
    const seed = `${name || ""}:${Number(number) || 0}`;
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    return SOUP_AVATAR_COLORS[hash % SOUP_AVATAR_COLORS.length];
  }
  function drawSoupAvatar(c, cx, cy, dia, player, img) {
    const radius = dia / 2;
    c.save();
    c.beginPath();
    c.arc(cx, cy, radius, 0, Math.PI * 2);
    c.closePath();
    c.clip();
    if (img) {
      c.drawImage(img, cx - radius, cy - radius, dia, dia);
    } else {
      c.fillStyle = soupAvatarColor(player?.name, player?.number);
      c.fillRect(cx - radius, cy - radius, dia, dia);
      c.textAlign = "center";
      c.fillStyle = "#fff5e6";
      c.font = `bold ${Math.round(dia * 0.42)}px 'PingFang SC','Microsoft YaHei',sans-serif`;
      const initial = String(player?.name || "？").trim().charAt(0) || "？";
      c.fillText(initial, cx, cy + dia * 0.16);
    }
    c.restore();
    c.beginPath();
    c.arc(cx, cy, radius - 0.5, 0, Math.PI * 2);
    c.strokeStyle = "rgba(255,209,102,.35)";
    c.lineWidth = 1;
    c.stroke();
  }

  function loadPosterAvatars(items, timeoutMs = 5000) {
    return Promise.all(
      (items || []).map(({ number, url }) => loadPosterImage(url, number, timeoutMs))
    ).then((list) => {
      const map = new Map();
      list.forEach(({ number, img }) => map.set(number, img));
      return map;
    });
  }
  function loadPosterImage(url, number, timeoutMs) {
    return new Promise((resolve) => {
      const src = avatarProxyUrl(url);
      if (!src) return resolve({ number, img: null });
      const img = new Image();
      img.crossOrigin = "anonymous";
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; resolve(value); } };
      img.onload = () => done({ number, img });
      img.onerror = () => done({ number, img: null });
      img.referrerPolicy = "no-referrer";
      img.src = src;
      window.setTimeout(() => done({ number, img: null }), timeoutMs);
    });
  }

  // qlogo 不带 CORS 头，Canvas 无法直接绘制；改为经本服务端代理（补 ACAO 头）后加载。
  // 非 qlogo 地址（如自定义头像）保持原样，交给浏览器按原逻辑处理。
  function avatarProxyUrl(url) {
    if (!url || !accessToken || !/^https:\/\/(q1|q2)\.qlogo\.cn\//.test(url)) return url || "";
    return new URL(
      `../../api/room/${accessToken}/avatar?url=${encodeURIComponent(url)}`,
      window.location.href
    ).toString();
  }

  function truncatePosterText(ctx, text, max) {
    if (ctx.measureText(text).width <= max) return text;
    let t = text;
    while (t.length && ctx.measureText(t + "…").width > max) t = t.slice(0, -1);
    return t + "…";
  }
  // 离场提示关闭：收起后让本局身份卡播放一段变暗过渡
  const ucOutClose = document.getElementById("ucOutClose");
  if (ucOutClose) {
    ucOutClose.addEventListener("click", () => {
      const overlay = document.getElementById("ucOutOverlay");
      if (overlay) overlay.hidden = true;
      const idCard = document.getElementById("ucIdentityCard");
      if (idCard) {
        idCard.classList.remove("uc-identity-eliminated");
        void idCard.offsetWidth;
        idCard.classList.add("uc-identity-eliminated");
      }
    });
  }
  // 规则说明 / 战绩排行折叠面板
  const bindUcInfoToggle = (btnId, bodyId) => {
    const btn = document.getElementById(btnId);
    const body = document.getElementById(bodyId);
    if (!btn || !body) return;
    btn.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      btn.classList.toggle("is-open", open);
    });
  };
  bindUcInfoToggle("ucRulesToggle", "ucRulesBody");
  bindUcInfoToggle("ucBoardToggle", "ucBoardBody");
  // 集结阶段：玩家点击「准备」/「取消准备」，全员就绪自动开局
  const ucReadyButton = document.getElementById("ucReadyButton");
  if (ucReadyButton) {
    ucReadyButton.addEventListener("click", async () => {
      if (!visitorToken || !accessToken) {
        showToast("请先进入玩家席");
        return;
      }
      const next = ucReadyButton.dataset.ready !== "1";
      ucReadyButton.disabled = true;
      try {
        const res = await request("POST", "ready", {
          visitor_token: visitorToken,
          ready: next,
        });
        if (res?.room) {
          setRoom(res.room);
          render();
          showToast(next ? "你已准备，等待其他玩家…" : "已取消准备");
        } else if (res?.error) {
          showToast(res.error);
        }
      } catch (error) {
        showToast(error?.message || "操作失败", 3200);
      } finally {
        ucReadyButton.disabled = false;
      }
    });
  }
  // 玩家退出对局（回到观众席）
  const ucLeaveSeatButton = document.getElementById("ucLeaveSeatButton");
  if (ucLeaveSeatButton) {
    ucLeaveSeatButton.addEventListener("click", leavePlayerSeat);
  }
  const seatWaitButton = document.getElementById("seatWaitButton");
  if (seatWaitButton) {
    seatWaitButton.addEventListener("click", waitForOpponent);
  }
  // 通用二次确认弹层：按钮 / 点击遮罩 / ESC 关闭
  const confirmOverlayEl = document.getElementById("confirmOverlay");
  document.getElementById("confirmOk")?.addEventListener("click", () => settleConfirm(true));
  document.getElementById("confirmCancel")?.addEventListener("click", () => settleConfirm(false));
  if (confirmOverlayEl) {
    confirmOverlayEl.addEventListener("click", (event) => {
      if (event.target === confirmOverlayEl) settleConfirm(false);
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && confirmResolver) {
      event.preventDefault();
      settleConfirm(false);
    }
  });
  // 投票（事件委托）
  const ucVoteGrid = document.getElementById("ucVoteGrid");
  if (ucVoteGrid) {
    ucVoteGrid.addEventListener("click", async (event) => {
      const target = event.target.closest(".uc-vote-card");
      if (!target || target.disabled || !visitorToken || !accessToken) return;
      const num = Number(target.dataset.target_number);
      if (!num) return;
      target.disabled = true;
      try {
        const res = await request(
          "POST",
          "undercover/vote",
          { visitor_token: visitorToken, target_number: num }
        );
        if (res?.room) {
          setRoom(res.room);
          render();
        } else if (res?.error) {
          showToast(res.error);
        }
      } catch (error) {
        showToast(error?.message || "投票失败", 3200);
        try { await loadState(); render(); } catch (_syncError) { /* 轮询会重试 */ }
      }
    });
  }
  // 终局复盘条按钮
  document.getElementById("replayFirst")?.addEventListener("click", () => { stopReplayPlay(); setReplayStep(0); });
  document.getElementById("replayPrev")?.addEventListener("click", () => { stopReplayPlay(); setReplayStep(replayIndex - 1); });
  document.getElementById("replayNext")?.addEventListener("click", () => { stopReplayPlay(); setReplayStep(replayIndex + 1); });
  document.getElementById("replayLast")?.addEventListener("click", () => { stopReplayPlay(); setReplayStep(replaySteps.length); });
  document.getElementById("replaySlider")?.addEventListener("input", (event) => { stopReplayPlay(); setReplayStep(event.target.value); });
  document.getElementById("replayPlay")?.addEventListener("click", () => {
    if (replayTimer) { stopReplayPlay(); return; }
    if (replayIndex >= replaySteps.length) setReplayStep(0);
    const label = document.getElementById("replayPlayLabel");
    if (label) label.textContent = "暂停";
    replayTimer = window.setInterval(() => {
      if (replayIndex >= replaySteps.length) { stopReplayPlay(); return; }
      setReplayStep(replayIndex + 1);
    }, 700);
  });
  board.addEventListener("click", moveAt);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) notifyLeave();
  });
  // 初始化上游新游戏模块（宿主回调只用花火已有的状态与函数）
  try {
    const v4Host = {
      getRoom: () => room,
      getVisitorToken: () => visitorToken,
      getTheme: () => (document.body.classList.contains("dark") ? "dark" : "light"),
      isLiteEffects,
      showXiangqiSeal,
      isXiangqiSideInCheck,
      request,
      endpoint,
      setRoom,
      loadState,
      render,
      drawBoard: () => drawBoard(),
      showToast,
      SoundFX,
      soundFX: SoundFX,
      celebrate: launchCelebration,
      showMilestone: showMilestoneBanner,
      currentServerSeconds,
      startBoardAnimation,
      roundedRectPath,
      getReplayOverride: () => replayOverride,
      setReplayStep: (i) => setReplayStep(i),
      replayBoardAt: (i) => replayBoardAt(i),
      icons,
      setButtonIcon,
      gameLabel,
      difficultyLabel,
      botName: botDisplayName,
      botDisplayName,
      focusChat: () => document.getElementById("chatInput")?.focus?.(),
    };
    v4Games = window.GameCompanionV4Games?.create?.(v4Host) || null;
    v5Games = window.GameCompanionV5Games?.create?.(v4Host) || null;
    v7Games = window.GameCompanionV7Games?.create?.(v4Host) || null;
    v9Games = window.GameCompanionV9?.createModule?.(v4Host) || null;
    v10Games = window.GameCompanionV10?.createModule?.(v4Host) || null;
    v13GamesA = window.GameCompanionV13A?.createModule?.(v4Host) || null;
    v13GamesB = window.GameCompanionV13B?.createModule?.(v4Host) || null;
    v15GamesA = window.GameCompanionV15A?.createModule?.(v4Host) || window.GameCompanionV15A?.create?.(v4Host) || null;
    v15GamesB = window.GameCompanionV15B?.createModule?.(v4Host) || window.GameCompanionV15B?.create?.(v4Host) || null;
    v15GamesC = window.GameCompanionV15C?.createModule?.(v4Host) || window.GameCompanionV15C?.create?.(v4Host) || null;
    v4Features = window.GameCompanionV4Features?.create?.(v4Host) || null;
  } catch (err) {
    console.warn("新游戏模块初始化失败（不影响花火原有玩法）：", err);
  }
  setRoomView("game");
  initAppearance();
  bindAppearanceControls();
  icons();
  join()
    .then(() => { setConnection("online", "已连接"); pollTimer = window.setTimeout(poll, 1000); })
    .catch((error) => {
      setConnection("error", "无法进入");
      document.getElementById("boardOverlay").hidden = false;
      document.getElementById("overlayTitle").textContent = "无法进入房间";
      document.getElementById("overlayText").textContent = error?.message || "链接已经失效";
    });
})();
