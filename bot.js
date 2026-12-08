/**
 * Offline-mode Minecraft bot for kingmc.vn
 * Built with mineflayer
 *
 *  - Nhiều tài khoản cùng lúc (tối đa 3): đọc từ accounts.json hoặc nhập tên + mật khẩu khi chạy.
 *  - Totem puller: khi totem của người được theo dõi nổ -> bot nhìn sẵn vào trapdoor và chuột phải
 *    ngay lập tức để kéo pearl của người đó.
 */

const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')
const readline = require('readline')
const http = require('http')
const { EventEmitter } = require('events')
const fs = require('fs')
const path = require('path')
const { performance } = require('perf_hooks')
const { spawn } = require('child_process')

// ---------------------- CONFIG ----------------------
const CONFIG = {
  host: 'kingmc.vn',
  port: 25565,
  version: '1.21.11',
  auth: 'offline',

  // Số chunk bot tải quanh nó (2-12). Càng nhỏ càng ít RAM. Totem puller/bản đồ chỉ cần vài chunk quanh bot.
  viewDistance: 4,

  // Trước khi đăng nhập, bot "ping" server như game thật làm khi bạn mở danh sách server. Nhiều server/proxy
  // chống bot chỉ cho vào những IP vừa ping, nên thiếu bước này thì bị cắt kết nối (ECONNRESET).
  // Kết quả ping cũng được in ra để chẩn đoán (server có trả lời không, bao nhiêu người, độ trễ).
  preflightPing: {
    enabled: true,
    timeoutMs: 6000,
    afterMs: 500, // nghỉ một chút giữa lúc ping và lúc vào, như người thật bấm "Join"
  },

  // ---- Nhiều tài khoản ----
  maxAccounts: 3,
  accountsFile: path.join(__dirname, 'accounts.json'),
  // Server thường chặn kết nối liên tiếp từ cùng 1 IP trong ~4s ("Connection throttled"),
  // nên các acc được nối lần lượt, cách nhau ít nhất chừng này.
  connectStaggerMs: 6000,
  // Lệnh đăng nhập của server (mật khẩu lấy từ accounts.json / lúc nhập, KHÔNG viết vào code).
  loginCommand: '/dn {password}',

  autoReconnect: true,
  reconnectDelayMs: 5000, // first retry delay
  reconnectMaxDelayMs: 60000, // backoff cap (5s -> 10s -> 20s -> 40s -> 60s)
  reconnectBackoffFactor: 2,
  stableConnectionMs: 60000, // connected at least this long = reset the backoff

  // Cách xử lý theo LÝ DO bị kick. Rule khớp đầu tiên (từ trên xuống) được dùng; không rule nào khớp
  // thì dùng thời gian chờ tăng dần bình thường ở trên.
  //   match       biểu thức so với nội dung kick (đã bỏ mã màu)
  //   maxAttempts số lần kick LIÊN TIẾP cùng loại thì dừng acc, không thử lại (đếm lại từ 0 khi vào được game). 0 = không giới hạn
  //   stopAll     true = dừng tất cả acc (vd. server bảo trì thì acc nào cũng không vào được)
  //   delayMs     chờ ít nhất chừng này trước khi thử lại
  kickRules: [
    {
      name: 'wrong-password',
      label: 'sai mật khẩu',
      match: /sai mật khẩu|wrong password|incorrect password|invalid password/i,
      maxAttempts: 1,
    },
    {
      name: 'maintenance',
      label: 'server bảo trì / khởi động lại',
      match: /bảo trì|khởi động lại|quay lại vào|vào lại nhé|maintenance|restarting/i,
      maxAttempts: 1,
      stopAll: true,
    },
    {
      name: 'ip-verify',
      label: 'cần xác nhận IP mới (Discord)',
      match: /địa chỉ ip|xác nhận|confirm.*\bip\b/i,
      maxAttempts: 5,
      delayMs: 120000,
    },
    {
      name: 'anti-bot',
      label: 'bị hệ thống chống bot chặn',
      match: /chống bot|anti-?bot/i,
      maxAttempts: 3,
      delayMs: 60000,
    },
    {
      name: 'spam-throttle',
      label: 'vào lại quá nhanh, server yêu cầu chờ',
      match: /không spam|chờ \d+ giây|đợi \d+ giây/i,
      maxAttempts: 0,
      delayMs: 65000,
    },
  ],
  // Khi TẤT CẢ acc đã dừng vì kick (bảo trì, sai mật khẩu...) thì tự thoát chương trình.
  exitWhenAllStopped: true,
  connectTimeoutMs: 45000, // abort a connect attempt that never reaches spawn

  antiAfk: true, // chỉ nhảy 1 cái mỗi lần (không xoay đầu)
  antiAfkIntervalMs: 30000,

  autoEat: true,
  autoEatStartAt: 18,
  autoEatCheckMs: 3000,

  chatPrefix: '!',

  // Lệnh chung cho MỌI acc sau khi vào server (không gồm lệnh đăng nhập).
  autoCommands: [],
  autoCommandDelayMs: 2000,

  logToFile: true, // tự tắt khi chạy trên cloud (đĩa tạm, log đã có ở Render Logs)
  cloud: false,
  logFilePath: path.join(__dirname, 'logs', 'chat.log'),
  maxLogBytes: 1048576, // quá mức này thì đổi tên thành chat.log.1 và ghi file mới

  menuSelect: {
    enabled: false,
    hotbarSlot: 5,
    targetName: 'KingSMP',
    delayAfterSpawnMs: 5000,
    windowOpenTimeoutMs: 5000,
    afterOpenDelayMs: 500,
  },

  // After login: send /menu, wait for the menu window, click a slot.
  autoMenu: {
    enabled: true,
    command: '/menu',
    slot: 24,
    // Chat messages (lowercase, no colors) that mean "you're logged in".
    loginPatterns: [
      'đăng nhập thành công',
      'đã được kết nối trở lại',
      'bạn đã đăng nhập',
    ],
    loginFallbackDelayMs: 8000, // if no login message shows up, go anyway after this long
    afterLoginDelayMs: 1500, // pause between login and sending /menu
    windowOpenTimeoutMs: 5000,
    afterOpenDelayMs: 500, // let the window items load before clicking
    retries: 3,
    retryDelayMs: 2000,
  },

  // Sau khi vào đúng server (sau /menu): gõ /afk rồi bấm ngôi sao nether trong GUI "CHỌN KHU AFK".
  // Tắt riêng 1 acc bằng "afk": false trong accounts.json.
  autoAfk: {
    enabled: true,
    command: '/afk',
    item: 'nether_star', // tìm theo tên item trong GUI (không phụ thuộc số slot)
    fallbackSlot: 22, // nếu không thấy item theo tên: hàng 3, ô thứ 5 (chỉ click nếu ô đó có item)
    afterMenuDelayMs: 5000, // chờ sau khi bấm /menu (đổi server/tải world) rồi mới gõ /afk
    loginFallbackDelayMs: 8000, // dùng khi autoMenu tắt và không thấy tin nhắn đăng nhập
    windowOpenTimeoutMs: 5000,
    afterOpenDelayMs: 500,
    retries: 3,
    retryDelayMs: 2000,
  },

  // ---- Dashboard web (điều khiển + quan sát bot) ----
  dashboard: {
    enabled: true,
    host: '127.0.0.1', // '0.0.0.0' = mở cho điện thoại/máy khác trong cùng mạng (vẫn cần key)
    port: 3000,
    key: '', // để trống = tự tạo và lưu vào dashboard.key
    keyFile: path.join(__dirname, 'dashboard.key'),
    maxClients: 4,
    openBrowser: true, // tự mở trình duyệt khi chạy trên máy cá nhân (không áp dụng trên cloud)
    mapRadius: 14,
    historyLines: 150,
    trustProxy: false, // tự bật khi chạy trên cloud (có proxy phía trước)
    publicUrl: '', // tự lấy từ RENDER_EXTERNAL_URL
  },

  // ---- Totem puller ----
  totem: {
    enabled: true,
    // Chỉ totem của những người này mới kích hoạt kéo pearl (không phân biệt hoa/thường).
    // Đặt bằng "watchPlayers" trong accounts.json hoặc biến môi trường WATCH_PLAYERS (cách nhau bằng dấu phẩy).
    watchPlayers: [],
    // Người trong watchPlayers gõ đúng chữ này (chat hoặc whisper) = kéo ngay.
    chatTriggers: ['v'],
    reach: 4.5, // tầm với tối đa tới trapdoor (block)
    dedupeMs: 250, // cùng 1 người nổ totem được báo từ nhiều nguồn/acc trong khoảng này = chỉ tính 1 lần
    cooldownMs: 8000, // sau 1 lần kéo, bỏ qua tín hiệu trong khoảng này (trapdoor là công tắc: click 2 lần = đảo lại)
    verifyMs: 700, // chờ tối đa chừng này để thấy trapdoor đổi trạng thái
    retries: 1, // nếu không thấy đổi trạng thái thì click lại tối đa chừng này lần
    reaimIntervalMs: 1000, // giữ bot luôn nhìn sẵn vào trapdoor
    aimSettleMs: 60, // sau khi ngắm lại, chờ server nhận rotation rồi mới click
    // Mod Fabric "totem-signal" gửi POST về đây.
    signal: {
      enabled: true,
      host: '127.0.0.1',
      port: 3001,
      path: '/totem-pop',
      maxBodyBytes: 4096,
    },
  },
}
// ------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------- FOOD ----------------------
const GOOD_FOODS = new Set([
  'bread',
  'apple',
  'golden_apple',
  'enchanted_golden_apple',
  'cooked_beef',
  'cooked_porkchop',
  'cooked_chicken',
  'cooked_mutton',
  'cooked_rabbit',
  'cooked_cod',
  'cooked_salmon',
  'baked_potato',
  'carrot',
  'golden_carrot',
  'potato',
  'beetroot',
  'melon_slice',
  'cookie',
  'pumpkin_pie',
  'dried_kelp',
  'honey_bottle',
  'mushroom_stew',
  'rabbit_stew',
  'beetroot_soup',
  'suspicious_stew',
])

function findFoodItem(bot) {
  return bot.inventory.items().find((item) => GOOD_FOODS.has(item.name))
}

async function eatFood(bot) {
  const food = findFoodItem(bot)

  if (!food) {
    throw new Error('no food in inventory')
  }

  await bot.equip(food, 'hand')
  await bot.consume()

  return food
}

// ---------------------- CHAT LOGGING ----------------------
// Mật khẩu của các acc đang chạy: tự động che trong mọi dòng log/console.
const secrets = new Set()

function redact(text) {
  let out = String(text)

  for (const secret of secrets) {
    if (secret.length >= 4) {
      out = out.split(secret).join('***')
    }
  }

  return out
}

// Che phần tham số của các lệnh đăng nhập/đăng ký khi in lại những gì người dùng gõ.
function maskCommand(text) {
  return String(text).replace(
    /^(\s*\/(?:dn|login|l|register|reg|dk|changepassword|cp)\s+)\S.*$/i,
    '$1***'
  )
}

// 1 luồng ghi dùng chung (không mở/đóng file cho từng dòng), tự xoay vòng khi quá maxLogBytes.
let logStream = null
let logBytes = 0
let logRotating = false
let logPending = []

function openLogStream() {
  try {
    fs.mkdirSync(path.dirname(CONFIG.logFilePath), { recursive: true })
  } catch (err) {
    // ignore
  }

  try {
    logBytes = fs.statSync(CONFIG.logFilePath).size
  } catch (err) {
    logBytes = 0
  }

  logStream = fs.createWriteStream(CONFIG.logFilePath, { flags: 'a' })

  logStream.on('error', (err) => {
    console.error('[log] Could not write to log file:', err.message)
    logStream = null
    CONFIG.logToFile = false
  })
}

function rotateLog(firstLine) {
  const old = logStream

  logRotating = true
  logPending = [firstLine]
  logStream = null

  old.end(() => {
    try {
      fs.renameSync(CONFIG.logFilePath, CONFIG.logFilePath + '.1')
    } catch (err) {
      // ignore
    }

    logRotating = false

    const lines = logPending

    logPending = []

    for (const line of lines) writeLog(line)
  })
}

function writeLog(line) {
  if (!CONFIG.logToFile) return

  if (logRotating) {
    if (logPending.length < 500) logPending.push(line)
    return
  }

  if (!logStream) openLogStream()

  if (!logStream) return

  if (logBytes > CONFIG.maxLogBytes) {
    rotateLog(line)
    return
  }

  logStream.write(line + '\n')
  logBytes += Buffer.byteLength(line) + 1
}

function closeLog() {
  if (logStream) {
    logStream.end()
    logStream = null
  }
}

function logLine(text) {
  const entry = `[${new Date().toISOString()}] ${redact(text)}`

  console.log(entry)
  writeLog(entry)
}
// ------------------------------------------------------

// ---------------------- MENU ----------------------
function stripColorCodes(text) {
  return String(text).replace(/§./g, '')
}

function getItemSearchText(item) {
  const parts = []

  if (item.displayName) {
    parts.push(item.displayName)
  }

  if (item.customName) {
    parts.push(item.customName)
  }

  if (item.nbt) {
    try {
      parts.push(JSON.stringify(item.nbt))
    } catch (err) {
      // Ignore NBT that cannot be stringified
    }
  }

  return stripColorCodes(parts.join(' | ')).toLowerCase()
}

function itemMatches(item, target) {
  if (!item) return false

  return getItemSearchText(item).includes(
    target.toLowerCase()
  )
}

async function selectMenuOption(bot, cfg, log = logLine) {
  log(
    `[menu] Selecting hotbar slot ${cfg.hotbarSlot}...`
  )

  bot.setQuickBarSlot(cfg.hotbarSlot - 1)

  await sleep(500)

  log(
    '[menu] Using (right-clicking) the menu item...'
  )

  const windowOpenPromise = new Promise(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        bot.removeListener('windowOpen', onOpen)

        reject(
          new Error(
            'server did not open a menu window in time'
          )
        )
      }, cfg.windowOpenTimeoutMs)

      function onOpen(window) {
        clearTimeout(timer)
        resolve(window)
      }

      bot.once('windowOpen', onOpen)
    }
  )

  bot.activateItem()

  const window = await windowOpenPromise

  await sleep(cfg.afterOpenDelayMs)

  const topSlotCount =
    typeof window.inventoryStart === 'number'
      ? window.inventoryStart
      : window.slots.length

  const topSlots = window.slots
    .slice(0, topSlotCount)
    .filter(Boolean)

  log(
    `[menu] Menu "${window.title || ''}" opened with ${topSlots.length} item(s):`
  )

  for (const item of topSlots) {
    log(
      `[menu]   slot ${item.slot}: ${stripColorCodes(
        item.displayName || item.name
      )}`
    )
  }

  const target = topSlots.find((item) =>
    itemMatches(item, cfg.targetName)
  )

  if (!target) {
    log(
      `[menu] Could not find an item matching "${cfg.targetName}". See the slot list above and adjust CONFIG.menuSelect.targetName if needed.`
    )

    return
  }

  log(
    `[menu] Clicking slot ${target.slot} (matched "${cfg.targetName}")...`
  )

  await bot.clickWindow(target.slot, 0, 0)

  log('[menu] Click sent.')
}
// ------------------------------------------------------

// ---------------------- AUTO MENU (/menu -> click slot) ----------------------
// Registers the windowOpen listener BEFORE running `action`, so a fast
// server response can't be missed.
function openWindowAfter(bot, action, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      bot.removeListener('windowOpen', onOpen)
      reject(new Error('server did not open a window in time'))
    }, timeoutMs)

    function onOpen(window) {
      clearTimeout(timer)
      resolve(window)
    }

    bot.once('windowOpen', onOpen)

    try {
      action()
    } catch (err) {
      clearTimeout(timer)
      bot.removeListener('windowOpen', onOpen)
      reject(err)
    }
  })
}

async function runAutoMenu(bot, cfg, isAlive, log = logLine) {
  for (let attempt = 1; attempt <= cfg.retries; attempt++) {
    if (!isAlive()) return false

    try {
      log(
        `[auto-menu] (${attempt}/${cfg.retries}) Sending ${cfg.command}`
      )

      const window = await openWindowAfter(
        bot,
        () => bot.chat(cfg.command),
        cfg.windowOpenTimeoutMs
      )

      await sleep(cfg.afterOpenDelayMs)

      if (!isAlive()) return false

      if (cfg.slot >= window.slots.length) {
        throw new Error(
          `slot ${cfg.slot} does not exist (window has ${window.slots.length} slots)`
        )
      }

      const item = window.slots[cfg.slot]
      const label = item
        ? stripColorCodes(item.displayName || item.name)
        : 'empty'

      log(`[auto-menu] Clicking slot ${cfg.slot} (${label})...`)

      await bot.clickWindow(cfg.slot, 0, 0)

      log('[auto-menu] Click sent.')

      return true
    } catch (err) {
      log(`[auto-menu] Attempt ${attempt} failed: ${err.message}`)

      if (attempt < cfg.retries) {
        await sleep(cfg.retryDelayMs)
      }
    }
  }

  log('[auto-menu] Gave up after all attempts.')

  return false
}
// ------------------------------------------------------

// ---------------------- AUTO AFK (/afk -> chọn ngôi sao nether) ----------------------
// Tìm ô cần bấm trong phần chest của cửa sổ. Ưu tiên theo tên item; không thấy thì dùng
// fallbackSlot, nhưng chỉ khi ô đó thật sự có item (không bấm bừa vào ô trống).
function findAfkSlot(window, cfg) {
  const topCount =
    typeof window.inventoryStart === 'number'
      ? window.inventoryStart
      : window.slots.length

  for (let i = 0; i < topCount; i++) {
    const item = window.slots[i]

    if (item && item.name === cfg.item) {
      return { slot: i, via: 'item' }
    }
  }

  if (cfg.fallbackSlot < topCount && window.slots[cfg.fallbackSlot]) {
    return { slot: cfg.fallbackSlot, via: 'fallback' }
  }

  return null
}

async function runAfkSelect(bot, cfg, isAlive, log = logLine) {
  for (let attempt = 1; attempt <= cfg.retries; attempt++) {
    if (!isAlive()) return false

    try {
      log(`[auto-afk] (${attempt}/${cfg.retries}) Sending ${cfg.command}`)

      const window = await openWindowAfter(
        bot,
        () => bot.chat(cfg.command),
        cfg.windowOpenTimeoutMs
      )

      await sleep(cfg.afterOpenDelayMs)

      if (!isAlive()) return false

      const found = findAfkSlot(window, cfg)

      if (!found) {
        const items = window.slots
          .filter(Boolean)
          .slice(0, 40)
          .map((it) => `${it.slot}:${it.name}`)
          .join(', ')

        throw new Error(
          `không thấy "${cfg.item}" trong GUI (các ô có item: ${items || 'không có'})`
        )
      }

      if (found.via === 'fallback') {
        log(
          `[auto-afk] Không thấy "${cfg.item}" theo tên, dùng ô dự phòng ${found.slot} (${window.slots[found.slot].name}).`
        )
      }

      log(`[auto-afk] Clicking slot ${found.slot} (${window.slots[found.slot].name})...`)

      await bot.clickWindow(found.slot, 0, 0)

      log('[auto-afk] Click sent.')

      return true
    } catch (err) {
      log(`[auto-afk] Attempt ${attempt} failed: ${err.message}`)

      if (attempt < cfg.retries) {
        await sleep(cfg.retryDelayMs)
      }
    }
  }

  log('[auto-afk] Gave up after all attempts.')

  return false
}
// ------------------------------------------------------

// ---------------------- KICK REASON ----------------------
// Newer servers send kick reasons as typed NBT-style JSON, e.g.
// {"type":"compound","value":{"text":{"type":"string","value":"hi"}}}
// This flattens that into a normal chat component.
function simplifyTypedJson(node) {
  if (
    node &&
    typeof node === 'object' &&
    !Array.isArray(node) &&
    'type' in node &&
    'value' in node
  ) {
    const { type, value } = node

    if (type === 'compound') {
      const out = {}

      for (const [k, v] of Object.entries(value || {})) {
        out[k] = simplifyTypedJson(v)
      }

      return out
    }

    if (type === 'list') {
      const items =
        value && Array.isArray(value.value) ? value.value : []

      return items.map((it) =>
        simplifyTypedJson({ type: value.type, value: it })
      )
    }

    return value
  }

  return node
}

function extractComponentText(comp) {
  if (comp === null || comp === undefined) {
    return ''
  }

  if (typeof comp === 'string') {
    return comp
  }

  let text = comp.text || ''

  if (Array.isArray(comp.extra)) {
    text += comp.extra
      .map(extractComponentText)
      .join('')
  }

  return text
}

function formatKickReason(reason) {
  let comp = reason

  if (typeof reason === 'string') {
    try {
      comp = JSON.parse(reason)
    } catch (err) {
      return reason
    }
  }

  comp = simplifyTypedJson(comp)

  const text = extractComponentText(comp)

  return text || JSON.stringify(reason)
}
// ------------------------------------------------------

// ---------------------- ACCOUNTS ----------------------
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/

// trapdoor: 'auto' | 'look' | { x, y, z }
function normalizeTrapdoor(value) {
  if (value === undefined || value === null || value === 'auto') {
    return { value: 'auto' }
  }

  if (value === 'look' || value === 'facing') {
    return { value: 'look' }
  }

  let x
  let y
  let z

  if (Array.isArray(value) && value.length === 3) {
    ;[x, y, z] = value
  } else if (value && typeof value === 'object') {
    ;({ x, y, z } = value)
  }

  const isCoord = (n) =>
    (typeof n === 'number' && Number.isFinite(n)) ||
    (typeof n === 'string' && n.trim() !== '' && Number.isFinite(Number(n)))

  if ([x, y, z].every(isCoord)) {
    return {
      value: {
        x: Math.floor(Number(x)),
        y: Math.floor(Number(y)),
        z: Math.floor(Number(z)),
      },
    }
  }

  return {
    error:
      'trapdoor phải là "auto", "look" hoặc toạ độ {"x":..,"y":..,"z":..}',
  }
}

// Nhận mảng (hoặc {"accounts":[...]}) và trả về danh sách hợp lệ + cảnh báo/lỗi.
function normalizeAccounts(raw, max = CONFIG.maxAccounts) {
  const accounts = []
  const warnings = []
  const errors = []

  const list = Array.isArray(raw)
    ? raw
    : raw && Array.isArray(raw.accounts)
      ? raw.accounts
      : null

  if (!list) {
    errors.push('Nội dung phải là một mảng, hoặc {"accounts": [...]}.')

    return { accounts, warnings, errors }
  }

  const seen = new Set()

  list.forEach((entry, i) => {
    const label = `acc #${i + 1}`

    if (!entry || typeof entry !== 'object') {
      errors.push(`${label}: không hợp lệ (cần object có username/password).`)
      return
    }

    const username = String(entry.username ?? entry.name ?? '').trim()

    if (!NAME_RE.test(username)) {
      errors.push(
        `${label}: tên "${username}" không hợp lệ (3-16 ký tự, chỉ chữ/số/_).`
      )
      return
    }

    const key = username.toLowerCase()

    if (seen.has(key)) {
      errors.push(`${label}: trùng tên "${username}".`)
      return
    }

    seen.add(key)

    const password =
      entry.password === undefined || entry.password === null
        ? ''
        : String(entry.password)

    if (!password) {
      warnings.push(
        `${username}: không có mật khẩu -> bot sẽ không tự gửi lệnh đăng nhập.`
      )
    }

    const trapdoor = normalizeTrapdoor(entry.trapdoor)
    let totemPuller = entry.totemPuller === true

    if (trapdoor.error) {
      errors.push(`${username}: ${trapdoor.error} -> tắt totem puller cho acc này.`)
      totemPuller = false
    }

    accounts.push({
      username,
      password,
      totemPuller,
      trapdoor: trapdoor.value || 'auto',
      afk: entry.afk !== false, // mặc định bật; "afk": false để tắt riêng acc này
      autoStart: entry.autoStart !== false, // "autoStart": false = acc nằm chờ, bật bằng nút trên dashboard
    })
  })

  if (accounts.length > max) {
    warnings.push(
      `Có ${accounts.length} acc nhưng chỉ cho phép tối đa ${max}: bỏ qua ${accounts
        .slice(max)
        .map((a) => a.username)
        .join(', ')}.`
    )

    accounts.length = max
  }

  const watchPlayers =
    raw && !Array.isArray(raw) && Array.isArray(raw.watchPlayers)
      ? raw.watchPlayers.map((x) => String(x).trim()).filter((x) => NAME_RE.test(x))
      : []

  return { accounts, warnings, errors, watchPlayers }
}

// Tài khoản từ biến môi trường ACCOUNTS_JSON (dùng khi chạy trên cloud: không có đĩa lưu trữ và
// không được đưa mật khẩu lên GitHub). Cùng định dạng với accounts.json.
function loadAccountsFromEnv(env = process.env) {
  const raw = env.ACCOUNTS_JSON

  if (!raw || !String(raw).trim()) return null

  let parsed

  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    // Không đưa err.message vào: nó có thể trích nguyên một đoạn nội dung (có thể chứa mật khẩu).
    return {
      accounts: [],
      warnings: [],
      errors: ['ACCOUNTS_JSON không phải JSON hợp lệ (kiểm tra dấu ngoặc, dấu phẩy và dấu nháy kép).'],
    }
  }

  return normalizeAccounts(parsed)
}

// Cấu hình từ biến môi trường (Render đặt sẵn PORT và RENDER_EXTERNAL_URL). Trả về danh sách ghi chú.
function applyEnv(env = process.env) {
  const d = CONFIG.dashboard
  const notes = []

  if (env.PORT) {
    d.port = Number(env.PORT) || 10000
    d.host = '0.0.0.0' // Render yêu cầu nghe ở 0.0.0.0 (127.0.0.1 sẽ không nhận được kết nối)
    d.enabled = true
    d.trustProxy = true
    CONFIG.cloud = true
    CONFIG.logToFile = false
    CONFIG.exitWhenAllStopped = false // thoát ở đây chỉ khiến Render khởi động lại rồi lại vào đúng lúc server bảo trì
    // Mod totem-signal gửi tới 127.0.0.1 trên máy của người chơi: không bao giờ tới được bot trên cloud.
    CONFIG.totem.signal.enabled = false
  }

  if (env.RENDER_EXTERNAL_URL) d.publicUrl = String(env.RENDER_EXTERNAL_URL).replace(/\/+$/, '')

  if (env.DASH_KEY) {
    if (String(env.DASH_KEY).length >= 16) {
      d.key = String(env.DASH_KEY)
    } else {
      notes.push('DASH_KEY phải dài ít nhất 16 ký tự: đã bỏ qua, dùng key tự tạo (sẽ đổi mỗi lần khởi động).')
    }
  }

  if (env.WATCH_PLAYERS) {
    const names = String(env.WATCH_PLAYERS)
      .split(',')
      .map((x) => x.trim())
      .filter((x) => NAME_RE.test(x))

    if (names.length) CONFIG.totem.watchPlayers = names
  }

  if (env.NO_BROWSER) d.openBrowser = false

  if (env.MC_HOST) CONFIG.host = String(env.MC_HOST)

  if (env.MC_PORT && Number(env.MC_PORT) > 0) CONFIG.port = Number(env.MC_PORT)

  if (env.MC_VERSION) CONFIG.version = String(env.MC_VERSION)

  if (env.VIEW_DISTANCE && Number(env.VIEW_DISTANCE) >= 2) {
    CONFIG.viewDistance = Math.min(12, Math.round(Number(env.VIEW_DISTANCE)))
  }

  if (CONFIG.cloud && !d.key) {
    notes.push('Chưa đặt DASH_KEY: key sẽ ĐỔI mỗi lần Render khởi động lại. Hãy đặt DASH_KEY (>= 16 ký tự) trong Environment.')
  }

  return notes
}

function loadAccountsFile(file = CONFIG.accountsFile) {
  if (!fs.existsSync(file)) {
    return { accounts: [], warnings: [], errors: [], missing: true }
  }

  let raw

  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    return {
      accounts: [],
      warnings: [],
      errors: [`Không đọc được ${path.basename(file)}: ${err.message}`],
    }
  }

  return normalizeAccounts(raw)
}

// Hỏi 1 câu trên terminal. hidden = true: không hiện ký tự khi gõ (dùng cho mật khẩu).
function ask(rl, question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden) {
      rl.question(question, resolve)
      return
    }

    const original = rl._writeToOutput

    // Để readline tự in câu hỏi (in tay bằng process.stdout.write sẽ bị readline xoá mất),
    // rồi MỚI chặn phần echo các ký tự gõ vào.
    rl.question(question, (answer) => {
      rl._writeToOutput = original
      process.stdout.write('\n')
      resolve(answer)
    })

    rl._writeToOutput = () => {}
  })
}

// Nhập tên acc + mật khẩu ngay trong terminal.
async function promptAccounts(max = CONFIG.maxAccounts) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  })

  const accounts = []

  try {
    console.log('\n=== Nhập tài khoản (offline mode) ===')

    let count = 0

    while (!(count >= 1 && count <= max)) {
      const answer = (await ask(rl, `Số acc muốn log (1-${max}) [1]: `)).trim()

      count = answer === '' ? 1 : Number(answer)
    }

    for (let i = 1; i <= count; i++) {
      let username = ''

      while (!NAME_RE.test(username)) {
        username = (await ask(rl, `Acc #${i} - tên: `)).trim()

        if (!NAME_RE.test(username)) {
          console.log('  Tên không hợp lệ (3-16 ký tự, chỉ chữ/số/_).')
        } else if (
          accounts.some((a) => a.username.toLowerCase() === username.toLowerCase())
        ) {
          console.log('  Tên này đã nhập rồi.')
          username = ''
        }
      }

      const password = await ask(rl, `Acc #${i} - mật khẩu (gõ xong bấm Enter, sẽ KHÔNG hiện ký tự khi gõ): `, {
        hidden: true,
      })

      const puller = (
        await ask(rl, `Acc #${i} - bật totem puller (kéo pearl khi người được theo dõi nổ totem)? (y/N): `)
      )
        .trim()
        .toLowerCase()

      const wantsPuller = puller === 'y' || puller === 'yes'

      if (wantsPuller && CONFIG.totem.watchPlayers.length === 0) {
        const who = (await ask(rl, '  Tên người chơi cần theo dõi totem: ')).trim()

        if (NAME_RE.test(who)) CONFIG.totem.watchPlayers = [who]
      }

      accounts.push({
        username,
        password,
        totemPuller: wantsPuller,
        trapdoor: 'auto',
        afk: true,
      })
    }

    const save = (
      await ask(
        rl,
        `Lưu vào ${path.basename(CONFIG.accountsFile)} để lần sau khỏi nhập? Mật khẩu sẽ nằm dạng chữ thường trong file (y/N): `
      )
    )
      .trim()
      .toLowerCase()

    if (save === 'y' || save === 'yes') {
      fs.writeFileSync(
        CONFIG.accountsFile,
        JSON.stringify(
          CONFIG.totem.watchPlayers.length
            ? { watchPlayers: CONFIG.totem.watchPlayers, accounts }
            : { accounts },
          null,
          2
        ) + '\n',
        { mode: 0o600 }
      )

      console.log(`Đã lưu ${CONFIG.accountsFile}`)
    }
  } finally {
    rl.close()
  }

  return accounts
}
// ------------------------------------------------------

// ---------------------- TOTEM PULLER ----------------------
const AIM_TOLERANCE = 0.02 // rad (~1.1 độ) - đủ gần để coi là "đang ngắm đúng"

// Trapdoor mở được bằng chuột phải. iron_trapdoor thì không (chỉ mở bằng redstone).
function isPullableTrapdoorName(name) {
  return (
    typeof name === 'string' &&
    name.endsWith('trapdoor') &&
    name !== 'iron_trapdoor'
  )
}

const isPullableBlock = (block) => !!block && isPullableTrapdoorName(block.name)

const fmtPos = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`

function isWatchedPlayer(name, cfg = CONFIG.totem) {
  if (typeof name !== 'string' || !name) return false

  const lower = name.toLowerCase()

  return cfg.watchPlayers.some((p) => String(p).toLowerCase() === lower)
}

function isChatTrigger(message, cfg = CONFIG.totem) {
  if (typeof message !== 'string') return false

  const lower = message.trim().toLowerCase()

  return cfg.chatTriggers.some((t) => String(t).toLowerCase() === lower)
}

// ---------------------- HÌNH HỌC CLICK ----------------------
// Trapdoor đóng chỉ dày 3/16 ở nửa dưới, nên tâm cả khối nằm trên tấm gỗ: ngắm vào đó thì tia
// không chạm trapdoor (client thật cũng không "trỏ" được vào nó). Vì vậy ngắm vào tâm HÌNH DẠNG thật.
function shapeBounds(block) {
  const shapes = block && block.shapes

  if (!Array.isArray(shapes) || shapes.length === 0) return [0, 0, 0, 1, 1, 1]

  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]

  for (const sh of shapes) {
    for (let i = 0; i < 3; i++) {
      b[i] = Math.min(b[i], sh[i])
      b[i + 3] = Math.max(b[i + 3], sh[i + 3])
    }
  }

  return b
}

function aimPointOf(block) {
  const b = shapeBounds(block)
  const p = block.position

  return new Vec3(
    p.x + (b[0] + b[3]) / 2,
    p.y + (b[1] + b[4]) / 2,
    p.z + (b[2] + b[5]) / 2
  )
}

// Tia từ mắt tới tâm hình dạng: mặt bị tia chạm vào trước và điểm chạm (toạ độ trong khối 0..1),
// đúng thứ client thật gửi trong gói block_place.
function clickGeometry(eye, block) {
  const b = shapeBounds(block)
  const p = block.position
  const d = aimPointOf(block).minus(eye)
  const dir = [d.x, d.y, d.z]
  const e = [eye.x, eye.y, eye.z]
  const base = [p.x, p.y, p.z]
  let tEnter = -Infinity
  let axis = 1
  let sign = 1

  for (let a = 0; a < 3; a++) {
    if (Math.abs(dir[a]) < 1e-9) continue

    const t1 = (base[a] + b[a] - e[a]) / dir[a]
    const t2 = (base[a] + b[a + 3] - e[a]) / dir[a]
    const tNear = Math.min(t1, t2)

    if (tNear > tEnter) {
      tEnter = tNear
      axis = a
      sign = dir[a] > 0 ? -1 : 1
    }
  }

  const t = Number.isFinite(tEnter) ? Math.max(0, tEnter) : 0
  const hit = [0, 1, 2].map((a) => Math.min(1, Math.max(0, e[a] + dir[a] * t - base[a])))
  const face = [0, 0, 0]

  face[axis] = sign

  return { cursor: new Vec3(hit[0], hit[1], hit[2]), face: new Vec3(face[0], face[1], face[2]) }
}

const DIR_VECS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const directionNumber = (v) => Math.max(0, DIR_VECS.findIndex((d) => d[0] === v.x && d[1] === v.y && d[2] === v.z))
const directionVec = (n) => new Vec3(...(DIR_VECS[n] || DIR_VECS[1]))

// Chuột phải vào block với mặt + điểm chạm cho trước. Không dùng bot.activateBlock vì nó luôn tự
// quay đầu về tâm KHỐI trước khi click (chậm và làm lệch hướng nhìn đã ngắm).
async function rightClick(bot, block, face, cursor) {
  if (typeof bot.supportFeature === 'function' && bot.supportFeature('blockPlaceHasInsideBlock')) {
    bot._client.write('block_place', {
      location: block.position,
      direction: directionNumber(face),
      hand: 0,
      cursorX: cursor.x,
      cursorY: cursor.y,
      cursorZ: cursor.z,
      insideBlock: false,
      sequence: 0,
      worldBorderHit: false,
    })
    bot.swingArm()

    return
  }

  await bot.activateBlock(block, face, cursor)
}

/**
 * Mỗi acc bật totemPuller có 1 "puller":
 *  - luôn giữ bot NHÌN SẴN vào trapdoor (xoay đầu của mineflayer rất chậm: ~8°/tick,
 *    nên xoay lúc có tín hiệu sẽ mất tới nửa giây) -> lúc nổ totem chỉ còn việc click;
 *  - pull(): click phải 1 lần, kiểm tra trapdoor có đổi trạng thái không, thử lại nếu không;
 *  - chống click đôi bằng cooldown (trapdoor là công tắc).
 */
function createTotemPuller({
  bot,
  cfg = CONFIG.totem,
  trapdoor = 'auto',
  log = () => {},
  now = Date.now,
  sleepFn = sleep,
}) {
  let mode = trapdoor
  let target = null // Vec3 vị trí block trapdoor khi đã "armed"
  let enabled = true
  let busy = false
  let lastPullAt = 0
  let lastAimAt = 0
  let timer = null
  let lastNote = ''

  const note = (msg) => {
    if (msg !== lastNote) {
      lastNote = msg
      log(`[totem] ${msg}`)
    }
  }

  const center = (pos) => pos.offset(0.5, 0.5, 0.5)
  const eyePos = () =>
    bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0)
  const distanceTo = (pos) => eyePos().distanceTo(center(pos))

  function scanTrapdoors() {
    const positions = bot.findBlocks({
      matching: (block) => !!block && isPullableTrapdoorName(block.name),
      maxDistance: Math.ceil(cfg.reach) + 1,
      count: 32,
    })

    return positions
      .map((pos) => ({ pos, dist: distanceTo(pos) }))
      .filter((c) => c.dist <= cfg.reach)
      .sort((a, b) => a.dist - b.dist)
  }

  // Trả về Vec3 của trapdoor cần kéo, hoặc null (kèm ghi chú lý do).
  function resolveTarget() {
    if (!bot.entity) return null

    if (mode && typeof mode === 'object') {
      const pos = new Vec3(mode.x, mode.y, mode.z)
      const block = bot.blockAt(pos)

      if (!block) {
        note(`chunk chưa tải, đang chờ trapdoor ${fmtPos(pos)}...`)
        return null
      }

      if (!isPullableBlock(block)) {
        note(
          `khối tại ${fmtPos(pos)} là "${block.name}", không phải trapdoor mở được bằng tay`
        )
        return null
      }

      const dist = distanceTo(pos)

      if (dist > cfg.reach + 1) {
        note(
          `trapdoor ${fmtPos(pos)} cách ${dist.toFixed(1)} block, quá tầm với (~${(cfg.reach + 1).toFixed(1)})`
        )
        return null
      }

      return pos
    }

    if (mode === 'look') {
      const block = bot.blockAtCursor(cfg.reach)

      if (!isPullableBlock(block)) {
        note(
          `đang nhìn vào "${block ? block.name : 'không khí'}", không phải trapdoor trong tầm ${cfg.reach} block`
        )
        return null
      }

      return block.position.clone()
    }

    // auto
    const found = scanTrapdoors()

    if (found.length === 1) return found[0].pos

    if (found.length === 0) {
      note(`không thấy trapdoor nào trong tầm ${cfg.reach} block`)
    } else {
      note(
        `có ${found.length} trapdoor trong tầm (${found
          .map((c) => fmtPos(c.pos))
          .join(', ')}) - không đoán bừa. Dùng "totem set x y z" hoặc ghi toạ độ vào accounts.json`
      )
    }

    return null
  }

  function tryArm() {
    const pos = resolveTarget()

    if (!pos) {
      target = null
      return false
    }

    if (!target || !target.equals(pos)) {
      const block = bot.blockAt(pos)

      log(
        `[totem] Đã khoá trapdoor ${fmtPos(pos)} (${block ? block.name : '?'}, cách ${distanceTo(pos).toFixed(1)} block) - sẵn sàng.`
      )

      lastNote = ''
    }

    target = pos

    return true
  }

  // Lệch bao nhiêu radian giữa hướng nhìn hiện tại và tâm trapdoor.
  // Điểm cần ngắm = tâm hình dạng HIỆN TẠI của trapdoor (đóng/mở có hình dạng khác nhau).
  const aimTarget = () => {
    const block = bot.blockAt(target)

    return block ? aimPointOf(block) : center(target)
  }

  function aimError() {
    const delta = aimTarget().minus(eyePos())
    const yaw = Math.atan2(-delta.x, -delta.z)
    const pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z))
    const dYaw = Math.abs(
      Math.atan2(Math.sin(yaw - bot.entity.yaw), Math.cos(yaw - bot.entity.yaw))
    )
    const dPitch = Math.abs(pitch - bot.entity.pitch)

    return Math.max(dYaw, dPitch)
  }

  async function aim() {
    if (!target || !bot.entity) return

    const yaw = bot.entity.yaw
    const pitch = bot.entity.pitch

    // force=true: nhảy thẳng tới hướng cần nhìn (không xoay từng bước nhỏ).
    await bot.lookAt(aimTarget(), true)

    if (bot.entity.yaw !== yaw || bot.entity.pitch !== pitch) {
      lastAimAt = now()
    }
  }

  async function waitForChange(beforeState, ms) {
    const end = now() + ms

    while (now() < end) {
      const block = bot.blockAt(target)

      if (block && block.stateId !== beforeState) return true

      await sleepFn(20)
    }

    const block = bot.blockAt(target)

    return !!(block && block.stateId !== beforeState)
  }

  async function pull(source = 'manual', t0 = performance.now()) {
    if (!enabled) return { ok: false, reason: 'disabled' }
    if (!bot.entity) return { ok: false, reason: 'not-in-world' }
    if (busy) return { ok: false, reason: 'busy' }

    const t = now()

    // Lệnh gõ tay (manual) bỏ qua cooldown để bạn test thoải mái.
    if (source !== 'manual' && lastPullAt && t - lastPullAt < cfg.cooldownMs) {
      return { ok: false, reason: 'cooldown' }
    }

    if (!target && !tryArm()) return { ok: false, reason: 'not-armed' }

    const block = bot.blockAt(target)

    if (!isPullableBlock(block)) {
      target = null

      return { ok: false, reason: 'target-gone' }
    }

    busy = true
    lastPullAt = t

    try {
      // Đang sneak mà cầm item thì server bỏ qua click vào block -> nhả sneak.
      if (bot.controlState && bot.controlState.sneak) {
        bot.setControlState('sneak', false)
      }

      const aimed =
        aimError() <= AIM_TOLERANCE && now() - lastAimAt >= cfg.aimSettleMs

      if (!aimed) {
        await aim()

        // Chờ 1 tick để server nhận rotation TRƯỚC khi nhận click.
        if (typeof bot.waitForTicks === 'function') {
          await bot.waitForTicks(1)
        } else {
          await sleepFn(55)
        }
      }

      const before = block.stateId

      for (let attempt = 0; attempt <= cfg.retries; attempt++) {
        const live = bot.blockAt(target) || block
        const g = clickGeometry(eyePos(), live)

        await rightClick(bot, live, g.face, g.cursor)

        const ms = performance.now() - t0

        log(
          `[totem] ${attempt === 0 ? 'Click' : `Click lại (#${attempt})`} gửi sau ${ms.toFixed(1)}ms (nguồn: ${source}${aimed ? '' : ', phải ngắm lại'}).`
        )

        if (await waitForChange(before, cfg.verifyMs)) {
          log('[totem] Trapdoor đã đổi trạng thái - kéo pearl OK.')

          return { ok: true, attempts: attempt + 1, ms }
        }

        log('[totem] Chưa thấy trapdoor đổi trạng thái.')
      }

      log(
        '[totem] KHÔNG xác nhận được trapdoor đã đổi trạng thái - hãy kiểm tra thủ công!'
      )

      return { ok: false, reason: 'unconfirmed' }
    } catch (err) {
      log(`[totem] Lỗi khi kéo: ${err.message}`)

      return { ok: false, reason: 'error', error: err.message }
    } finally {
      busy = false
    }
  }

  async function tick() {
    if (busy || !bot.entity) return

    try {
      if (!target) {
        if (tryArm()) await aim()

        return
      }

      const block = bot.blockAt(target)

      if (!isPullableBlock(block) || distanceTo(target) > cfg.reach + 1) {
        target = null

        return
      }

      if (aimError() > AIM_TOLERANCE) await aim()
    } catch (err) {
      log(`[totem] Lỗi khi giữ ngắm: ${err.message}`)
    }
  }

  function start() {
    stop()

    if (typeof bot.setControlState === 'function') {
      bot.setControlState('sneak', false)
    }

    // Thử khoá ngay; nếu chunk chưa tải thì vòng lặp bên dưới sẽ thử lại.
    if (tryArm()) {
      aim().catch((err) => log(`[totem] Lỗi khi ngắm: ${err.message}`))
    }

    timer = setInterval(tick, cfg.reaimIntervalMs)
  }

  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  // Đổi trapdoor mục tiêu sang toạ độ cụ thể.
  function setTarget(pos) {
    mode = { x: pos.x, y: pos.y, z: pos.z }
    target = null

    const ok = tryArm()

    if (ok) {
      aim().catch((err) => log(`[totem] Lỗi khi ngắm: ${err.message}`))
    }

    return ok
  }

  function setEnabled(value) {
    enabled = !!value
  }

  function status() {
    return {
      enabled,
      armed: !!target,
      target: target ? { x: target.x, y: target.y, z: target.z } : null,
      mode,
      busy,
      lastPullAt,
    }
  }

  return { start, stop, pull, setTarget, setEnabled, status, tryArm, aim }
}

// Tín hiệu "người được theo dõi nổ totem" tới từ 3 nguồn: gói tin trực tiếp, mod Fabric, chat.
// Mọi puller đều được kích hoạt; mỗi puller tự chống trùng bằng busy/cooldown.
const lastDispatchAt = new Map()

const PULL_FAIL_TEXT = {
  'not-armed': 'chưa khoá được trapdoor (xem dòng [totem] phía trên để biết lý do)',
  'target-gone': 'trapdoor mục tiêu không còn nữa',
  'not-in-world': 'chưa vào server',
}

function dispatchTotemPop(
  player,
  source,
  { list = sessions, cfg = CONFIG.totem, t0 = performance.now(), now = Date.now } = {}
) {
  if (!cfg.enabled || !isWatchedPlayer(player, cfg)) return []

  // Cùng 1 lần nổ totem thường được báo nhiều lần (mod + gói tin + mỗi acc 1 lần).
  const key = player.toLowerCase()
  const t = now()

  if (t - (lastDispatchAt.get(key) || 0) < (cfg.dedupeMs || 0)) return []

  lastDispatchAt.set(key, t)

  const jobs = list
    .filter((session) => session.puller)
    .map((session) =>
      session.puller.pull(source, t0).then((result) => {
        if (!result.ok && PULL_FAIL_TEXT[result.reason]) {
          session.log(`[totem] KHÔNG kéo được: ${PULL_FAIL_TEXT[result.reason]}.`)
        }

        if (result.ok && typeof session.setActivity === 'function') {
          session.setActivity(`Đã kéo pearl (${result.ms.toFixed(0)}ms)`)
        }

        return result
      })
    )

  logLine(
    `[totem] ${player} nổ totem (nguồn: ${source}) -> ${jobs.length} acc đang kéo pearl.`
  )

  return jobs
}

// Gói entity_status với status 35 = "totem of undying" vừa nổ trên entity đó.
function handleEntityStatus(bot, packet, dispatch = dispatchTotemPop) {
  if (!packet || packet.entityStatus !== 35) return false

  const entity = bot.entities[packet.entityId]

  if (!entity || entity.type !== 'player') return false

  dispatch(entity.username, 'packet')

  return true
}

// Hỏi dịch vụ ngoài xem bot đang ra Internet bằng IP nào (chỉ dùng khi chạy cloud). Trả về chuỗi IP hoặc null.
function logPublicIp(url = process.env.IP_CHECK_URL || 'https://api.ipify.org') {
  return new Promise((resolve) => {
    let req

    try {
      req = (String(url).startsWith('https') ? require('https') : http).get(url, { timeout: 4000 }, (res) => {
        let body = ''

        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          if (body.length < 64) body += chunk
        })
        res.on('end', () => {
          const ip = body.trim()

          if (res.statusCode === 200 && /^[0-9a-fA-F:.]{3,45}$/.test(ip)) {
            logLine(`[net] IP ra Internet của bot: ${ip} (IP này đổi khi Render khởi động lại; nếu server bắt xác nhận IP mới thì đây là IP cần xác nhận)`)
            resolve(ip)
          } else {
            resolve(null)
          }
        })
      })
    } catch (err) {
      resolve(null)
      return
    }

    req.on('timeout', () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
  })
}

// HTTP server nhận tín hiệu từ mod Fabric "totem-signal".
function createSignalServer({
  onPop,
  urlPath = '/totem-pop',
  maxBodyBytes = 4096,
}) {
  return http.createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== urlPath) {
      response.writeHead(404)
      response.end()
      return
    }

    // Bắt buộc application/json: trình duyệt không thể gửi kiểu này sang localhost
    // từ một trang web lạ nếu không có preflight (mà server này không trả CORS).
    const type = String(request.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase()

    if (type !== 'application/json') {
      response.writeHead(415)
      response.end()
      return
    }

    const chunks = []
    let size = 0
    let tooBig = false

    request.on('data', (chunk) => {
      if (tooBig) return

      size += chunk.length

      if (size > maxBodyBytes) {
        tooBig = true
        response.writeHead(413, { Connection: 'close' })
        response.end(() => request.destroy())
        return
      }

      chunks.push(chunk)
    })

    request.on('end', () => {
      if (tooBig) return

      let signal

      try {
        signal = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch (err) {
        response.writeHead(400, { 'Content-Type': 'text/plain' })
        response.end('Invalid JSON')
        return
      }

      if (
        signal &&
        signal.type === 'totem_pop' &&
        typeof signal.player === 'string' &&
        signal.player.length <= 64
      ) {
        onPop(signal.player, 'mod')
      }

      response.writeHead(204)
      response.end()
    })
  })
}

function startSignalServer() {
  const cfg = CONFIG.totem.signal

  if (!CONFIG.totem.enabled || !cfg.enabled) return null

  const server = createSignalServer({
    onPop: (player, source) => dispatchTotemPop(player, source),
    urlPath: cfg.path,
    maxBodyBytes: cfg.maxBodyBytes,
  })

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      logLine(
        `[signal] Cổng ${cfg.port} đang bị chiếm (MinecraftBot hoặc một bản bot khác đang chạy?). Mod totem-signal gửi cứng tới cổng ${cfg.port} nên bot này sẽ KHÔNG nhận tín hiệu từ mod. Tắt bot kia, hoặc đổi cổng (cả trong CONFIG lẫn mod).`
      )
    } else {
      logLine(`[signal] Lỗi: ${err.message}`)
    }
  })

  server.listen(cfg.port, cfg.host, () => {
    logLine(`[signal] Lắng nghe totem từ mod: http://${cfg.host}:${cfg.port}${cfg.path}`)
  })

  return server
}
// ------------------------------------------------------

// ---------------------- SESSIONS (1 acc = 1 session) ----------------------
// Bộ đệm vòng có giới hạn (không bao giờ phình to).
class Ring {
  constructor(n) {
    this.n = n
    this.a = []
  }

  push(x) {
    this.a.push(x)

    if (this.a.length > this.n) this.a.shift()
  }

  toArray() {
    return this.a.slice()
  }
}

// Sự kiện cho dashboard: 'log', 'chat', 'window', 'activity'.
const bus = new EventEmitter()

bus.setMaxListeners(30)

const sessions = []
let selectedIndex = 0
let shuttingDown = false
let nextConnectAt = 0
let signalServer = null
let statusTimer = null

function createSession(account, index) {
  const session = {
    index,
    name: account.username,
    account,
    bot: null,
    state: 'idle',
    puller: null,
    reconnectTimer: null,
    reconnectAttempts: 0,
    manual: false,
    stopped: false,
    startToken: 0,
    kickCounts: {},
    spawnedAt: 0,
    activity: 'Chờ kết nối',
    logs: new Ring(CONFIG.dashboard.historyLines),
    chat: new Ring(CONFIG.dashboard.historyLines),
    timeline: new Ring(30),
    moveTimers: {},
  }

  session.log = (text) => {
    const entry = { t: Date.now(), text: redact(text) }

    session.logs.push(entry)
    bus.emit('log', session, entry)
    logLine(`<${account.username}> ${text}`)
  }

  session.setActivity = (text) => {
    if (session.activity === text) return

    session.activity = text
    session.timeline.push({ t: Date.now(), text })
    bus.emit('activity', session)
  }

  return session
}

const getBot = (session) =>
  session && session.bot && session.bot.entity ? session.bot : null

// Các lần nối (cả lúc đầu lẫn reconnect) cách nhau >= connectStaggerMs để khỏi bị throttle.
async function waitForConnectSlot() {
  const at = Math.max(Date.now(), nextConnectAt)

  nextConnectAt = at + CONFIG.connectStaggerMs

  const wait = at - Date.now()

  if (wait > 0) {
    await sleep(wait)
  }
}

// ---------------------- RECONNECT ----------------------
// Tìm rule xử lý phù hợp với nội dung kick (xem CONFIG.kickRules). Trả về null nếu không rule nào khớp.
function classifyKick(text, rules = CONFIG.kickRules) {
  const clean = stripColorCodes(String(text || ''))
    .replace(/&[0-9a-fk-or]/gi, '')
    .normalize('NFC')

  return (rules || []).find((rule) => rule.match.test(clean)) || null
}

// Số acc đã dừng hết thì tự thoát (chỉ khi chạy từ dòng lệnh, không áp dụng khi test).
let exitOnAllStopped = false

function maybeExitWhenAllStopped() {
  if (!exitOnAllStopped || !CONFIG.exitWhenAllStopped || shuttingDown) return

  if (sessions.length === 0 || !sessions.every((s) => s.stopped)) return

  logLine('[bot] Tất cả acc đã dừng nên chương trình tự thoát. Chạy lại khi muốn vào server.')

  setTimeout(shutdown, 1500)
}

// Dừng hẳn 1 acc: huỷ lịch nối lại, ngắt kết nối, không tự vào lại cho tới khi được bật tay.
function stopSession(session, reason = 'Đã tắt', { auto = false } = {}) {
  session.stopped = true
  session.startToken = (session.startToken || 0) + 1 // huỷ lượt đang chờ nối (nếu có)
  clearTimeout(session.reconnectTimer)
  session.reconnectTimer = null
  session.reconnectAttempts = 0
  session.manual = false

  if (session.puller) session.puller.stop()

  const current = session.bot

  session.state = 'stopped'
  session.setActivity(reason)
  session.log(`[bot] ${reason}`)

  if (current) {
    try {
      current.quit('stopped')
    } catch (err) {
      // ignore
    }
  }

  if (auto) maybeExitWhenAllStopped()
}

function stopAllSessions(reason) {
  for (const session of sessions) {
    if (!session.stopped) stopSession(session, reason, { auto: true })
  }
}

function scheduleReconnect(session, wasStable, kickText) {
  if (session.stopped || shuttingDown) {
    return
  }

  if (!CONFIG.autoReconnect && !session.manual) {
    return
  }

  // Never schedule twice (error + end, kick + end, etc.)
  if (session.reconnectTimer) {
    return
  }

  if (wasStable) {
    session.reconnectAttempts = 0
  }

  let delay = Math.min(
    CONFIG.reconnectDelayMs *
      Math.pow(CONFIG.reconnectBackoffFactor, session.reconnectAttempts),
    CONFIG.reconnectMaxDelayMs
  )

  const rule = session.manual ? null : classifyKick(kickText)

  if (rule) {
    const counts = session.kickCounts || (session.kickCounts = {})
    const n = (counts[rule.name] = (counts[rule.name] || 0) + 1)
    const max = rule.maxAttempts || 0

    if (max > 0 && n >= max) {
      session.log(`[bot] Lý do kick: ${rule.label} (lần ${n}/${max}) -> không thử lại nữa.`)

      if (rule.stopAll) {
        stopAllSessions(`Đã dừng: ${rule.label}`)
      } else {
        stopSession(session, `Đã dừng: ${rule.label}`, { auto: true })
      }

      return
    }

    if (rule.delayMs) delay = Math.max(delay, rule.delayMs)

    session.log(`[bot] Lý do kick: ${rule.label} (lần ${n}${max ? `/${max}` : ''}).`)
  }

  if (session.manual) {
    delay = 1000
    session.manual = false
    session.reconnectAttempts = 0
  }

  session.reconnectAttempts++
  session.state = 'waiting-reconnect'
  session.setActivity(`Chờ nối lại (${Math.round(delay / 1000)}s)`)

  session.log(
    `[bot] Reconnecting in ${Math.round(delay / 1000)}s (attempt #${session.reconnectAttempts})...`
  )

  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null
    startSession(session)
  }, delay)
}
// ------------------------------------------------------

// Ping server như danh sách server của game thật (xem CONFIG.preflightPing). Không bao giờ ném lỗi.
async function preflightPing(session) {
  const cfg = CONFIG.preflightPing

  if (!cfg || !cfg.enabled) return

  session.state = 'connecting'
  session.setActivity('Đang ping server...')

  const t0 = Date.now()
  let timer = null

  try {
    const pinging = require('minecraft-protocol').ping({
      host: CONFIG.host,
      port: CONFIG.port,
      version: CONFIG.version,
      closeTimeout: cfg.timeoutMs,
      noPongTimeout: 2000,
    })

    pinging.catch(() => {}) // tránh "unhandled rejection" nếu hết thời gian trước

    const res = await Promise.race([
      pinging,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('quá thời gian chờ')), cfg.timeoutMs)
      }),
    ])

    const players = res && res.players ? `${res.players.online}/${res.players.max}` : '?'
    const ver = res && res.version && res.version.name ? res.version.name : '?'

    session.log(`[ping] Server trả lời sau ${Date.now() - t0}ms: phiên bản ${ver}, ${players} người chơi.`)

    if (cfg.afterMs > 0) await sleep(cfg.afterMs)
  } catch (err) {
    session.log(`[ping] Không ping được server sau ${Date.now() - t0}ms: ${err.code || err.message}`)
  } finally {
    clearTimeout(timer)
  }
}

async function startSession(session) {
  if (shuttingDown) return

  session.stopped = false

  const token = (session.startToken = (session.startToken || 0) + 1)
  const cancelled = () => shuttingDown || session.stopped || session.startToken !== token

  session.state = 'waiting-slot'

  await waitForConnectSlot()

  if (cancelled()) return

  await preflightPing(session)

  if (cancelled()) return

  connectSession(session)
}

// ---------------------- CONNECT ONE ACCOUNT ----------------------
function connectSession(session) {
  const { account } = session
  const log = session.log

  session.state = 'connecting'
  session.setActivity('Đang kết nối...')

  console.log(
    `[bot] Connecting to ${CONFIG.host}:${CONFIG.port} as "${account.username}" (offline mode)...`
  )

  const bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: account.username,
    version: CONFIG.version,
    auth: CONFIG.auth,
    viewDistance: CONFIG.viewDistance,
  })

  session.bot = bot

  if (account.password) {
    secrets.add(account.password)
  }

  // Chẩn đoán: nhớ tên ~40 gói tin đầu tiên server gửi. Nếu bị cắt kết nối TRƯỚC khi vào game thì in ra
  // để biết server dừng ở bước nào (không nhận được gì = server/proxy đóng ngay sau khi nối).
  const connectedAt = Date.now()
  const earlyPackets = []
  const onEarlyPacket = (data, meta) => {
    if (earlyPackets.length < 40) earlyPackets.push(`${meta.state}:${meta.name}`)
  }

  bot._client.on('packet', onEarlyPacket)

  let antiAfkTimer = null
  let autoEatTimer = null
  let connectTimer = null
  let fallbackTimer = null
  let menuTimer = null
  let afkTimer = null
  let isEating = false

  let ended = false
  let spawnedAt = 0
  let lastKickText = ''
  let loginSeen = false
  let menuStarted = false
  let afkStarted = false

  const isAlive = () => !ended
  const menuCfg = CONFIG.autoMenu
  const afkCfg = CONFIG.autoAfk
  const menuOn = !!(menuCfg && menuCfg.enabled)
  const afkOn = !!(afkCfg && afkCfg.enabled && account.afk !== false)
  const isPuller = account.totemPuller && CONFIG.totem.enabled

  // ---------------------- TOTEM PULLER ----------------------
  const puller = isPuller
    ? createTotemPuller({
        bot,
        cfg: CONFIG.totem,
        trapdoor: account.trapdoor,
        log,
      })
    : null

  session.puller = puller

  // Nguồn 1: gói tin entity_status 35 (totem) trực tiếp từ server. Mineflayer không có
  // sự kiện riêng cho totem nên nghe gói tin thô. Chỉ nhận được khi người đó đang ở gần bot.
  bot._client.on('entity_status', (packet) => handleEntityStatus(bot, packet))

  // ---------------------- CONNECT WATCHDOG ----------------------
  connectTimer = setTimeout(() => {
    if (spawnedAt || ended) {
      return
    }

    log('[bot] Connect attempt timed out.')

    try {
      bot.end('connectTimeout')
    } catch (err) {
      // ignore
    }

    // If end() never fires the 'end' event, force it.
    setTimeout(() => handleEnd('connectTimeout'), 3000)
  }, CONFIG.connectTimeoutMs)

  // ---------------------- AUTO MENU TRIGGER ----------------------
  function tryStartAutoMenu(why) {
    if (
      !menuCfg ||
      !menuCfg.enabled ||
      menuStarted ||
      ended ||
      !spawnedAt
    ) {
      return
    }

    menuStarted = true
    clearTimeout(fallbackTimer)
    session.setActivity('Chờ mở /menu')

    // Don't open the menu before the startup commands (e.g. login) went out.
    const earliest =
      spawnedAt + CONFIG.autoCommandDelayMs + 1000

    const delay = Math.max(
      menuCfg.afterLoginDelayMs,
      earliest - Date.now()
    )

    log(
      `[auto-menu] ${why}; opening menu in ${Math.round(delay)}ms...`
    )

    menuTimer = setTimeout(async () => {
      let ok = false

      session.setActivity('Đang mở /menu')

      try {
        ok = await runAutoMenu(bot, menuCfg, isAlive, log)
      } catch (err) {
        log(`[auto-menu] Failed: ${err.message}`)
      }

      // /afk chỉ chạy sau khi /menu thành công và đã chờ server đổi xong.
      if (ok) {
        session.setActivity('Đã chọn server từ /menu')
        tryStartAfk('Menu done', afkCfg ? afkCfg.afterMenuDelayMs : 0)
      } else if (afkOn) {
        log('[auto-afk] Bỏ qua vì auto-menu không thành công.')
      }
    }, delay)
  }

  // ---------------------- AUTO AFK TRIGGER ----------------------
  function tryStartAfk(why, delayMs) {
    if (!afkOn || afkStarted || ended || !spawnedAt) {
      return
    }

    afkStarted = true
    clearTimeout(fallbackTimer)
    session.setActivity('Chờ /afk')

    log(
      `[auto-afk] ${why}; sending ${afkCfg.command} in ${Math.round(delayMs)}ms...`
    )

    afkTimer = setTimeout(() => {
      session.setActivity('Đang chọn khu AFK')

      runAfkSelect(bot, afkCfg, isAlive, log)
        .then((ok) => session.setActivity(ok ? 'Đang AFK' : 'Chọn khu AFK thất bại'))
        .catch((err) => {
          log(`[auto-afk] Failed: ${err.message}`)
        })
    }, delayMs)
  }

  // ---------------------- END / RECONNECT ----------------------
  function handleEnd(reason) {
    if (ended) {
      return
    }

    ended = true

    if (session.bot === bot) {
      session.bot = null
      session.puller = null
    }

    session.state = session.stopped ? 'stopped' : 'offline'

    if (!spawnedAt) {
      const secs = Math.round((Date.now() - connectedAt) / 100) / 10

      log(
        `[bot] Mất kết nối sau ${secs}s, TRƯỚC khi vào được game. Gói tin đã nhận: ${
          earlyPackets.length ? earlyPackets.join(' ') : '(không nhận được gói tin nào)'
        }`
      )

      if (!earlyPackets.length) {
        log(
          '[bot] Server/proxy đóng kết nối ngay sau khi nối: thường do IP bị chặn hoặc bị giới hạn nối dồn, chống bot, hoặc server đang bảo trì. Thử vào bằng game Minecraft thật từ cùng máy/mạng để so sánh.'
        )
      }
    }

    bot._client.removeListener('packet', onEarlyPacket)
    session.spawnedAt = 0

    if (!session.stopped) {
      session.setActivity(`Mất kết nối: ${reason || 'không rõ lý do'}`)
    }

    log(
      `[bot] Disconnected: ${reason || '(no reason given)'}`
    )

    clearInterval(antiAfkTimer)
    clearInterval(autoEatTimer)
    clearTimeout(connectTimer)
    clearTimeout(fallbackTimer)
    clearTimeout(menuTimer)
    clearTimeout(afkTimer)

    if (puller) {
      puller.stop()
    }

    const wasStable =
      spawnedAt > 0 &&
      Date.now() - spawnedAt >= CONFIG.stableConnectionMs

    scheduleReconnect(session, wasStable, lastKickText)
  }

  bot.once('spawn', () => {
    spawnedAt = Date.now()
    bot._client.removeListener('packet', onEarlyPacket)
    clearTimeout(connectTimer)
    session.state = 'online'
    session.spawnedAt = spawnedAt
    session.kickCounts = {}
    session.setActivity('Đã vào server')

    if (bot.inventory) bot.inventory.on('updateSlot', winDirty)

    console.log(
      `[bot] <${account.username}> Spawned in the world. Connected successfully.`
    )

    // ---------------------- LOGIN + AUTO COMMANDS ----------------------
    const startup = []

    if (account.password) {
      startup.push({
        text: CONFIG.loginCommand.replace('{password}', () => account.password),
        secret: true,
      })
    }

    for (const cmd of CONFIG.autoCommands || []) {
      startup.push({ text: cmd, secret: false })
    }

    if (startup.length > 0) {
      setTimeout(() => {
        if (ended) return

        for (const cmd of startup) {
          bot.chat(cmd.text)

          if (cmd.secret) session.setActivity('Đã gửi lệnh đăng nhập')

          log(
            cmd.secret
              ? '[bot] Sent login command (password hidden).'
              : `[bot] Auto-sent startup command: ${cmd.text}`
          )
        }
      }, CONFIG.autoCommandDelayMs)
    }

    // ---------------------- AUTO MENU (/menu + slot) ----------------------
    if (menuCfg && menuCfg.enabled) {
      if (loginSeen) {
        tryStartAutoMenu('Login already detected')
      } else {
        fallbackTimer = setTimeout(
          () =>
            tryStartAutoMenu(
              'No login message seen, using fallback timer'
            ),
          menuCfg.loginFallbackDelayMs
        )
      }
    }

    // autoMenu tắt nhưng autoAfk bật: tự chạy /afk sau khi đăng nhập.
    if (!menuOn && afkOn) {
      if (loginSeen) {
        tryStartAfk('Login already detected', 1500)
      } else {
        fallbackTimer = setTimeout(
          () => tryStartAfk('No login message seen, using fallback timer', 0),
          afkCfg.loginFallbackDelayMs
        )
      }
    }

    // ---------------------- OLD HOTBAR MENU (disabled by default) ----------------------
    if (
      CONFIG.menuSelect &&
      CONFIG.menuSelect.enabled
    ) {
      setTimeout(() => {
        selectMenuOption(
          bot,
          CONFIG.menuSelect,
          log
        ).catch((err) => {
          log(
            `[menu] Failed: ${err.message}`
          )
        })
      }, CONFIG.menuSelect.delayAfterSpawnMs)
    }

    // ---------------------- ANTI AFK ----------------------
    if (CONFIG.antiAfk) {
      antiAfkTimer = setInterval(() => {
        try {
          bot.setControlState('jump', true)

          setTimeout(() => {
            bot.setControlState('jump', false)
          }, 400)

        } catch (err) {
          console.error(
            `[bot] <${account.username}> anti-afk error:`,
            err.message
          )
        }
      }, CONFIG.antiAfkIntervalMs)
    }

    // ---------------------- AUTO EAT ----------------------
    if (CONFIG.autoEat) {
      autoEatTimer = setInterval(
        async () => {
          if (
            isEating ||
            bot.food > CONFIG.autoEatStartAt
          ) {
            return
          }

          isEating = true

          try {
            const food = await eatFood(bot)

            log(
              `[bot] Ate ${food.name}. Hunger: ${bot.food}/20`
            )

            session.setActivity(`Đã ăn ${food.name}`)
          } catch (err) {
            // No food = do nothing
          } finally {
            isEating = false
          }
        },
        CONFIG.autoEatCheckMs
      )

      console.log(
        `[bot] <${account.username}> Auto-eat enabled (triggers at hunger <= ${CONFIG.autoEatStartAt}).`
      )
    }

    // ---------------------- TOTEM PULLER START ----------------------
    if (puller) {
      puller.start()
    }
  })

  // Sang world/dimension khác hoặc bị server dịch chuyển -> khoá lại trapdoor.
  if (puller) {
    bot.on('respawn', () => puller.start())
    bot.on('forcedMove', () => puller.tryArm() && puller.aim().catch(() => {}))
  }

  // Cửa sổ/túi đồ thay đổi -> báo dashboard (nó tự gộp và chỉ gửi khi có người xem).
  const winDirty = () => bus.emit('window', session)

  bot.on('windowOpen', (win) => {
    win.on('updateSlot', winDirty)
    winDirty()
  })
  bot.on('windowClose', winDirty)
  bot.on('heldItemChanged', winDirty)

  // ---------------------- CHAT ----------------------
  bot.on('message', (jsonMsg) => {
    const text = jsonMsg.toString().trim()

    if (text.length > 0) {
      const entry = { t: Date.now(), text: redact(text) }

      session.chat.push(entry)
      bus.emit('chat', session, entry)
      logLine(`<${account.username}> [chat] ${text}`)
    }

    // Detect "you are logged in" for the auto menu.
    if ((menuOn || afkOn) && !loginSeen && text) {
      const lower = stripColorCodes(text).toLowerCase()

      if (menuCfg.loginPatterns.some((p) => lower.includes(p))) {
        loginSeen = true

        if (menuOn) {
          tryStartAutoMenu('Login detected')
        } else {
          tryStartAfk('Login detected', 1500)
        }
      }
    }
  })

  // ---------------------- IN-GAME COMMANDS ----------------------
  bot.on('chat', (username, message) => {
    if (username === bot.username) {
      return
    }

    // Nguồn 3: người trong watchPlayers gõ "v" -> kéo ngay.
    if (isWatchedPlayer(username) && isChatTrigger(message)) {
      dispatchTotemPop(username, 'chat')
      return
    }

    if (
      CONFIG.chatPrefix &&
      message.startsWith(CONFIG.chatPrefix) &&
      canUseChatCommands(username)
    ) {
      const cmd = message
        .slice(CONFIG.chatPrefix.length)
        .trim()
        .toLowerCase()

      handleIngameCommand(
        bot,
        username,
        cmd
      )
    }
  })

  bot.on('whisper', (username, message) => {
    if (username === bot.username) {
      return
    }

    if (isWatchedPlayer(username) && isChatTrigger(message)) {
      dispatchTotemPop(username, 'whisper')
    }
  })

  // ---------------------- KICK ----------------------
  bot.on('kicked', (reason) => {
    lastKickText = formatKickReason(reason)

    log(
      `[bot] Kicked from server: ${lastKickText}`
    )
  })

  // ---------------------- ERROR ----------------------
  bot.on('error', (err) => {
    console.error(
      `[bot] <${account.username}> Connection error:`,
      err.code ? `${err.code} (${err.message})` : err.message
    )
  })

  // ---------------------- DISCONNECT ----------------------
  bot.on('end', handleEnd)

  return bot
}

// ---------------------- IN-GAME COMMAND HANDLER ----------------------
// Lệnh bắt đầu bằng chatPrefix (vd. !pos) chỉ nhận từ người trong watchPlayers,
// tránh người lạ hỏi tọa độ hoặc làm bot spam chat.
function canUseChatCommands(username) {
  return isWatchedPlayer(username)
}

function handleIngameCommand(
  bot,
  username,
  cmd
) {
  switch (cmd) {
    case 'hello':
      bot.chat(`Hi ${username}!`)
      break

    case 'pos': {
      const p = bot.entity.position

      bot.chat(
        `I'm at ${p.x.toFixed(1)}, ${p.y.toFixed(
          1
        )}, ${p.z.toFixed(1)}`
      )

      break
    }

    case 'eat':
      eatFood(bot)
        .then((food) =>
          bot.chat(`Ate ${food.name}!`)
        )
        .catch((err) =>
          bot.chat(
            `Can't eat: ${err.message}`
          )
        )

      break

    case 'hunger':
      bot.chat(
        `Hunger: ${bot.food}/20, Health: ${bot.health}/20`
      )

      break

    default:
      bot.chat(
        `Unknown command: ${cmd}`
      )
  }
}

// ---------------------- ĐIỀU KHIỂN TỪ DASHBOARD ----------------------
const MOVE_KEYS = new Set(['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'])

const clamp = (v, lo, hi, d = 0) => {
  const n = Number(v)

  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}

// Nối lại ngay (kể cả khi autoReconnect tắt hoặc đang chờ).
function reconnectSession(session) {
  session.stopped = false
  session.kickCounts = {}
  clearTimeout(session.reconnectTimer)
  session.reconnectTimer = null
  session.reconnectAttempts = 0

  if (session.bot) {
    session.manual = true

    try {
      session.bot.end('manual reconnect')
    } catch (err) {
      session.manual = false
      startSession(session)
    }

    return
  }

  startSession(session)
}

async function performAction(session, a) {
  const kind = String(a.action || '')

  if (kind === 'reconnect') {
    reconnectSession(session)

    return { ok: true, msg: 'Đang kết nối lại...' }
  }

  if (kind === 'stop') {
    stopSession(session, 'Đã tắt thủ công')

    return { ok: true, msg: 'Đã tắt acc' }
  }

  if (kind === 'start') {
    if (!['stopped', 'offline', 'idle', 'waiting-reconnect'].includes(session.state)) {
      return { ok: false, msg: 'Acc này đang chạy' }
    }

    clearTimeout(session.reconnectTimer)
    session.reconnectTimer = null
    session.reconnectAttempts = 0
    session.kickCounts = {}
    startSession(session)

    return { ok: true, msg: 'Đang bật acc...' }
  }

  const bot = getBot(session)

  if (!bot) return { ok: false, msg: 'Bot chưa vào server' }

  switch (kind) {
    case 'chat': {
      const text = String(a.text ?? '')
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, 256)

      if (!text) return { ok: false, msg: 'Chưa nhập nội dung' }

      bot.chat(text)
      session.log(`[dashboard] Đã gửi chat/lệnh từ dashboard: ${maskCommand(text)}`)

      return { ok: true, msg: 'Đã gửi' }
    }

    case 'move': {
      const dir = String(a.dir)

      if (!MOVE_KEYS.has(dir)) return { ok: false, msg: 'Phím không hợp lệ' }

      clearTimeout(session.moveTimers[dir])
      delete session.moveTimers[dir]

      if (a.on) {
        bot.setControlState(dir, true)

        // Tự thả sau 0,7s nếu trang không gửi tiếp (mất kết nối/đóng tab -> bot không chạy mãi).
        session.moveTimers[dir] = setTimeout(() => {
          delete session.moveTimers[dir]

          try {
            bot.setControlState(dir, false)
          } catch (err) {
            // ignore
          }
        }, 700)
      } else {
        bot.setControlState(dir, false)
      }

      return { ok: true }
    }

    case 'look': {
      const dyaw = (clamp(a.dyaw, -180, 180) * Math.PI) / 180
      const dpitch = (clamp(a.dpitch, -90, 90) * Math.PI) / 180
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, bot.entity.pitch + dpitch))

      await bot.look(bot.entity.yaw + dyaw, pitch, true)

      return { ok: true }
    }

    case 'face': {
      const dx = clamp(a.dx, -64, 64)
      const dz = clamp(a.dz, -64, 64)

      if (dx === 0 && dz === 0) return { ok: false, msg: 'Chọn điểm khác vị trí bot' }

      await bot.look(Math.atan2(-dx, -dz), bot.entity.pitch, true)

      return { ok: true }
    }

    case 'swing':
      bot.swingArm('right')

      return { ok: true }

    case 'use':
      bot.activateItem()

      return { ok: true, msg: 'Đã dùng vật phẩm đang cầm' }

    case 'useBlock': {
      const block = bot.blockAtCursor(5)

      if (!block) return { ok: false, msg: 'Không có block nào trong tầm ngắm (5 block)' }

      // Dùng đúng mặt và điểm chạm của tia đang ngắm (như click chuột phải thật).
      await rightClick(
        bot,
        block,
        directionVec(block.face),
        block.intersect ? block.intersect.minus(block.position) : new Vec3(0.5, 0.5, 0.5)
      )
      session.log(`[dashboard] Chuột phải vào ${block.name} (${block.position.x}, ${block.position.y}, ${block.position.z})`)

      return { ok: true, msg: `Đã chuột phải vào ${block.name}` }
    }

    case 'hotbar':
      bot.setQuickBarSlot(Math.round(clamp(a.slot, 0, 8)))

      return { ok: true }

    case 'click': {
      const win = bot.currentWindow

      if (!win) return { ok: false, msg: 'Chưa mở giao diện nào' }

      const slot = Math.round(clamp(a.slot, 0, win.slots.length - 1, -1))

      if (slot < 0) return { ok: false, msg: 'Ô không hợp lệ' }

      await bot.clickWindow(slot, 0, a.shift ? 1 : 0)
      session.log(`[dashboard] Đã click ô ${slot}${a.shift ? ' (shift)' : ''}`)

      return { ok: true, msg: `Đã click ô ${slot}` }
    }

    case 'closeWindow':
      if (!bot.currentWindow) return { ok: false, msg: 'Chưa mở giao diện nào' }

      bot.closeWindow(bot.currentWindow)

      return { ok: true, msg: 'Đã đóng giao diện' }

    case 'respawn':
      bot.respawn()

      return { ok: true, msg: 'Đã gửi yêu cầu hồi sinh' }

    case 'pull': {
      if (!session.puller) return { ok: false, msg: 'Acc này không bật totemPuller' }

      const r = await session.puller.pull('manual')

      if (r.ok) session.setActivity(`Đã kéo pearl (${r.ms.toFixed(0)}ms)`)

      return r.ok
        ? { ok: true, msg: `Đã kéo pearl (${r.ms.toFixed(0)}ms)` }
        : { ok: false, msg: `Không kéo được: ${PULL_FAIL_TEXT[r.reason] || r.reason}` }
    }

    case 'afk':
      runAfkSelect(bot, CONFIG.autoAfk, () => session.bot === bot, session.log)
        .then((ok) => session.setActivity(ok ? 'Đang AFK' : 'Chọn khu AFK thất bại'))
        .catch(() => {})

      return { ok: true, msg: 'Đang chọn khu AFK...' }

    case 'menu':
      runAutoMenu(bot, CONFIG.autoMenu, () => session.bot === bot, session.log).catch(() => {})

      return { ok: true, msg: 'Đang mở /menu...' }

    case 'totem':
      if (!session.puller) return { ok: false, msg: 'Acc này không bật totemPuller' }

      session.puller.setEnabled(!!a.on)

      return { ok: true, msg: `Totem puller: ${a.on ? 'BẬT' : 'TẮT'}` }

    default:
      return { ok: false, msg: 'Hành động không hợp lệ' }
  }
}

let dashboard = null

function startDashboard() {
  const cfg = CONFIG.dashboard

  if (!cfg.enabled) return null

  let mod

  try {
    mod = require('./dashboard.js')
  } catch (err) {
    logLine(`[dashboard] Không tải được dashboard.js (${err.message}). Hãy chép đủ file dashboard.js cạnh bot.js.`)

    return null
  }

  dashboard = mod.createDashboard({ cfg, getSessions: () => sessions, bus, act: performAction })

  dashboard.server.on('error', (err) => {
    logLine(
      err.code === 'EADDRINUSE'
        ? `[dashboard] Cổng ${cfg.port} đang bị chiếm. Đổi CONFIG.dashboard.port hoặc tắt chương trình đang dùng cổng này.`
        : `[dashboard] Lỗi: ${err.message}`
    )
  })

  dashboard.start(() => {
    printDashboardUrls()
    maybeOpenBrowser()
  })

  return dashboard
}

// Chỉ bật khi chạy từ dòng lệnh (main); test không mở trình duyệt.
let autoOpenBrowser = false

function openBrowser(url, { platform = process.platform, env = process.env, spawnFn = spawn } = {}) {
  let cmd
  let args

  if (platform === 'win32') {
    cmd = 'rundll32'
    args = ['url.dll,FileProtocolHandler', url]
  } else if (platform === 'darwin') {
    cmd = 'open'
    args = [url]
  } else if (env.TERMUX_VERSION) {
    cmd = 'termux-open-url'
    args = [url]
  } else {
    cmd = 'xdg-open'
    args = [url]
  }

  try {
    const child = spawnFn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true })

    child.on('error', () => {})
    child.unref()

    return true
  } catch (err) {
    return false
  }
}

function maybeOpenBrowser() {
  const cfg = CONFIG.dashboard

  if (!autoOpenBrowser || !cfg.openBrowser || CONFIG.cloud) return
  if (!dashboard || !dashboard.server.listening) return

  const url = dashboard.urls()[0]

  if (url) openBrowser(url)
}

// In ra console (không ghi vào file log vì có chứa key).
function printDashboardUrls() {
  if (!dashboard) return

  if (!dashboard.server.listening) {
    console.log('[console] Dashboard chưa chạy được (xem dòng lỗi [dashboard] phía trên, vd. cổng bị chiếm).')

    return
  }

  console.log('[dashboard] Mở trình duyệt để điều khiển bot:')

  for (const url of dashboard.urls()) console.log(`            ${url}`)
}

// ---------------------- CONSOLE ----------------------
const HELP_TEXT = `
========== KingMCBot console ==========
Gõ thẳng = chat / lệnh "/..." gửi bằng acc đang chọn.

  web                   in lại đường dẫn dashboard (điều khiển bằng trình duyệt)
  accounts              xem danh sách acc + trạng thái
  use <tên|số>          chọn acc nhận lệnh gõ tay
  @<tên|số|all> <lệnh>  gửi lệnh tới 1 acc / tất cả (vd: @all /spawn, @2 pull)

  pull                  kéo pearl NGAY (để test, bỏ qua cooldown)
  totem                 xem trạng thái totem puller
  totem set             khoá trapdoor đang nhìn vào
  totem set x y z       khoá trapdoor ở toạ độ này
  totem on | off        bật/tắt puller của acc

  menu                  mở menu bằng item hotbar (menuSelect)
  automenu              chạy /menu + click slot ngay
  afk                   gõ /afk + bấm ngôi sao nether ngay
  slot <N>              click ô N trong cửa sổ đang mở
  help                  hiện bảng này
  quit                  thoát (Ctrl+C cũng được)
=======================================
`

function parseConsoleTarget(line) {
  const match = line.match(/^@(\S+)\s+([\s\S]+)$/)

  if (!match) {
    return { target: null, text: line }
  }

  return { target: match[1], text: match[2].trim() }
}

function resolveSessions(token, list = sessions, selected = selectedIndex) {
  if (token === null || token === undefined) {
    return list[selected] ? [list[selected]] : []
  }

  if (token.toLowerCase() === 'all') {
    return list.slice()
  }

  if (/^\d+$/.test(token)) {
    const session = list[Number(token) - 1]

    return session ? [session] : []
  }

  const session = list.find(
    (s) => s.name.toLowerCase() === token.toLowerCase()
  )

  return session ? [session] : []
}

function describeSession(session, marker) {
  const parts = [`${marker} ${session.index + 1}. ${session.name} [${session.state}]`]

  if (session.account.totemPuller) {
    const st = session.puller ? session.puller.status() : null

    if (!st) {
      parts.push('puller: chờ vào server')
    } else if (!st.enabled) {
      parts.push('puller: TẮT')
    } else if (st.armed) {
      parts.push(`puller: sẵn sàng @ (${st.target.x}, ${st.target.y}, ${st.target.z})`)
    } else {
      parts.push('puller: chưa khoá được trapdoor')
    }
  }

  return parts.join(' | ')
}

async function handleConsoleLine(line) {
  const { target, text } = parseConsoleTarget(line.trim())
  const lower = text.toLowerCase()

  if (!text) return

  // ---- Lệnh không cần acc ----
  if (lower === 'help') {
    console.log(HELP_TEXT)
    return
  }

  if (lower === 'quit' || lower === 'exit') {
    shutdown()
    return
  }

  if (lower === 'web' || lower === 'dashboard') {
    if (dashboard) printDashboardUrls()
    else console.log('[console] Dashboard đang tắt (CONFIG.dashboard.enabled) hoặc chưa chạy.')

    return
  }

  if (lower === 'accounts') {
    for (const s of sessions) {
      console.log(describeSession(s, s.index === selectedIndex ? '*' : ' '))
    }

    return
  }

  const useMatch = text.match(/^use\s+(\S+)$/i)

  if (useMatch) {
    const [session] = resolveSessions(useMatch[1])

    if (!session) {
      console.log('[console] Không có acc đó. Gõ "accounts" để xem danh sách.')
    } else {
      selectedIndex = session.index
      console.log(`[console] Đang chọn: ${session.name}`)
    }

    return
  }

  // ---- Lệnh gửi tới acc ----
  const targets = resolveSessions(target)

  if (targets.length === 0) {
    console.log('[console] Không có acc đó. Gõ "accounts" để xem danh sách.')
    return
  }

  for (const session of targets) {
    await runConsoleCommand(session, text, lower)
  }
}

async function runConsoleCommand(session, text, lower) {
  const bot = getBot(session)
  const tag = `[console] <${session.name}>`

  if (lower === 'pull') {
    if (!session.puller || !bot) {
      console.log(`${tag} Acc này không bật totemPuller hoặc chưa vào server.`)
      return
    }

    const result = await session.puller.pull('manual')

    console.log(`${tag} pull ->`, JSON.stringify(result))
    return
  }

  if (/^totem(\s|$)/.test(lower)) {
    handleTotemCommand(session, bot, text, tag)
    return
  }

  if (!bot) {
    console.log(`${tag} Chưa vào server - thử lại sau giây lát.`)
    return
  }

  // ---------------------- MENU COMMAND ----------------------
  if (lower === 'menu') {
    selectMenuOption(bot, CONFIG.menuSelect, session.log).catch((err) => {
      session.log(`[menu] Failed: ${err.message}`)
    })

    return
  }

  // ---------------------- AUTO MENU COMMAND ----------------------
  // Runs "/menu" + click the configured slot right now.
  if (lower === 'automenu') {
    runAutoMenu(
      bot,
      CONFIG.autoMenu,
      () => session.bot === bot,
      session.log
    ).catch((err) => {
      session.log(`[auto-menu] Failed: ${err.message}`)
    })

    return
  }

  // ---------------------- AFK COMMAND ----------------------
  // Gõ /afk + bấm ngôi sao nether ngay bây giờ.
  if (lower === 'afk') {
    runAfkSelect(
      bot,
      CONFIG.autoAfk,
      () => session.bot === bot,
      session.log
    ).catch((err) => {
      session.log(`[auto-afk] Failed: ${err.message}`)
    })

    return
  }

  // ---------------------- SLOT COMMAND ----------------------
  // Example: slot 24 -> clicks slot 24 in the currently opened window.
  const slotMatch = text.match(/^slot\s+(\d+)$/i)

  if (slotMatch) {
    const slot = Number(slotMatch[1])

    if (!bot.currentWindow) {
      console.log(`${tag} No menu window is currently open.`)
      return
    }

    if (slot >= bot.currentWindow.slots.length) {
      console.log(`${tag} Slot ${slot} does not exist in the current window.`)
      return
    }

    try {
      await bot.clickWindow(slot, 0, 0)

      console.log(`${tag} Clicked slot ${slot}`)
    } catch (err) {
      console.error(`${tag} Failed to click slot ${slot}:`, err.message)
    }

    return
  }

  // ---------------------- NORMAL CHAT / COMMAND ----------------------
  try {
    bot.chat(text)

    console.log(`${tag} Sent: ${maskCommand(text)}`)
  } catch (err) {
    console.error(`${tag} Failed to send:`, err.message)
  }
}

function handleTotemCommand(session, bot, text, tag) {
  const puller = session.puller
  const args = text.split(/\s+/).slice(1)
  const sub = (args[0] || 'status').toLowerCase()

  if (!session.account.totemPuller || !puller || !bot) {
    console.log(
      `${tag} Acc này không bật totemPuller (đặt "totemPuller": true trong accounts.json) hoặc chưa vào server.`
    )
    return
  }

  if (sub === 'status') {
    console.log(describeSession(session, ' '))
    return
  }

  if (sub === 'on' || sub === 'off') {
    puller.setEnabled(sub === 'on')
    console.log(`${tag} Totem puller: ${sub.toUpperCase()}`)
    return
  }

  if (sub === 'set') {
    let pos

    if (args.length >= 4) {
      const [x, y, z] = args.slice(1, 4).map(Number)

      if (![x, y, z].every(Number.isFinite)) {
        console.log(`${tag} Toạ độ không hợp lệ. Ví dụ: totem set 120 64 -35`)
        return
      }

      pos = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) }
    } else {
      const block = bot.blockAtCursor(CONFIG.totem.reach)

      if (!isPullableBlock(block)) {
        console.log(
          `${tag} Đang nhìn vào "${block ? block.name : 'không khí'}", không phải trapdoor. Dùng: totem set x y z`
        )
        return
      }

      pos = block.position
    }

    const ok = puller.setTarget(pos)

    session.account.trapdoor = { x: pos.x, y: pos.y, z: pos.z }

    console.log(
      ok
        ? `${tag} Đã khoá trapdoor (${pos.x}, ${pos.y}, ${pos.z}).`
        : `${tag} Chưa khoá được (${pos.x}, ${pos.y}, ${pos.z}) - xem dòng [totem] ở trên để biết lý do.`
    )

    return
  }

  console.log(`${tag} Dùng: totem | totem set [x y z] | totem on | totem off`)
}

function startConsole() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  rl.on('line', (line) => {
    handleConsoleLine(line).catch((err) => {
      console.error('[console] Error:', err.message)
    })
  })

  return rl
}

// ---------------------- SHUTDOWN ----------------------
// Dừng mọi thứ nhưng KHÔNG thoát tiến trình (test dùng được).
function stopAll() {
  shuttingDown = true

  for (const session of sessions) {
    clearTimeout(session.reconnectTimer)

    if (session.puller) {
      session.puller.stop()
    }

    try {
      if (session.bot) session.bot.quit('Shutting down')
    } catch (err) {
      // ignore
    }
  }

  if (signalServer) {
    signalServer.close()
    signalServer = null
  }

  if (dashboard) {
    dashboard.stop()
    dashboard = null
  }

  clearInterval(statusTimer)
}

function shutdown() {
  if (shuttingDown) return

  console.log('\n[bot] Shutting down...')

  stopAll()
  closeLog()

  setTimeout(() => process.exit(0), 500)
}

// Chỉ để test: đưa trạng thái toàn cục về ban đầu giữa các kịch bản.
function resetState() {
  shuttingDown = false
  nextConnectAt = 0
  selectedIndex = 0
  sessions.length = 0
  lastDispatchAt.clear()
}

// ---------------------- START ----------------------
async function main() {
  // Keep the process alive if a stray exception slips through,
  // so the reconnect logic can still do its job.
  process.on('uncaughtException', (err) => {
    logLine(`[bot] Uncaught exception: ${err.stack || err.message}`)
  })

  process.on('unhandledRejection', (err) => {
    logLine(
      `[bot] Unhandled rejection: ${err && err.message ? err.message : err}`
    )
  })

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  autoOpenBrowser = true
  exitOnAllStopped = true

  for (const note of applyEnv()) console.log(`[config] ${note}`)

  let accounts = []
  let watchPlayers = []

  const forcePrompt = process.argv.includes('--prompt')
  const fromEnv = forcePrompt ? null : loadAccountsFromEnv()

  if (fromEnv) {
    for (const w of fromEnv.warnings) console.log(`[accounts] Cảnh báo: ${w}`)
    for (const e of fromEnv.errors) console.log(`[accounts] LỖI: ${e}`)

    accounts = fromEnv.accounts
    watchPlayers = fromEnv.watchPlayers || []
  } else if (!forcePrompt) {
    const loaded = loadAccountsFile()

    for (const w of loaded.warnings) console.log(`[accounts] Cảnh báo: ${w}`)
    for (const e of loaded.errors) console.log(`[accounts] LỖI: ${e}`)

    accounts = loaded.accounts
    watchPlayers = loaded.watchPlayers || []
  }

  if (watchPlayers.length) CONFIG.totem.watchPlayers = watchPlayers

  if (accounts.length === 0) {
    if (!process.stdin.isTTY) {
      console.log(
        `[accounts] Không có acc nào. Tạo ${path.basename(CONFIG.accountsFile)} (xem README) hoặc chạy trong terminal để nhập tay.`
      )
      process.exit(1)
    }

    accounts = await promptAccounts()
  }

  // --only=Acc1,Acc2 : chỉ tự vào các acc này, acc còn lại nằm chờ (bật bằng nút trên dashboard).
  const onlyArg = process.argv.find((a) => a.startsWith('--only='))

  if (onlyArg) {
    const only = onlyArg
      .slice('--only='.length)
      .split(/[,\s]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean)

    for (const account of accounts) {
      if (!only.includes(account.username.toLowerCase())) account.autoStart = false
    }

    if (!accounts.some((a) => a.autoStart !== false)) {
      console.log(`[accounts] Không có acc nào tên: ${only.join(', ')}`)
    }
  }

  const toStart = accounts.filter((a) => a.autoStart !== false)
  const waiting = accounts.length - toStart.length

  console.log(
    `[bot] Sẽ log ${toStart.length} acc: ${toStart.map((a) => a.username).join(', ') || '(không có)'}` +
      (waiting ? ` | ${waiting} acc đang chờ, bật trên dashboard` : '')
  )

  if (accounts.some((a) => a.totemPuller) && CONFIG.totem.watchPlayers.length === 0) {
    console.log('[totem] Chưa đặt watchPlayers nên totem puller sẽ không kích hoạt (xem README).')
  }

  signalServer = startSignalServer()
  startDashboard()

  accounts.forEach((account, index) => {
    const session = createSession(account, index)

    if (account.autoStart === false) {
      session.stopped = true
      session.state = 'stopped'
      session.activity = 'Chưa bật - bấm "Bật acc" trên dashboard'
    }

    sessions.push(session)
  })

  console.log('[bot] Gõ "help" để xem các lệnh trong console.')

  // Trên cloud không có ai gõ console: in trạng thái định kỳ để xem trong Render Logs.
  if (CONFIG.cloud) {
    logPublicIp()

    statusTimer = setInterval(() => {
      logLine(`[status] ${sessions.map((s) => `${s.name}=${s.state}`).join(', ')}`)
    }, 10 * 60 * 1000)
  }

  startConsole()

  // Mỗi acc tự xếp hàng xin "slot kết nối" nên chạy song song được.
  for (const session of sessions) {
    if (!session.stopped) startSession(session)
  }
}

if (require.main === module) {
  main()
}

module.exports = {
  CONFIG,
  normalizeAccounts,
  normalizeTrapdoor,
  loadAccountsFile,
  loadAccountsFromEnv,
  applyEnv,
  findAfkSlot,
  runAfkSelect,
  isPullableTrapdoorName,
  isWatchedPlayer,
  isChatTrigger,
  createTotemPuller,
  shapeBounds,
  aimPointOf,
  clickGeometry,
  rightClick,
  createSignalServer,
  dispatchTotemPop,
  handleEntityStatus,
  parseConsoleTarget,
  resolveSessions,
  createSession,
  startSession,
  stopSession,
  stopAllSessions,
  scheduleReconnect,
  classifyKick,
  openBrowser,
  canUseChatCommands,
  preflightPing,
  startDashboard,
  performAction,
  reconnectSession,
  bus,
  Ring,
  startSignalServer,
  logPublicIp,
  sessions,
  stopAll,
  resetState,
  redact,
  maskCommand,
  secrets,
}
