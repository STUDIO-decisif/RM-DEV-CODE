# RM DEV CODE · MENG CTRL v1.3

**STUDIO Décisif · 蒙的全队**

[简体中文](README.zh-CN.md) | [Firmware](firmware/) | [Web controller](web/index.html)

RoboMaster competition vehicle control software for the STM32F407VET6. The browser handles the driving and arm-control interface, while the STM32 executes motor and servo PWM, communication checks, and stop protection. The paired browser and firmware in this repository form the v1.3 release.

## 1. Repository layout

```text
firmware/
├── XNS_1/       STM32CubeMX, HAL, CMake and VS Code project
├── chassis/     TB6612 and AT8236 motor drivers
└── XNS_1.hex    Compiled F407 firmware for flashing
web/
├── index.html   MENG CTRL v1.3 entry point
├── *.js         Controls, kinematics, PWM motion and Bluetooth protocol
├── *.css        Interface styles
├── assets/      Original brand artwork
└── fonts/       Typeface and license
README.md        English flashing and operation guide
README.zh-CN.md  Chinese flashing and operation guide
```

The firmware project references its sibling `chassis/` directory. Keep both under `firmware/` when building.

## 2. Flash the firmware

### Equipment and software

- STM32F407VET6 target board and ST-LINK debugger/programmer.
- STM32CubeProgrammer for writing and verifying firmware. [Official download](https://www.st.com/en/development-tools/stm32cubeprog.html)
- A suitable target-board power supply and common ground between the probe and target. Support the robot and arm and keep the motor drive power disabled during programming.

### Method A — ready-to-flash HEX using STM32CubeProgrammer

1. Connect the ST-LINK to the target SWD interface using SWDIO, SWCLK, GND and voltage reference as required by the probe. If NRST is available, connect it for hardware reset. Consult the markings on your actual board. Power the target at its rated voltage.
2. Open STM32CubeProgrammer, choose **ST-LINK / SWD**, then click **Connect**. Confirm the detected STM32F407-family device and flash capacity. Check the option bytes if the target's protection state is uncertain. Programming a protected device may require separate authorization and can erase its existing content.
3. Open **Erasing & Programming**, select [`firmware/XNS_1.hex`](firmware/XNS_1.hex), and enable verification after programming. The HEX contains the destination addresses, starting at internal flash address `0x08000000`.
4. Click **Start Programming** and wait for download and verification to succeed.
5. Reset the target and make sure BOOT0 selects normal Flash boot. Reconnect the robot's drive power only when ready for a controlled test.

The equivalent command, run from the repository root with the CubeProgrammer CLI available in `PATH`, is:

```powershell
STM32_Programmer_CLI -l stlink
STM32_Programmer_CLI -c port=SWD mode=HOTPLUG freq=1000 -ob displ
STM32_Programmer_CLI -c port=SWD freq=1000 -w firmware/XNS_1.hex -v -rst
```

The first two commands enumerate the probe and inspect option bytes. The last command writes, verifies, and resets the target. See the [STM32CubeProgrammer documentation](https://dev.st.com/stm32cube-docs/prog/latest/en/index.html).

### Method B — rebuild from source

Install CMake 3.22 or later, Ninja, and the GNU Arm Embedded toolchain (`arm-none-eabi-gcc`, `arm-none-eabi-objcopy`). Ensure their executables are available in `PATH`. Open `firmware/XNS_1` as the VS Code workspace if using the supplied tasks.

From the repository root:

```powershell
Set-Location firmware/XNS_1
cmake --preset Debug
cmake --build --preset Debug --target XNS_1
arm-none-eabi-objcopy -O ihex build/Debug/XNS_1.elf ../XNS_1.hex
```

The build consumes `firmware/chassis/tb6612.c` and `vehicle_motors.c`. Program the resulting `firmware/XNS_1.hex` with Method A. The optional embedded debug configuration uses the STM32Cube ST-LINK GDB server extension; the build steps themselves only require the toolchain above.

## 3. Open and connect the web controller

1. Pair the computer with the JDY-31 Bluetooth SPP module. Use the outgoing Bluetooth serial port associated with that module. The project hardware connects STM32 USART3 TX (PD8) to module RXD and USART3 RX (PD9) to module TXD, with common ground and the module's rated supply.
2. Open [`web/index.html`](web/index.html) in a desktop version of Chrome or Edge with Web Serial support. The interface can be explored offline. To serve it locally, run `python -m http.server 8000 --directory web` from the repository root, then open `http://localhost:8000`.
3. Click **Connect Bluetooth**, select the JDY-31 serial port, and wait for the handshake. Close other applications that hold the same port.
4. Check servo calibration and mechanical clearances. Click **Enable Motors** when the robot is ready for driving. Begin with manageable power and speed settings.

The browser uses the [Web Serial API](https://developer.chrome.com/docs/capabilities/serial). Operating-system Bluetooth SPP support and serial-port permission are required for real control.

## 4. Web controller controls

### Driving and climbing

| Control | Function |
| --- | --- |
| Lower-left joystick / W A S D | Omnidirectional chassis translation. Keyboard travel uses half speed by default. |
| Shift | Toggle full keyboard speed by tapping, or temporarily boost while held. |
| Lower-right cross joystick / Left, Right arrows | In-place chassis rotation. Can be combined with translation. |
| Climb mode / Up, Down arrows | Drive the linked M9/M10 climbing motors up or down. Arrow keys automatically select the corresponding rotation or climb mode. |
| Release joystick or key | Return the corresponding command to zero. |
| Enable Motors / Disable Motors | Allow or stop motor drive. |
| Stop | Cancel pending arm motion and disable motor drive. |

The right joystick operates along one selected axis at a time. The physical directions depend on wiring, wheel orientation, and configured motor signs. The duty readouts represent transmitted commands; when disconnected or disabled they display zero.

### Arm and servo operations

| Control | Function |
| --- | --- |
| Upper-left rotary dial / Q, E | S3 arm-base rotation. Uses the previous available PWM reference, then the saved browser estimate, then the configured default starting position. |
| XY working-area diagram / I J K L | Drag or jog the arm end point. I/K moves Y up/down; J/L moves X back/forward. The display estimates position using the configured kinematic model. |
| X and Y sliders | Change one coordinate while retaining the other coordinate. |
| Shoulder / Elbow sliders | Directly choose the S1 and S2 PWM targets. |
| Gripper slider / 1, 2 | Increase/decrease S4 target PWM. Actual opening direction depends on the servo configuration. |
| Bucket slider / 9, 0 | Increase/decrease S5 target PWM. |
| Direct Servo | Read commanded PWM and send individual servo targets for calibration. Off disables a channel's PWM. |
| Disable Servo / Enable Servo | Disable all five servo PWM outputs or re-enable servo command entry. Support mechanisms before releasing holding torque. |

### Arm shortcut positions

| Button | S1 (µs) | S2 (µs) |
| --- | ---: | ---: |
| LOW | 1320 | 1560 |
| MID | 1500 | 1010 |
| HIGH | 1950 | 500 |
| POSE | 1440 | 1160 |
| HOME (default reference) | 1880 | 1320 |

The four work presets share **Mineral Preset Speed**. HOME uses a separate 450 µs/s limit. The starting pose is derived from the configured or retained PWM reference. Verify the installed linkage and supported travel before live operation; the PWM reference is an estimate of commanded position.

### Display Settings (three-dot menu)

| Setting | Default / behavior |
| --- | --- |
| Max Drive PWM | 40%, adjustable 1–100% |
| Max Climb PWM | 25%, adjustable 1–100% |
| Mineral Preset Speed | 900 µs/s, adjustable 200–3000 µs/s |
| Shoulder / Elbow PWM Speed | 1800 µs/s each |
| Arm Base Speed | 900 µs/s |
| Gripper PWM Speed | 1100 µs/s |
| Bucket PWM Speed | 600 µs/s |
| Joystick Transparency | Visual joystick opacity |
| Vehicle Settings | Wheel order, motor signs/gains, servo channel assignments, limits and starting pulses |
| Arm calibration | Geometry and PWM angle maps from the expanded XY panel |
| Full Screen | Expand to full-screen control |

The default S3 range is 500–2500 µs, S4 is 1150–2110 µs and S5 is 930–2030 µs. S5 uses board-side 1 µs interpolation with acceleration and braking. The five physical servos require travel limits suitable for their mechanisms. Browser settings are retained locally, and results depend on the browser profile/origin.

## 5. Hardware and protection overview

| Output | MCU pin / timer |
| --- | --- |
| M1–M4 | PE9, PE11, PE13, PE14 / TIM1 CH1–4 |
| M5–M6 | PD12, PD13 / TIM4 CH1–2 |
| M9 (AT8236 A control) | PE5, PE6 / TIM9 CH1–2 |
| M10 (AT8236 B control) | PB14, PB15 / TIM12 CH1–2 |
| S1–S3 | PA6, PA7, PB0 / TIM3 CH1–3 |
| S4–S5 | PA2, PA3 / TIM2 CH3–4 |

Motor PWM is configured at 20 kHz and servo PWM at 50 Hz, based on the 72 MHz timer clock. M7/M8 are reserved. Confirm the actual PCB revision, connector labels, direction wiring and supply voltage before connecting equipment.

- Firmware accepts motor frames only after the vehicle handshake and the initial zero-duty frame. Valid motor frames carry a sequence number and CRC-8.
- A 250 ms motor-frame timeout disables the drive and servo PWM outputs. The independent watchdog (IWDG) is configured in `XNS_1.ioc` and initialized by the CubeMX-generated `Core/Src/iwdg.c`. With the nominal 32 kHz LSI clock, prescaler 16 and reload 999, the timeout is approximately 500 ms. The main loop calls `HAL_IWDG_Refresh(&hiwdg)` after both control tasks return and the system tick advances.
- The browser sends a servo target and rate. `V OK` acknowledges command acceptance and the controller interpolates the PWM locally. `READ:n` returns the programmed PWM compare value. The firmware has no external joint-angle feedback.
- Disabling servo PWM can release holding torque. Check arm and climbing-mechanism support, particularly with a suspended load.

## 6. Troubleshooting

| Symptom | Check |
| --- | --- |
| ST-LINK cannot connect | Target power, common ground, probe connection, SWD wiring and target protection state. |
| Programming or verification fails | The selected target, exact HEX file, communication and option-byte state. |
| Bluetooth response times out | Correct outgoing SPP port, JDY-31 pairing, RX/TX crossover, power and firmware version. |
| Servo moves to an unexpected starting position | Recheck actual joint pose, calibration, PWM reference, limits and direction. |
| Motor duty changes but motor does not turn | Confirm actual drive supply, motor-driver inputs and output, wiring and load. |
| Arm or bucket oscillates under load | Check the actual PWM signal, mechanism inertia, linkage play and servo response. |

The release includes source and a reproducible build. Successful compilation or flash verification establishes the corresponding software/programming result. Loaded motion and mechanical limits require real vehicle testing.

STM32 HAL and CMSIS source retain the vendor copyright headers and available license files, and Raleway is distributed with its OFL text in `web/fonts/`.
