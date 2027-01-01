param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
$pin = $env:SIGNPATH_CERT_SHA256
if ($pin -notmatch '^[0-9a-fA-F]{64}$') { throw 'Missing or invalid signing certificate SHA-256' }
$files = @(Get-ChildItem -LiteralPath $Folder -File -Force)
if (!$files.Count) { throw 'No signed files' }
foreach ($file in $files) {
    $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or !$sig.TimeStamperCertificate) {
        throw "Missing trusted timestamped signature on $($file.Name)"
    }
    if ($sig.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $pin) {
        throw "Unexpected signing certificate on $($file.Name)"
    }
    Write-Output "Verified $($file.Name)"
}
