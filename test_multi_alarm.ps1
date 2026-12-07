$b1 = @{ key = "nung"; houseNumber = "A-01"; residentName = "Warga A-01"; message = "PINTU TERBUKA"; priority = "penting" } | ConvertTo-Json
Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/panic" -Method Post -Body $b1 -ContentType "application/json"

$b2 = @{ key = "malang"; houseNumber = "B-05"; residentName = "Warga B-05"; message = "GAS BOCOR"; priority = "darurat" } | ConvertTo-Json
Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/panic" -Method Post -Body $b2 -ContentType "application/json"
