#Requires -Version 7.0
<#
.SYNOPSIS
  交互式测试 Qedium Ko-fi Relay Worker 的链路。

.DESCRIPTION
  依次检查：
    1. GET /             Worker 是否在线
    2. POST 错误 token    是否返回 401
    3. POST 正确 token    是否返回 200 并触发 GitHub repository_dispatch
    4. 轮询 GitHub Actions，确认 Sponsors 工作流被触发

  注意：第 3 步会写入一条假赞助事件，触发机器人提交赞助墙。默认需要手动确认，
  测完后请按脚本末尾提示清理。

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File .\scripts\test-kofi-relay.ps1

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File .\scripts\test-kofi-relay.ps1 -Url https://qedium-kofi-relay.xxx.workers.dev -Token abc123
#>
[CmdletBinding()]
param(
  [string]$Url,
  [string]$Token,
  [switch]$SendTestEvent,
  [switch]$SkipGitHubCheck
)

$ErrorActionPreference = 'Stop'
$results = [System.Collections.Generic.List[object]]::new()

function Write-Step {
  param([string]$Name, [ValidateSet('PASS', 'FAIL', 'WARN', 'INFO')][string]$Status, [string]$Detail)
  $color = @{ PASS = 'Green'; FAIL = 'Red'; WARN = 'Yellow'; INFO = 'Cyan' }[$Status]
  Write-Host ("[{0}] {1}" -f $Status, $Name) -ForegroundColor $color
  if ($Detail) { Write-Host ("      " + $Detail) -ForegroundColor DarkGray }
  $results.Add([pscustomobject]@{ 检查 = $Name; 结果 = $Status; 详情 = $Detail })
}

function Read-Token {
  $secure = Read-Host '请输入 Ko-fi Verification token（输入不回显）' -AsSecureString
  if ($null -eq $secure) { return '' }
  $cred = [System.Net.NetworkCredential]::new('', $secure)
  return $cred.Password
}

function Normalize-Url {
  param([string]$Value)
  $trimChars = [char[]]@('`', '"', "'", '<', '>', ' ')
  $Value = $Value.Trim().Trim($trimChars).TrimEnd('/')
  if ($Value -notmatch '^https?://') { $Value = 'https://' + $Value }
  return $Value
}

function Invoke-Round {
  param([string]$BaseUrl, [string]$VerificationToken, [bool]$DoSend)

  Write-Host ''
  Write-Host ('=== 测试目标: ' + $BaseUrl + ' ===') -ForegroundColor White

  # 1. 存活检查
  try {
    $res = Invoke-WebRequest -Uri ($BaseUrl + '/') -Method Get -SkipHttpErrorCheck -TimeoutSec 20
    $body = [string]$res.Content
    if ($res.StatusCode -eq 200 -and $body -match 'qedium-kofi-relay') {
      Write-Step 'GET / 健康检查' PASS ("HTTP 200  " + $body)
    } elseif ($res.StatusCode -eq 200) {
      Write-Step 'GET / 健康检查' WARN ("HTTP 200，但返回内容不像 Worker：" + $body)
    } else {
      Write-Step 'GET / 健康检查' FAIL ("HTTP " + $res.StatusCode + "  " + $body)
      if ($body -match '1101') {
        Write-Host '  1101 = Worker 运行时抛异常：线上代码可能为空、被截断或部署了错误版本。' -ForegroundColor Yellow
        Write-Host '  排查：另开一个窗口运行 npx wrangler@latest tail qedium-kofi-relay --format pretty，再访问该 URL 看堆栈。' -ForegroundColor Yellow
      }
    }
  } catch {
    Write-Step 'GET / 健康检查' FAIL $_.Exception.Message
    Write-Host '  可能原因：URL 拼错 / Worker 未部署 / 本机网络无法访问 workers.dev（国内常见）' -ForegroundColor Yellow
    Write-Host '  可尝试：curl.exe -v "' -NoNewline -ForegroundColor DarkGray
    Write-Host -NoNewline $BaseUrl -ForegroundColor DarkGray
    Write-Host '/" 查看具体错误，或换手机热点重试。' -ForegroundColor DarkGray
    return
  }

  if (-not $VerificationToken) {
    Write-Step 'Ko-fi token 校验' WARN '未提供 token，跳过 401 / 200 测试'
    return
  }

  # 2. 错误 token
  try {
    $bad = '{"verification_token":"definitely-wrong"}'
    $res = Invoke-WebRequest -Uri ($BaseUrl + '/') -Method Post -Body @{ data = $bad } -SkipHttpErrorCheck -TimeoutSec 20
    if ($res.StatusCode -eq 401) {
      Write-Step 'POST 错误 token' PASS 'HTTP 401，token 校验生效'
    } else {
      Write-Step 'POST 错误 token' FAIL ("期望 401，实际 HTTP " + $res.StatusCode + "  " + [string]$res.Content)
    }
  } catch {
    Write-Step 'POST 错误 token' FAIL $_.Exception.Message
  }

  # 3. 正确 token
  if (-not $DoSend) {
    Write-Step 'POST 正确 token' WARN '已跳过（未确认发送测试事件）'
    return
  }

  $messageId = 'ps-test-' + (Get-Date -Format 'yyyyMMddHHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
  $payloadObject = @{
    verification_token      = $VerificationToken
    message_id              = $messageId
    timestamp               = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    type                    = 'Donation'
    is_public               = 'true'
    from_name               = 'Wall Test'
    amount                  = '5.00'
    currency                = 'USD'
    is_subscription_payment = 'false'
  }
  $payload = $payloadObject | ConvertTo-Json -Compress
  $sentAt = Get-Date

  try {
    $res = Invoke-WebRequest -Uri ($BaseUrl + '/') -Method Post -Body @{ data = $payload } -SkipHttpErrorCheck -TimeoutSec 20
    $content = [string]$res.Content
    switch ($res.StatusCode) {
      200 {
        Write-Step 'POST 正确 token' PASS ("HTTP 200  " + $content)
      }
      401 {
        Write-Step 'POST 正确 token' FAIL 'HTTP 401：Cloudflare 的 KOFI_VERIFICATION_TOKEN 与 Ko-fi 后台不一致'
      }
      502 {
        Write-Step 'POST 正确 token' FAIL ('HTTP 502：GitHub dispatch 失败，检查 Cloudflare 的 GITHUB_TOKEN 是否有效且有 Contents: write  ' + $content)
      }
      default {
        Write-Step 'POST 正确 token' FAIL ("HTTP " + $res.StatusCode + "  " + $content)
      }
    }
  } catch {
    Write-Step 'POST 正确 token' FAIL $_.Exception.Message
    return
  }

  if ($res.StatusCode -ne 200) { return }

  # 4. GitHub 侧确认
  if ($SkipGitHubCheck) {
    Write-Step 'GitHub 工作流' WARN '已按参数跳过'
    return
  }
  if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Step 'GitHub 工作流' WARN '未安装 gh CLI，请手动查看：gh run list -R Qedium/.github --event repository_dispatch'
    return
  }

  Write-Host '等待 GitHub 出现 repository_dispatch 运行（最多 90 秒）...' -ForegroundColor Cyan
  $found = $null
  for ($i = 0; $i -lt 18 -and -not $found; $i++) {
    Start-Sleep -Seconds 5
    try {
      $json = gh run list -R Qedium/.github --event repository_dispatch --limit 5 --json databaseId,status,conclusion,createdAt,displayTitle 2>$null
      if ($LASTEXITCODE -eq 0 -and $json) {
        $found = ($json | ConvertFrom-Json) |
          Where-Object { [datetime]$_.createdAt -ge $sentAt.AddSeconds(-10) } |
          Select-Object -First 1
      }
    } catch {
      # 忽略单次轮询失败，继续等待
    }
  }

  if ($found) {
    Write-Step 'GitHub 工作流' PASS ("已触发 run " + $found.databaseId + "（" + $found.status + "）https://github.com/Qedium/.github/actions/runs/" + $found.databaseId)
    Write-Host '  注意：该事件已被写入 sponsorkit/kofi-events.json，赞助墙会出现 "Wall Test"。' -ForegroundColor Yellow
    Write-Host '  清理：找到机器人的 "chore: refresh sponsor wall [skip ci]" 提交后执行 git revert <SHA> && git push' -ForegroundColor DarkGray
  } else {
    Write-Step 'GitHub 工作流' WARN '90 秒内未发现 repository_dispatch 运行；Worker 可能返回 200 但 dispatch 未成功，检查 Cloudflare 日志与 GITHUB_TOKEN'
    Write-Host '  手动查看：gh run list -R Qedium/.github --event repository_dispatch' -ForegroundColor DarkGray
  }
}

# ---------- 主流程 ----------
Write-Host 'Qedium Ko-fi Relay 交互式测试' -ForegroundColor White
Write-Host '------------------------------' -ForegroundColor DarkGray

if (-not $Url) {
  Write-Host '示例：https://qedium-kofi-relay.xxx.workers.dev' -ForegroundColor DarkGray
  do { $Url = Read-Host '请输入 Worker URL' } while (-not $Url)
}
$Url = Normalize-Url $Url

if (-not $Token) { $Token = Read-Token }

if (-not $SendTestEvent) {
  $answer = Read-Host '是否发送一条真实测试事件？会写入赞助墙并产生机器人提交 [y/N]'
  $SendTestEvent = $answer -match '^(y|yes)$'
}

do {
  Invoke-Round -BaseUrl $Url -VerificationToken $Token -DoSend ([bool]$SendTestEvent)
  $again = Read-Host '再测一次? (y/N)'
} while ($again -match '^(y|yes)$')

Write-Host ''
Write-Host '=== 汇总 ===' -ForegroundColor White
$results | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
