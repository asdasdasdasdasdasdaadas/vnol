// Keeps demo records searchable after they leave the tree. Never used for live submissions.
const names='Лиза Артём Ева Тимур Мира Женя Юра Нина Ася Павел Диана Саша Елена Дима Маша Алла Рита Глеб Олеся Роман Илья Ян Алёна Зоя Василиса Макар Варя Олег Галя Марк Катя'.split(' ');
const cities='Хабаровск Казань Ярославль Псков Самара Тула Суздаль Екатеринбург Красноярск Петрозаводск Москва Ижевск Владивосток Уфа Кострома Калуга Архангельск'.split(' ');
const ideas=[
 ['Комплект акварели','Хочу рисовать зимние улицы с натуры.'],
 ['Тёплые варежки','Буду гулять с собакой даже в сильные морозы.'],
 ['Пазл на тысячу деталей','На каникулах будем собирать его всей семьёй.'],
 ['Книга стихов','Хочу снова учить стихи наизусть.','book'],
 ['Фонарик для походов','По вечерам хожу на лыжах за городом.'],
 ['Набор для вышивки','Бабушка научит меня вышивать крестиком.'],
 ['Термокружка','Хочу брать горячий чай с собой в дорогу.','mug'],
 ['Настольная игра','Хочу собрать друзей на долгий зимний вечер.'],
 ['Плёнка для фотоаппарата','Нашёлся дедушкин Зенит, теперь хочу попробовать его в деле.'],
 ['Карманный блокнот','Буду записывать маленькие радости каждого дня.'],
 ['Ночник в форме луны','Хочу, чтобы перед сном на стенах появлялись звёзды.'],
 ['Сборник сказок','Читаем по одной главе перед сном.','book'],
 ['Формочки для печенья','Будем печь имбирные пряники для соседей.'],
 ['Гирлянда на батарейках','Хочу украсить окно в новой квартире.'],
 ['Скетчбук','Решили с друзьями рисовать каждый день по одному портрету.'],
 ['Красивый альбом','Пора напечатать фотографии из семейного архива.'],
 ['Наушники','Учу иностранный язык по подкастам в метро.','headphones'],
 ['Пушистый плед','Хочу устроить уютный уголок на подоконнике.'],
 ['Набор для свечей','Мечтаю сделать дома свечи с запахом хвои.'],
 ['Кухонные весы','Учусь печь хлеб на закваске.'],
 ['Дорожные шахматы','Хочу научить младшего брата играть.'],
 ['Кормушка для птиц','Под окном растёт берёза, на неё прилетают синицы.'],
 ['Пластинка с джазом','В гостиной появился проигрыватель, а слушать пока нечего.']
];
const notes=['Вложи, пожалуйста, открытку из своего города.','Буду радоваться даже самому простому варианту.','Особенно люблю вещи ручной работы.','Можно без упаковки.','Напиши на открытке название любимой песни.','И расскажи, как ты встречаешь Новый год.','Можно и с рук, если вещь в хорошем состоянии.','Очень люблю сюрпризы.','А ещё собираю марки.','Оставь пожелание на следующий год!','Если хочешь, подпишись своим тайным именем.'];
export function demoWish(i){
 const [title,story,item]=ideas[(i*13)%ideas.length];
 return {id:3000+i,name:names[i%names.length],city:cities[i%cities.length],title,
  story:story+' '+notes[i%notes.length],items:item?[item]:[],carriers:['Ozon','СДЭК'],state:'waiting'};
}

// A hook has a lifetime of one continuous pass across the front hemisphere.
// Reversing the rotation never rewinds the source cursor.
export class WishStream {
 cursor=0;
 visible=new Map();
 constructor(source){this.source=source}
 update(hooks,angle,leave,enter,placement){
  const front=hooks.map(h=>Math.cos(angle+h.a)>0);
  for(const [i,w] of this.visible){
   if(front[i]&&(!placement||placement.wish!==w||placement.hook===i)&&(w.state==='waiting'||placement?.hook===i))continue;
   leave(i);this.visible.delete(i);
  }
  const seen=new Set(this.visible.values());
  front.forEach((show,i)=>{
   if(!show||this.visible.has(i))return;
   if(placement?.hook===i){
    this.visible.set(i,placement.wish);
    enter(i,placement.wish,placement.wish.id);
    return;
   }
   let w;
   if(this.source.live){
    w=this.source(this.cursor,seen,placement?.wish);
    if(!w)return;
    this.cursor++;seen.add(w);
   }else do{w=this.source(this.cursor++)}while(w.state!=='waiting'||w===placement?.wish);
   this.visible.set(i,w);
   enter(i,w,this.cursor-1);
  });
 }
}
