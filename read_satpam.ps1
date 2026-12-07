$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, None, 8, One
$port.ReadTimeout = 1500
try {
    $port.Open()
    $port.DtrEnable = $true
    $port.RtsEnable = $false
    # Send a newline or check buffer
    $start = Get-Date
    while ((Get-Date) -lt $start.AddSeconds(6)) {
        try {
            $line = $port.ReadLine()
            Write-Output $line
        } catch [System.TimeoutException] {
            # continue
        }
    }
} catch {
    Write-Output "Serial error: $($_.Exception.Message)"
} finally {
    if ($port.IsOpen) { $port.Close() }
}
