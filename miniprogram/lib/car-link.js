const SERVICE_UUID = '67f6f100-8f27-4c45-92de-7d6e0a420001'
const COMMAND_UUID = '67f6f101-8f27-4c45-92de-7d6e0a420001'
const HEARTBEAT_MS = 75
const ACK_SLOW_MS = 260
const WRITE_DEADLINE_MS = 950
const RECONNECT_MS = [450, 1100, 2200]

function call(method, options = {}, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const timer = timeoutMs && setTimeout(() => reject(Object.assign(new Error('蓝牙操作超时'), { deadline: true })), timeoutMs)
    const finish = (callback) => (value) => {
      clearTimeout(timer)
      callback(value)
    }
    wx[method]({ ...options, success: finish(resolve), fail: finish(reject) })
  })
}

function drivePacket(left, right) {
  const packet = new ArrayBuffer(3)
  const bytes = new DataView(packet)
  bytes.setUint8(0, 0xa5)
  bytes.setInt8(1, left)
  bytes.setInt8(2, right)
  return packet
}

function connectionError(error) {
  if (error.errCode === 10001) return '请打开手机蓝牙，并检查微信的蓝牙权限'
  return error.message || '蓝牙连接失败，请检查小车电源和手机蓝牙'
}

class CarLink {
  constructor(report) {
    this.report = report
    this.session = null
    this.intent = 0
  }

  connect() {
    if (this.session || this.retryTimer) return
    return this.attempt(++this.intent, null, 0)
  }

  async attempt(intent, knownDevice, attempt) {
    if (intent !== this.intent || this.session) return
    const session = { intent, attempt, knownDevice, active: true, left: 0, right: 0 }
    this.session = session
    this.report('connecting', knownDevice ? '正在重新连接这辆小车…' : '正在搜索 RC-Car-S3…')
    session.setup = this.open(session)
    try {
      await session.setup
      if (!session.active) return
      session.ready = true
      session.readySince = Date.now()
      session.heartbeat = setInterval(() => {
        if (session.ready && (session.left !== 0 || session.right !== 0)) {
          session.pending = true
          this.flush(session)
        }
      }, HEARTBEAT_MS)
      this.report('ready', '已连接 RC-Car-S3')
    } catch (error) {
      if (session.active) this.finish(session, connectionError(error), !!knownDevice && error.errCode !== 10001)
    }
  }

  async open(session) {
    await call('openBluetoothAdapter', { mode: 'central' }, 4000)
    session.adapterOpen = true
    if (!session.active) return

    session.onConnection = ({ deviceId, connected }) => {
      if (session.active && session.deviceId === deviceId && !connected) {
        this.finish(session, '蓝牙已断开', !!session.readySince || !!session.knownDevice)
      }
    }
    session.onAdapter = ({ available }) => {
      if (session.active && !available) this.close('手机蓝牙已关闭')
    }
    wx.onBLEConnectionStateChange(session.onConnection)
    wx.onBluetoothAdapterStateChange(session.onAdapter)

    session.deviceId = session.knownDevice && session.attempt === 1
      ? session.knownDevice : await this.findDevice(session)
    if (!session.active) return
    this.report('connecting', '正在连接 RC-Car-S3…')
    const device = { deviceId: session.deviceId }
    await call('createBLEConnection', { ...device, timeout: 6000 }, 7000)
    if (!session.active) return

    let service
    for (let attempt = 0; session.active && attempt < 3; attempt += 1) {
      const { services } = await call('getBLEDeviceServices', device, 3000)
      service = services.find(({ uuid }) => uuid.toLowerCase() === SERVICE_UUID)
      if (service) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    if (!session.active) return
    if (!service) throw new Error('找不到小车服务，请检查固件')

    const target = { ...device, serviceId: service.uuid }
    const { characteristics } = await call('getBLEDeviceCharacteristics', target, 3000)
    if (!session.active) return
    const command = characteristics.find(({ uuid, properties }) =>
      uuid.toLowerCase() === COMMAND_UUID && properties.write)
    if (!command) throw new Error('找不到小车的写入特征，请检查固件')
    session.target = { ...target, characteristicId: command.uuid, writeType: 'write' }
    await this.write(session, 0, 0)
  }

  async findDevice(session) {
    let onFound
    let timer
    const found = new Promise((resolve, reject) => {
      session.cancelScan = () => resolve(null)
      onFound = ({ devices }) => {
        const match = devices.find(({ deviceId, advertisServiceUUIDs }) => deviceId &&
          (!session.knownDevice || session.knownDevice === deviceId) &&
          (!advertisServiceUUIDs || !advertisServiceUUIDs.length ||
            advertisServiceUUIDs.some((uuid) => uuid.toLowerCase() === SERVICE_UUID)))
        if (match) resolve(match.deviceId)
      }
      timer = setTimeout(() => reject(new Error('未找到 RC-Car-S3，请检查小车是否上电或已被连接')), 10000)
    })
    wx.onBluetoothDeviceFound(onFound)
    try {
      const [, deviceId] = await Promise.all([
        call('startBluetoothDevicesDiscovery', { services: [SERVICE_UUID] }, 3000), found
      ])
      return deviceId
    } finally {
      clearTimeout(timer)
      session.cancelScan = null
      wx.offBluetoothDeviceFound(onFound)
      await call('stopBluetoothDevicesDiscovery', {}, 1000).catch(() => {})
    }
  }

  drive(left, right) {
    const session = this.session
    if (!session || !session.active || !session.ready) return
    if (session.left === left && session.right === right) return
    const sendImmediately = (session.left === 0 && session.right === 0) || (left === 0 && right === 0)
    session.left = left
    session.right = right
    if (!left && !right) session.mustStop = true
    if (sendImmediately) {
      session.pending = true
      this.flush(session)
    }
  }

  write(session, left, right) {
    return call('writeBLECharacteristicValue', { ...session.target, value: drivePacket(left, right) }, WRITE_DEADLINE_MS)
  }

  pauseDrive(session) {
    if (!session.active || !session.ready) return
    session.ready = false
    session.left = session.right = 0
    session.pending = false
    session.mustStop = false
    this.report('recovering', '指令延迟，正在确认停车…')
  }

  async flush(session) {
    if (!session.active || session.writing || !session.pending) return
    session.pending = false
    session.writing = true
    const stop = session.mustStop
    session.mustStop = false
    if (stop && (session.left || session.right)) session.pending = true
    const sentAt = Date.now()
    const moving = !stop && !!(session.left || session.right)
    // Timers can be delayed while the phone renders a large JPEG. A stale
    // heartbeat must not restart the wheels after the firmware watchdog stopped them.
    if (moving && session.lastMoveAck != null && sentAt - session.lastMoveAck >= ACK_SLOW_MS) {
      this.pauseDrive(session)
    }
    const slow = setTimeout(() => this.pauseDrive(session), ACK_SLOW_MS)
    try {
      try {
        if (session.ready) {
          await this.write(session, stop ? 0 : session.left, stop ? 0 : session.right)
          session.lastMoveAck = moving ? Date.now() : null
          if (Date.now() - sentAt >= ACK_SLOW_MS) this.pauseDrive(session)
        }
      } catch (error) {
        // A missing callback may still represent an outstanding native write.
        // Re-establish the link instead of sending a parallel request.
        if (error.deadline || error.errCode === 10006 || error.errCode === 10001) throw error
        this.pauseDrive(session)
      }
      clearTimeout(slow)
      if (session.active && !session.ready) {
        await this.write(session, 0, 0)
        if (session.active) {
          session.lastMoveAck = null
          session.ready = true
          this.report('ready', '已确认停车，请重新拖动')
        }
      }
    } catch (error) {
      if (session.active) this.finish(session, '无法确认指令送达', error.errCode !== 10001)
    } finally {
      clearTimeout(slow)
      session.writing = false
    }
    this.flush(session)
  }

  close(message = '等待连接') {
    ++this.intent
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    const session = this.session
    if (session && session.active) return this.finish(session, message, false)
    if (!session) this.report('idle', message)
  }

  async finish(session, message, reconnect) {
    if (!session.active) return
    session.active = false
    session.ready = false
    session.left = session.right = 0
    session.pending = false
    clearInterval(session.heartbeat)
    if (session.cancelScan) session.cancelScan()
    this.report('closing', '正在断开蓝牙…')
    await session.setup.catch(() => {})
    if (session.onConnection) wx.offBLEConnectionStateChange(session.onConnection)
    if (session.onAdapter) wx.offBluetoothAdapterStateChange(session.onAdapter)
    if (session.deviceId) {
      await call('closeBLEConnection', { deviceId: session.deviceId }, 1000).catch(() => {})
    }
    if (session.adapterOpen) await call('closeBluetoothAdapter', {}, 1000).catch(() => {})
    this.session = null
    const attempt = session.readySince && Date.now() - session.readySince >= 15000 ? 0 : session.attempt
    const id = session.knownDevice || session.deviceId
    if (reconnect && id && session.intent === this.intent && attempt < RECONNECT_MS.length) {
      this.report('reconnecting', '连接中断，等待重连（' + (attempt + 1) + '/3）')
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        this.attempt(session.intent, id, attempt + 1)
      }, RECONNECT_MS[attempt])
    } else {
      this.report('idle', message)
    }
  }
}

module.exports = CarLink
