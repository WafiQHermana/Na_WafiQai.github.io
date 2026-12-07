$driverDir = "c:\Users\Administrator\Downloads\Aplikasi HP\Drivers"
if (-not (Test-Path $driverDir)) {
    New-Item -ItemType Directory -Path $driverDir -Force | Out-Null
}

$ch340Path = Join-Path $driverDir "CH341SER.EXE"
if (-not (Test-Path $ch340Path)) {
    Write-Host "Downloading CH340 Driver from WCH..."
    try {
        Invoke-WebRequest -Uri "https://www.wch-ic.com/downloads/file/65.html" -OutFile $ch340Path -UserAgent "Mozilla/5.0"
        Write-Host "Downloaded CH341SER.EXE ($((Get-Item $ch340Path).Length) bytes)"
    } catch {
        Write-Host "Download failed: $_"
    }
} else {
    Write-Host "CH341SER.EXE already exists."
}
