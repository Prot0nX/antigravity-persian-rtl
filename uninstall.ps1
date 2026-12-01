$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { '' }
$localUninstall = if ($scriptDir) { Join-Path $scriptDir 'scripts\uninstall.mjs' } else { '' }

if ($nodeCmd -and $localUninstall -and (Test-Path $localUninstall)) {
    & $nodeCmd.Source $localUninstall
    exit $LASTEXITCODE
}

$pluginDir = Join-Path $env:USERPROFILE '.gemini\config\plugins\antigravity-persian-rtl'
if (Test-Path $pluginDir) {
    Remove-Item -LiteralPath $pluginDir -Recurse -Force
    Write-Host "Removed plugin from $pluginDir"
} else {
    Write-Host "Plugin is not installed at $pluginDir"
}
