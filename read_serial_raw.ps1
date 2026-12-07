$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, None, 8, One
$port.ReadTimeout = 4000
try {
    $port.Open()
    $port.DtrEnable = $true
    $port.RtsEnable = $false
    Start-Sleep -Milliseconds 1500
    $out = $port.ReadExisting()
    Write-Output "--- SERIAL OUT ---"
    Write-Output $out
    Write-Output "------------------"
} catch {
    Write-Output "Serial note: $($_.Exception.Message)"
} finally {
    if ($port.IsOpen) { $port.Close() }
}
