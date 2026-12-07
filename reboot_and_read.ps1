$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, None, 8, One
$port.ReadTimeout = 2000
try {
    $port.Open()
    # Reset ESP32
    $port.DtrEnable = $false
    $port.RtsEnable = $true
    Start-Sleep -Milliseconds 200
    $port.RtsEnable = $false
    Start-Sleep -Milliseconds 500

    $start = Get-Date
    while ((Get-Date) -lt $start.AddSeconds(6)) {
        $data = $port.ReadExisting()
        if ($data.Length -gt 0) {
            Write-Host -NoNewline $data
        }
        Start-Sleep -Milliseconds 100
    }
} catch {
    Write-Output "Error: $($_.Exception.Message)"
} finally {
    if ($port.IsOpen) { $port.Close() }
}
