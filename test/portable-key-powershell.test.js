import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {sealScheduledBackup} from '../src/scheduled-backup.js';

test('Windows PowerShell 5.1で日本語パスフレーズの鍵作成・照合と文字コード復元を確認', {skip:process.platform!=='win32'},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'dashboard-ps51-key-'));
  const key=btoa('t'.repeat(32)),passphrase='架空試験だけの日本語パスフレーズ-123456';
  try{
    await mkdir(path.join(directory,'scripts'));
    await mkdir(path.join(directory,'.security-tools','backup-private'),{recursive:true});
    for(const file of ['portable-backup-key.ps1','check-runtime.mjs'])await copyFile(path.join('scripts',file),path.join(directory,'scripts',file));
    await writeFile(path.join(directory,'scripts','portable-backup-key.mjs'),'import '+JSON.stringify(pathToFileURL(path.resolve('scripts/portable-backup-key.mjs')).href)+';');
    const backup=path.join(directory,'backup.json'),output=path.join(directory,'key.json');
    await writeFile(backup,await sealScheduledBackup({version:3,ownerId:'fixture',scope:{},tasks:[],automation:{config:null,records:[]}},key));
    const command=`
$ErrorActionPreference='Stop'
$env:PSModulePath=Join-Path $PSHOME 'Modules'
Add-Type -AssemblyName System.Security
$bytes=[Convert]::FromBase64String('${key}')
$protected=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[IO.File]::WriteAllBytes((Join-Path $env:KEY_FIXTURE_DIR '.security-tools\\backup-private\\backup-key.dpapi'),$protected)
$originalPipe=$OutputEncoding.CodePage
$originalConsole=[Console]::OutputEncoding.CodePage
function Read-Host {param($Prompt,[switch]$AsSecureString) ConvertTo-SecureString '${passphrase}' -AsPlainText -Force}
& (Join-Path $env:KEY_FIXTURE_DIR 'scripts\\portable-backup-key.ps1') -Action export -File (Join-Path $env:KEY_FIXTURE_DIR 'key.json')
if($LASTEXITCODE -ne 0){throw 'Export failed'}
& (Join-Path $env:KEY_FIXTURE_DIR 'scripts\\portable-backup-key.ps1') -Action verify -File (Join-Path $env:KEY_FIXTURE_DIR 'key.json') -BackupFile (Join-Path $env:KEY_FIXTURE_DIR 'backup.json')
if($LASTEXITCODE -ne 0){throw 'Verification failed'}
if($OutputEncoding.CodePage -ne $originalPipe -or [Console]::OutputEncoding.CodePage -ne $originalConsole){throw 'Encoding not restored'}
Write-Output 'PS51 fixture passed'
`;
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{env:{...process.env,KEY_FIXTURE_DIR:directory,PATH:path.dirname(process.execPath)+';'+process.env.PATH},encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/PS51 fixture passed/);
    for(const secret of [key,passphrase])assert.equal((result.stdout+result.stderr).includes(secret),false);
    const crossRuntime=spawnSync(process.execPath,['scripts/portable-backup-key.mjs','verify',output,backup],{input:JSON.stringify({passphrase}),encoding:'utf8',timeout:30000});
    assert.equal(crossRuntime.status,0,'PowerShellの文字置換で別パスフレーズになっていない');
  }finally{
    assert.equal(path.dirname(directory),path.resolve(tmpdir()));assert.ok(path.basename(directory).startsWith('dashboard-ps51-key-'));
    await rm(directory,{recursive:true,force:true});
  }
});
