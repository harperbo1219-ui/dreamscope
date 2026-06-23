// 按钮 → 串口测试（ESP32-C3，不依赖任何库）
// 接线：按钮一端 → GPIO(BTN_PIN)，另一端 → GND
//   （用旋转编码器自带的按键也行：SW → BTN_PIN，模块 GND → GND）
// 用了内部上拉：平时读到 HIGH，按下接通 GND = LOW。

#define BTN_PIN 6   // 按钮接的 GPIO，可改

int lastState = HIGH;

void setup() {
  Serial.begin(115200);
  pinMode(BTN_PIN, INPUT_PULLUP);
  delay(500);
  Serial.println("==== button test start (按一下试试) ====");
}

void loop() {
  int s = digitalRead(BTN_PIN);
  if (s != lastState) {
    delay(20);                 // 简单去抖
    s = digitalRead(BTN_PIN);
    if (s != lastState) {
      lastState = s;
      if (s == LOW) Serial.println("BUTTON PRESSED  ↓");
      else          Serial.println("BUTTON RELEASED ↑");
    }
  }
}
