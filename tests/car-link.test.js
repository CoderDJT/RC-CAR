const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const drain = () => new Promise(resolve => setImmediate(resolve))

function fixture() {
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/lib/car-link.js'), 'utf8')
  const service = '67f6f100-8f27-4c45-92de-7d6e0a420001'
  const command = '67f6f101-8f27-4c45-92de-7d6e0a420001'
  const events = {}, timers = new Map(), writes = [], connections = [], states = [], calls = []
  let time = 10000, seq = 0
  function timer(fn, delay, interval) {
    timers.set(++seq, { fn, at: time + delay, interval })
    return seq
  }
  async function tick(ms) {
    const end = time + ms
    for (;;) {
      const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!entry || entry[1].at > end) break
      const [id, t] = entry
      time = t.at
      if (t.interval) t.at += t.interval
      else timers.delete(id)
      t.fn()
      await drain()
    }
    time = end
  }
  const wx = new Proxy({}, { get(_, name) {
    if (name.startsWith('on')) return cb => { events[name.slice(2)] = cb }
    if (name.startsWith('off')) return cb => { if (events[name.slice(3)] === cb) delete events[name.slice(3)] }
    return o => {
      calls.push(name)
      if (name === 'startBluetoothDevicesDiscovery') {
        events.BluetoothDeviceFound({ devices: [{ deviceId: 'car1', advertisServiceUUIDs: [service] }] })
      }
      if (name === 'createBLEConnection') connections.push(o.deviceId)
      if (name === 'getBLEDeviceServices') return o.success({ services: [{ uuid: service }] })
      if (name === 'getBLEDeviceCharacteristics') return o.success({ characteristics: [{ uuid: command, properties: { write: true } }] })
      if (name === 'writeBLECharacteristicValue') {
        const packet = Array.from(new Int8Array(o.value)).slice(1)
        writes.push({ ...o, packet })
        return
      }
      o.success({})
    }
  } })
  const ctx = { module: {}, wx, Date: { now: () => time },
    setTimeout: (fn, t) => timer(fn, t, 0), setInterval: (fn, t) => timer(fn, t, t),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id) }
  vm.runInNewContext(source, ctx)
  const link = new ctx.module.exports((state, status) => states.push([state, status]))
  async function start() {
    const startPromise = link.connect()
    await drain()
    assert.deepEqual(writes.at(-1).packet, [0, 0])
    writes.at(-1).success({})
    await startPromise
  }
  return { link, start, writes, tick, states, events, connections, calls, stall: ms => { time += ms } }
}

test('one slow ACK clears motion, retains connection and verifies zero before accepting a new drag', async () => {
  const { link, start, writes, states, tick, calls } = fixture()
  await start()
  link.drive(55, 55)
  await tick(290)
  assert.equal(states.at(-1)[0], 'recovering')
  link.drive(75, 75)
  assert.equal(writes.length, 2)
  writes[1].success({})
  await drain()
  assert.deepEqual(writes[2].packet, [0, 0])
  writes[2].success({})
  await drain()
  await tick(1000)
  assert.equal(states.at(-1)[0], 'ready')
  assert.equal(writes.length, 3)
  assert.ok(!calls.includes('closeBLEConnection'))
  link.drive(-20, 20)
  assert.deepEqual(writes[3].packet, [-20, 20])
})

test('a release cannot be overwritten by another drag while a write is outstanding', async () => {
  const { link, start, writes } = fixture()
  await start()
  link.drive(20, 20)
  link.drive(0, 0)
  link.drive(40, -40)
  writes[1].success({})
  await drain()
  assert.deepEqual(writes[2].packet, [0, 0])
  writes[2].success({})
  await drain()
  assert.deepEqual(writes[3].packet, [40, -40])
})

test('a missing ACK closes the old connection, reconnects to the same car with zero, ignores late ACK', async () => {
  const { link, start, writes, connections, states, tick } = fixture()
  await start()
  link.drive(30, 30)
  await tick(950)
  assert.equal(states.at(-1)[0], 'reconnecting')
  await tick(450)
  assert.deepEqual(connections, ['car1', 'car1'])
  assert.deepEqual(writes[2].packet, [0, 0])
  writes[2].success({})
  writes[1].success({})
  await drain()
  await tick(500)
  assert.equal(states.at(-1)[0], 'ready')
  assert.equal(writes.length, 3)
})

test('failed stop retries zero only, manual close cancels an upcoming reconnect', async () => {
  const { link, start, writes, connections, states, tick } = fixture()
  await start()
  link.drive(10, 10)
  writes[1].fail({ errCode: 10008 })
  await drain()
  assert.deepEqual(writes[2].packet, [0, 0])
  writes[2].fail({ errCode: 10006 })
  await drain()
  assert.equal(states.at(-1)[0], 'reconnecting')
  await link.close()
  await tick(10000)
  assert.deepEqual(connections, ['car1'])
  assert.equal(states.at(-1)[0], 'idle')
})

test('delayed JS callback cannot resume an old throttle after a simulated foreground stall', async () => {
  const { link, start, writes, states, stall } = fixture()
  await start()
  link.drive(35, 35)
  stall(500)
  writes[1].success({})
  await drain()
  assert.equal(states.at(-1)[0], 'recovering')
  assert.deepEqual(writes[2].packet, [0, 0])
  writes[2].success({})
  await drain()
  assert.equal(states.at(-1)[0], 'ready')
  assert.equal(link.session.left, 0)
})

test('a confirmed disconnect makes at most three attempts, every handshake uses zero', async () => {
  const { start, writes, connections, states, events, tick } = fixture()
  await start()
  events.BLEConnectionStateChange({ deviceId: 'car1', connected: false })
  await drain()
  for (const delay of [450, 1100, 2200]) {
    await tick(delay)
    assert.deepEqual(writes.at(-1).packet, [0, 0])
    writes.at(-1).fail({ errCode: 10006 })
    await drain()
  }
  assert.equal(states.at(-1)[0], 'idle')
  await tick(15000)
  assert.deepEqual(connections, ['car1', 'car1', 'car1', 'car1'])
})
