$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\..\..\.."
$destination = '.output\Classy Drive'
New-Item -ItemType Directory -Force -Path $destination | Out-Null
cargo build --release --locked -p classy-sync
if ($LASTEXITCODE) { throw 'Could not build Drive engine' }
cargo build --release --locked --manifest-path apps/desktop/windows/Cargo.toml
if ($LASTEXITCODE) { throw 'Could not build Cloud Files provider' }
Copy-Item target/release/classy-sync.exe,apps/desktop/windows/target/release/classy-drive.exe $destination
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:winexe /codepage:65001 "/out:$destination\Classy Drive.exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll apps/desktop/windows/Tray.cs
if ($LASTEXITCODE) { throw 'Could not build Drive menu' }
Compress-Archive -Force -Path 'LICENSE',"$destination\Classy Drive.exe","$destination\classy-drive.exe","$destination\classy-sync.exe" -DestinationPath '.output\Classy Drive-Windows.zip'
