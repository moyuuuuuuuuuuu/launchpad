param([string]$SDKVersion = '10.0.26100.0')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location $PSScriptRoot
try {
  foreach ($tool in @('cl.exe', 'MSBuild.exe', 'nuget.exe')) { if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing $tool. Run in the VS 2022 x64 developer shell with Windows SDK and WDK installed." } }
  $native = Join-Path $PSScriptRoot 'build/native'
  New-Item -ItemType Directory -Force $native, "$PSScriptRoot/build/packages" | Out-Null
  & nuget.exe install Microsoft.Windows.CppWinRT -Version 3.0.260520.1 -OutputDirectory "$PSScriptRoot/build/packages" -NonInteractive -Source https://api.nuget.org/v3/index.json
  if ($LASTEXITCODE) { throw 'CppWinRT restore failed' }
  & nuget.exe install Microsoft.Windows.ImplementationLibrary -Version 1.0.260126.7 -OutputDirectory "$PSScriptRoot/build/packages" -NonInteractive -Source https://api.nuget.org/v3/index.json
  if ($LASTEXITCODE) { throw 'WIL restore failed' }
  & MSBuild.exe LaunchpadAudio.vcxproj /m /p:Configuration=Release /p:Platform=x64 "/p:WindowsTargetPlatformVersion=$SDKVersion" /p:SignMode=Off
  if ($LASTEXITCODE) { throw 'Audio driver build failed' }
  & MSBuild.exe camera/VirtualCameraMediaSource.vcxproj /m /p:Configuration=Release /p:Platform=x64 "/p:WindowsTargetPlatformVersion=$SDKVersion" "/p:SolutionDir=$PSScriptRoot/build/" "/p:OutDir=$native/" "/p:IntDir=$PSScriptRoot/build/obj/camera/" /p:TargetName=LaunchpadCamera
  if ($LASTEXITCODE) { throw 'Camera source build failed' }
  & cl.exe /nologo /std:c++17 /EHsc /W4 /utf-8 /MT /DUNICODE /D_UNICODE AVHelper.cpp "/Fe:$native/av-helper.exe" "/Fo:$native/AVHelper.obj" /link ole32.lib uuid.lib mfplat.lib mf.lib mfuuid.lib propsys.lib advapi32.lib shell32.lib
  if ($LASTEXITCODE) { throw 'AV helper build failed' }
  & cl.exe /nologo /std:c++17 /EHsc /W4 /utf-8 /MT /DUNICODE /D_UNICODE AVSetup.cpp "/Fe:$native/LaunchpadAVSetup.exe" "/Fo:$native/AVSetup.obj" /link /MANIFESTUAC:level='requireAdministrator' ole32.lib uuid.lib setupapi.lib newdev.lib advapi32.lib shell32.lib wintrust.lib
  if ($LASTEXITCODE) { throw 'AV installer build failed' }
  Write-Output "Unsigned build outputs: $native. Sign user-mode binaries and submit the audio INF/SYS/catalog through the Windows hardware program before packaging."
} finally { Pop-Location }
