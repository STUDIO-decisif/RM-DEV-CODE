#ifndef VEHICLE_LINK_H
#define VEHICLE_LINK_H

#include <stddef.h>
#include <stdbool.h>

/* 对外公开整车通信接口，函数实现和内部状态放在 vehicle_link.c。 */
void VehicleLink_Init(void);           /* 初始化电机控制模块。 */
void VehicleLink_Reset(void);          /* 撤销会话并关闭所有电机、舵机。 */
void VehicleLink_Poll(void);           /* 主循环调用，处理超时与电机更新。 */
bool VehicleLink_Active(void);         /* 返回当前是否已经进入授权控制状态。 */
const char *VehicleLink_Command(const char *line, size_t length); /* 接收文本并返回回包，NULL 代表交给其他协议。 */

#endif
