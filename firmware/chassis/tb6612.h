#ifndef TB6612_H
#define TB6612_H

#include <stdint.h>

/* 6 路底盘电机，换向采用非阻塞的 5 ms 关闭等待。 */
enum { TB6612_CHANNELS = 6, TB6612_REVERSE_PAUSE_MS = 5 };

void TB6612_Init(void);                                  /* 初始化 PWM 与驱动状态。 */
void TB6612_Set(const int8_t duty[TB6612_CHANNELS]);      /* 复制六路带符号的目标占空比。 */
void TB6612_Stop(void);                                  /* 关闭全部驱动。 */
void TB6612_Poll(void);                                  /* 主循环轮询，更新方向和 PWM。 */

#endif
