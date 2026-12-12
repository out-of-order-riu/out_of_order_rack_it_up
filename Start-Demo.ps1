$ErrorActionPreference = 'Stop'
$state = Join-Path $PSScriptRoot '.outoforder'
$services = @(
    @{ Port=5173; Dir='demo-app'; Args='src/server.mjs'; Path='/orders'; Match='Paper &amp; Grain Shop'; Status=200 }
    @{ Port=5175; Dir='dashboard'; Args='server/bridge.mjs'; Path='/api/guided-runs/00000000-0000-0000-0000-000000000000'; Match='Guided run not found.'; Status=404 }
    @{ Port=5174; Dir='dashboard'; Args='node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174 --strictPort'; Path='/'; Match='OutOfOrder | Scan reports'; Status=200 }
)

function Test-DemoReady($service) {
    $url = "http://127.0.0.1:$($service.Port)$($service.Path)"
    try {
        $response = $client.GetAsync($url).GetAwaiter().GetResult()
        try {
            return [int]$response.StatusCode -eq $service.Status -and
                $response.Content.ReadAsStringAsync().Result.Contains($service.Match)
        } finally { $response.Dispose() }
    } catch { return $false }
}

Push-Location $PSScriptRoot
$previousPort = $env:PORT
try {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (!$node -or [version](& $node -p 'process.versions.node') -lt [version]'22.12.0') { throw 'Install Node.js 22.12 or newer.' }
    if (!(Test-Path 'node_modules/@axe-core/playwright/package.json')) { throw 'Run npm.cmd ci in the repository root to install axe-core.' }
    foreach ($dir in '.', 'dashboard', 'demo-app') {
        if (!(Test-Path "$dir/node_modules/playwright/package.json")) { throw "Run npm.cmd ci in $dir first." }
    }
    if (!(Test-Path 'node_modules/typescript/bin/tsc') -or !(Test-Path 'dashboard/node_modules/vite/bin/vite.js')) {
        throw 'Install root and dashboard dependencies with npm.cmd ci in each directory.'
    }
    & $node node_modules/typescript/bin/tsc -p tsconfig.build.json
    if ($LASTEXITCODE -or !(Test-Path 'dist/engine/cli.js')) { throw 'Scanner build failed. Check dependencies and TypeScript errors above.' }
    & $node -e "require('playwright').chromium.launch().then(b=>b.close()).catch(()=>process.exit(1))"
    if ($LASTEXITCODE) { throw 'Chromium could not launch. Run npx.cmd playwright install chromium and check browser permissions.' }
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    New-Item -ItemType Directory -Force -Path $state | Out-Null
    foreach ($service in $services) {
        $port = $service.Port
        if (Test-DemoReady $service) { Write-Host "Reusing $port"; continue }
        if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
            throw "Port $port is occupied but failed its readiness check. Check the existing listener before retrying."
        }
        $env:PORT = "$port"
        $tag = "ooo-$port-$([guid]::NewGuid())"
        $process = Start-Process -FilePath $node -ArgumentList "--title=$tag $($service.Args)" -WorkingDirectory (Join-Path $PSScriptRoot $service.Dir) -WindowStyle Hidden -PassThru -RedirectStandardError "$state/$tag.log"
        "$($process.Id)" | Set-Content "$state/$tag.pid"
        $deadline = [DateTime]::UtcNow.AddSeconds(20)
        while (!(Test-DemoReady $service)) {
            if ($process.HasExited -or [DateTime]::UtcNow -gt $deadline) {
                throw "Service on $port failed. Check $state/$tag.log and run Stop-Demo.ps1 before retrying."
            }
            Start-Sleep -Milliseconds 300
        }
        Write-Host "Started $port"
    }
    Write-Host 'Dashboard http://127.0.0.1:5174/'
} finally {
    if ($client) { $client.Dispose() }
    $env:PORT = $previousPort
    Pop-Location
}
