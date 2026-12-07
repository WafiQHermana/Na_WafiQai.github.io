Write-Host "Mencari port COM ESP32..." -ForegroundColor Cyan
while ($true) {
    $ports = [System.IO.Ports.SerialPort]::GetPortNames()
    if ($ports) {
        Write-Host ">>> ESP32 TERDETEKSI DI PORT: $($ports -join ', ') <<<" -ForegroundColor Green
        break
    }
    Start-Sleep -Seconds 1
}
