# ESP32-S3 四驱蓝牙遥控车

ESP32-S3 通过 BLE 接收微信小程序的指令，两块 DRV8833 分别驱动前桥和后桥的四只 TT 电机。回中滑杆控制左右两侧的方向和速度，每侧的前后轮接收同一指令。车端在断连或 350 ms 未收到有效指令时关闭两块驱动板，四轮自然滑停。可选的 USB 摄像头通过小车自己的 Wi‑Fi 热点向手机发送画面，未接摄像头时仍可用蓝牙遥控。

## 材料

| 数量 | 部件 | 规格 |
| --- | --- | --- |
| 1 | ESP32-S3 开发板 | 项目按已接入的 16 MB Flash、8 MB PSRAM 配置，接线以 GPIO 编号为准 |
| 2 | DRV8833 双路直流电机驱动模块 | `STBY`、`nSLEEP` 或 `SLP` 高电平使能，输入与 3.3 V GPIO 兼容 |
| 4 | TT 有刷减速电机 | 用标称 3–6 V、带规格书的型号，四只选相同减速比 |
| 1 套 | 四驱底盘 | 四个 TT 车轮 |
| 1 套 | 整车电源 | 单块电池及稳压 5 V 输出，需承受四轮同时启动的峰值电流 |
| 1 套（可选） | ESP32-USB-14A 摄像头和配套线 | DC 5 V，1.25 mm 四针，需在 USB 全速下提供 UVC MJPEG 模式 |
| 按需 | 电源储能电容 | 可在驱动板附近的 `VM` 与 `GND` 间加 470 µF / 10 V 或更高耐压的电解电容 |
| 若干 | 导线及固定件 | 电机和电池线使用模块端子或焊接固定 |

四轮同时起步时，以四只电机的启动电流与开发板用电之和核对电池、稳压模块和线路的峰值能力。缺少启动电流数据时，可用电机在实际电压下的堵转电流做保守估算。驱动板各通道也要符合模块的连续电流和峰值规格。

## 接线

| 驱动板丝印 | 原驱动板（前轮） | 新驱动板（后轮） |
| --- | --- | --- |
| `AIN1` | ESP32-S3 `GPIO4` | ESP32-S3 `GPIO8` |
| `AIN2` | ESP32-S3 `GPIO5` | ESP32-S3 `GPIO9` |
| `BIN1` | ESP32-S3 `GPIO6` | ESP32-S3 `GPIO10` |
| `BIN2` | ESP32-S3 `GPIO7` | ESP32-S3 `GPIO11` |
| `STBY`、`SLP` 或 `nSLEEP` | ESP32-S3 `GPIO17` | ESP32-S3 `GPIO17` |
| `AO1`、`AO2` | 左前 TT 电机 | 左后 TT 电机 |
| `BO1`、`BO2` | 右前 TT 电机 | 右后 TT 电机 |
| `VM` | 稳压模块 `OUT+`（5 V） | 稳压模块 `OUT+`（5 V） |
| `GND` | 稳压模块 `OUT−` | 稳压模块 `OUT−` |
| `NC` | 留空 | 留空 |

稳压模块的 `OUT+` 经开关分别接 ESP32-S3 的 `5V` 和两块驱动板的 `VM`，加装摄像头时另分一路给摄像头。全部 `GND` 均接回 `OUT−`。选装电解电容时，靠近驱动板接线，正极接 `VM`，负极接 `GND`。两块驱动板的电机输出各接各的车轮。

两块板的 `STBY` 共用 GPIO17。若新板与原板型号不同，先确认使能脚为高电平有效且未上拉到 5 V，再接入 GPIO17。

## 摄像头接线和看图

![USB 摄像头四线接法](docs/camera-wiring.png)

先断开电池和电脑 USB。按 ESP32-USB-14A 图纸的 **1 脚标记** 核对插头，线色和插头正反面都不能单独用来判断针序。下表只适用于此型号和针序。

| 摄像头针脚 | 接到 |
| --- | --- |
| 1 · DC 5V | 开关后的稳压 5 V 正极，单独分支 |
| 2 · DM / D− | ESP32-S3 GPIO19 |
| 3 · DP / D+ | ESP32-S3 GPIO20 |
| 4 · GND | 稳压负极，与 S3 和两块驱动共地 |

两根 USB 数据线尽量短、成对布置，避开电机线。禁止将 5 V 接入 3V3 或数据脚。摄像头占用 S3 的原生 USB 数据线，使用时板上标为 USB / OTG 的口留空。核对电源时要计入摄像头、S3 开 Wi‑Fi 和四轮同时起步的电流。

1. 烧录图传固件，拔掉电脑 USB，按图接好摄像头，再接通电池。首次联调请架空车轮。
2. 手机在系统 Wi‑Fi 设置中连接 `RC-Car-S3-Cam`，密码见本机 [video_wifi.h](firmware/video_wifi.h) 的引号内。提示无互联网时选择保持连接。热点限一台设备，若微信提示访问本地网络，请允许。
3. 在手机微信中打开小程序 v1.2.1，点「开启画面」。画面稳定后再点「连接小车」接入 BLE。两个连接独立，切到后台会关闭预览并断开蓝牙。若先连蓝牙再去系统设置切换 Wi‑Fi，回来后要重新连接蓝牙。
4. 图传采用 USB UVC MJPEG 和局域网 JPEG 逐帧预览。固件优先尝试 480×320，其次 320×240，再尝试摄像头上报的其他 MJPEG 模式。单看画面时，预览上限约为 8 帧/秒。连接或使用蓝牙期间，正常取景上限降为 4 帧/秒，大帧会进一步延长请求间隔。界面显示实际解码尺寸和帧率。相机图纸标注物距 5–20 cm，首次可用近处物体验证清晰度。
5. 画面中断时，小程序清除旧画面、取消当前拖动并尝试停车，然后自动重试。再次拖动仍可独立使用蓝牙，画面未恢复前请保持车辆在视线内。关闭画面约 4 秒后，车端停止取流，热点保留。

### 没有画面时

手机连上热点后，用浏览器打开 [单帧测试](http://192.168.4.1/frame.jpg)。首次请求可能返回 `starting`，等一秒刷新。能看到照片时，检查微信的局域网权限、手机是否仍连接小车热点和小程序版本。不能打开时核对热点和供电。若浏览器返回状态码 503，按以下文字排查。

| 返回内容 | 含义与处理 |
| --- | --- |
| `no-camera` | 未识别到 UVC 摄像头。断电检查 5 V、共地、DM / DP 和原生 USB 口，核对摄像头是否支持 UVC。 |
| `no-mjpeg` | 当前 USB 模式未报告 MJPEG。核对摄像头在 USB 全速下的实际输出格式。 |
| `no-frames` | 未收到完整 JPEG。先在电机停转时复测，检查供电和数据线，固件会尝试其他模式。 |
| `init-error` | 检查串口启动日志，确认开发板有可用的 PSRAM、USB Host 和 Wi‑Fi。 |

图传只在本地热点提供，无云端上传、录制或音频。热点密码会写入固件，分享二进制前请考虑更换密码并重新编译。

### 开着画面，电机起步或原地转向时重启

先断开电池和电脑 USB。若摄像头几秒内就明显发烫、出现焦味或变色，保持摄像头断开，不要反复试车。按图核对 1 脚和 4 脚，确认稳压输出及极性。关闭预览只会停止取流，摄像头的 5 V 仍然接通。

1. **保留上次故障的证据。** 串口再次打印 `RC-Car-S3 ready. 4WD` 表明固件重新启动。仅画面卡住或蓝牙断连还不能确认主控复位。`Brownout detector was triggered` 指向欠压。`Guru Meditation`、断言或看门狗提示需要结合调用栈判断。电压掉得太快可能来不及打印完整日志。[乐鑫故障说明](https://docs.espressif.com/projects/esp-idf/en/v5.5.2/esp32s3/api-guides/fatal-errors.html)
2. **断电检查正负两条路径。** 从稳压模块的输出端分支到两块驱动板、S3 和摄像头。驱动板的 VM 与 GND 用短线直接回到电源分配点，避免让电机电流经过开发板、面包板或摄像头的细线。检查插头、开关和接线端子是否松动。可以继续共用一块电池。
3. **核对整条供电链的峰值能力。** 参考 TT 电机在实际电压下的启动或堵转电流，并计入四个电机、主控无线通信和摄像头。不用手堵轮测电流。确认摄像头安全后，若有示波器，可观察 S3 板端 5V 对 GND 和 3V3 对 GND 在负载变化时的最低电压。万用表显示稳定的平均值不能排除瞬时下陷。
4. **电源余量足够后再排查干扰。** 电机线成对绞合，远离 USB 数据线。若 TT 电机端子尚无抑制电容，可在各电机的两个端子间就近并联 0.1 µF 无极性陶瓷电容。驱动板 VM/GND 的储能电容只能缓解短时波动，无法弥补稳压模块限流。[Pololu 电机干扰排查](https://www.pololu.com/docs/0J15/9)

当前图传版已启用 Flash 崩溃转储。保持电池和摄像头断开，从 UART 接电脑即可读取已保存的转储，无需复现，读取前不要擦除 Flash。空的转储分区不能证明是欠压。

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

图传版使用 Arduino-ESP32 3.3.7 和 ESP32-S3-DevKitC-1-N16R8。构建脚本从本机 `C:/esp/v5.5.5/esp-idf` 编译 USB Host，其他安装位置可设置环境变量 `RC_CAR_IDF_PATH`。首次编译会从乐鑫组件仓库下载并校验 usb_host_uvc 2.6.1，并生成本机的 `firmware/video_wifi.h`。可在此文件修改热点密码。烧录前断开整车电池输出和摄像头，用 USB 转串口（UART）接电脑，在项目目录执行以下命令。

```powershell
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
pio run
pio device list
pio run -t upload --upload-port COMx
pio device monitor --port COMx --baud 115200
```

将 `COMx` 替换为插拔开发板时新增的串口。进入串口监视器后按一下 `RESET`，四驱版正常启动时会打印 `RC-Car-S3 ready. 4WD`。Windows 解压工具包若遇到路径长度限制，可用 `subst` 临时缩短 PlatformIO 项目和缓存路径。

### 使用已编译固件

对于 16 MB Flash、8 MB PSRAM 的 ESP32-S3，可使用[图传四驱 v1.2.1](dist/RC-Car-S3-N16R8-Camera-v1.2.1.bin)、[上一版图传固件](dist/RC-Car-S3-N16R8-Camera.bin)或[原蓝牙四驱版](dist/RC-Car-S3-N16R8.bin)。下方为图传版合并镜像的写法，包含引导程序、分区表和应用。合并镜像会覆盖中间的 NVS 区，需要保留原配置时用上面的 PlatformIO 分段烧录。

```powershell
python -m esptool --chip esp32s3 --port COMx --baud 460800 write-flash --no-progress 0x0 dist/RC-Car-S3-N16R8-Camera-v1.2.1.bin
```

### Arduino IDE（仅蓝牙四驱版）

在开发板管理器安装 Espressif 的 `esp32` 3.3.7。打开 [`RC_Car.ino`](firmware/RC_Car/RC_Car.ino)，选择 `ESP32S3 Dev Module` 或具体板型，将 Flash 大小设为开发板的实际容量，再选择串口上传。代码使用开发板包自带的 BLE 库。

## 微信小程序遥控

1. 在微信开发者工具中导入 [`miniprogram`](miniprogram/) 目录。真机联调使用你有开发权限的小程序 AppID，通过「预览」或「真机调试」在手机微信上打开。可先在有网络时加载小程序，再切到小车热点。
2. 可以先在未连接时拖动圆盘预览。给小车上电，打开手机蓝牙并按微信提示授权，再点击「连接小车」。小程序按服务 UUID 搜索并连接。第一次调试时只开启这一辆。
3. 架起车轮，确认小程序顶部显示 `v1.2.1`，再按住拖动滑杆。上推前进，下拉后退。相对正上方斜推 45° 时，内侧约为外侧 PWM 的 25%。偏到 60° 时，两侧等量反向，进入原地转向。原地转向的最低目标占空比约为 40%，拖远可继续加速。新版固件在电机起步和换向后的 180 ms 内逐渐加到目标，停车仍立即关闭驱动。左、右 PWM 的正负号分别表示向前和向后。中心 10% 范围内和松手时均发送停止指令。
4. 低速确认四只车轮的前进方向。单个轮子反转时，断电后交换该电机的两根线，或修改固件中对应 `Motor` 的最后一个参数。四轮方向确认后再落地试跑。
5. 架空车轮复测急停。拖住滑杆时锁屏、退出小程序或关闭手机蓝牙，确认电机停止驱动。返回后点击「连接小车」重新连接。

如果微信提示蓝牙接口未声明，在对应小程序的「用户隐私保护指引」中完善蓝牙用途声明，再重新联调。

### 连接恢复和停车

松开摇杆、触摸被取消或画面中断时，当前拖动结束。小程序优先发送零速，车端 350 ms 指令超时保护保持开启。前台一条蓝牙写入超过 260 ms 没有回执时，小程序取消当前操控，待原写入结束后发送零速确认。持续无回执或蓝牙意外断开时，前台最多自动尝试重连原车三次。重连成功后须重新拖动。手动断开或退出页面会取消重连。

热点没有互联网，手机系统若提示切换网络，请选择保持连接。固件启动时从 UART 打印版本和复位原因；出现 `(brownout)` 时应检查供电。使用本地 Node.js 可运行 `node --test tests/car-link.test.js tests/video-preview.test.js` 验证通信和停车逻辑。

## BLE 联调

联调时可以用 [nRF Connect for Mobile](https://www.nordicsemi.com/Products/Development-tools/nRF-Connect-for-mobile) 搜索并连接 `RC-Car-S3`，写入单条指令测试电机。完成后断开连接，再用小程序连接。

| 项目 | 值 |
| --- | --- |
| 服务 UUID | `67f6f100-8f27-4c45-92de-7d6e0a420001` |
| 写入特征 UUID | `67f6f101-8f27-4c45-92de-7d6e0a420001` |
| 写入类型 | Write Request（有响应） |
| 指令 | 3 个十六进制字节，`A5` + 左侧两轮占空比 + 右侧两轮占空比 |
| 每侧取值 | 有符号 8 位补码，`-100`～`100`。负数反转，零为滑行 |

写入 `A5 32 32` 时，以 50% 占空比前进，单条指令约 350 ms 后超时。写入 `A5 CE CE` 可测试后退，写入 `A5 00 00` 可停止。连续行驶时，小程序约每 75 ms 重发指令。固件遇到格式错误或超出范围的指令时关闭驱动。

## 参考资料

- [ESP32-S3 USB 引脚和原理图检查清单](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/schematic-checklist.html)
- [Espressif USB Host UVC 2.6.1 驱动及示例](https://components.espressif.com/components/espressif/usb_host_uvc/versions/2.6.1/readme)
- [ESP32-S3-DevKitC-1 引脚与供电说明](https://documentation.espressif.com/api/resource/path/docs/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html)
- [Espressif ESP32-S3 BLE 文档](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-guides/ble/overview.html)
- [TI DRV8833 数据手册](https://www.ti.com/lit/ds/symlink/drv8833.pdf)
- [Pololu DRV8833 载板的接线和电流规格](https://www.pololu.com/product/2130)
