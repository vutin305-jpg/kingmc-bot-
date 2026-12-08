const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { performance } = require('node:perf_hooks')
const { Vec3 } = require('vec3')

const bot = require('./bot.js')

bot.CONFIG.logToFile = false // test không ghi vào logs/chat.log
bot.CONFIG.totem.watchPlayers = ['MainPlayer']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

// ---------------------------------------------------------------------------
// Bot giả mô phỏng đúng những gì totem puller dùng của mineflayer:
//  - blockAt trả block có stateId; click vào trapdoor sẽ đổi stateId (như block_change của server)
//  - lookAt(point, force) đổi yaw/pitch giống công thức của mineflayer
//  - waitForTicks mất ~50ms như 1 physics tick
// ---------------------------------------------------------------------------
class FakeBot extends EventEmitter {
  constructor({ position = new Vec3(0.5, 64, 0.5), toggleOnClick = true } = {}) {
    super()
    this.entity = { position, eyeHeight: 1.62, yaw: 0, pitch: 0 }
    this.controlState = { sneak: false }
    this.entities = {}
    this._client = new EventEmitter()
    this.blocks = new Map()
    this.clicks = []
    this.looks = []
    this.toggleOnClick = toggleOnClick
    this.cursorBlock = null
  }

  setBlock(x, y, z, name, stateId = 100) {
    const block = { name, stateId, position: new Vec3(x, y, z) }

    this.blocks.set(key(block.position), block)

    return block
  }

  blockAt(pos) {
    return this.blocks.get(key(pos)) || null
  }

  findBlocks({ matching, maxDistance }) {
    const out = []

    for (const block of this.blocks.values()) {
      if (block.position.distanceTo(this.entity.position) <= maxDistance && matching(block)) {
        out.push(block.position.clone())
      }
    }

    return out
  }

  blockAtCursor() {
    return this.cursorBlock
  }

  async lookAt(point, force) {
    const delta = point.minus(this.entity.position.offset(0, this.entity.eyeHeight, 0))
    const yaw = Math.atan2(-delta.x, -delta.z)
    const pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z))

    // giống mineflayer: không đổi gì thì trả về ngay
    if (Math.abs(yaw - this.entity.yaw) < 1e-9 && Math.abs(pitch - this.entity.pitch) < 1e-9) return

    this.entity.yaw = yaw
    this.entity.pitch = pitch
    this.looks.push({ at: performance.now(), force })
  }

  async activateBlock(block) {
    this.clicks.push({
      at: performance.now(),
      name: block.name,
      pos: block.position.clone(),
      yaw: this.entity.yaw,
      pitch: this.entity.pitch,
    })

    if (this.toggleOnClick && /trapdoor/.test(block.name)) {
      const real = this.blockAt(block.position)

      setTimeout(() => {
        real.stateId += 1
      }, 5)
    }
  }

  setControlState(name, value) {
    this.controlState[name] = value
  }

  async waitForTicks() {
    await sleep(50)
  }
}

const baseCfg = () => ({
  ...bot.CONFIG.totem,
  reach: 4.5,
  cooldownMs: 300,
  verifyMs: 200,
  retries: 1,
  reaimIntervalMs: 20,
  aimSettleMs: 60,
  dedupeMs: 0,
})

// puller đã ngắm sẵn và "ổn định" (đã qua aimSettleMs)
async function armedPuller(fake, extra = {}) {
  const logs = []
  const cfg = { ...baseCfg(), ...(extra.cfg || {}) }
  const puller = bot.createTotemPuller({
    bot: fake,
    cfg,
    trapdoor: extra.trapdoor || { x: 2, y: 64, z: 0 },
    log: (m) => logs.push(m),
  })

  assert.equal(puller.tryArm(), true, `phải khoá được trapdoor. logs=${logs.join(' | ')}`)
  await puller.aim()
  await sleep(cfg.aimSettleMs + 10)

  return { puller, logs, cfg }
}

// ===========================================================================
// ACCOUNTS
// ===========================================================================
test('accounts: 3 acc hợp lệ, giá trị mặc định đúng', () => {
  const { accounts, errors, warnings } = bot.normalizeAccounts([
    { username: 'AccOne', password: 'p1' },
    { username: 'Acc_Two', password: 'p2', totemPuller: true },
    { username: 'Acc3', password: 'p3', totemPuller: true, trapdoor: { x: 10.9, y: 64, z: -3 } },
  ])

  assert.equal(accounts.length, 3)
  assert.deepEqual(errors, [])
  assert.deepEqual(warnings, [])
  assert.equal(accounts[0].totemPuller, false)
  assert.equal(accounts[0].trapdoor, 'auto')
  assert.equal(accounts[1].totemPuller, true)
  assert.deepEqual(accounts[2].trapdoor, { x: 10, y: 64, z: -3 }) // làm tròn xuống (floor)
})

test('accounts: tối đa 3 - acc thứ 4 bị bỏ kèm cảnh báo', () => {
  const { accounts, warnings } = bot.normalizeAccounts(
    ['A1x', 'B2x', 'C3x', 'D4x', 'E5x'].map((username) => ({ username, password: 'secret1' }))
  )

  assert.deepEqual(accounts.map((a) => a.username), ['A1x', 'B2x', 'C3x'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /D4x, E5x/)
})

test('accounts: tên sai / trùng (không phân biệt hoa thường) / thiếu mật khẩu', () => {
  const { accounts, errors, warnings } = bot.normalizeAccounts([
    { username: 'ok_name', password: 'x' },
    { username: 'OK_NAME', password: 'y' }, // trùng
    { username: 'a', password: 'z' }, // quá ngắn
    { username: 'co dau cach', password: 'z' },
    { username: 'NoPass' }, // hợp lệ nhưng không có mật khẩu
    null,
  ])

  assert.deepEqual(accounts.map((a) => a.username), ['ok_name', 'NoPass'])
  assert.equal(errors.length, 4)
  assert.match(errors.join('\n'), /trùng tên/)
  assert.match(warnings.join('\n'), /NoPass.*không có mật khẩu/)
})

test('accounts: trapdoor sai -> tắt puller của acc đó (không đoán bừa)', () => {
  const { accounts, errors } = bot.normalizeAccounts([
    { username: 'Puller1', password: 'p', totemPuller: true, trapdoor: { x: 'abc', y: 1, z: 2 } },
    { username: 'Puller2', password: 'p', totemPuller: true, trapdoor: true },
  ])

  assert.equal(accounts.length, 2)
  assert.equal(accounts[0].totemPuller, false)
  assert.equal(accounts[1].totemPuller, false)
  assert.equal(errors.length, 2)
})

test('accounts: nhận {"accounts":[...]}, "look", [x,y,z]; từ chối thứ khác', () => {
  const wrapped = bot.normalizeAccounts({ accounts: [{ username: 'WrapAcc', password: 'p', trapdoor: 'look' }] })

  assert.equal(wrapped.accounts[0].trapdoor, 'look')
  assert.deepEqual(bot.normalizeTrapdoor([1, 2, 3]).value, { x: 1, y: 2, z: 3 })
  assert.ok(bot.normalizeAccounts('oops').errors.length > 0)
  assert.ok(bot.normalizeAccounts({}).errors.length > 0)
})

test('accounts: loadAccountsFile - thiếu file / JSON hỏng / file tốt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kingmc-'))
  const file = path.join(dir, 'accounts.json')

  assert.equal(bot.loadAccountsFile(file).missing, true)

  fs.writeFileSync(file, '{ not json')
  assert.match(bot.loadAccountsFile(file).errors[0], /Không đọc được/)

  fs.writeFileSync(file, JSON.stringify({ accounts: [{ username: 'FileAcc', password: 'pw12' }] }))
  assert.equal(bot.loadAccountsFile(file).accounts[0].username, 'FileAcc')

  fs.rmSync(dir, { recursive: true })
})

test('mật khẩu bị che trong log và khi echo lệnh', () => {
  bot.secrets.add('hunter2pass')

  assert.equal(bot.redact('Sent /dn hunter2pass ok'), 'Sent /dn *** ok')
  assert.equal(bot.maskCommand('/dn hunter2pass'), '/dn ***')
  assert.equal(bot.maskCommand('/login abc def'), '/login ***')
  assert.equal(bot.maskCommand('/spawn'), '/spawn') // lệnh thường giữ nguyên
  assert.equal(bot.maskCommand('xin chào /dn'), 'xin chào /dn') // chat thường giữ nguyên

  bot.secrets.delete('hunter2pass')
})

// ===========================================================================
// WATCH LIST / CHAT TRIGGER
// ===========================================================================
test('chỉ MainPlayer (không phân biệt hoa thường) được theo dõi', () => {
  assert.equal(bot.isWatchedPlayer('MainPlayer'), true)
  assert.equal(bot.isWatchedPlayer('mainplayer'), true)
  assert.equal(bot.isWatchedPlayer('MAINPLAYER'), true)
  assert.equal(bot.isWatchedPlayer('SomeoneElse'), false)
  assert.equal(bot.isWatchedPlayer(''), false)
  assert.equal(bot.isWatchedPlayer(undefined), false)
})

test('chat trigger: đúng chữ "v" (bỏ khoảng trắng, không phân biệt hoa thường)', () => {
  assert.equal(bot.isChatTrigger('v'), true)
  assert.equal(bot.isChatTrigger('  V '), true)
  assert.equal(bot.isChatTrigger('vv'), false)
  assert.equal(bot.isChatTrigger('very'), false)
  assert.equal(bot.isChatTrigger(undefined), false)
})

test('iron_trapdoor không phải trapdoor mở bằng tay', () => {
  assert.equal(bot.isPullableTrapdoorName('oak_trapdoor'), true)
  assert.equal(bot.isPullableTrapdoorName('copper_trapdoor'), true)
  assert.equal(bot.isPullableTrapdoorName('iron_trapdoor'), false)
  assert.equal(bot.isPullableTrapdoorName('stone'), false)
})

// ===========================================================================
// TOTEM PULLER
// ===========================================================================
test('puller: đã ngắm sẵn -> click 1 lần ngay lập tức và xác nhận trapdoor đổi trạng thái', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake)
  const t0 = performance.now()
  const result = await puller.pull('mod', t0)

  assert.equal(result.ok, true)
  assert.equal(fake.clicks.length, 1)
  assert.deepEqual(fake.clicks[0].pos, new Vec3(2, 64, 0))
  // Đường nhanh: không xoay đầu, không chờ tick -> click trong vài ms kể từ lúc có tín hiệu
  const latency = fake.clicks[0].at - t0

  assert.ok(latency < 20, `click phải gần như tức thì, thực tế ${latency.toFixed(2)}ms`)
})

test('puller: bot đang nhìn lệch -> ngắm lại, chờ rotation tới server rồi mới click', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller, logs } = await armedPuller(fake)

  fake.entity.yaw += 1.2 // bị xoay lệch (vd. server ép nhìn hướng khác)
  fake.looks.length = 0

  const result = await puller.pull('packet')

  assert.equal(result.ok, true)
  assert.equal(fake.looks.length, 1, 'phải ngắm lại đúng 1 lần')
  assert.equal(fake.looks[0].force, true)
  assert.ok(fake.clicks[0].at - fake.looks[0].at >= 40, 'click phải đến sau ≥1 tick kể từ lúc ngắm lại')
  assert.ok(Math.abs(fake.clicks[0].yaw - fake.entity.yaw) < 1e-9)
  assert.match(logs.join('\n'), /phải ngắm lại/)
})

test('puller: cooldown chặn click thứ 2 (trapdoor là công tắc); lệnh manual thì bỏ qua cooldown', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake)

  assert.equal((await puller.pull('mod')).ok, true)
  assert.deepEqual(await puller.pull('mod'), { ok: false, reason: 'cooldown' })
  assert.deepEqual(await puller.pull('packet'), { ok: false, reason: 'cooldown' })
  assert.equal(fake.clicks.length, 1)

  assert.equal((await puller.pull('manual')).ok, true)
  assert.equal(fake.clicks.length, 2)

  await sleep(320) // hết cooldown (300ms)
  assert.equal((await puller.pull('mod')).ok, true)
  assert.equal(fake.clicks.length, 3)
})

test('puller: 2 nguồn báo cùng lúc -> chỉ click đúng 1 lần', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake)
  const [a, b, c] = await Promise.all([puller.pull('mod'), puller.pull('packet'), puller.pull('chat')])

  assert.equal(fake.clicks.length, 1)
  assert.deepEqual([a.ok, b.ok, c.ok].filter(Boolean).length, 1)
  assert.deepEqual(
    [a, b, c].filter((r) => !r.ok).map((r) => r.reason).sort(),
    ['busy', 'busy']
  )
})

test('puller: trapdoor không đổi trạng thái -> thử lại đúng số lần rồi báo unconfirmed', async () => {
  const fake = new FakeBot({ toggleOnClick: false })

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller, logs } = await armedPuller(fake, { cfg: { verifyMs: 60, retries: 1 } })
  const result = await puller.pull('mod')

  assert.deepEqual(result, { ok: false, reason: 'unconfirmed' })
  assert.equal(fake.clicks.length, 2) // 1 + retries
  assert.match(logs.join('\n'), /KHÔNG xác nhận/)
})

test('puller: retries=0 thì không click lại', async () => {
  const fake = new FakeBot({ toggleOnClick: false })

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake, { cfg: { verifyMs: 40, retries: 0 } })

  await puller.pull('mod')
  assert.equal(fake.clicks.length, 1)
})

test('puller: tự nhả sneak trước khi click', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake)

  fake.controlState.sneak = true
  await puller.pull('mod')
  assert.equal(fake.controlState.sneak, false)
})

test('puller auto: đúng 1 trapdoor trong tầm -> khoá; bỏ qua iron_trapdoor và trapdoor quá xa', async () => {
  const fake = new FakeBot()
  const logs = []

  fake.setBlock(2, 64, 0, 'spruce_trapdoor')
  fake.setBlock(0, 64, 2, 'iron_trapdoor') // không mở bằng tay được
  fake.setBlock(20, 64, 0, 'oak_trapdoor') // quá xa

  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'auto', log: (m) => logs.push(m) })

  assert.equal(puller.tryArm(), true)
  assert.deepEqual(puller.status().target, { x: 2, y: 64, z: 0 })
})

test('puller auto: nhiều trapdoor -> KHÔNG đoán bừa, không click, báo lý do', async () => {
  const fake = new FakeBot()
  const logs = []

  fake.setBlock(2, 64, 0, 'oak_trapdoor')
  fake.setBlock(-2, 64, 0, 'oak_trapdoor')

  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'auto', log: (m) => logs.push(m) })

  assert.equal(puller.tryArm(), false)
  assert.deepEqual(await puller.pull('mod'), { ok: false, reason: 'not-armed' })
  assert.equal(fake.clicks.length, 0)
  assert.match(logs.join('\n'), /2 trapdoor.*không đoán bừa/)
})

test('puller auto: không có trapdoor nào -> không click', async () => {
  const fake = new FakeBot()
  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'auto' })

  assert.deepEqual(await puller.pull('mod'), { ok: false, reason: 'not-armed' })
  assert.equal(fake.clicks.length, 0)
})

test('puller toạ độ: khối đó không phải trapdoor / chunk chưa tải / quá xa -> không khoá', async () => {
  const fake = new FakeBot()
  const logs = []
  const make = (trapdoor) =>
    bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor, log: (m) => logs.push(m) })

  fake.setBlock(2, 64, 0, 'stone')
  assert.equal(make({ x: 2, y: 64, z: 0 }).tryArm(), false)
  assert.match(logs.at(-1), /"stone"/)

  assert.equal(make({ x: 9, y: 64, z: 9 }).tryArm(), false) // chưa có block ở đó
  assert.match(logs.at(-1), /chunk chưa tải/)

  fake.setBlock(30, 64, 0, 'oak_trapdoor')
  assert.equal(make({ x: 30, y: 64, z: 0 }).tryArm(), false)
  assert.match(logs.at(-1), /quá tầm/)

  fake.setBlock(0, 64, 3, 'iron_trapdoor')
  assert.equal(make({ x: 0, y: 64, z: 3 }).tryArm(), false)
})

test('puller look: khoá block đang nằm dưới tâm ngắm', async () => {
  const fake = new FakeBot()
  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'look' })

  fake.cursorBlock = fake.setBlock(0, 64, 3, 'oak_trapdoor')
  assert.equal(puller.tryArm(), true)
  assert.deepEqual(puller.status().target, { x: 0, y: 64, z: 3 })

  const other = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'look' })

  fake.cursorBlock = fake.setBlock(1, 60, 1, 'dirt')
  assert.equal(other.tryArm(), false)
})

test('puller: bật/tắt, và trapdoor bị phá giữa chừng thì không click bậy', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const { puller } = await armedPuller(fake)

  puller.setEnabled(false)
  assert.deepEqual(await puller.pull('mod'), { ok: false, reason: 'disabled' })
  puller.setEnabled(true)

  fake.blocks.delete(key(new Vec3(2, 64, 0))) // trapdoor bị phá
  assert.deepEqual(await puller.pull('mod'), { ok: false, reason: 'target-gone' })
  assert.equal(fake.clicks.length, 0)
})

test('puller: start() giữ ngắm định kỳ - lệch thì tự ngắm lại', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: { x: 2, y: 64, z: 0 } })

  puller.start()
  await sleep(60)

  const aimed = { yaw: fake.entity.yaw, pitch: fake.entity.pitch }

  fake.entity.yaw += 0.8 // bị xoay lệch
  await sleep(80) // reaimIntervalMs = 20ms
  puller.stop()

  assert.ok(Math.abs(fake.entity.yaw - aimed.yaw) < 1e-9)
  assert.ok(Math.abs(fake.entity.pitch - aimed.pitch) < 1e-9)
})

test('puller: setTarget đổi sang trapdoor khác', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')
  fake.setBlock(-2, 64, 0, 'oak_trapdoor')

  const puller = bot.createTotemPuller({ bot: fake, cfg: baseCfg(), trapdoor: 'auto' })

  assert.equal(puller.tryArm(), false) // 2 cái -> mơ hồ
  assert.equal(puller.setTarget({ x: -2, y: 64, z: 0 }), true)
  assert.deepEqual(puller.status().target, { x: -2, y: 64, z: 0 })
})

// ===========================================================================
// DISPATCH (MainPlayer nổ totem -> các puller)
// ===========================================================================
function fakeSession(name, fake, withPuller = true) {
  const logs = []
  const session = { name, log: (m) => logs.push(m), puller: null, logs }

  if (withPuller) {
    session.puller = bot.createTotemPuller({
      bot: fake,
      cfg: baseCfg(),
      trapdoor: { x: 2, y: 64, z: 0 },
      log: (m) => logs.push(m),
    })
  }

  return session
}

test('dispatch: MainPlayer nổ totem -> mọi puller kéo, acc không bật puller thì bỏ qua', async () => {
  const f1 = new FakeBot()
  const f2 = new FakeBot()
  const f3 = new FakeBot()

  for (const f of [f1, f2, f3]) f.setBlock(2, 64, 0, 'oak_trapdoor')

  const s1 = fakeSession('A', f1)
  const s2 = fakeSession('B', f2)
  const s3 = fakeSession('C', f3, false)

  await s1.puller.tryArm() && (await s1.puller.aim())
  await s2.puller.tryArm() && (await s2.puller.aim())
  await sleep(80)

  const jobs = bot.dispatchTotemPop('MainPlayer', 'mod', { list: [s1, s2, s3], cfg: baseCfg() })

  assert.equal(jobs.length, 2)

  const results = await Promise.all(jobs)

  assert.deepEqual(results.map((r) => r.ok), [true, true])
  assert.equal(f1.clicks.length, 1)
  assert.equal(f2.clicks.length, 1)
  assert.equal(f3.clicks.length, 0)
})

test('dispatch: totem của người KHÁC không kích hoạt (khác MinecraftBot cũ)', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const session = fakeSession('A', fake)

  const jobs = bot.dispatchTotemPop('Enemy123', 'mod', { list: [session], cfg: baseCfg() })

  assert.deepEqual(jobs, [])
  assert.equal(fake.clicks.length, 0)
})

test('dispatch: tắt totem.enabled thì không làm gì', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const jobs = bot.dispatchTotemPop('MainPlayer', 'mod', {
    list: [fakeSession('A', fake)],
    cfg: { ...baseCfg(), enabled: false },
  })

  assert.deepEqual(jobs, [])
})

test('dispatch: cùng 1 lần nổ báo nhiều lần trong dedupeMs chỉ tính 1', async () => {
  const fake = new FakeBot()

  fake.setBlock(2, 64, 0, 'oak_trapdoor')

  const session = fakeSession('A', fake)
  const cfg = { ...baseCfg(), dedupeMs: 250 }
  let clock = 1_000_000
  const now = () => clock

  assert.equal(bot.dispatchTotemPop('MainPlayerDedupe', 'x', { list: [session], cfg, now }).length, 0) // không phải MainPlayer
  cfg.watchPlayers = ['MainPlayerDedupe']

  assert.equal(bot.dispatchTotemPop('MainPlayerDedupe', 'mod', { list: [session], cfg, now }).length, 1)
  clock += 100
  assert.equal(bot.dispatchTotemPop('MainPlayerDedupe', 'packet', { list: [session], cfg, now }).length, 0)
  clock += 200 // đã qua 250ms
  assert.equal(bot.dispatchTotemPop('MainPlayerDedupe', 'mod', { list: [session], cfg, now }).length, 1)
})

test('dispatch: không kéo được thì báo lý do cho người dùng', async () => {
  const fake = new FakeBot() // không có trapdoor nào
  const session = fakeSession('A', fake)
  const [job] = bot.dispatchTotemPop('MainPlayer', 'mod', { list: [session], cfg: { ...baseCfg(), dedupeMs: 0 } })

  assert.equal((await job).reason, 'not-armed')
  assert.match(session.logs.join('\n'), /KHÔNG kéo được: chưa khoá được trapdoor/)
})

// ===========================================================================
// GÓI TIN entity_status 35 (nguồn "packet")
// ===========================================================================
test('entity_status: chỉ status 35 của người chơi mới được chuyển đi', () => {
  const fake = new FakeBot()
  const calls = []
  const dispatch = (name, source) => calls.push([name, source])

  fake.entities[7] = { type: 'player', username: 'MainPlayer' }
  fake.entities[8] = { type: 'mob', username: undefined }

  assert.equal(bot.handleEntityStatus(fake, { entityId: 7, entityStatus: 35 }, dispatch), true)
  assert.equal(bot.handleEntityStatus(fake, { entityId: 7, entityStatus: 2 }, dispatch), false) // bị đánh
  assert.equal(bot.handleEntityStatus(fake, { entityId: 8, entityStatus: 35 }, dispatch), false) // mob
  assert.equal(bot.handleEntityStatus(fake, { entityId: 99, entityStatus: 35 }, dispatch), false) // entity chưa biết
  assert.equal(bot.handleEntityStatus(fake, null, dispatch), false)
  assert.deepEqual(calls, [['MainPlayer', 'packet']])
})

// ===========================================================================
// SIGNAL SERVER (HTTP thật trên cổng ngẫu nhiên)
// ===========================================================================
function request(port, { method = 'POST', url = '/totem-pop', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })

    req.on('error', (err) => resolve(err.code || err.message))
    req.end(body)
  })
}

async function withSignalServer(fn, opts = {}) {
  const pops = []
  const server = bot.createSignalServer({ onPop: (p, s) => pops.push([p, s]), ...opts })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

  try {
    await fn(server.address().port, pops)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

test('signal: đúng định dạng mod gửi -> 204 và báo MainPlayer nổ totem', async () => {
  await withSignalServer(async (port, pops) => {
    const status = await request(port, {
      headers: JSON_HEADERS,
      body: JSON.stringify({ type: 'totem_pop', player: 'MainPlayer' }),
    })

    assert.equal(status, 204)
    assert.deepEqual(pops, [['MainPlayer', 'mod']])
  })
})

test('signal: content-type khác application/json bị 415 (chặn web lạ gọi vào localhost)', async () => {
  await withSignalServer(async (port, pops) => {
    const status = await request(port, {
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ type: 'totem_pop', player: 'MainPlayer' }),
    })

    assert.equal(status, 415)
    assert.deepEqual(pops, [])
  })
})

test('signal: JSON hỏng 400; sai đường dẫn/phương thức 404; kiểu khác bị bỏ qua', async () => {
  await withSignalServer(async (port, pops) => {
    assert.equal(await request(port, { headers: JSON_HEADERS, body: '{oops' }), 400)
    assert.equal(await request(port, { url: '/other', headers: JSON_HEADERS, body: '{}' }), 404)
    assert.equal(await request(port, { method: 'GET' }), 404)
    assert.equal(
      await request(port, { headers: JSON_HEADERS, body: JSON.stringify({ type: 'hello', player: 'MainPlayer' }) }),
      204
    )
    assert.equal(
      await request(port, { headers: JSON_HEADERS, body: JSON.stringify({ type: 'totem_pop', player: 123 }) }),
      204
    )
    assert.deepEqual(pops, [])
  })
})

test('signal: body quá lớn bị từ chối, không báo totem', async () => {
  await withSignalServer(
    async (port, pops) => {
      const status = await request(port, {
        headers: JSON_HEADERS,
        body: JSON.stringify({ type: 'totem_pop', player: 'MainPlayer', pad: 'x'.repeat(5000) }),
      })

      assert.ok(status === 413 || status === 'ECONNRESET' || status === 'EPIPE', `status=${status}`)
      assert.deepEqual(pops, [])
    },
    { maxBodyBytes: 1024 }
  )
})

// ===========================================================================
// CONSOLE
// ===========================================================================
test('console: @target, use và resolveSessions', () => {
  const list = [{ name: 'AccOne', index: 0 }, { name: 'AccTwo', index: 1 }, { name: 'AccThree', index: 2 }]

  assert.deepEqual(bot.parseConsoleTarget('hello world'), { target: null, text: 'hello world' })
  assert.deepEqual(bot.parseConsoleTarget('@2 /spawn'), { target: '2', text: '/spawn' })
  assert.deepEqual(bot.parseConsoleTarget('@all say hi there'), { target: 'all', text: 'say hi there' })

  assert.deepEqual(bot.resolveSessions(null, list, 1).map((s) => s.name), ['AccTwo'])
  assert.deepEqual(bot.resolveSessions('all', list, 0).map((s) => s.name), ['AccOne', 'AccTwo', 'AccThree'])
  assert.deepEqual(bot.resolveSessions('3', list, 0).map((s) => s.name), ['AccThree'])
  assert.deepEqual(bot.resolveSessions('acctwo', list, 0).map((s) => s.name), ['AccTwo'])
  assert.deepEqual(bot.resolveSessions('9', list, 0), [])
  assert.deepEqual(bot.resolveSessions('nobody', list, 0), [])
})

// ===========================================================================
// AUTO AFK (/afk -> bấm ngôi sao nether)
// ===========================================================================
const afkWindow = (items = {}, { inventoryStart = 27, size = 63 } = {}) => {
  const slots = new Array(size).fill(null)

  for (const [slot, name] of Object.entries(items)) slots[slot] = { slot: Number(slot), name }

  return { slots, inventoryStart, title: 'CHỌN KHU AFK' }
}

const afkCfg = () => ({ ...bot.CONFIG.autoAfk, windowOpenTimeoutMs: 150, afterOpenDelayMs: 5, retries: 2, retryDelayMs: 5 })

test('afk: tìm ngôi sao theo TÊN item, ở bất kỳ ô nào của phần chest', () => {
  const cfg = afkCfg()
  const win = afkWindow({ 0: 'filled_map', 14: 'filled_map', 22: 'nether_star' })

  assert.deepEqual(bot.findAfkSlot(win, cfg), { slot: 22, via: 'item' })
  assert.deepEqual(bot.findAfkSlot(afkWindow({ 13: 'nether_star', 22: 'filled_map' }), cfg), { slot: 13, via: 'item' })
})

test('afk: không thấy theo tên -> dùng ô dự phòng 22 nhưng CHỈ khi ô đó có item', () => {
  const cfg = afkCfg()

  assert.deepEqual(bot.findAfkSlot(afkWindow({ 22: 'diamond' }), cfg), { slot: 22, via: 'fallback' })
  assert.equal(bot.findAfkSlot(afkWindow({ 0: 'filled_map' }), cfg), null) // ô 22 trống: không bấm bừa
})

test('afk: ngôi sao nằm trong túi đồ của bot (ngoài phần chest) thì không tính', () => {
  assert.equal(bot.findAfkSlot(afkWindow({ 40: 'nether_star' }), afkCfg()), null)
})

function afkBot(windowFactory) {
  const fake = new EventEmitter()

  fake.sent = []
  fake.clicks = []
  fake.chat = (text) => {
    fake.sent.push(text)

    const win = windowFactory(fake.sent.length)

    if (win) setImmediate(() => fake.emit('windowOpen', win))
  }
  fake.clickWindow = async (slot, mouse, mode) => fake.clicks.push([slot, mouse, mode])

  return fake
}

test('afk: gõ /afk rồi bấm đúng ô ngôi sao', async () => {
  const fake = afkBot(() => afkWindow({ 0: 'filled_map', 22: 'nether_star' }))
  const ok = await bot.runAfkSelect(fake, afkCfg(), () => true, () => {})

  assert.equal(ok, true)
  assert.deepEqual(fake.sent, ['/afk'])
  assert.deepEqual(fake.clicks, [[22, 0, 0]])
})

test('afk: GUI không mở ở lần 1 -> thử lại và bấm ở lần 2', async () => {
  const fake = afkBot((n) => (n === 1 ? null : afkWindow({ 22: 'nether_star' })))
  const ok = await bot.runAfkSelect(fake, afkCfg(), () => true, () => {})

  assert.equal(ok, true)
  assert.deepEqual(fake.sent, ['/afk', '/afk'])
  assert.deepEqual(fake.clicks, [[22, 0, 0]])
})

test('afk: GUI không có ngôi sao và ô dự phòng trống -> bỏ cuộc, không bấm gì, liệt kê item để chẩn đoán', async () => {
  const logs = []
  const fake = afkBot(() => afkWindow({ 0: 'filled_map', 1: 'filled_map' }))
  const ok = await bot.runAfkSelect(fake, afkCfg(), () => true, (m) => logs.push(m))

  assert.equal(ok, false)
  assert.deepEqual(fake.clicks, [])
  assert.equal(fake.sent.length, 2) // retries
  assert.match(logs.join('\n'), /không thấy "nether_star".*0:filled_map/)
  assert.match(logs.join('\n'), /Gave up/)
})

test('afk: bot đã ngắt kết nối giữa chừng thì không bấm', async () => {
  let alive = true
  const fake = afkBot(() => {
    alive = false

    return afkWindow({ 22: 'nether_star' })
  })

  assert.equal(await bot.runAfkSelect(fake, afkCfg(), () => alive, () => {}), false)
  assert.deepEqual(fake.clicks, [])
})

test('accounts: afk mặc định bật, "afk": false thì tắt riêng acc đó', () => {
  const { accounts } = bot.normalizeAccounts([
    { username: 'AfkOn1', password: 'x' },
    { username: 'AfkOff', password: 'x', afk: false },
  ])

  assert.equal(accounts[0].afk, true)
  assert.equal(accounts[1].afk, false)
})

// ===========================================================================
// HÌNH HỌC CLICK (trapdoor đóng chỉ dày 3/16)
// ===========================================================================
const closedTrapdoor = () => ({ name: 'oak_trapdoor', position: new Vec3(2, 65, 0), shapes: [[0, 0, 0, 1, 0.1875, 1]] })
const openTrapdoorNorth = () => ({ name: 'oak_trapdoor', position: new Vec3(2, 65, 0), shapes: [[0, 0, 0.8125, 1, 1, 1]] })

test('hình học: ngắm tâm HÌNH DẠNG thật, không phải tâm cả khối', () => {
  assert.deepEqual(bot.shapeBounds(closedTrapdoor()), [0, 0, 0, 1, 0.1875, 1])
  assert.deepEqual(bot.shapeBounds({ position: new Vec3(0, 0, 0) }), [0, 0, 0, 1, 1, 1], 'không có shapes -> cả khối')
  assert.deepEqual(bot.shapeBounds({ shapes: [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0, 0.5, 1, 1]] }), [0, 0, 0, 1, 1, 1], 'gộp nhiều hình')
  assert.deepEqual(bot.aimPointOf(closedTrapdoor()).toArray(), [2.5, 65.09375, 0.5])
})

test('hình học: mắt ở trên -> chạm MẶT TRÊN; điểm chạm nằm trong tấm gỗ', () => {
  const g = bot.clickGeometry(new Vec3(0.5, 66.62, 0.5), closedTrapdoor())

  assert.deepEqual(g.face.toArray(), [0, 1, 0])
  assert.ok(g.cursor.y > 0.18 && g.cursor.y <= 0.1875, `cursorY=${g.cursor.y}`)
  assert.ok(g.cursor.x >= 0 && g.cursor.x <= 1 && g.cursor.z >= 0 && g.cursor.z <= 1)
})

test('hình học: trapdoor mở (tấm đứng) nhìn từ phía Nam -> chạm mặt phía Nam (+Z); từ phía Bắc -> mặt -Z', () => {
  const south = bot.clickGeometry(new Vec3(2.5, 66.3, 3), openTrapdoorNorth())
  const north = bot.clickGeometry(new Vec3(2.5, 65.5, -3), openTrapdoorNorth())

  assert.deepEqual(south.face.toArray(), [0, 0, 1])
  assert.ok(Math.abs(south.cursor.z - 1) < 1e-9, 'điểm chạm nằm trên mặt z=1 của tấm')
  assert.deepEqual(north.face.toArray(), [0, 0, -1])
  assert.ok(Math.abs(north.cursor.z - 0.8125) < 1e-9, 'từ phía Bắc chạm mặt z=0.8125 của tấm')
})

test('hình học: mắt nằm trong khối không gây lỗi (NaN)', () => {
  const g = bot.clickGeometry(new Vec3(2.5, 65.05, 0.5), closedTrapdoor())

  assert.ok([g.cursor.x, g.cursor.y, g.cursor.z].every(Number.isFinite))
})

test('rightClick: gửi đúng gói block_place (mặt, điểm chạm) và không tự quay đầu', async () => {
  const sent = []
  let swung = 0
  const fake = {
    supportFeature: (f) => f === 'blockPlaceHasInsideBlock',
    _client: { write: (name, packet) => sent.push([name, packet]) },
    swingArm: () => swung++,
    activateBlock: async () => {
      throw new Error('không được gọi bot.activateBlock (nó tự quay đầu)')
    },
  }
  const block = closedTrapdoor()

  await bot.rightClick(fake, block, new Vec3(0, 1, 0), new Vec3(0.25, 0.1875, 0.75))

  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'block_place')
  assert.deepEqual(sent[0][1], {
    location: block.position,
    direction: 1,
    hand: 0,
    cursorX: 0.25,
    cursorY: 0.1875,
    cursorZ: 0.75,
    insideBlock: false,
    sequence: 0,
    worldBorderHit: false,
  })
  assert.equal(swung, 1)

  // mặt khác: -Z = 2, +X = 5
  await bot.rightClick(fake, block, new Vec3(0, 0, -1), new Vec3(0.5, 0.5, 0.5))
  await bot.rightClick(fake, block, new Vec3(1, 0, 0), new Vec3(0.5, 0.5, 0.5))
  assert.deepEqual(sent.slice(1).map((x) => x[1].direction), [2, 5])
})

test('rightClick: giao thức cũ không có block_place kiểu mới thì dùng bot.activateBlock', async () => {
  const calls = []
  const fake = { supportFeature: () => false, activateBlock: async (...a) => calls.push(a) }
  const block = closedTrapdoor()

  await bot.rightClick(fake, block, new Vec3(0, 1, 0), new Vec3(0.5, 0.1, 0.5))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], block)
})

test('puller với block có hình dạng thật: ngắm vào tâm tấm gỗ và gửi mặt trên + điểm chạm trong tấm', async () => {
  const fake = new FakeBot()
  const block = fake.setBlock(2, 64, 0, 'oak_trapdoor')

  block.shapes = [[0, 0, 0, 1, 0.1875, 1]]

  const { puller } = await armedPuller(fake)

  await puller.pull('mod')

  assert.equal(fake.clicks.length, 1)
  // FakeBot.activateBlock nhận (block, face, cursor) khi không có gói block_place kiểu mới
  // mắt (y=65.62) nhìn xuống tâm tấm gỗ (y=64.09375) cách 2 block; tâm cả khối (64.5) sẽ cho góc khác hẳn
  const wantPitch = Math.atan2(64.09375 - 65.62, 2)

  assert.ok(Math.abs(fake.entity.pitch - wantPitch) < 0.01, `pitch ${fake.entity.pitch} vs ${wantPitch}`)
  assert.ok(Math.abs(fake.entity.pitch - Math.atan2(64.5 - 65.62, 2)) > 0.1, 'không được ngắm tâm cả khối')
})

// ===========================================================================
// CHẠY TRÊN CLOUD (Render): biến môi trường
// ===========================================================================
function withConfigRestored(fn) {
  const C = bot.CONFIG
  const saved = JSON.parse(JSON.stringify({ d: C.dashboard, host: C.host, port: C.port, version: C.version, vd: C.viewDistance, cloud: C.cloud, log: C.logToFile, sig: C.totem.signal.enabled }))

  try {
    return fn()
  } finally {
    Object.assign(C.dashboard, saved.d)
    Object.assign(C, { host: saved.host, port: saved.port, version: saved.version, viewDistance: saved.vd, cloud: saved.cloud, logToFile: saved.log })
    C.totem.signal.enabled = saved.sig
  }
}

test('cloud: có PORT -> nghe 0.0.0.0:PORT, tin proxy, tắt log file; chưa có DASH_KEY thì cảnh báo', () => {
  withConfigRestored(() => {
    bot.CONFIG.dashboard.key = ''

    const notes = bot.applyEnv({ PORT: '10000', RENDER_EXTERNAL_URL: 'https://kingmc-bot.onrender.com/' })
    const d = bot.CONFIG.dashboard

    assert.equal(d.port, 10000)
    assert.equal(d.host, '0.0.0.0')
    assert.equal(d.trustProxy, true)
    assert.equal(d.enabled, true)
    assert.equal(d.publicUrl, 'https://kingmc-bot.onrender.com', 'bỏ dấu / cuối')
    assert.equal(bot.CONFIG.cloud, true)
    assert.equal(bot.CONFIG.logToFile, false)
    assert.equal(bot.CONFIG.totem.signal.enabled, false, 'mod totem-signal không tới được bot trên cloud')
    assert.match(notes.join('\n'), /DASH_KEY/)
  })
})

test('cloud: DASH_KEY phải >= 16 ký tự; MC_HOST/PORT/VERSION/VIEW_DISTANCE được áp dụng và kẹp hợp lệ', () => {
  withConfigRestored(() => {
    bot.CONFIG.dashboard.key = ''

    const short = bot.applyEnv({ PORT: '10000', DASH_KEY: 'ngan123' })

    assert.equal(bot.CONFIG.dashboard.key, '')
    assert.match(short.join('\n'), /ít nhất 16 ký tự/)

    const ok = bot.applyEnv({ PORT: '10000', DASH_KEY: 'khoa-dai-hon-16-ky-tu', MC_HOST: 'play.example.com', MC_PORT: '25570', MC_VERSION: '1.21.8', VIEW_DISTANCE: '99' })

    assert.equal(bot.CONFIG.dashboard.key, 'khoa-dai-hon-16-ky-tu')
    assert.deepEqual(ok, [])
    assert.equal(bot.CONFIG.host, 'play.example.com')
    assert.equal(bot.CONFIG.port, 25570)
    assert.equal(bot.CONFIG.version, '1.21.8')
    assert.equal(bot.CONFIG.viewDistance, 12, 'kẹp tối đa 12')

    bot.applyEnv({ VIEW_DISTANCE: '1', MC_PORT: 'abc' })
    assert.equal(bot.CONFIG.viewDistance, 12, 'giá trị < 2 bị bỏ qua')
    assert.equal(bot.CONFIG.port, 25570, 'cổng không hợp lệ bị bỏ qua')
  })
})

test('cloud: không có biến môi trường thì không đổi gì (chạy ở máy nhà như cũ)', () => {
  withConfigRestored(() => {
    const before = JSON.stringify(bot.CONFIG.dashboard)

    assert.deepEqual(bot.applyEnv({}), [])
    assert.equal(JSON.stringify(bot.CONFIG.dashboard), before)
    assert.equal(bot.CONFIG.cloud, false)
  })
})

test('cloud: ACCOUNTS_JSON - đọc đúng, giữ nguyên ký tự đặc biệt trong mật khẩu, tối đa 3 acc', () => {
  assert.equal(bot.loadAccountsFromEnv({}), null)
  assert.equal(bot.loadAccountsFromEnv({ ACCOUNTS_JSON: '   ' }), null)

  const pw = 'p"a$b\\c&=?#%^'
  const r = bot.loadAccountsFromEnv({
    ACCOUNTS_JSON: JSON.stringify({ accounts: [{ username: 'CloudAcc1', password: pw, totemPuller: true, afk: false }, { username: 'CloudAcc2', password: 'x2' }] }),
  })

  assert.deepEqual(r.errors, [])
  assert.equal(r.accounts[0].password, pw)
  assert.equal(r.accounts[0].totemPuller, true)
  assert.equal(r.accounts[0].afk, false)
  assert.equal(r.accounts[1].afk, true)

  const many = bot.loadAccountsFromEnv({ ACCOUNTS_JSON: JSON.stringify(['A1x', 'B2x', 'C3x', 'D4x'].map((username) => ({ username, password: 'secret' }))) })

  assert.equal(many.accounts.length, 3)
  assert.match(many.warnings[0], /D4x/)
})

test('cloud: ACCOUNTS_JSON hỏng -> báo lỗi nhưng KHÔNG in lại nội dung (có thể chứa mật khẩu)', () => {
  const r = bot.loadAccountsFromEnv({ ACCOUNTS_JSON: '{"accounts":[{"username":"Abc","password":"matkhauBiMat123" oops}]}' })

  assert.equal(r.accounts.length, 0)
  assert.equal(r.errors.length, 1)
  assert.ok(!JSON.stringify(r).includes('matkhauBiMat123'))
  assert.ok(!JSON.stringify(r).includes('Abc'))
})


// ---------------------------------------------------------------------------
// Xử lý theo lý do bị kick, bật/tắt từng acc
// ---------------------------------------------------------------------------
const KICK_MAINTENANCE_JOIN = 'login_1: KINGMC.VN\nMáy chủ bảo trì vào 4h30 hàng ngày, hãy quay lại vào 5h'
const KICK_RESTART_INGAME = '&c&lMÁY CHỦ KHỞI ĐỘNG LẠI, 5h VÀO LẠI NHÉ'
const KICK_WRONG_PASSWORD = 'SẢNH ➞ Bạn nhập sai mật khẩu! Hãy vào discord để đặt lại mật khẩu.'
const KICK_IP = 'login_1: Địa chỉ ip của bạn đã thay đổi, cần xác nhận\nVui lòng kiểm tra tin nhắn discord'
const KICK_ANTIBOT = '§cKết nối của bạn tạm thời bị chặn bởi hệ thống chống bot.'
const KICK_SPAM = 'login_1: Không spam vào server, vui lòng chờ 60 giây rồi vào lại nha.'

function makeSessions(names) {
  bot.resetState()

  return names.map((name, i) => {
    const s = bot.createSession({ username: name, password: 'x', afk: true, autoStart: true }, i)

    bot.sessions.push(s)

    return s
  })
}

function withReconnect(fn) {
  const saved = bot.CONFIG.autoReconnect

  bot.CONFIG.autoReconnect = true

  try {
    return fn()
  } finally {
    bot.CONFIG.autoReconnect = saved
    for (const s of bot.sessions) clearTimeout(s.reconnectTimer)
    bot.resetState()
  }
}

test('classifyKick: nhận đúng từng loại thông báo của server', () => {
  const kind = (t) => (bot.classifyKick(t) || {}).name

  assert.equal(kind(KICK_MAINTENANCE_JOIN), 'maintenance')
  assert.equal(kind(KICK_RESTART_INGAME), 'maintenance')
  assert.equal(kind(KICK_WRONG_PASSWORD), 'wrong-password', 'có chữ "discord" nhưng KHÔNG phải xác nhận IP')
  assert.equal(kind(KICK_IP), 'ip-verify')
  assert.equal(kind(KICK_ANTIBOT), 'anti-bot')
  assert.equal(kind(KICK_SPAM), 'spam-throttle')
  assert.equal(kind('Đã xảy ra lỗi nội bộ trong quá trình kết nối của bạn.'), undefined)
  assert.equal(kind(''), undefined)
  assert.equal(kind(undefined), undefined)
})

test('kick bảo trì: chỉ 1 lần rồi dừng TẤT CẢ acc, không hẹn nối lại', () => {
  withReconnect(() => {
    const [a, b] = makeSessions(['AccA', 'AccB'])

    bot.scheduleReconnect(a, false, KICK_MAINTENANCE_JOIN)

    for (const s of [a, b]) {
      assert.equal(s.state, 'stopped')
      assert.equal(s.stopped, true)
      assert.equal(s.reconnectTimer, null)
    }

    assert.match(a.activity, /bảo trì/)
  })
})

test('kick sai mật khẩu: dừng đúng acc đó, acc khác vẫn chạy', () => {
  withReconnect(() => {
    const [a, b] = makeSessions(['AccA', 'AccB'])

    bot.scheduleReconnect(a, false, KICK_WRONG_PASSWORD)

    assert.equal(a.state, 'stopped')
    assert.equal(a.reconnectTimer, null)
    assert.equal(b.stopped, false)
  })
})

test('kick xác nhận IP: thử tối đa 5 lần (chờ >= 120s mỗi lần) rồi dừng', () => {
  withReconnect(() => {
    const [a] = makeSessions(['AccA'])

    for (let i = 1; i <= 4; i++) {
      bot.scheduleReconnect(a, false, KICK_IP)

      assert.equal(a.state, 'waiting-reconnect', `lần ${i} vẫn hẹn thử lại`)
      assert.match(a.activity, /\((1[2-9]\d|[2-9]\d\d)s\)/, 'chờ ít nhất 120s')

      clearTimeout(a.reconnectTimer)
      a.reconnectTimer = null
    }

    bot.scheduleReconnect(a, false, KICK_IP)

    assert.equal(a.state, 'stopped', 'lần thứ 5 thì dừng')
    assert.equal(a.reconnectTimer, null)
  })
})

test('kick chống bot: dừng ở lần thứ 3; kick "không spam": chờ >= 65s, không giới hạn lần', () => {
  withReconnect(() => {
    const [a, b] = makeSessions(['AccA', 'AccB'])

    for (let i = 0; i < 2; i++) {
      bot.scheduleReconnect(a, false, KICK_ANTIBOT)
      clearTimeout(a.reconnectTimer)
      a.reconnectTimer = null
    }

    assert.equal(a.state, 'waiting-reconnect')
    bot.scheduleReconnect(a, false, KICK_ANTIBOT)
    assert.equal(a.state, 'stopped')

    for (let i = 0; i < 8; i++) {
      bot.scheduleReconnect(b, false, KICK_SPAM)
      assert.equal(b.state, 'waiting-reconnect')
      assert.match(b.activity, /\(65s\)/)
      clearTimeout(b.reconnectTimer)
      b.reconnectTimer = null
    }
  })
})

test('kick lạ (không rule nào khớp): vẫn nối lại bình thường theo thời gian chờ tăng dần', () => {
  withReconnect(() => {
    const [a] = makeSessions(['AccA'])

    bot.scheduleReconnect(a, false, 'Đã xảy ra lỗi nội bộ trong quá trình kết nối của bạn.')

    assert.equal(a.state, 'waiting-reconnect')
    assert.equal(a.stopped, false)
  })
})

test('stopSession: huỷ lượt đang chờ nối, acc không tự kết nối sau khi đã tắt', async () => {
  bot.resetState()

  const saved = bot.CONFIG.connectStaggerMs

  bot.CONFIG.connectStaggerMs = 0

  try {
    const [a] = makeSessions(['AccA'])
    const pending = bot.startSession(a)

    bot.stopSession(a, 'Đã tắt thủ công')
    await pending

    assert.equal(a.state, 'stopped')
    assert.equal(a.bot, null)
  } finally {
    bot.CONFIG.connectStaggerMs = saved
    bot.resetState()
  }
})

test('performAction: stop tắt acc; start bị từ chối khi acc đang chạy', async () => {
  const [a] = makeSessions(['AccA'])

  a.state = 'online'

  assert.deepEqual(await bot.performAction(a, { action: 'start' }), { ok: false, msg: 'Acc này đang chạy' })

  const res = await bot.performAction(a, { action: 'stop' })

  assert.equal(res.ok, true)
  assert.equal(a.state, 'stopped')
  bot.resetState()
})

test('normalizeAccounts: autoStart mặc định bật, "autoStart": false giữ nguyên; đọc watchPlayers', () => {
  const r = bot.normalizeAccounts({
    watchPlayers: ['Main_One', 'bad name!', ' Second '],
    accounts: [
      { username: 'AccA', password: 'x' },
      { username: 'AccB', password: 'y', autoStart: false },
    ],
  })

  assert.equal(r.accounts[0].autoStart, true)
  assert.equal(r.accounts[1].autoStart, false)
  assert.deepEqual(r.watchPlayers, ['Main_One', 'Second'])
  assert.deepEqual(bot.normalizeAccounts([{ username: 'AccA', password: 'x' }]).watchPlayers, [])
})

test('lệnh "!" trong game chỉ nhận từ người trong watchPlayers', () => {
  assert.equal(bot.canUseChatCommands('MainPlayer'), true)
  assert.equal(bot.canUseChatCommands('Stranger'), false)
})

test('openBrowser: chọn đúng lệnh theo hệ điều hành và không làm sập khi lỗi', () => {
  const calls = []
  const fake = (cmd, args) => {
    calls.push([cmd, args])

    return { on() {}, unref() {} }
  }
  const url = 'http://127.0.0.1:3000/#key=abc'

  assert.equal(bot.openBrowser(url, { platform: 'win32', env: {}, spawnFn: fake }), true)
  assert.equal(bot.openBrowser(url, { platform: 'darwin', env: {}, spawnFn: fake }), true)
  assert.equal(bot.openBrowser(url, { platform: 'linux', env: {}, spawnFn: fake }), true)
  assert.equal(bot.openBrowser(url, { platform: 'linux', env: { TERMUX_VERSION: '0.118' }, spawnFn: fake }), true)

  assert.deepEqual(calls.map((c) => c[0]), ['rundll32', 'open', 'xdg-open', 'termux-open-url'])
  assert.equal(calls[0][1][1], url)

  assert.equal(
    bot.openBrowser(url, { platform: 'linux', env: {}, spawnFn: () => { throw new Error('boom') } }),
    false
  )
})

test('applyEnv trên cloud (có PORT): không tự thoát khi mọi acc đã dừng; NO_BROWSER và WATCH_PLAYERS được áp dụng', () => {
  const C = bot.CONFIG
  const saved = JSON.parse(JSON.stringify({ d: C.dashboard, cloud: C.cloud, log: C.logToFile, sig: C.totem.signal.enabled, exit: C.exitWhenAllStopped, watch: C.totem.watchPlayers }))

  try {
    bot.applyEnv({ PORT: '10000', DASH_KEY: 'k'.repeat(20), WATCH_PLAYERS: 'Main_One, bad name!, Second', NO_BROWSER: '1' })

    assert.equal(C.exitWhenAllStopped, false)
    assert.equal(C.dashboard.openBrowser, false)
    assert.deepEqual(C.totem.watchPlayers, ['Main_One', 'Second'])
  } finally {
    Object.assign(C, { cloud: saved.cloud, logToFile: saved.log, exitWhenAllStopped: saved.exit })
    C.dashboard = saved.d
    C.totem.signal.enabled = saved.sig
    C.totem.watchPlayers = saved.watch
  }
})
