$body = @{
    key = "nung"
    houseNumber = "A-01"
    residentName = "Warga Nung"
    panicType = "TEST KONEKSI NUNG"
} | ConvertTo-Json

$res = Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/panic" -Method Post -Body $body -ContentType "application/json"
$res | ConvertTo-Json
