/*
  DreamScope 传感器单元 — ESP32 / ESP32-C3
  - MPU6050 检测「抖动」 -> 发送 "SHAKE"（= 触发网页重新生成）
  - 旋转编码器(CLK/DT) -> 发送 "ROT:<累计格数>"（= 万花筒按角度旋转）
  通过 WiFi WebSocket 连到 DreamScope 的 server.js；同时打印到串口方便调试。

  需要的库（Arduino IDE 库管理器搜索安装）：
    - Adafruit MPU6050
    - Adafruit Unified Sensor
    - WebSockets   (作者 Markus Sattler)
  开发板支持包：ESP32 (espressif)
*/

#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <WiFi.h>
#include <WebSocketsClient.h>

// ========= ① 改这里：WiFi 和电脑服务器 =========
const char* WIFI_SSID = "候鸟黑客松-2.4G";
const char* WIFI_PASS = "heikesong0514";
const char* SERVER_IP = "192.168.110.16";   // 你电脑的局域网 IP（运行 server.js 的那台）
const uint16_t SERVER_PORT = 3000;       // server.js 的端口

// ========= ② 引脚：按你板子的丝印选一组 =========
// 经典 ESP32 mini:   SDA=21 SCL=22, 编码器 CLK=25 DT=26
// ESP32-C3 mini:     I2C 用 SDA=6 SCL=7（8/9 是特殊脚，实测不稳），编码器 CLK=4 DT=5
#define I2C_SDA 6
#define I2C_SCL 7
#define ENC_CLK 4
#define ENC_DT  5
#define BTN_MIC  3    // 实体按钮：触发网页「🎤 说话」
#define BTN_SAVE 10   // 实体按钮：触发网页「💾 收藏」

// ========= ③ 抖动灵敏度（现场可调）=========
// 静止时加速度幅值≈9.8；抖动越猛偏离越大。阈值越大越难触发。
const float SHAKE_THRESHOLD = 12.0;        // m/s^2
const unsigned long SHAKE_COOLDOWN = 3000; // ms，触发后冷却，防止连发
// 越过阈值后再采样这么久，取这段里的最大值当「力度」再发出去。
// 不这样做的话测到的是起跳值不是峰值 —— 轻晃和用力会报出同一个数，三档就分不开。
const unsigned long SHAKE_PEAK_WINDOW = 150; // ms

Adafruit_MPU6050 mpu;
WebSocketsClient ws;

volatile long encoderPos = 0;
long lastSentPos = 0;
volatile int lastClk = HIGH;
unsigned long lastShake = 0;

// 编码器中断：CLK 下降沿时看 DT 判方向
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

void wsEvent(WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED)    Serial.println("[WS] connected to server");
  if (type == WStype_DISCONNECTED) Serial.println("[WS] disconnected");
}

void setup() {
  Serial.begin(115200);
  delay(300);

  // MPU6050
  Wire.begin(I2C_SDA, I2C_SCL);
  if (!mpu.begin()) Serial.println("[MPU] 没找到 MPU6050，检查接线/地址");
  else {
    mpu.setAccelerometerRange(MPU6050_RANGE_8_G);
    Serial.println("[MPU] ok");
  }

  // 编码器
  pinMode(ENC_CLK, INPUT_PULLUP);
  pinMode(ENC_DT,  INPUT_PULLUP);
  pinMode(BTN_MIC,  INPUT_PULLUP);
  pinMode(BTN_SAVE, INPUT_PULLUP);
  lastClk = digitalRead(ENC_CLK);
  attachInterrupt(digitalPinToInterrupt(ENC_CLK), onEncoder, CHANGE);

  // WiFi（带超时：连不上也继续，方便先用串口测传感器）
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("[WiFi] connecting");
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 8000) { delay(300); Serial.print("."); }
  if (WiFi.status() == WL_CONNECTED) Serial.println(" ok: " + WiFi.localIP().toString());
  else Serial.println(" 超时（先只用串口测传感器，配好 WiFi 再连服务器）");

  // WebSocket 客户端
  ws.begin(SERVER_IP, SERVER_PORT, "/");
  ws.onEvent(wsEvent);
  ws.setReconnectInterval(2000);
}

// 实体按钮：检测按下沿(HIGH->LOW)，去抖后通过 WebSocket 发一次消息
int lastMic = HIGH, lastSave = HIGH;
void checkButton(int pin, int &last, const char* msg) {
  int s = digitalRead(pin);
  if (s != last) {
    delay(15);              // 去抖
    s = digitalRead(pin);
    if (s != last) {
      last = s;
      if (s == LOW) { Serial.println(msg); ws.sendTXT(msg); }
    }
  }
}

void loop() {
  checkButton(BTN_MIC,  lastMic,  "MIC");
  checkButton(BTN_SAVE, lastSave, "SAVE");
  ws.loop();

  // —— 抖动检测 ——
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);
  float mag = sqrt(a.acceleration.x * a.acceleration.x +
                   a.acceleration.y * a.acceleration.y +
                   a.acceleration.z * a.acceleration.z);
  float dev = fabs(mag - 9.8);
  if (dev > SHAKE_THRESHOLD && millis() - lastShake > SHAKE_COOLDOWN) {
    lastShake = millis();
    // 采峰值：越过阈值后继续读 150ms，取这段里最大的偏离量
    float peak = dev;
    unsigned long t0 = millis();
    while (millis() - t0 < SHAKE_PEAK_WINDOW) {
      mpu.getEvent(&a, &g, &temp);
      float m2 = sqrt(a.acceleration.x * a.acceleration.x +
                      a.acceleration.y * a.acceleration.y +
                      a.acceleration.z * a.acceleration.z);
      float d2 = fabs(m2 - 9.8);
      if (d2 > peak) peak = d2;
      ws.loop();          // 别在这 150ms 里把 WS 饿死
      delay(5);
    }
    // 力度随事件一起发；网页按它切三档（阈值在 kaleido.js 的 SHAKE_CUT）
    String msg = "SHAKE:" + String(peak, 1);
    Serial.println(msg);
    ws.sendTXT(msg);
  }

  // —— 编码器变化 ——
  if (encoderPos != lastSentPos) {
    lastSentPos = encoderPos;
    String msg = "ROT:" + String(encoderPos);
    Serial.println(msg);
    ws.sendTXT(msg);
  }

  delay(10);
}
