// This preview has no shared database. Only the public fields travel in
// the fragment. Never serialize the draft, account or pickup addresses.
export function wishHash(w,products){
 if(w.id!==2027)return '#wish-'+w.id;
 const fields=[w.name,w.city,w.title,w.story,w.charm,w.carriers,w.items.map(k=>products[k].url)];
 const bytes=new TextEncoder().encode(JSON.stringify(fields));
 return '#wish-2027~'+btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

export function readShared(hash){
 const data=hash.slice('#wish-2027~'.length);
 if(!/^[\w-]{1,32000}$/.test(data))return null;
 try{
  const raw=atob(data.replaceAll('-','+').replaceAll('_','/'));
  const fields=JSON.parse(new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0))));
  if(!Array.isArray(fields))return null;
  const [name,city,title,story,charm,carriers,urls]=fields;
  if(![name,city,title,story].every((s,i)=>typeof s==='string'&&s.length<=[30,50,70,400][i]&&(i===3||s.trim())))return null;
  if(!Number.isInteger(charm)||charm<0||charm>=18)return null;
  if(!Array.isArray(carriers)||!carriers.length||carriers.length>4||
     !carriers.every(s=>['Ozon','Wildberries','Яндекс Маркет','СДЭК'].includes(s)))return null;
  if(!Array.isArray(urls)||urls.length>3)return null;
  const links=urls.map((value,i)=>{
   const url=new URL(value);
   if(typeof value!=='string'||url.protocol!=='https:'||url.username||url.password)throw Error();
   return {url:url.href,market:url.hostname,name:urls.length===1?title:'Вариант '+(i+1),price:'На сайте магазина'};
  });
  return {id:2027,name,city,title,story,charm,carriers,items:links.map((_,i)=>i),links,state:'waiting'};
 }catch{return null}
}
