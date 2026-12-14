# Windows x64. Run after the Tauri build. Never copy a live data folder into the ZIP.
[CmdletBinding()]
param([switch]$TestBuild, [ValidateRange(1, 99)][int]$RC)
if ($RC -and !$TestBuild) { throw 'Use -RC only with -TestBuild' }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'apps/desktop/src-tauri/tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$exe = Get-Item -LiteralPath (Join-Path $root 'target/release/dingmi.exe')
if ($exe.VersionInfo.ProductVersion -ne $version) { throw "Build dingmi $version first" }
$release = if ($TestBuild) { 'release/test' } else { 'release' }
$suffix = if ($RC) { "-test-rc$RC-local-only" } elseif ($TestBuild) { '-test-local-only' } else { '-local-only' }
$dir = [IO.Directory]::CreateDirectory((Join-Path $root $release))
$file = Join-Path $dir.FullName "dingmi_$($version)_x64-portable$suffix.zip"
$stream = [IO.File]::Open($file, [IO.FileMode]::Create, [IO.FileAccess]::Write)
try {
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $exe.FullName, 'dingmi-portable.exe')
        $marker = $archive.CreateEntry('portable.ini').Open()
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes("dingmi-portable-v1`n")
            $marker.Write($bytes, 0, $bytes.Length)
        } finally { $marker.Dispose() }
    } finally { $archive.Dispose() }
} finally { $stream.Dispose() }

$check = [IO.Compression.ZipFile]::OpenRead($file)
try {
    if ($check.Entries.Count -ne 2 -or !$check.GetEntry('portable.ini')) { throw 'Unexpected portable package contents' }
    $reader = [IO.StreamReader]::new($check.GetEntry('portable.ini').Open())
    try {
        if ($reader.ReadToEnd() -cne "dingmi-portable-v1`n") { throw 'Unexpected portable marker' }
    } finally { $reader.Dispose() }
    $entry = $check.GetEntry('dingmi-portable.exe').Open()
    try {
        if ((Get-FileHash -InputStream $entry -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash) {
            throw 'The executable in the ZIP did not match the build'
        }
    } finally { $entry.Dispose() }
} finally { $check.Dispose() }
$hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$file.sha256", "$hash  $([IO.Path]::GetFileName($file))`n", [Text.Encoding]::ASCII)
Write-Output "$file  $hash"
