param(
    [ValidateSet('parakeet', 'qwen3-asr', 'faster-whisper')][string]$Engine = 'faster-whisper',
    [ValidateSet('auto', 'cpu', 'cuda')][string]$Device = 'cpu',
    [string]$WhisperModel = 'large-v3',
    [int]$Port = 8765,
    [string]$CookiesFile = '',
    [switch]$Install
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $projectRoot ".venv-asr/$Engine"
$runtimePython = Join-Path $runtimeDir 'Scripts/python.exe'
$cacheDir = Join-Path $projectRoot '.local-asr-data/uv-cache'
if ($Install) {
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        throw 'Install uv first, or follow the manual Python 3.12 instructions in local-asr/README.md.'
    }
    if (-not (Test-Path -LiteralPath $runtimePython)) {
        & uv venv --python 3.12 --cache-dir $cacheDir $runtimeDir
        if ($LASTEXITCODE -ne 0) { throw 'Unable to create the isolated Python environment.' }
    }
    $requirementsName = @{ 'parakeet'='requirements-parakeet.txt'; 'qwen3-asr'='requirements-qwen.txt'; 'faster-whisper'='requirements-whisper.txt' }[$Engine]
    & uv pip install --python $runtimePython --cache-dir $cacheDir -r (Join-Path $PSScriptRoot $requirementsName)
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. See local-asr/README.md for platform requirements.' }
}
if (-not (Test-Path -LiteralPath $runtimePython)) { throw "Run this script with -Engine $Engine -Install first." }
$serviceArgs = @((Join-Path $PSScriptRoot 'server.py'), '--device', $Device, '--port', $Port, '--whisper-model', $WhisperModel)
if ($CookiesFile) {
    if (-not (Test-Path -LiteralPath $CookiesFile -PathType Leaf)) { throw 'Cookie file does not exist.' }
    $serviceArgs += @('--cookies-file', (Resolve-Path -LiteralPath $CookiesFile).Path)
}
& $runtimePython @serviceArgs
