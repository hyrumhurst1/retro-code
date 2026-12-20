$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$runtime = Join-Path $PWD '.runtime'
[void][IO.Directory]::CreateDirectory($runtime)
$release = 'node-v24.19.0-win-x64'
$local = Join-Path $runtime "node\$release\node.exe"
$node = $null
$system = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($system) {
    $major = & $system.Source -p 'parseInt(process.versions.node, 10)'
    if ($LASTEXITCODE -eq 0 -and [int]$major -ge 24 -and (Test-Path (Join-Path (Split-Path $system.Source) 'npm.cmd'))) {
        $node = $system.Source
    }
}
if (!$node) {
    if (!(Test-Path -LiteralPath $local)) {
        $base = 'https://nodejs.org/dist/v24.19.0'
        $zip = Join-Path $runtime "$release.zip"
        $list = Join-Path $runtime 'SHASUMS256.txt'
        Write-Host 'Downloading Node.js 24 for Windows x64 from nodejs.org into this folder.'
        Invoke-WebRequest -UseBasicParsing "$base/$release.zip" -OutFile $zip
        Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt" -OutFile $list
        Write-Host 'Checking the Node.js download against the official SHA-256 list.'
        $pattern = '^([0-9a-f]{64})\s+\*?' + [regex]::Escape("$release.zip") + '$'
        $entry = @(Select-String -LiteralPath $list -Pattern $pattern)
        if ($entry.Count -ne 1 -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $entry[0].Matches[0].Groups[1].Value) {
            throw 'Node.js checksum verification failed. The download will not run.'
        }
        Write-Host 'Extracting Node.js inside .runtime.'
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $stage = Join-Path $runtime ([guid]::NewGuid().ToString())
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)
        [IO.Directory]::Move($stage, (Join-Path $runtime 'node'))
    }
    $node = $local
}
$bin = Split-Path $node
$env:PATH = "$bin;$env:PATH"
Write-Host 'Using Node.js' (& $node --version)
Write-Host 'Installing the locked dependencies. This can take a few minutes.'
& (Join-Path $bin 'npm.cmd') ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
Write-Host 'Preparing the desktop app.'
& $node -e "require('electron'); require.resolve('@openai/codex-win32-x64/package.json')"
if ($LASTEXITCODE -ne 0) { throw 'Desktop setup failed.' }
Set-Content -LiteralPath (Join-Path $runtime 'ready') -Value 'RETRO CODE' -Encoding Ascii
