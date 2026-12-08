const SERVICE_UUID = '67f6f100-8f27-4c45-92de-7d6e0a420001'
const COMMAND_UUID = '67f6f101-8f27-4c45-92de-7d6e0a420001'
const HEARTBEAT_MS = 75

function call(method, options = {}, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const timer = timeoutMs && setTimeout(() => reject(new Error('蓝牙操作超时')), timeoutMs)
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
  }

  async connect() {
    if (this.session) return
    const session = { active: true, left: 0, right: 0 }
    this.session = session
    this.report('connecting', '正在搜索 RC-Car-S3…')
    session.setup = this.open(session)
    try {
      await session.setup
      if (!session.active) return
      session.ready = true
      session.heartbeat = setInterval(() => {
        if (session.left !== 0 || session.right !== 0) {
          session.pending = true
          this.flush(session)
        }
      }, HEARTBEAT_MS)
      this.report('ready', '已连接 RC-Car-S3')
    } catch (error) {
      if (session.active) this.close(connectionError(error))
    }
  }

  async open(session) {
    await call('openBluetoothAdapter', { mode: 'central' })
    session.adapterOpen = true
    if (!session.active) return

    session.onConnection = ({ deviceId, connected }) => {
      if (session.active && session.deviceId === deviceId && !connected) {
        this.close('蓝牙已断开，请重新连接')
      }
    }
    session.onAdapter = ({ available }) => {
      if (session.active && !available) this.close('手机蓝牙已关闭')
    }
    wx.onBLEConnectionStateChange(session.onConnection)
    wx.onBluetoothAdapterStateChange(session.onAdapter)

    session.deviceId = await this.findDevice(session)
    if (!session.active) return
    this.report('connecting', '正在连接 RC-Car-S3…')
    const device = { deviceId: session.deviceId }
    await call('createBLEConnection', { ...device, timeout: 8000 })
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
    if (sendImmediately) {
      session.pending = true
      this.flush(session)
    }
  }

  write(session, left, right) {
    return call('writeBLECharacteristicValue', { ...session.target, value: drivePacket(left, right) }, 275)
  }

  async flush(session) {
    if (!session.active || session.writing || !session.pending) return
    session.pending = false
    session.writing = true
    try {
      await this.write(session, session.left, session.right)
    } catch (error) {
      if (session.active) this.close('指令未送达，蓝牙已断开')
    } finally {
      session.writing = false
    }
    this.flush(session)
  }

  async close(message = '等待连接') {
    const session = this.session
    if (!session || !session.active) return
    session.active = false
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
    this.report('idle', message)
  }
}

module.exports = CarLink
