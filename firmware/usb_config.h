#pragma once
#include "sdkconfig.h"

// Arduino's 256-byte control buffer and periodic OUT bias are too small for UVC.
#undef CONFIG_USB_HOST_CONTROL_TRANSFER_MAX_SIZE
#define CONFIG_USB_HOST_CONTROL_TRANSFER_MAX_SIZE 4096
#undef CONFIG_USB_HOST_HW_BUFFER_BIAS_PERIODIC_OUT
#define CONFIG_USB_HOST_HW_BUFFER_BIAS_IN 1
