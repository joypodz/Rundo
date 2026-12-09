/**
 * Windows PowerShell 5.1 ships with the desktop OS and exposes the .NET pipe
 * ACL APIs that Node's net.listen does not. No profile or external script runs.
 */
export const windowsIpcScript=String.raw`
$ErrorActionPreference = 'Stop'
$sidType = [Security.Principal.SecurityIdentifier]
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$network = New-Object Security.Principal.SecurityIdentifier('S-1-5-2')
$bytes = [Text.Encoding]::ASCII
function Line { [Console]::ReadLine() }
function Send([string]$value) { [Console]::WriteLine($value) }
function Block([byte[]]$value) { Send ([Convert]::ToBase64String($value)) }
function Decode([string]$value, [int]$limit) {
  if (!$value -or $value.Length -gt [Math]::Ceiling($limit / 3.0) * 4) { throw 'Invalid frame' }
  $decoded = [Convert]::FromBase64String($value)
  if ($decoded.Length -gt $limit) { throw 'Invalid frame' }
  return ,$decoded
}
function Physical([string]$path) {
  for ($part = $path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
    if (([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse point' }
  }
}
function OwnerOnly($acl, [bool]$pipe) {
  if (!$acl.AreAccessRulesProtected -or !$sid.Equals($acl.GetOwner($sidType))) { throw 'Invalid owner' }
  $allow = $false; $denyNetwork = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
    if ($rule.IdentityReference.Equals($sid) -and $rule.AccessControlType -eq 'Allow') { $allow = $true }
    elseif ($pipe -and $rule.IdentityReference.Equals($network) -and $rule.AccessControlType -eq 'Deny' -and
      ($rule.PipeAccessRights -band [IO.Pipes.PipeAccessRights]::ReadWrite) -eq [IO.Pipes.PipeAccessRights]::ReadWrite) { $denyNetwork = $true }
    else { throw 'Unexpected access rule' }
  }
  if (!$allow -or ($pipe -and !$denyNetwork)) { throw 'Invalid access rules' }
}
function DecodePath {
  $path = [Text.Encoding]::UTF8.GetString((Decode (Line) 4096))
  if ($path -notmatch '^[a-zA-Z]:\\[^:]+$' -or [IO.Path]::GetFullPath($path) -ne $path) { throw 'Invalid path' }
  return $path
}
function Token([string]$dir, [bool]$create) {
  Add-Type -AssemblyName System.Security
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
    $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  if ($create -and ![IO.Directory]::Exists($dir)) {
    Physical ([IO.Path]::GetDirectoryName($dir))
    [void][IO.Directory]::CreateDirectory($dir, $acl)
  }
  Physical $dir
  OwnerOnly ([IO.Directory]::GetAccessControl($dir)) $false
  $file = [IO.Path]::Combine($dir, 'local.token.dpapi')
  $entropy = $bytes.GetBytes('Rundo Windows Daemon token v1')
  $created = $false
  if ($create -and ![IO.File]::Exists($file)) {
    $secret = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($secret) } finally { $rng.Dispose() }
    $encrypted = [Security.Cryptography.ProtectedData]::Protect($secret, $entropy, 'CurrentUser')
    [Array]::Clear($secret, 0, $secret.Length)
    $tmp = [IO.Path]::Combine($dir, [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
      $staged = [IO.File]::Open($tmp, 'CreateNew', 'Write', 'None')
      try { $staged.Write($encrypted, 0, $encrypted.Length) } finally { $staged.Dispose() }
      try { [IO.File]::Move($tmp, $file); $created = $true }
      catch [IO.IOException] { if (![IO.File]::Exists($file)) { throw } }
    } finally { [IO.File]::Delete($tmp) }
  }
  Physical $file
  $stream = [IO.File]::Open($file, 'Open', 'Read', 'Read')
  try {
    if ($stream.Length -lt 1 -or $stream.Length -gt 4096) { throw 'Invalid token' }
    $reader = New-Object IO.BinaryReader($stream)
    $secret = [Security.Cryptography.ProtectedData]::Unprotect($reader.ReadBytes([int]$stream.Length), $entropy, 'CurrentUser')
    if ($secret.Length -ne 32) { throw 'Invalid token' }
    try {
      if ($create) { if ($created) { Send 'created' } else { Send 'existing' } }
      else { Send ([BitConverter]::ToString($secret).Replace('-', '').ToLowerInvariant()) }
    } finally { [Array]::Clear($secret, 0, $secret.Length) }
  } finally { $stream.Dispose() }
}
function PipeAcl {
  $acl = New-Object IO.Pipes.PipeSecurity
  $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($network, 'FullControl', 'Deny')))
  $acl.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($sid, 'FullControl', 'Allow')))
  return $acl
}
function FinishIo($pipe, $operation, [int]$timeout, [bool]$writing) {
  $wait = $operation.AsyncWaitHandle
  if (!$wait.WaitOne($timeout)) {
    # Do not reuse a kernel instance with pending I/O from the old client.
    if ($pipe -is [IO.Pipes.NamedPipeServerStream] -and $pipe.IsConnected) {
      $pipe.Disconnect()
      if (!$wait.WaitOne(1200)) { exit 1 }
    } else { throw 'I/O deadline' }
    try {
      if ($writing) { $pipe.EndWrite($operation) }
      else { [void]$pipe.EndRead($operation) }
    } catch {}
    throw 'I/O deadline'
  }
  # EndRead and EndWrite own the wait handle.
  if ($writing) { $pipe.EndWrite($operation) }
  else { return $pipe.EndRead($operation) }
}
function ReadFrame($pipe, [int]$limit) {
  $data = New-Object IO.MemoryStream
  try {
    $buffer = New-Object byte[] 4096
    $until = [Diagnostics.Stopwatch]::StartNew()
    while ($data.Length -lt $limit) {
      $read = $pipe.BeginRead($buffer, 0, [int][Math]::Min($buffer.Length, $limit - $data.Length), $null, $null)
      $size = FinishIo $pipe $read ([Math]::Max(0, 1200 - [int]$until.ElapsedMilliseconds)) $false
      if ($size -le 0) { throw 'Incomplete frame' }
      $data.Write($buffer, 0, $size)
      for ($index = 0; $index -lt $size; $index++) {
        if ($buffer[$index] -eq 10) { return ,($data.ToArray()) }
      }
    }
    throw 'Frame too large'
  } finally { $data.Dispose() }
}
function WriteFrame($pipe, [byte[]]$data) {
  $write = $pipe.BeginWrite($data, 0, $data.Length, $null, $null)
  FinishIo $pipe $write 1200 $true
}
try {
  $mode = Line
  $dir = DecodePath
  if ($mode -eq 'init' -or $mode -eq 'token') { Token $dir ($mode -eq 'init'); exit 0 }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($dir.ToUpperInvariant())) } finally { $sha.Dispose() }
  $name = 'rundo-v1-' + $sid.Value + '-' + [BitConverter]::ToString($digest).Replace('-', '')
  if ($mode -eq 'serve') {
    # Exactly one kernel instance; fail rather than join an occupied pipe name.
    $parent = [Diagnostics.Process]::GetProcessById([int](Line))
    [void]$parent.Handle
    $pipe = New-Object IO.Pipes.NamedPipeServerStream($name, 'InOut', 1, 'Byte', 'Asynchronous', 4096, 4096, (PipeAcl))
    try {
      OwnerOnly ($pipe.GetAccessControl()) $true
      Send 'ready'
      while ($true) {
        $accept = $pipe.BeginWaitForConnection($null, $null)
        $signal = $accept.AsyncWaitHandle
        while (!$signal.WaitOne(500)) { if ($parent.HasExited) { exit 1 } }
        $pipe.EndWaitForConnection($accept)
        try { $request = ReadFrame $pipe 32768 }
        catch { if ($pipe.IsConnected) { $pipe.Disconnect() }; continue }
        Block $request
        # A closed parent must terminate the broker, rather than wait for new input.
        $response = Line
        if ($null -eq $response) { break }
        $reply = Decode $response 1024
        try {
          WriteFrame $pipe $reply
          # Client consumes the reply and closes, so Disconnect cannot discard buffered data.
          try { [void](ReadFrame $pipe 1) } catch {}
        } catch {} finally { if ($pipe.IsConnected) { $pipe.Disconnect() } }
      }
    } finally { $pipe.Dispose(); $parent.Dispose() }
  } elseif ($mode -eq 'exchange') {
    $payload = Decode (Line) 32768
    $rights = [IO.Pipes.PipeAccessRights]::ReadWrite -bor [IO.Pipes.PipeAccessRights]::ReadPermissions
    $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $name, $rights, 'Asynchronous', 'Identification', 'None')
    try {
      $pipe.Connect(600)
      # Verify the connected handle before sending either the owner token or task text.
      OwnerOnly ($pipe.GetAccessControl()) $true
      WriteFrame $pipe $payload
      Block (ReadFrame $pipe 1024)
    } finally { $pipe.Dispose() }
  } else { throw 'Invalid mode' }
} catch { exit 1 }
`;
