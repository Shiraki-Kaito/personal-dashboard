// 秘密鍵は標準入力だけから受け取り、引数・画面・ログへ出さない。
import './check-runtime.mjs';
import {open,writeFile} from 'node:fs/promises';
import {openScheduledBackup} from '../src/scheduled-backup.js';
import {assertBackupEnvelope} from '../public/backup-format.js';
try {
  const [input,output,...extra]=process.argv.slice(2);
  if(!input || !output || extra.length || process.stdin.isTTY)throw Error();
  const maximumBytes=12*1024*1024;
  const handle=await open(input,'r');
  let encrypted;
  try {
    // 同じハンドルから上限+1バイトまで読み、差替えや読み込み途中の増大を制限する。
    const buffer=Buffer.alloc(maximumBytes+1);
    let total=0;
    while(total<buffer.length){
      const {bytesRead}=await handle.read(buffer,total,buffer.length-total,null);
      if(bytesRead===0)break;
      total+=bytesRead;
    }
    if(total>maximumBytes)throw Error();
    encrypted=buffer.subarray(0,total).toString('utf8');
  } finally {await handle.close();}
  let secret='';
  for await(const chunk of process.stdin){secret+=chunk.toString('utf8');if(secret.length>100)throw Error();}
  const backup=await openScheduledBackup(encrypted,secret.trim());
  secret='';
  assertBackupEnvelope(backup);
  await writeFile(output,JSON.stringify(backup),{flag:'wx',mode:0o600});
  console.log('復号しました。出力は個人情報を含む平文です。保護された場所で管理してください。既存データの復元はまだ行っていません。');
} catch {
  console.error('復号できませんでした。鍵・ファイル形式・サイズ・出力先（既存ファイルは上書き不可）を確認してください。');
  process.exitCode=1;
}
