import {icon} from './icons.js';
import {esc as e, today, shift, monday, weekday, monthDay, span, clock, pad} from './data.js';

export const findRoom = (s,id) => s.rooms.find(r=>r.id===id);
export const roomName = r => e(r.building) + ' ' + e(r.number);
export const img = r => `<img class="room-art" alt="" src="./art/${['a103','a104','a106','c204'].includes(r.id) ? r.id : 'a103'}.svg">`;
export const roomOptions = (rooms,sel) => rooms.map(r=>`<option value="${e(r.id)}" ${r.id===sel?'selected':''}>${roomName(r)}${r.active?'':'（停用）'}</option>`).join('');
const count = (n,unit) => `<span class="count">${n} ${unit}</span>`;
export const navButton = (act,id,label,ico) => `<button class="icon" data-act="${act}" data-id="${id}" aria-label="${label}" title="${label}">${icon(ico)}</button>`;
const createBtn = `<button class="primary new" data-act="new">${icon('plus')}新建预约</button>`;
const dayOf = d=>Number(d.slice(-2));
const dots = (s,d) => s.bookings.some(b=>b.date===d && (!s.room || s.room===b.room)) ? '<i class="dot"></i>' : '';
const dayClass = (s,d)=> (d===s.date?'selected ':'')+(d===today()?'is-today ':'')+(s.date.slice(0,7)!==d.slice(0,7)?'dim':'');

function monthPanel(s) {
  const first = s.date.slice(0,8)+'01';
  const start = monday(first);
  const heading = s.date.slice(0,4)+'年'+Number(s.date.slice(5,7))+'月';
  return `<div class="panel month">
    <div class="row"><label class="date-label">${heading}${icon('down')}<input type="date" aria-label="选择日期" data-change="date" value="${s.date}"></label>
    <div>${navButton('month',-1,'上个月','left')}${navButton('month',1,'下个月','chevron')}</div></div>
    <div class="grid-month">
      ${'一二三四五六日'.split('').map(w=>`<small>${w}</small>`).join('')}
      ${Array.from({length:42},(_,i)=>{
        const d=shift(start,i);
        return `<button data-act="date" data-id="${d}" aria-label="${d}" aria-pressed="${d===s.date}" class="${dayClass(s,d)}">${dayOf(d)}${dots(s,d)}</button>`;
      }).join('')}
    </div>
    <div class="month-note"><i class="dot"></i>有预约</div>
  </div>`;
}

function sidebar(s) {
  return `<aside>${monthPanel(s)}
    <div class="panel rooms-filter"><h3>${icon('room')}按房间筛选</h3>
    ${[{id:'',number:'全部房间',building:''}, ...s.rooms].map(r=>{
      const selected = s.room===r.id;
      return `<button class="${selected?'chosen':''}" data-act="filter" data-id="${e(r.id)}" aria-pressed="${selected}">
      <span>${e(r.number)}</span><small>${e(r.building)}${r.active===false?' · 已停用':''}</small>${selected?icon('check'):''}</button>`;
    }).join('')}</div>
  </aside>`;
}

function mobileWeek(s){
  const start=monday(s.date);
  // Adjacent weeks are visual previews. Only this week's dates are interactive.
  const page=offset=>{
    const selected=shift(s.date,offset);
    const days=Array.from({length:7},(_,i)=>{
      const d=shift(start,i+offset);
      const label=`<small>${d===today()?'今':weekday(d)}</small><b>${dayOf(d)}</b>${dots(s,d)}`;
      if(offset) return `<span class="week-day ${d===selected?'preview':''} ${d===today()?'is-today':''}">${label}</span>`;
      return `<button data-act="date" data-id="${d}" class="week-day ${dayClass(s,d)}" aria-pressed="${d===selected}" aria-label="${d}">${label}</button>`;
    }).join('');
    return `<div class="week-page"${offset?' aria-hidden="true"':''}>${days}</div>`;
  };
  return `<div class="week" role="group" aria-label="选择日期，左右滑动切换周">
    ${navButton('shift',-7,'上一周','left')}
    <div class="week-window"><div class="week-track">${page(-7)}${page(0)}${page(7)}</div></div>
    ${navButton('shift',7,'下一周','chevron')}</div>`;
}

function timeline(r,items,disabled) {
  const normal = items.filter(b=>b.start!==0||b.end!==1440);
  const begin = Math.floor(Math.min(480,...normal.map(b=>b.start))/120)*120;
  const finish = Math.ceil(Math.max(1320,...normal.map(b=>b.end))/120)*120;
  const point = n => (Math.max(begin,Math.min(n,finish))-begin)*100/(finish-begin);
  return `<div class="timeline"><div class="track" style="--ticks:${(finish-begin)/120}">
    ${disabled?'':`<button data-act="slot" data-id="${e(r.id)}" data-begin="${begin}" data-finish="${finish}" aria-label="选择${e(r.number)}预约时间" title="点选空闲时段预约"></button>`}
    ${items.map(b=>`<button class="bar ${b.mine?'mine':''}" data-act="detail" data-id="${e(b.id)}" style="left:${point(b.start)}%;width:${point(b.end)-point(b.start)}%" aria-label="${e(b.name)} ${span(b)}" title="${e(b.name)} · ${span(b)}"></button>`).join('')}
  </div><div class="ticks">${Array.from({length:(finish-begin)/120+1},(_,i)=>`<span>${pad(begin/60+i*2)}<em>:00</em></span>`).join('')}</div></div>`;
}

function roomCard(s,r) {
  const items=s.bookings.filter(b=>b.room===r.id&&b.date===s.date);
  const past=s.date<today();
  const full=items.reduce((n,b)=>n+b.end-b.start,0)===1440;
  const disabled=!r.active||past||full;
  const status=!r.active?'停用':full?'已约满':items.length?items.length+' 场预约':past?'无预约':'全天可约';
  return `<article class="panel card">
    <div class="room-line">${img(r)}<div class="card-body">
      <div class="row">
        <div class="room-title"><button data-act="roomQuery" data-id="${e(r.id)}" title="查看该房间更多日期">${e(r.number)}</button>
        <span>${e(r.building)}</span><small class="badge ${!r.active||full||past?'muted':items.length?'busy':''}">${status}</small></div>
        ${disabled?'':`<button class="book" data-act="new" data-id="${e(r.id)}">${icon('plus')}预约</button>`}
      </div>
      ${timeline(r,items,disabled)}
    </div></div>
    ${items.length?`<div class="events">${items.map(b=>`<button class="event ${b.mine?'mine':''}" data-act="detail" data-id="${e(b.id)}">
      <strong>${span(b)}</strong><b>${e(b.name)}</b>${b.mine?'<small>我的</small>':''}<span>${e(b.purpose)}</span>${icon('chevron')}</button>`).join('')}</div>`:''}
  </article>`;
}

function schedule(s) {
  const rooms = s.rooms.filter(r=>s.room?r.id===s.room:r.active||s.bookings.some(b=>b.room===r.id&&b.date===s.date));
  return `<div class="schedule">${sidebar(s)}
    <section class="agenda">
      <div class="toolbar">
        <div class="date-nav">
          <label class="date-label">${s.date.slice(0,4)!==today().slice(0,4)?'<small class="other-year">'+s.date.slice(0,4)+'年</small>':''}${monthDay(s.date)} <span>周${weekday(s.date)}</span>${icon('down')}<input type="date" data-change="date" aria-label="跳转日期" value="${s.date}"></label>
          <div>${navButton('shift',-1,'前一天','left')}${navButton('shift',1,'后一天','chevron')}</div>
          <button class="outline today" data-act="today">今天</button>
        </div>
        <div class="legend"><span>空闲</span><span>已预约</span><span>我的</span></div>
        <select class="small-select" data-change="filter" aria-label="按房间筛选"><option value="">全部房间</option>${roomOptions(s.rooms,s.room)}</select>
      </div>
      ${mobileWeek(s)}
      <div class="cards">${rooms.map(r=>roomCard(s,r)).join('') || empty('暂无可用房间','可联系管理员添加或启用房间')}</div>
      <div class="hint">${icon('time')}点选空闲时段发起预约，点预约记录查看详情</div>
    </section>
  </div>`;
}

function empty(title,text){
  return `<div class="panel empty">${icon('calendar')}<h3>${title}</h3><span>${text}</span></div>`;
}

export function results(s) {
  const f=s.filters;
  const rows=s.bookings.filter(b=>(s.tab!=='mine'||b.mine)&&(!f.room||b.room===f.room)&&
    [b.name,b.purpose,findRoom(s,b.room).number,findRoom(s,b.room).building].some(x=>x.toLowerCase().includes(f.q.toLowerCase().trim())));
  return `<div class="row list-caption"><h3>预约记录 ${count(rows.length,'条')}</h3>${s.tab==='mine'?'<small>只显示本浏览器提交的预约</small>':''}</div>`+
    (rows.length?`<div class="panel result-list">${rows.map(b=>{
      const r=findRoom(s,b.room);
      return `<button class="result" data-act="detail" data-id="${e(b.id)}">
        <span class="result-when"><b>${b.date} <small>周${weekday(b.date)}</small></b><strong>${span(b)}</strong></span>
        <span class="result-room">${img(r)}<span><b>${e(r.number)}</b><small>${e(r.building)}</small></span></span>
        <span class="result-who"><b>${e(b.name)} ${b.mine?'<em>我的</em>':''}</b><small>${e(b.purpose)||'未填写事由'}</small></span>${icon('chevron')}
      </button>`;
    }).join('')}</div>`:empty('没有找到预约','试试其他日期、房间或关键词'));
}

function query(s){
  const f=s.filters;
  return `<section class="panel query">
    <div class="fields">
      <label>开始日期<input data-change="from" type="date" value="${f.from}"></label>
      <label>结束日期<input data-change="to" type="date" value="${f.to}"></label>
      <label>房间<select data-change="queryRoom"><option value="">全部房间</option>${roomOptions(s.rooms,f.room)}</select></label>
      <label>关键词<input id="keyword" type="search" value="${e(f.q)}" placeholder="房间号、预约人或事由"></label>
    </div>
    <div class="quick">${['当天','未来 7 天','未来 30 天','过去 30 天'].map((x,i)=>`<button data-act="range" data-id="${i}">${x}</button>`).join('')}
      <button class="link" data-act="reset">重置</button></div>
    <small>单次可查 93 天，选择日期后自动更新。</small>
  </section><section id="results">${results(s)}</section>`;
}

export function view(s) {
  return `<div class="page-top"><div><h1>${({day:'场地日程',query:'预约查询',mine:'我的预约'})[s.tab]}</h1>
    <button id="status" data-act="refresh" title="重新获取预约数据"></button></div>${createBtn}</div>
    <div id="network" role="alert"></div>${s.tab==='day'?schedule(s):query(s)}`;
}
