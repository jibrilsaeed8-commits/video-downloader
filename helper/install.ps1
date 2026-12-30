# Sets up the yt-dlp helper for this Windows user, or removes it with -Uninstall.
#   powershell -ExecutionPolicy Bypass -File helper\install.ps1 -ExtensionId <id shown on the card>
# Writes a folder under %LOCALAPPDATA% and one registry key per browser. No admin rights.
param(
  [string]$ExtensionId,
  [switch]$Uninstall,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'VideoDownloaderHelper'),
  [switch]$SkipRegistry
)
$ErrorActionPreference = 'Stop'
$hostName = 'com.vdl.ytdlp'
$chromium = 'Google\Chrome', 'Microsoft\Edge', 'BraveSoftware\Brave-Browser', 'Chromium'
$keys = @($chromium | ForEach-Object { "HKCU:\Software\$_\NativeMessagingHosts\$hostName" })
$firefoxKey = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"

if ($Uninstall) {
  if (-not $SkipRegistry) { ($keys + $firefoxKey) | Where-Object { Test-Path $_ } | ForEach-Object { Remove-Item $_ } }
  if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
  Write-Host 'Helper removed.'
  return
}

# A Firefox ID is fixed; a Chrome, Edge or Brave one is 32 letters.
if ($ExtensionId -and $ExtensionId -notmatch '^[a-p]{32}$' -and $ExtensionId -notmatch '@') {
  throw "That does not look like an extension ID: $ExtensionId"
}
if (-not $ExtensionId) { throw 'Give -ExtensionId: the card in the extension shows it.' }

function Find-Program($name) {
  $found = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $found.Source }
}
$node = Find-Program 'node'
$ytdlp = Find-Program 'yt-dlp'
if (-not $node) { throw 'Node.js was not found. Install it: winget install OpenJS.NodeJS.LTS' }
if (-not $ytdlp) { throw 'yt-dlp was not found. Install it: winget install yt-dlp.yt-dlp' }
if (-not (Find-Program 'ffmpeg')) { Write-Warning 'ffmpeg was not found: yt-dlp needs it to join 720p+ video and sound.' }

New-Item -ItemType Directory -Force $InstallDir | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'vdl-helper.mjs') $InstallDir -Force
$utf8 = New-Object Text.UTF8Encoding $false
function Save-Text($file, $text) { [IO.File]::WriteAllText((Join-Path $InstallDir $file), $text, $utf8) }

Save-Text 'config.json' (@{ ytdlp = @($ytdlp) } | ConvertTo-Json)
# cmd reads a .cmd file in the OEM code page, so a non-English user name in the path survives.
[IO.File]::WriteAllText((Join-Path $InstallDir 'vdl-helper.cmd'),
  "@echo off`r`n`"$node`" `"%~dp0vdl-helper.mjs`" %*`r`n",
  [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage))

$manifest = @{ name = $hostName; description = 'Video Downloader yt-dlp helper'; type = 'stdio'; path = (Join-Path $InstallDir 'vdl-helper.cmd') }
function Register-Host($file, $allow, $registryKeys) {
  Save-Text $file (($manifest + $allow) | ConvertTo-Json)
  if ($SkipRegistry) { return }
  foreach ($key in $registryKeys) {
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value (Join-Path $InstallDir $file)
  }
}
if ($ExtensionId -match '@') {
  Register-Host 'firefox.json' @{ allowed_extensions = @($ExtensionId) } @($firefoxKey)
} else {
  Register-Host 'chromium.json' @{ allowed_origins = @("chrome-extension://$ExtensionId/") } $keys
}
Write-Host "Helper installed in $InstallDir. Click 'Try again' on the card."
