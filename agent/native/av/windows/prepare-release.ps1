param([Parameter(Mandatory=$true)][string]$DriverDirectory, [Parameter(Mandatory=$true)][string]$UserModeDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!(Get-Command signtool.exe -ErrorAction SilentlyContinue)) { throw 'Run in a Windows SDK developer shell with signtool.exe.' }
$driver = (Resolve-Path $DriverDirectory).Path
$user = (Resolve-Path $UserModeDirectory).Path
$files = @('av-helper.exe','LaunchpadAVSetup.exe','LaunchpadCamera.dll','LaunchpadAudio.sys','LaunchpadAudio.inf','LaunchpadAudio.cat')
foreach ($name in $files) {
  $source = if ($name -match '\.(sys|inf|cat)$') { Join-Path $driver $name } else { Join-Path $user $name }
  if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing $source" }
  if ($name -notmatch '\.inf$') {
    # SYS may be catalog-signed without an embedded signature.
    if ($name -notmatch '\.sys$') {
      $signature = Get-AuthenticodeSignature -LiteralPath $source
      if ($signature.Status -ne 'Valid') { throw "Invalid release signature: $name ($($signature.Status))" }
      if ($name -eq 'LaunchpadAudio.cat' -and $signature.SignerCertificate.Subject -notmatch 'Microsoft Windows Hardware Compatibility Publisher') { throw 'Audio catalog must be signed by the Microsoft hardware program.' }
    }
  }
}
foreach ($name in @('LaunchpadAudio.sys','LaunchpadAudio.inf')) {
  & signtool.exe verify /q /kp /c (Join-Path $driver 'LaunchpadAudio.cat') (Join-Path $driver $name)
  if ($LASTEXITCODE) { throw "Kernel signing/catalog verification failed: $name" }
}
$destination = Join-Path $PSScriptRoot 'bin'
New-Item -ItemType Directory -Force $destination | Out-Null
# Invalidate the previous manifest before replacing any file.
Remove-Item (Join-Path $destination 'manifest.json') -ErrorAction SilentlyContinue
$hashes = @{}
foreach ($name in $files) {
  $source = if ($name -match '\.(sys|inf|cat)$') { Join-Path $driver $name } else { Join-Path $user $name }
  $target = Join-Path $destination $name
  Copy-Item -LiteralPath $source -Destination $target -Force
  $hashes[$name] = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
}
Copy-Item "$PSScriptRoot/LICENSE-audio", "$PSScriptRoot/LICENSE-camera", "$PSScriptRoot/UPSTREAM-audio.md", "$PSScriptRoot/UPSTREAM-camera.md" -Destination $destination -Force
@{version=1;platform='win32';arch='x64';releaseSigned=$true;sha256=$hashes} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $destination 'manifest.json') -Encoding UTF8
Write-Output 'Verified signed Windows AV components are ready to embed. Nothing was installed on this computer.'
