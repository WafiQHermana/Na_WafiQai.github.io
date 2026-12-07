$b = @{
    key = "malang"
    houseNumber = "A-12"
    name = "Pak Budi Malang"
    message = "KEBOCORAN GAS DAPUR"
    priority = "darurat"
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/panic" -Method Post -Body $b -ContentType "application/json"
