# Registers the Log Saver native helper with Chrome and Edge for the current user.
# Run once (and again if this folder moves):  powershell -ExecutionPolicy Bypass -File .\install.ps1
$ErrorActionPreference = 'Stop'

$HostName    = 'com.nidaan.log_saver'
$ExtensionId = 'mdjndcpppiiakicppjfghededjedanch'  # fixed by the "key" in extension\manifest.json

$here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$hostDir  = Join-Path $here 'native_host'
$batPath  = Join-Path $hostDir 'log_saver_host.bat'
$manifest = Join-Path $hostDir "$HostName.json"
$python   = Join-Path (Split-Path -Parent $here) '.venv\Scripts\python.exe'

if (-not (Test-Path $python)) {
    throw "Python venv not found at $python. Create it first: python -m venv .venv"
}

$json = [ordered]@{
    name            = $HostName
    description     = 'Log Saver: moves downloaded logs into watched logs folders'
    path            = $batPath
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
# UTF-8 without BOM: the browsers reject a manifest that starts with a BOM.
[IO.File]::WriteAllText($manifest, $json)

foreach ($key in @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)) {
    New-Item -Path $key -Value $manifest -Force | Out-Null
    Write-Host "Registered $key"
}

Write-Host ""
Write-Host "Native helper manifest: $manifest"
Write-Host "Extension ID:           $ExtensionId"
Write-Host "Next: load the 'extension' folder as an unpacked extension, then restart the browser."
