# Compiles the installer (windows/build.ts runs this on Windows): Inno Setup 6, where its own installer puts it.
param([string]$Version, [string]$Source, [string]$Output, [string]$Iscc = $env:THREERT_ISCC, [string]$SignCommand)
$ErrorActionPreference = 'Stop'
$iscc = @($Iscc, "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "C:\work\tools\InnoSetup6\ISCC.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw "Inno Setup 6 is not installed (https://jrsoftware.org/isinfo.php)" }
$options = @('/Q', "/DVersion=$Version", "/DSource=$Source", "/DOutput=$Output")
if ($SignCommand) { $options += @('/DThreeRTSigned', "/SThreeRTSign=$SignCommand") }
& $iscc @options (Join-Path $PSScriptRoot 'ThreeRT.iss')
exit $LASTEXITCODE
