# Sets up the Xtrakt helper on Windows. Safe to run again at any time.
# Everything goes in %LOCALAPPDATA%\Xtrakt. Run with:
#   powershell -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'      # the progress bar makes downloads far slower
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$App = Join-Path $env:LOCALAPPDATA 'Xtrakt'
$Bin = Join-Path $App 'bin'

# Pinned versions. Each download must match its SHA-256 or it is thrown away.
# These are 64-bit Intel builds; Windows on ARM runs them too.
$Python = 'cpython-3.13-windows-x86_64'
$FF = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1'
$Tools = @(
  @('uv', 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip', '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'),
  @('deno', 'https://github.com/denoland/deno/releases/download/v2.9.10/deno-x86_64-pc-windows-msvc.zip', 'a450f28de01bcad49005eb4a1963883e871c19a0a1f642292882e5d079f3482d'),
  @('ffmpeg', "$FF/ffmpeg-win32-x64.gz", '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77'),
  @('ffprobe', "$FF/ffprobe-win32-x64.gz", 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d')
)

function Get-Tool($name, $url, $sum, $work) {
  $exe = Join-Path $Bin "$name.exe"
  $stamp = Join-Path $Bin ".$name"
  # The stamp records which download a tool came from, so reruns skip what is already here.
  if ((Test-Path $exe) -and (Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $sum)) { return }
  $file = Join-Path $work ($url.Split('/')[-1])
  for ($try = 1; ; $try++) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file; break }
    catch { if ($try -ge 3) { throw "Could not download $name. Check your internet and run this again." }; Start-Sleep 2 }
  }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $sum) { throw "The $name download did not match its checksum, so it was not installed." }
  if ($file.EndsWith('.zip')) {
    $dir = Join-Path $work $name
    Expand-Archive $file $dir -Force
    $got = Get-ChildItem $dir -Recurse -Filter "$name.exe" | Select-Object -First 1
    Move-Item $got.FullName $exe -Force
  } else {
    $in = [IO.File]::OpenRead($file); $out = [IO.File]::Create("$exe.new")
    $gz = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
    try { $gz.CopyTo($out) } finally { $gz.Dispose(); $out.Dispose(); $in.Dispose() }
    Move-Item "$exe.new" $exe -Force
  }
  [IO.File]::WriteAllText($stamp, $sum)
}

function Invoke-Tool($what) {      # runs the rest of the arguments and stops if they fail
  $exe, $rest = $args
  & $exe @rest
  if ($LASTEXITCODE -ne 0) { throw $what }
}

$work = $null
try {
  New-Item -ItemType Directory -Force $Bin | Out-Null
  # Windows locks files in use, so close our own helper if Chrome has it open.
  Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$App\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
  $work = Join-Path $App ('setup-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory $work | Out-Null

  Write-Host 'Getting the tools (about 120 MB the first time)'
  foreach ($t in $Tools) { Get-Tool $t[0] $t[1] $t[2] $work }

  Write-Host 'Setting up the download engine'
  $env:UV_PYTHON_INSTALL_DIR = Join-Path $App 'python'
  $env:UV_CACHE_DIR = Join-Path $work 'uv'
  $env:UV_NO_CONFIG = '1'
  $uv = Join-Path $Bin 'uv.exe'
  $py = Join-Path $App 'env\Scripts\python.exe'
  $cfg = Join-Path $App 'env\pyvenv.cfg'
  $good = (Test-Path $py) -and (Test-Path $cfg) -and (Get-Content $cfg -Raw).Contains((Join-Path $App 'python\cpython-3.13'))
  if ($good) { & $py -c 'pass'; $good = $LASTEXITCODE -eq 0 }
  if (-not $good) {
    Invoke-Tool 'Could not set up Python.' $uv python install -q --no-bin $Python
    Invoke-Tool 'Could not set up Python.' $uv venv -q --clear --python-preference only-managed --python $Python (Join-Path $App 'env')
  }
  Invoke-Tool 'Could not install the download engine.' $uv pip install -q -U --compile-bytecode --python $py 'yt-dlp[default,curl-cffi]' gallery-dl
  # Windows checks every new program the first time it runs. Doing it now keeps the first scan fast.
  Invoke-Tool 'The download engine did not start.' $py -c 'import yt_dlp, yt_dlp.extractor.extractors, curl_cffi'
  foreach ($t in @(@('deno', '--version'), @('ffmpeg', '-version'), @('ffprobe', '-version'))) {
    & (Join-Path $Bin "$($t[0]).exe") $t[1] | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$($t[0]) did not start on this computer." }
  }

  Copy-Item (Join-Path $PSScriptRoot 'helper\host.py') (Join-Path $App 'host.py') -Force
  $bat = Join-Path $App 'xtrakt-host.bat'
  [IO.File]::WriteAllText($bat, "@echo off`r`n`"%~dp0env\Scripts\python.exe`" -X utf8 `"%~dp0host.py`" 2>nul`r`n")
  $id = (Get-Content (Join-Path $PSScriptRoot 'helper\extension-id') -Raw).Trim()
  $manifest = Join-Path $App 'com.xtrakt.helper.json'
  $json = [ordered]@{ name = 'com.xtrakt.helper'; description = 'Xtrakt helper'; path = $bat; type = 'stdio'; allowed_origins = @("chrome-extension://$id/") } | ConvertTo-Json
  [IO.File]::WriteAllText($manifest, $json)      # UTF-8 without a byte order mark, which Chrome needs
  $key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.xtrakt.helper'
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name '(default)' -Value $manifest
  Write-Host 'Xtrakt is ready. Open it from the Chrome toolbar.'
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
} finally {
  if ($work -and (Test-Path $work)) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
}
