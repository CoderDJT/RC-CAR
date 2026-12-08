const CarLink = require('../../lib/car-link')

const STICK_TRAVEL = 0.36
const STICK_WIDTH_RPX = 480
const DEAD_ZONE = 0.1
const CENTER = { stickStyle: 'left: 50%; top: 50%;', speed: 0, holding: false }

function touchPoint(finger) {
  const x = Number.isFinite(finger.clientX) ? finger.clientX : finger.pageX
  const y = Number.isFinite(finger.clientY) ? finger.clientY : finger.pageY
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

Page({
  data: {
    state: 'idle',
    status: '等待连接',
    ...CENTER
  },

  onLoad() {
    this.link = new CarLink((state, status) => {
      if (!this.link) return
      this.touch = null
      this.setData({ state, status, ...CENTER })
    })
  },

  onReady() {
    this.measureStick()
  },

  onResize() {
    this.stop()
    this.measureStick()
  },

  measureStick() {
    const { windowWidth } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    this.travel = windowWidth * STICK_WIDTH_RPX / 750 * STICK_TRAVEL
    this.createSelectorQuery().select('#stick').boundingClientRect((rect) => {
      if (rect && rect.width > 0 && rect.height > 0) {
        this.travel = Math.min(rect.width, rect.height) * STICK_TRAVEL
      }
    }).exec()
  },

  onHide() {
    this.stop()
    if (this.link) this.link.close()
  },

  onUnload() {
    if (this.link) this.link.close()
    this.link = null
    this.touch = null
  },

  toggleConnection() {
    if (this.data.state === 'idle') {
      this.link.connect()
    } else if (this.data.state !== 'closing') {
      this.stop()
      this.link.close('已断开')
    }
  },

  beginDrive({ changedTouches = [], touches = [] }) {
    if (this.touch || !this.travel) return
    const finger = changedTouches[0] || touches[0]
    if (!finger) return
    const point = touchPoint(finger)
    if (!point) return
    this.touch = { ...point, identifier: finger.identifier, travel: this.travel,
      drivingEnabled: this.data.state === 'ready' }
    this.setData({ holding: true })
  },

  moveDrive({ changedTouches = [], touches = [] }) {
    const touch = this.touch
    if (!touch) return
    const updated = changedTouches.length ? changedTouches : touches
    const finger = updated.find(({ identifier }) => identifier === touch.identifier)
    if (!finger) return
    const point = touchPoint(finger)
    if (!point) {
      this.stop()
      return
    }

    const dx = point.x - touch.x
    const dy = point.y - touch.y
    const distance = Math.hypot(dx, dy)
    const offset = Math.min(1, distance / touch.travel)
    const speed = Math.round(100 * Math.max(0, offset - DEAD_ZONE) / (1 - DEAD_ZONE))
    const scale = distance ? offset / distance : 0
    const stickX = 50 + dx * scale * STICK_TRAVEL * 100
    const stickY = 50 + dy * scale * STICK_TRAVEL * 100
    this.setData({
      stickStyle: `left: ${stickX}%; top: ${stickY}%;`,
      speed
    })

    if (!touch.drivingEnabled) return
    if (!speed) {
      this.link.drive(0, 0)
      return
    }
    // Forward and turn mix into differential wheel speeds. The faster wheel uses the selected speed.
    const left = -dy + dx
    const right = -dy - dx
    const peak = Math.max(Math.abs(left), Math.abs(right))
    this.link.drive(Math.round(speed * left / peak), Math.round(speed * right / peak))
  },

  endDrive({ changedTouches = [], touches = [] }) {
    if (!this.touch) return
    const sameFinger = ({ identifier }) => identifier === this.touch.identifier
    if (changedTouches.some(sameFinger) || !touches.some(sameFinger)) this.stop()
  },

  stop() {
    this.touch = null
    if (this.data.holding) this.setData(CENTER)
    if (this.link) this.link.drive(0, 0)
  }
})
