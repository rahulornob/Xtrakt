# Removes Xtrakt and its tools. Your downloaded files are kept.
$app = Join-Path $env:LOCALAPPDATA 'Xtrakt'
Set-Location $HOME
Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$app\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 1
Remove-Item 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.xtrakt.helper' -Force -ErrorAction SilentlyContinue
if (Test-Path $app) { Remove-Item $app -Recurse -Force }
Write-Host "Xtrakt's files are removed. Now remove Xtrakt in chrome://extensions."
