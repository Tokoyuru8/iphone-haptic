# 位置の精度を計算する(2026-12-22)。キーは画面に出さず、このウィンドウの中だけで使う(ファイルに残さない)
param([switch]$NoAsk)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$dev = Split-Path (Split-Path $PSScriptRoot)
$logs = Join-Path $dev "phone-logs\20261222"
$runs = Get-ChildItem $logs -Directory -Filter "record_*" | Sort-Object Name | ForEach-Object { $_.FullName }
if (-not $env:OPENAI_API_KEY -and -not $NoAsk) {
  $s = Read-Host "OpenAI のキーを貼って Enter(文字は * で隠れる)" -AsSecureString
  $env:OPENAI_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}
Set-Location (Split-Path $PSScriptRoot)
$out = Join-Path $env:TEMP "record_eval.mjs"
npx esbuild tools/eval/record_eval.mjs --bundle --platform=node --format=esm --log-level=error --outfile=$out
Write-Host "計算中(1〜3分)..."
node $out $runs | Tee-Object -Variable res
[IO.File]::WriteAllLines((Join-Path $logs "record_eval.txt"), [string[]]$res)
$env:OPENAI_API_KEY = $null
Write-Host "終わり。結果は phone-logs\20261222\record_eval.txt に残した"
