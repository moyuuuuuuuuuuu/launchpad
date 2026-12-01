#include "LaunchpadBridge.h"
#include <wdmsec.h>
#include "../../Protocol.h"

// All media storage is bounded nonpaged memory. No network or file I/O in DMA/DPC.
namespace {
constexpr ULONG Capacity = 76800; // 200ms of stereo 48k signed PCM32
struct Ring { UCHAR data[Capacity]; ULONG head, size; ULONGLONG written; } microphone{}, speaker{};
KSPIN_LOCK lock;
PDEVICE_OBJECT control = nullptr;
PFILE_OBJECT micOwner = nullptr, speakerOwner = nullptr;
PDRIVER_DISPATCH previous[IRP_MJ_MAXIMUM_FUNCTION + 1]{};
UNICODE_STRING deviceName = RTL_CONSTANT_STRING(L"\\Device\\LaunchpadAV");
UNICODE_STRING linkName = RTL_CONSTANT_STRING(L"\\DosDevices\\LaunchpadAV");
const GUID deviceClass = {0xac92eb3f,0x9d43,0x4b21,{0x89,0xc5,0x67,0xb2,0x2d,0x8f,0x18,0x5e}};
void reset(Ring& r) { RtlZeroMemory(&r, sizeof(r)); }
void write(Ring& r, const UCHAR* data, ULONG size) {
    if (size > Capacity) { data += size - Capacity; size = Capacity; }
    if (r.size + size > Capacity) { ULONG drop = r.size + size - Capacity; r.head = (r.head + drop) % Capacity; r.size -= drop; }
    ULONG end = (r.head + r.size) % Capacity, first = min(size, Capacity - end);
    RtlCopyMemory(r.data + end, data, first); RtlCopyMemory(r.data, data + first, size - first);
    r.size += size; r.written = KeQueryInterruptTime();
}
ULONG read(Ring& r, UCHAR* data, ULONG size) {
    if (KeQueryInterruptTime() - r.written > 2000000) { r.head = r.size = 0; }
    ULONG n = min(size, r.size), first = min(n, Capacity - r.head);
    RtlCopyMemory(data, r.data + r.head, first); RtlCopyMemory(data + first, r.data, n - first);
    r.head = (r.head + n) % Capacity; r.size -= n; return n;
}
NTSTATUS dispatch(PDEVICE_OBJECT device, PIRP irp) {
    auto stack = IoGetCurrentIrpStackLocation(irp);
    if (device != control) return previous[stack->MajorFunction](device, irp);
    NTSTATUS status = STATUS_INVALID_DEVICE_REQUEST; ULONG bytes = 0;
    KIRQL old; KeAcquireSpinLock(&lock, &old);
    auto file = stack->FileObject;
    switch (stack->MajorFunction) {
    case IRP_MJ_CREATE: status = STATUS_SUCCESS; break;
    case IRP_MJ_CLEANUP: case IRP_MJ_CLOSE:
        if (micOwner == file) { micOwner = nullptr; reset(microphone); }
        if (speakerOwner == file) { speakerOwner = nullptr; reset(speaker); }
        status = STATUS_SUCCESS; break;
    case IRP_MJ_DEVICE_CONTROL: {
        auto& p = stack->Parameters.DeviceIoControl;
        auto data = static_cast<PUCHAR>(irp->AssociatedIrp.SystemBuffer);
        if (p.IoControlCode == LP_IOCTL_PROBE && p.OutputBufferLength >= sizeof(ULONG)) {
            *reinterpret_cast<ULONG*>(data) = LP_PROTOCOL_VERSION; bytes = sizeof(ULONG); status = STATUS_SUCCESS;
        } else if (p.IoControlCode == LP_IOCTL_MICROPHONE && p.InputBufferLength > 0 && p.InputBufferLength <= LP_MAX_PCM_BYTES && p.InputBufferLength % 8 == 0) {
            if (micOwner && micOwner != file) status = STATUS_DEVICE_BUSY;
            else { if (!micOwner) reset(microphone); micOwner = file; write(microphone, data, p.InputBufferLength); status = STATUS_SUCCESS; }
        } else if (p.IoControlCode == LP_IOCTL_SPEAKER && p.OutputBufferLength > 0 && p.OutputBufferLength <= LP_MAX_PCM_BYTES && p.OutputBufferLength % 4 == 0) {
            if (speakerOwner && speakerOwner != file) status = STATUS_DEVICE_BUSY;
            else { if (!speakerOwner) reset(speaker); speakerOwner = file; bytes = read(speaker, data, p.OutputBufferLength); status = STATUS_SUCCESS; }
        } else status = STATUS_INVALID_PARAMETER;
        break;
    }
    }
    KeReleaseSpinLock(&lock, old);
    irp->IoStatus.Status = status; irp->IoStatus.Information = bytes; IoCompleteRequest(irp, IO_NO_INCREMENT); return status;
}
}
NTSTATUS LPBridgeInitialize(PDRIVER_OBJECT driver) {
    KeInitializeSpinLock(&lock);
    // Local authenticated users may exchange PCM, never administer the driver.
    UNICODE_STRING acl = RTL_CONSTANT_STRING(L"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)");
    auto status = IoCreateDeviceSecure(driver, 0, &deviceName, FILE_DEVICE_UNKNOWN, FILE_DEVICE_SECURE_OPEN, FALSE, &acl, &deviceClass, &control);
    if (!NT_SUCCESS(status)) return status;
    status = IoCreateSymbolicLink(&linkName, &deviceName);
    if (!NT_SUCCESS(status)) { IoDeleteDevice(control); control = nullptr; return status; }
    for (ULONG i = 0; i <= IRP_MJ_MAXIMUM_FUNCTION; i++) { previous[i] = driver->MajorFunction[i]; driver->MajorFunction[i] = dispatch; }
    control->Flags &= ~DO_DEVICE_INITIALIZING; return STATUS_SUCCESS;
}
void LPBridgeShutdown() {
    if (control) { IoDeleteSymbolicLink(&linkName); IoDeleteDevice(control); control = nullptr; }
}
void LPMicrophoneRead(PUCHAR target, ULONG bytes) {
    KIRQL old; KeAcquireSpinLock(&lock, &old);
    ULONG n = micOwner ? read(microphone, target, bytes) : 0;
    RtlZeroMemory(target + n, bytes - n); KeReleaseSpinLock(&lock, old);
}
void LPSpeakerWrite(const UCHAR* source, ULONG bytes) {
    KIRQL old; KeAcquireSpinLock(&lock, &old);
    if (speakerOwner) write(speaker, source, bytes);
    KeReleaseSpinLock(&lock, old);
}
void LPSpeakerClear() { KIRQL old; KeAcquireSpinLock(&lock, &old); reset(speaker); KeReleaseSpinLock(&lock, old); }
