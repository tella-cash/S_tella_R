<#
.SYNOPSIS
  Builds, validates (<= 128 KB), and deploys `contracts/tella-deposit-router`
  to Stellar Mainnet or Testnet, updating `.deployments/<network>.json` with
  the verified `depositRouterContractId`, `depositRouterWasmHash`, and deploy
  transaction hash while preserving existing `tella-policy` deployment metadata.

.USAGE
  pwsh scripts/deploy-deposit-router.ps1 -Network mainnet -SourceAccount <funded-mainnet-alias> -AdminAddress <multisig-admin-G-addr>
  pwsh scripts/deploy-deposit-router.ps1 -Network testnet -SourceAccount tella-testnet-deployer -InclusionFee 10000
#>
param(
  [ValidateSet("testnet", "mainnet")]
  [string]$Network = "mainnet",
  [Parameter(Mandatory = $true)]
  [string]$SourceAccount,
  [string]$AdminAddress = "",
  [string]$RpcUrl = "",
  [ValidateRange(100, 10000000)]
  [int]$InclusionFee = 10000
)

$ErrorActionPreference = "Stop"

# Never accept raw Stellar secret keys on CLI; require a Stellar CLI identity alias only.
if ([string]::IsNullOrWhiteSpace($SourceAccount)) {
  throw "SourceAccount must be a non-empty Stellar CLI identity alias."
}
if ($SourceAccount.Trim() -match "^S[A-Z2-7]{55}$") {
  throw "Do NOT pass a raw Stellar secret key (S...) to -SourceAccount. Use a Stellar CLI identity alias instead."
}

if ($Network -eq "mainnet") {
  $cliNet = "mainnet"
  $manifestPath = ".deployments/mainnet.json"
  $usdcSac = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"
  $netLabel = "PUBLIC"
  $passphrase = "Public Global Stellar Network ; September 2015"
  if (-not $RpcUrl) {
    $RpcUrl = if ($env:STELLAR_MAINNET_RPC_URL) { $env:STELLAR_MAINNET_RPC_URL } else { "https://mainnet.sorobanrpc.com" }
  }
  if (-not $AdminAddress) {
    throw "Mainnet deploys MUST specify -AdminAddress (use a hardware wallet or multisig account, not a hot CLI key)."
  }
} else {
  $cliNet = "testnet"
  $manifestPath = ".deployments/testnet.json"
  $usdcSac = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  $netLabel = "TESTNET"
  $passphrase = "Test SDF Network ; September 2015"
  if (-not $RpcUrl) {
    $RpcUrl = if ($env:STELLAR_TESTNET_RPC_URL) { $env:STELLAR_TESTNET_RPC_URL } else { "https://soroban-testnet.stellar.org" }
  }
  if (-not $AdminAddress) {
    $AdminAddress = (stellar keys address $SourceAccount).Trim()
  }
}

if ($AdminAddress.Trim() -notmatch "^[GC][A-Z2-7]{55}$") {
  throw "AdminAddress must be a valid Stellar public key (G...) or contract address (C...)."
}

Write-Host "==> 1. Running Rust unit tests for tella-deposit-router..."
cargo test -p tella-deposit-router --lib --locked
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n==> 2. Building optimized wasm32v1-none artifact for tella-deposit-router..."
stellar contract build --package tella-deposit-router
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$wasm = "target/wasm32v1-none/release/tella_deposit_router.wasm"
if (-not (Test-Path $wasm)) {
  throw "Compiled WASM artifact not found at $wasm"
}

$maxWasmBytes = 131072 # 128 KB Stellar contract size limit
$size = (Get-Item $wasm).Length
$wasmHash = (Get-FileHash $wasm -Algorithm SHA256).Hash.ToLower()
Write-Host ("Compiled ${wasm}: $size bytes ({0:N2} KB / 128 KB limit) | sha256=$wasmHash" -f ($size / 1024))
if ($size -gt $maxWasmBytes) {
  throw "WASM exceeds 128 KB Stellar limit ($size bytes > $maxWasmBytes bytes)"
}

Write-Host "`n==> 3. Deploying tella-deposit-router to Stellar $cliNet via $RpcUrl (admin=$AdminAddress, token=$usdcSac, inclusionFee=$InclusionFee)..."
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$out = & stellar contract deploy `
  --wasm $wasm `
  --source-account $SourceAccount `
  --rpc-url $RpcUrl `
  --network-passphrase $passphrase `
  --inclusion-fee $InclusionFee `
  -- `
  --admin $AdminAddress `
  --token $usdcSac 2>&1
$deployExit = $LASTEXITCODE
$ErrorActionPreference = $prevEap

$out | ForEach-Object { Write-Host $_ }
if ($deployExit -ne 0) { exit $deployExit }

$lines = $out | ForEach-Object { "$_" }
$contractId = ($lines | Where-Object { $_ -match "^C[A-Z2-7]{55}$" } | Select-Object -Last 1)
if ($contractId) { $contractId = $contractId.Trim() }
$txMatches = $lines | Select-String -Pattern "Signing transaction:\s*([0-9a-f]{64})"
$deployTxHash = if ($txMatches.Count -gt 0) { $txMatches[-1].Matches[0].Groups[1].Value } else { $null }

if (-not $contractId) {
  throw "Could not parse deployed Contract ID from stellar CLI output."
}

$manifest = [ordered]@{}
if (Test-Path $manifestPath) {
  $existing = Get-Content -Path $manifestPath -Raw | ConvertFrom-Json
  foreach ($prop in $existing.PSObject.Properties) {
    $manifest[$prop.Name] = $prop.Value
  }
} else {
  $manifest["network"] = $netLabel
  $manifest["protocol"] = 30
  $manifest["usdcSacId"] = $usdcSac
}

$manifest["depositRouterContractId"] = $contractId
$manifest["depositRouterWasmHash"] = $wasmHash
if ($deployTxHash) {
  $manifest["depositRouterDeployTxHash"] = $deployTxHash
}
$manifest["depositRouterDeployedAt"] = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

$manifest | ConvertTo-Json -Depth 4 | Set-Content -Path $manifestPath -Encoding UTF8
Write-Host "`n==> Updated $manifestPath with depositRouterContractId=$contractId"

Write-Host "`n==> 4. Verifying live on-chain via Stellar RPC..."
if ($Network -eq "mainnet") { $env:STELLAR_MAINNET_RPC_URL = $RpcUrl }
else { $env:STELLAR_TESTNET_RPC_URL = $RpcUrl }
npx tsx scripts/verify-deployments.ts --live
