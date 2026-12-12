@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8);$i=$s.IndexOf('#PSSTART');iex $s.Substring($i+8)"
echo.
pause
exit /b
#PSSTART
$ErrorActionPreference = 'Continue'
$appUrl = 'https://mahmoudelnemr94-ship-it.github.io/autoz-installments-demo/'
$profileDir = Join-Path $env:LOCALAPPDATA 'AutoZApp'
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
$icoPath = Join-Path $profileDir 'AutoZ.ico'

function Test-Exe($base, $rest) {
  if (-not $base) { return $null }
  $p = Join-Path $base $rest
  if (Test-Path $p) { return $p }
  return $null
}
$candidates = @(
  (Test-Exe $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Test-Exe ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Test-Exe $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
  (Test-Exe $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
  (Test-Exe ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe')
)
$browser = $null
foreach ($c in $candidates) { if ($c) { $browser = $c; break } }
if (-not $browser) {
  Write-Host 'مش لاقي Chrome ولا Edge على الجهاز. نزّل Chrome من google.com/chrome وجرب تاني.' -ForegroundColor Red
  exit 1
}

# أيقونة أوتو زد (بنجيبها من التطبيق نفسه وقت التثبيت)
try {
  $png = (New-Object Net.WebClient).DownloadData($appUrl + 'icon-512.png')
  if ($png -and $png.Length -gt 100) {
    $ms = New-Object IO.MemoryStream
    $bw = New-Object IO.BinaryWriter($ms)
    $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
    $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0)
    $bw.Write([UInt16]1); $bw.Write([UInt16]32)
    $bw.Write([UInt32]$png.Length); $bw.Write([UInt32]22)
    $bw.Write($png); $bw.Flush()
    [IO.File]::WriteAllBytes($icoPath, $ms.ToArray())
    $bw.Dispose(); $ms.Dispose()
  }
} catch { }

$launchArgs = '--app=' + $appUrl + ' --user-data-dir="' + $profileDir + '" --no-first-run --no-default-browser-check'

function New-AppShortcut($path) {
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($path)
  $s.TargetPath = $browser
  $s.Arguments = $launchArgs
  $s.WorkingDirectory = $profileDir
  $s.Description = 'أوتو زد — أقساط وحسابات المعرض'
  if (Test-Path $icoPath) { $s.IconLocation = $icoPath }
  $s.Save()
}

$desktop = [Environment]::GetFolderPath('Desktop')
New-AppShortcut (Join-Path $desktop 'أوتو زد.lnk')
$startDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
New-AppShortcut (Join-Path $startDir 'أوتو زد.lnk')

Write-Host ''
Write-Host 'تم ✔ اتضاف اختصار "أوتو زد" على سطح المكتب وفي قائمة ابدأ.' -ForegroundColor Green
Write-Host 'افتحه مرة واحدة والنت شغال، وادخل بالرقم والباسورد — بعدها بيشتغل من غير نت.' -ForegroundColor Green
Write-Host ''
