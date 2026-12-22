#ifndef VEHICLE_MOTORS_H
#define VEHICLE_MOTORS_H

#include <stdint.h>

/* 整车目标数组按底盘六轮 M1~M6、爬升 M9/M10 排列，一共 8 路。 */
enum { VEHICLE_WHEELS = 6, VEHICLE_LIFT_MOTORS = 2, VEHICLE_MOTORS = 8 };

void VehicleMotors_Init(void);                                  /* 初始化两种电机驱动。 */
void VehicleMotors_Set(const int8_t duty[VEHICLE_MOTORS]);        /* 更新整车 8 路目标。 */
void VehicleMotors_Stop(void);                                  /* 停止底盘和爬升。 */
void VehicleMotors_Poll(void);                                  /* 推进电机执行状态。 */

#endif
