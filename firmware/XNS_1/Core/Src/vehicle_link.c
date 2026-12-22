#include "vehicle_link.h"
#include "servo_control.h"
#include "vehicle_motors.h"
#include "main.h"
#include <stdbool.h>
#include <string.h>

/* 整车通信层：接收串口文本指令，验证协议和控制权限，再交给电机层。
 * D 帧正文为 D(1) + 序号(2) + 8 路占空比(16)，共 19 个字符。
 * 正文之后是两位 CRC-8 十六进制字符；换行由串口接收层移除。 */
enum { DRIVE_TIMEOUT_MS = 250, DRIVE_DATA_LENGTH = 3 + VEHICLE_MOTORS * 2 };

static bool initialized;        /* 电机层是否已完成初始化，避免过早操作外设。 */
static bool session;            /* 是否已经通过 CAR? 握手。 */
static bool have_sequence;      /* 是否已经接收并验证了握手后的第一帧。 */
static uint8_t last_sequence;   /* 上一条有效电机帧的序号，范围 0~255。 */
static uint32_t last_update;    /* 上次握手或有效电机帧的时刻，单位 ms。 */

void VehicleLink_Init(void)
{
    /* 先初始化六轮和两路爬升，再允许 Reset 操作电机。 */
    VehicleMotors_Init();
    initialized = true;
}

void VehicleLink_Reset(void)
{
    /* 撤销会话授权、清除序号状态，同时关闭电机及舵机输出。 */
    session = false;
    have_sequence = false;
    if (initialized) {
        VehicleMotors_Stop();
    }
    ServoControl_Stop();
}

bool VehicleLink_Active(void)
{
    /* 握手成功且通过第一帧校验后，才允许动作命令。 */
    return session && have_sequence;
}

void VehicleLink_Poll(void)
{
    /* 无符号时间差允许 HAL_GetTick() 自然回绕；250 ms 未更新有效帧则停机。 */
    if (session && HAL_GetTick() - last_update >= DRIVE_TIMEOUT_MS) {
        VehicleLink_Reset();
    }
    VehicleMotors_Poll();       /* 周期性执行电机目标和换向状态。 */
}

static uint8_t frame_crc(const char *bytes, size_t length)
{
    /* CRC-8：初值 0，多项式 0x07，按 ASCII 字节从高位到低位处理。 */
    uint8_t crc = 0;
    for (size_t i = 0; i < length; ++i) {
        crc ^= (uint8_t)bytes[i]; /* 输入字节先与 CRC 寄存值异或。 */
        for (unsigned bit = 0; bit < 8U; ++bit) {
            /* 检查原最高位，左移一位；最高位为 1 时再异或多项式。转换为 uint8_t 保留低 8 位。 */
            crc = (uint8_t)((crc << 1) ^ (crc & 0x80U ? 0x07U : 0x00U));
        }
    }
    return crc;
}

static int hex_digit(char digit)
{
    /* ASCII 十六进制字符转换为 0~15；非法输入返回 -1。 */
    if (digit >= '0' && digit <= '9') return digit - '0';
    if (digit >= 'A' && digit <= 'F') return digit - 'A' + 10;
    return -1;
}

static int hex_byte(const char *pair)
{
    /* 两位十六进制字符表示 0~255，例如 "64" = 6*16+4 = 100。 */
    const int high = hex_digit(pair[0]);
    const int low = hex_digit(pair[1]);
    return high < 0 || low < 0 ? -1 : high * 16 + low;
}

const char *VehicleLink_Command(const char *line, size_t length)
{
    /* line 已由串口层添加 '\0'；length 不包含行尾和终止符。
     * 静态 ACK 缓冲区在函数返回后依然存在，可安全交给调用者发送。 */
    static char ack[] = "D 00\r\n";
    if (strcmp(line, "STOP!") == 0) {
        /* 主动急停：无需等待通信超时。 */
        VehicleLink_Reset();
        return "STOP OK\r\n";
    }
    if (strcmp(line, "CAR?") == 0) {
        /* 重新握手先撤销原有控制状态，再开启会话；首帧仍需全零。 */
        VehicleLink_Reset();
        session = true;
        last_update = HAL_GetTick();
        return "CAR/1\r\n";
    }
    if (line[0] != 'D') return NULL; /* 交还舵机协议解析器处理其他类型指令。 */
    if (!session) return "ERR SYNC\r\n";
    /* 先判断长度，利用 || 短路避免长度错误时读取越界；CRC 不符则撤销会话。 */
    if (length != DRIVE_DATA_LENGTH + 2U ||
        hex_byte(line + DRIVE_DATA_LENGTH) != frame_crc(line, DRIVE_DATA_LENGTH)) {
        VehicleLink_Reset();
        return "ERR DRIVE\r\n";
    }
    const int sequence = hex_byte(line + 1);
    if (sequence < 0) {
        VehicleLink_Reset();
        return "ERR DRIVE\r\n";
    }

    /* 先完整解析到局部数组，所有数据有效后才改变电机目标。 */
    int8_t duty[VEHICLE_MOTORS];
    bool neutral = true;
    for (unsigned i = 0; i < VEHICLE_MOTORS; ++i) {
        /* 跳过 D 与序号，从第 3 个下标开始，每个电机值占两字符。 */
        const int encoded = hex_byte(line + 3U + 2U * i);
        if (encoded < 0 || encoded > 200) {
            VehicleLink_Reset();
            return "ERR DRIVE\r\n";
        }
        duty[i] = (int8_t)(encoded - 100); /* 0~200 还原为 -100~100% 有符号占空比。 */
        neutral &= duty[i] == 0;           /* 逐项判断是否为全零目标。 */
    }
    /* 首帧必须全零，随后序号必须连续。uint8_t 转换允许 255 -> 0 回绕。 */
    if (have_sequence ? (uint8_t)(sequence - last_sequence) != 1U : !neutral) {
        VehicleLink_Reset();
        return "ERR SYNC\r\n";
    }
    /* 通过全部校验后才交给执行层；全零命令立即停止电机。 */
    VehicleMotors_Set(duty);
    if (neutral) {
        VehicleMotors_Stop();
    }
    /* 仅成功处理后才记录序号、刷新心跳并回传同一序号的 ACK。 */
    have_sequence = true;
    last_sequence = (uint8_t)sequence;
    last_update = HAL_GetTick();
    ack[2] = line[1];
    ack[3] = line[2];
    return ack;
}
