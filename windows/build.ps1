param(
 [string]$HelperDir = "$PSScriptRoot\..\..\.tools\moodle\moodle-mcp-0.3.1-x86_64-pc-windows-msvc",
 [string]$Output = "$PSScriptRoot\..\dist\MoodleCloudMCP.exe"
)
$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot '..\dist\MoodleDeploy.sh'
if (!(Test-Path -LiteralPath $package)) {throw 'Run python deploy/package.py first'}
$helper = Join-Path $HelperDir 'moodle-mcp.exe'
$license = Join-Path $HelperDir 'LICENSE'
if ((Get-FileHash -LiteralPath $helper).Hash -ne 'E3009A9B76009F5D288F68852875CF7B034436C984C650A4FF8ABA8660DD0B92') { throw 'Unexpected login helper' }
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.FileSystem.dll "/resource:$PSScriptRoot\cloud.py,cloud" /r:System.Net.Http.dll /r:System.Web.Extensions.dll "/resource:$package,deploy" "/resource:$helper,login" "/resource:$license,license" "/out:$Output" "$PSScriptRoot\PairWindow.cs" "$PSScriptRoot\CloudWindow.cs"
if ($LASTEXITCODE) { throw 'Compilation failed' }
Get-FileHash -LiteralPath $Output
