/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file           : main.h
  * @brief          : Header for main.c file.
  *                   This file contains the common defines of the application.
  ******************************************************************************
  * @attention
  *
  * Copyright (c) 2026 STMicroelectronics.
  * All rights reserved.
  *
  * This software is licensed under terms that can be found in the LICENSE file
  * in the root directory of this software component.
  * If no LICENSE file comes with this software, it is provided AS-IS.
  *
  ******************************************************************************
  */
/* USER CODE END Header */

/* Define to prevent recursive inclusion -------------------------------------*/
#ifndef __MAIN_H
#define __MAIN_H

#ifdef __cplusplus
extern "C" {
#endif

/* Includes ------------------------------------------------------------------*/
#include "stm32f4xx_hal.h"

/* Private includes ----------------------------------------------------------*/
/* USER CODE BEGIN Includes */

/* USER CODE END Includes */

/* Exported types ------------------------------------------------------------*/
/* USER CODE BEGIN ET */

/* USER CODE END ET */

/* Exported constants --------------------------------------------------------*/
/* USER CODE BEGIN EC */

/* USER CODE END EC */

/* Exported macro ------------------------------------------------------------*/
/* USER CODE BEGIN EM */

/* USER CODE END EM */

/* Exported functions prototypes ---------------------------------------------*/
void Error_Handler(void);

/* USER CODE BEGIN EFP */

/* USER CODE END EFP */

/* Private defines -----------------------------------------------------------*/
#define M4_IN1_Pin GPIO_PIN_2
#define M4_IN1_GPIO_Port GPIOE
#define M4_IN2_Pin GPIO_PIN_3
#define M4_IN2_GPIO_Port GPIOE
#define D2_STBY_Pin GPIO_PIN_4
#define D2_STBY_GPIO_Port GPIOE
#define J_M9_IN1_Pin GPIO_PIN_5
#define J_M9_IN1_GPIO_Port GPIOE
#define J_M9_IN2_Pin GPIO_PIN_6
#define J_M9_IN2_GPIO_Port GPIOE
#define S4_PWM_Pin GPIO_PIN_2
#define S4_PWM_GPIO_Port GPIOA
#define S5_PWM_Pin GPIO_PIN_3
#define S5_PWM_GPIO_Port GPIOA
#define S1_PWM_Pin GPIO_PIN_6
#define S1_PWM_GPIO_Port GPIOA
#define S2_PWM_Pin GPIO_PIN_7
#define S2_PWM_GPIO_Port GPIOA
#define S3_PWM_Pin GPIO_PIN_0
#define S3_PWM_GPIO_Port GPIOB
#define M1_IN1_Pin GPIO_PIN_7
#define M1_IN1_GPIO_Port GPIOE
#define M1_IN2_Pin GPIO_PIN_8
#define M1_IN2_GPIO_Port GPIOE
#define M1_PWM_Pin GPIO_PIN_9
#define M1_PWM_GPIO_Port GPIOE
#define M2_IN1_Pin GPIO_PIN_10
#define M2_IN1_GPIO_Port GPIOE
#define M2_PWM_Pin GPIO_PIN_11
#define M2_PWM_GPIO_Port GPIOE
#define M2_IN2_Pin GPIO_PIN_12
#define M2_IN2_GPIO_Port GPIOE
#define M3_PWM_Pin GPIO_PIN_13
#define M3_PWM_GPIO_Port GPIOE
#define M4_PWM_Pin GPIO_PIN_14
#define M4_PWM_GPIO_Port GPIOE
#define D1_STBY_Pin GPIO_PIN_15
#define D1_STBY_GPIO_Port GPIOE
#define M8_IN1_Pin GPIO_PIN_10
#define M8_IN1_GPIO_Port GPIOB
#define M8_IN2_Pin GPIO_PIN_11
#define M8_IN2_GPIO_Port GPIOB
#define D4_STBY_Pin GPIO_PIN_12
#define D4_STBY_GPIO_Port GPIOB
#define J_M10_IN1_Pin GPIO_PIN_14
#define J_M10_IN1_GPIO_Port GPIOB
#define J_M10_IN2_Pin GPIO_PIN_15
#define J_M10_IN2_GPIO_Port GPIOB
#define M7_IN1_Pin GPIO_PIN_10
#define M7_IN1_GPIO_Port GPIOD
#define M7_IN2_Pin GPIO_PIN_11
#define M7_IN2_GPIO_Port GPIOD
#define M5_PWM_Pin GPIO_PIN_12
#define M5_PWM_GPIO_Port GPIOD
#define M6_PWM_Pin GPIO_PIN_13
#define M6_PWM_GPIO_Port GPIOD
#define M7_PWM_Pin GPIO_PIN_14
#define M7_PWM_GPIO_Port GPIOD
#define M8_PWM_Pin GPIO_PIN_15
#define M8_PWM_GPIO_Port GPIOD
#define M5_IN1_Pin GPIO_PIN_0
#define M5_IN1_GPIO_Port GPIOD
#define M5_IN2_Pin GPIO_PIN_1
#define M5_IN2_GPIO_Port GPIOD
#define M6_IN1_Pin GPIO_PIN_3
#define M6_IN1_GPIO_Port GPIOD
#define M6_IN2_Pin GPIO_PIN_4
#define M6_IN2_GPIO_Port GPIOD
#define D3_STBY_Pin GPIO_PIN_7
#define D3_STBY_GPIO_Port GPIOD
#define IMU_INT_Pin GPIO_PIN_8
#define IMU_INT_GPIO_Port GPIOB
#define M3_IN1_Pin GPIO_PIN_0
#define M3_IN1_GPIO_Port GPIOE
#define M3_IN2_Pin GPIO_PIN_1
#define M3_IN2_GPIO_Port GPIOE

/* USER CODE BEGIN Private defines */

/* USER CODE END Private defines */

#ifdef __cplusplus
}
#endif

#endif /* __MAIN_H */
