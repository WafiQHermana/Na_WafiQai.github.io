$ports = @(22, 80, 443, 1883, 8883, 9001, 12212, 12213, 12214)
foreach ($p in $ports) {
    $t = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $t.BeginConnect("78.154.103.39", $p, $null, $null)
        $w = $iar.AsyncWaitHandle.WaitOne(1200)
        if ($w -and $t.Connected) {
            Write-Host "Port $p : OPEN" -ForegroundColor Green
            $t.EndConnect($iar)
        } else {
            Write-Host "Port $p : CLOSED / FILTERED"
        }
    } catch {
        Write-Host "Port $p : Error"
    } finally {
        $t.Close()
    }
}
