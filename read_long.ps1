$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, None, 8, One
$port.ReadTimeout = 1000
try {
    $port.Open()
    $port.DtrEnable = $true
    $port.RtsEnable = $false

    $start = Get-Date
    while ((Get-Date) -lt $start.AddSeconds(15)) {
        $data = $port.ReadExisting()
        if ($data.Length -gt 0) {
            Write-Host -NoNewline $data
        }
        Start-Sleep -Milliseconds 200
    }
} catch {
    Write-Output "Error: $($_.Exception.Message)"
} finally {
    if ($port.IsOpen) { $port.Close() }
}
