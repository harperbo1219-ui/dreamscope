// 传感器测试（ESP32-C3）：MPU6050 抖动 + 旋转编码器，只走串口，不连 WiFi
// 需要库：Adafruit MPU6050（会带上 Adafruit Unified Sensor + Adafruit BusIO）
// 接线：MPU6050  SDA->GPIO8  SCL->GPIO9  VCC->3V3  GND->GND
//       编码器   CLK->GPIO4  DT->GPIO5   +->3V3    GND->GND

#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>

#define I2C_SDA 6
#define I2C_SCL 7
#define ENC_CLK 4
#define ENC_DT  5

const float SHAKE_THRESHOLD = 12.0;          // 抖动灵敏度：大=更钝
const unsigned long SHAKE_COOLDOWN = 1500;   // ms

Adafruit_MPU6050 mpu;
bool mpuOk = false;
volatile long encoderPos = 0;
long lastSentPos = 0;
volatile int lastClk = HIGH;
unsigned long lastShake = 0;

void IRAM_ATTR onEncoder() {
  int clk = digitalRead(ENC_CLK);
  if (clk != lastClk) {
    if (clk == LOW) {
      if (digitalRead(ENC_DT) != clk) encoderPos++;
      else encoderPos--;
    }
    lastClk = clk;
  }
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("==== sensor test start ====");

  Wire.begin(I2C_SDA, I2C_SCL);

  // I2C 扫描：打印总线上发现的设备地址（MPU6050 应是 0x68 或 0x69）
  Serial.println("[I2C] 扫描中...");
  byte found = 0;
  for (byte addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.print("  发现设备: 0x"); Serial.println(addr, HEX);
      found++;
    }
  }
  if (found == 0) Serial.println("  总线上没有任何设备 -> 接线/供电问题");

  mpuOk = mpu.begin();
  if (!mpuOk) Serial.println("[MPU] 没找到! 检查 SDA=8 SCL=9 / VCC=3V3 / GND");
  else { mpu.setAccelerometerRange(MPU6050_RANGE_8_G); Serial.println("[MPU] ok -> 晃一下试试"); }

  pinMode(ENC_CLK, INPUT_PULLUP);
  pinMode(ENC_DT,  INPUT_PULLUP);
  lastClk = digitalRead(ENC_CLK);
  attachInterrupt(digitalPinToInterrupt(ENC_CLK), onEncoder, CHANGE);
  Serial.println("转编码器试试 -> 看 ROT 数字");
}

void loop() {
  if (mpuOk) {
    sensors_event_t a, g, t;
    mpu.getEvent(&a, &g, &t);
    float mag = sqrt(a.acceleration.x * a.acceleration.x +
                     a.acceleration.y * a.acceleration.y +
                     a.acceleration.z * a.acceleration.z);
    if (fabs(mag - 9.8) > SHAKE_THRESHOLD && millis() - lastShake > SHAKE_COOLDOWN) {
      lastShake = millis();
      Serial.println("SHAKE  (抖动触发!)");
    }
  }

  if (encoderPos != lastSentPos) {
    lastSentPos = encoderPos;
    Serial.println("ROT:" + String(encoderPos));
  }

  delay(10);
}
