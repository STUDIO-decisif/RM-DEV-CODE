#include "servo_control.h"
#include "vehicle_link.h"
#include "tim.h"
#include "usart.h"
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

/* 五路舵机控制层，同时负责 USART3 的蓝牙文本接收、命令分发和 PWM 插值。
 * TIM2/TIM3 已配置为 1 MHz 计数、20 ms 周期，因此 CCR 的单位也是 us。 */
enum {
    PERIOD_US = 20000,
    MIN_US = 500,
    MAX_US = 2500,
    STEP_US = 10,
    BUCKET_AXIS = 4,       /* 数组下标从 0 开始，下标 4 对应 S5 翻斗。 */
    BUCKET_MIN_US = 930,
    BUCKET_MAX_US = 2030,
    BUCKET_ACCELERATION = 2000, /* 翻斗脉宽指令的加速度，us/s^2。 */
    PROBE_SLOT_MS = 320         /* 每个尝试波特率停留 320 ms。 */
};

static const uint32_t baud_rates[] = {9600, 115200, 38400, 19200, 57600}; /* 循环尝试的波特率。 */
static unsigned baud_index;       /* 当前波特率在数组中的下标。 */
static uint32_t baud_started;     /* 这一轮波特率探测的开始时刻，ms。 */
static bool baud_locked;          /* 正确握手后锁定波特率。 */
static bool servo_timers_ready;   /* PWM 通道是否准备就绪。 */
static char line[32];              /* 一行文本，最多 31 个有效字符 + '\0'。 */
static unsigned line_length;      /* 已接收的有效字符数。 */
static bool discard_line;          /* 当前行出错，丢弃到下一个换行符。 */


/* 结构体封装舵机所用定时器句柄地址和 HAL 通道编号。 */
typedef struct {
    TIM_HandleTypeDef *timer;
    uint32_t channel;
} ServoOutput;

/* 通过数组查表统一控制五路 PWM；Sn 的编号转换为 n-1 的数组下标。 */
static const ServoOutput servo_outputs[] = {
    {&htim3, TIM_CHANNEL_1}, /* S1 PA6 */
    {&htim3, TIM_CHANNEL_2}, /* S2 PA7 */
    {&htim3, TIM_CHANNEL_3}, /* S3 PB0 */
    {&htim2, TIM_CHANNEL_3}, /* S4 PA2 */
    {&htim2, TIM_CHANNEL_4}  /* S5 PA3 */
};

/* 本地插值以主控的 ms 时基逐渐改变 CCR，不需要手机逐点发送。 */
static uint16_t slew_target[5], slew_rate[5]; /* 目标脉宽(us)、变化速率(us/s)，rate=0 表示未运行。 */
static uint32_t slew_credit[5], slew_time;   /* 保存整数步进的余量，以及上次更新时间。 */
/* 保存失能前最后一次非零 PWM 指令，仅为估计参考，MCU 复位后丢失。 */
static uint16_t last_pwm[5];
static uint32_t bucket_speed;     /* 翻斗当前脉宽变化速率，us/s。 */
static int8_t bucket_direction;  /* 翻斗指令运动方向，-1/0/+1。 */

static void cancel_slew(unsigned axis)
{
    /* 取消该轴的后续插值，不修改当前 CCR；翻斗还要清速度与方向。 */
    slew_rate[axis] = 0;
    slew_credit[axis] = 0;
    if (axis == BUCKET_AXIS) {
        bucket_speed = 0;
        bucket_direction = 0;
    }
}

static bool pulse_in_range(unsigned axis, unsigned pulse)
{
    /* 通用舵机按 500~2500 us 保护，S5 翻斗另外使用 930~2030 us 范围。 */
    if (axis == BUCKET_AXIS) return pulse >= BUCKET_MIN_US && pulse <= BUCKET_MAX_US;
    return pulse >= MIN_US && pulse <= MAX_US;
}

/* 整数平方根，计算 floor(sqrt(value))，用于翻斗减速速度估计。
 * 从最大的 4 的幂开始，每次移两位，逐步确定平方根的二进制位。 */
static uint32_t integer_sqrt(uint32_t value)
{
    uint32_t result = 0;
    uint32_t bit = 1UL << 30; /* 2^30 是 uint32_t 范围内最大的 4 的整数幂。 */
    while (bit > value) bit >>= 2;
    while (bit) {
        if (value >= result + bit) {
            value -= result + bit;
            result = (result >> 1) + bit;
        } else {
            result >>= 1;
        }
        bit >>= 2;
    }
    return result;
}

static unsigned bucket_step(unsigned current, unsigned target, uint32_t elapsed)
{
    /* 计算本轮翻斗的 PWM 增量：先考虑运动方向与剩余距离，再按加速度限速。 */
    const int8_t direction = current < target ? 1 : -1;
    const unsigned distance = current < target ? target - current : current - target;
    if (direction != bucket_direction) {
        /* 指令反向时清除之前的速度和余量，从零重新加速。 */
        bucket_direction = direction;
        bucket_speed = 0;
        slew_credit[BUCKET_AXIS] = 0;
    }
    /* 根据 v^2=2*a*d 计算可在剩余脉宽距离内减速到零的速率上限。 */
    const uint32_t braking_rate = integer_sqrt(2U * BUCKET_ACCELERATION * distance);
    uint32_t limit = slew_rate[BUCKET_AXIS];
    if (braking_rate < limit) limit = braking_rate;
    bucket_speed += BUCKET_ACCELERATION * elapsed / 1000U; /* elapsed 单位 ms，需要除以 1000。 */
    if (bucket_speed > limit) bucket_speed = limit;
    /* 累积 us/s * ms，除以 1000 得到整数 us；保留余数，避免小步丢失。 */
    slew_credit[BUCKET_AXIS] += elapsed * bucket_speed;
    const unsigned step = slew_credit[BUCKET_AXIS] / 1000U;
    slew_credit[BUCKET_AXIS] %= 1000U;
    return step;
}

static void slew_poll(void)
{
    /* 非阻塞插值：每当 HAL 时基变化时更新一次，输出仍由硬件 PWM 产生。 */
    uint32_t now = HAL_GetTick();
    uint32_t elapsed = now - slew_time;
    if (!elapsed) return;
    slew_time = now;
    if (elapsed > 20U) elapsed = 20U; /* 主循环短暂延迟后，限制单次 PWM 跳变量。 */
    for (unsigned axis = 0; axis < 5U; ++axis) {
        if (!slew_rate[axis]) continue; /* 此轴没有正在执行的插值目标。 */
        const ServoOutput *output = &servo_outputs[axis];
        /* 从定时器读取当前设置的 CCR（脉宽指令），它不代表舵机实际角度。 */
        unsigned current = __HAL_TIM_GET_COMPARE(output->timer, output->channel);
        unsigned target = slew_target[axis];
        if (current == target) { cancel_slew(axis); continue; }
        if (!current) { /* CCR=0 表示之前停止了 PWM，需要先建立起始指令。 */
            if (axis == BUCKET_AXIS) {
                /* 翻斗优先恢复历史有效脉宽，没有参考时使用允许的下端点。 */
                const unsigned start = pulse_in_range(axis, last_pwm[axis])
                    ? last_pwm[axis] : BUCKET_MIN_US;
                __HAL_TIM_SET_COMPARE(output->timer, output->channel, start);
                continue;
            }
            if (axis < 2U && last_pwm[axis]) {
                __HAL_TIM_SET_COMPARE(output->timer, output->channel, last_pwm[axis]);
                continue;
            }
            /* 其他没有参考的通道直接输出目标脉宽并结束插值；首次动作仍取决于机械位置。 */
            __HAL_TIM_SET_COMPARE(output->timer, output->channel, target);
            cancel_slew(axis);
            continue;
        }
        unsigned step;
        if (axis == BUCKET_AXIS) {
            step = bucket_step(current, target, elapsed);
        } else {
            /* 普通通道按恒速插值，步长为 10 us；累计不足 10 us 的距离。 */
            slew_credit[axis] += elapsed * slew_rate[axis];
            step = (slew_credit[axis] / 10000U) * 10U;
            slew_credit[axis] %= 10000U;
        }
        unsigned distance = current < target ? target - current : current - target;
        if (step > distance) step = distance; /* 末尾限幅，防止越过目标后再反向。 */
        if (step) {
            __HAL_TIM_SET_COMPARE(output->timer, output->channel,
                                  current < target ? current + step : current - step);
        }
    }
}

static int slew_hex(const char *field, unsigned count)
{
    /* 解析固定长度的十六进制字段，逐位乘 16 加新数值，非法字符返回 -1。 */
    unsigned result = 0;
    for (unsigned i = 0; i < count; ++i) {
        char c = field[i];
        if (c >= '0' && c <= '9') result = result * 16U + (unsigned)(c - '0');
        else if (c >= 'A' && c <= 'F') result = result * 16U + (unsigned)(c - 'A' + 10);
        else return -1;
    }
    return (int)result;
}

/* V 帧格式：V + 5 组字段，每组 5 个十六进制字符，总长 26。
 * 每组前两位为 PWM/10，后三位为变化速率/10。
 * 00000 跳过该通道；00001 取消插值并保持当前 PWM。 */

static bool slew_command(void)
{
    int pulse[5], rate[5];
    if (line_length != 26U) return false; /* 固定长度校验，保证下面的指针偏移有效。 */
    for (unsigned i = 0; i < 5U; ++i) {
        pulse[i] = slew_hex(line + 1U + 5U * i, 2U); /* 跳过 V，再按五字符步长定位。 */
        rate[i] = slew_hex(line + 3U + 5U * i, 3U);
        if (pulse[i] == 0 && (rate[i] == 0 || rate[i] == 1)) continue;
        if (pulse[i] < 0 || !pulse_in_range(i, (unsigned)pulse[i] * 10U) || rate[i] < 1 || rate[i] > 400) return false;
    }
    /* 全部通道先通过校验，再统一写入状态，避免一半更新、一半失败。 */
    for (unsigned i = 0; i < 5U; ++i) {
        if (!rate[i]) continue;
        if (!pulse[i]) { cancel_slew(i); continue; }
        slew_target[i] = (uint16_t)(pulse[i] * 10);
        slew_rate[i] = (uint16_t)(rate[i] * 10);
    }
    return true;
}

static void start_uart(unsigned index)
{
    /* 切换串口波特率并重新初始化 USART3；丢掉旧波特率下的半帧。 */
    baud_index = index;
    huart3.Init.BaudRate = baud_rates[index];
    if (HAL_UART_Init(&huart3) != HAL_OK) {
        Error_Handler();
    }
    __HAL_UART_CLEAR_OREFLAG(&huart3);
    line_length = 0;
    discard_line = false;
    baud_started = HAL_GetTick();
}

static void reply(const char *message)
{
    /* strlen 不包含 '\0'。发送最长等待 40 ms，超时或 HAL 错误会触发整车停机。 */
    if (HAL_UART_Transmit(&huart3, (const uint8_t *)message, (uint16_t)strlen(message), 40U) != HAL_OK) {
        VehicleLink_Reset();
    }
}

static void reply_number(unsigned value)
{
    /* 将无符号整数转换为十进制字符串：从末尾向前逐个填入 value%10。
     * 11 字节可容纳 32 位无符号数的最多 10 位十进制数字和 '\0'。 */
    char buffer[11];
    unsigned position = sizeof(buffer) - 1;
    buffer[position] = '\0';
    do {
        buffer[--position] = (char)('0' + value % 10U);
        value /= 10U;
    } while (value);
    reply(buffer + position);
}

/* P 双轴命令的一个字段格式为 n:dddd，例如 1:1500；n 为 1~5。 */
static bool decode_axis(const char *field, unsigned *channel, unsigned *pulse)
{
    if (field[0] < '1' || field[0] > '5' || field[1] != ':') return false;
    *channel = (unsigned)(field[0] - '1'); /* 通过指针输出 0~4 的通道下标。 */
    unsigned value = 0;
    for (unsigned i = 2; i < 6; ++i) {
        if (field[i] < '0' || field[i] > '9') return false;
        value = value * 10U + (unsigned)(field[i] - '0'); /* ASCII 十进制转整数。 */
    }
    if (!pulse_in_range(*channel, value) || value % STEP_US) return false;
    *pulse = value;
    return true;
}

static void process_line(void)
{
    /* 指令已由 poll_uart() 组装并以 '\0' 结尾，从这里开始协议解析和分发。 */
    if (line_length == 13 && memcmp(line, "BT5? ", 5) == 0 &&
        strspn(line + 5, "0123456789ABCDEF") == 8) {
        VehicleLink_Reset(); /* BT5? 加八位十六进制标识，握手后先关闭旧会话。 */
        baud_locked = true;
        reply("F4BT5/1 ");
        reply(line + 5);
        reply(" ");
        reply_number(baud_rates[baud_index]);
        reply("\r\n");
        return;
    }

    if (!baud_locked) { /* 未完成波特率探测/握手时不接受后续业务指令。 */
        return;
    }
    /* 先交给整车协议层尝试处理 CAR?、STOP! 和 D 帧。其余交给舵机协议。 */
    const char *vehicle_reply = VehicleLink_Command(line, line_length);
    if (vehicle_reply != NULL) {
        reply(vehicle_reply);
        return;
    }
    /* XY? / V? / OFF? 是功能探测，网页根据回包选择相应控制功能。 */
    if (strcmp(line, "XY?") == 0) {
        reply("XY/1\r\n");
        return;
    }
    if (strcmp(line, "V?") == 0) {
        reply("V/1\r\n");
        return;
    }
    if (strcmp(line, "OFF?") == 0) {
        reply("OFF/1\r\n");
        return;
    }
    if (strcmp(line, "SOFF") == 0) {
        /* 独立关闭所有舵机 PWM，不需要等待电机通信超时。 */
        ServoControl_Stop();
        reply("SOFF OK\r\n");
        return;
    }
    if (line[0] == 'V') {
        /* 五轴插值命令必须通过整车授权。 */
        if (!VehicleLink_Active()) reply("ERR SYNC\r\n");
        else reply(slew_command() ? "V OK\r\n" : "ERR SLEW\r\n");
        return;
    }
    if (line[0] == 'P') {
        /* 双轴直写命令 P1:1500,2:1320，要求通道不同、字符数正确、脉宽合法。 */
        if (!VehicleLink_Active()) {
            reply("ERR SYNC\r\n");
            return;
        }
        unsigned a, b, pa, pb;
        if (line_length != 14 || line[7] != ',' ||
            !decode_axis(line + 1, &a, &pa) || !decode_axis(line + 8, &b, &pb) || a == b) {
            reply("ERR PAIR\r\n");
            return;
        }
        /* 两个字段均解析成功后取消旧插值，再分别更新对应 CCR。 */
        cancel_slew(a);
        cancel_slew(b);
        __HAL_TIM_SET_COMPARE(servo_outputs[a].timer, servo_outputs[a].channel, pa);
        __HAL_TIM_SET_COMPARE(servo_outputs[b].timer, servo_outputs[b].channel, pb);
        reply("OK ");
        reply(line);
        reply("\r\n");
        return;
    }
    /* REF:n 查询当前非零指令，关闭时返回最后保存的参考脉宽。 */
    bool reference_request = line_length == 5 && memcmp(line, "REF:", 4) == 0;
    if (reference_request) {
        unsigned index = (unsigned)(line[4] - '1');
        if (index < 5U) {
            const ServoOutput *output = &servo_outputs[index];
            unsigned pulse = __HAL_TIM_GET_COMPARE(output->timer, output->channel);
            reply("REF ");
            reply_number(index + 1U);
            reply(" ");
            reply_number(pulse ? pulse : last_pwm[index]);
            reply("\r\n");
        }
        return;
    }
    /* READ:n 读取单通道；Sn:1500 直接设置；Sn:0 关闭该通道 PWM。 */
    bool read_request = line_length == 6 && memcmp(line, "READ:", 5) == 0;
    bool set_request = (line_length == 4 || line_length == 6 || line_length == 7) &&
                       line[0] == 'S' && line[2] == ':' &&
                       strspn(line + 3, "0123456789") == line_length - 3;
    if (!read_request && !set_request) {
        return;
    }

    /* READ:1 中编号在下标 5，S1:1500 中编号在下标 1。 */
    unsigned id = (unsigned)(line[read_request ? 5 : 1] - '0');
    if (id < 1 || id > sizeof(servo_outputs) / sizeof(servo_outputs[0])) {
        return;
    }
    const ServoOutput *output = &servo_outputs[id - 1];
    if (set_request) {
        if (!VehicleLink_Active()) {
            reply("ERR SYNC\r\n");
            return;
        }
        unsigned pulse = 0; /* 将连续数字字符转为实际微秒数。 */
        for (unsigned i = 3; i < line_length; ++i) {
            pulse = pulse * 10 + (unsigned)(line[i] - '0');
        }
        /* 0 表示关闭；其余指令必须在该轴允许范围内且为 10 us 整数步长。 */
        if (pulse != 0U && (!pulse_in_range(id - 1U, pulse) || pulse % STEP_US != 0)) {
            reply("ERR PWM\r\n");
            return;
        }
        unsigned previous = __HAL_TIM_GET_COMPARE(output->timer, output->channel);
        if (previous) last_pwm[id - 1U] = (uint16_t)previous; /* 保存旧 CCR，供以后恢复参考。 */
        cancel_slew(id - 1U);
        __HAL_TIM_SET_COMPARE(output->timer, output->channel, pulse);
    }
    /* 回包字段依次为通道、10 us 步数、脉宽(us)、周期(us)。 */
    unsigned pulse = __HAL_TIM_GET_COMPARE(output->timer, output->channel);
    reply("PWM ");
    reply_number(id);
    reply(" ");
    reply_number(pulse / STEP_US);
    reply(" ");
    reply_number(pulse);
    reply(" ");
    reply_number(PERIOD_US);
    reply("\r\n");
}

static void poll_uart(void)
{
    /* 当前 F407 整车采用 USART3 状态寄存器轮询接收，每次最多取一个字节。
     * ORE=溢出、FE=帧错误、NE=噪声错误、PE=校验错误；RXNE=接收数据寄存器非空。 */
    const uint32_t errors = USART_SR_ORE | USART_SR_FE | USART_SR_NE | USART_SR_PE;
    uint32_t status = huart3.Instance->SR;
    if (!(status & (USART_SR_RXNE | errors))) {
        return;
    }
    uint8_t byte = (uint8_t)huart3.Instance->DR; /* 读取 SR 后再读 DR，取出字节并清相应标志。 */
    if (status & errors) {
        VehicleLink_Reset();
        discard_line = true;
    } else if (byte == '\n') { /* 收到换行，标志一条业务文本完整。 */
        if (!discard_line) {
            if (line_length && line[line_length - 1] == '\r') {
                --line_length;
            }
            line[line_length] = '\0'; /* C 字符串终止符，供 strcmp/strlen 等函数操作。 */
            process_line();
        }
        line_length = 0;
        discard_line = false;
    } else if (byte == 0 || line_length == sizeof(line) - 1) {
        /* 零字节或缓冲区将满：拒绝本行并停机，最后一个位置保留给 '\0'。 */
        if (!discard_line) {
            VehicleLink_Reset();
        }
        discard_line = true;
    } else if (!discard_line) {
        line[line_length++] = (char)byte; /* 写当前下标，然后将长度加一。 */
    }
}

void ServoControl_Init(void)
{
    /* 初始化五路定时器输出，初始 CCR=0；启动串口波特率扫描。 */
    servo_timers_ready = true;
    for (unsigned i = 0; i < sizeof(servo_outputs) / sizeof(servo_outputs[0]); ++i) {
        const ServoOutput *output = &servo_outputs[i];
        __HAL_TIM_SET_COMPARE(output->timer, output->channel, 0);
        if (HAL_TIM_PWM_Start(output->timer, output->channel) != HAL_OK) {
            Error_Handler();
        }
    }
    start_uart(0);
}

void ServoControl_Stop(void)
{
    /* 安全关闭：取消全部插值，记录当前非零参考脉宽，令所有 CCR 为零。 */
    if (!servo_timers_ready) return;
    for (unsigned i = 0; i < 5U; ++i) cancel_slew(i);
    for (unsigned i = 0; i < sizeof(servo_outputs) / sizeof(servo_outputs[0]); ++i) {
        const ServoOutput *output = &servo_outputs[i];
        unsigned pulse = __HAL_TIM_GET_COMPARE(output->timer, output->channel);
        if (pulse) last_pwm[i] = (uint16_t)pulse;
        __HAL_TIM_SET_COMPARE(output->timer, output->channel, 0);
    }
    /* 写 EGR 的 UG 位产生更新事件，使预装载的零 CCR 立即生效，无需等待下个 20 ms 周期。 */
    htim2.Instance->EGR = TIM_EGR_UG;
    htim3.Instance->EGR = TIM_EGR_UG;
}

void ServoControl_Poll(void)
{
    /* 主循环先收数据、再插值；握手成功前继续循环尝试其他波特率。 */
    poll_uart();
    slew_poll();
    if (!baud_locked && HAL_GetTick() - baud_started >= PROBE_SLOT_MS) {
        unsigned next = (baud_index + 1U) % (sizeof(baud_rates) / sizeof(baud_rates[0])); /* 取模循环。 */
        start_uart(next);
    }
}
