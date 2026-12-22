param(
    # The Store upload to send. Default: artifacts\msix\Nuvori_<package.json version>.0_x64_store.msix,
    # made by scripts\package-msix.ps1 -Store.
    [string]$Package,
    # Upload into a draft submission and stop. Submit it later in Partner Center.
    [switch]$NoCommit,
    # Check the sign-in and the app only: upload nothing.
    [switch]$Check
)

# Sends the Store MSIX to Partner Center with the Microsoft Store Developer CLI (msstore) and
# submits it for certification. One-time setup: docs/PUBLISHING-STORES.md. msstore keeps the
# Partner Center client secret in Windows Credential Manager, not in this repository.
# Example: powershell -File scripts\publish-msstore.ps1

$ErrorActionPreference = 'Stop'

# Partner Center > Product management > Product identity: the Store ID.
$ProductId = '9MWN4TC0RWQK'

if (-not (Get-Command msstore -ErrorAction SilentlyContinue)) {
    throw 'msstore is not installed. Run: winget install Microsoft.DotNet.DesktopRuntime.9; winget install "Microsoft Store Developer CLI"'
}

if ($Check) {
    & msstore apps get $ProductId
    exit $LASTEXITCODE
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Package) {
    $version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
    $Package = Join-Path $root "artifacts\msix\Nuvori_$version.0_x64_store.msix"
}
if (-not (Test-Path -LiteralPath $Package)) {
    throw "No Store package at $Package. Run scripts\package-msix.ps1 -Store first."
}
$Package = (Resolve-Path -LiteralPath $Package).Path

# msstore takes a .msix path as the project to publish. Without --replacePackages, the new package
# replaces the previous .msix in the submission; the listing and other settings carry over.
$arguments = @('publish', $Package, '--appId', $ProductId)
if ($NoCommit) { $arguments += '--noCommit' }
Write-Host "Publishing $Package to the Microsoft Store ($ProductId)"
& msstore @arguments
exit $LASTEXITCODE
