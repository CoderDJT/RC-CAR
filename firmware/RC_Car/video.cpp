#ifdef RC_CAR_VIDEO
#include "video.h"
#include "../video_wifi.h"
#include <Arduino.h>
#include <WiFi.h>
#include <algorithm>
#include <atomic>
#include <esp_http_server.h>
#include <usb/uvc_host.h>

namespace {
constexpr char kNetwork[] = "RC-Car-S3-Cam";
constexpr size_t kMaxJpeg = 256 * 1024;
constexpr uint32_t kLeaseMs = 4000;
constexpr uint32_t kFreshMs = 850;
constexpr uint32_t kStallMs = 2400;
constexpr size_t kMaxFormats = 32;
std::atomic<uint32_t> lastRequest{0};
std::atomic<uint8_t> cameraAddress{0};
std::atomic<const char *> status{"starting"};
SemaphoreHandle_t frameLock;
uint8_t *latest;
uint8_t *outgoing;  // Only accessed by the single HTTP server worker
size_t jpegLength = 0;
uint32_t sequence = 0;
uint32_t capturedAt = 0;

bool requested() {
  const uint32_t last = lastRequest.load();
  return last && millis() - last < kLeaseMs;
}

bool onFrame(const uvc_host_frame_t *frame, void *) {
  size_t size = frame->data_len;
  const uint8_t *p = frame->data;
  if (frame->vs_format.format != UVC_VS_FORMAT_MJPEG || size < 4 || size > kMaxJpeg ||
      p[0] != 0xff || p[1] != 0xd8) return true;
  // Some cameras append padding. Never publish a truncated frame.
  while (size >= 4 && !(p[size - 2] == 0xff && p[size - 1] == 0xd9)) --size;
  if (size >= 4 && xSemaphoreTake(frameLock, 0) == pdTRUE) {
    memcpy(latest, p, size);
    jpegLength = size;
    capturedAt = millis();
    ++sequence;
    xSemaphoreGive(frameLock);
  }
  return true;  // Immediately release this UVC buffer, even for dropped frames.
}

void onDevice(const uvc_host_driver_event_data_t *event, void *) {
  if (event->type == UVC_HOST_DRIVER_EVENT_DEVICE_CONNECTED &&
      event->device_connected.uvc_stream_index == 0) {
    cameraAddress = event->device_connected.dev_addr;
  }
}

void onStreamEvent(const uvc_host_stream_event_data_t *event, void *) {
  if (event->type == UVC_HOST_DEVICE_DISCONNECTED) {
    cameraAddress = 0;
    status = "no-camera";
  }
}

esp_err_t sendFrame(httpd_req_t *req) {
  lastRequest = millis();
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  char query[80], after[12];
  const bool hasAfter = httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
      httpd_query_key_value(query, "after", after, sizeof(after)) == ESP_OK;
  const uint32_t previous = hasAfter ? strtoul(after, nullptr, 10) : 0;
  const uint32_t start = millis();
  for (;;) {
    xSemaphoreTake(frameLock, portMAX_DELAY);
    const uint32_t id = sequence;
    const bool fresh = cameraAddress && jpegLength && millis() - capturedAt < kFreshMs;
    const size_t size = fresh && (!hasAfter || id != previous) ? jpegLength : 0;
    if (size) memcpy(outgoing, latest, size);
    xSemaphoreGive(frameLock);
    if (size) {
      char number[12];
      snprintf(number, sizeof(number), "%lu", (unsigned long)id);
      httpd_resp_set_hdr(req, "X-Frame-Id", number);
      httpd_resp_set_type(req, "image/jpeg");
      return httpd_resp_send(req, reinterpret_cast<char *>(outgoing), size);
    }
    if (millis() - start >= 300) {
      if (fresh) {
        httpd_resp_set_status(req, "204 No Content");
        return httpd_resp_send(req, nullptr, 0);
      }
      const char *reason = status.load();
      httpd_resp_set_status(req, "503 Service Unavailable");
      httpd_resp_set_hdr(req, "X-Camera-State", reason);
      httpd_resp_set_type(req, "text/plain");
      return httpd_resp_sendstr(req, reason);
    }
    delay(15);
  }
}

void usbEvents(void *) {
  for (;;) {
    uint32_t flags = 0;
    usb_host_lib_handle_events(portMAX_DELAY, &flags);
    if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) usb_host_device_free_all();
  }
}

bool startServer() {
  WiFi.persistent(false);
  if (!WiFi.softAP(kNetwork, RC_VIDEO_PASSWORD, 6, 0, 1)) return false;
  httpd_config_t config = HTTPD_DEFAULT_CONFIG();
  config.core_id = 1;  // Leave core 0 for the prebuilt Wi-Fi and BLE stacks.
  config.task_priority = 3;
  config.stack_size = 5120;
  config.max_open_sockets = 3;
  config.lru_purge_enable = true;
  config.send_wait_timeout = 1;
  config.recv_wait_timeout = 2;
  httpd_handle_t http = nullptr;
  if (httpd_start(&http, &config) != ESP_OK) return false;
  httpd_uri_t uri = {};
  uri.uri = "/frame.jpg";
  uri.method = HTTP_GET;
  uri.handler = sendFrame;
  if (httpd_register_uri_handler(http, &uri) != ESP_OK) return false;
  Serial.printf("Video AP %s http://%s/frame.jpg\n", kNetwork, WiFi.softAPIP().toString().c_str());
  return true;
}

bool setupVideo() {
  frameLock = xSemaphoreCreateMutex();
  latest = static_cast<uint8_t *>(ps_malloc(kMaxJpeg));
  outgoing = static_cast<uint8_t *>(ps_malloc(kMaxJpeg));
  if (!frameLock || !latest || !outgoing || !startServer()) return false;
  usb_host_config_t host = {};
  host.intr_flags = ESP_INTR_FLAG_LOWMED;
  if (usb_host_install(&host) != ESP_OK) return false;
  uvc_host_driver_config_t driver = {};
  driver.driver_task_stack_size = 5120;
  driver.driver_task_priority = 9;
  driver.xCoreID = 1;
  driver.create_background_task = true;
  driver.event_cb = onDevice;
  if (xTaskCreatePinnedToCore(usbEvents, "usb-events", 4096, nullptr, 10, nullptr, 1) != pdPASS ||
      uvc_host_install(&driver) != ESP_OK) return false;
  return true;
}

// Prefer the module's advertised 480x320, then smaller MJPEG modes for USB FS.
uint32_t modeRank(const uvc_host_frame_info_t &mode) {
  if (mode.h_res == 480 && mode.v_res == 320) return 0;
  if (mode.h_res == 320 && mode.v_res == 240) return 1;
  return 2 + mode.h_res * mode.v_res;
}

float preferredFps(const uvc_host_frame_info_t &mode) {
  float best = 0;
  for (unsigned i = 0; i < mode.interval_type && i < CONFIG_UVC_INTERVAL_ARRAY_SIZE; ++i) {
    if (!mode.interval[i]) continue;
    const float fps = 10000000.f / mode.interval[i];
    if (!best || fabsf(fps - 10) < fabsf(best - 10)) best = fps;
  }
  return best;  // Zero asks for the camera default on continuous-interval devices.
}

bool streamMode(uint8_t addr, const uvc_host_frame_info_t &mode, float fps) {
  uvc_host_stream_config_t config = {};
  config.usb.dev_addr = addr;
  config.event_cb = onStreamEvent;
  config.frame_cb = onFrame;
  config.vs_format = {mode.h_res, mode.v_res, fps, UVC_VS_FORMAT_MJPEG};
  config.advanced.number_of_frame_buffers = 3;
  config.advanced.frame_heap_caps = MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT;
  config.advanced.frame_size = kMaxJpeg;
  config.advanced.number_of_urbs = 3;
  config.advanced.urb_size = 0;  // Driver default: four endpoint packets per DMA buffer.
  uvc_host_stream_hdl_t stream = nullptr;
  status = "starting";
  esp_err_t err = uvc_host_stream_open(&config, pdMS_TO_TICKS(350), &stream);
  if (err != ESP_OK) {
    Serial.printf("UVC open %ux%u: %s\n", mode.h_res, mode.v_res, esp_err_to_name(err));
    return false;
  }
  uvc_host_stream_format_t actual = {};
  err = uvc_host_stream_format_get(stream, &actual);
  if (err == ESP_OK && actual.format == UVC_VS_FORMAT_MJPEG && cameraAddress == addr) {
    err = uvc_host_stream_start(stream);
    if (err == ESP_OK) {
      Serial.printf("UVC MJPEG %ux%u @ %.1f\n", actual.h_res, actual.v_res, actual.fps);
      const uint32_t start = millis();
      while (requested() && cameraAddress == addr) {
        delay(80);
        xSemaphoreTake(frameLock, portMAX_DELAY);
        const uint32_t age = millis() - (jpegLength ? capturedAt : start);
        xSemaphoreGive(frameLock);
        if (age > kFreshMs) status = "no-frames";
        if (age > kStallMs) break;
      }
    }
  }
  // This task alone owns the stream handle, including after USB disconnection.
  if (err != ESP_OK) Serial.printf("UVC start: %s\n", esp_err_to_name(err));
  while (uvc_host_stream_close(stream) == ESP_ERR_INVALID_STATE) delay(100);
  xSemaphoreTake(frameLock, portMAX_DELAY);
  jpegLength = 0;
  xSemaphoreGive(frameLock);
  return !requested() || cameraAddress != addr;
}

void cameraManager(void *) {
  auto *modes = static_cast<uvc_host_frame_info_t *>(ps_calloc(kMaxFormats, sizeof(uvc_host_frame_info_t)));
  if (!modes || !setupVideo()) {
    status = "init-error";
    Serial.println("Video initialization failed. Check PSRAM, Wi-Fi and USB. BLE remains enabled.");
    vTaskDelete(nullptr);
    return;
  }
  for (;;) {
    const uint8_t addr = cameraAddress;
    if (!addr || !requested()) {
      status = addr ? "starting" : "no-camera";
      delay(100);
      continue;
    }
    size_t count = kMaxFormats;
    if (uvc_host_get_frame_list(addr, 0, reinterpret_cast<uvc_host_frame_info_t (*)[]>(modes), &count) != ESP_OK) {
      status = "no-camera";
      delay(500);
      continue;
    }
    std::sort(modes, modes + count, [](const auto &a, const auto &b) {
      return modeRank(a) < modeRank(b);
    });
    bool mjpeg = false;
    for (size_t i = 0; i < count && requested() && cameraAddress == addr; ++i) {
      const auto &mode = modes[i];
      if (mode.format != UVC_VS_FORMAT_MJPEG) continue;
      mjpeg = true;
      const float fps = preferredFps(mode);
      if (streamMode(addr, mode, fps)) break;
      if (fps && mode.default_interval && fabsf(10000000.f / mode.default_interval - fps) > 0.1f &&
          requested() && cameraAddress == addr && streamMode(addr, mode, 0)) break;
    }
    if (requested() && cameraAddress == addr) {
      status = mjpeg ? "no-frames" : "no-mjpeg";
      delay(1500);
    }
  }
}
}  // namespace

void startVideo() {
  if (xTaskCreatePinnedToCore(cameraManager, "camera", 6144, nullptr, 2, nullptr, 1) != pdPASS) {
    Serial.println("No memory for camera task. BLE remains enabled.");
  }
}
#endif
