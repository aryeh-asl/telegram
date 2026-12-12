# Creates two desktop shortcuts, each with its own icon from the assets folder:
#   "לוח בקרה" starts the system and opens the control panel.
#   "ניהול" opens the groups and dictionary management page.
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell

function New-Shortcut($name, $target, $icon) {
  $shortcut = $shell.CreateShortcut((Join-Path $desktop "$name.lnk"))
  $shortcut.TargetPath = Join-Path $project $target
  $shortcut.WorkingDirectory = $project
  $shortcut.IconLocation = (Join-Path $project "assets\$icon") + ',0'
  $shortcut.Save()
  Write-Host "Created desktop shortcut: $name"
}

New-Shortcut 'לוח בקרה' 'start-telegram-system.bat' 'control-panel-icon.ico'
New-Shortcut 'ניהול' 'open-management.bat' 'management-icon.ico'
