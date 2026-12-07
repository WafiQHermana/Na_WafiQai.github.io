$b = @{
    key = "nung"
    houseNumber = "B-02"
    name = "Pak RT Bambang"
    message = "TOMBOL DARURAT WARGA"
    priority = "darurat"
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://78.154.103.39:12212/api/mobile/panic" -Method Post -Body $b -ContentType "application/json"
