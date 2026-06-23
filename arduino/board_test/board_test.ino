// 最小连通性测试：不依赖任何库或传感器
// 烧录后打开串口监视器(115200)，应看到 "ESP32-C3 OK #1, #2, #3..." 持续increment
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("==== board test start ====");
}

int n = 0;
void loop() {
  n++;
  Serial.println("ESP32-C3 OK #" + String(n));
  delay(1000);
}
