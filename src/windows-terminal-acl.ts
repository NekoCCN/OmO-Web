import { execFile } from "node:child_process";
import { win32 } from "node:path";

type PathCheck = {
  readonly path: string;
  readonly kind: "ancestor" | "directory" | "private-directory" | "file" | "secret";
};

// Profile parents may permit creating unrelated children, but may not allow
// replacing an existing child or changing the ACL of the parent itself.
const verifyAcl = String.raw`
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$type = [System.Security.Principal.SecurityIdentifier]
$trusted = @($sid, 'S-1-5-18', 'S-1-5-32-544')
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
foreach ($entry in $paths) {
  $item = Get-Item -LiteralPath $entry.path -Force
  $attrs = $item.Attributes
  if (($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point' }
  $directory = $entry.kind -in @('directory', 'private-directory', 'ancestor')
  if ($directory -ne $item.PSIsContainer) { throw 'Unexpected item type' }
  # Get-Acl lives in Microsoft.PowerShell.Security, whose autoload can fail
  # on a stock host; the .NET security classes need no module at all.
  $acl = if ($item.PSIsContainer) {
    [System.IO.DirectoryInfo]::new($entry.path).GetAccessControl()
  } else {
    [System.IO.FileInfo]::new($entry.path).GetAccessControl()
  }
  $raw = [System.Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  $owner = $acl.GetOwner($type).Value
  # Windows may assign the drive root to TrustedInstaller. This exception is
  # for that principal alone, and only for ownership of ancestors.
  $trustedOwner = $trusted -contains $owner -or
    ($entry.kind -eq 'ancestor' -and $owner -eq 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  if ($null -eq $raw.DiscretionaryAcl -or -not $trustedOwner) { throw 'Unexpected owner' }
  $mask = switch ($entry.kind) {
    'ancestor' { 0xD0040 } # Delete, DeleteChild, ChangePermissions, TakeOwnership
    'secret'   { 0xD019F } # also content/read permissions; never disclose a shared pipe secret
    'private-directory' { 0xD01DF } # directory entries and DeleteChild, in addition to the secret mask
    default    { 0xD0156 } # also write data, append, extended attributes, and attributes
  }
  foreach ($rule in $acl.GetAccessRules($true, $true, $type)) {
    if ($rule.AccessControlType -ne 'Allow' -or $trusted -contains $rule.IdentityReference.Value -or
        ($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0) { continue }
    if (($rule.FileSystemRights -band $mask) -ne 0) { throw 'Unexpected access' }
  }
}
[Console]::Write('verified')
`;

export function verifyWindowsTerminalAcl(paths: readonly PathCheck[], signal: AbortSignal): Promise<boolean> {
  if (process.platform !== "win32" || signal.aborted || paths.length === 0 || paths.length > 512) {
    return Promise.resolve(false);
  }
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const executable = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(verifyAcl, "utf16le").toString("base64");
  return new Promise(resolve => {
    const child = execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { signal, timeout: 5000, windowsHide: true, maxBuffer: 4096 },
      (error, output) => resolve(!error && output === "verified"));
    child.stdin?.on("error", () => resolve(false));
    child.stdin?.end(Buffer.from(JSON.stringify(paths), "utf8").toString("base64"));
  });
}
