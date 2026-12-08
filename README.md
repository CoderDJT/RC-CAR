# ESP32-S3 蓝牙遥控车

ESP32-S3 通过 BLE 接收微信小程序的指令，DRV8833 分别控制两只 TT 减速电机。小程序的回中滑杆同时控制转向和速度。车端在断连或 350 ms 未收到有效指令时关闭电机驱动，车轮会自然滑停。

## 材料

| 数量 | 部件 | 规格 |
| --- | --- | --- |
| 1 | ESP32-S3 开发板 | 项目按已接入的 16 MB Flash、8 MB PSRAM 配置，接线以 GPIO 编号为准 |
| 1 | DRV8833 双路直流电机驱动模块 | 优先选有 `nSLEEP` 或 `SLP` 引脚的模块 |
| 2 | TT 有刷减速电机 | 用标称 3–6 V、带规格书的型号。两只电机选相同减速比 |
| 1 套 | 两驱底盘 | 两个 TT 车轮和一个万向轮 |
| 1 套 | 电机电源 | 四节 AA 镍氢电池串联、带开关的电池盒，标称 4.8 V |
| 1 套 | 开发板电源 | 调试时用电脑 USB，装车后用 5 V USB 充电宝 |
| 1 | 电解电容 | 470 µF，耐压至少 10 V，靠近驱动模块 `VM` 与 `GND` |
| 若干 | 导线及固定件 | 电机和电池线使用模块端子或焊接固定 |

TT 电机的堵转电流随型号和供电电压而变。按实际电机电压核对每路连续电流和启动峰值，选用散热与电流能力匹配的模块。部分 DRV8833 载板可配置限流，具体以载板规格为准。

## 接线

| DRV8833 模块引脚 | 接到 |
| --- | --- |
| `AIN1` 或 `A1` | ESP32-S3 `GPIO4` |
| `AIN2` 或 `A2` | ESP32-S3 `GPIO5` |
| `BIN1` 或 `B1` | ESP32-S3 `GPIO6` |
| `BIN2` 或 `B2` | ESP32-S3 `GPIO7` |
| `nSLEEP`、`SLP` 或 `SLEEP` | ESP32-S3 `GPIO17`，高电平使能 |
| `AOUT1`、`AOUT2` | 左侧 TT 电机两根线 |
| `BOUT1`、`BOUT2` | 右侧 TT 电机两根线 |
| `VM`、`VIN` 或电机电源输入 | 四节镍氢电池盒正极，经开关 |
| `GND` | 电池盒负极与 ESP32-S3 `GND`，三者共地 |

电解电容的正极接 `VM`，负极接 `GND`。开发板走自己的 USB 5 V 电源。电池正极只接驱动模块，ESP32-S3 的 `3V3` 和 `5V` 引脚不为电机供电。

如果模块把 `nSLEEP` 内部上拉并且没有引出，`GPIO17` 留空，固件仍通过四路输入归零使电机滑停。如果模块引出了 `nSLEEP`，先核对它的上拉电压，确认与 3.3 V GPIO 兼容再连接。若模块还引出了 `nFAULT`，本项目不需要连接。

## 板载 RGB 指示灯

| 灯光 | 状态 |
| --- | --- |
| 蓝色慢闪 | 等待 BLE 连接 |
| 绿色常亮 | 已连接，电机停止 |
| 橙色常亮 | 电机驱动已开启 |
| 红色常亮 | 电机 PWM 初始化失败 |

默认固件同时向 `GPIO48`（ESP32-S3-DevKitC-1 初版灯脚）和 `GPIO38`（v1.1 灯脚）发送相同的灯光信号，两脚在本项目中都预留给 RGB。若需要把其中一脚用于其他功能，或板载灯采用不同引脚，可在 `platformio.ini` 的环境段中添加 `build_flags = -D RC_CAR_RGB_PIN=48`，将数字换成实际灯脚并重新编译。 [Espressif 硬件版本说明](https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html)

## 编译与烧录

### PlatformIO

配置锁定 Arduino-ESP32 3.3.7，默认板型为 ESP32-S3-DevKitC-1-N16R8。使用其他规格的开发板时，将 `platformio.ini` 的 `board` 改为对应板型。使用 USB 数据线连接开发板，断开电机电源，在项目目录执行以下命令。

```powershell
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
pio run
pio device list
pio run -t upload --upload-port COMx
pio device monitor --port COMx --baud 115200
```

将 `COMx` 替换为插拔开发板时新增的串口。进入串口监视器后按一下 `RESET`，正常启动时会打印 `RC-Car-S3 ready.`。Windows 解压工具包若遇到路径长度限制，可用 `subst` 临时缩短 PlatformIO 项目和缓存路径。

### 使用已编译固件

对于 16 MB Flash、8 MB PSRAM 的 ESP32-S3，可以使用 [`RC-Car-S3-N16R8.bin`](dist/RC-Car-S3-N16R8.bin)。这是包含引导程序、分区表和应用的合并镜像。用已安装的 esptool 5 从地址 `0x0` 写入。

```powershell
python -m esptool --chip esp32s3 --port COMx --baud 460800 write-flash --no-progress 0x0 dist/RC-Car-S3-N16R8.bin
```

### Arduino IDE

在开发板管理器安装 Espressif 的 `esp32` 3.3.7。打开 [`RC_Car.ino`](firmware/RC_Car/RC_Car.ino)，选择 `ESP32S3 Dev Module` 或具体板型，将 Flash 大小设为开发板的实际容量，再选择串口上传。代码使用开发板包自带的 BLE 库。

## 微信小程序遥控

1. 在微信开发者工具中导入 [`miniprogram`](miniprogram/) 目录。项目默认使用游客 AppID，可在模拟器查看页面。BLE 使用手机微信的蓝牙能力，真机联调时在导入界面选择你有开发权限的小程序 AppID，使用「预览」或「真机调试」在手机微信上打开。
2. 可以先在未连接时拖动圆盘预览。给小车上电，打开手机蓝牙并按微信提示授权，再点击「连接小车」。小程序按服务 UUID 搜索并连接。第一次调试时只开启这一辆。
3. 架起车轮，在圆盘内按住并拖动。上推前进，下拉后退，左右原地转向，斜向可边走边转。拖得越远，电机 PWM 占空比越高，最高 100%。中央 10% 行程为停车区，松手后滑杆回中并发送停车指令。
4. 低速确认每侧电机的前进方向。若某一侧方向反了，断电后交换该电机的两根线，或修改固件中对应 `Motor` 的最后一个参数。停车后再放到地面试跑。
5. 架空车轮复测急停。拖住滑杆时锁屏、退出小程序或关闭手机蓝牙，确认电机停止驱动。返回后点击「连接小车」重新连接。

如果微信提示蓝牙接口未声明，在对应小程序的「用户隐私保护指引」中完善蓝牙用途声明，再重新联调。

## BLE 联调

联调时可以用 [nRF Connect for Mobile](https://www.nordicsemi.com/Products/Development-tools/nRF-Connect-for-mobile) 搜索并连接 `RC-Car-S3`，写入单条指令测试电机。完成后断开连接，再用小程序连接。

| 项目 | 值 |
| --- | --- |
| 服务 UUID | `67f6f100-8f27-4c45-92de-7d6e0a420001` |
| 写入特征 UUID | `67f6f101-8f27-4c45-92de-7d6e0a420001` |
| 写入类型 | Write Request（有响应） |
| 指令 | 3 个十六进制字节，`A5` + 左电机占空比 + 右电机占空比 |
| 每轮取值 | 有符号 8 位补码，`-100`～`100`。负数反转，零为滑行 |

写入 `A5 32 32` 时，以 50% 占空比前进，单条指令约 350 ms 后超时。写入 `A5 CE CE` 可测试后退，写入 `A5 00 00` 可停止。连续行驶时，小程序约每 75 ms 重发指令。固件遇到格式错误或超出范围的指令时关闭驱动。

## 参考资料

- [ESP32-S3-DevKitC-1 引脚与供电说明](https://documentation.espressif.com/api/resource/path/docs/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html)
- [Espressif ESP32-S3 BLE 文档](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-guides/ble/overview.html)
- [TI DRV8833 数据手册](https://www.ti.com/lit/ds/symlink/drv8833.pdf)
- [Pololu DRV8833 载板的接线和电流规格](https://www.pololu.com/product/2130)
