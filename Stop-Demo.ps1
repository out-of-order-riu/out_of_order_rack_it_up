$ErrorActionPreference = 'Stop'
$state = Join-Path $PSScriptRoot '.outoforder'
if (!(Test-Path $state)) { return }
foreach ($record in Get-ChildItem -LiteralPath $state -Filter 'ooo-*.pid' -File) {
    $tag = $record.BaseName
    if ($tag -notmatch '^ooo-(5173|5174|5175)-[a-f0-9-]{36}$') { continue }
    $number = [int](Get-Content -LiteralPath $record.FullName -Raw)
    $process = Get-Process -Id $number -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'node') {
        # Pin this process and verify its unique launch marker before stopping it.
        $null = $process.Handle
        $info = Get-CimInstance Win32_Process -Filter "ProcessId=$number"
        if ($info -and $info.CommandLine -like "* --title=$tag *" -and !$process.HasExited) {
            $process.Kill()
            $null = $process.WaitForExit(5000)
            Write-Host "Stopped $tag"
        }
    }
    Remove-Item -LiteralPath $record.FullName
}
