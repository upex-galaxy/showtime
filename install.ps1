param([Parameter(Mandatory)][string]$File, [Parameter(Mandatory)][string]$TrustedSHA256)
$ErrorActionPreference = 'Stop'
$Bin = Join-Path $HOME '.local\bin'
New-Item -ItemType Directory -Force -Path $Bin | Out-Null
$Dest = Join-Path $Bin 'showtime.exe'
$Stage = Join-Path $Bin "$([guid]::NewGuid()).exe"
try {
    Copy-Item -LiteralPath $File -Destination $Stage
    if ((Get-FileHash -LiteralPath $Stage -Algorithm SHA256).Hash -ne $TrustedSHA256) { throw 'Checksum mismatch' }
    $Info = & $Stage doctor --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $Info.protocol -ne 1) { throw 'Incompatible binary' }
    if (Test-Path $Dest) { [IO.File]::Replace($Stage, $Dest, "$Dest.previous") }
    else { [IO.File]::Move($Stage, $Dest) }
    Write-Output "Installed $Dest"
} finally {
    if (Test-Path $Stage) { Remove-Item -LiteralPath $Stage }
}
