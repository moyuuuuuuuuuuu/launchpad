# 历史自研 Windows 组件（未交付）

本目录保留先前的自研音频驱动和 MF 相机研究源码。当前免驱声音共享使用相邻 `free/` 目录的 WASAPI loopback helper，不依赖本目录的签名或安装流程。麦克风、相机现已随整个音视频功能组延后，不能作为已完成能力发布。

# Windows tablet audio and camera

Status: source implementation and JavaScript/UI checks only. **Not yet compiled with VS/WDK, signed for release, installed, or tested on Windows.** No unsigned Windows driver is shipped by this checkout. The old driver bundle is not part of the free speaker build.

Only existing AV controls gain the first-use confirmation. Other pages are unchanged by this work. Microphone, speaker and camera remain independent, disabled by default.

## Build and embed

Requires an x64 Windows build host, Visual Studio 2022 C++ tools, Windows SDK/WDK 10.0.26100.0 (or compatible installed version), and NuGet CLI. No Windows host or these tools were available in the current Mac session.

From a VS x64 developer PowerShell:

```powershell
.\build-windows.ps1
# Or: .\build-windows.ps1 -SDKVersion <installed compatible SDK version>
```

Outputs in `build/native/`: `av-helper.exe`, `LaunchpadAVSetup.exe`, `LaunchpadCamera.dll`, and the `audio/` driver package. These outputs are unsigned development files. The script restores pinned CppWinRT and WIL packages from NuGet; it does not install a driver or enable test signing.

1. Sign the three user-mode binaries with a release code-signing identity.
2. Submit the audio SYS/INF/catalog through the applicable Microsoft hardware signing program. Keep the signed returned package together; changing the INF afterward invalidates the catalog.
3. Prepare the release bundle; this checks trusted user-mode signatures, Microsoft hardware catalog signer, and kernel-policy membership of both SYS and INF:

```powershell
.\prepare-release.ps1 -DriverDirectory C:\signed\audio -UserModeDirectory C:\signed\usermode
cd ..\..\..\..\desktop
npm run dist:win
```

Driver files must be `LaunchpadAudio.sys`, `LaunchpadAudio.inf`, `LaunchpadAudio.cat`. User-mode directory must contain the exact filenames above. The package embeds `windows/bin/`, including MIT notices and an integrity manifest. The application checks architecture, completeness and SHA-256 before enabling installation. There is no runtime driver download, automatic elevation, test mode, or disabled signature enforcement.

## Runtime

`av-helper.exe --probe` checks the real local driver protocol, active audio endpoints and camera device. This metadata does not open a physical capture device. `--microphone`, `--speaker` and `--camera` accept the same bounded framed stdio protocol as the Mac host. Each is its own process and lease.

Audio: microphone is stereo PCM32, speaker PCM16, both 48 kHz; Electron boundary is Float32. IOCTLs carry only bounded PCM or protocol version. The driver has no network or file recording path. Underrun/expired data is silence. The helper reads endpoint mute/volume; selecting the virtual input as system default allows the existing mute control to apply. Protected render content is not forwarded.

Camera: Windows 11 build 22000 or later; COM source uses the Windows camera sample allocator and shared BGRA frames. Current-user virtual camera registration is activated after the elevated DLL installation. The installer creates a fixed ProgramData frame file with a protected ACL for the initiating user, LocalService, SYSTEM and administrators. Readers check size, frame sequence and age; stale/disconnected frames are black. The camera does not depend on an audio handle.

The first enabled channel asks for installation only if the corresponding endpoint is missing and a verified bundle is present. Cancel means no capture. The system presents UAC on the target computer. Activation of an already installed camera avoids another elevated install. A reboot request or installation error is surfaced through existing channel status. Installed but disabled audio endpoints must be enabled in Windows sound settings.

## Required Windows validation before release

- Build with VS/WDK; run InfVerif, driver verifier and the relevant Windows hardware tests. Run the package on a normal Secure Boot machine using release signatures.
- Verify exactly one render and one capture endpoint, normal endpoint enumeration and selection, real tablet microphone data, mute/unmute, speaker playback, underrun and disconnect silence.
- Open the virtual camera through Windows Camera and a conferencing app, test denied privacy permission, black frames on disconnect, restart/reactivation and multiple readers.
- Test UAC accept/cancel, installation failure, required reboot, repeated toggles, host switching and closing microphone while camera/speaker stay connected.
- Test upgrade/removal of installed components. This source currently does not add a system-component uninstall UI; the audio device can be removed through Windows Device Manager, and camera COM/files require an administrative cleanup procedure. Do not claim uninstall/upgrade support until tested.

Upstream provenance: `UPSTREAM-audio.md`, `UPSTREAM-camera.md`, `LICENSE-audio`, `LICENSE-camera`. The repository sources are MIT; no third-party proprietary driver binary is redistributed.
