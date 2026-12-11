# Démarrage complet de BourseChain : blockchain locale, déploiement, interface web
$ProjectDir = $PSScriptRoot
Set-Location -Path $ProjectDir

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   BourseChain - Bourses étudiantes sur Ethereum" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Cyan

Write-Host "[1/3] Lancement de la blockchain locale Hardhat (http://127.0.0.1:8545)..." -ForegroundColor Yellow
Start-Process powershell -WorkingDirectory $ProjectDir -ArgumentList "-NoExit", "-Command", "npm run chain"

# Attente que le nœud réponde
$body = '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'
for ($i = 0; $i -lt 60; $i++) {
    try {
        Invoke-RestMethod -Uri "http://127.0.0.1:8545" -Method Post -ContentType "application/json" -Body $body | Out-Null
        break
    } catch { Start-Sleep -Seconds 1 }
}

Write-Host "[2/3] Déploiement du contrat ScholarshipFund..." -ForegroundColor Yellow
npm run deploy:local

Write-Host "[3/3] Lancement de l'interface web (http://localhost:5173)..." -ForegroundColor Yellow
Start-Process powershell -WorkingDirectory $ProjectDir -ArgumentList "-NoExit", "-Command", "npm run frontend"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "Prêt ! Ouvrez http://localhost:5173" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Cyan
