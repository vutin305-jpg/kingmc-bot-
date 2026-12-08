/**
 * Test đầu-cuối: bot THẬT (mineflayer 4.39) kết nối vào một server Minecraft 1.21.11 giả
 * chạy cục bộ. Server giả có 1 trapdoor, 1 "MainPlayer" và 1 "Stranger" đứng gần.
 * Mục đích: kiểm chứng những thứ mà bot giả trong bot.test.js không chứng minh được -
 * gói tin thật (entity_status 35, block_place), mineflayer thật, login nhiều acc.
 *
 * Chạy:  npm run test:e2e
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { performance } = require('node:perf_hooks')
const mc = require('minecraft-protocol')
const { Vec3 } = require('vec3')

const VERSION = '1.21.11'
const mcData = require('minecraft-data')(VERSION)
const registry = require('prismarine-registry')(VERSION)
const Block = require('prismarine-block')(registry)
const Chunk = require('prismarine-chunk')(registry)
const Item = require('prismarine-item')(registry)

const bot = require('./bot.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const DKEY = 'e2e-dashboard-key-0123456789'
const http = require('node:http')

const TRAPDOOR = new Vec3(2, 65, 0)
const REIN_ID = 500
const STRANGER_ID = 501
const REIN_UUID = '11111111-1111-4111-8111-111111111111'
const STRANGER_UUID = '22222222-2222-4222-8222-222222222222'

const trapdoorState = (open) =>
  Block.fromProperties(
    'oak_trapdoor',
    { facing: 'west', half: 'bottom', open: String(open), powered: 'false', waterlogged: 'false' },
    0
  ).stateId

const CLOSED = trapdoorState(false)
const OPEN = trapdoorState(true)

// ---------------------------------------------------------------------------
// Server giả
// ---------------------------------------------------------------------------
// Mở 1 GUI chest 3 hàng (9x3) với các item cho trước: { slot: 'tên_item' }
function sendChestWindow(client, windowId, items) {
  const type = 2 // menu type #2 = generic_9x3 (rương 3 hàng)
  const notch = (name) =>
    name ? Item.toNotch(new Item(registry.itemsByName[name].id, 1)) : { itemCount: 0 }

  client.write('open_window', {
    windowId,
    inventoryType: type,
    windowTitle: { type: 'string', value: 'GUI test' },
  })

  client.write('window_items', {
    windowId,
    stateId: 1,
    items: Array.from({ length: 63 }, (_, i) => notch(items[i])),
    carriedItem: { itemCount: 0 },
  })
}

async function startFakeServer({ withTrapdoor = true } = {}) {
  const server = mc.createServer({
    'online-mode': false,
    host: '127.0.0.1',
    port: 0,
    version: VERSION,
    maxPlayers: 10,
  })

  if (!server.socketServer.listening) await once(server.socketServer, 'listening')

  const port = server.socketServer.address().port
  const stoneId = registry.blocksByName.stone.defaultState

  const clients = [] // { name, client, packets: [], joinedAt }
  const trapdoors = new Map() // client.id -> trạng thái hiện tại (open?)

  server.on('playerJoin', (client) => {
    const info = { name: client.username, client, events: [], joinedAt: performance.now() }

    clients.push(info)

    const record = (type, extra = {}) => info.events.push({ type, at: performance.now(), ...extra })

    client.on('block_place', (p) => {
      record('block_place', { packet: p })

      const loc = p.location

      if (withTrapdoor && loc.x === TRAPDOOR.x && loc.y === TRAPDOOR.y && loc.z === TRAPDOOR.z) {
        const open = !trapdoors.get(client.id)

        trapdoors.set(client.id, open)
        // như server thật: báo lại block mới cho client
        client.write('block_change', { location: TRAPDOOR, type: open ? OPEN : CLOSED })
      }
    })

    client.on('look', (p) => record('look', { yaw: p.yaw, pitch: p.pitch }))
    client.on('position', (p) => record('pos', { x: p.x, y: p.y, z: p.z }))
    client.on('position_look', (p) => {
      record('pos', { x: p.x, y: p.y, z: p.z })
      record('look', { yaw: p.yaw, pitch: p.pitch })
    })
    const onCommand = (p) => {
      record('command', { command: p.command })

      // GUI giống kingmc: /menu có ô 24; /afk có 15 bản đồ + ngôi sao nether ở ô 22
      if (p.command === 'menu') {
        sendChestWindow(client, 1, { 0: 'paper', 24: 'compass' })
      } else if (p.command === 'afk') {
        const items = { 22: 'nether_star' }

        for (let i = 0; i < 15; i++) items[i] = 'filled_map'

        sendChestWindow(client, 2, items)
      }
    }

    client.on('chat_command', onCommand)
    client.on('chat_command_signed', onCommand)
    client.on('window_click', (p) => record('window_click', { slot: p.slot, windowId: p.windowId }))
    client.on('chat_message', (p) => record('chat', { message: p.message }))

    client.write('login', {
      ...mcData.loginPacket,
      entityId: client.id,
      isHardcore: false,
      maxPlayers: 10,
      viewDistance: 4,
      simulationDistance: 4,
      enforcesSecureChat: false,
    })

    // 1 chunk: sàn đá ở y=64, 1 trapdoor ở (2,65,0)
    const chunk = new Chunk({ minY: -64, worldHeight: 384 })

    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        chunk.setBlockStateId(new Vec3(x, 64, z), stoneId)
      }
    }

    if (withTrapdoor) {
      chunk.setBlockStateId(new Vec3(TRAPDOOR.x, TRAPDOOR.y, TRAPDOOR.z), CLOSED)
    }

    client.write('map_chunk', {
      x: 0,
      z: 0,
      heightmaps: [],
      chunkData: chunk.dump(),
      blockEntities: [],
      skyLightMask: [],
      blockLightMask: [],
      emptySkyLightMask: [],
      emptyBlockLightMask: [],
      skyLight: [],
      blockLight: [],
    })

    // Server thật luôn gửi update_health sau khi vào; mineflayer chỉ phát 'spawn' khi nhận gói này.
    client.write('update_health', { health: 20, food: 20, foodSaturation: 5 })

    client.write('position', {
      teleportId: 1,
      x: 0.5,
      y: 65,
      z: 0.5,
      dx: 0,
      dy: 0,
      dz: 0,
      yaw: 0,
      pitch: 0,
      flags: 0,
    })

    // 2 người chơi giả đứng gần để phát tín hiệu totem
    for (const [id, uuid, name, x] of [
      [REIN_ID, REIN_UUID, 'MainPlayer', 6.5],
      [STRANGER_ID, STRANGER_UUID, 'Stranger', 8.5],
    ]) {
      client.write('player_info', {
        action: { add_player: true },
        data: [{ uuid, player: { name, properties: [] } }],
      })

      client.write('spawn_entity', {
        entityId: id,
        objectUUID: uuid,
        type: mcData.entitiesByName.player.id,
        x,
        y: 65,
        z: 3.5,
        velocity: { x: 0, y: 0, z: 0 },
        pitch: 0,
        yaw: 0,
        headPitch: 0,
        objectData: 0,
      })
    }
  })

  return {
    port,
    clients,
    byName: (name) => clients.filter((c) => c.name === name).at(-1),
    popTotem(entityId) {
      const t = performance.now()

      for (const c of clients) {
        c.client.write('entity_status', { entityId, entityStatus: 35 })
      }

      return t
    },
    close: async () => {
      for (const c of clients) {
        try {
          c.client.end('bye')
        } catch (err) {
          // ignore
        }
      }

      // server.close() có thể không gọi callback nếu còn kết nối treo -> không chờ quá 500ms
      await Promise.race([new Promise((resolve) => server.close(resolve)), sleep(500)])
    },
  }
}

// ---------------------------------------------------------------------------
// Helper điều khiển bot thật
// ---------------------------------------------------------------------------
function configure(port) {
  const C = bot.CONFIG

  Object.assign(C, {
    host: '127.0.0.1',
    port,
    version: VERSION,
    logToFile: false,
    autoReconnect: false,
    reconnectDelayMs: 150,
    connectStaggerMs: 120,
    antiAfk: false,
    autoEat: false,
    autoCommandDelayMs: 150,
    autoCommands: [],
    connectTimeoutMs: 8000,
  })

  C.autoMenu.enabled = false
  C.menuSelect.enabled = false
  Object.assign(C.autoMenu, { loginFallbackDelayMs: 200, afterLoginDelayMs: 100, afterOpenDelayMs: 50, retryDelayMs: 200 })
  Object.assign(C.autoAfk, {
    enabled: false,
    afterMenuDelayMs: 300,
    loginFallbackDelayMs: 200,
    afterOpenDelayMs: 50,
    retryDelayMs: 200,
  })
  Object.assign(C.totem, { watchPlayers: ['MainPlayer'], cooldownMs: 1500, verifyMs: 600, dedupeMs: 0, reaimIntervalMs: 200 })
  C.totem.signal.enabled = false
  Object.assign(C.dashboard, { enabled: true, host: '127.0.0.1', port: 0, key: DKEY, keyFile: '', mapRadius: 10 })
}

async function waitFor(fn, ms = 8000, what = 'điều kiện') {
  const end = Date.now() + ms

  while (Date.now() < end) {
    const v = await fn()

    if (v) return v

    await sleep(25)
  }

  throw new Error(`Hết thời gian chờ ${what}`)
}

function launch(accounts) {
  const { accounts: list, errors } = bot.normalizeAccounts(accounts)

  assert.deepEqual(errors, [])

  list.forEach((account, i) => {
    const session = bot.createSession(account, i)

    bot.sessions.push(session)
  })

  for (const session of bot.sessions) bot.startSession(session)

  return bot.sessions
}

const clicksOf = (srv, name) =>
  (srv.byName(name)?.events || []).filter(
    (e) =>
      e.type === 'block_place' &&
      e.packet.location.x === TRAPDOOR.x &&
      e.packet.location.y === TRAPDOOR.y &&
      e.packet.location.z === TRAPDOOR.z
  )

async function scenario(accounts, fn, serverOpts = {}) {
  const srv = await startFakeServer(serverOpts)

  configure(srv.port)
  bot.resetState()

  if (serverOpts.enableMenuAndAfk) {
    bot.CONFIG.autoMenu.enabled = true
    bot.CONFIG.autoAfk.enabled = true
  }

  if (serverOpts.enableAfkOnly) {
    bot.CONFIG.autoAfk.enabled = true
  }

  try {
    const sessions = launch(accounts)

    await fn(srv, sessions)
  } finally {
    bot.CONFIG.autoReconnect = false
    bot.stopAll()
    await sleep(100)
    await srv.close().catch(() => {})
  }
}

const armed = (s) => !!(s.puller && s.puller.status().armed)

// ===========================================================================
test('E2E: 1 acc - login bằng /dn <mật khẩu>, tự khoá trapdoor, MainPlayer nổ totem -> click ngay', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      await waitFor(() => srv.byName('KingPuller'), 8000, 'bot vào server')
      await waitFor(() => armed(session), 8000, 'puller khoá trapdoor')

      // login command đúng mật khẩu
      const cmd = await waitFor(
        () => srv.byName('KingPuller').events.find((e) => e.type === 'command'),
        3000,
        'lệnh đăng nhập'
      )

      assert.equal(cmd.command, 'dn secretpw1')
      assert.deepEqual(session.puller.status().target, { x: 2, y: 65, z: 0 })

      // Bot đã đứng canh ổn định một lúc (tình huống thật). Ngay sau khi vừa khoá trapdoor,
      // 60ms đầu bot phải chờ thêm 1 tick để server nhận kịp hướng nhìn rồi mới click.
      await sleep(600)

      // ---- MainPlayer nổ totem (gói entity_status 35 thật) ----
      const t0 = srv.popTotem(REIN_ID)
      const click = await waitFor(() => clicksOf(srv, 'KingPuller')[0], 3000, 'click trapdoor')
      const latency = click.at - t0

      console.log(`      độ trễ totem pop -> block_place (loopback): ${latency.toFixed(1)}ms`)

      assert.ok(latency < 30, `click phải gần như tức thì, thực tế ${latency.toFixed(1)}ms`)

      // gói block_place đúng: tay chính, đúng vị trí, tâm khối
      assert.equal(click.packet.hand, 0)
      assert.ok(click.packet.cursorX >= 0 && click.packet.cursorX <= 1)
      assert.equal(click.packet.direction, 1, 'tia từ trên xuống chạm MẶT TRÊN của tấm gỗ')
      assert.ok(click.packet.cursorY > 0.18 && click.packet.cursorY <= 0.1876, `điểm chạm phải nằm trên mặt tấm gỗ (3/16): ${click.packet.cursorY}`)

      // rotation gần nhất trước khi click đang chĩa vào trapdoor (anti-cheat không bắt lỗi nhìn)
      const looks = srv.byName('KingPuller').events.filter((e) => e.type === 'look' && e.at <= click.at)
      const lastLook = looks.at(-1)

      assert.ok(lastLook, 'server phải từng nhận rotation của bot')

      const eye = new Vec3(0.5, 65 + 1.62, 0.5)
      // trapdoor đóng chỉ dày 3/16: bot ngắm vào tâm TẤM GỖ (y + 0.09375), không phải tâm cả khối
      const delta = new Vec3(TRAPDOOR.x + 0.5, TRAPDOOR.y + 0.09375, TRAPDOOR.z + 0.5).minus(eye)
      // yaw/pitch kiểu Minecraft (độ): yaw = atan2(-dx, dz)
      const wantYaw = (Math.atan2(-delta.x, delta.z) * 180) / Math.PI
      const wantPitch = (-Math.atan2(delta.y, Math.hypot(delta.x, delta.z)) * 180) / Math.PI
      const dYaw = Math.abs(((lastLook.yaw - wantYaw + 540) % 360) - 180)

      assert.ok(dYaw < 3, `yaw lệch ${dYaw.toFixed(2)}°`)
      assert.ok(Math.abs(lastLook.pitch - wantPitch) < 3, `pitch ${lastLook.pitch} vs ${wantPitch}`)

      // trapdoor đã mở (server báo block_change) -> puller ghi nhận thành công, KHÔNG click lần 2
      await sleep(900)
      assert.equal(clicksOf(srv, 'KingPuller').length, 1, 'chỉ được click đúng 1 lần')

      // ---- tín hiệu lặp lại trong cooldown: bỏ qua ----
      srv.popTotem(REIN_ID)
      await sleep(400)
      assert.equal(clicksOf(srv, 'KingPuller').length, 1, 'cooldown phải chặn click thứ 2')
    }
  )
})

test('E2E: người KHÁC nổ totem thì không kéo', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      await waitFor(() => armed(session), 8000, 'puller khoá trapdoor')

      srv.popTotem(STRANGER_ID)
      await sleep(600)

      assert.equal(clicksOf(srv, 'KingPuller').length, 0)
    }
  )
})

test('E2E: 3 acc - login lần lượt (stagger), mật khẩu đúng từng acc, chỉ acc bật puller mới kéo', async () => {
  await scenario(
    [
      { username: 'Acc_One', password: 'pw-one-1', totemPuller: true },
      { username: 'Acc_Two', password: 'pw-two-2', totemPuller: true },
      { username: 'Acc_Three', password: 'pw-three-3' }, // không phải puller
    ],
    async (srv, sessions) => {
      assert.equal(sessions.length, 3)

      await waitFor(() => ['Acc_One', 'Acc_Two', 'Acc_Three'].every((n) => srv.byName(n)), 12000, '3 acc vào server')
      await waitFor(() => armed(sessions[0]) && armed(sessions[1]), 8000, '2 puller khoá trapdoor')

      // login command: mỗi acc đúng mật khẩu của chính nó
      for (const [name, pw] of [['Acc_One', 'pw-one-1'], ['Acc_Two', 'pw-two-2'], ['Acc_Three', 'pw-three-3']]) {
        const cmd = await waitFor(
          () => srv.byName(name).events.find((e) => e.type === 'command'),
          3000,
          `lệnh đăng nhập của ${name}`
        )

        assert.equal(cmd.command, `dn ${pw}`, name)
      }

      // các acc không nối cùng lúc mà lần lượt. Giãn cách được áp dụng lúc BẮT ĐẦU nối, còn đây
      // đo lúc server nhận được (có nhiễu bắt tay) nên chỉ đòi hỏi ≥ nửa khoảng cấu hình.
      const joins = ['Acc_One', 'Acc_Two', 'Acc_Three'].map((n) => srv.byName(n).joinedAt).sort((a, b) => a - b)
      const half = bot.CONFIG.connectStaggerMs / 2

      assert.ok(joins[1] - joins[0] >= half, `gap1=${joins[1] - joins[0]}`)
      assert.ok(joins[2] - joins[1] >= half, `gap2=${joins[2] - joins[1]}`)

      // MainPlayer nổ totem -> 2 puller kéo, acc thứ 3 thì không
      srv.popTotem(REIN_ID)
      await waitFor(
        () => clicksOf(srv, 'Acc_One').length === 1 && clicksOf(srv, 'Acc_Two').length === 1,
        3000,
        'cả 2 puller click'
      )
      await sleep(500)

      assert.equal(clicksOf(srv, 'Acc_One').length, 1)
      assert.equal(clicksOf(srv, 'Acc_Two').length, 1)
      assert.equal(clicksOf(srv, 'Acc_Three').length, 0)
    }
  )
})

test('E2E: nguồn "mod" (HTTP) và nguồn "chat" cũng kéo; chỉ MainPlayer', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      await waitFor(() => armed(session), 8000, 'puller khoá trapdoor')

      // --- mod Fabric: POST /totem-pop ---
      bot.CONFIG.totem.signal.enabled = true
      bot.CONFIG.totem.signal.port = 38931

      const sig = bot.startSignalServer()

      await once(sig, 'listening')

      const post = (player) =>
        fetch('http://127.0.0.1:38931/totem-pop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'totem_pop', player }),
        })

      try {
        assert.equal((await post('Stranger')).status, 204)
        await sleep(400)
        assert.equal(clicksOf(srv, 'KingPuller').length, 0, 'người khác không được kích hoạt')

        assert.equal((await post('MainPlayer')).status, 204)
        await waitFor(() => clicksOf(srv, 'KingPuller').length === 1, 3000, 'click từ mod')
      } finally {
        await new Promise((resolve) => sig.close(resolve))
      }

      // --- chat: MainPlayer gõ "v" (sau khi hết cooldown) ---
      await sleep(bot.CONFIG.totem.cooldownMs + 200)

      srv.byName('KingPuller').client.write('system_chat', {
        content: { type: 'string', value: '<MainPlayer> v' },
        isActionBar: false,
      })

      await waitFor(() => clicksOf(srv, 'KingPuller').length === 2, 3000, 'click từ chat "v"')
    }
  )
})

test('E2E: bị kick -> acc tự nối lại và puller khoá lại trapdoor', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      bot.CONFIG.autoReconnect = true

      await waitFor(() => armed(session), 8000, 'puller khoá trapdoor')

      const first = srv.byName('KingPuller')

      first.client.end('Test kick')

      await waitFor(() => srv.byName('KingPuller') !== first, 10000, 'bot nối lại')
      await waitFor(() => armed(session), 8000, 'puller khoá lại sau reconnect')

      srv.popTotem(REIN_ID)
      await waitFor(() => clicksOf(srv, 'KingPuller').length === 1, 3000, 'click sau reconnect')
    }
  )
})

test('E2E: bị kick vì server bảo trì -> bot dừng hẳn, KHÔNG tự nối lại', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      bot.CONFIG.autoReconnect = true

      await waitFor(() => srv.byName('KingPuller'), 8000, 'bot vào server')

      const first = srv.byName('KingPuller')

      first.client.end('Máy chủ bảo trì vào 4h30 hàng ngày, hãy quay lại vào 5h')

      await waitFor(() => session.state === 'stopped', 5000, 'bot chuyển sang trạng thái đã dừng')

      await sleep(1500) // đủ lâu để một lần nối lại (đặt 150ms) lẽ ra đã xảy ra

      assert.equal(srv.byName('KingPuller'), first, 'không có kết nối mới')
      assert.equal(session.reconnectTimer, null)
      assert.equal(session.bot, null)
    }
  )
})

test('E2E: không có trapdoor trong tầm -> không khoá, không click, không crash', async () => {
  await scenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async (srv, [session]) => {
      await waitFor(() => srv.byName('KingPuller'), 8000, 'bot vào server')
      await sleep(800)

      assert.equal(armed(session), false)

      srv.popTotem(REIN_ID)
      await sleep(500)

      assert.equal(clicksOf(srv, 'KingPuller').length, 0)
    },
    { withTrapdoor: false }
  )
})

// ===========================================================================
const eventsOf = (srv, name, types = ['command', 'window_click']) =>
  (srv.byName(name)?.events || [])
    .filter((e) => types.includes(e.type))
    .map((e) => (e.type === 'command' ? `cmd:${e.command}` : `click:${e.slot}`))

test('E2E: vào game -> /menu bấm ô 24 -> /afk bấm ngôi sao nether (ô 22), đúng thứ tự', async () => {
  await scenario(
    [{ username: 'AfkBot', password: 'afkpw123' }],
    async (srv) => {
      await waitFor(() => eventsOf(srv, 'AfkBot').includes('click:22'), 10000, 'bấm ngôi sao nether')

      assert.deepEqual(eventsOf(srv, 'AfkBot'), ['cmd:dn afkpw123', 'cmd:menu', 'click:24', 'cmd:afk', 'click:22'])
    },
    { enableMenuAndAfk: true }
  )
})

test('E2E: acc đặt "afk": false thì không gõ /afk', async () => {
  await scenario(
    [{ username: 'NoAfkBot', password: 'afkpw123', afk: false }],
    async (srv) => {
      await waitFor(() => eventsOf(srv, 'NoAfkBot').includes('click:24'), 10000, 'bấm menu')
      await sleep(1200)

      assert.deepEqual(eventsOf(srv, 'NoAfkBot'), ['cmd:dn afkpw123', 'cmd:menu', 'click:24'])
    },
    { enableMenuAndAfk: true }
  )
})

test('E2E: autoMenu tắt nhưng autoAfk bật -> vẫn gõ /afk sau khi vào', async () => {
  await scenario(
    [{ username: 'AfkOnly', password: 'afkpw123' }],
    async (srv) => {
      await waitFor(() => eventsOf(srv, 'AfkOnly').includes('click:22'), 10000, 'bấm ngôi sao nether')

      assert.deepEqual(eventsOf(srv, 'AfkOnly'), ['cmd:dn afkpw123', 'cmd:afk', 'click:22'])
    },
    { enableAfkOnly: true }
  )
})

// ===========================================================================
// DASHBOARD + bot thật
// ===========================================================================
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
        async waitFor(name, pred = () => true, ms = 6000) {
          const end = Date.now() + ms

          while (Date.now() < end) {
            const f = events.find((e) => e.name === name && pred(e.data))

            if (f) return f.data

            await sleep(20)
          }

          throw new Error(`Hết thời gian chờ sự kiện ${name}`)
        },
        // sự kiện MỚI nhất khớp điều kiện (dùng cho snap/map cập nhật liên tục)
        async waitLatest(name, pred, ms = 6000) {
          const end = Date.now() + ms

          while (Date.now() < end) {
            const f = [...events].reverse().find((e) => e.name === name && pred(e.data))

            if (f) return f.data

            await sleep(20)
          }

          throw new Error(`Hết thời gian chờ ${name} thoả điều kiện`)
        },
      })
    })

    r.on('error', reject)
  })
}

async function dashScenario(accounts, fn, serverOpts) {
  await scenario(
    accounts,
    async (srv, sessions) => {
      const d = bot.startDashboard()

      await waitFor(() => d.server.listening, 3000, 'dashboard lắng nghe')

      const port = d.server.address().port
      const post = async (body, acc = 0) => {
        const r = await fetch(`http://127.0.0.1:${port}/api/act`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Key': DKEY },
          body: JSON.stringify({ acc, ...body }),
        })

        return r.json()
      }

      await fn({ srv, sessions, port, post, sse: (acc = 0) => openSse(port, `acc=${acc}`, DKEY) })
    },
    serverOpts
  )
}

const cellOf = (map, dx, dz) => {
  const n = 2 * map.r + 1

  return Buffer.from(map.g, 'base64')[(dz + map.r) * n + dx + map.r]
}

test('E2E dashboard: xem được số liệu thật, bản đồ (thấy trapdoor + MainPlayer) và bot đang nhìn đúng trapdoor', async () => {
  await dashScenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async ({ srv, sessions, sse, port }) => {
      await waitFor(() => armed(sessions[0]), 8000, 'puller khoá trapdoor')

      assert.equal((await openSse(port, 'acc=0')).status, 401, 'không có key thì không xem được')
      assert.equal((await openSse(port, 'acc=0&key=' + DKEY)).status, 401, 'key trên URL không được chấp nhận')

      // /healthz (cho UptimeRobot/Render) không cần key và không lộ gì
      const hz = await fetch(`http://127.0.0.1:${port}/healthz`)

      assert.equal(hz.status, 200)
      assert.equal(await hz.text(), 'ok')

      const c = await sse()
      const init = await c.waitFor('init')

      assert.equal(init.snap.online, true)
      assert.equal(init.snap.health, 20)
      assert.equal(init.snap.food, 20)
      assert.ok(Math.abs(init.snap.pos.x - 0.5) < 0.1 && Math.abs(init.snap.pos.z - 0.5) < 0.1, JSON.stringify(init.snap.pos))
      assert.equal(init.accounts.length, 1)
      assert.equal(init.map.r, 10)

      // bản đồ thật từ chunk mineflayer đã nhận: trapdoor (2,65,0) màu 14, sàn đá (0,0) màu 4, MainPlayer ở (+6,+3)
      assert.equal(cellOf(init.map, 2, 0) & 31, 14, 'trapdoor phải nổi bật trên bản đồ')
      assert.equal(cellOf(init.map, 0, 0) & 31, 4, 'sàn đá')
      assert.ok(init.map.ents.some((e) => e[3] === 'MainPlayer' && Math.abs(e[0] - 6) < 0.2 && Math.abs(e[1] - 3) < 0.2), JSON.stringify(init.map.ents))
      assert.ok(init.map.ents.some((e) => e[3] === 'Stranger'))

      // puller đã ngắm sẵn -> snapshot phải báo bot ĐANG NHÌN vào trapdoor
      const snap = await c.waitLatest('snap', (s) => s.look && s.look.block && s.look.block.name === 'oak_trapdoor', 5000)

      assert.deepEqual([snap.look.block.x, snap.look.block.y, snap.look.block.z], [2, 65, 0])
      assert.equal(snap.puller.armed, true)
      assert.ok(snap.ents.some((e) => e.n === 'MainPlayer'))
      assert.ok(typeof snap.facing === 'string' && snap.facing.length > 0)

      c.close()
    }
  )
})

test('E2E dashboard: gửi chat/lệnh (có che mật khẩu), kéo pearl thủ công, bật/tắt totem', async () => {
  await dashScenario(
    [{ username: 'KingPuller', password: 'secretpw1', totemPuller: true }],
    async ({ srv, sessions, sse, post }) => {
      await waitFor(() => armed(sessions[0]), 8000, 'puller khoá trapdoor')
      await sleep(500)

      const c = await sse()

      await c.waitFor('init')

      assert.equal((await post({ action: 'chat', text: '/spawn' })).ok, true)
      assert.equal((await post({ action: 'chat', text: 'xin chào\r\nnhư thế' })).ok, true, 'xuống dòng bị thay bằng dấu cách')
      assert.deepEqual(await post({ action: 'chat', text: '   ' }), { ok: false, msg: 'Chưa nhập nội dung' })

      await waitFor(() => srv.byName('KingPuller').events.some((e) => e.type === 'command' && e.command === 'spawn'), 3000, 'server nhận /spawn')

      const log = await c.waitFor('log', (e) => /\/spawn/.test(e.text))

      assert.match(log.text, /Đã gửi chat\/lệnh từ dashboard: \/spawn/)

      // lệnh chứa mật khẩu: server vẫn nhận đủ, nhưng log/dashboard chỉ thấy ***
      await post({ action: 'chat', text: '/dn matkhauMoi99' })
      await waitFor(() => srv.byName('KingPuller').events.some((e) => e.type === 'command' && e.command === 'dn matkhauMoi99'), 3000, 'server nhận /dn')

      const masked = await c.waitFor('log', (e) => /dn \*\*\*/.test(e.text))

      assert.ok(!masked.text.includes('matkhauMoi99'))

      // kéo pearl thủ công từ dashboard
      const r = await post({ action: 'pull' })

      assert.equal(r.ok, true, JSON.stringify(r))
      assert.match(r.msg, /Đã kéo pearl \(\d+ms\)/)
      await waitFor(() => clicksOf(srv, 'KingPuller').length === 1, 3000, 'server nhận click trapdoor')

      const snap = await c.waitLatest('snap', (s) => /Đã kéo pearl/.test(s.activity), 4000)

      assert.match(snap.activity, /Đã kéo pearl/)

      // tắt totem -> MainPlayer nổ totem không kéo; bật lại -> kéo
      assert.equal((await post({ action: 'totem', on: false })).ok, true)
      srv.popTotem(REIN_ID)
      await sleep(400)
      assert.equal(clicksOf(srv, 'KingPuller').length, 1, 'đang tắt thì không kéo')

      assert.equal((await post({ action: 'totem', on: true })).ok, true)
      await sleep(bot.CONFIG.totem.cooldownMs + 100)
      srv.popTotem(REIN_ID)
      await waitFor(() => clicksOf(srv, 'KingPuller').length === 2, 3000, 'bật lại thì kéo')

      c.close()
    }
  )
})

test('E2E dashboard: điều khiển thủ công - đi tới, quay đầu, quay về điểm bấm trên bản đồ, tự dừng khi mất kết nối', async () => {
  await dashScenario(
    [{ username: 'Walker', password: 'walkpw123' }], // không phải puller để nó không tự ngắm lại
    async ({ srv, sessions, sse, post }) => {
      await waitFor(() => sessions[0].bot && sessions[0].bot.entity && srv.byName('Walker'), 8000, 'bot vào server')
      await sleep(600)

      const c = await sse()

      await c.waitFor('init')

      const posOf = () => srv.byName('Walker').events.filter((e) => e.type === 'pos').at(-1)
      const start = posOf()
      const z0 = start ? start.z : 0.5

      // Server đặt bot hướng yaw 0 = quay mặt về phía NAM. Giữ W ~0,8 giây (trang gửi lặp mỗi
      // 250ms) -> bot đi về phía Nam (z tăng)
      for (let i = 0; i < 4; i++) {
        const r = await post({ action: 'move', dir: 'forward', on: true })

        assert.equal(r.ok, true)
        await sleep(220)
      }

      const z1 = posOf().z

      assert.ok(z1 - z0 > 0.4, `bot phải đi về phía Nam: z ${z0} -> ${z1}`)

      // ngừng gửi (như đóng tab): bot tự dừng sau ~0,7s
      await sleep(1300)

      const zStop = posOf().z

      await sleep(500)
      assert.ok(Math.abs(posOf().z - zStop) < 0.05, 'bot phải tự dừng khi trang không gửi tiếp')
      assert.deepEqual(await post({ action: 'move', dir: 'bay', on: true }), { ok: false, msg: 'Phím không hợp lệ' })

      // quay trái 90 độ khi đang nhìn về Nam -> nhìn về Đông (F3 yaw 0 -> -90)
      const before = (await c.waitLatest('snap', () => true)).yaw

      assert.ok(Math.abs(before) < 5, `ban đầu phải hướng Nam: ${before}`)

      await post({ action: 'look', dyaw: 90, dpitch: 0 })

      const east = await c.waitLatest('snap', (s) => Math.abs(s.yaw + 90) < 3, 4000)

      assert.equal(east.facing, 'Đông')

      // bấm bản đồ phía Tây (dx=-5) -> bot quay về hướng Tây (F3 yaw = 90)
      await post({ action: 'face', dx: -5.5, dz: 0.5 })

      const west = await c.waitLatest('snap', (s) => Math.abs(s.yaw - 90) < 8, 4000)

      assert.equal(west.facing, 'Tây')

      // nhìn xuống 40 độ rồi giới hạn ở 90
      await post({ action: 'look', dyaw: 0, dpitch: -40 })
      assert.ok((await c.waitLatest('snap', (s) => s.pitch > 35, 4000)).pitch > 35)
      await post({ action: 'look', dyaw: 0, dpitch: -90 })
      assert.ok((await c.waitLatest('snap', (s) => s.pitch > 85, 4000)).pitch <= 90)

      c.close()
    }
  )
})

test('E2E dashboard: thấy GUI server mở, bấm ô, đóng; hotbar; kết nối lại bằng nút', async () => {
  await dashScenario(
    [{ username: 'GuiBot', password: 'guipw123' }],
    async ({ srv, sessions, sse, post }) => {
      await waitFor(() => sessions[0].bot && sessions[0].bot.entity && srv.byName('GuiBot'), 8000, 'bot vào server')
      await sleep(500)

      const c = await sse()
      const init = await c.waitFor('init')

      assert.equal(init.win.win, null)

      // /menu -> server mở GUI có la bàn ở ô 24
      assert.deepEqual(await post({ action: 'click', slot: 3 }), { ok: false, msg: 'Chưa mở giao diện nào' })
      await post({ action: 'chat', text: '/menu' })

      const w = await c.waitFor('win', (x) => x.win && x.win.items.some((it) => it[0] === 24))

      assert.equal(w.win.size, 27)
      assert.deepEqual(w.win.items.find((it) => it[0] === 24).slice(0, 3), [24, 'compass', 1])
      assert.ok(w.win.items.some((it) => it[1] === 'paper'))

      // bấm ô 24 (và shift-click)
      const r = await post({ action: 'click', slot: 24 })

      assert.equal(r.ok, true, JSON.stringify(r))
      await waitFor(() => srv.byName('GuiBot').events.some((e) => e.type === 'window_click' && e.slot === 24), 3000, 'server nhận click ô 24')
      assert.deepEqual(await post({ action: 'click', slot: 999 }), { ok: true, msg: 'Đã click ô 62' }, 'ô ngoài phạm vi bị chặn về ô cuối')

      // đóng giao diện
      assert.equal((await post({ action: 'closeWindow' })).ok, true)
      await c.waitFor('win', (x) => x.win === null, 4000)

      // chọn ô cầm trên thanh nhanh
      assert.equal((await post({ action: 'hotbar', slot: 5 })).ok, true)
      assert.equal((await c.waitLatest('snap', (s) => s.slot === 5, 4000)).slot, 5)

      // nút "Kết nối lại": server thấy acc vào lần thứ 2, bot online trở lại
      assert.equal(srv.clients.filter((x) => x.name === 'GuiBot').length, 1)
      assert.equal((await post({ action: 'reconnect' })).ok, true)
      await waitFor(() => srv.clients.filter((x) => x.name === 'GuiBot').length === 2, 12000, 'bot vào lại server')
      await waitFor(() => sessions[0].bot && sessions[0].bot.entity, 8000, 'bot online lại')
      assert.equal((await c.waitLatest('snap', (s) => s.online && s.state === 'online', 8000)).state, 'online')

      assert.deepEqual(await post({ action: 'nope' }), { ok: false, msg: 'Hành động không hợp lệ' })
      assert.deepEqual(await post({ action: 'chat', text: 'x' }, 5), { ok: false, msg: 'Không có acc đó' })

      c.close()
    }
  )
})
