# Only for ephemeral GitHub-hosted Windows runners. Use the same tool hashes as Desktop.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This installer is only for GitHub-hosted runners'
}
$ProgressPreference = 'SilentlyContinue'
$dest = Join-Path $env:LOCALAPPDATA 'Momentsnip/Tools'
New-Item -ItemType Directory -Force $dest | Out-Null
$source = Get-Content "$PSScriptRoot/../desktop/src/engine/setup.rs" -Raw
foreach ($id in 'ffmpeg','ytdlp') {
    $pattern = 'id: "' + $id + '",.*?url: "(https://github\.com/[^"]+)",.*?sha256: "([0-9a-f]{64})"'
    $pin = [regex]::Match($source, $pattern, 'Singleline')
    if (!$pin.Success) { throw "No download pin for $id" }
    $path = Join-Path $env:RUNNER_TEMP "$id.download"
    Invoke-WebRequest -Uri $pin.Groups[1].Value -OutFile $path -MaximumRetryCount 2
    if ((Get-FileHash $path).Hash -ne $pin.Groups[2].Value) { throw "Invalid hash for $id" }
    if ($id -eq 'ffmpeg') {
        $dir = Join-Path $env:RUNNER_TEMP 'media-tools'
        [IO.Compression.ZipFile]::ExtractToDirectory($path, $dir)
        Get-ChildItem $dir -Recurse -File -Include ffmpeg.exe,ffprobe.exe | Copy-Item -Destination $dest
    } else {
        Copy-Item $path "$dest/yt-dlp.exe"
    }
}
foreach ($tool in 'ffmpeg.exe','ffprobe.exe','yt-dlp.exe') {
    if (!(Test-Path "$dest/$tool" -PathType Leaf)) { throw "Missing $tool" }
}
$dest >> $env:GITHUB_PATH
