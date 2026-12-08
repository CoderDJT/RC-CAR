#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <esp32-hal-rgb-led.h>

namespace {
constexpr char kDeviceName[] = "RC-Car-S3";
constexpr char kServiceUuid[] = "67f6f100-8f27-4c45-92de-7d6e0a420001";
constexpr char kDriveUuid[] = "67f6f101-8f27-4c45-92de-7d6e0a420001";
constexpr uint8_t kSleepPin = 17;
constexpr uint32_t kTimeoutMs = 350;
constexpr uint32_t kReversalPauseMs = 40;
constexpr uint8_t kIndicatorBrightness = 48;

void showIndicator(uint8_t red, uint8_t green, uint8_t blue) {
  const uint32_t color = (uint32_t(red) << 16) | (uint32_t(green) << 8) | blue;
  static uint32_t previous = UINT32_MAX;
  if (color != previous) {
#ifdef RC_CAR_RGB_PIN
    rgbLedWrite(RC_CAR_RGB_PIN, red, green, blue);
#else
    // The project leaves both DevKitC-1 RGB pins free (v1.0: 48, v1.1: 38).
    rgbLedWrite(48, red, green, blue);
    rgbLedWrite(38, red, green, blue);
#endif
    previous = color;
  }
}

class Motor {
 public:
  Motor(uint8_t in1, uint8_t in2, bool inverted)
      : in1_(in1), in2_(in2), inverted_(inverted) {}

  bool begin() {
    pinMode(in1_, OUTPUT);
    pinMode(in2_, OUTPUT);
    digitalWrite(in1_, LOW);
    digitalWrite(in2_, LOW);
    return ledcAttach(in1_, 18000, 8) && ledcAttach(in2_, 18000, 8) &&
           ledcWrite(in1_, 0) && ledcWrite(in2_, 0);
  }

  bool update(int percent, uint32_t now) {
    if (inverted_) {
      percent = -percent;
    }
    const int direction = (percent > 0) - (percent < 0);
    if (direction == 0 || (running_ && direction != lastDirection_)) {
      if (running_) {
        // The inactive input is already low, so this makes both outputs high impedance.
        ledcWrite(lastDirection_ > 0 ? in1_ : in2_, 0);
        running_ = false;
        stoppedAt_ = now;
      }
      return false;
    }

    if (lastDirection_ != 0 && direction != lastDirection_ &&
        now - stoppedAt_ < kReversalPauseMs) {
      return false;
    }
    const uint32_t duty = (abs(percent) * 255 + 50) / 100;
    ledcWrite(direction > 0 ? in1_ : in2_, duty);
    lastDirection_ = direction;
    running_ = true;
    return true;
  }

 private:
  const uint8_t in1_, in2_;
  const bool inverted_;
  int lastDirection_ = 0;
  bool running_ = false;
  uint32_t stoppedAt_ = 0;
};

Motor leftMotor(4, 5, false);
Motor rightMotor(6, 7, true);

struct DriveState {
  int left = 0;
  int right = 0;
  uint32_t receivedAt = 0;
  bool connected = false;
  bool valid = false;
  bool restartAdvertising = false;
};

portMUX_TYPE driveLock = portMUX_INITIALIZER_UNLOCKED;
DriveState drive;

void resetDrive(bool connected) {
  portENTER_CRITICAL(&driveLock);
  drive = {};
  drive.connected = connected;
  drive.restartAdvertising = !connected;
  portEXIT_CRITICAL(&driveLock);
}

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *) override { resetDrive(true); }
  void onDisconnect(BLEServer *) override { resetDrive(false); }
};

class DriveCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    const size_t length = characteristic->getLength();
    const uint8_t *data = characteristic->getData();
    const bool hasHeader = length == 3 && data[0] == 0xA5;
    const int left = hasHeader ? decode(data[1]) : 0;
    const int right = hasHeader ? decode(data[2]) : 0;
    const bool valid = hasHeader && abs(left) <= 100 && abs(right) <= 100;
    const uint32_t now = millis();

    portENTER_CRITICAL(&driveLock);
    if (drive.connected) {
      drive.valid = valid;
      drive.left = left;
      drive.right = right;
      drive.receivedAt = now;
    }
    portEXIT_CRITICAL(&driveLock);
  }

  static int decode(uint8_t value) { return value < 128 ? value : value - 256; }
};

ServerCallbacks serverCallbacks;
DriveCallbacks driveCallbacks;
bool motorReady = false;
}  // namespace

void setup() {
  pinMode(kSleepPin, OUTPUT);
  digitalWrite(kSleepPin, LOW);
  Serial.begin(115200);
  motorReady = leftMotor.begin() && rightMotor.begin();
  if (!motorReady) {
    showIndicator(kIndicatorBrightness, 0, 0);
    Serial.println("Motor PWM setup failed; DRV8833 disabled.");
    return;
  }

  showIndicator(0, 0, kIndicatorBrightness);
  BLEDevice::init(kDeviceName);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(&serverCallbacks);
  BLEService *service = server->createService(kServiceUuid);
  BLECharacteristic *command = service->createCharacteristic(kDriveUuid, BLECharacteristic::PROPERTY_WRITE);
  command->setCallbacks(&driveCallbacks);
  service->start();

  BLEAdvertising *advertising = server->getAdvertising();
  advertising->addServiceUUID(kServiceUuid);
  advertising->setScanResponse(true);
  advertising->start();
  Serial.println("RC-Car-S3 ready.");
}

void loop() {
  if (!motorReady) {
    delay(100);
    return;
  }

  portENTER_CRITICAL(&driveLock);
  const uint32_t now = millis();
  if (drive.valid && now - drive.receivedAt >= kTimeoutMs) {
    drive.valid = false;
  }
  const DriveState command = drive;
  drive.restartAdvertising = false;
  portEXIT_CRITICAL(&driveLock);
  const bool active = command.connected && command.valid;
  const int left = active ? command.left : 0;
  const int right = active ? command.right : 0;

  if (left == 0 && right == 0) {
    digitalWrite(kSleepPin, LOW);
  }
  const bool leftRunning = leftMotor.update(left, now);
  const bool rightRunning = rightMotor.update(right, now);
  const bool driving = leftRunning || rightRunning;
  digitalWrite(kSleepPin, driving ? HIGH : LOW);
  if (driving) {
    showIndicator(kIndicatorBrightness, 20, 0);
  } else if (command.connected) {
    showIndicator(0, kIndicatorBrightness, 0);
  } else {
    showIndicator(0, 0, (now / 500) % 2 == 0 ? kIndicatorBrightness : 0);
  }
  if (command.restartAdvertising) {
    // The BLE stack must be free to process the advertising configuration callbacks.
    BLEDevice::startAdvertising();
  }
  delay(5);
}
