# Creates one per-user shortcut. Place beside the verified private executable.
[CmdletBinding()]
param(
    [switch]$Remove,
    [string]$Folder = [Environment]::GetFolderPath('Programs')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Folder -PathType Container)) { throw 'Choose an existing shortcut folder.' }
$path = Join-Path (Resolve-Path -LiteralPath $Folder).Path 'Tiltup.lnk'
$exe = Join-Path $PSScriptRoot 'momentsnip-desktop.exe'
$icon = Join-Path $PSScriptRoot 'tiltup.ico'
$exists = Test-Path -LiteralPath $path
if ($exists -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The existing Tiltup shortcut is a link to another file. Leave it in place.'
}
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($path)
if ($exists -and ($link.TargetPath -ne $exe -or $link.Arguments -cne '--tiltup')) {
    throw 'A different Tiltup shortcut already exists. Remove it from its original kit first.'
}
if ($Remove) {
    if ($exists) { Remove-Item -LiteralPath $path }
    return
}
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Place this script beside momentsnip-desktop.exe.' }
$link.TargetPath = $exe
$link.Arguments = '--tiltup'
$link.WorkingDirectory = $PSScriptRoot
$link.Description = 'Open Tiltup to edit a video on this computer'
if (Test-Path -LiteralPath $icon -PathType Leaf) { $link.IconLocation = "$icon,0" }
$link.Save()
Write-Output "Created $path"
