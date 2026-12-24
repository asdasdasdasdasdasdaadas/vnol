'use strict';
const http=require('node:http');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {once}=require('node:events');
const {test}=require('node:test');
const host='127.0.0.1';
async function listen(server){
 server.listen(0,host);
 await once(server,'listening');
 return server.address().port;
}
test('winter checkout, publication, private delivery and refund',{timeout:20000},async t=>{
 let init,status='AUTHORIZED',payment=100;
 const bank=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(req.url==='/Init'){init=JSON.parse(raw);payment++}
  res.end(JSON.stringify({Success:true,OrderId:init.OrderId,Amount:init.Amount,PaymentId:String(payment),Status:status,PaymentURL:'https://example.test/checkout'}));
 });
 const bankPort=await listen(bank);
 t.after(()=>bank.close());
 const temp=http.createServer(),port=await listen(temp);
 await new Promise(resolve=>temp.close(resolve));
 const origin='http://'+host+':'+port;
 const app=spawn(process.execPath,['server.js'],{env:{PATH:process.env.PATH,HOST:host,PORT:port,DB_FILE:':memory:',INDEXNOW:'0',NO_DEMO:'1',ADMIN_EMAILS:'winter@example.org',WINTER_LIVE:'1',WINTER_PAYMENTS:'1',WINTER_PREVIEW:'0',TG_BOT_TOKEN:'',TG_CHAT_ID:'',PUBLIC_URL:origin,TBANK_API:'http://'+host+':'+bankPort,TBANK_TERMINAL_KEY:'test',TBANK_PASSWORD:'secret',TBANK_TAXATION:'usn_income'},stdio:['ignore','pipe','inherit']});
 t.after(()=>app.kill());
 await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server failed')})]);
 function client(){
  const jar=new Map();
  return async(path='winter',body,code=200)=>{
   const res=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:[...jar.values()].join('; '),'Content-Type':'application/json'},body:JSON.stringify(body)});
   for(const c of res.headers.getSetCookie())jar.set(c.split('=')[0],c.split(';')[0]);
   const raw=await res.text();
   if(Array.isArray(code))assert.ok(code.includes(res.status));else assert.equal(res.status,code,path+' '+raw.slice(0,180));
   return res.headers.get('content-type')?.includes('json')?JSON.parse(raw):raw;
  };
 }
 const owner=client(),guest=client(),stranger=client();
 const hook=(Status,props={})=>{
  const n={TerminalKey:'test',Amount:5000,OrderId:init.OrderId,PaymentId:String(payment),Status,Success:true,...props};
  const o={...n,Password:'secret'};
  return {...n,Token:crypto.createHash('sha256').update(Object.keys(o).sort().map(k=>o[k]).join('')).digest('hex')};
 };
 const draft={name:'Маша',city:'Москва',title:'Плед',charm:5,urls:['https://ozon.ru/item'],addresses:{Ozon:'only-santa'},consent:true,public:true,terms:true,amount:1};
 assert.match(await (await fetch(origin+'/winter/')).text(),/live\.js/);
 const rootHtml=await (await fetch(origin+'/')).text(); assert.match(rootHtml,/data-winter-enabled="1"/); assert.match(rootHtml,/class="mast-link mast-season" href="\/winter\/"/);
 await guest();await stranger();
 await guest('winter/pay',draft,401);
 const password='test-account-2026';
 await owner('register',{name:'Мария',email:'winter@example.org',password,adult:true,consent:true});
 await owner('winter/pay',{...draft,urls:['https://example.org']},400);
 const report=()=>owner('admin/payments');
 const tree=()=>owner('admin/winter');
 await guest('admin/winter',undefined,404);
 assert.equal((await tree()).counts.total,0);
 const racers=[client(),client()];
 assert.equal((await guest()).free,true);
 await guest('winter/free',draft,401);
 await owner('winter/pay',draft,409);
 await owner('winter/free',{...draft,consent:false},400);
 for(const [i,client] of racers.entries()){
  await client('register',{name:'Автор',email:'first'+i+'@example.org',password,adult:true,consent:true});
  assert.equal((await client()).free,true);
 }
 const results=await Promise.all(racers.map(c=>c('winter/free',draft,[200,409])));
 assert.equal(results.filter(r=>r.id).length,1);
 assert.equal(results.filter(r=>r.priceChanged).length,1);
 assert.equal(init,undefined);
 const first=(await guest()).wishes;
 assert.equal(first.length,1);
 assert.equal((await tree()).counts.free,1);
 assert.equal((await report()).funnel.started,0);
 assert.equal((await report()).periods.all.sum,0);
 await racers[0]('admin/winter',undefined,404);
 await guest('winter/'+first[0].id+'/reserve',{carrier:'Ozon'});
 await guest('winter/'+first[0].id+'/release',{});
 assert.equal((await owner()).free,false);
 await racers[results.findIndex(r=>r.id)]('account/delete',{password});
 assert.equal((await guest()).free,false);
 await owner('winter/free',draft,409);
 await owner('winter/pay',draft);
 assert.equal(init.Amount,5000);
 assert.equal(init.Receipt.Items[0].Price,5000);
 assert.equal((await owner()).checkoutPrice,50);
 await guest('pay/tbank',hook('CONFIRMED',{Amount:19900}),409);
 assert.equal(init.Receipt.Items[0].Amount,5000);
 assert.equal(init.NotificationURL,origin+'/api/pay/tbank');
 await owner('winter/pay',draft,409);
 await owner('winter/status',{});
 await guest('pay/tbank',{...hook('CONFIRMED'),Token:'0'.repeat(64)},403);
 await guest('pay/tbank',hook('CONFIRMED',{Amount:1}),409);
 await guest('pay/tbank',hook('CONFIRMED',{PaymentId:'wrong'}),409);
 assert.equal((await guest()).wishes.length,0);
 for(let i=0;i<2;i++)assert.equal(await guest('pay/tbank',hook('CONFIRMED')),'OK');
 const list=(await guest()).wishes;
 assert.equal(list.length,1);
 const base='winter/'+list[0].id+'/';
 assert.equal(list[0].charm,5);
 await owner(base+'reserve',{carrier:'Ozon'},409);
 const payments=await report();
 for(const period of Object.values(payments.periods)){
  assert.deepEqual(period.winter,{n:1,sum:50});
  assert.equal(period.sum,50);
 }
 assert.equal(payments.byDay.reduce((n,d)=>n+d.winter,0),50);
 assert.equal(payments.byHour.reduce((n,d)=>n+d.winter,0),50);
 assert.equal(payments.recent[0].kind,'winter');
 assert.equal((await tree()).counts.confirmed,1);
 assert.equal((await tree()).wishes[0].price,50);
 await guest(base+'reserve',{carrier:'Ozon'});
 assert.equal((await tree()).counts.reserved,1);
 assert.equal((await owner('admin/winter?state=waiting')).wishes.length,0);
 assert.doesNotMatch(JSON.stringify(await tree()),/only-santa/);
 await stranger(base+'reserve',{carrier:'Ozon'},409);
 assert.equal((await guest()).wishes[0].gift.address,'only-santa');
 assert.doesNotMatch(JSON.stringify(await stranger()),/only-santa/);
 await guest('register',{name:'Санта',email:'winter-santa@example.org',password,adult:true,consent:true});
 assert.equal((await guest()).wishes[0].gift.address,'only-santa');
 await guest(base+'ship',{file:Buffer.from('%PDF-test').toString('base64'),tracking:'tracking-private'});
 assert.equal((await tree()).counts.sent,1);
 assert.doesNotMatch(JSON.stringify(await tree()),/tracking-private|only-santa|%PDF/);
 await stranger(base+'proof',undefined,403);
 assert.equal(await owner(base+'proof'),'%PDF-test');
 assert.doesNotMatch(JSON.stringify(await stranger()),/tracking-private/);
 await owner(base+'receive',{});
 assert.equal((await guest()).wishes[0].state,'received');
 await owner(base+'proof',undefined,403);
 assert.equal((await tree()).counts.received,1);
 await guest('pay/tbank',hook('REFUNDED'));
 assert.equal((await tree()).counts.total,0);
 assert.equal((await report()).periods.all.sum,0);
 assert.deepEqual((await report()).refunds,{n:1,sum:50});
 await guest('pay/tbank',hook('CONFIRMED'));
 assert.equal((await guest()).wishes.length,0);
 await owner('winter/pay',draft);
 await guest('pay/tbank',hook('CANCELED',{Success:false}));
 assert.equal((await owner()).pending,false);
 await owner('winter/pay',draft);
 status='CONFIRMED';
 await owner('winter/status',{});
 assert.equal((await guest()).wishes.length,1);
 assert.deepEqual((await report()).funnel,{started:3,paid:2});
 await owner('account/delete',{password});
 assert.equal((await guest()).wishes.length,0);
 const replacement=client();
 await replacement('register',{name:'Админ',email:'winter@example.org',password,adult:true,consent:true});
 assert.equal((await replacement('admin/payments')).periods.all.winter.sum,50);
 assert.equal((await replacement('admin/winter')).counts.total,0);
});

test('existing orders retain their original price after the change',t=>{
 const {DatabaseSync}=require('node:sqlite');
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(`CREATE TABLE winter_wishes(id INTEGER PRIMARY KEY,owner INTEGER,order_id TEXT,payment_id TEXT,
  paid TEXT,state TEXT DEFAULT 'waiting',info TEXT DEFAULT '{}',created INTEGER DEFAULT 100,paid_at INTEGER,
  expires INTEGER,checkout TEXT,pickup TEXT,proof BLOB,tracking TEXT,santa TEXT,carrier TEXT);
  INSERT INTO winter_wishes(id,owner,order_id,payment_id,paid) VALUES
  (1,1,'free-first',NULL,'free'),(2,2,'tree-old','123','pending'),(3,3,'tree-paid','321','confirmed');`);
 const winter=require('../winter')({db,tx:fn=>fn(),TBANK:{}});
 const event={PaymentId:'123',OrderId:'tree-old',Success:true,Status:'CONFIRMED'};
 assert.equal(winter.bank({...event,Amount:5000}),false);
 assert.equal(winter.bank({...event,Amount:19900}),true);
 assert.deepEqual(winter.admin(new URLSearchParams()).wishes.map(w=>w.price),[199,199,0]);
 assert.equal(winter.bank({...event,Amount:19900,Status:'REFUNDED'}),true);
 assert.equal(winter.admin(new URLSearchParams()).counts.confirmed,1);
});
