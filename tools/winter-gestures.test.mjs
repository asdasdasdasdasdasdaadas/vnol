import {test} from 'node:test';
import assert from 'node:assert/strict';
import {treeGestures} from '../public/winter/gestures.js';

function fixture(){
 const calls=[];
 const button={isConnected:true,closest:()=>button};
 const stage={addEventListener(){},setPointerCapture(){}};
 treeGestures(stage,{start:()=>true,move:dx=>calls.push(dx),end:()=>calls.push('end'),tap:()=>calls.push('tap')});
 function send(type,x=0,y=0,target=button,id=1){
  stage['on'+type]({isPrimary:true,button:0,buttons:0,pointerType:'touch',target,pointerId:id,clientX:x,clientY:y,timeStamp:10});
 }
 return {stage,send,calls,button};
}
test('touch continues after implicit capture moves from ornament to stage',()=>{
 const {send,stage,calls,button}=fixture();
 send('pointerdown');
 send('lostpointercapture');
 send('pointermove',20);
 button.isConnected=false;
 send('pointermove',50);
 send('pointerup',55,0,stage);
 assert.deepEqual(calls,[20,30,5,'end']);
});
test('small movement opens the tapped toy once even on release over canvas',()=>{
 const {send,calls,stage}=fixture();
 send('pointerdown');send('pointermove',6);send('pointerup',7,2,stage);send('lostpointercapture',0,0,stage);
 assert.deepEqual(calls,['tap']);
});
test('scroll, cancellation and unrelated fingers cannot activate a toy',()=>{
 const {send,calls,stage}=fixture();
 send('pointerdown');send('pointermove',13,40);send('pointercancel');send('pointerup');
 send('pointerdown');send('pointerup',0,0,stage,2);send('lostpointercapture',0,0,stage);send('pointerup');
 assert.deepEqual(calls,[]);
});
