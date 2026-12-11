// Run with node --test tests/video-preview.test.js. No hardware or npm dependencies.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

function load(file, globals) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), globals, { filename: file })
}

function fixture() {
  let component, time = 1000, nextTimer = 0
  const timers = new Map()
  const requests = []
  const events = []
  const wx = {
    request(options) {
      const task = { ...options, abort() { this.aborted = true; options.fail() } }
      requests.push(task)
      return task
    },
    arrayBufferToBase64(data) { return Buffer.from(data).toString('base64') }
  }
  load('miniprogram/components/video-preview/index.js', {
    Component(c) { component = c }, wx,
    Date: { now: () => time },
    setTimeout(fn, delay) { timers.set(++nextTimer, { fn, at: time + delay }); return nextTimer },
    clearTimeout(id) { timers.delete(id) }
  })
  const ui = {
    ...component.methods,
    data: component.data,
    setData(changes) {
      for (const [key, value] of Object.entries(changes)) {
        const slot = key.match(/^slots\[(\d)\]$/)
        if (slot) this.data.slots[slot[1]] = value
        else this.data[key] = value
      }
    },
    triggerEvent(name, detail) { events.push([name, detail]) }
  }
  function tick(ms) {
    const end = time + ms
    for (;;) {
      const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!entry || entry[1].at > end) break
      timers.delete(entry[0])
      time = entry[1].at
      entry[1].fn()
    }
    time = end
  }
  function jpeg(id) {
    requests.at(-1).success({ statusCode: 200, header: { 'X-Frame-ID': id },
      data: Uint8Array.from([255, 216, 1, 2, 255, 217]).buffer })
    return { currentTarget: { dataset: { id: ui.session.pending } }, detail: { width: 480, height: 320 } }
  }
  return { ui, requests, tick, jpeg, events, hide: () => component.pageLifetimes.hide.call(ui) }
}

test('one request at a time, swap only decoded frames, never mark a repeated image live forever', () => {
  const { ui, requests, tick, jpeg, events } = fixture()
  ui.toggle()
  assert.match(requests[0].url, /^http:\/\/192\.168\.4\.1:80\/frame\.jpg\?t=/)
  assert.equal(requests[0].responseType, 'arraybuffer')
  const first = jpeg(21)
  tick(190)
  assert.equal(ui.data.shown, -1)
  assert.equal(requests.length, 1)
  ui.loaded(first)
  assert.equal(ui.data.shown, 0)
  assert.equal(ui.data.metrics, '480×320')
  tick(0)
  assert.match(requests[1].url, /after=21$/)
  const second = jpeg(22)
  assert.equal(ui.data.shown, 0)
  ui.loaded(second)
  assert.equal(ui.data.shown, 1)
  tick(125)
  requests.at(-1).success({ statusCode: 204 })
  tick(40)
  jpeg(22)
  tick(1100)
  assert.equal(ui.data.live, false)
  assert.equal(ui.data.shown, -1)
  assert.equal(events.filter(([name]) => name === 'stalled').length, 1)
  ui.loaded(jpeg(23))
  assert.equal(ui.data.live, true)
  tick(125)
  const pending = requests.at(-1)
  ui.closePreview()
  assert.ok(pending.aborted)
  assert.equal(ui.data.open, false)
  const count = requests.length
  tick(5000)
  assert.equal(requests.length, count)
})

test('camera and Wi-Fi diagnostics recover, hidden page cancels all callbacks', () => {
  const { ui, requests, tick, jpeg, hide } = fixture()
  ui.toggle()
  requests[0].fail()
  assert.match(ui.data.message, /RC-Car-S3-Cam/)
  tick(950)
  requests[1].success({ statusCode: 503, header: { 'x-camera-state': 'no-camera' } })
  assert.match(ui.data.message, /DM/)
  tick(1400)
  requests[2].success({ statusCode: 503, header: { 'X-Camera-State': 'no-mjpeg' } })
  assert.match(ui.data.message, /MJPEG/)
  tick(2800)
  requests[3].success({ statusCode: 200, header: { 'x-frame-id': 1 }, data: new ArrayBuffer(4) })
  assert.match(ui.data.message, /不完整/)
  tick(3000)
  const event = jpeg(3)
  ui.decodeFailed(event)
  assert.match(ui.data.message, /解码/)
  tick(450)
  const old = jpeg(4)
  hide()
  ui.toggle()
  const current = jpeg(5)
  ui.loaded(old)
  assert.equal(ui.data.live, false)
  ui.loaded(current)
  assert.equal(ui.data.live, true)
  tick(125)
  const stale = requests.at(-1)
  hide()
  assert.ok(stale.aborted)
  stale.success({ statusCode: 503 })
  assert.equal(ui.data.open, false)
  assert.ok(ui.data.slots.every(slot => !slot.src))
})

test('with Bluetooth active, preview gives the radio time between images', () => {
  const { ui, requests, tick, jpeg } = fixture()
  ui.data.radioBusy = true
  ui.toggle()
  ui.loaded(jpeg(1))
  tick(249)
  assert.equal(requests.length, 1)
  tick(1)
  assert.equal(requests.length, 2)
  ui.closePreview()
})

test('switching the camera resets the joystick and uses the new stick size', () => {
  let definition
  load('miniprogram/pages/drive/index.js', {
    Page(p) { definition = p }, require: () => class {},
    wx: { getWindowInfo: () => ({ windowWidth: 375 }) }
  })
  const commands = []
  const page = {
    ...definition, link: { drive(...values) { commands.push(values) } },
    setData(values, cb) { Object.assign(this.data, values); if (cb) cb() },
    createSelectorQuery() {
      return { select() { return this }, boundingClientRect(cb) { cb({ width: 200, height: 200 }); return this }, exec() {} }
    }
  }
  page.data.state = 'ready'
  page.changePreview({ detail: { open: true } })
  assert.equal(page.travel, 72)
  page.beginDrive({ touches: [{ identifier: 1, clientX: 0, clientY: 0 }] })
  page.moveDrive({ touches: [{ identifier: 1, clientX: 72, clientY: 0 }] })
  assert.deepEqual(commands.at(-1), [100, -100])
  page.stop()
  assert.deepEqual(commands.at(-1), [0, 0])
  assert.equal(page.touch, null)
  assert.equal(page.data.holding, false)
})
