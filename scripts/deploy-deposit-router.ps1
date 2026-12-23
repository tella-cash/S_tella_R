<#
.SYNOPSIS
  Builds, validates (<= 128 KB), uploads and deploys
  `contracts/tella-deposit-router` to Stellar Mainnet or Testnet, then records
  the contract ID and WASM hash in `.deployments/<network>.json`.

  -SourceAccount is a Stellar CLI identity alias (see `stellar keys ls`).
  Secret keys and seed phrases are refused: create the identity first with
  `stellar keys add <alias>`.

.USAGE
  pwsh scripts/deploy-deposit-router.ps1 -SourceAccount <funded-mainnet-alias> -AdminAddress <multisig-admin-G-addr>
  pwsh scripts/deploy-deposit-router.ps1 -Network testnet -SourceAccount tella-testnet-deployer
#>
param(
  [ValidateSet("testnet", "mainnet")]
  [string]$Network = "mainnet",
  [Parameter(Mandatory = $true)]
  [string]$SourceAccount,
  [string]$AdminAddress = "",
  [string]$RpcUrl = "",
  # Max inclusion fee in stroops, on top of the simulated resource fee.
  [ValidateRange(100, 10000000)]
  [int]$InclusionFee = 10000,
  # Replace a router already recorded in the manifest.
  [switch]$Force
)

$ErrorActionPreference = "Stop"

# An alias never looks like a 56-character secret key, and has no spaces.
if ($SourceAccount -notmatch '^[A-Za-z0-9_-]{1,50}$' -or $SourceAccount -cmatch '^S[A-Z2-7]{55}$') {
  throw "-SourceAccount must be a Stellar CLI identity alias, not a secret key or seed phrase."
}

if ($Network -eq "mainnet") {
  $netLabel = "PUBLIC"
  $usdcSac = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"
  $passphrase = "Public Global Stellar Network ; September 2015"
  $rpcEnv = $env:STELLAR_MAINNET_RPC_URL
  $rpcDefault = "https://mainnet.sorobanrpc.com"
  if (-not $AdminAddress) {
    throw "Mainnet deploys MUST specify -AdminAddress (use a hardware wallet or multisig account, not a hot CLI key)."
  }
} else {
  $netLabel = "TESTNET"
  $usdcSac = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  $passphrase = "Test SDF Network ; September 2015"
  $rpcEnv = $env:STELLAR_TESTNET_RPC_URL
  $rpcDefault = "https://soroban-testnet.stellar.org"
}
if (-not $RpcUrl) { $RpcUrl = if ($rpcEnv) { $rpcEnv } else { $rpcDefault } }

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$manifestPath = Join-Path $root ".deployments/$Network.json"
$manifest = Get-Content -Raw -Path $manifestPath | ConvertFrom-Json
if ($manifest.depositRouterContractId -and -not $Force) {
  throw "$Network already records router $($manifest.depositRouterContractId). Pass -Force to replace it."
}

# Runs the Stellar CLI and returns its output lines. The CLI logs progress to
# stderr, which "Stop" would otherwise treat as a failure.
function Invoke-Stellar([string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  $output = & stellar @Arguments 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $previous
  $output | ForEach-Object { Write-Host $_ }
  if ($code -ne 0) { throw "stellar $($Arguments[0]) $($Arguments[1]) failed with exit code $code" }
  return $output
}

function Get-TxHash($Lines) {
  $found = @($Lines | Select-String -Pattern "Signing transaction:\s*([0-9a-f]{64})")
  if ($found.Count -gt 0) { return $found[-1].Matches[0].Groups[1].Value }
  return $null
}

if (-not $AdminAddress) {
  $AdminAddress = "$(Invoke-Stellar @('keys', 'address', $SourceAccount))".Trim()
}
if ($AdminAddress -cnotmatch '^[GC][A-Z2-7]{55}$') {
  throw "-AdminAddress must be a G... account or C... contract address."
}

Write-Host "==> 1. Running Rust unit & proptest checks..."
cargo test -p tella-deposit-router --lib --locked
if ($LASTEXITCODE -ne 0) { throw "cargo test failed" }

Write-Host "`n==> 2. Building optimized wasm32v1-none artifact..."
stellar contract build
if ($LASTEXITCODE -ne 0) { throw "stellar contract build failed" }

$wasm = Join-Path $root "target/wasm32v1-none/release/tella_deposit_router.wasm"
$size = (Get-Item $wasm).Length
$wasmHash = (Get-FileHash $wasm -Algorithm SHA256).Hash.ToLower()
Write-Host "Compiled tella_deposit_router.wasm: $size bytes (limit 131072) | sha256=$wasmHash"
if ($size -gt 131072) {
  throw "WASM exceeds 128 KB Stellar limit ($size bytes)"
}

$networkArgs = @(
  "--source-account", $SourceAccount,
  "--rpc-url", $RpcUrl,
  "--network-passphrase", $passphrase,
  "--inclusion-fee", "$InclusionFee"
)

Write-Host "`n==> 3. Uploading WASM to Stellar $Network..."
$upload = Invoke-Stellar (@("contract", "upload", "--wasm", $wasm) + $networkArgs)
$uploadTxHash = Get-TxHash $upload

Write-Host "`n==> 4. Deploying tella-deposit-router (admin=$AdminAddress, token=$usdcSac)..."
$deploy = Invoke-Stellar (@("contract", "deploy", "--wasm-hash", $wasmHash) + $networkArgs +
  @("--", "--admin", $AdminAddress, "--token", $usdcSac))
$contractId = $deploy | Where-Object { $_ -cmatch "^C[A-Z2-7]{55}$" } | Select-Object -Last 1
if (-not $contractId) {
  throw "Could not parse deployed Contract ID from stellar CLI output."
}

# Add to the manifest rather than rewrite it: it also records tella-policy.
$fields = [ordered]@{
  depositRouterContractId   = $contractId
  depositRouterWasmHash     = $wasmHash
  depositRouterAdmin        = $AdminAddress
  depositRouterUploadTxHash = $uploadTxHash
  depositRouterDeployTxHash = (Get-TxHash $deploy)
  depositRouterSmokeTxHash  = $null
}
foreach ($name in $fields.Keys) {
  $manifest | Add-Member -NotePropertyName $name -NotePropertyValue $fields[$name] -Force
}
$json = $manifest | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($manifestPath, "$json`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "`n==> Updated $manifestPath with depositRouterContractId=$contractId"

Write-Host "`n==> 5. Verifying live on-chain via Stellar RPC..."
if ($Network -eq "mainnet") { $env:STELLAR_MAINNET_RPC_URL = $RpcUrl }
npx tsx scripts/verify-deployments.ts --live
if ($LASTEXITCODE -ne 0) { throw "Live verification failed; check the manifest before committing it." }
