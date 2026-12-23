# RM DEV CODE · MENG CTRL v1.3

**STUDIO Décisif · 蒙的全队**

[English](README.md) | [固件源码](firmware/) | [网页控制台](web/index.html)

本项目是基于 STM32F407VET6 的 RoboMaster 校内赛整车控制程序。网页负责底盘混控、机械臂运动算法与操作交互，STM32 负责电机和舵机 PWM 输出、通信校验及停机保护。本仓库中的网页与固件共同构成 v1.3 发布版本。

## 一、目录结构

```text
firmware/
├── XNS_1/       STM32CubeMX、HAL、CMake 和 VS Code 主控工程
├── chassis/     TB6612 与 AT8236 底盘电机驱动
└── XNS_1.hex    可直接烧录的 F407 固件
web/
├── index.html   MENG CTRL v1.3 网页入口
├── *.js         操控、运动学、PWM 插值与蓝牙通信
├── *.css        界面样式
├── assets/      品牌原图
└── fonts/       字体及许可文件
README.md        英文烧录和操作说明
README.zh-CN.md  中文烧录和操作说明
```

主控工程依赖同级 `chassis/` 目录，编译时请将两者共同保留在 `firmware/` 中。

## 二、固件烧录步骤

### 准备设备与软件

- STM32F407VET6 主控板和 ST-LINK 下载调试器。
- STM32CubeProgrammer 烧录软件。[官方下载](https://www.st.com/en/development-tools/stm32cubeprog.html)
- 适合目标板的供电和共地连接。烧录前支撑好机械臂和小车，关闭动力电源。

### 方法 A · 使用现成 HEX 烧录

1. 按实际主控板标识接好 ST-LINK 的 SWDIO、SWCLK、GND 以及调试器需要的目标电压参考。若有 NRST，也可接入硬件复位线。为主控提供额定电源。
2. 打开 STM32CubeProgrammer，选择 **ST-LINK / SWD** 并点击 **Connect**。确认识别为 STM32F407 系列芯片并核对 Flash 容量。如果保护状态不明，应先查看 Option Bytes。对受保护的主控进行解保护可能清除已有数据。
3. 在 **Erasing & Programming** 界面选择 [`firmware/XNS_1.hex`](firmware/XNS_1.hex)，启用烧录后校验。HEX 文件已包含烧录地址，内部 Flash 起始地址为 `0x08000000`。
4. 点击 **Start Programming**，等待下载及校验成功。
5. 复位主控，确认 BOOT0 选择正常 Flash 启动。在机构受到支撑并准备好测试后，再恢复动力供电。

也可以在系统 PATH 已包含 STM32CubeProgrammer CLI 的情况下，从仓库根目录使用下列命令。

```powershell
STM32_Programmer_CLI -l stlink
STM32_Programmer_CLI -c port=SWD mode=HOTPLUG freq=1000 -ob displ
STM32_Programmer_CLI -c port=SWD freq=1000 -w firmware/XNS_1.hex -v -rst
```

前两条命令识别调试器与目标保护状态，第三条写入固件、校验并复位主控。详细工具说明见 [STM32CubeProgrammer 官方文档](https://dev.st.com/stm32cube-docs/prog/latest/en/index.html)。

### 方法 B · 从源码重新编译

安装 CMake 3.22 或以上版本、Ninja 和 GNU Arm Embedded 工具链（`arm-none-eabi-gcc`、`arm-none-eabi-objcopy`），并使相关命令可在 PATH 中使用。如使用 VS Code，请直接打开 `firmware/XNS_1` 作为工作区。

在仓库根目录打开终端，依次执行：

```powershell
Set-Location firmware/XNS_1
cmake --preset Debug
cmake --build --preset Debug --target XNS_1
arm-none-eabi-objcopy -O ihex build/Debug/XNS_1.elf ../XNS_1.hex
```

编译会使用同级 `chassis/` 中的 `tb6612.c` 和 `vehicle_motors.c`。生成的 `firmware/XNS_1.hex` 可按照方法 A 烧录。工程内的 VS Code 调试配置使用 STM32Cube 的 ST-LINK GDB Server 扩展，命令行编译可独立完成。

## 三、打开网页并连接蓝牙

1. 在电脑系统中配对 JDY-31 蓝牙 SPP 模块，识别其对应的出站蓝牙串口。接线为 STM32 USART3 TX（PD8）接模块 RXD，USART3 RX（PD9）接模块 TXD，正确供电并共地。
2. 使用支持 Web Serial 的桌面 Chrome 或 Edge 打开 [`web/index.html`](web/index.html)。网页可离线浏览。也可在仓库根目录执行 `python -m http.server 8000 --directory web`，然后访问 `http://localhost:8000`。
3. 点击 **Connect Bluetooth**，选择对应的 JDY-31 串口并等待握手完成。若串口被其他程序占用，先关闭相应连接。
4. 核对舵机标定和机械行程。准备操控底盘后，点击 **Enable Motors**。从适当的功率和速度设置开始测试。

网页通过 [Web Serial API](https://developer.chrome.com/docs/capabilities/serial) 与系统串口通信，实车控制需要系统支持蓝牙 SPP 并授予网页串口访问权限。

## 四、网页操作功能

### 底盘与爬升

| 控制方式 | 功能 |
| --- | --- |
| 左下角全向摇杆 / W A S D | 控制底盘平移，键盘默认以一半速度行驶。 |
| Shift | 点按切换全速，按住时临时加速。 |
| 右下角十字摇杆 / 左右方向键 | 原地转向，可与平移同时操作。 |
| 爬升模式 / 上下方向键 | 控制 M9、M10 联动爬升，上下方向键自动切换对应模式。 |
| 松开摇杆或按键 | 对应的运动指令归零。 |
| Enable Motors / Disable Motors | 使能或停止电机驱动。 |
| Stop | 取消待执行的机械臂动作并退出电机使能。 |

右下角摇杆每次只操作当前选中的转向或爬升轴。实际方向需要根据接线、轮组朝向和电机符号设置核对。占空比栏显示发送指令，未连接或未使能时显示零。

### 机械臂与舵机

| 控制方式 | 功能 |
| --- | --- |
| 左上角旋钮 / Q、E | S3 机械臂底座旋转，优先恢复可用的历史 PWM 参考，其次使用网页缓存，最后采用默认位置。 |
| XY 工作区 / I J K L | 拖动或微调机械臂末端，I/K 控制 Y 上下，J/L 控制 X 前后。网页按照运动学模型预估姿态。 |
| X 与 Y 滑块 | 固定一轴、调节另一轴。 |
| Shoulder / Elbow 滑块 | 直接设定 S1 大臂和 S2 小臂 PWM 目标。 |
| Gripper 滑块 / 1、2 | 增加或减少 S4 PWM，实际开合方向取决于舵机安装及配置。 |
| Bucket 滑块 / 9、0 | 增加或减少 S5 翻斗 PWM。 |
| Direct Servo | 读取 PWM 指令值，逐路发送目标用于调试，Off 撤掉对应舵机 PWM。 |
| Disable Servo / Enable Servo | 撤掉全部五路舵机 PWM，或重新允许舵机控制。释放保持扭矩前应支撑机构。 |

### 快捷姿态按钮

| 按钮 | S1（µs） | S2（µs） |
| --- | ---: | ---: |
| LOW 低矿 | 1320 | 1560 |
| MID 中矿 | 1500 | 1010 |
| HIGH 高矿 | 1950 | 500 |
| POSE 自定义姿态 | 1440 | 1160 |
| HOME 默认复位参考 | 1880 | 1320 |

四个作业快捷按钮共用 **Mineral Preset Speed** 设置，HOME 使用 450 µs/s 独立速度上限。机械臂首次恢复输出时以已有或配置中的 PWM 为参考起点。实际安装的机械行程需确认，PWM 参考代表指令位置的估算。

### 右上角三点设置

| 设置项 | 默认值或操作内容 |
| --- | --- |
| Max Drive PWM | 底盘最大占空比，默认 40%，范围 1–100% |
| Max Climb PWM | 爬升最大占空比，默认 25%，范围 1–100% |
| Mineral Preset Speed | 快捷动作速度，默认 900 µs/s，范围 200–3000 µs/s |
| Shoulder / Elbow PWM Speed | 大小臂手动控制速度，默认各 1800 µs/s |
| Arm Base Speed | 底座速度，默认 900 µs/s |
| Gripper PWM Speed | 夹爪速度，默认 1100 µs/s |
| Bucket PWM Speed | 翻斗速度，默认 600 µs/s |
| Joystick Transparency | 摇杆视觉透明度 |
| Vehicle Settings | 轮位、电机方向、增益、舵机通道、行程及初始 PWM |
| Arm calibration | 展开 XY 控制面板后配置机械尺寸和 PWM 角度映射 |
| Full Screen | 全屏操作 |

S3 默认范围为 500–2500 µs，S4 为 1150–2110 µs，S5 为 930–2030 µs。S5 使用 STM32 板端 1 µs 精度插值与加减速控制。实际舵机行程必须与各机械机构相匹配。网页会在本设备的浏览器及相应页面来源下保存设置。

## 五、硬件接口和保护逻辑

| 输出 | 主控引脚与定时器 |
| --- | --- |
| M1–M4 | PE9、PE11、PE13、PE14 / TIM1 CH1–4 |
| M5–M6 | PD12、PD13 / TIM4 CH1–2 |
| M9（AT8236 A 路控制） | PE5、PE6 / TIM9 CH1–2 |
| M10（AT8236 B 路控制） | PB14、PB15 / TIM12 CH1–2 |
| S1–S3 | PA6、PA7、PB0 / TIM3 CH1–3 |
| S4–S5 | PA2、PA3 / TIM2 CH3–4 |

基于 72 MHz 的定时器时钟，电机 PWM 配置为 20 kHz，舵机 PWM 为 50 Hz。M7/M8 作为保留资源。实车接线前应核对 PCB 版本、端子名称、电机方向和供电电压。

- 整车握手完成并接收首帧全零指令后，固件才接受电机动作指令。电机帧含有序号及 CRC-8 校验。
- 超过 250 ms 收不到有效电机帧时，固件关闭底盘、爬升及舵机 PWM。独立看门狗（IWDG）在 `XNS_1.ioc` 中配置，由 CubeMX 生成的 `Core/Src/iwdg.c` 初始化。LSI 标称时钟 32 kHz，预分频 16，重装载值 999，超时约 500 ms。主循环中两项控制任务均返回且系统时基推进时，调用 `HAL_IWDG_Refresh(&hiwdg)` 喂狗。
- 网页发送舵机目标和速度，STM32 返回 `V OK` 表示接受指令，并在板端进行插值。`READ:n` 返回 PWM 比较寄存器的指令值。固件尚未建立外部真实关节角度反馈。
- 关闭舵机 PWM 可能释放其保持扭矩，尤其应注意有承重的机械臂和爬升机构的支撑状态。

## 六、常见问题

| 现象 | 排查方向 |
| --- | --- |
| ST-LINK 连接失败 | 主控供电、共地、调试器连接、SWD 接线以及芯片保护状态。 |
| 烧录或校验失败 | 目标型号、所选 HEX 文件、通信和 Option Bytes 状态。 |
| 蓝牙响应超时 | JDY-31 配对、出站串口、串口占用、TX/RX 交叉接线及固件版本。 |
| 舵机首次移动至意外位置 | 核对当前机械姿态、标定、历史 PWM、行程和安装方向。 |
| 占空比变化但电机不转 | 检查实际动力供电、驱动器输入输出、接线与负载。 |
| 大臂或翻斗带载抖动 | 检查 PWM 波形、机械机构惯性、间隙与舵机控制响应。 |

本版本包含可复现编译的源码及 HEX。编译通过、烧录校验和实车动作分别需要对应的验证依据，实际带载运动和机械行程以装车测试为准。

STM32 HAL 与 CMSIS 保留原厂版权信息及已有许可文件，Raleway 字体的 OFL 许可文件位于 `web/fonts/`。
