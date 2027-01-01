param([string]$NoticeKit)
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot
# A missing or old notice stops here, before the long build.
python -I "$PSScriptRoot/package_private.py" --check
if ($LASTEXITCODE) {throw 'Dependency notices are missing or out of date'}
& "$PSScriptRoot/build-ui.ps1"
if ($LASTEXITCODE) {throw 'UI build failed'}
# Panic messages carry source paths. Keep this computer's folder names out of the build.
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$HOME=~", "--remap-path-prefix=$PSScriptRoot=desktop" -join [char]0x1f
cargo build --locked --release --bins
if ($LASTEXITCODE) {throw "Rust build failed"}
# Every package goes through the same checks. A kit only adds the MPL sources beside it.
$kit = @(if ($NoticeKit) {$NoticeKit})
python -I "$PSScriptRoot/package_private.py" @kit
if ($LASTEXITCODE) {throw 'Packaging failed'}
