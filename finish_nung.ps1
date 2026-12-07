$body = @{
    key = "nung"
    by = "Ollie Satpam"
} | ConvertTo-Json

$res = Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/finish" -Method Post -Body $body -ContentType "application/json"
$res | ConvertTo-Json
