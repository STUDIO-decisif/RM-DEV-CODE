#ifndef SERVO_CONTROL_H
#define SERVO_CONTROL_H

/* 舵机控制对外接口；详细的 PWM 和 UART 协议逻辑位于 servo_control.c。 */
void ServoControl_Init(void); /* 启动五路 PWM，初始化串口波特率探测。 */
void ServoControl_Stop(void); /* 取消全部插值，撤销全部舵机 PWM。 */
void ServoControl_Poll(void); /* 主循环中接收并解析串口数据、推进插值。 */

#endif
