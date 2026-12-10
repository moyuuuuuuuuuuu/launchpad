param(
  [Parameter(Mandatory=$true)][ValidateSet('Install','Update','Stop','Remove','Resume')][string]$Action,
  [string]$AppExecutable,
  [string]$OwnerSid,
  [string]$DataDirectory,
  [int]$Port = 43120
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$serviceName = 'LaunchpadPreLogin'
$root = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'LaunchpadService'
$connectionPath = Join-Path $root 'connection.json'
$wrapper = Join-Path $root 'launchpad-service.exe'
$xmlPath = Join-Path $root 'launchpad-service.xml'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Assert-LocalDirectory([string]$Directory) {
  if ($Directory -notmatch '^[A-Za-z]:\\' -or $Directory.Contains('"')) { throw 'Only local, absolute directories are supported.' }
  $current = [IO.Path]::GetFullPath($Directory)
  while ($current) {
    if (Test-Path -LiteralPath $current) {
      $item = Get-Item -LiteralPath $current -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse points are not supported for service storage or code.' }
    }
    $parent = [IO.Path]::GetDirectoryName($current.TrimEnd('\'))
    if (!$parent -or $parent -eq $current) { break }
    $current = $parent
  }
}
function Set-RootAcl {
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
  foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  }
  foreach ($sid in @('S-1-5-19',$script:connection.ownerSid)) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), 'ReadAndExecute', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  }
  Set-Acl -LiteralPath $root -AclObject $acl
}
function Write-Connection {
  $temporary = Join-Path $root 'connection.pending.json'
  [IO.File]::WriteAllText($temporary, ($script:connection | ConvertTo-Json -Compress), $utf8)
  if (Test-Path -LiteralPath $connectionPath) { [IO.File]::Replace($temporary, $connectionPath, $null) }
  else { [IO.File]::Move($temporary, $connectionPath) }
}
function Invoke-Wrapper([string]$Command) {
  & $wrapper $Command
  if ($LASTEXITCODE -ne 0) { throw "Windows service wrapper failed: $Command ($LASTEXITCODE)" }
}
function Escape-Xml([string]$Value) { return [Security.SecurityElement]::Escape($Value) }

try {
  $admin = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (!$admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator privileges are required.' }
  Assert-LocalDirectory $root
  if (Test-Path -LiteralPath $root) {
    $owner = (Get-Acl -LiteralPath $root).GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin @('S-1-5-18','S-1-5-32-544')) { throw 'The service folder is not administrator-owned; no executable was run.' }
  }
  foreach ($managed in @($connectionPath,$wrapper,$xmlPath,(Join-Path $root 'logs'))) { Assert-LocalDirectory $managed }
  $service = Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
  if ($service -and $service.PathName.Trim('"') -ne $wrapper) { throw 'A different service already uses this name; no changes made.' }
  if (Test-Path -LiteralPath $connectionPath) {
    $connection = Get-Content -LiteralPath $connectionPath -Raw | ConvertFrom-Json
    if ($connection.schema -ne 1 -or $connection.ownerSid -notmatch '^S-1-5-21-(\d+-){3}\d+$' -or $connection.secret -notmatch '^[a-f0-9]{64}$' -or $connection.endpoint -notmatch '^\\\\\.\\pipe\\launchpad-service-[a-f0-9]{32}$') { throw 'Existing service settings are damaged; pairing data was preserved.' }
  }
  if ($OwnerSid -and $connection -and $OwnerSid -ne $connection.ownerSid) { throw 'Another Windows user owns this background service.' }
  if ($Action -eq 'Resume') {
    if ($service -and $connection -and $connection.enabled -and $service.State -ne 'Running') { Invoke-Wrapper 'start' }
    exit 0
  }
  if ($service -and $service.State -ne 'Stopped') {
    Stop-Service -Name $serviceName
    (Get-Service -Name $serviceName).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
  }
  if ($Action -eq 'Stop') { exit 0 }
  if ($Action -eq 'Remove') {
    if ($service) { Invoke-Wrapper 'uninstall' }
    if ($connection) { $connection.enabled = $false; Write-Connection }
    Get-NetFirewallRule -Name 'LaunchpadPreLogin-TCP','LaunchpadPreLogin-mDNS' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    # Keep the original agent data and service settings for an intentional reinstall.
    exit 0
  }
  if ($Action -eq 'Update' -and (!$service -or !$connection -or !$connection.enabled)) { exit 0 }
  $AppExecutable = [IO.Path]::GetFullPath($AppExecutable)
  $appDirectory = Split-Path -Parent $AppExecutable
  Assert-LocalDirectory $appDirectory
  $programFiles = [Environment]::GetFolderPath('ProgramFiles')
  if (!$AppExecutable.StartsWith($programFiles.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $AppExecutable -PathType Leaf)) { throw 'Install the computer companion for all users under Program Files before enabling the service.' }
  $resources = Join-Path $appDirectory 'resources'
  $source = Join-Path $resources 'windows-service'
  $buildVersion = (Get-Content -LiteralPath (Join-Path $source 'build-version.json') -Raw | ConvertFrom-Json).version
  if ($buildVersion -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$') { throw 'Invalid packaged service version.' }
  $metadata = Get-Content -LiteralPath (Join-Path $source 'winsw.json') -Raw | ConvertFrom-Json
  $sourceWrapper = Join-Path $source 'bin\launchpad-service.exe'
  if ((Get-FileHash -LiteralPath $sourceWrapper -Algorithm SHA256).Hash -ne $metadata.sha256) { throw 'Windows service component checksum mismatch.' }
  if (!(Test-Path -LiteralPath (Join-Path $resources 'agent\windows-service.mjs') -PathType Leaf)) { throw 'Windows service entry point is missing.' }
  if ($Action -eq 'Install') {
    if ($OwnerSid -notmatch '^S-1-5-21-(\d+-){3}\d+$' -or $Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid owner or service port.' }
    $profile = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$OwnerSid").ProfileImagePath
    $profile = [Environment]::ExpandEnvironmentVariables($profile)
    $DataDirectory = [IO.Path]::GetFullPath($DataDirectory)
    Assert-LocalDirectory $DataDirectory
    if (!$DataDirectory.StartsWith($profile.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $DataDirectory) -ne 'LaunchpadAgent') { throw 'Agent data must be inside the selected Windows user profile.' }
    if (!(Test-Path -LiteralPath (Join-Path $DataDirectory 'config.json') -PathType Leaf)) { throw 'Start the desktop companion first; the service will not create a replacement identity.' }
    if ($connection -and ($connection.ownerSid -ne $OwnerSid -or $connection.dataDir -ne $DataDirectory)) { throw 'Another user owns this service; existing pairing data was preserved.' }
    if (!$connection) {
      $bytes = New-Object byte[] 32; $random = [Security.Cryptography.RandomNumberGenerator]::Create(); $random.GetBytes($bytes); $random.Dispose()
      $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
      $connection = [PSCustomObject]@{ schema=1; enabled=$true; ownerSid=$OwnerSid; secret=$secret; endpoint=('\\.\pipe\launchpad-service-' + [Guid]::NewGuid().ToString('N')); dataDir=$DataDirectory; port=$Port }
    }
  }
  Assert-LocalDirectory $connection.dataDir
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  Set-RootAcl
  $logs = Join-Path $root 'logs'; New-Item -ItemType Directory -Path $logs -Force | Out-Null
  & icacls.exe $logs /grant '*S-1-5-19:(OI)(CI)M' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Cannot grant service log access.' }
  & icacls.exe $connection.dataDir /grant '*S-1-5-19:(OI)(CI)M' /T /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Cannot grant service access to the original agent data.' }
  Copy-Item -LiteralPath $sourceWrapper -Destination $wrapper -Force
  $connection | Add-Member -NotePropertyName 'version' -NotePropertyValue $buildVersion -Force
  $connection.enabled = $true; Write-Connection
  $exe = Escape-Xml $AppExecutable
  $entry = Escape-Xml (Join-Path $resources 'agent\windows-service.mjs')
  $config = Escape-Xml $connectionPath
  $logPath = Escape-Xml $logs
  $working = Escape-Xml $resources
  $xml = @"
<service>
  <id>LaunchpadPreLogin</id><name>Launchpad pre-login connection</name>
  <description>Keeps the paired computer online before Windows login. Desktop control runs in the user session.</description>
  <executable>$exe</executable><workingdirectory>$working</workingdirectory>
  <startarguments>&quot;$entry&quot; --connection &quot;$config&quot;</startarguments>
  <stoparguments>&quot;$entry&quot; --connection &quot;$config&quot; --stop</stoparguments>
  <env name="ELECTRON_RUN_AS_NODE" value="1"/><env name="NODE_OPTIONS" value=""/><env name="NODE_PATH" value=""/>
  <serviceaccount><domain>NT AUTHORITY</domain><user>LocalService</user></serviceaccount>
  <startmode>Automatic</startmode><stoptimeout>25 sec</stoptimeout>
  <onfailure action="restart" delay="15 sec"/><resetfailure>1 hour</resetfailure>
  <logpath>$logPath</logpath><log mode="roll-by-size"><sizeThreshold>1024</sizeThreshold><keepFiles>3</keepFiles></log>
</service>
"@
  [IO.File]::WriteAllText($xmlPath, $xml, $utf8)
  if (!$service) { Invoke-Wrapper 'install' }
  # Only this installed executable and the fixed agent port; never Public profile.
  Get-NetFirewallRule -Name 'LaunchpadPreLogin-TCP','LaunchpadPreLogin-mDNS' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -Name 'LaunchpadPreLogin-TCP' -DisplayName 'Launchpad paired computer (private LAN)' -Direction Inbound -Action Allow -Program $AppExecutable -Protocol TCP -LocalPort $connection.port -Profile Private,Domain | Out-Null
  New-NetFirewallRule -Name 'LaunchpadPreLogin-mDNS' -DisplayName 'Launchpad discovery (private LAN)' -Direction Inbound -Action Allow -Program $AppExecutable -Protocol UDP -LocalPort 5353 -Profile Private,Domain | Out-Null
  Invoke-Wrapper 'start'
  (Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
  exit 0
} catch {
  # No identity reset, data migration, service-account password or automatic login.
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
