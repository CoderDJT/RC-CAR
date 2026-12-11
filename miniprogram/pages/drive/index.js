const CarLink = require('../../lib/car-link')

const STICK_TRAVEL = 0.36
const STICK_WIDTH_RPX = 480
const DEAD_ZONE = 0.1
const PIVOT_MIN_PWM = 40
const STOPPED = { leftPwm: 0, rightPwm: 0 }
const CENTER = { stickStyle: 'left: 50%; top: 50%;', holding: false, ...STOPPED }

function touchPoint(finger) {
  const x = Number.isFinite(finger.clientX) ? finger.clientX : finger.pageX
  const y = Number.isFinite(finger.clientY) ? finger.clientY : finger.pageY
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

function wheelCommands(dx, dy, throttle) {
  if (throttle === 0) return STOPPED

  const forward = -dy
  const direction = forward < 0 ? -1 : 1
  const angle = Math.atan2(Math.abs(dx), Math.abs(forward)) * 180 / Math.PI
  // The inside wheel runs at 25% of the outside at 45°, then reverses into a pivot by 60°.
  const insideRatio = angle <= 45 ? 1 - angle / 60 : Math.max(-1, 0.25 - (angle - 45) / 12)
  const assist = PIVOT_MIN_PWM * Math.max(0, -insideRatio)
  const outside = Math.round(assist + (100 - assist) * throttle / 100)
  const inside = Math.round(outside * insideRatio)
  const leftIsOutside = dx * direction >= 0
  return {
    leftPwm: direction * (leftIsOutside ? outside : inside),
    rightPwm: direction * (leftIsOutside ? inside : outside)
  }
}

Page({
  data: {
    version: 'v1.2.1',
    videoOpen: false,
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

  changePreview({ detail }) {
    this.stop()
    this.setData({ videoOpen: detail.open }, () => this.measureStick())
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
    const throttle = Math.round(100 * Math.max(0, offset - DEAD_ZONE) / (1 - DEAD_ZONE))
    const scale = distance ? offset / distance : 0
    const stickX = 50 + dx * scale * STICK_TRAVEL * 100
    const stickY = 50 + dy * scale * STICK_TRAVEL * 100
    const wheels = wheelCommands(dx, dy, throttle)
    this.setData({
      stickStyle: `left: ${stickX}%; top: ${stickY}%;`,
      ...wheels
    })

    if (touch.drivingEnabled) this.link.drive(wheels.leftPwm, wheels.rightPwm)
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
