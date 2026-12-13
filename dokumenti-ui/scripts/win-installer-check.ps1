# Windows installer check for a Dokumenti app (Tabele, Slova, Skripta, XML Prikaz), run on the Windows PC by
# win-installer-check.js (on the Mac, over ssh). Per user, no admin rights needed. Touches only the app under test:
#   1. refuses to run while the app (or its pre-rename exe) is running;
#   2. backs up the app's settings folder (%APPDATA%\<dataDir>) beside it and records a sha256 of every file;
#   3. optional baseline: uninstall what is registered (app data kept) and/or install a baseline setup.exe silently;
#   4. mode fresh: uninstalls the registered copy first (app data kept), so the setup installs on a clean machine;
#      mode upgrade: needs an older registered version; mode reinstall: needs the same version registered;
#   5. runs the setup.exe under test with /S, waits (at most 5 minutes) and records the exit code and the time;
#   6. asserts the install (folder, exe version, exactly one uninstall entry, Software\<GUID>, file types, "Open with",
#      RegisteredApplications, Start-menu and desktop shortcuts, pre-rename leftovers gone, settings byte-identical,
#      no new settings folder, nothing left running);
#   7. optional restore: uninstall (app data kept) and install a given setup.exe silently (e.g. the published previous
#      version), then check it is registered.
# Prints one "CHECK PASS|FAIL <item>" line per assertion and, last, "RESULT {json}". Exit code 0 only if all passed.
param([Parameter(Mandatory = $true)][string]$Config)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$work = Split-Path $Config -Parent
$programs = Join-Path $env:LOCALAPPDATA 'Programs'
$instDir = Join-Path $programs $cfg.productName
$uninstallRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$checks = New-Object System.Collections.Generic.List[object]
$failed = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
  $script:checks.Add([pscustomobject]@{ name = $name; ok = $ok; detail = $detail })
  if (-not $ok) { $script:failed++ }
  "CHECK {0} {1}{2}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $name, $(if ($detail) { " ($detail)" } else { '' })
}
function Note([string]$s) { "  $s" }

# PowerShell 5.1 unwraps a one-element result to the object itself (no .Count on a PSCustomObject): callers wrap
# every collection in @().
function HashTree([string]$dir) {
  if (-not (Test-Path $dir)) { return @() }
  @(Get-ChildItem $dir -Recurse -File -Force | ForEach-Object {
    [pscustomobject]@{ Rel = $_.FullName.Substring($dir.Length); Size = $_.Length; Sha = (Get-FileHash $_.FullName -Algorithm SHA256).Hash }
  } | Sort-Object Rel)
}
function Entries { # uninstall entries that belong to this app (by GUID or by display name, current or pre-rename)
  $names = @($cfg.productName) + @($cfg.legacyNames)
  @(Get-ChildItem $uninstallRoot -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath
    if ($_.PSChildName -eq $cfg.guid -or $names -contains $p.DisplayName) {
      [pscustomobject]@{ Key = $_.PSChildName; DisplayName = $p.DisplayName; Version = $p.DisplayVersion; InstallLocation = $p.InstallLocation; Uninstall = $p.UninstallString; Quiet = $p.QuietUninstallString }
    }
  })
}
function AppProcesses {
  $exes = @($cfg.exe) + @($cfg.legacyExes)
  @(Get-CimInstance Win32_Process | Where-Object { $exes -contains $_.Name -or ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($instDir + '\', 'OrdinalIgnoreCase')) })
}
function Shortcut([string]$file) {
  if (-not (Test-Path $file)) { return $null }
  (New-Object -ComObject WScript.Shell).CreateShortcut($file).TargetPath
}
function Snapshot([string]$label) {
  "== state $label"
  foreach ($e in Entries) { Note ("uninstall entry {0}: {1} {2} at {3}" -f $e.Key, $e.DisplayName, $e.Version, $e.InstallLocation) }
  Get-ChildItem $programs -Directory -ErrorAction SilentlyContinue | Where-Object { (@($cfg.productName) + @($cfg.legacyDirs)) -contains $_.Name } | ForEach-Object {
    $d = $_.FullName; Get-ChildItem $d -Filter *.exe | ForEach-Object { Note ("{0}\{1} v{2}" -f $d, $_.Name, $_.VersionInfo.ProductVersion) }
  }
  foreach ($dir in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) {
    foreach ($n in @($cfg.productName) + @($cfg.legacyNames)) { $f = Join-Path $dir "$n.lnk"; if (Test-Path $f) { Note ("shortcut {0} -> {1}" -f $f, (Shortcut $f)) } }
  }
}
function RunSetup([string]$file, [string]$label) {
  $t0 = Get-Date
  $p = Start-Process $file -ArgumentList '/S' -PassThru
  if (-not $p.WaitForExit(300000)) { Write-Host "  $label did not finish within 5 minutes"; return [pscustomobject]@{ code = 'timeout'; seconds = 300 } }
  $r = [pscustomobject]@{ code = $p.ExitCode; seconds = [math]::Round(((Get-Date) - $t0).TotalSeconds) }
  Write-Host "  $label /S -> exit code $($r.code) in $($r.seconds) s"
  Start-Sleep 2
  $r
}
function UninstallRegistered([string]$label) {
  foreach ($e in Entries) {
    $exe = if ($e.Uninstall -match '^"([^"]+)"') { $Matches[1] } else { $null }
    if (-not $exe -or -not (Test-Path $exe)) { "  $label`: no uninstaller for $($e.Key) ($($e.Uninstall))"; continue }
    # electron-builder's uninstaller keeps the app data unless --delete-app-data is given (deleteAppDataOnUninstall false)
    # -Wait also waits for the copy the NSIS uninstaller starts of itself from %TEMP% (it exits right after)
    $p = Start-Process $exe -ArgumentList '/currentuser', '/S' -PassThru -Wait
    Start-Sleep 3
    "  $label`: uninstalled $($e.DisplayName) $($e.Version) -> exit code $($p.ExitCode)"
  }
}
# Functions whose result is assigned print with Write-Host: anything else they output would become part of the result.
function Fetch($s) { # { file, url?, sha256 } -> full path, verified
  $path = Join-Path $work $s.file
  if (-not (Test-Path $path)) {
    if (-not $s.url) { throw "missing $path" }
    curl.exe -sSL --fail -o $path $s.url
    if ($LASTEXITCODE -ne 0) { throw "download failed: $($s.url)" }
  }
  $h = (Get-FileHash $path -Algorithm SHA256).Hash.ToLower()
  if ($h -ne $s.sha256) { throw "sha256 of $($s.file) is $h, expected $($s.sha256)" }
  Write-Host "  $($s.file): sha256 $h verified"
  $path
}

# ---------------------------------------------------------------- 1. nothing of the app may run
$running = @(AppProcesses)
if ($running.Count) {
  "REFUSED: running: " + (($running | ForEach-Object { "$($_.Name) pid $($_.ProcessId)" }) -join ', ')
  'RESULT ' + (@{ app = $cfg.app; mode = $cfg.mode; refused = 'running' } | ConvertTo-Json -Compress)
  exit 3
}
"Installer check: $($cfg.productName) $($cfg.version), mode $($cfg.mode), on $env:COMPUTERNAME as $env:USERNAME"
$setup = Fetch $cfg.setup
$baseline = if ($cfg.baseline) { Fetch $cfg.baseline } else { $null }
$restore = if ($cfg.restore) { Fetch $cfg.restore } else { $null }

# ---------------------------------------------------------------- 2. settings backup + hashes
$dataDir = Join-Path $env:APPDATA $cfg.dataDir
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = $null
if (Test-Path $dataDir) { $backup = "$dataDir-backup-$stamp"; Copy-Item $dataDir $backup -Recurse; "settings backup: $backup" } else { "no settings folder $dataDir" }
$dataBefore = @(HashTree $dataDir)
$otherData = Join-Path $env:APPDATA $cfg.productName
$otherDataExisted = ($cfg.dataDir -ne $cfg.productName) -and (Test-Path $otherData)

Snapshot 'before'

# ---------------------------------------------------------------- 3./4. baseline and mode preconditions
if ($cfg.mode -eq 'fresh' -or $cfg.uninstallFirst) { UninstallRegistered 'precondition' }
if ($baseline) { $b = RunSetup $baseline 'baseline'; Check 'baseline setup exit code 0' ($b.code -eq 0) "$($b.code)" }
$pre = @(Entries)
$hadDesktop = (@($cfg.productName) + @($cfg.legacyNames) | Where-Object { Test-Path (Join-Path ([Environment]::GetFolderPath('Desktop')) "$_.lnk") }).Count -gt 0
$legacyBefore = @($cfg.legacyDirs | ForEach-Object { Join-Path $programs $_ } | Where-Object { Test-Path $_ })
switch ($cfg.mode) {
  'fresh' { Check 'precondition: nothing registered, no install folder' (($pre.Count -eq 0) -and -not (Test-Path $instDir) -and ($legacyBefore.Count -eq 0)) "$($pre.Count) entries" }
  'upgrade' { Check 'precondition: an older version registered' (($pre.Count -eq 1) -and ($pre[0].Version -ne $cfg.version)) (($pre | ForEach-Object { "$($_.DisplayName) $($_.Version)" }) -join ', ') }
  'reinstall' { Check 'precondition: this version registered' (($pre.Count -eq 1) -and ($pre[0].Version -eq $cfg.version)) (($pre | ForEach-Object { "$($_.DisplayName) $($_.Version)" }) -join ', ') }
}
$preVersion = if ($pre.Count) { $pre[0].Version } else { '' }
Snapshot 'before the setup under test'

# ---------------------------------------------------------------- 5. the setup under test
$r = RunSetup $setup 'setup under test'
Check 'setup exit code 0' ($r.code -eq 0) "$($r.code)$(if ($r.code -eq 2) { ': the installer quit (it saw the app running, or a silent MessageBox answered Cancel)' })"

# ---------------------------------------------------------------- 6. assertions
Snapshot 'after'
$exePath = Join-Path $instDir $cfg.exe
$exeVersion = if (Test-Path $exePath) { (Get-Item $exePath).VersionInfo.ProductVersion } else { '' }
Check "install folder $instDir with $($cfg.exe) $($cfg.version)" ($exeVersion -eq $cfg.version) $exeVersion
$after = @(Entries)
Check 'exactly one uninstall entry, the app GUID, this name and version' (($after.Count -eq 1) -and ($after[0].Key -eq $cfg.guid) -and ($after[0].DisplayName -eq $cfg.productName) -and ($after[0].Version -eq $cfg.version)) (($after | ForEach-Object { "$($_.Key) $($_.DisplayName) $($_.Version)" }) -join '; ')
if ($after.Count -eq 1) {
  Check 'uninstall entry: InstallLocation and UninstallString in the new folder' (($after[0].InstallLocation -eq $instDir) -and ($after[0].Uninstall -like "*$instDir\Uninstall $($cfg.productName).exe*")) "$($after[0].InstallLocation)"
}
$guidKey = "HKCU:\Software\$($cfg.guid)"
Check 'Software\<GUID> InstallLocation' ((Test-Path $guidKey) -and ((Get-ItemProperty $guidKey).InstallLocation -eq $instDir)) ''
foreach ($t in $cfg.fileTypes) {
  $prog = "$($cfg.progIdPrefix).$($t.ext)"
  $cmd = (Get-ItemProperty "HKCU:\Software\Classes\$prog\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
  Check "ProgID $prog opens $($cfg.exe) in the new folder" ($cmd -eq "`"$exePath`" `"%1`"") "$cmd"
  $owp = Get-Item "HKCU:\Software\Classes\.$($t.ext)\OpenWithProgids" -ErrorAction SilentlyContinue
  Check ".$($t.ext)\OpenWithProgids lists $prog" (($null -ne $owp) -and ($owp.GetValueNames() -contains $prog)) ''
  $sup = Get-Item "HKCU:\Software\Classes\Applications\$($cfg.exe)\SupportedTypes" -ErrorAction SilentlyContinue
  Check "Applications\$($cfg.exe)\SupportedTypes has .$($t.ext)" (($null -ne $sup) -and ($sup.GetValueNames() -contains ".$($t.ext)")) ''
}
$appCmd = (Get-ItemProperty "HKCU:\Software\Classes\Applications\$($cfg.exe)\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
Check "Applications\$($cfg.exe) open command" ($appCmd -eq "`"$exePath`" `"%1`"") "$appCmd"
foreach ($le in $cfg.legacyExes) { Check "Applications\$le gone" (-not (Test-Path "HKCU:\Software\Classes\Applications\$le")) '' }
$regApp = (Get-ItemProperty 'HKCU:\Software\RegisteredApplications' -ErrorAction SilentlyContinue).($cfg.registeredName)
$capKey = "Software\OMNITASK\$($cfg.registeredName)\Capabilities"
Check "RegisteredApplications $($cfg.registeredName)" ($regApp -eq $capKey) "$regApp"
$cap = Get-ItemProperty "HKCU:\$capKey" -ErrorAction SilentlyContinue
Check 'Capabilities ApplicationName and icon' (($null -ne $cap) -and ($cap.ApplicationName -eq $cfg.productName) -and ($cap.ApplicationIcon -eq "$exePath,0")) "$($cap.ApplicationName)"
$startLnk = Join-Path ([Environment]::GetFolderPath('Programs')) "$($cfg.productName).lnk"
Check "Start-menu $($cfg.productName).lnk -> the exe" ((Shortcut $startLnk) -eq $exePath) "$(Shortcut $startLnk)"
$deskLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) "$($cfg.productName).lnk"
$wantDesktop = if ($cfg.mode -eq 'fresh') { $true } else { $hadDesktop }
Check "desktop shortcut $(if ($wantDesktop) { 'present (there was one before / fresh install)' } else { 'absent (there was none before)' })" ((Test-Path $deskLnk) -eq $wantDesktop) ''
if ($wantDesktop -and (Test-Path $deskLnk)) { Check 'desktop shortcut -> the exe' ((Shortcut $deskLnk) -eq $exePath) "$(Shortcut $deskLnk)" }
foreach ($n in $cfg.legacyNames) {
  foreach ($dir in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) { Check "old shortcut $n.lnk gone from $dir" (-not (Test-Path (Join-Path $dir "$n.lnk"))) '' }
}
foreach ($d in $cfg.legacyDirs) {
  $p = Join-Path $programs $d
  if ($p -ne $instDir) { Check "old install folder $p gone" (-not (Test-Path $p)) '' }
  foreach ($le in $cfg.legacyExes) { Check "no $le in the new folder" (-not (Test-Path (Join-Path $instDir $le))) '' }
}
$dataAfter = @(HashTree $dataDir)
$diff = @(Compare-Object $dataBefore $dataAfter -Property Rel, Size, Sha)
Check "settings folder %APPDATA%\$($cfg.dataDir) byte-identical ($($dataBefore.Count) files)" ($diff.Count -eq 0) (($diff | Select-Object -First 5 | ForEach-Object { "$($_.SideIndicator) $($_.Rel)" }) -join ', ')
if ($cfg.dataDir -ne $cfg.productName) { Check "no new %APPDATA%\$($cfg.productName)" ($otherDataExisted -or -not (Test-Path $otherData)) '' }
$left = @(AppProcesses)
Check 'nothing of the app running afterwards' ($left.Count -eq 0) (($left | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')
if ($diff.Count -and $backup) {
  "  restoring the settings folder from $backup"
  robocopy $backup $dataDir /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
}

# ---------------------------------------------------------------- 7. restore
$restored = $null
if ($restore) {
  "== restore"
  UninstallRegistered 'restore'
  $rr = RunSetup $restore 'restore setup'
  $re = @(Entries)
  $restored = ($re | ForEach-Object { "$($_.DisplayName) $($_.Version) at $($_.InstallLocation)" }) -join '; '
  Check 'restore: setup exit code 0, one entry registered' (($rr.code -eq 0) -and ($re.Count -eq 1)) "$($rr.code); $restored"
  $dataFinal = @(HashTree $dataDir)
  Check 'restore: settings still byte-identical' (@(Compare-Object $dataBefore $dataFinal -Property Rel, Size, Sha).Count -eq 0) ''
  Snapshot 'after restore'
}

$result = [pscustomobject]@{
  app = $cfg.app; mode = $cfg.mode; version = $cfg.version; previous = $preVersion; exitCode = $r.code; seconds = $r.seconds
  passed = $checks.Count - $failed; failed = $failed; failures = @($checks | Where-Object { -not $_.ok } | ForEach-Object { $_.name })
  settingsBackup = $backup; restored = $restored
}
'RESULT ' + ($result | ConvertTo-Json -Compress)
if ($failed) { exit 1 } else { exit 0 }
