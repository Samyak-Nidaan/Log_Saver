# Removes the Log Saver native helper registration from Chrome and Edge.
$HostName = 'com.nidaan.log_saver'
foreach ($key in @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)) {
    if (Test-Path $key) { Remove-Item -Path $key -Force; Write-Host "Removed $key" }
}
Write-Host "Now remove the extension from chrome://extensions and edge://extensions."
