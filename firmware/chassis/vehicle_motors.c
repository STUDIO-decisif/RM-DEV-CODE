#include "vehicle_motors.h"
#include "tb6612.h"
#include "tim.h"
#include <stdbool.h>

/* 编译期断言：整车轮数与 TB6612 模块的六路数量必须一致。 */
_Static_assert((int)VEHICLE_WHEELS == (int)TB6612_CHANNELS, "wheel count mismatch");

/* 爬升电机 M9/M10 使用 AT8236，每路由两个 PWM 输入控制正反转。
 * 分别使用 TIM9 和 TIM12，正转时仅 IN1 输出 PWM，反转时仅 IN2 输出 PWM。 */
static const struct {
    TIM_HandleTypeDef *timer;
    uint32_t in1;
    uint32_t in2;
} lift[VEHICLE_LIFT_MOTORS] = {
    {&htim9, TIM_CHANNEL_1, TIM_CHANNEL_2},  /* M9 / A: PE5/PE6 */
    {&htim12, TIM_CHANNEL_1, TIM_CHANNEL_2}, /* M10 / B: PB14/PB15 */
};

static int8_t lift_target[VEHICLE_LIFT_MOTORS];      /* 目标占空比。 */
static int8_t lift_direction[VEHICLE_LIFT_MOTORS];   /* 当前实际设置的方向。 */
static uint32_t lift_off_since[VEHICLE_LIFT_MOTORS]; /* 最近一次停止的时间，供换向延时。 */

static void lift_off(unsigned motor)
{
    /* 同时将两路 CCR 清零，停止该电机驱动；首次停下时记录时间。 */
    __HAL_TIM_SET_COMPARE(lift[motor].timer, lift[motor].in1, 0);
    __HAL_TIM_SET_COMPARE(lift[motor].timer, lift[motor].in2, 0);
    if (lift_direction[motor] != 0) {
        lift_off_since[motor] = HAL_GetTick();
    }
    lift_direction[motor] = 0;
}

void VehicleMotors_Init(void)
{
    /* 统一初始化六路底盘轮与两路爬升，先确保爬升输出为零再启动 PWM。 */
    TB6612_Init();
    for (unsigned i = 0; i < VEHICLE_LIFT_MOTORS; ++i) {
        lift_off(i);
        if (HAL_TIM_PWM_Start(lift[i].timer, lift[i].in1) != HAL_OK ||
            HAL_TIM_PWM_Start(lift[i].timer, lift[i].in2) != HAL_OK) {
            Error_Handler();
        }
        __HAL_TIM_DISABLE_OCxPRELOAD(lift[i].timer, lift[i].in1);
        __HAL_TIM_DISABLE_OCxPRELOAD(lift[i].timer, lift[i].in2);
    }
}

void VehicleMotors_Set(const int8_t duty[VEHICLE_MOTORS])
{
    TB6612_Set(duty); /* 数组形参本质是指针，TB6612 只复制前六个元素。 */
    const int8_t first = duty[VEHICLE_WHEELS];
    const int8_t second = duty[VEHICLE_WHEELS + 1];
    /* 两个爬升电机属于同一联动机构，任一目标为零时都停止。 */
    if (first == 0 || second == 0) {
        lift_target[0] = 0;
        lift_target[1] = 0;
    } else {
        lift_target[0] = first;
        lift_target[1] = second;
    }
}

void VehicleMotors_Stop(void)
{
    /* 整车停机入口：底盘 STBY 关闭，两个爬升目标和输出清零。 */
    TB6612_Stop();
    for (unsigned i = 0; i < VEHICLE_LIFT_MOTORS; ++i) {
        lift_target[i] = 0;
        lift_off(i);
    }
}

void VehicleMotors_Poll(void)
{
    /* 主循环调度六轮，同时计算两路爬升的目标方向。 */
    TB6612_Poll();
    const uint32_t now = HAL_GetTick();
    int8_t direction[VEHICLE_LIFT_MOTORS];
    bool change_direction = false;
    for (unsigned i = 0; i < VEHICLE_LIFT_MOTORS; ++i) {
        direction[i] = (lift_target[i] > 0) - (lift_target[i] < 0);
        /* 任何一侧运行中变更方向，都触发联动停机。 */
        change_direction |= lift_direction[i] != 0 && lift_direction[i] != direction[i];
    }

    /* 换向先让两侧停止；目标为零时保持关闭。 */
    if (change_direction || direction[0] == 0) {
        lift_off(0);
        lift_off(1);
        return;
    }
    for (unsigned i = 0; i < VEHICLE_LIFT_MOTORS; ++i) {
        /* 任意一侧尚未达到 5 ms 等待时间，则两侧都等下一轮。 */
        if (lift_direction[i] == 0 && now - lift_off_since[i] < TB6612_REVERSE_PAUSE_MS) {
            return;
        }
    }
    for (unsigned i = 0; i < VEHICLE_LIFT_MOTORS; ++i) {
        TIM_HandleTypeDef *timer = lift[i].timer;
        const uint32_t period = __HAL_TIM_GET_AUTORELOAD(timer) + 1U;
        /* 乘以符号方向得到非负幅值，再按 ARR+1 比例换算 CCR。 */
        const uint32_t ticks = period * (unsigned)(lift_target[i] * direction[i]) / 100U;
        const bool forward = direction[i] > 0;
        __HAL_TIM_SET_COMPARE(timer, lift[i].in1, forward ? ticks : 0);
        __HAL_TIM_SET_COMPARE(timer, lift[i].in2, forward ? 0 : ticks);
        lift_direction[i] = direction[i];
    }
}
