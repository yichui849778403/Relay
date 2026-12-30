$ErrorActionPreference = "Stop"

# Ensure Cargo is on PATH if installed via rustup
if (Test-Path "$env:USERPROFILE\.cargo\bin") {
    $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
}

# Use an ASCII temp target directory to avoid MinGW/windres issues on non-ASCII project paths
$targetRoot = Join-Path $env:TEMP "relay-cargo-target"
$env:CARGO_TARGET_DIR = $targetRoot

# When compiling with the Windows GNU toolchain, prefer Rust's self-contained MinGW libs
$hostTriple = (& rustc -vV | Select-String "host:").ToString()
if ($hostTriple -match "windows-gnu") {
    $env:RUSTFLAGS = "-C link-self-contained=yes"
}

pnpm tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Stop-Process -Name "Relay" -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 600

$targetDir = Join-Path $targetRoot "release"
New-Item -ItemType Directory -Force -Path "release" | Out-Null
Copy-Item "$targetDir\relay.exe" "release\Relay.exe" -Force
if (Test-Path "$targetDir\WebView2Loader.dll") {
    Copy-Item "$targetDir\WebView2Loader.dll" "release\WebView2Loader.dll" -Force
}
Write-Host "Relay built successfully -> release\Relay.exe"
