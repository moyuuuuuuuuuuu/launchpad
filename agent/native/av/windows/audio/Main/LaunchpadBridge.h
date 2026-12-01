#pragma once
#include <ntddk.h>
NTSTATUS LPBridgeInitialize(PDRIVER_OBJECT driver);
void LPBridgeShutdown();
void LPMicrophoneRead(PUCHAR target, ULONG bytes);
void LPSpeakerWrite(const UCHAR* source, ULONG bytes);
void LPSpeakerClear();
