/*
 * STM32 HAL driver derived from Myqfeng's TB6612 driver.
 * XNS_1 uses D1-D3 for the six drive motors and keeps D4 in standby.
 */
#include "tb6612.h"
#include "tim.h"
#include <stdbool.h>
#include <string.h>

/* 每个电机的硬件资源表：一个 PWM 通道、两个方向 GPIO。
 * timer 和两个 port 都保存外设对象的地址，因而可用同一套函数控制六路电机。 */
typedef struct {
    TIM_HandleTypeDef *timer;
    uint32_t pwm;
    GPIO_TypeDef *in1_port;
    uint16_t in1;
    GPIO_TypeDef *in2_port;
    uint16_t in2;
} MotorOutput;

/* ## 是预处理器的标记拼接运算符，例如 M##1##_IN1_Pin 展开为 M1_IN1_Pin。 */
#define MOTOR_OUTPUT(n, timer, ch) \
    {&(timer), (ch), M##n##_IN1_GPIO_Port, M##n##_IN1_Pin, \
                    M##n##_IN2_GPIO_Port, M##n##_IN2_Pin}

/* F407 主控端：M1~M4 使用 TIM1，M5~M6 使用 TIM4；每路 PWM 独立控制占空比。 */
static const MotorOutput outputs[TB6612_CHANNELS] = {
    MOTOR_OUTPUT(1, htim1, TIM_CHANNEL_1),
    MOTOR_OUTPUT(2, htim1, TIM_CHANNEL_2),
    MOTOR_OUTPUT(3, htim1, TIM_CHANNEL_3),
    MOTOR_OUTPUT(4, htim1, TIM_CHANNEL_4),
    MOTOR_OUTPUT(5, htim4, TIM_CHANNEL_1),
    MOTOR_OUTPUT(6, htim4, TIM_CHANNEL_2),
};

/* 一枚 TB6612 有两路 H 桥，共用 STBY。D4 未用于当前六轮控制，停止时也关闭。 */
static const struct {
    GPIO_TypeDef *port;
    uint16_t pin;
} standby[] = {
    {D1_STBY_GPIO_Port, D1_STBY_Pin},
    {D2_STBY_GPIO_Port, D2_STBY_Pin},
    {D3_STBY_GPIO_Port, D3_STBY_Pin},
    {D4_STBY_GPIO_Port, D4_STBY_Pin},
};

static int8_t target[TB6612_CHANNELS];           /* 目标有符号占空比，-100~100。 */
static int8_t active_direction[TB6612_CHANNELS]; /* 当前方向：-1、0、+1。 */
static uint32_t off_since[TB6612_CHANNELS];       /* 最近一次由运行变为关闭的时刻，ms。 */

static void coast(unsigned channel, uint32_t now)
{
    /* coast 表示滑行：先清 PWM，再将两根方向脚置低，最后设置连续高 PWM。
     * 在 STBY 有效时，这个 TB6612 组合为高阻 STOP；关 STBY 则整片待机。 */
    const MotorOutput *out = &outputs[channel];
    /* IN1=IN2=low and PWM high selects high-impedance STOP on an active bridge. */
    __HAL_TIM_SET_COMPARE(out->timer, out->pwm, 0);
    HAL_GPIO_WritePin(out->in1_port, out->in1, GPIO_PIN_RESET);
    HAL_GPIO_WritePin(out->in2_port, out->in2, GPIO_PIN_RESET);
    __HAL_TIM_SET_COMPARE(out->timer, out->pwm, __HAL_TIM_GET_AUTORELOAD(out->timer) + 1U);
    if (active_direction[channel] != 0) { /* 只在首次停止时记录时间，避免每次轮询重置等待。 */
        off_since[channel] = now;
    }
    active_direction[channel] = 0;
}

void TB6612_Init(void)
{
    /* 安全初值为停止，随后逐路启动配置好的定时器 PWM。 */
    TB6612_Stop();
    for (unsigned i = 0; i < TB6612_CHANNELS; ++i) {
        const MotorOutput *out = &outputs[i];
        if (HAL_TIM_PWM_Start(out->timer, out->pwm) != HAL_OK) {
            Error_Handler();
        }
        /* 关闭 CCR 预装载，使换向/停机设置即时生效；ARR+1 表示整周期高电平。 */
        __HAL_TIM_DISABLE_OCxPRELOAD(out->timer, out->pwm);
        __HAL_TIM_SET_COMPARE(out->timer, out->pwm, __HAL_TIM_GET_AUTORELOAD(out->timer) + 1U);
    }
}

void TB6612_Set(const int8_t duty[TB6612_CHANNELS])
{
    /* 复制六个目标值到本地数组；调用者的数组无需长期存在。Poll 再执行硬件更新。 */
    memcpy(target, duty, sizeof(target));
}

void TB6612_Stop(void)
{
    /* 先降低全部 STBY，再清零目标并复位每一路方向，避免继续驱动。 */
    for (unsigned i = 0; i < sizeof(standby) / sizeof(standby[0]); ++i) {
        HAL_GPIO_WritePin(standby[i].port, standby[i].pin, GPIO_PIN_RESET);
    }
    memset(target, 0, sizeof(target));
    const uint32_t now = HAL_GetTick();
    for (unsigned i = 0; i < TB6612_CHANNELS; ++i) {
        coast(i, now);
    }
}

static void update_motor(unsigned channel, uint32_t now)
{
    const MotorOutput *out = &outputs[channel];
    /* C 中比较表达式为 0 或 1，此运算将目标符号变成 +1、-1 或 0。 */
    const int8_t direction = (target[channel] > 0) - (target[channel] < 0);
    if (active_direction[channel] != direction) {
        if (active_direction[channel] != 0) { /* 当前仍在运行时，先停止通道。 */
            coast(channel, now);
        }
        /* 目标为停止，或未经过 5 ms 换向间隔，直接返回本轮，不阻塞主循环。 */
        if (direction == 0 || now - off_since[channel] < TB6612_REVERSE_PAUSE_MS) {
            return;
        }
        /* 正向 IN1=1/IN2=0，反向 IN1=0/IN2=1；改变 GPIO 前先清 PWM。 */
        __HAL_TIM_SET_COMPARE(out->timer, out->pwm, 0);
        HAL_GPIO_WritePin(out->in1_port, out->in1, direction > 0 ? GPIO_PIN_SET : GPIO_PIN_RESET);
        HAL_GPIO_WritePin(out->in2_port, out->in2, direction < 0 ? GPIO_PIN_SET : GPIO_PIN_RESET);
        active_direction[channel] = direction;
    }
    if (direction != 0) {
        /* ARR=3599 时每周期 3600 个计数，例如 |40%| 对应 CCR=1440。 */
        const uint32_t period = __HAL_TIM_GET_AUTORELOAD(out->timer) + 1U;
        const uint32_t ticks = period * (unsigned)(target[channel] * direction) / 100U;
        __HAL_TIM_SET_COMPARE(out->timer, out->pwm, ticks);
    }
}

void TB6612_Poll(void)
{
    const uint32_t now = HAL_GetTick();
    /* 以每两路为一组，i=0、2、4 分别对应 D1、D2、D3。 */
    for (unsigned i = 0; i < TB6612_CHANNELS; i += 2) {
        const unsigned driver = i / 2U;
        if (target[i] == 0 && target[i + 1] == 0) {
            HAL_GPIO_WritePin(standby[driver].port, standby[driver].pin, GPIO_PIN_RESET);
        }
        update_motor(i, now);
        update_motor(i + 1, now);
        /* 任一电机已具备有效运行方向，才使能这一组 H 桥；另一通道仍可独立滑行。 */
        if (active_direction[i] != 0 || active_direction[i + 1] != 0) {
            HAL_GPIO_WritePin(standby[driver].port, standby[driver].pin, GPIO_PIN_SET);
        }
    }
}
