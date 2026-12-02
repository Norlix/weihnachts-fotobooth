# Startet die Fotobooth unter Windows mit dem PHP-Entwicklungsserver und öffnet Chrome.
# Aufruf:  powershell -ExecutionPolicy Bypass -File christmas\windows\start.ps1 [-Kiosk] [-Lock] [-Port 8000] [-DebugPort 9222]
#   -Kiosk  Chrome im Vollbild ohne Adressleiste, mit eigenem Profil in data\chrome-kiosk. Ein Wächter prüft alle paar
#           Sekunden, ob Chrome läuft, die Fotobooth auf dem richtigen localhost zeigt und das Fenster den ganzen
#           Bildschirm füllt. Ist das nicht der Fall, startet er Chrome neu. Fremde Tabs und Fenster schließt er.
#           Der Wächter endet mit Strg+C im Terminal, das hinter dem Vollbild liegt (Alt+Tab).
#   -Lock   Wie -Kiosk, und der Wächter endet zusätzlich, sobald nach dem Entsperren in der Fotobooth "Beenden erlauben"
#           gewählt wurde. Das setzt christmasui.kiosk_lock in config\my.config.inc.php voraus.
# Der Wächter fragt Chrome über den lokalen Debug-Port ab (nur 127.0.0.1) und schreibt Neustarts nach data\kiosk-watchdog.log.
# Der PHP-Entwicklungsserver ist unter Windows einfädig und nur für Tests gedacht. Für den Abend ist ein Webserver
# wie Apache oder Nginx vorzuziehen.
# Windows selbst lässt sich von hier aus nicht sperren. Alt+Tab, die Windows-Taste und Strg+Alt+Entf bleiben möglich.
# Wer das ausschließen will, richtet für die Fotobooth ein eigenes Benutzerkonto mit "Zugewiesener Zugriff" ein.

param(
    [switch]$Kiosk,
    [switch]$Lock,
    [int]$Port = 8000,
    [int]$DebugPort = 9222
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')
$env:PHPRC = Join-Path $PWD 'christmas\windows'

if (-not (Test-Path (Join-Path $env:PHPRC 'php.ini'))) {
    Write-Host 'Bitte zuerst christmas\windows\setup.ps1 ausführen.' -ForegroundColor Red
    exit 1
}

$address = "http://localhost:$Port"
$watchdog = $null

# Läuft in einem eigenen Prozess und kennt deshalb nur die übergebenen Werte.
$watchdogScript = {
    param($address, $port, $profileDirectory, $releaseFile, $debugPort, $logFile)

    $checkIntervalSeconds = 3
    $startGraceSeconds = 20
    $failuresBeforeRestart = 2
    $fullscreenTolerancePixels = 8

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -Name Native -Namespace KioskWatchdog -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, int[] rect);'

    $addressPattern = '^' + [regex]::Escape($address) + '(/|\?|#|$)'
    $debugUrl = "http://127.0.0.1:$debugPort"

    function Write-Log([string]$message) {
        Add-Content -Path $logFile -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $message)
    }

    function Test-ServerReachable {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            return $client.ConnectAsync('localhost', $port).Wait(1000)
        } catch {
            return $false
        } finally {
            $client.Close()
        }
    }

    function Get-BrowserProcesses {
        @(Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" |
            Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileDirectory) })
    }

    function Get-OpenPages {
        try {
            return @(Invoke-RestMethod -Uri "$debugUrl/json/list" -TimeoutSec 2 | Where-Object { $_.type -eq 'page' })
        } catch {
            return @()
        }
    }

    function Test-Fullscreen([IntPtr]$handle) {
        if ($handle -eq [IntPtr]::Zero) { return $false }
        $rect = New-Object 'int[]' 4
        if (-not [KioskWatchdog.Native]::GetWindowRect($handle, $rect)) { return $false }
        $screen = [System.Windows.Forms.Screen]::FromHandle($handle).Bounds
        $tolerance = $fullscreenTolerancePixels
        return ($rect[0] -le $screen.Left + $tolerance) -and ($rect[1] -le $screen.Top + $tolerance) -and
            ($rect[2] -ge $screen.Right - $tolerance) -and ($rect[3] -ge $screen.Bottom - $tolerance)
    }

    # Liefert den Grund, warum Chrome neu gestartet werden muss, oder nichts, wenn alles stimmt.
    function Get-UnhealthyReason {
        $browser = @(Get-BrowserProcesses | Where-Object { $_.CommandLine -notlike '* --type=*' })
        if ($browser.Count -eq 0) { return 'Chrome läuft nicht' }

        $pages = @(Get-OpenPages)
        $own = @($pages | Where-Object { $_.url -match $addressPattern })
        if ($own.Count -eq 0) { return "Kein Tab zeigt $address" }

        $others = @($pages | Where-Object { $_.url -notmatch $addressPattern })
        foreach ($page in $others) {
            Invoke-WebRequest -Uri "$debugUrl/json/close/$($page.id)" -UseBasicParsing -TimeoutSec 2 | Out-Null
        }
        if ($others.Count -gt 0) {
            Invoke-WebRequest -Uri "$debugUrl/json/activate/$($own[0].id)" -UseBasicParsing -TimeoutSec 2 | Out-Null
            Write-Log "$($others.Count) fremde Tabs geschlossen"
        }

        $handle = (Get-Process -Id $browser[0].ProcessId -ErrorAction SilentlyContinue).MainWindowHandle
        if (-not (Test-Fullscreen $handle)) { return 'Das Fenster füllt nicht den ganzen Bildschirm' }
    }

    # --use-fake-ui-for-media-stream gibt die Kamera ohne Rückfrage frei, ein Dialog ließe sich im Kiosk nicht bedienen.
    function Start-Browser {
        Get-BrowserProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 1
        Start-Process -FilePath 'chrome' -ArgumentList @(
            '--kiosk',
            "--user-data-dir=`"$profileDirectory`"",
            "--remote-debugging-port=$debugPort",
            '--no-first-run',
            '--noerrdialogs',
            '--disable-infobars',
            '--disable-session-crashed-bubble',
            '--disable-pinch',
            '--overscroll-history-navigation=0',
            '--disable-translate',
            '--use-fake-ui-for-media-stream',
            $address
        )
    }

    Write-Log "Wächter gestartet für $address"
    # Beim Start soll Chrome sofort öffnen, ohne eine zweite Prüfung abzuwarten.
    $failures = $failuresBeforeRestart
    $graceUntil = Get-Date
    while (-not (Test-Path $releaseFile)) {
        try {
            if ((Get-Date) -ge $graceUntil -and (Test-ServerReachable)) {
                $reason = Get-UnhealthyReason
                if ($reason) {
                    $failures++
                    if ($failures -ge $failuresBeforeRestart) {
                        Write-Log "Chrome wird neu gestartet. $reason"
                        Start-Browser
                        $failures = 0
                        $graceUntil = (Get-Date).AddSeconds($startGraceSeconds)
                    }
                } else {
                    $failures = 0
                }
            }
        } catch {
            Write-Log "Fehler im Wächter. $($_.Exception.Message)"
        }
        Start-Sleep -Seconds $checkIntervalSeconds
    }
    Write-Log 'Wächter beendet, weil Beenden erlaubt wurde'
}

if ($Lock) {
    # Ohne aktivierten Sperrmodus ließe sich das Fenster nicht mehr schließen, ohne das Terminal zu beenden.
    if (-not (Select-String -Path 'config\my.config.inc.php' -Pattern "'kiosk_lock'\s*=>\s*true" -Quiet -ErrorAction SilentlyContinue)) {
        Write-Host "Der Sperrmodus ist nicht aktiviert. In config\my.config.inc.php muss 'kiosk_lock' => true unter 'christmasui' stehen." -ForegroundColor Red
        exit 1
    }
    $Kiosk = $true
}

if ($Kiosk) {
    $dataDirectory = Join-Path $PWD 'data'
    New-Item -ItemType Directory -Force -Path $dataDirectory | Out-Null
    $releaseFile = Join-Path $dataDirectory 'kiosk-release'
    Remove-Item $releaseFile -ErrorAction SilentlyContinue

    # Ein eigenes Profil trennt die Fotobooth vom normalen Chrome und ist für den Debug-Port nötig.
    $watchdog = Start-Job -ScriptBlock $watchdogScript -ArgumentList $address, $Port, (Join-Path $dataDirectory 'chrome-kiosk'), $releaseFile, $DebugPort, (Join-Path $dataDirectory 'kiosk-watchdog.log')
    Write-Host 'Kiosk aktiv. Der Wächter öffnet Chrome im Vollbild neu, sobald es fehlt oder nicht mehr die Fotobooth zeigt.' -ForegroundColor Yellow
    if ($Lock) {
        Write-Host 'Sperrmodus aktiv. Entsperren mit Strg+Umschalt+L oder fünf schnellen Tipps in die obere linke Ecke.' -ForegroundColor Yellow
    }
} else {
    Start-Process -FilePath 'chrome' -ArgumentList @($address)
}

Write-Host "Photobooth läuft auf $address. Beenden mit Strg+C." -ForegroundColor Green
try {
    & php -S "localhost:$Port" -t .
} finally {
    if ($watchdog) {
        Stop-Job $watchdog
        Remove-Job $watchdog
    }
}
