$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, None, 8, One
$port.ReadTimeout = 3000
try {
    $port.Open()
    $start = Get-Date
    while ((Get-Date) -lt $start.AddSeconds(4)) {
        if ($port.BytesToRead -gt 0) {
            $line = $port.ReadLine()
            Write-Output $line
        } else {
            Start-Sleep -Milliseconds 100
        }
    }
} catch {
    Write-Output "Serial note: $($_.Exception.Message)"
} finally {
    if ($port.IsOpen) { $port.Close() }
}
