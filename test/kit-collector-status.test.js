import test from 'node:test';
import assert from 'node:assert/strict';
import {envelopeFromMcp} from '../scripts/kit-collector.mjs';
test('提出済みの表記揺れを取込でも維持し、矛盾した状態は不明とする',()=>{
 for(const status of ['提出済','提出済み','Submitted']) for(const submitted of [true,false]){
 const row={identity:{termId:'2026',courseId:'A',assignmentId:'R1'},course:'架空授業',title:'架空課題',type:'レポート',startsAt:null,deadline:'2026-12-09T12:00:00+09:00',status,submitted};
 const result=envelopeFromMcp({content:[{type:'text',text:JSON.stringify({identityProfile:'native-v1',complete:true,count:1,assignments:[row]})}]},{source:'fixture',sequence:1,from:'2026-12-01',to:'2026-12-31'});
 assert.equal(result.outcome,'complete');assert.equal(result.assignments[0].state,submitted?'submitted':'unknown');
 }
});
