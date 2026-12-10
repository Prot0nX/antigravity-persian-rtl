param(
    [switch]$Gui
)

$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Error 'Node.js 22.13+ is required. Install Node.js from https://nodejs.org and re-run.'
    exit 1
}

$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { '' }
$localPluginJson = if ($scriptDir) { Join-Path $scriptDir 'plugin.json' } else { '' }

if ($localPluginJson -and (Test-Path $localPluginJson)) {
    if ($Gui) {
        & $nodeCmd.Source (Join-Path $scriptDir 'scripts\gui-manager.mjs')
        exit $LASTEXITCODE
    }
    & $nodeCmd.Source (Join-Path $scriptDir 'scripts\install.mjs')
    exit $LASTEXITCODE
}

$tmpRoot = Join-Path ([IO.Path]::GetTempPath()) ("agy-persian-rtl-" + [guid]::NewGuid().ToString('N'))
$zipPath = Join-Path $tmpRoot 'repo.zip'
$extractDir = Join-Path $tmpRoot 'src'

try {
    New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null
    $url = 'https://github.com/Prot0nX/antigravity-persian-rtl/archive/refs/heads/main.zip'
    Write-Host 'Downloading Antigravity Persian RTL Plugin...'
    Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing
    Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
    $repoDir = Get-ChildItem -Path $extractDir -Directory | Select-Object -First 1 -ExpandProperty FullName
    if ($Gui) {
        & $nodeCmd.Source (Join-Path $repoDir 'scripts\gui-manager.mjs')
        exit $LASTEXITCODE
    }
    & $nodeCmd.Source (Join-Path $repoDir 'scripts\install.mjs')
    exit $LASTEXITCODE
} finally {
    if (Test-Path $tmpRoot) {
        Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
