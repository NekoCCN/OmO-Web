$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $IsWindows) { throw 'This acceptance check requires PowerShell 7 on Windows.' }
$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$package = Resolve-Path -LiteralPath (Join-Path $repo "dist/npm/omo-web-$version.tgz")
$evidence = New-Item -ItemType Directory -Force -Path (Join-Path $repo 'artifacts/windows-installed')
$root = New-Item -ItemType Directory -Path (Join-Path $evidence ('service-' + [Guid]::NewGuid().ToString('N').Substring(0,8)))
$prefix = Join-Path $root 'npm with spaces'
$work = (New-Item -ItemType Directory -Path (Join-Path $root 'workspace with spaces')).FullName
$profile = (New-Item -ItemType Directory -Path (Join-Path $root 'native profile')).FullName
$env:OMO_WEB_HOST = '127.0.0.1'
$env:OMO_WEB_DATA = Join-Path $root 'web-data'
$env:OMO_WEB_WORKSPACES = $work
$env:OMO_WEB_CLI_AGENT_DIR = $profile
$env:OMO_CODING_AGENT_DIR = $profile
$env:SENPI_CODING_AGENT_DIR = $profile
$env:PI_CODING_AGENT_DIR = $profile
$env:OMO_OFFLINE = $env:SENPI_OFFLINE = $env:PI_OFFLINE = '1'
$native = Get-Command omo.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
$env:OMO_WEB_BIN = $native.Source
Remove-Item Env:OMO_WEB_NATIVE_SCRIPT,Env:OMO_PROFILE -ErrorAction SilentlyContinue
Remove-Item Env:OMO_WEB_PASSWORD_FILE,Env:OMO_WEB_TLS_CERT,Env:OMO_WEB_TLS_KEY,Env:OMO_WEB_ORIGIN,Env:OMO_WEB_PROXY_ORIGIN,Env:OMO_EXTERNAL_SUBAGENTS_MANIFEST -ErrorAction SilentlyContinue
$probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$probe.Start()
$env:OMO_WEB_PORT = $probe.LocalEndpoint.Port.ToString()
$probe.Stop()
$url = 'http://127.0.0.1:' + $env:OMO_WEB_PORT
$cli = Join-Path $prefix 'omo-web.cmd'
function Invoke-InstalledCli {
  & $script:cli @args
  if ($LASTEXITCODE -ne 0) { throw "Installed CLI failed: $args (exit $LASTEXITCODE)" }
}
function online {
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  do {
    try {
      $html = Invoke-WebRequest $url -TimeoutSec 2
      if ($html.StatusCode -ne 200 -or $html.Content -notmatch '/app.js') { throw 'Expected the packaged workbench HTML.' }
      $state = Invoke-RestMethod "$url/api/bootstrap" -TimeoutSec 16
      if ($state.engine.online) { return $state }
    } catch { Start-Sleep -Milliseconds 400 }
  } until ([DateTime]::UtcNow -gt $deadline)
  Invoke-InstalledCli service status
  throw 'The registered process did not serve the packaged app.'
}
function Assert-NoServiceConsole {
  $listener = Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort ([int]$env:OMO_WEB_PORT)
  $server = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)"
  $wrapper = Get-CimInstance Win32_Process -Filter "ProcessId = $($server.ParentProcessId)"
  if ($server.Name -ne 'bun.exe' -or $wrapper.Name -ne 'node.exe') { throw 'Expected the installed Bun server and its Node wrapper.' }
  $launcher = Get-CimInstance Win32_Process -Filter "ProcessId = $($wrapper.ParentProcessId)"
  if ($launcher.Name -ne 'wscript.exe') { throw 'The scheduled wrapper was not started by the GUI launcher.' }
  foreach ($processId in @($server.ProcessId, $wrapper.ProcessId)) {
    $console = & "$env:SystemRoot/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'windows-service-console-probe.ps1') -ProcessId $processId
    if ($LASTEXITCODE -ne 0 -or $console -notin @('hidden-console', 'no-console')) { throw "Visible or unverified console for process ${processId}: $console" }
  }
  'PASS: installed service and its launcher have no visible console'
}
$registered = $false
try {
  npm install --global --prefix $prefix --offline --ignore-scripts --no-audit --no-fund $package
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
  if ((Invoke-InstalledCli --version) -ne $version) { throw 'Unexpected installed version' }
  Invoke-InstalledCli password-file (Join-Path $root 'private password.txt')
  $registered = $true
  Invoke-InstalledCli service register
  $boot = online
  if (-not $boot.engine.online -or $boot.workspaces -notcontains $work) {
    throw ('Expected isolated workspace and online real Native: ' + ($boot.engine | ConvertTo-Json -Compress))
  }
  Assert-NoServiceConsole
  'PASS: installed Task Scheduler app and real Native are online after register exits'
  $headers = @{ 'X-OmO-Token' = $boot.token; Origin = $url }
  $body = @{ cwd = $work; name = 'Windows isolated acceptance' } | ConvertTo-Json
  $session = Invoke-RestMethod "$url/api/sessions" -Method Post -ContentType 'application/json' -Headers $headers -Body $body
  if (-not $session.session.id) { throw 'Real Native did not create a test session' }
  'PASS: create a real Native session without a model call'
  Invoke-InstalledCli service restart
  if (-not (online).engine.online) { throw 'Native not online after restart' }
  Assert-NoServiceConsole
  Invoke-InstalledCli service stop
  $reached = try { (Invoke-WebRequest $url -TimeoutSec 2).StatusCode } catch { 0 }
  if ($reached -ne 0 -or (Invoke-InstalledCli service status) -notmatch 'Disabled') { throw 'Listener did not stop' }
  Invoke-InstalledCli service start
  if (-not (online).engine.online) { throw 'Native not online after start' }
  Assert-NoServiceConsole
  Invoke-InstalledCli service unregister
  $registered = $false
  if (-not (Test-Path -LiteralPath $env:OMO_WEB_DATA)) { throw 'Unregister removed test data' }
  'PASS: restart, stop, start, unregister and preserve test data'
} finally {
  if ($registered) { try { Invoke-InstalledCli service unregister } catch { Write-Warning $_ } }
}
