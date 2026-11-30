# Samples Windows GPU / memory counters for the hardware QA Chrome once per second into a CSV, until the stop file exists.
# Columns: unix ms, NVIDIA 3D engine %, Intel 3D engine % (GPU process), NVIDIA dedicated MB, shared MB (GPU process),
# whole-NVIDIA-adapter dedicated MB (all processes), Chrome (hw profile) total working set MB, Chrome GPU-process private MB.
# usage: powershell -File qa-gpu-sampler.ps1 <out.csv> <stopfile>
param([string]$Out, [string]$Stop)
$nv = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage').CounterSamples | Sort-Object CookedValue -Descending | Select-Object -First 1
$nvLuid = ($nv.InstanceName -replace '_phys_.*$', '')
"t,nv3d,igpu3d,nvDedicatedMB,sharedMB,adapterDedicatedMB,chromeWorkingSetMB,gpuProcPrivateMB" | Out-File -Encoding ascii $Out
while (-not (Test-Path $Stop)) {
  $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*qa-chrome-hw*' }
  $gpu = $procs | Where-Object { $_.CommandLine -like '*--type=gpu-process*' } | Select-Object -First 1
  if ($gpu) {
    $id = $gpu.ProcessId
    $eng = (Get-Counter "\GPU Engine(pid_$($id)_*engtype_3D)\Utilization Percentage" -ErrorAction SilentlyContinue).CounterSamples
    $nv3d = ($eng | Where-Object { $_.InstanceName -like "*$nvLuid*" } | Measure-Object CookedValue -Sum).Sum
    $ig3d = ($eng | Where-Object { $_.InstanceName -notlike "*$nvLuid*" } | Measure-Object CookedValue -Sum).Sum
    $mem = (Get-Counter "\GPU Process Memory(pid_$($id)_*)\Dedicated Usage", "\GPU Process Memory(pid_$($id)_*)\Shared Usage" -ErrorAction SilentlyContinue).CounterSamples
    $ded = ($mem | Where-Object { $_.Path -like '*dedicated usage' -and $_.InstanceName -like "*$nvLuid*" } | Measure-Object CookedValue -Sum).Sum / 1MB
    $sha = ($mem | Where-Object { $_.Path -like '*shared usage' } | Measure-Object CookedValue -Sum).Sum / 1MB
    $adp = ((Get-Counter "\GPU Adapter Memory($($nvLuid)_phys_0)\Dedicated Usage" -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum).Sum / 1MB
    $ws = ($procs | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).WorkingSet64 } | Measure-Object -Sum).Sum / 1MB
    $pv = (Get-Process -Id $id -ErrorAction SilentlyContinue).PrivateMemorySize64 / 1MB
    $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $row = @($t, [math]::Round([double]$nv3d, 1), [math]::Round([double]$ig3d, 1), [math]::Round($ded), [math]::Round($sha), [math]::Round($adp), [math]::Round($ws), [math]::Round($pv)) | ForEach-Object { ([double]$_).ToString($inv) }
    ($row -join ',') | Out-File -Append -Encoding ascii $Out
  }
  Start-Sleep -Milliseconds 700
}
