$ErrorActionPreference = 'Stop'
$editor = Resolve-Path "$PSScriptRoot/../frontend"
$bundle = Join-Path $PSScriptRoot 'bundle'
# Build into a fresh staging directory. Never ship arbitrary files from the editor.
$stage = Join-Path $PSScriptRoot ('target/tiltup-' + [Guid]::NewGuid().ToString('N'))
Push-Location $editor
try {
  node node_modules/vite/bin/vite.js build --config vite.beta.config.ts --mode desktop --outDir $stage
  if ($LASTEXITCODE) {throw 'Editor build failed'}
} finally { Pop-Location }
# The page is written for the web. Here it needs no search or sharing text, and its icon sits beside it.
$page = Get-Content -LiteralPath "$stage/editor.html" -Raw
$icon = [regex]::Match($page, '/assets/(tiltup-favicon-[a-zA-Z0-9_-]+\.svg)').Groups[1].Value
if (!$icon) {throw 'Expected the page icon'}
$page = $page.Replace("/assets/$icon", '/tiltup-favicon.svg') -replace '(?m)^\s*<meta (name="(description|twitter:[a-z]+)"|property="og:[a-z:_]+")[^>]*>\r?\n' -replace '<title>[^<]*</title>', '<title>Tiltup</title>'
if ($page -match 'https?://' -or $page -notmatch '<title>Tiltup</title>') {throw 'The editor page still names a site'}
[IO.File]::WriteAllText("$stage/editor.html", $page)
$assets = Get-ChildItem -LiteralPath "$stage/assets" | Where-Object { $_.Name -cne $icon }
if (!$assets -or ($assets | Where-Object { $_.PSIsContainer -or $_.Name -cnotmatch '^[a-zA-Z0-9_.-]+\.(js|mjs|css|woff2?|wasm|mp4|webp)$' })) {throw 'Unexpected editor assets'}
if (Test-Path -LiteralPath $bundle) {
  if ((Get-Item -LiteralPath $bundle -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected bundle link'}
  Move-Item -LiteralPath $bundle -Destination "$stage-prior"
}
New-Item -ItemType Directory -Path "$bundle/assets" | Out-Null
foreach ($file in $assets) { Copy-Item -LiteralPath $file.FullName -Destination "$bundle/assets" }
# The caption worker has a policy of its own in the app, found by this name.
if (@($assets | Where-Object { $_.Name -cmatch '^captionWorker-[a-zA-Z0-9_-]+\.js$' }).Count -ne 1) {throw 'Expected one caption worker'}
foreach ($name in @('editor.html','tiltup-favicon.svg','MEDIA-NOTICE.txt')) {
  Copy-Item -LiteralPath "$stage/$name" -Destination $bundle
}
foreach ($name in @('index.html','app.js','folders.js','folders.css','foil.css','motion.css','motion.js','wall.js','find.js','library.js','footage.js','convert.js','styles.css','icon.svg','nunito.woff2')) {
  Copy-Item -LiteralPath "$PSScriptRoot/ui/$name" -Destination $bundle
}
