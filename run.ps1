# Start OnNote on Windows. The first run sets up a private Python environment
# inside this folder (a few minutes, 1 to 3 GB). Nothing is installed system-wide.
# Normally started by double-clicking OnNote.bat.
$ErrorActionPreference = 'Continue'  # native programs write progress to stderr; failures are checked by exit code
Set-Location -LiteralPath $PSScriptRoot

$Venv  = Join-Path $PSScriptRoot '.venv'
$Py    = Join-Path $Venv 'Scripts\python.exe'
$Ready = Join-Path $Venv '.onnote-ready'
$Tools = Join-Path $PSScriptRoot '.tools'

function Say($text) { Write-Host $text }

function Fail($text) {
  Say ''
  Say $text
  if (-not $env:ONNOTE_YES) { Read-Host 'Press Enter to close' | Out-Null }
  exit 1
}

# A Python 3.10 to 3.12 already on this PC, through the "py" launcher or on PATH.
function Find-Python {
  if ($env:ONNOTE_FORCE_UV) { return $null }
  foreach ($v in '3.11', '3.12', '3.10') {
    if (Get-Command py -ErrorAction SilentlyContinue) {
      $exe = & py "-$v" -c 'import sys; print(sys.executable)' 2>$null
      if ($LASTEXITCODE -eq 0 -and $exe) { return $exe.Trim() }
    }
  }
  foreach ($name in 'python3.11', 'python3.12', 'python3.10', 'python') {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -notlike '*WindowsApps*') {  # the Store stub only opens the Store
      $ver = & $cmd.Source -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>$null
      if ($ver -in '3.10', '3.11', '3.12') { return $cmd.Source }
    }
  }
  return $null
}

# The packages, then PyTorch built for NVIDIA graphics cards when this PC has one
# (much faster analysis; the standard build only uses the processor).
function Install-Packages([scriptblock]$pip) {
  if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
    Say 'An NVIDIA graphics card was found: installing the PyTorch build that uses it (about 2.5 GB).'
    & $pip install --quiet torch torchaudio --index-url https://download.pytorch.org/whl/cu124
    if ($LASTEXITCODE -ne 0) { Say 'That did not work; continuing with the standard build.' }
  }
  & $pip install --quiet -r requirements.txt
  if ($LASTEXITCODE -ne 0) { Fail 'The setup did not complete. Check the internet connection and start OnNote again.' }
}

function Setup-WithPython($exe) {
  Say "Setting up OnNote with $exe (first run only, a few minutes)..."
  if (Test-Path $Venv) { Remove-Item -Recurse -Force $Venv }
  & $exe -m venv $Venv
  if ($LASTEXITCODE -ne 0) { Fail 'Python could not create the environment for OnNote.' }
  & $Py -m pip install --quiet --upgrade pip
  Install-Packages { & $Py -m pip @args }
}

function Setup-WithUv {
  Say 'No Python 3.10 to 3.12 was found on this PC.'
  Say 'OnNote can download a private copy (about 30 MB, using the uv installer from astral.sh).'
  Say "It goes into this folder only: $Tools"
  if (-not $env:ONNOTE_YES) {
    $answer = Read-Host 'Download it now? [Y/n]'
    if ($answer -and $answer -notmatch '^[Yy]') { Fail 'Stopped. Install Python 3.11 from https://www.python.org/downloads/ and start OnNote again.' }
  }
  New-Item -ItemType Directory -Force -Path $Tools | Out-Null
  $uv = Join-Path $Tools 'uv.exe'
  if (-not (Test-Path $uv)) {
    # installs the single "uv" program into .tools and touches nothing else on this PC
    $env:UV_UNMANAGED_INSTALL = $Tools
    $env:UV_NO_MODIFY_PATH = '1'
    try {
      Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression | Out-Null
    } catch { }
    if (-not (Test-Path $uv)) { Fail 'The download failed. Check the internet connection, or install Python 3.11 from https://www.python.org/downloads/ and start OnNote again.' }
  }
  $env:UV_PYTHON_INSTALL_DIR = Join-Path $Tools 'python'
  Say 'Setting up OnNote with a private Python 3.11 (first run only, a few minutes)...'
  if (Test-Path $Venv) { Remove-Item -Recurse -Force $Venv }
  & $uv venv --quiet --python 3.11 --managed-python $Venv
  if ($LASTEXITCODE -ne 0) { Fail 'The private Python could not be set up.' }
  Install-Packages { & $uv pip @args --python $Py }
}

# (Re)build the environment when it is missing, unfinished, or broken by moving the folder.
$healthy = (Test-Path $Ready) -and (Test-Path $Py)
if ($healthy) { & $Py -c 'import sys' 2>$null; $healthy = ($LASTEXITCODE -eq 0) }
if (-not $healthy) {
  $exe = Find-Python
  if ($exe) { Setup-WithPython $exe } else { Setup-WithUv }
  & $Py -c 'import fastapi, uvicorn, torch, demucs, torchcrepe, imageio_ffmpeg, pedalboard'
  if ($LASTEXITCODE -ne 0) { Fail 'The setup did not complete. Check the internet connection and start OnNote again.' }
  New-Item -ItemType File -Force -Path $Ready | Out-Null
  Say 'Setup finished.'
}

if ($env:ONNOTE_SETUP_ONLY) { exit 0 }
& $Py -W ignore -m onnote @args
exit $LASTEXITCODE
