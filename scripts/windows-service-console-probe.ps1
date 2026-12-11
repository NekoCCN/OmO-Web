param([Parameter(Mandatory)][int]$ProcessId)

$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class OmOWindowsServiceConsole {
    [DllImport("kernel32.dll")]
    public static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
}
'@

# Preserve the test runner's output pipe before switching console attachments.
$output = [Console]::Out
$null = [OmOWindowsServiceConsole]::FreeConsole()
if ([OmOWindowsServiceConsole]::AttachConsole($ProcessId)) {
  $window = [OmOWindowsServiceConsole]::GetConsoleWindow()
  $visible = $window -ne [IntPtr]::Zero -and [OmOWindowsServiceConsole]::IsWindowVisible($window)
  $null = [OmOWindowsServiceConsole]::FreeConsole()
  $output.WriteLine($(if ($visible) { 'visible-console' } else { 'hidden-console' }))
} else {
  $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($errorCode -ne 6) { throw "AttachConsole failed: $errorCode" }
  $output.WriteLine('no-console')
}
