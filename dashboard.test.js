const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { Vec3 } = require('vec3')

const registry = require('prismarine-registry')('1.21.11')
const dash = require('./dashboard.js')
const bot = require('./bot.js')

bot.CONFIG.logToFile = false

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const id = (name) => registry.blocksByName[name].defaultState

// ===========================================================================
// plain / màu / hướng
// ===========================================================================
test('plain: chuỗi, JSON chat component, NBT kiểu mới, mảng, mã màu §', () => {
  assert.equal(dash.plain('§aXin §lchào'), 'Xin chào')
  assert.equal(dash.plain('{"text":"CHỌN ","extra":[{"text":"KHU AFK"}]}'), 'CHỌN KHU AFK')
  assert.equal(dash.plain({ type: 'string', value: 'GUI test' }), 'GUI test')
  assert.equal(dash.plain({ type: 'compound', value: { text: { type: 'string', value: 'x' } } }), 'x')
  assert.equal(dash.plain([{ text: 'a' }, 'b']), 'ab')
  assert.equal(dash.plain(null), '')
  assert.equal(dash.plain('[không phải json'), '[không phải json')
})

test('màu bản đồ: trapdoor nổi bật, nước/cỏ/đá/dung nham đúng nhóm', () => {
  const c = (n) => dash.colorOf(registry, id(n))

  assert.equal(c('oak_trapdoor'), 14)
  assert.equal(c('iron_trapdoor'), 14)
  assert.equal(c('grass_block'), 2)
  assert.equal(c('water'), 6)
  assert.equal(c('lava'), 7)
  assert.equal(c('stone'), 4)
  assert.equal(c('oak_leaves'), 9)
  assert.equal(c('sand'), 5)
  assert.equal(c('oak_planks'), 8)
  assert.equal(c('dirt'), 3)
  assert.equal(c('bedrock'), 17)
  assert.equal(c('deepslate'), 11)
  assert.equal(c('netherrack'), 12)
  assert.equal(c('glass'), 15)
  assert.equal(c('snow_block'), 10)
})

test('hướng: yaw mineflayer -> kiểu F3 và tên hướng', () => {
  assert.equal(dash.f3Yaw(0), 180) // mineflayer 0 = Bắc = F3 ±180
  assert.equal(Math.round(dash.f3Yaw(Math.PI / 2)), 90) // quay trái = Tây = F3 90
  assert.equal(Math.round(dash.f3Yaw(Math.PI)), 0) // Nam
})

// ===========================================================================
// bản đồ
// ===========================================================================
function mapBot(extra = {}) {
  const world = {
    getBlockStateId(pos) {
      if (pos.x > 10) return null // chunk chưa tải
      if (pos.x === 2 && pos.y === 65 && pos.z === 0) return id('oak_trapdoor')
      if (pos.x >= 5 && pos.x <= 6 && pos.y === 64) return id('water')
      if (pos.z === 3 && pos.x === -1) return id('air') // cột toàn không khí -> void
      if (pos.z === 3 && pos.x === -1) return id('air')
      if (pos.y <= 64) return id('grass_block')

      return id('air')
    },
  }

  return {
    entity: { position: new Vec3(0.5, 65, 0.5), yaw: 0, pitch: 0 },
    world,
    registry,
    entities: {},
    ...extra,
  }
}

test('bản đồ: đúng kích thước, màu, độ sáng, chunk chưa tải và thực thể', () => {
  const b = mapBot()

  b.entities = {
    1: { type: 'player', username: 'MainPlayer', position: new Vec3(6.5, 65, 0.5) },
    2: { type: 'mob', name: 'zombie', position: new Vec3(-3.5, 65, 4.5) },
    3: { type: 'player', username: 'XaLam', position: new Vec3(100, 65, 0) },
  }

  b.entities[4] = b.entity // chính bot: không được vẽ

  const m = dash.buildMap(b, 14)
  const n = 29
  const g = Buffer.from(m.g, 'base64')
  const cell = (dx, dz) => g[(dz + 14) * n + dx + 14]

  assert.equal(m.r, 14)
  assert.equal(g.length, n * n)
  assert.equal(cell(2, 0), (4 << 5) | 14, 'trapdoor ở y=65 (ngang chân bot): màu 14, độ sáng 4')
  assert.equal(cell(0, 0), (3 << 5) | 2, 'sàn cỏ ở y=64: màu 2, độ sáng 3')
  assert.equal(cell(5, 0) & 31, 6, 'nước')
  assert.equal(cell(11, 0), 0, 'ngoài chunk đã tải: 0')
  assert.equal(m.ents.length, 2)
  assert.deepEqual(m.ents.find((e) => e[3] === 'MainPlayer'), [6, 0, 'p', 'MainPlayer'])
  assert.equal(m.yaw, 0)
})

test('bản đồ: chưa vào thế giới thì trả null', () => {
  assert.equal(dash.buildMap(null), null)
  assert.equal(dash.buildMap({ entity: null }), null)
})

// ===========================================================================
// snapshot + cửa sổ
// ===========================================================================
function fakeSession(extra = {}) {
  const b = mapBot({
    health: 19.5,
    food: 18,
    quickBarSlot: 2,
    heldItem: { name: 'bread', displayName: 'Bread', count: 3, slot: 38 },
    player: { ping: 31 },
    game: { dimension: 'overworld' },
    blockAtCursor: () => ({ name: 'oak_trapdoor', position: new Vec3(2, 65, 0) }),
    entityAtCursor: () => null,
    inventory: { slots: [] },
  })

  b.entity.pitch = -0.1
  b.entities = {
    1: { type: 'player', username: 'MainPlayer', position: new Vec3(6.5, 65, 0.5) },
    2: { type: 'mob', name: 'zombie', position: new Vec3(0.5, 65, 20.5) },
    3: { type: 'player', username: 'XaLam', position: new Vec3(100, 65, 0) },
  }

  return {
    index: 0,
    name: 'KingPuller',
    state: 'online',
    activity: 'Đã vào server',
    bot: b,
    account: { totemPuller: true, afk: false },
    puller: { status: () => ({ enabled: true, armed: true, target: { x: 2, y: 65, z: 0 } }) },
    spawnedAt: 1000,
    timeline: new bot.Ring(5),
    ...extra,
  }
}

test('snapshot: số liệu, hướng, vật cầm, ô đang nhìn, thực thể gần (sắp theo khoảng cách, bỏ xa > 32)', () => {
  const s = fakeSession()

  s.timeline.push({ t: 1, text: 'a' })

  const snap = dash.buildSnapshot(s, 6000)

  assert.equal(snap.online, true)
  assert.equal(snap.uptime, 5000)
  assert.equal(snap.health, 19.5)
  assert.deepEqual(snap.pos, { x: 0.5, y: 65, z: 0.5 })
  assert.equal(snap.yaw, 180)
  assert.equal(snap.facing, 'Bắc')
  assert.equal(snap.pitch, 5.7) // pitch -0.1 rad (nhìn xuống nhẹ) -> F3 dương
  assert.equal(snap.held, 'Bread')
  assert.equal(snap.slot, 2)
  assert.equal(snap.ping, 31)
  assert.deepEqual(snap.look.block, { name: 'oak_trapdoor', x: 2, y: 65, z: 0, d: 2.3 })
  assert.deepEqual(snap.ents.map((e) => e.n), ['MainPlayer', 'zombie'])
  assert.equal(snap.puller.armed, true)
  assert.equal(snap.afk, false)
  assert.equal(snap.timeline.length, 1)
})

test('snapshot: bot chưa vào server -> online=false, không lỗi', () => {
  const snap = dash.buildSnapshot(fakeSession({ bot: null, state: 'waiting-reconnect', spawnedAt: 0 }))

  assert.equal(snap.online, false)
  assert.equal(snap.state, 'waiting-reconnect')
  assert.equal(snap.pos, undefined)
})

test('snapshot: raycast lỗi (chunk chưa tải) không làm hỏng snapshot', () => {
  const s = fakeSession()

  s.bot.blockAtCursor = () => {
    throw new Error('chunk')
  }

  assert.equal(dash.buildSnapshot(s).look.block, null)
})

test('cửa sổ: phần chest + túi đồ, tiêu đề NBT, tên tuỳ chỉnh ưu tiên hơn tên gốc', () => {
  const b = {
    quickBarSlot: 4,
    currentWindow: {
      id: 2,
      type: 'minecraft:generic_9x3',
      title: { type: 'string', value: 'CHỌN KHU AFK' },
      inventoryStart: 27,
      slots: Object.assign(new Array(63).fill(null), {
        0: { slot: 0, name: 'filled_map', displayName: 'Map', count: 1, customName: '{"text":"Khu AFK 1"}' },
        22: { slot: 22, name: 'nether_star', displayName: 'Nether Star', count: 1 },
        40: { slot: 40, name: 'bread', displayName: 'Bread', count: 5 }, // túi đồ: không thuộc phần chest
      }),
    },
    inventory: {
      slots: Object.assign(new Array(46).fill(null), { 36: { slot: 36, name: 'bread', displayName: 'Bread', count: 5 } }),
    },
  }

  const w = dash.buildWindow(b)

  assert.equal(w.win.title, 'CHỌN KHU AFK')
  assert.equal(w.win.size, 27)
  assert.deepEqual(w.win.items, [[0, 'filled_map', 1, 'Khu AFK 1'], [22, 'nether_star', 1, 'Nether Star']])
  assert.deepEqual(w.inv, [[36, 'bread', 5, 'Bread']])
  assert.equal(w.hot, 4)

  b.currentWindow = null
  assert.equal(dash.buildWindow(b).win, null)
  assert.deepEqual(dash.buildWindow(null), { win: null, inv: [], hot: 0 })
})

// ===========================================================================
// Ring + session.log
// ===========================================================================
test('Ring: không bao giờ vượt giới hạn', () => {
  const r = new bot.Ring(3)

  for (let i = 0; i < 10; i++) r.push(i)

  assert.deepEqual(r.toArray(), [7, 8, 9])
})

test('session.log/setActivity: ghi vào bộ đệm, phát sự kiện, che mật khẩu, không trùng', () => {
  bot.resetState()
  bot.secrets.add('s3cretpass')

  const s = bot.createSession({ username: 'LogAcc' }, 0)
  const seen = []
  const onLog = (sess, e) => seen.push(['log', e.text])
  const onAct = (sess) => seen.push(['act', sess.activity])

  bot.bus.on('log', onLog)
  bot.bus.on('activity', onAct)

  s.log('mật khẩu là s3cretpass nhé')
  s.setActivity('Đang AFK')
  s.setActivity('Đang AFK') // trùng: bỏ qua

  bot.bus.off('log', onLog)
  bot.bus.off('activity', onAct)
  bot.secrets.delete('s3cretpass')

  assert.deepEqual(seen, [['log', 'mật khẩu là *** nhé'], ['act', 'Đang AFK']])
  assert.equal(s.logs.toArray().length, 1)
  assert.equal(s.timeline.toArray().length, 1)
})

// ===========================================================================
// HTTP: xác thực, CSRF, SSE
// ===========================================================================
const KEY = 'k'.repeat(24)

function makeServer({ act, maxClients = 3, sessions } = {}) {
  const bus = new EventEmitter()
  const list =
    sessions ||
    [
      Object.assign(fakeSession(), { logs: new bot.Ring(10), chat: new bot.Ring(10) }),
      { index: 1, name: 'Acc2', state: 'offline', activity: 'x', bot: null, logs: new bot.Ring(10), chat: new bot.Ring(10), timeline: new bot.Ring(5), account: {}, puller: null, spawnedAt: 0 },
    ]
  const calls = []
  const d = dash.createDashboard({
    cfg: { host: '127.0.0.1', port: 0, key: KEY, keyFile: '', maxClients, mapRadius: 6 },
    getSessions: () => list,
    bus,
    act: act || (async (s, body) => (calls.push([s.index, body]), { ok: true, msg: 'ok' })),
  })

  return new Promise((resolve) => d.start(() => resolve({ d, bus, list, calls, port: d.server.address().port })))
}

function req(port, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      let data = ''

      res.setEncoding('utf8')
      res.on('data', (c) => (data += c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })

    r.on('error', (e) => resolve({ status: e.code || e.message }))
    r.end(body)
  })
}

// openSse(port, 'acc=0', KEY): key gửi qua header X-Key (KHÔNG nằm trên URL)
function openSse(port, qs, key) {
  return new Promise((resolve, reject) => {
    const headers = key === undefined ? {} : { 'X-Key': key }
    const r = http.get({ host: '127.0.0.1', port, path: '/events?' + qs, headers }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        resolve({ status: res.statusCode, close: () => r.destroy() })
        return
      }

      let buf = ''
      const events = []

      res.setEncoding('utf8')
      res.on('data', (d) => {
        buf += d

        let i

        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i)

          buf = buf.slice(i + 2)

          const m = raw.match(/^event: (.+)\ndata: (.*)$/s)

          if (m) events.push({ name: m[1], data: JSON.parse(m[2]) })
        }
      })

      resolve({
        status: 200,
        events,
        close: () => r.destroy(),
        async waitFor(name, pred = () => true, ms = 3500) {
          const end = Date.now() + ms

          while (Date.now() < end) {
            const f = events.find((e) => e.name === name && pred(e.data))

            if (f) return f.data

            await sleep(15)
          }

          throw new Error(`timeout chờ sự kiện ${name}`)
        },
      })
    })

    r.on('error', reject)
  })
}

const JSON_H = { 'Content-Type': 'application/json', 'X-Key': KEY }

test('http: trang chủ có CSP theo nonce, không lộ dữ liệu, không còn placeholder', async () => {
  const { d, port } = await makeServer()
  const r = await req(port)

  assert.equal(r.status, 200)
  assert.match(r.headers['content-type'], /text\/html/)

  const nonce = /script-src 'nonce-([^']+)'/.exec(r.headers['content-security-policy'])[1]

  assert.ok(r.body.includes(`<script nonce="${nonce}">`))
  assert.ok(r.body.includes(`<style nonce="${nonce}">`))
  assert.ok(!r.body.includes('__NONCE__'))
  assert.ok(!r.body.includes(KEY), 'trang chủ không được chứa key')
  assert.match(r.headers['content-security-policy'], /default-src 'none'/)
  assert.equal(r.headers['x-frame-options'], 'DENY')
  assert.equal(r.headers['referrer-policy'], 'no-referrer')

  d.stop()
})

test('http: API cần đúng key (header X-Key); sai/thiếu -> 401', async () => {
  const { d, port } = await makeServer()

  assert.equal((await req(port, { url: '/api/ping' })).status, 401)
  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': 'sai' } })).status, 401)
  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': KEY } })).status, 204)
  assert.equal((await req(port, { url: '/api/ping?key=' + KEY })).status, 401, 'ping không nhận key qua URL')
  assert.equal((await req(port, { url: '/api/khong-co', headers: { 'X-Key': KEY } })).status, 404)

  d.stop()
})

test('http: POST /api/act - chống CSRF (cần JSON + X-Key), giới hạn kích thước, acc không tồn tại', async () => {
  const { d, port, calls } = await makeServer()
  const post = (headers, body) => req(port, { method: 'POST', url: '/api/act', headers, body })
  const body = JSON.stringify({ acc: 0, action: 'chat', text: 'hi' })

  assert.equal((await post({ 'Content-Type': 'application/json' }, body)).status, 401, 'thiếu key')
  assert.equal((await post({ 'Content-Type': 'text/plain', 'X-Key': KEY }, body)).status, 415, 'trang web lạ gửi text/plain')
  assert.equal((await req(port, { method: 'POST', url: '/api/act?key=' + KEY, headers: { 'Content-Type': 'application/json' }, body })).status, 401, 'key trên URL không đủ')
  assert.equal((await post(JSON_H, '{hỏng')).status, 400)
  assert.equal((await post(JSON_H, '"chuỗi"')).status, 400)
  assert.equal((await post(JSON_H, JSON.stringify({ acc: 9, action: 'chat' }))).status, 404)

  const big = await post(JSON_H, JSON.stringify({ acc: 0, action: 'chat', text: 'x'.repeat(9000) }))

  assert.ok(big.status === 413 || big.status === 'ECONNRESET' || big.status === 'EPIPE', `status=${big.status}`)
  assert.deepEqual(calls, [])

  const ok = await post(JSON_H, body)

  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.body), { ok: true, msg: 'ok' })
  assert.deepEqual(calls, [[0, { acc: 0, action: 'chat', text: 'hi' }]])

  d.stop()
})

test('http: act ném lỗi hoặc treo -> trả JSON lỗi, server vẫn sống', async () => {
  const { d, port } = await makeServer({
    act: async () => {
      throw new Error('boom')
    },
  })
  const r = await req(port, { method: 'POST', url: '/api/act', headers: JSON_H, body: JSON.stringify({ acc: 0, action: 'x' }) })

  assert.equal(r.status, 200)
  assert.deepEqual(JSON.parse(r.body), { ok: false, msg: 'Lỗi: boom' })
  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': KEY } })).status, 204)

  d.stop()
})

test('http: dò key sai quá 10 lần/phút bị khoá (429) NHƯNG nhập đúng key vẫn vào được (không ai khoá được bạn ra ngoài)', async () => {
  const { d, port } = await makeServer()

  for (let i = 0; i < 10; i++) assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': 'sai' + i } })).status, 401)

  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': 'sai' } })).status, 401) // lần thứ 11 -> bắt đầu khoá
  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': 'lai-sai' } })).status, 429, 'key sai trong lúc bị khoá: 429')
  assert.equal((await req(port, { url: '/api/ping', headers: { 'X-Key': KEY } })).status, 204, 'key đúng vẫn vào được')

  d.stop()
})

test('http: sau proxy (trustProxy) khoá theo địa chỉ khách thật, không khoá chung cả proxy', async () => {
  const bus = new EventEmitter()
  const d = dash.createDashboard({
    cfg: { host: '127.0.0.1', port: 0, key: KEY, keyFile: '', maxClients: 2, trustProxy: true },
    getSessions: () => [],
    bus,
    act: async () => ({ ok: true }),
  })

  await new Promise((resolve) => d.start(resolve))

  const port = d.server.address().port
  const ping = (key, ip) => req(port, { url: '/api/ping', headers: { 'X-Key': key, 'X-Forwarded-For': `1.2.3.4, ${ip}` } }).then((r) => r.status)

  // kẻ xấu ở 9.9.9.9 (giả mạo phần đầu XFF) bị khoá sau >10 lần sai
  for (let i = 0; i < 11; i++) await ping('sai', '9.9.9.9')

  assert.equal(await ping('sai', '9.9.9.9'), 429)
  assert.equal(await ping('sai', '8.8.8.8'), 401, 'khách khác (8.8.8.8) không bị khoá chung')
  assert.equal(await ping(KEY, '9.9.9.9'), 204)

  d.stop()
})

test('http: /healthz không cần key, chỉ trả "ok" (GET và HEAD), không lộ thông tin', async () => {
  const { d, port } = await makeServer()
  const get = await req(port, { url: '/healthz' })
  const head = await req(port, { method: 'HEAD', url: '/healthz' })

  assert.equal(get.status, 200)
  assert.equal(get.body, 'ok')
  assert.match(get.headers['content-type'], /text\/plain/)
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
  assert.equal((await req(port, { url: '/healthz/x' })).status, 404)
  assert.equal((await req(port, { method: 'POST', url: '/healthz' })).status, 404)

  d.stop()
})

test('urls: key nằm sau dấu # (không lọt vào log của server/proxy); publicUrl ưu tiên', async () => {
  const mk = (cfg) =>
    new Promise((resolve) => {
      const d = dash.createDashboard({ cfg: { host: '127.0.0.1', port: 0, key: KEY, keyFile: '', maxClients: 2, ...cfg }, getSessions: () => [], bus: new EventEmitter(), act: async () => ({}) })

      d.start(() => resolve(d))
    })

  const local = await mk({})
  const cloud = await mk({ publicUrl: 'https://kingmc-bot.onrender.com/' })

  assert.match(local.urls()[0], new RegExp(`^http://127\\.0\\.0\\.1:\\d+/#key=${KEY}$`))
  assert.deepEqual(cloud.urls(), [`https://kingmc-bot.onrender.com/#key=${KEY}`])

  local.stop()
  cloud.stop()
})

test('sse: cần key; init có đủ dữ liệu; log/chat/snap/accounts tới theo thời gian thực', async () => {
  const { d, port, bus, list } = await makeServer()

  assert.equal((await openSse(port, 'acc=0')).status, 401, 'thiếu key')
  assert.equal((await openSse(port, 'acc=0', 'sai')).status, 401, 'sai key')
  assert.equal((await openSse(port, 'acc=0&key=' + KEY)).status, 401, 'key trên URL không được chấp nhận')
  assert.equal((await openSse(port, 'acc=7', KEY)).status, 404)

  list[0].logs.push({ t: 1, text: 'cũ' })
  list[0].chat.push({ t: 2, text: 'chat cũ' })

  const c = await openSse(port, 'acc=0', KEY)

  assert.equal(c.status, 200)

  const init = await c.waitFor('init')

  assert.equal(init.me, 0)
  assert.equal(init.palette.length, dash.PALETTE.length)
  assert.deepEqual(init.accounts.map((a) => a.name), ['KingPuller', 'Acc2'])
  assert.equal(init.snap.online, true)
  assert.deepEqual(init.logs, [{ t: 1, text: 'cũ' }])
  assert.deepEqual(init.chat, [{ t: 2, text: 'chat cũ' }])
  assert.equal(init.map.r, 6)
  assert.equal(Buffer.from(init.map.g, 'base64').length, 13 * 13)
  assert.deepEqual(init.win.win, null)

  // sự kiện thời gian thực chỉ tới đúng acc đang xem
  bus.emit('log', list[1], { t: 3, text: 'của acc khác' })
  bus.emit('log', list[0], { t: 4, text: 'mới' })
  bus.emit('chat', list[0], { t: 5, text: 'chat mới' })

  assert.deepEqual(await c.waitFor('log', (e) => e.text === 'mới'), { t: 4, text: 'mới' })
  await c.waitFor('chat', (e) => e.text === 'chat mới')
  assert.equal(c.events.some((e) => e.name === 'log' && e.data.text === 'của acc khác'), false)

  const snap = await c.waitFor('snap', () => true, 2500)

  assert.equal(snap.name, 'KingPuller')
  await c.waitFor('accounts', () => true, 3500)

  c.close()
  await sleep(100)
  assert.equal(d.clients.size, 0, 'đóng trang -> không còn client, ticker dừng')

  d.stop()
})

test('sse: giới hạn số client; sự kiện window được gộp và chỉ gửi khi có người xem', async () => {
  const { d, port, bus, list } = await makeServer({ maxClients: 2 })
  const a = await openSse(port, 'acc=0', KEY)
  const b = await openSse(port, 'acc=0', KEY)

  assert.equal((await openSse(port, 'acc=0', KEY)).status, 503)

  await a.waitFor('init')

  for (let i = 0; i < 20; i++) bus.emit('window', list[0])

  await a.waitFor('win')
  await sleep(300)
  assert.equal(a.events.filter((e) => e.name === 'win').length, 1, '20 sự kiện liên tiếp gộp thành 1 gói')

  a.close()
  b.close()
  await sleep(100)

  bus.emit('window', list[0]) // không còn ai xem: không tạo timer
  d.stop()
})

test('key: tự tạo file 24 ký tự, dùng lại lần sau, cfg.key ghi đè', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kmc-key-'))
  const keyFile = path.join(dir, 'dashboard.key')
  const k1 = dash.loadKey({ key: '', keyFile })

  assert.match(k1, /^[0-9a-f]{24}$/)
  assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), k1)
  assert.equal(dash.loadKey({ key: '', keyFile }), k1)
  assert.equal(dash.loadKey({ key: 'tu-dat-khoa-rat-dai-123', keyFile }), 'tu-dat-khoa-rat-dai-123')

  fs.rmSync(dir, { recursive: true })
})

// ===========================================================================
// Script chạy trong trình duyệt: chạy thử trong DOM giả để bắt lỗi tham chiếu/kiểu
// ===========================================================================
function runClientScript({ search = '?key=KEY-URL', hash = '', stored = 'KEY-STORED' } = {}) {
  const html = dash.renderHtml('N')
  const src = /<script nonce="N">([\s\S]*?)<\/script>/.exec(html)[1]
  const els = new Map()
  const fetches = []
  const streams = []
  const ctx = new Proxy({}, { get: (t, k) => (k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : t[k] || (() => {})), set: (t, k, v) => ((t[k] = v), true) })

  class El {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase()
      this.childNodes = []
      this.style = {}
      this.className = ''
      this._t = ''
      this.attrs = {}
      this.listeners = {}
      this.scrollTop = 0
      this.scrollHeight = 100
      this.clientHeight = 100
      this.value = ''
      this.width = 290
      this.height = 290
    }

    set textContent(v) {
      this._t = String(v)
      this.childNodes = []
    }

    get textContent() {
      return this._t + this.childNodes.map((c) => c.textContent).join('')
    }

    appendChild(c) {
      this.childNodes.push(c)

      return c
    }

    removeChild(c) {
      this.childNodes.splice(this.childNodes.indexOf(c), 1)
    }

    get firstChild() {
      return this.childNodes[0]
    }

    addEventListener(ev, fn) {
      ;(this.listeners[ev] = this.listeners[ev] || []).push(fn)
    }

    getAttribute(k) {
      return this.attrs[k]
    }

    getContext() {
      return ctx
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, width: 290, height: 290 }
    }
  }

  const docListeners = {}
  const document = {
    hidden: false,
    activeElement: null,
    getElementById: (i) => (els.has(i) ? els.get(i) : (els.set(i, new El()), els.get(i))),
    createElement: (t) => new El(t),
    createTextNode: (t) => Object.assign(new El('#text'), { _t: t }),
    querySelectorAll: (sel) => {
      const mk = (k, v) => Object.assign(new El('button'), { attrs: { [k]: v } })

      return sel === '[data-m]' ? [mk('data-m', 'forward')] : sel === '[data-l]' ? [mk('data-l', '15,0')] : []
    },
    addEventListener: (ev, fn) => (docListeners[ev] = fn),
  }

  // fetch giả: /events trả về một luồng mà test đẩy từng sự kiện vào (giống Server-Sent Events thật)
  const fakeFetch = (url, opts) => {
    fetches.push({ url, opts })

    if (String(url).startsWith('/events')) {
      const queue = []
      const waiters = []
      const stream = {
        url,
        opts,
        push(ev, data) {
          this.raw(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)
        },
        raw(text) {
          const chunk = Buffer.from(text)

          if (waiters.length) waiters.shift()({ done: false, value: chunk })
          else queue.push(chunk)
        },
        end() {
          while (waiters.length) waiters.shift()({ done: true })
          queue.push(null)
        },
      }

      streams.push(stream)

      return Promise.resolve({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () => {
              if (queue.length) {
                const v = queue.shift()

                return Promise.resolve(v === null ? { done: true } : { done: false, value: v })
              }

              return new Promise((r) => waiters.push(r))
            },
          }),
        },
      })
    }

    return Promise.resolve({ status: 200, json: async () => ({ ok: true, msg: 'OK' }) })
  }

  const store = stored ? { kmc_key: stored } : {}
  const intervals = []
  const sandbox = {
    document,
    window: { addEventListener() {} },
    location: { search, hash, pathname: '/' },
    history: { replaceState: () => (sandbox.replaced = true) },
    localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => (store[k] = v) },
    URLSearchParams,
    fetch: fakeFetch,
    AbortController,
    TextDecoder,
    atob: (str) => Buffer.from(str, 'base64').toString('binary'),
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => (intervals.push(setInterval(fn, ms)), intervals.at(-1)),
    clearInterval,
    Uint8ClampedArray,
    Date,
  }

  vm.runInNewContext(src, sandbox)

  // đẩy 1 sự kiện vào luồng đang mở rồi chờ trình duyệt xử lý xong
  const emit = async (ev, data, n = 0) => {
    streams[n].push(ev, data)
    await sleep(8)
  }

  return { els, fetches, streams, emit, sandbox, docListeners, store, stopTimers: () => intervals.forEach(clearInterval), $: (i) => document.getElementById(i) }
}

const initPayload = (sess, extra = {}) => ({
  me: 0,
  palette: dash.PALETTE,
  accounts: [dash.summary(sess), { i: 1, name: 'Acc2', state: 'offline', activity: '', health: null, food: null }],
  snap: dash.buildSnapshot(sess, 6000),
  logs: [{ t: 1700000000000, text: 'dòng log cũ' }],
  chat: [{ t: 1700000001000, text: 'dòng chat cũ' }],
  win: { win: { id: 1, title: 'Menu', size: 27, items: [[24, 'compass', 1, 'Compass']] }, inv: [], hot: 0 },
  map: dash.buildMap(sess.bot, 14),
  ...extra,
})

test('trình duyệt: key lấy từ URL (?key=) hoặc fragment (#key=), gửi qua header, xoá khỏi thanh địa chỉ', async () => {
  const a = runClientScript({ search: '?key=KEY-URL' })

  await sleep(15)
  assert.equal(a.fetches[0].url, '/api/ping')
  assert.equal(a.fetches[0].opts.headers['X-Key'], 'KEY-URL', 'ưu tiên key trên URL')
  assert.equal(a.store.kmc_key, 'KEY-URL', 'lưu key để lần sau khỏi nhập')
  assert.equal(a.sandbox.replaced, true, 'xoá key khỏi thanh địa chỉ')
  assert.equal(a.streams.length, 1)
  assert.equal(a.streams[0].url, '/events?acc=0', 'key KHÔNG nằm trên URL của luồng')
  assert.equal(a.streams[0].opts.headers['X-Key'], 'KEY-URL')

  const b = runClientScript({ search: '', hash: '#key=ab%2Bc-FRAG', stored: null })

  await sleep(15)
  assert.equal(b.fetches[0].opts.headers['X-Key'], 'ab+c-FRAG', 'đọc từ fragment, giải mã %')
  assert.equal(b.store.kmc_key, 'ab+c-FRAG')
  assert.equal(b.sandbox.replaced, true)

  const c = runClientScript({ search: '', hash: '', stored: 'DA-LUU' })

  await sleep(15)
  assert.equal(c.fetches[0].opts.headers['X-Key'], 'DA-LUU', 'lần sau dùng key đã nhớ')

  for (const x of [a, b, c]) x.stopTimers()
})

test('trình duyệt: script chạy đủ luồng init/snap/log/chat/win/map/accounts mà không lỗi và vẽ đúng chữ', async () => {
  const c = runClientScript()

  await sleep(15)

  const sess = Object.assign(fakeSession(), { logs: new bot.Ring(5), chat: new bot.Ring(5) })

  await c.emit('init', initPayload(sess))

  assert.equal(c.$('s-hp').textContent, '19.5')
  assert.equal(c.$('s-food').textContent, '18')
  assert.equal(c.$('s-pos').textContent, '0.50 / 65 / 0.50')
  assert.equal(c.$('s-state').textContent, 'online')
  assert.equal(c.$('s-up').textContent, '0h 0m 5s')
  assert.match(c.$('log').textContent, /dòng log cũ/)
  assert.match(c.$('chat').textContent, /dòng chat cũ/)
  assert.match(c.$('info').textContent, /oak_trapdoor \(2, 65, 0\) cách 2\.3 block/)
  assert.match(c.$('info').textContent, /Bắc/)
  assert.match(c.$('info').textContent, /Sẵn sàng @ \(2, 65, 0\)/)
  assert.match(c.$('info').textContent, /MainPlayer/)
  assert.equal(c.$('tabs').childNodes.length, 2)
  assert.match(c.$('wintitle').textContent, /Menu \(27 ô\)/)
  assert.equal(c.$('win').childNodes.length, 27)
  assert.equal(c.$('winbar').style.display, 'flex')
  assert.equal(c.$('conn').textContent, 'Đã kết nối')

  await c.emit('log', { t: 1700000002000, text: 'log mới' })
  await c.emit('chat', { t: 1700000003000, text: 'chat mới' })
  await c.emit('snap', dash.buildSnapshot(sess, 9000))
  await c.emit('map', dash.buildMap(sess.bot, 14))
  await c.emit('accounts', [dash.summary(sess)])
  assert.match(c.$('log').textContent, /log mới/)
  assert.match(c.$('chat').textContent, /chat mới/)
  assert.equal(c.$('s-up').textContent, '0h 0m 8s')

  await c.emit('win', { win: null, inv: [[36, 'bread', 5, 'Bread']], hot: 0 })
  assert.equal(c.$('win').childNodes.length, 36)
  assert.equal(c.$('winbar').style.display, 'none')

  await c.emit('snap', dash.buildSnapshot(fakeSession({ bot: null, state: 'offline', spawnedAt: 0 })))
  assert.equal(c.$('s-hp').textContent, '-')
  assert.match(c.$('info').textContent, /Bot chưa vào server/)

  c.stopTimers()
})

test('trình duyệt: sự kiện bị cắt đôi giữa chừng, dòng retry, sự kiện lạ và JSON hỏng đều không làm hỏng trang', async () => {
  const c = runClientScript()

  await sleep(15)

  const sess = Object.assign(fakeSession(), { logs: new bot.Ring(5), chat: new bot.Ring(5) })
  const raw = `event: log\ndata: ${JSON.stringify({ t: 1700000000000, text: 'bị cắt đôi' })}\n\n`

  c.streams[0].raw('retry: 3000\n\n') // dòng không phải sự kiện
  c.streams[0].raw(raw.slice(0, 20))
  await sleep(8)
  assert.ok(!/bị cắt đôi/.test(c.$('log').textContent), 'chưa đủ dữ liệu thì chưa hiện')
  c.streams[0].raw(raw.slice(20))
  await sleep(8)
  assert.match(c.$('log').textContent, /bị cắt đôi/)

  c.streams[0].raw('event: khong-co\ndata: {"x":1}\n\n')
  c.streams[0].raw('event: log\ndata: {json hỏng\n\n')
  await sleep(8)
  await c.emit('init', initPayload(sess)) // vẫn xử lý tiếp bình thường
  assert.equal(c.$('s-hp').textContent, '19.5')

  c.stopTimers()
})

test('trình duyệt: mất kết nối thì báo và tự nối lại; đổi tab acc thì huỷ luồng cũ', async () => {
  const c = runClientScript()

  await sleep(15)

  const sess = Object.assign(fakeSession(), { logs: new bot.Ring(5), chat: new bot.Ring(5) })

  await c.emit('init', initPayload(sess))
  assert.equal(c.$('conn').textContent, 'Đã kết nối')

  c.streams[0].end() // server đóng luồng
  await sleep(15)
  assert.match(c.$('conn').textContent, /Mất kết nối/)

  // bấm thẻ acc thứ 2: mở luồng mới tới acc=1 (luồng cũ bị huỷ, không đua nhau)
  c.$('tabs').childNodes[1].onclick()
  await sleep(15)
  assert.equal(c.streams.at(-1).url, '/events?acc=1')
  assert.equal(c.streams.at(-1).opts.signal.aborted, false)
  assert.equal(c.streams[0].opts.signal.aborted, true)

  c.stopTimers()
})

test('trình duyệt: chữ lạ từ chat không bị coi là HTML và log giữ tối đa 300 dòng', async () => {
  const c = runClientScript()

  await sleep(15)
  await c.emit('init', { me: 0, palette: dash.PALETTE, accounts: [], snap: dash.buildSnapshot(fakeSession(), 0), logs: [], chat: [], win: { win: null, inv: [], hot: 0 }, map: null })

  for (let i = 0; i < 500; i++) c.streams[0].push('chat', { t: 1700000000000 + i, text: `<img src=x onerror=alert(1)> #${i}` })

  await sleep(80)
  assert.equal(c.$('chat').childNodes.length, 300)
  assert.match(c.$('chat').textContent, /<img src=x onerror=alert\(1\)> #499/)
  assert.match(c.$('chat').childNodes[0].textContent, /#200$/, '200 dòng đầu đã bị bỏ')

  c.stopTimers()
})

test('trình duyệt: gửi chat, giữ phím di chuyển, bấm bản đồ, bấm ô giao diện đều gọi đúng API', async () => {
  const c = runClientScript()

  await sleep(15)

  const sess = Object.assign(fakeSession(), { logs: new bot.Ring(5), chat: new bot.Ring(5) })

  await c.emit('init', initPayload(sess, { snap: dash.buildSnapshot(sess, 0) }))

  const bodies = () => c.fetches.filter((f) => f.url === '/api/act').map((f) => JSON.parse(f.opts.body))

  c.$('cmd').value = '/spawn'
  c.$('send').onclick()
  await sleep(10)
  assert.deepEqual(bodies().at(-1), { action: 'chat', text: '/spawn', acc: 0 })
  assert.equal(c.fetches.at(-1).opts.headers['X-Key'], 'KEY-URL')
  assert.equal(c.$('cmd').value, '', 'gửi xong thì xoá ô nhập')

  c.$('cmd').value = '/hello'
  c.$('cmd').listeners.keydown[0]({ key: 'Enter', preventDefault() {} })
  await sleep(10)
  assert.deepEqual(bodies().at(-1), { action: 'chat', text: '/hello', acc: 0 })

  for (const [id, action] of [['b-pull', 'pull'], ['b-afk', 'afk'], ['b-menu', 'menu'], ['b-respawn', 'respawn'], ['b-use', 'use'], ['b-useblock', 'useBlock'], ['b-closewin', 'closeWindow'], ['reconnect', 'reconnect'], ['b-start', 'start'], ['b-stop', 'stop']]) {
    c.$(id).onclick()
    await sleep(5)
    assert.equal(bodies().at(-1).action, action, id)
  }

  c.$('b-totem').onclick()
  await sleep(5)
  assert.deepEqual(bodies().at(-1), { action: 'totem', on: false, acc: 0 }, 'đang bật -> bấm là tắt')

  // bấm bản đồ: ô số 22 (tâm là ô 14) => lệch 8 block về phía Đông
  c.$('map').listeners.click[0]({ clientX: 290 * (22 / 29), clientY: 290 * (14.5 / 29) })
  await sleep(5)
  assert.deepEqual(bodies().at(-1), { action: 'face', dx: 8.5, dz: 0.5, acc: 0 })

  // giữ phím W: gửi "on" ngay + lặp, thả phím thì gửi "off"
  c.docListeners.keydown({ key: 'w', repeat: false, preventDefault() {} })
  await sleep(300)

  const moves = bodies().filter((b) => b.action === 'move')

  assert.ok(moves.length >= 2 && moves.every((m) => m.dir === 'forward' && m.on === true), 'giữ phím phải gửi lặp')
  c.docListeners.keyup({ key: 'w' })
  await sleep(10)
  assert.deepEqual(bodies().at(-1), { action: 'move', dir: 'forward', on: false, acc: 0 })

  const before = c.fetches.length

  await sleep(350)
  assert.equal(c.fetches.length, before, 'thả phím xong thì không gửi nữa')

  c.sandbox.document.activeElement = { tagName: 'INPUT' }
  c.docListeners.keydown({ key: 'w', repeat: false, preventDefault() {} })
  await sleep(10)
  assert.equal(c.fetches.length, before, 'đang gõ trong ô nhập thì phím W không điều khiển bot')

  const slot24 = c.$('win').childNodes[24]

  slot24.onclick({ shiftKey: false })
  await sleep(5)
  assert.deepEqual(bodies().at(-1), { action: 'click', slot: 24, shift: false, acc: 0 })
  slot24.onclick({ shiftKey: true })
  await sleep(5)
  assert.equal(bodies().at(-1).shift, true)

  c.stopTimers()
})

test('trình duyệt: thiếu key thì báo rõ, không gọi API; sai key thì báo sai key', async () => {
  const html = dash.renderHtml('N')
  const src = /<script nonce="N">([\s\S]*?)<\/script>/.exec(html)[1]
  const make = (status) => {
    const texts = {}
    const el = (i) => (texts[i] = texts[i] || { style: {}, childNodes: [], appendChild() {}, addEventListener() {}, getContext: () => ({}) })
    const fetches = []

    vm.runInNewContext(src, {
      document: { getElementById: el, createElement: () => ({ style: {}, appendChild() {} }), querySelectorAll: () => [], addEventListener() {}, createTextNode: () => ({}) },
      window: { addEventListener() {} },
      location: { search: '', hash: status ? '#key=abc' : '', pathname: '/' },
      history: { replaceState() {} },
      localStorage: { getItem: () => null, setItem() {} },
      URLSearchParams,
      fetch: (u) => (fetches.push(u), Promise.resolve({ status })),
      AbortController,
      TextDecoder,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    })

    return { texts, fetches }
  }

  const none = make(0)

  assert.match(none.texts.conn.textContent, /Thiếu key/)
  assert.deepEqual(none.fetches, [])

  const wrong = make(401)

  await sleep(15)
  assert.match(wrong.texts.conn.textContent, /Sai key/)
  assert.deepEqual(wrong.fetches, ['/api/ping'], 'sai key thì không mở luồng')

  const locked = make(429)

  await sleep(15)
  assert.match(locked.texts.conn.textContent, /sai quá nhiều lần/)
})
