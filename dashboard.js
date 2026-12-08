'use strict'
/**
 * Dashboard điều khiển + quan sát bot (web). Không cần cài thêm thư viện: chỉ dùng http của Node.
 *
 * Tiết kiệm RAM:
 *  - Khi không có ai mở trang: không chạy timer, không dựng bản đồ, không giữ gì thêm.
 *  - Không render 3D: bản đồ nhìn từ trên xuống được tính từ dữ liệu chunk bot đã có sẵn
 *    (~800 ô, vài ms) rồi gửi dạng nén nhỏ; trình duyệt tự vẽ.
 *
 * Bảo mật: mọi API (kể cả luồng /events) cần "key" trong header X-Key, KHÔNG bao giờ nằm trong URL
 * (URL hay bị ghi vào log của proxy). POST chỉ nhận application/json + X-Key nên trang web lạ không thể
 * điều khiển bot qua trình duyệt của bạn. Khi chạy trên cloud, /healthz là đường duy nhất không cần key.
 */
const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const { Vec3 } = require('vec3')

// ---------------------- DỮ LIỆU HIỂN THỊ ----------------------
// Bảng màu bản đồ (chỉ số 0 = chưa tải chunk). Giá trị ô = (độ sáng << 5) | màu.
const PALETTE = [
  '#1b1f24', '#101418', '#5d9b3a', '#8b5e3c', '#7d7d7d', '#dbcf9a', '#3f76e4', '#e8601c',
  '#9c7a4b', '#2f6b2a', '#e8f4ff', '#3a3a46', '#8a3030', '#c9a227', '#f2c200', '#9fd8e0',
  '#a0a0a0', '#2b2b2b',
]

const COLOR_RULES = [
  [/lava|magma|fire/, 7],
  [/water|bubble_column|kelp|seagrass/, 6],
  [/trapdoor|_door|button|lever|pressure_plate|rail|repeater|comparator|piston|hopper|dropper|dispenser|observer|chest|barrel|furnace|smoker|crafting_table|anvil|_bed$|sign|beacon|portal|spawner|enchanting|brewing|lectern|cauldron|campfire/, 14],
  [/glass/, 15],
  [/snow|ice/, 10],
  [/leaves|moss|vine|fern|bush|azalea|sapling|wheat|carrots|potatoes|beetroots|melon|pumpkin|cactus|bamboo|flower|tulip|dandelion|poppy|rose|lily/, 9],
  [/grass|mycelium|podzol|dirt_path/, 2],
  [/sand|sandstone/, 5],
  [/planks|_log|_wood|stem|hyphae|bookshelf|ladder|oak|spruce|birch|jungle|acacia|cherry|mangrove/, 8],
  [/dirt|farmland|clay|mud|coarse|rooted/, 3],
  [/bedrock/, 17],
  [/deepslate|obsidian|basalt|blackstone|tuff/, 11],
  [/nether|crimson|warped|soul|brick/, 12],
  [/gold|glowstone|lantern|torch|honey|hay|shroomlight/, 13],
  [/stone|cobble|andesite|diorite|granite|ore|gravel|calcite|concrete|terracotta|wool|iron|copper|diamond|emerald|coal|redstone|lapis|quartz/, 4],
]

const colorCache = new Map()

function colorOf(registry, stateId) {
  let c = colorCache.get(stateId)

  if (c === undefined) {
    const block = registry.blocksByStateId[stateId]
    const name = block ? block.name : ''

    c = 16

    for (const [re, idx] of COLOR_RULES) {
      if (re.test(name)) {
        c = idx
        break
      }
    }

    colorCache.set(stateId, c)
  }

  return c
}

// Chuỗi/JSON/NBT chat component -> chữ thường.
function plain(x, depth = 0) {
  if (x === null || x === undefined || depth > 8) return ''

  if (typeof x === 'string') {
    const t = x.trim()

    if (t[0] === '{' || t[0] === '[') {
      try {
        return plain(JSON.parse(t), depth + 1)
      } catch (err) {
        // không phải JSON
      }
    }

    return x.replace(/§./g, '')
  }

  if (Array.isArray(x)) return x.map((v) => plain(v, depth + 1)).join('')

  if (typeof x === 'object') {
    if ('type' in x && 'value' in x && typeof x.type === 'string') return plain(x.value, depth + 1)

    let out = ''

    if (x.text !== undefined) out += plain(x.text, depth + 1)
    else if (x.translate !== undefined) out += plain(x.translate, depth + 1)

    if (x.extra) out += plain(x.extra, depth + 1)

    return out
  }

  return String(x)
}

function itemLabel(item) {
  if (!item) return ''

  let custom = ''

  try {
    custom = plain(item.customName).trim()
  } catch (err) {
    // bỏ qua
  }

  return custom || item.displayName || item.name
}

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : 0)
const deg = (rad) => (rad * 180) / Math.PI

// yaw của mineflayer (0 = Bắc, tăng = quay trái) -> yaw kiểu F3 (0 = Nam, 90 = Tây)
function f3Yaw(yaw) {
  let d = 180 - deg(yaw)

  d = ((((d + 180) % 360) + 360) % 360) - 180

  return d === -180 ? 180 : d
}

function facingName(f3) {
  const names = ['Nam', 'Tây Nam', 'Tây', 'Tây Bắc', 'Bắc', 'Đông Bắc', 'Đông', 'Đông Nam']
  const i = Math.round(((f3 + 360) % 360) / 45) % 8

  return names[i]
}

// ---------------------- VIEW MODEL ----------------------
function summary(session) {
  const bot = session.bot && session.bot.entity ? session.bot : null

  return {
    i: session.index,
    name: session.name,
    state: session.state,
    activity: session.activity || '',
    health: bot ? Math.round(bot.health || 0) : null,
    food: bot ? Math.round(bot.food || 0) : null,
  }
}

function buildSnapshot(session, now = Date.now()) {
  const bot = session.bot && session.bot.entity ? session.bot : null
  const snap = {
    i: session.index,
    name: session.name,
    state: session.state,
    activity: session.activity || '',
    online: !!bot,
    uptime: session.spawnedAt ? now - session.spawnedAt : 0,
    timeline: session.timeline ? session.timeline.toArray().slice(-10) : [],
    puller: session.puller ? session.puller.status() : null,
    pullerEnabledInConfig: !!(session.account && session.account.totemPuller),
    afk: !!(session.account && session.account.afk !== false),
  }

  if (!bot) return snap

  const p = bot.entity.position
  const yaw = f3Yaw(bot.entity.yaw)

  Object.assign(snap, {
    health: round(bot.health, 1),
    food: bot.food,
    pos: { x: round(p.x), y: round(p.y), z: round(p.z) },
    yaw: round(yaw, 1),
    pitch: round(-deg(bot.entity.pitch), 1), // kiểu F3: dương = nhìn xuống
    facing: facingName(yaw),
    slot: bot.quickBarSlot,
    held: itemLabel(bot.heldItem) || null,
    ping: bot.player ? bot.player.ping : null,
    dim: bot.game ? bot.game.dimension : null,
    look: { block: null, entity: null },
    ents: [],
  })

  try {
    const b = bot.blockAtCursor(6)

    if (b) {
      snap.look.block = {
        name: b.name,
        x: b.position.x,
        y: b.position.y,
        z: b.position.z,
        // khoảng cách tính từ mắt bot (đúng với tầm với trong game)
        d: round(p.offset(0, bot.entity.eyeHeight || 1.62, 0).distanceTo(b.position.offset(0.5, 0.5, 0.5)), 1),
      }
    }
  } catch (err) {
    // chunk chưa tải
  }

  try {
    const e = bot.entityAtCursor && bot.entityAtCursor(6)

    if (e) {
      snap.look.entity = {
        name: e.username || e.displayName || e.name || e.type,
        d: round(p.distanceTo(e.position), 1),
      }
    }
  } catch (err) {
    // bỏ qua
  }

  const near = []

  for (const id in bot.entities) {
    const e = bot.entities[id]

    if (!e || e === bot.entity || !e.position) continue

    const d = p.distanceTo(e.position)

    if (d <= 32) near.push({ n: e.username || e.displayName || e.name || e.type, t: e.type === 'player' ? 'p' : 'm', d: round(d, 1) })
  }

  near.sort((a, b) => a.d - b.d)
  snap.ents = near.slice(0, 10)

  return snap
}

// Bản đồ nhìn từ trên xuống quanh bot (Bắc ở trên). Trả về null nếu chưa vào thế giới.
function buildMap(bot, R = 14) {
  if (!bot || !bot.entity || !bot.world || !bot.registry) return null

  const reg = bot.registry
  const p = bot.entity.position
  const cx = Math.floor(p.x)
  const cy = Math.floor(p.y)
  const cz = Math.floor(p.z)
  const n = 2 * R + 1
  const out = Buffer.alloc(n * n)
  const pos = new Vec3(0, 0, 0)
  const air = new Set(['air', 'cave_air', 'void_air'].map((k) => reg.blocksByName[k] && reg.blocksByName[k].defaultState))

  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      let val = 0
      let loaded = false

      for (let y = cy + 6; y >= cy - 14; y--) {
        pos.x = cx + dx
        pos.y = y
        pos.z = cz + dz

        const id = bot.world.getBlockStateId(pos)

        if (id === null || id === undefined) break

        loaded = true

        if (air.has(id)) continue

        const shade = Math.min(7, Math.max(0, y - cy + 4))

        val = (shade << 5) | colorOf(reg, id)
        break
      }

      if (loaded && val === 0) val = 1

      out[(dz + R) * n + dx + R] = val
    }
  }

  const ents = []

  for (const id in bot.entities) {
    const e = bot.entities[id]

    if (!e || e === bot.entity || !e.position) continue

    const dx = e.position.x - p.x
    const dz = e.position.z - p.z

    if (Math.abs(dx) <= R + 1 && Math.abs(dz) <= R + 1) {
      ents.push([round(dx, 1), round(dz, 1), e.type === 'player' ? 'p' : 'm', e.username || e.displayName || e.name || ''])
    }

    if (ents.length >= 40) break
  }

  return { r: R, g: out.toString('base64'), yaw: round(bot.entity.yaw, 3), ents }
}

const slotOf = (it) => [it.slot, it.name, it.count, itemLabel(it)]

// Cửa sổ đang mở (nếu có) + túi đồ của bot.
function buildWindow(bot) {
  if (!bot || !bot.inventory) return { win: null, inv: [], hot: 0 }

  const w = bot.currentWindow
  let win = null

  if (w) {
    const size = typeof w.inventoryStart === 'number' ? w.inventoryStart : w.slots.length
    const items = []

    for (let i = 0; i < size; i++) if (w.slots[i]) items.push(slotOf(w.slots[i]))

    win = { id: w.id, title: plain(w.title) || w.type || 'Giao diện', size, items }
  }

  const inv = []

  for (let i = 0; i < bot.inventory.slots.length; i++) if (bot.inventory.slots[i]) inv.push(slotOf(bot.inventory.slots[i]))

  return { win, inv, hot: bot.quickBarSlot }
}

// ---------------------- KEY ----------------------
function loadKey(cfg) {
  if (cfg.key) return String(cfg.key)

  try {
    const k = fs.readFileSync(cfg.keyFile, 'utf8').trim()

    if (k.length >= 16) return k
  } catch (err) {
    // chưa có file
  }

  const k = crypto.randomBytes(12).toString('hex')

  try {
    fs.writeFileSync(cfg.keyFile, k + '\n', { mode: 0o600 })
  } catch (err) {
    // không ghi được thì dùng key tạm cho lần chạy này
  }

  return k
}

// ---------------------- SERVER ----------------------
function createDashboard({ cfg, getSessions, bus, act, log = () => {} }) {
  const key = loadKey(cfg)
  const keyBuf = Buffer.from(key)
  const clients = new Set()
  const fails = new Map()
  const winTimers = new Map()
  let ticker = null
  let tickN = 0

  const keyOk = (provided) => {
    const b = Buffer.from(String(provided || ''))

    return b.length === keyBuf.length && crypto.timingSafeEqual(b, keyBuf)
  }

  // IP của người gọi. Sau proxy của cloud (Render) thì lấy địa chỉ do proxy thêm vào (phần tử cuối của
  // X-Forwarded-For); giá trị người dùng tự gửi nằm ở phía trước nên không giả mạo được phần cuối.
  const clientIp = (req) => {
    if (cfg.trustProxy) {
      const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean)

      if (hops.length) return hops[hops.length - 1]
    }

    return req.socket.remoteAddress || '?'
  }

  // Chặn dò key: >10 lần SAI trong 1 phút từ cùng 1 địa chỉ thì khoá 1 phút. Nhập ĐÚNG key luôn vào
  // được, nên kẻ xấu không thể khoá chính bạn ra ngoài bằng cách cố tình nhập sai.
  function authed(req, provided) {
    if (keyOk(provided)) return 'ok'

    const ip = clientIp(req)
    const f = fails.get(ip)
    const now = Date.now()

    if (f && f.until > now) return 'locked'

    const rec = f && now - f.first < 60000 ? f : { n: 0, first: now, until: 0 }

    rec.n++

    if (rec.n > 10) rec.until = now + 60000

    fails.set(ip, rec)

    if (fails.size > 200) fails.clear()

    return 'bad'
  }

  const send = (c, ev, data) => {
    if (c.res.writableLength > 262144) {
      c.res.destroy()
      return
    }

    c.res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const sessionAt = (i) => getSessions()[i]

  function initPayload(s) {
    const bot = s.bot && s.bot.entity ? s.bot : null

    return {
      me: s.index,
      palette: PALETTE,
      accounts: getSessions().map(summary),
      snap: buildSnapshot(s),
      logs: s.logs ? s.logs.toArray() : [],
      chat: s.chat ? s.chat.toArray() : [],
      win: buildWindow(bot),
      map: buildMap(bot, cfg.mapRadius),
    }
  }

  function tick() {
    tickN++

    const snaps = new Map()
    const maps = new Map()
    const sessions = getSessions()

    for (const c of clients) {
      const s = sessions[c.i]

      if (!s) continue

      if (!snaps.has(c.i)) snaps.set(c.i, buildSnapshot(s))

      send(c, 'snap', snaps.get(c.i))

      if (!maps.has(c.i)) maps.set(c.i, buildMap(s.bot && s.bot.entity ? s.bot : null, cfg.mapRadius))

      const m = maps.get(c.i)

      if (m) {
        const sig = m.g + m.yaw + JSON.stringify(m.ents)

        if (sig !== c.lastMap) {
          c.lastMap = sig
          send(c, 'map', m)
        }
      }

      if (tickN % 2 === 0) send(c, 'accounts', sessions.map(summary))
    }
  }

  const onLine = (ev) => (s, entry) => {
    for (const c of clients) if (c.i === s.index) send(c, ev, entry)
  }

  const onLog = onLine('log')
  const onChat = onLine('chat')

  // Cửa sổ/túi đồ đổi liên tục -> gộp, gửi tối đa ~6 lần/giây.
  const onWindow = (s) => {
    if (winTimers.has(s.index) || !clients.size) return

    winTimers.set(
      s.index,
      setTimeout(() => {
        winTimers.delete(s.index)

        const w = buildWindow(s.bot && s.bot.entity ? s.bot : null)

        for (const c of clients) if (c.i === s.index) send(c, 'win', w)
      }, 150)
    )
  }

  function startTicker() {
    if (!ticker) ticker = setInterval(tick, 1000)
  }

  function stopTicker() {
    if (ticker && !clients.size) {
      clearInterval(ticker)
      ticker = null
    }
  }

  function html(req, res) {
    const nonce = crypto.randomBytes(12).toString('base64')

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data:`,
    })
    res.end(renderHtml(nonce))
  }

  function events(req, res, url) {
    const s = sessionAt(Number(url.searchParams.get('acc') || 0))

    if (!s) {
      res.writeHead(404)
      res.end()
      return
    }

    if (clients.size >= cfg.maxClients) {
      res.writeHead(503)
      res.end()
      return
    }

    req.socket.setNoDelay(true)
    req.socket.setTimeout(0)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write('retry: 3000\n\n')

    const c = { res, i: s.index, lastMap: '' }

    clients.add(c)
    startTicker()
    send(c, 'init', initPayload(s))

    req.on('close', () => {
      clients.delete(c)
      stopTicker()
    })
  }

  function readJson(req, res, cb) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()

    if (type !== 'application/json') {
      res.writeHead(415)
      res.end()
      return
    }

    const chunks = []
    let size = 0
    let tooBig = false

    req.on('data', (chunk) => {
      if (tooBig) return

      size += chunk.length

      if (size > 8192) {
        tooBig = true
        res.writeHead(413, { Connection: 'close' })
        res.end(() => req.destroy())
        return
      }

      chunks.push(chunk)
    })

    req.on('end', () => {
      if (tooBig) return

      let body

      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch (err) {
        res.writeHead(400)
        res.end()
        return
      }

      if (!body || typeof body !== 'object') {
        res.writeHead(400)
        res.end()
        return
      }

      cb(body)
    })
  }

  const json = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(obj))
  }

  function handle(req, res) {
    let url

    try {
      url = new URL(req.url, 'http://x')
    } catch (err) {
      res.writeHead(400)
      res.end()
      return
    }

    const path = url.pathname

    if (req.method === 'GET' && path === '/') return html(req, res)

    // Cho UptimeRobot/Render kiểm tra "còn sống": không cần key và không tiết lộ gì ngoài chữ "ok".
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
      res.end(req.method === 'HEAD' ? undefined : 'ok')

      return
    }

    const isEvents = req.method === 'GET' && path === '/events'
    const isPing = req.method === 'GET' && path === '/api/ping'
    const isAct = req.method === 'POST' && path === '/api/act'

    if (!isEvents && !isPing && !isAct) {
      res.writeHead(404)
      res.end()
      return
    }

    // Key chỉ nhận qua header X-Key (không nhận trên URL).
    const auth = authed(req, req.headers['x-key'])

    if (auth !== 'ok') {
      res.writeHead(auth === 'locked' ? 429 : 401)
      res.end()
      return
    }

    if (isPing) {
      res.writeHead(204)
      res.end()
      return
    }

    if (isEvents) return events(req, res, url)

    readJson(req, res, async (body) => {
      const s = sessionAt(Number(body.acc))

      if (!s) return json(res, 404, { ok: false, msg: 'Không có acc đó' })

      try {
        const result = await Promise.race([
          act(s, body),
          new Promise((resolve) => setTimeout(() => resolve({ ok: false, msg: 'Hết thời gian chờ phản hồi' }), 8000)),
        ])

        json(res, 200, result)
      } catch (err) {
        json(res, 200, { ok: false, msg: 'Lỗi: ' + err.message })
      }
    })
  }

  const server = http.createServer(handle)

  server.maxConnections = cfg.maxClients + 8

  function start(cb) {
    bus.on('log', onLog)
    bus.on('chat', onChat)
    bus.on('window', onWindow)
    server.listen(cfg.port, cfg.host, cb)
  }

  function stop() {
    bus.off('log', onLog)
    bus.off('chat', onChat)
    bus.off('window', onWindow)

    for (const t of winTimers.values()) clearTimeout(t)

    winTimers.clear()

    for (const c of clients) c.res.destroy()

    clients.clear()
    stopTicker()
    server.close()
  }

  // Các địa chỉ có thể mở từ trình duyệt. Key nằm sau dấu # (phần fragment): trình duyệt không bao giờ
  // gửi phần này lên server/proxy nên không lọt vào log.
  function urls() {
    const q = `/#key=${key}`

    if (cfg.publicUrl) return [`${String(cfg.publicUrl).replace(/\/+$/, '')}${q}`]

    const list = []
    const port = server.address().port

    if (cfg.host === '0.0.0.0' || cfg.host === '::') {
      list.push(`http://127.0.0.1:${port}${q}`)

      for (const addrs of Object.values(os.networkInterfaces())) {
        for (const a of addrs || []) {
          if (a.family === 'IPv4' && !a.internal) list.push(`http://${a.address}:${port}${q}`)
        }
      }
    } else {
      list.push(`http://${cfg.host}:${port}${q}`)
    }

    return list
  }

  return { server, key, start, stop, urls, clients }
}

// ---------------------- TRANG WEB ----------------------
function renderHtml(nonce) {
  return HTML.split('__NONCE__').join(nonce)
}

const HTML = String.raw`<!doctype html>
<html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>KingMCBot</title>
<style nonce="__NONCE__">
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#eef2f7;color:#0f172a}
.wrap{max-width:1100px;margin:0 auto;padding:12px}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px}
h1{font-size:18px;margin:0}
h2{font-size:15px;margin:0 0 6px}
#tabs{display:flex;gap:6px;flex-wrap:wrap}
.tab{border:1px solid #cbd5e1;background:#fff;border-radius:999px;padding:4px 12px;cursor:pointer;font:inherit}
.tab.on{background:#2563eb;border-color:#2563eb;color:#fff}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#94a3b8;margin-right:6px}
.dot.online{background:#16a34a}.dot.connecting,.dot.waiting-slot,.dot.waiting-reconnect{background:#f59e0b}.dot.offline{background:#dc2626}.dot.stopped{background:#64748b}
#conn{margin-left:auto;font-size:12px;color:#64748b}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:10px}
.stat,.card{background:#fff;border-radius:12px;box-shadow:0 1px 3px rgba(15,23,42,.08);padding:12px 14px;border:1px solid #e2e8f0}
.stat span{display:block;font-size:12px;color:#64748b}.stat b{font-size:18px}
.card{margin-bottom:10px}
.muted{color:#64748b;margin:0 0 8px;font-size:13px}.small{font-size:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}
input{flex:1;min-width:160px;padding:9px 10px;border:2px solid #0f172a;border-radius:8px;font:inherit}
button{border:1px solid #cbd5e1;background:#fff;border-radius:8px;padding:8px 14px;font:inherit;cursor:pointer}
button:active{transform:translateY(1px)}
button.pri{background:#2563eb;border-color:#2563eb;color:#fff}
button.warn{background:#fff7ed;border-color:#fdba74}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media(max-width:760px){.cols{grid-template-columns:1fr}}
.term{background:#0f172a;color:#e2e8f0;border-radius:8px;padding:8px;height:210px;overflow:auto;font:12px/1.4 ui-monospace,Consolas,monospace;word-break:break-word}
.look{display:flex;gap:14px;flex-wrap:wrap}
canvas{background:#1b1f24;border-radius:8px;cursor:crosshair;max-width:100%;image-rendering:pixelated}
#info{flex:1;min-width:240px}
.kv{display:flex;gap:8px;padding:3px 0;border-bottom:1px solid #f1f5f9}.kv i{font-style:normal;color:#64748b;min-width:92px}
.pad{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start}
.dpad{display:grid;grid-template-columns:repeat(3,52px);grid-auto-rows:44px;gap:6px}
.dpad button,.pad2 button{padding:0;touch-action:none;user-select:none}
.pad2{display:flex;flex-wrap:wrap;gap:6px;max-width:420px}
.hot{display:flex;gap:4px;margin-top:8px;flex-wrap:wrap}
.grid{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:4px;margin-top:6px}
.slot{min-height:46px;border:1px solid #cbd5e1;border-radius:6px;padding:2px 3px;font-size:10.5px;line-height:1.15;overflow:hidden;cursor:pointer;background:#f8fafc;position:relative;word-break:break-word}
.slot.empty{opacity:.45;cursor:default}.slot.sel{outline:2px solid #2563eb}
.slot b{position:absolute;right:3px;bottom:1px;font-size:11px;text-shadow:0 0 2px #fff}
#toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#0f172a;color:#fff;padding:8px 14px;border-radius:8px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90vw}
#toast.on{opacity:.95}#toast.bad{background:#b91c1c}
</style></head><body><div class="wrap">
<header><h1>KingMCBot</h1><div id="tabs"></div><span id="conn">Đang kết nối...</span></header>
<div class="stats">
<div class="stat"><span>Máu</span><b id="s-hp">-</b></div>
<div class="stat"><span>Thức ăn</span><b id="s-food">-</b></div>
<div class="stat"><span>Tọa độ</span><b id="s-pos">-</b></div>
<div class="stat"><span>Thời gian chạy</span><b id="s-up">-</b></div>
<div class="stat"><span>Trạng thái</span><b id="s-state">-</b></div>
<div class="stat"><span>Đang làm gì</span><b id="s-act" style="font-size:14px">-</b></div>
</div>
<div class="card"><h2>Điều khiển bot</h2>
<p class="muted">Gửi chat hoặc lệnh tới bot trên máy chủ bạn được phép sử dụng.</p>
<div class="row"><input id="cmd" placeholder="Ví dụ: /spawn" autocomplete="off" maxlength="256"><button id="send" class="pri">Gửi</button><button id="refresh">Làm mới</button><button id="reconnect" class="pri">Kết nối lại</button><button id="b-start">Bật acc</button><button id="b-stop" class="warn">Tắt acc</button></div>
<div class="row"><button id="b-pull" class="warn">Kéo pearl ngay</button><button id="b-afk">Chọn khu AFK</button><button id="b-menu">Mở /menu</button><button id="b-totem">Totem puller</button><button id="b-respawn">Hồi sinh</button></div>
</div>
<div class="cols">
<div class="card"><h2>Log trực tiếp</h2><div id="log" class="term"></div></div>
<div class="card"><h2>Chat Minecraft</h2><div id="chat" class="term"></div></div>
</div>
<div class="card"><h2>Bot đang nhìn gì</h2>
<div class="look"><div><canvas id="map" width="290" height="290"></canvas>
<p class="muted small">Bản đồ nhìn từ trên xuống (Bắc ở trên). Bấm vào bản đồ để bot quay đầu về hướng đó.</p></div>
<div id="info"></div></div></div>
<div class="card"><h2>Điều khiển thủ công</h2>
<p class="muted small">Giữ nút để di chuyển (hoặc phím W A S D, Space nhảy, Shift cúi). Bot tự dừng nếu mất kết nối với trang.</p>
<div class="pad"><div class="dpad" id="dpad">
<button data-m="sprint">Chạy</button><button data-m="forward">W</button><button data-m="jump">Nhảy</button>
<button data-m="left">A</button><button data-m="back">S</button><button data-m="right">D</button>
<button data-m="sneak">Cúi</button><span></span><span></span></div>
<div><div class="pad2">
<button data-l="15,0">&larr; Quay trái</button><button data-l="-15,0">Quay phải &rarr;</button>
<button data-l="0,10">&uarr; Nhìn lên</button><button data-l="0,-10">&darr; Nhìn xuống</button>
<button id="b-swing">Vung tay</button><button id="b-use">Dùng vật phẩm</button><button id="b-useblock" class="warn">Chuột phải vào block đang nhìn</button></div>
<div class="hot" id="hotbtns"></div></div></div></div>
<div class="card"><h2>Giao diện / túi đồ</h2><div id="wintitle" class="muted">Chưa mở giao diện.</div>
<div class="row" id="winbar" style="display:none"><button id="b-closewin">Đóng giao diện</button></div>
<div id="win" class="grid"></div></div>
</div><div id="toast"></div>
<script nonce="__NONCE__">
(function(){
'use strict';
var $=function(id){return document.getElementById(id)};
var KEY=null;
try{var q=new URLSearchParams(location.search).get('key');var hm=/(?:^#|&)key=([^&]+)/.exec(location.hash||'');if(!q&&hm)q=decodeURIComponent(hm[1]);if(q){KEY=q;try{localStorage.setItem('kmc_key',q)}catch(e){}history.replaceState(null,'',location.pathname)}else{try{KEY=localStorage.getItem('kmc_key')}catch(e){}}}catch(e){}
var acc=0,ctrl=null,retryT=0,snap=null,palette=[],rgb=[],mapData=null,winData=null,MAXL=300,holds={},toastT=0;
function pad(n){return n<10?'0'+n:''+n}
function hms(t){var d=new Date(t);return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())}
function dur(ms){var s=Math.floor(ms/1000);return Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m '+s%60+'s'}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function toast(m,bad){var t=$('toast');t.textContent=m;t.className='on'+(bad?' bad':'');clearTimeout(toastT);toastT=setTimeout(function(){t.className=''},2600)}
function api(body){body.acc=acc;return fetch('/api/act',{method:'POST',headers:{'Content-Type':'application/json','X-Key':KEY||''},body:JSON.stringify(body)}).then(function(r){if(r.status===401){return {ok:false,msg:'Sai hoặc thiếu key'}}return r.json()}).catch(function(){return {ok:false,msg:'Mất kết nối tới dashboard'}})}
function act(body,quiet){return api(body).then(function(r){if(!quiet||!r.ok)toast(r.msg||(r.ok?'OK':'Lỗi'),!r.ok);return r})}
function addLine(box,e){var near=box.scrollHeight-box.scrollTop-box.clientHeight<40;box.appendChild(el('div','',(e.t?'['+hms(e.t)+'] ':'')+e.text));while(box.childNodes.length>MAXL)box.removeChild(box.firstChild);if(near)box.scrollTop=box.scrollHeight}
function setConn(ok,msg){$('conn').textContent=ok?'Đã kết nối':(msg||'Mất kết nối, đang thử lại...')}
function renderTabs(list){var box=$('tabs');box.textContent='';list.forEach(function(a){var b=el('button','tab'+(a.i===acc?' on':''));b.appendChild(el('span','dot '+a.state));b.appendChild(document.createTextNode(a.name));b.title=a.state+(a.activity?' - '+a.activity:'');b.onclick=function(){if(a.i!==acc){acc=a.i;connect()}};box.appendChild(b)})}
function renderSnap(s){snap=s;
$('s-hp').textContent=s.online?s.health:'-';$('s-food').textContent=s.online?s.food:'-';
$('s-pos').textContent=s.pos?s.pos.x.toFixed(2)+' / '+s.pos.y.toFixed(0)+' / '+s.pos.z.toFixed(2):'-';
$('s-up').textContent=s.online?dur(s.uptime):'0h 0m 0s';$('s-state').textContent=s.state;$('s-act').textContent=s.activity||'-';
var info=$('info');info.textContent='';
function kv(k,v){var r=el('div','kv');r.appendChild(el('i','',k));r.appendChild(el('span','',v));info.appendChild(r)}
if(!s.online){kv('Trạng thái','Bot chưa vào server');return}
var lb=s.look&&s.look.block,le=s.look&&s.look.entity;
kv('Đang nhìn',lb?lb.name+' ('+lb.x+', '+lb.y+', '+lb.z+') cách '+lb.d+' block':'Không có block trong tầm 6');
if(le)kv('Sinh vật',le.name+' cách '+le.d+' block');
kv('Hướng',s.facing+' (yaw '+s.yaw+', pitch '+s.pitch+')');
kv('Đang cầm',(s.held||'Tay không')+' (ô '+(s.slot+1)+')');
if(s.pullerEnabledInConfig){var p=s.puller;kv('Totem puller',!p?'Chờ vào server':(!p.enabled?'TẮT':(p.armed?'Sẵn sàng @ ('+p.target.x+', '+p.target.y+', '+p.target.z+')':'Chưa khoá được trapdoor')))}
kv('Xung quanh',s.ents.length?s.ents.map(function(e){return e.n+' '+e.d+'m'}).join(', '):'Không có ai trong 32 block');
kv('Gần đây',s.timeline.length?s.timeline.slice().reverse().slice(0,5).map(function(t){return hms(t.t)+' '+t.text}).join(' | '):'-');
$('b-totem').style.display=s.pullerEnabledInConfig?'':'none'}
function hex2rgb(h){return [parseInt(h.substr(1,2),16),parseInt(h.substr(3,2),16),parseInt(h.substr(5,2),16)]}
function drawMap(m){if(m)mapData=m;m=mapData;if(!m)return;var R=m.r,n=2*R+1,raw=atob(m.g),cv=$('map'),ctx=cv.getContext('2d'),off=document.createElement('canvas');off.width=n;off.height=n;
var oc=off.getContext('2d'),img=oc.createImageData(n,n);
for(var i=0;i<n*n;i++){var v=raw.charCodeAt(i),c=v&31,s=v>>5,col=rgb[c]||[27,31,36],f=c===0?1:0.55+s*0.09;img.data[i*4]=Math.min(255,col[0]*f);img.data[i*4+1]=Math.min(255,col[1]*f);img.data[i*4+2]=Math.min(255,col[2]*f);img.data[i*4+3]=255}
oc.putImageData(img,0,0);ctx.imageSmoothingEnabled=false;ctx.drawImage(off,0,0,cv.width,cv.height);
var cell=cv.width/n;
m.ents.forEach(function(e){var x=(e[0]+R+0.5)*cell,y=(e[1]+R+0.5)*cell;ctx.fillStyle=e[2]==='p'?'#ef4444':'#f59e0b';ctx.beginPath();ctx.arc(x,y,e[2]==='p'?4.5:3,0,6.3);ctx.fill();if(e[2]==='p'&&e[3]){ctx.fillStyle='#fff';ctx.font='11px sans-serif';ctx.fillText(e[3],x+6,y-4)}});
var cx=(R+0.5)*cell,cy=(R+0.5)*cell,dx=-Math.sin(m.yaw),dz=-Math.cos(m.yaw);
ctx.fillStyle='#22d3ee';ctx.strokeStyle='#083344';ctx.beginPath();ctx.moveTo(cx+dx*10,cy+dz*10);ctx.lineTo(cx-dx*6-dz*6,cy-dz*6+dx*6);ctx.lineTo(cx-dx*6+dz*6,cy-dz*6-dx*6);ctx.closePath();ctx.fill();ctx.stroke()}
function hue(s){var h=0;for(var i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))%360;return h}
function slotEl(it,i,onClick,sel){var d=el('div','slot'+(it?'':' empty')+(sel?' sel':''));if(it){d.appendChild(document.createTextNode(String(it[3]).slice(0,22)));if(it[2]>1)d.appendChild(el('b','',String(it[2])));d.title=it[3]+' ('+it[1]+') - ô '+i;d.style.background='hsl('+hue(it[1])+',55%,88%)'}else d.title='ô '+i;
if(it&&onClick)d.onclick=function(ev){onClick(i,ev)};return d}
function renderWin(w){winData=w;var box=$('win');box.textContent='';var bar=$('winbar'),t=$('wintitle');
if(w.win){t.textContent='Đang mở: '+w.win.title+' ('+w.win.size+' ô). Bấm vào ô để click, giữ Shift để shift-click.';bar.style.display='flex';
var by={};w.win.items.forEach(function(it){by[it[0]]=it});for(var i=0;i<w.win.size;i++)box.appendChild(slotEl(by[i],i,function(s,ev){act({action:'click',slot:s,shift:!!ev.shiftKey})}));return}
bar.style.display='none';t.textContent='Chưa mở giao diện. Túi đồ của bot (hàng cuối là thanh nhanh, bấm để chọn ô cầm).';
var by2={};w.inv.forEach(function(it){by2[it[0]]=it});
for(var i=9;i<36;i++)box.appendChild(slotEl(by2[i],i));
for(var j=36;j<45;j++)box.appendChild(slotEl(by2[j],j,function(s){act({action:'hotbar',slot:s-36},true)},j-36===w.hot))}
function hold(dir,on){api({action:'move',dir:dir,on:on})}
function startHold(dir){if(holds[dir])return;hold(dir,true);holds[dir]=setInterval(function(){hold(dir,true)},250)}
function stopHold(dir){if(!holds[dir])return;clearInterval(holds[dir]);delete holds[dir];hold(dir,false)}
function stopAll(){Object.keys(holds).forEach(stopHold)}
var H={
init:function(d){acc=d.me;palette=d.palette;rgb=palette.map(hex2rgb);$('log').textContent='';$('chat').textContent='';d.logs.forEach(function(e){addLine($('log'),e)});d.chat.forEach(function(e){addLine($('chat'),e)});renderTabs(d.accounts);renderSnap(d.snap);renderWin(d.win);mapData=null;if(d.map)drawMap(d.map);else{var c=$('map').getContext('2d');c.fillStyle='#1b1f24';c.fillRect(0,0,290,290)}setConn(true)},
snap:function(d){renderSnap(d);setConn(true)},
log:function(d){addLine($('log'),d)},
chat:function(d){addLine($('chat'),d)},
win:function(d){renderWin(d)},
map:function(d){drawMap(d)},
accounts:function(d){renderTabs(d)}};
function handle(raw){var ev='',data='';raw.split('\n').forEach(function(l){if(l.indexOf('event: ')===0)ev=l.slice(7);else if(l.indexOf('data: ')===0)data+=l.slice(6)});if(!ev||!data||!H[ev])return;var d;try{d=JSON.parse(data)}catch(e){return}H[ev](d)}
function later(){clearTimeout(retryT);retryT=setTimeout(connect,3000)}
function connect(){if(ctrl)ctrl.abort();ctrl=null;clearTimeout(retryT);
if(!KEY){setConn(false,'Thiếu key: mở lại bằng đường dẫn có #key=... hiện ở log/terminal của bot');return}
fetch('/api/ping',{headers:{'X-Key':KEY}}).then(function(r){if(r.status===401){setConn(false,'Sai key: mở lại bằng đường dẫn có #key=... hiện ở log/terminal của bot');return}if(r.status===429){setConn(false,'Nhập sai quá nhiều lần, thử lại sau 1 phút');return}open()}).catch(function(){setConn(false);later()})}
function open(){var c=new AbortController();ctrl=c;
fetch('/events?acc='+acc,{headers:{'X-Key':KEY},signal:c.signal}).then(function(res){if(!res.ok||!res.body)throw new Error('http '+res.status);var reader=res.body.getReader(),dec=new TextDecoder(),buf='';
function pump(){return reader.read().then(function(r){if(r.done)throw new Error('closed');buf+=dec.decode(r.value,{stream:true});var i;while((i=buf.indexOf('\n\n'))>=0){var raw=buf.slice(0,i);buf=buf.slice(i+2);handle(raw)}return pump()})}
return pump()}).catch(function(){if(c.signal.aborted)return;setConn(false);later()})}
function send(){var i=$('cmd'),t=i.value.trim();if(!t)return;act({action:'chat',text:t}).then(function(r){if(r.ok)i.value=''})}
$('send').onclick=send;
$('cmd').addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();send()}});
$('refresh').onclick=function(){connect();toast('Đã làm mới')};
$('reconnect').onclick=function(){act({action:'reconnect'})};
$('b-start').onclick=function(){act({action:'start'})};
$('b-stop').onclick=function(){act({action:'stop'})};
$('b-pull').onclick=function(){act({action:'pull'})};
$('b-afk').onclick=function(){act({action:'afk'})};
$('b-menu').onclick=function(){act({action:'menu'})};
$('b-respawn').onclick=function(){act({action:'respawn'})};
$('b-totem').onclick=function(){var on=!(snap&&snap.puller&&snap.puller.enabled);act({action:'totem',on:on})};
$('b-swing').onclick=function(){act({action:'swing'},true)};
$('b-use').onclick=function(){act({action:'use'})};
$('b-useblock').onclick=function(){act({action:'useBlock'})};
$('b-closewin').onclick=function(){act({action:'closeWindow'})};
Array.prototype.forEach.call(document.querySelectorAll('[data-m]'),function(b){var d=b.getAttribute('data-m');b.addEventListener('pointerdown',function(e){e.preventDefault();startHold(d)});['pointerup','pointerleave','pointercancel'].forEach(function(ev){b.addEventListener(ev,function(){stopHold(d)})})});
Array.prototype.forEach.call(document.querySelectorAll('[data-l]'),function(b){var p=b.getAttribute('data-l').split(',');b.onclick=function(){act({action:'look',dyaw:Number(p[0]),dpitch:Number(p[1])},true)}});
for(var k=1;k<=9;k++){(function(k){var b=el('button','','Ô '+k);b.onclick=function(){act({action:'hotbar',slot:k-1},true)};$('hotbtns').appendChild(b)})(k)}
$('map').addEventListener('click',function(e){if(!mapData)return;var cv=$('map'),r=cv.getBoundingClientRect(),n=2*mapData.r+1,x=(e.clientX-r.left)/r.width*n,y=(e.clientY-r.top)/r.height*n;act({action:'face',dx:Math.floor(x)-mapData.r+0.5,dz:Math.floor(y)-mapData.r+0.5},true)});
var KEYS={w:'forward',a:'left',s:'back',d:'right',' ':'jump',Shift:'sneak'};
function typing(){var a=document.activeElement;return a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA')}
document.addEventListener('keydown',function(e){if(typing()||e.repeat)return;var d=KEYS[e.key.length===1?e.key.toLowerCase():e.key];if(d){e.preventDefault();startHold(d)}});
document.addEventListener('keyup',function(e){var d=KEYS[e.key.length===1?e.key.toLowerCase():e.key];if(d)stopHold(d)});
window.addEventListener('blur',stopAll);
document.addEventListener('visibilitychange',function(){if(document.hidden)stopAll()});
connect();
})();
</script></body></html>`

module.exports = {
  createDashboard,
  buildSnapshot,
  buildMap,
  buildWindow,
  summary,
  plain,
  itemLabel,
  colorOf,
  loadKey,
  renderHtml,
  f3Yaw,
  PALETTE,
}
