const URL = 'http://192.168.4.1:80/frame.jpg'
const FRAME_INTERVAL = 125
const DRIVE_INTERVAL = 250
const DRIVE_BYTES_PER_SECOND = 160 * 1024
const STALE_AFTER = 1250
const CONNECT_HINT = '请连接 RC-Car-S3-Cam，并允许微信访问局域网'
const STATES = {
  'starting': '正在启动摄像头…',
  'no-camera': '未识别到 USB 摄像头，请检查 5V、DM 和 DP',
  'no-mjpeg': '摄像头未提供可用的 MJPEG 模式',
  'no-frames': '摄像头暂无有效画面，正在重新协商',
  'init-error': '车端图传初始化失败，请检查串口日志'
}

function blank() {
  return {
    open: false, live: false, metrics: '', message: STATES.starting,
    shown: -1, slots: [{ id: 'a' }, { id: 'b' }]
  }
}

function header(headers, name) {
  const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name)
  return key ? String(headers[key]) : ''
}

Component({
  properties: { radioBusy: { type: Boolean, value: false } },
  data: blank(),

  pageLifetimes: {
    hide() { this.closePreview() }
  },

  lifetimes: {
    detached() { this.cancel() }
  },

  methods: {
    toggle() {
      if (this.session) {
        this.closePreview()
        return
      }
      this.serial = this.serial || 0
      this.session = { after: '', count: 0, failures: 0, since: Date.now() }
      this.setData({ ...blank(), open: true })
      this.triggerEvent('previewchange', { open: true })
      this.fetchFrame(this.session)
    },

    cancel() {
      const s = this.session
      this.session = null
      if (!s) return
      clearTimeout(s.timer)
      clearTimeout(s.staleTimer)
      clearTimeout(s.decodeTimer)
      if (s.request) s.request.abort()
    },

    closePreview() {
      if (!this.session) return
      this.cancel()
      this.setData(blank())
      this.triggerEvent('previewchange', { open: false })
    },

    schedule(s, ms) {
      if (s !== this.session) return
      clearTimeout(s.timer)
      s.timer = setTimeout(() => this.fetchFrame(s), ms)
    },

    interrupted(s, message) {
      if (s !== this.session) return
      if (this.data.live) this.triggerEvent('stalled')
      s.count = 0
      s.since = Date.now()
      if (this.data.live || this.data.message !== message) {
        this.setData({ live: false, shown: -1, message })
      }
    },

    fetchFrame(s) {
      if (s !== this.session) return
      s.sent = Date.now()
      const retry = (message, delay) => {
        if (s !== this.session) return
        s.request = null
        this.interrupted(s, message)
        // Leave the radio idle between failures. Keep the first retry quick.
        const backoff = Math.min(3000, delay * (2 ** Math.min(s.failures, 3)))
        s.failures += 1
        this.schedule(s, backoff)
      }
      s.request = wx.request({
        url: URL + '?t=' + s.sent + (s.after ? '&after=' + s.after : ''),
        responseType: 'arraybuffer',
        dataType: 'other',
        timeout: 1600,
        success: ({ statusCode, data, header: headers }) => {
          if (s !== this.session) return
          s.request = null
          if (statusCode === 204) {
            this.schedule(s, this.data.radioBusy ? 125 : 40)
            return
          }
          if (statusCode === 503) {
            const state = header(headers, 'x-camera-state')
            retry(STATES[state] || STATES.starting, state === 'starting' ? 150 : 700)
            return
          }
          const id = header(headers, 'x-frame-id')
          if (statusCode !== 200 || !/^\d{1,10}$/.test(id)) {
            retry('请检查是否连接小车热点并已更新图传固件', 1000)
            return
          }
          if (id === s.after || Date.now() - s.sent > STALE_AFTER) {
            this.schedule(s, 60)
            return
          }
          const n = data && data.byteLength
          const bytes = n && n <= 262144 ? new Uint8Array(data) : null
          if (!bytes || n < 4 || bytes[0] !== 255 || bytes[1] !== 216 ||
              bytes[n - 2] !== 255 || bytes[n - 1] !== 217) {
            retry('图像数据不完整，请检查摄像头接线', 500)
            return
          }
          // Keep the last decoded image visible until the other layer is ready.
          s.after = id
          s.bytes = n
          s.slot = this.data.shown === 0 ? 1 : 0
          const token = String(++this.serial)
          const src = 'data:image/jpeg;base64,' + wx.arrayBufferToBase64(data)
          s.pending = token
          s.decodeTimer = setTimeout(() => this.rejectImage(token), 1000)
          this.setData({ ['slots[' + s.slot + ']']: { id: token, src } })
        },
        fail: () => retry(CONNECT_HINT, 950)
      })
    },

    decodeFailed(e) {
      this.rejectImage(String(e.currentTarget.dataset.id))
    },

    rejectImage(token) {
      const s = this.session
      if (!s || s.pending !== token) return
      clearTimeout(s.decodeTimer)
      s.pending = null
      this.interrupted(s, '画面解码失败，请检查摄像头的 MJPEG 格式')
      this.schedule(s, 450)
    },

    loaded(e) {
      const s = this.session
      if (!s || s.pending !== String(e.currentTarget.dataset.id)) return
      clearTimeout(s.decodeTimer)
      s.pending = null
      const now = Date.now()
      if (now - s.sent > STALE_AFTER) {
        this.interrupted(s, '画面延迟过高，正在重新取景')
        this.schedule(s, 50)
        return
      }
      const changes = { shown: s.slot }
      s.failures = 0
      const { width, height } = e.detail
      s.count += 1
      if (!this.data.live) {
        changes.live = true
        changes.metrics = width + '×' + height
        s.since = now
        s.count = 0
      } else if (now - s.since >= 1000) {
        const fps = Math.round(1000 * s.count / (now - s.since))
        changes.metrics = width + '×' + height + ' · ' + fps + ' 帧/秒'
        s.since = now
        s.count = 0
      }
      this.setData(changes)
      clearTimeout(s.staleTimer)
      s.staleTimer = setTimeout(() => {
        if (s === this.session && this.data.live) this.interrupted(s, '画面中断，正在重新连接')
      }, STALE_AFTER)
      const period = this.data.radioBusy
        ? Math.max(DRIVE_INTERVAL, Math.min(700, 1000 * s.bytes / DRIVE_BYTES_PER_SECOND))
        : FRAME_INTERVAL
      this.schedule(s, Math.max(0, period - (now - s.sent)))
    }
  }
})
