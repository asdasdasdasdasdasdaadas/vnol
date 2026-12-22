'use strict';
const crypto = require('node:crypto');
const amount = 5000;
const carriers = ['Ozon','Wildberries','Яндекс Маркет','СДЭК'];
const text = (v,max) => typeof v==='string' && v.length<=max ? v.trim() : '';
function validate(b){
 const {charm,addresses,urls}=b;
 const name=text(b.name,30),city=text(b.city,50),title=text(b.title,70),story=text(b.story,400);
 if(!name||!city||!title||!Number.isInteger(charm)||charm<0||charm>=18||!addresses||
    !Array.isArray(urls)||urls.length>3||b.consent!==true||b.public!==true||b.terms!==true)return;
 const services=carriers.filter(c=>text(addresses[c],200));
 if(!services.length)return;
 const links=[];
 for(const raw of urls){
  let u;
  try{u=new URL(text(raw,2048))}catch{return}
  if(u.protocol!=='https:'||u.username||u.password||!/(^|\.)(ozon\.(ru|by|kz|com)|wildberries\.ru|wb\.ru|market\.yandex\.ru|ya\.cc)$/.test(u.hostname))return;
  links.push({name:urls.length===1?title:'Вариант '+(links.length+1),market:u.hostname,url:u.href,price:'На сайте магазина'});
 }
 return {info:JSON.stringify({name,city,title,story,charm,carriers:services,links,items:links.map((_,i)=>i)}),
  pickup:JSON.stringify(Object.fromEntries(services.map(c=>[c,addresses[c].trim()])))};
}

module.exports=function winter({db,tx,tbank,TBANK,PUBLIC_URL,send,limited,logConsent,notify}){
 db.exec(`CREATE TABLE IF NOT EXISTS winter_wishes(
 id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users(id),
 order_id TEXT UNIQUE NOT NULL, payment_id TEXT UNIQUE, checkout TEXT, paid TEXT NOT NULL DEFAULT 'pending',
 info TEXT NOT NULL, pickup TEXT NOT NULL, created INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'waiting', santa TEXT, carrier TEXT, expires INTEGER, tracking TEXT, proof BLOB,mime TEXT);
 CREATE INDEX IF NOT EXISTS winter_expiry ON winter_wishes(expires) WHERE state='reserved';
 CREATE UNIQUE INDEX IF NOT EXISTS winter_active ON winter_wishes(owner) WHERE paid IN ('pending','confirmed');
 CREATE UNIQUE INDEX IF NOT EXISTS winter_free ON winter_wishes(paid) WHERE paid='free';`);
 // Older versions stored only the order date. Use it for historical reporting.
 if(!db.prepare('PRAGMA table_info(winter_wishes)').all().some(c=>c.name==='paid_at')){
  tx(()=>{
   db.exec("ALTER TABLE winter_wishes ADD COLUMN paid_at INTEGER");
   db.exec("UPDATE winter_wishes SET paid_at=created WHERE paid IN ('confirmed','refunded')");
  });
 }
 // Preserve the original bank amount for pre-existing orders, including unpaid links.
 if(!db.prepare('PRAGMA table_info(winter_wishes)').all().some(c=>c.name==='amount')){
  tx(()=>{
   db.exec("ALTER TABLE winter_wishes ADD COLUMN amount INTEGER NOT NULL DEFAULT 0");
   db.exec("UPDATE winter_wishes SET amount=19900 WHERE order_id LIKE 'tree-%'");
  });
 }
 const get=id=>db.prepare('SELECT * FROM winter_wishes WHERE id=?').get(id);
 const active=uid=>db.prepare("SELECT id,paid,amount,checkout,payment_id FROM winter_wishes WHERE owner=? AND paid IN ('pending','confirmed','free')").get(uid);
 // The unique order reference survives account erasure, so the first place cannot reopen.
 const first=()=>!db.prepare("SELECT 1 FROM winter_wishes WHERE order_id='free-first' OR paid IN ('confirmed','refunded','free') OR (paid='deleted' AND payment_id IS NOT NULL) LIMIT 1").get();
 const enabled=()=>process.env.WINTER_LIVE==='1';
 const payments=()=>!!(TBANK.key&&TBANK.password&&process.env.WINTER_PAYMENTS==='1');
 function bank(n){
  if(!['string','number'].includes(typeof n.PaymentId)||typeof n.OrderId!=='string'||typeof n.Status!=='string'||!['string','number'].includes(typeof n.Amount))return false;
  const row=db.prepare('SELECT id,paid,amount,payment_id FROM winter_wishes WHERE order_id=?').get(String(n.OrderId));
  if(!row||!n.PaymentId||!row.payment_id||String(n.PaymentId)!==row.payment_id)return false;
  const full=Number(n.Amount)===row.amount;
  if(!full&&!['PARTIAL_REFUNDED','PARTIAL_REVERSED'].includes(n.Status))return false;
  if(n.Status==='CONFIRMED'&&n.Success===true&&full){
   if(row.paid==='pending')db.prepare("UPDATE winter_wishes SET paid='confirmed',paid_at=?,checkout=NULL WHERE id=?").run(Date.now(),row.id);
   else if(row.paid!=='confirmed')notify('Ёлка · проверьте позднюю оплату '+row.id);
  }else if(['REFUNDED','REVERSED'].includes(n.Status)&&full){
   db.prepare("UPDATE winter_wishes SET paid=CASE WHEN paid_at IS NULL AND ?='REVERSED' THEN 'failed' ELSE 'refunded' END,checkout=NULL,pickup='{}',proof=NULL,tracking=NULL WHERE id=? AND paid!='refunded'").run(n.Status,row.id);
  }else if(['CANCELED','DEADLINE_EXPIRED','REJECTED'].includes(n.Status)&&row.paid==='pending'){
   db.prepare("UPDATE winter_wishes SET paid='failed',checkout=NULL,pickup='{}' WHERE id=?").run(row.id);
  }else if(n.Status==='CONFIRMED')return false;
  return true;
 }
 function erase(uid){
  db.prepare("UPDATE winter_wishes SET paid=CASE WHEN paid='refunded' THEN paid ELSE 'deleted' END,info='{}',pickup='{}',checkout=NULL,proof=NULL,tracking=NULL WHERE owner=?").run(uid);
  db.prepare("UPDATE winter_wishes SET santa=NULL,carrier=NULL,expires=NULL,state='waiting' WHERE santa=? AND state='reserved'").run('u'+uid);
  db.prepare("UPDATE winter_wishes SET santa=NULL,tracking=NULL,proof=NULL,state=CASE WHEN state='sent' THEN 'waiting' ELSE state END WHERE santa=?").run('u'+uid);
 }
 function expire(now){
  db.prepare("UPDATE winter_wishes SET paid='failed',pickup='{}' WHERE paid='pending' AND payment_id IS NULL AND created<?").run(now-120000);
  db.prepare("UPDATE winter_wishes SET santa=NULL,carrier=NULL,expires=NULL,state='waiting' WHERE state='reserved' AND expires<=?").run(now);
 }
 function admin(params){
  expire(Date.now());
  const counts={waiting:0,reserved:0,sent:0,received:0,total:0,free:0,confirmed:0};
  for(const row of db.prepare("SELECT state,paid,COUNT(*) n FROM winter_wishes WHERE paid IN ('free','confirmed') GROUP BY state,paid").all()){
   counts[row.state]+=row.n;
   counts[row.paid]+=row.n;
   counts.total+=row.n;
  }
  const state=params.get('state');
  const filter=['waiting','reserved','sent','received'].includes(state)?state:'';
  const before=Number(params.get('before'))||Number.MAX_SAFE_INTEGER;
  const rows=db.prepare(`SELECT id,owner,info,state,paid,created,paid_at,amount/100 AS price FROM winter_wishes
    WHERE paid IN ('free','confirmed') AND id<? AND (?='' OR state=?) ORDER BY id DESC LIMIT 21`).all(before,filter,filter);
  const wishes=rows.slice(0,20).map(({info,...row})=>{
   const {name,city,title,charm}=JSON.parse(info);
   return {...row,name,city,title,charm};
  });
  return {counts,wishes,more:rows.length>20,live:enabled(),payments:enabled()&&payments(),price:amount/100};
 }
 async function api(req,res,path,b,user,guest){
  const fail=(status,error)=>send(res,status,{error}), ok=data=>send(res,200,data);
  if(!enabled())return fail(404,'Ёлка выключена');
  const actor=user?'u'+user.id:guest?'g'+guest:null;
  const now=Date.now();
  expire(now);
  if(path==='GET /api/winter'){
   const rows=db.prepare("SELECT id,owner,info,state,santa,carrier,expires,tracking FROM winter_wishes WHERE paid IN ('free','confirmed') ORDER BY id DESC").all();
   const wishes=rows.map(r=>{
    const w={...JSON.parse(r.info),id:r.id,state:r.state,mine:r.owner===user?.id};
    if(actor&&actor===r.santa){
     w.gift={carrier:r.carrier,until:r.expires,tracking:r.tracking};
     if(r.state==='reserved')w.gift.address=JSON.parse(get(r.id).pickup)[r.carrier];
    }
    if(w.mine&&r.state==='sent')w.tracking=r.tracking;
    return w;
   });
   const order=user&&active(user.id);
   const pending=order?.paid==='pending';
   return ok({wishes,user,checkout:pending?order.checkout:null,checkoutPrice:pending?order.amount/100:null,pending,free:first(),pay:payments()});
  }
  if(path==='POST /api/winter/pay'||path==='POST /api/winter/free'){
   if(!user)return fail(401,'Войдите в аккаунт');
   if(limited('winter-pay:'+user.id,10,3600000))return fail(429,'Попробуйте позже');
   const free=path==='POST /api/winter/free';
   const draft=validate(b);
   if(!draft)return fail(400,'Проверьте поля и ссылки на Ozon, Wildberries или Яндекс Маркет');
   const order=free?'free-first':'tree-'+crypto.randomBytes(12).toString('hex');
   // Decide eligibility and reserve the slot under the same SQLite write lock.
   const result=tx(()=>{
    const prev=active(user.id);
    if(prev)return {error:prev.paid==='pending'?'Платёж уже создан. Откройте кабинет.':'Желание уже опубликовано'};
    if(first()!==free)return {error:free?'Первое желание уже на ёлке. Публикация стоит 50 ₽.':'Первое желание можно разместить бесплатно.',priceChanged:true};
    if(!free&&!payments())return {error:'Приём оплаты ещё не подключён',code:503};
    const r=db.prepare('INSERT INTO winter_wishes(owner,order_id,info,pickup,created,paid,amount) VALUES(?,?,?,?,?,?,?)')
     .run(user.id,order,draft.info,draft.pickup,now,free?'free':'pending',free?0:amount);
    logConsent(req,user.id,['winter-public','winter-pickup','winter-offer'],r.lastInsertRowid);
    return {id:r.lastInsertRowid};
   });
   if(result.error)return send(res,result.code||409,{error:result.error,priceChanged:result.priceChanged});
   const {id}=result;
   if(free)return ok({id});
   const desc='Размещение желания на ёлке «в ноль.»';
   const init={Amount:amount,OrderId:order,Description:desc,NotificationURL:PUBLIC_URL+'/api/pay/tbank',
    SuccessURL:PUBLIC_URL+'/winter/?pay=ok',FailURL:PUBLIC_URL+'/winter/?pay=fail'};
   if(TBANK.taxation)init.Receipt={Email:db.prepare('SELECT email FROM users WHERE id=?').get(user.id).email,Taxation:TBANK.taxation,
    Items:[{Name:desc,Price:amount,Quantity:1,Amount:amount,Tax:'none',PaymentMethod:'full_payment',PaymentObject:'service'}]};
   const r=await tbank('Init',init);
   if(r?.Success!==true||!r.PaymentId||!/^https:\/\//i.test(r.PaymentURL)){
    db.prepare("UPDATE winter_wishes SET paid='failed',pickup='{}' WHERE id=? AND paid='pending'").run(id);
    return fail(502,'Не удалось получить ссылку банка. Попробуйте ещё раз.');
   }
   if(!db.prepare("UPDATE winter_wishes SET payment_id=?,checkout=? WHERE id=? AND paid='pending'").run(String(r.PaymentId),r.PaymentURL,id).changes)return fail(409,'Заказ закрыт');
   return ok({url:r.PaymentURL});
  }
  if(path==='POST /api/winter/status'&&user){
   const p=active(user.id);
   if(p?.paid==='pending'&&p.payment_id&&!limited('winter-status:'+user.id,12,60000)){
    const r=await tbank('GetState',{PaymentId:p.payment_id});
    if(r?.Success&&String(r.PaymentId)===p.payment_id&&r.OrderId===get(p.id).order_id)bank(r);
   }
   return ok({paid:active(user.id)?.paid||'failed'});
  }
  const match=path.match(/^(GET|POST) \/api\/winter\/(\d+)\/(reserve|release|ship|receive|proof)$/);
  if(!match)return fail(404,'Нет такого действия');
  const r=get(Number(match[2])), op=match[3];
  if(!r||!['free','confirmed'].includes(r.paid))return fail(404,'Желание не найдено');
  const mine=user?.id===r.owner;
  if(op==='proof'&&mine&&r.proof){
   res.writeHead(200,{'Content-Type':r.mime,'Content-Disposition':'attachment; filename="proof.'+r.mime.split('/')[1]+'"','Cache-Control':'no-store','Content-Security-Policy':"sandbox; default-src 'none'"});
   return res.end(r.proof);
  }
  if(match[1]!=='POST'||!actor)return fail(403,'Обновите страницу');
  if(op==='reserve'&&guest&&db.prepare('SELECT 1 FROM guest_links WHERE gid=? AND user_id=?').get(guest,r.owner))
   return fail(409,'Нельзя бронировать своё желание');
  if(op==='reserve'&&!mine&&r.state==='waiting'&&JSON.parse(r.info).carriers.includes(b.carrier)){
   if(limited('winter-reserve:'+actor,5,3600000))return fail(429,'Слишком много бронирований');
   db.prepare("UPDATE winter_wishes SET state='reserved',carrier=?,santa=?,expires=? WHERE id=?").run(b.carrier,actor,now+48*3600000,r.id);
  }else if(op==='release'&&r.santa===actor&&r.state==='reserved'){
   db.prepare("UPDATE winter_wishes SET state='waiting',santa=NULL,carrier=NULL,expires=NULL WHERE id=?").run(r.id);
  }else if(op==='ship'&&r.santa===actor&&r.state==='reserved'){
   const file=Buffer.from(typeof b.file==='string'?b.file:'','base64');
   const mime=file.subarray(0,5).toString()==='%PDF-'?'application/pdf':file.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':file.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':null;
   if(!mime||file.length>3*1024*1024||!text(b.tracking,80))return fail(400,'Нужны номер отправления и JPG, PNG или PDF до 3 МБ');
   db.prepare("UPDATE winter_wishes SET state='sent',tracking=?,proof=?,mime=? WHERE id=?").run(text(b.tracking,80),file,mime,r.id);
  }else if(op==='receive'&&mine&&r.state==='sent'){
   db.prepare("UPDATE winter_wishes SET state='received',pickup='{}',tracking=NULL,proof=NULL WHERE id=?").run(r.id);
  }else return fail(409,'Статус изменился или действие недоступно');
  return ok({ok:true});
 }
 return {api,bank,erase,enabled,admin,amount};
};
