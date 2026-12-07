// Étiquette facultative pour ESP32. Recopier le code de 20 caractères
// de la fiche Sécurité, sans espaces ni tirets. Le tag annonce ce code
// à proximité. Il ne mesure pas sa position. Essai matériel à réaliser.
#include <BLEDevice.h>
#include <BLEAdvertising.h>

const char* TAG_CODE = "";

void setup() {
  if (strlen(TAG_CODE) != 20) return;
  String name = String("SO-") + TAG_CODE;
  BLEDevice::init(name.c_str());
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->setScanResponse(true);
  adv->start();
}

void loop() {
  delay(1000);   // pour économiser la pile, étudier ensuite le light sleep
}
