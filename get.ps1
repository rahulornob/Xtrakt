# Installs or updates Xtrakt on Windows. Paste this into PowerShell:
#   irm https://raw.githubusercontent.com/rahulornob/Xtrakt/main/get.ps1 | iex
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $url = if ($env:XTRAKT_URL) { $env:XTRAKT_URL } else { 'https://codeload.github.com/rahulornob/Xtrakt/zip/refs/heads/main' }
  $app = Join-Path $env:LOCALAPPDATA 'Xtrakt'
  $ext = Join-Path $app 'extension'
  $work = Join-Path $app ('get-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  try {
    New-Item -ItemType Directory -Force $work | Out-Null
    Write-Host 'Downloading Xtrakt'
    $new = $null
    foreach ($try in 1..3) {      # also covers the server answering with a web page instead of the file
      try {
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile "$work\x.zip"
        Expand-Archive "$work\x.zip" "$work\new" -Force
        $new = Get-ChildItem "$work\new" -Directory | Where-Object { (Test-Path "$($_.FullName)\manifest.json") -and (Test-Path "$($_.FullName)\install.ps1") } | Select-Object -First 1
      } catch { }
      if ($new) { break }
      Start-Sleep 2
    }
    if (-not $new) { throw 'Could not download Xtrakt. Check your internet and try again.' }

    Write-Host 'Installing the helper (a minute or two the first time)'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$($new.FullName)\install.ps1"
    if ($LASTEXITCODE -ne 0) { throw 'Xtrakt was not installed.' }

    $had = Test-Path $ext
    # Copy into place: Chrome may be holding the old folder open.
    if ($had) { Get-ChildItem $ext -Force | Remove-Item -Recurse -Force } else { New-Item -ItemType Directory $ext | Out-Null }
    Copy-Item "$($new.FullName)\*" $ext -Recurse -Force

    Write-Host ''
    if ($had) {
      Write-Host 'Xtrakt is updated. In chrome://extensions, click the reload icon on Xtrakt.'
    } else {
      Write-Host 'Almost done. Chrome needs you to add the extension yourself, once:'
      Write-Host ''
      Write-Host '  1. In chrome://extensions, turn on Developer mode (top right).'
      Write-Host '  2. Click Load unpacked.'
      Write-Host '  3. Paste this path into the Folder box and click Select Folder:'
      Write-Host ''
      Write-Host "     $ext"
      Write-Host ''
      try { Set-Clipboard $ext; Write-Host 'The path is already copied, so you can just paste it.' } catch { }
    }
    try { Start-Process chrome.exe 'chrome://extensions' } catch { Write-Host 'Open Chrome and go to chrome://extensions to continue.' }
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
  } finally {
    if (Test-Path $work) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
  }
}
