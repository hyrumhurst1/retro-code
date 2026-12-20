& {
    $ErrorActionPreference = 'Stop'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ((New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Close this administrator window. Run the installer from a normal PowerShell window.'
    }

    $url = 'https://github.com/hyrumhurst1/retro-code/releases/latest/download/RETRO-CODE-Setup.exe'
    $work = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
    $file = Join-Path $work.FullName 'RETRO-CODE-Setup.exe'
    $ProgressPreference = 'SilentlyContinue'
    Write-Host 'Getting the published RETRO CODE checksum.'
    Invoke-WebRequest -UseBasicParsing -Uri "$url.sha256" -OutFile "$file.sha256"
    $checksum = (Get-Content -Raw -LiteralPath "$file.sha256").Trim()
    if ($checksum -notmatch '^(?<hash>[a-fA-F0-9]{64})(?:\s+\*?RETRO-CODE-Setup\.exe)?$') {
        throw 'The published checksum is missing or invalid.'
    }
    $expected = $Matches.hash
    Write-Host 'Downloading RETRO CODE for Windows.'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
    Write-Host 'Verifying SHA-256 before running the installer.'
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $expected) {
        throw 'The download did not match the published checksum. Installation stopped.'
    }
    Write-Host 'Installing RETRO CODE for your Windows account.'
    $setup = Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    if ($setup.ExitCode -ne 0) { throw 'Installation failed.' }
    $shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'RETRO CODE.lnk'
    if (!(Test-Path -LiteralPath $shortcut)) { throw 'The Start menu shortcut is missing.' }
    Write-Host 'Starting RETRO CODE.'
    Start-Process -FilePath $shortcut
}
