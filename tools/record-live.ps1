# Lanzador del registrador para el Programador de tareas de Windows.
# Tarea: "NBA - Registrar lineas en vivo" (diaria a las 11:00).
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
& $node 'tools\record-live.js'
