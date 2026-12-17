param(
  [string]$InitialDir = '',
  [string]$FileName = 'video.mp4',
  [string]$DefaultExt = 'mp4',
  [string]$Filter = 'All Files (*.*)|*.*'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class HdDpi { [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }' -ErrorAction SilentlyContinue
try {
  if (-not [HdDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))) {
    [HdDpi]::SetProcessDPIAware() | Out-Null
  }
} catch {
  try { [HdDpi]::SetProcessDPIAware() | Out-Null } catch {}
}

[System.Windows.Forms.Application]::EnableVisualStyles()
try { [System.Windows.Forms.Application]::SetCompatibleTextRenderingDefault($false) } catch {}

$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.ShowIcon = $false
$owner.WindowState = [System.Windows.Forms.FormWindowState]::Normal
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$owner.Location = New-Object System.Drawing.Point(-32000, -32000)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Opacity = 0
$owner.Show()
$owner.Activate()

$dlg = New-Object System.Windows.Forms.SaveFileDialog
$dlg.Title = 'HellDownloader - Save As'
if ($InitialDir -and (Test-Path -LiteralPath $InitialDir)) {
  $dlg.InitialDirectory = $InitialDir
}
$dlg.FileName = $FileName
$dlg.DefaultExt = $DefaultExt
$dlg.AddExtension = $true
$dlg.OverwritePrompt = $true
$dlg.Filter = $Filter

$res = $dlg.ShowDialog($owner)
$owner.Close()
$owner.Dispose()

if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.FileName) {
  [Console]::Out.Write("SELECTED:$($dlg.FileName)")
} else {
  [Console]::Out.Write('CANCELLED')
}
