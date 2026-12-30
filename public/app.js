import {icon} from './icons.js';
import {today, shift, monday, span, esc as e, demoData, store, request, randomId, local} from './data.js';
import {view, results, findRoom, roomName} from './views.js';
import {$, popup, details, presets, bookingForm, formData, candidate, availability, manager, roomForm, help, validPhone} from './forms.js';
import {installWeekSwipe} from './week.js';

const gate=$('#gate'), shell=$('#shell'), modal=$('#modal'), main=$('#main');
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon);
const defaultFilters = (d=today())=>({from:d,to:shift(d,29),q:'',room:''});
const init=()=>({tab:'day',date:today(),room:'',filters:defaultFilters(),rooms:[],bookings:[],admin:'',demo:null});
let s=init(), code='', device='', generation=0, checkId=0, lastSync=0, toastTimer, saving=false;
let contact={name:'',phone:''};
let loadedRange=null, detailItem=null, syncTimer;
const weeks=installWeekSwipe(main,step=>day(shift(s.date,step*7)));
const api=args=>s.demo?Promise.resolve().then(()=>s.demo(args)):request({code,device,admin:s.admin,...args});
const record=id=>s.bookings.find(b=>b.id===id);
const close=()=>{ modal.close(); modal.replaceChildren(); detailItem=null; checkId++; };

// Contact details are only form defaults. Ownership uses the separate device token.
function readContact() {
  try {
    const saved=JSON.parse(store.get('contact')||'null');
    if(typeof saved?.name==='string' && saved.name.length<=24 && validPhone(saved.phone)){
      return {name:saved.name,phone:saved.phone};
    }
  } catch { /* Ignore malformed local data. */ }
  return {name:store.get('person').slice(0,24),phone:''};
}
function rememberContact({name,phone}) {
  contact={name,phone};
  if(s.demo) return true;
  const saved=store.set('contact',JSON.stringify(contact));
  if(saved) store.set('person','');
  return saved;
}
function forgetContact() {
  contact={name:'',phone:''};
  if(s.demo) return true;
  const cleared=store.set('contact','');
  return store.set('person','') && cleared;
}
function toast(text) {
  const el=$('#toast');
  el.textContent=text; el.hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{el.hidden=true;},3300);
}
function formError(error){
  if (!modal.open) return toast(error.message);
  $('#form-error').textContent=error.message;
  $('#form-error').scrollIntoView({block:'nearest'});
}
function bounds() {
  if (s.tab!=='day') return {from:s.filters.from,to:s.filters.to};
  const from=monday(s.date.slice(0,8)+'01');
  if(matchMedia('(max-width:820px)').matches){
    const start=monday(s.date);
    const before=shift(start,-21), after=shift(start,27), end=shift(from,41);
    // Keep the six calendar rows and at least three weeks on either side.
    return {from:before<from?before:from, to:after>end?after:end};
  }
  return {from,to:shift(from,41)};
}
function status(label,stale=false) {
  const el=$('#status');
  if (!el) return;
  el.className=stale?'stale':'';
  el.innerHTML=`<i></i>${e(label)}${icon('refresh')}`;
}
function draw() {
  document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-current',b.dataset.id===s.tab?'page':'false'));
  $('#manage').innerHTML=icon('shield')+(s.admin?'管理中':'管理');
  $('#manage').classList.toggle('active',!!s.admin);
  $('#notice').hidden=!s.demo&&!local;
  $('#notice').innerHTML=s.demo?'演示模式 · 示例数据仅本页可见，退出即清空 <button data-act="logout">退出演示</button>':'本地独立版 · 与线上预约分开保存';
  main.innerHTML=view(s);
  status(s.demo?'演示数据':'已同步');
}
function logout(message='') {
  if(!s.demo) store.set('code','');
  forgetContact();
  generation++; close(); s=init(); code=''; device=''; lastSync=0;
  loadedRange=null; clearTimeout(syncTimer);
  main.replaceChildren(); shell.hidden=true; gate.hidden=false;
  $('#gate-error').textContent=message;
  $('#code').value=''; $('#code').type='password';
  $('#enter-btn').disabled=false;
  window.scrollTo(0,0);
}

async function refresh({silent=false,enter=false}={}) {
  clearTimeout(syncTimer);
  const current=++generation;
  const range=bounds();
  const signature=JSON.stringify([s.rooms,s.bookings]);
  if(!silent) status('同步中…');
  if(!silent&&!enter) main.classList.add('pending');
  try {
    const data=await api({action:'list',...range});
    if(current!==generation) return false;
    // Don't replace the DOM under a finger during a swipe.
    if(silent && weeks.busy) { syncTimer=setTimeout(syncIfNeeded,450); return false; }
    loadedRange=range;
    lastSync=Date.now();
    if(!s.demo&&!device) return false;
    if(!silent||$('#network')?.textContent||signature!==JSON.stringify([data.rooms,data.bookings])){
      s.rooms=data.rooms; s.bookings=data.bookings;
      if(!findRoom(s,s.room)) s.room='';
      const target=document.activeElement;
      const cursor=target?.id==='keyword'?[target.selectionStart,target.selectionEnd]:null;
      draw();
      if(cursor && $('#keyword')) { $('#keyword').focus({preventScroll:true}); $('#keyword').setSelectionRange(...cursor); }
    } else {
      if($('#network')) $('#network').textContent='';
      status(s.demo?'演示数据':'已同步');
    }
    return true;
  } catch(err) {
    if(current!==generation) return false;
    if(enter) throw err;
    if(err.kind==='access') { logout(err.message); return false; }
    if(err.kind==='permission'&&s.admin) { s.admin=''; close(); toast('管理权限已失效'); return refresh(); }
    if(!silent){
      loadedRange=null; s.bookings=[]; draw();
      const content=$('.schedule')||$('#results');
      if(content) content.replaceChildren();
    }
    status('同步失败',true);
    $('#network').innerHTML=`${e(err.message)} ${silent?'当前为上次同步的日程。':''} <button class="link" data-act="refresh">重新同步</button>`;
    return false;
  } finally {
    if(current===generation) main.classList.remove('pending');
  }
}
async function enter(pass,demo=false) {
  if($('#enter-btn').disabled) return;
  const remember=$('#remember').checked;
  const btn=$('#enter-btn');
  btn.disabled=true; btn.textContent='正在连接…'; $('#gate-error').textContent='';
  s=init(); code=pass;
  if(demo) s.demo=demoData();
  device=store.get('device')||randomId();
  contact=demo?{name:'',phone:''}:readContact();
  try {
    if(!await refresh({enter:true})) return;
    if(!demo) {
      const saved=store.set('device',device);
      store.set('code',remember?code:'');
      if(!saved) toast('浏览器未允许保存凭证，离开后请联系管理员改约。');
    }
    $('#code').value=''; gate.hidden=true; shell.hidden=false;
  } catch(err){
    if(err.kind==='access') store.set('code','');
    $('#gate-error').textContent=err.message; s=init(); code='';
  } finally {
    btn.disabled=false; btn.innerHTML='进入预约系统 '+icon('arrow');
  }
}

function updatePage(tab) {
  s.tab=tab; window.scrollTo(0,0); return refresh();
}
function day(date) {
  if(!/^\d{4}-\d\d-\d\d$/.test(date) || date<'1901-01-01'||date>'9998-12-31') return toast('请选择有效日期');
  const mobile=matchMedia('(max-width:820px)').matches;
  const cached=s.tab==='day' && loadedRange && date>=loadedRange.from && date<=loadedRange.to;
  const sameMonth=date.slice(0,7)===s.date.slice(0,7);
  s.date=date;
  if (cached && (mobile||sameMonth) && !$('#network')?.textContent&&!main.classList.contains('pending')) {
    generation++;
    draw();
    clearTimeout(syncTimer);
    if(mobile) {
      syncTimer=setTimeout(()=>{if(s.tab==='day'&&!shell.hidden) refresh({silent:true});},360);
      return;
    }
    return refresh({silent:true});
  }
  return updatePage('day');
}
function openQuery(room) {
  s.filters=defaultFilters(s.date); s.filters.room=room;
  return updatePage('query');
}

async function showDetails(id) {
  const item=record(id);
  if(!item) return close();
  detailItem={...item};
  details(s,detailItem);
  if(!item.hasPhone) return;
  const panel=modal.querySelector('.detail-room');
  try {
    const {phone}=await api({action:'contact',id});
    if(!panel.isConnected) return;
    detailItem.phone=phone;
    detailItem.hasPhone=!!phone;
  } catch {
    if(!panel.isConnected) return;
    detailItem.contactError=true;
  }
  details(s,detailItem);
}

let availabilitySource;
async function checkSlot(force=false) {
  if(!$('#booking')||saving) return;
  const b=candidate();
  $('#form-error').textContent='';
  const version=++checkId;
  if(!b.date||b.date<today()||b.start>=b.end) return availability(b);
  if(!force && availabilitySource?.date===b.date) return availability(b,availabilitySource.items);
  availability(b);
  try {
    const res=await api({action:'list',from:b.date,to:b.date});
    if(version!==checkId) return;
    availabilitySource={date:b.date,items:res.bookings};
    availability(b,res.bookings);
  } catch(err) { if(version===checkId) availability(b,null,err.message); }
}

function beginBooking(room,start,editing) {
  const available=s.rooms.filter(r=>r.active);
  if(!available.length) return toast('暂无开放的房间，请联系管理员');
  const preferred=room||(s.tab==='day'?s.room:s.filters.room);
  const date=s.tab==='day'?s.date:s.filters.from;
  const rid=available.find(r=>r.id===preferred)?.id||available[0].id;
  const d=date<today()?today():date;
  let t=start??540;
  if(start==null && d===today()){
    const now=new Date(Date.now()+28800000);
    const next=Math.ceil((now.getUTCHours()*60+now.getUTCMinutes())/30)*30;
    if(next>=480&&next<=1260) t=next;
  }
  if(!editing&&start==null) {
    const entries=s.bookings.filter(b=>b.room===rid&&b.date===d);
    for(const base of [t,480,0]){
      let proposed=base;
      for(const b of entries) if(proposed < b.end && proposed+60>b.start) proposed=b.end;
      if(proposed<=1380){ t=proposed; break; }
    }
  }
  const b=editing||{room:rid,date:d,start:t,end:Math.min(t+60,1440),...contact,purpose:''};
  availabilitySource=null;
  bookingForm(s,b); checkSlot();
}

async function submit(form) {
  if(form.id==='enter') return enter($('#code').value.trim());
  if(saving) return;
  const values=formData(form);
  const btn=form.querySelector('[type="submit"]')||form.querySelector('button.primary');
  if(!btn||btn.disabled) return;
  saving=true; btn.disabled=true; modal.setAttribute('aria-busy','true');
  $('#form-error').textContent='';
  try {
    if(form.id==='booking') {
      const b=candidate();
      if(!b.name) throw Error('请填写预约人姓名');
      if(!validPhone(b.phone)) throw Error('请填写有效的联系电话，需包含 5 至 20 位数字。');
      await api({action:'save',...b});
      const own=!b.id || (detailItem?.id===b.id && detailItem.mine);
      const remembered=!own || rememberContact(b);
      close();
      s.room=''; s.date=b.date; s.tab='day';
      const message=s.demo?'演示已保存，未提交正式预约':(b.id?'已修改预约':'预约成功')+' · '+span(b);
      toast(remembered?message:message+'，本浏览器只能在当前页面记住联系信息');
      await refresh();
    } else if(form.id==='adminLogin') {
      if(!values.admin) throw Error('请输入管理口令');
      const data=await api({action:'list',...bounds(),admin:values.admin});
      if(!data.admin) throw Error('管理口令不正确');
      s.admin=values.admin; s.rooms=data.rooms; s.bookings=data.bookings; loadedRange=bounds();
      generation++; draw(); manager(s);
    } else if(form.id==='roomForm') {
      await api({...values,active:form.elements.active.checked,action:'room'});
      close(); toast('房间已保存');
      if(await refresh()) manager(s);
    }
  }catch(err) {
    if(err.kind==='conflict'&&form.id==='booking') {
      saving=false; await checkSlot(true);
    }
    formError(err);
  }finally{
    saving=false; modal.removeAttribute('aria-busy');
    if(btn.isConnected && (form.id!=='booking'||$('#availability')?.className==='good')) btn.disabled=false;
  }
}

const actions={
  reveal(id,btn) {
    const input=document.getElementById(id);
    const show=input.type==='password';
    input.type=show?'text':'password'; btn.innerHTML=icon(show?'hide':'eye'); btn.setAttribute('aria-label',show?'隐藏口令':'显示口令');
  },
  demo:()=>enter('',true),
  instructions:()=>popup('如何获取口令？','<div class="guide"><p>请向西海岸场地预约群的管理员索取群口令，或使用群内分享的专用链接、二维码直接进入。</p><p>口令仅限群内使用。无需注册个人账号。</p></div>'),
  close,logout:()=>logout(),help,
  more(){
    popup('更多选项',`<div class="options">
      <button data-act="refresh">${icon('refresh')}重新同步日程</button>
      <button data-act="help">${icon('help')}使用帮助</button>
      ${contact.name||contact.phone?`<button data-act="forgetContact">${icon('user')}清除记住的姓名和电话</button>`:''}
      <button data-act="logout">${icon('exit')}${s.demo?'退出演示':'退出登录'}</button></div>`);
  },
  forgetContact(){
    close();
    toast(forgetContact()?'已清除自动填写信息，原有预约不变':'浏览器未允许清除，请检查存储设置');
  },
  refresh:()=>{close();return refresh();},
  home:()=>{s.room='';return day(today());},
  tab(id) {
    if(s.tab===id) return refresh();
    if(id==='query') return openQuery(s.room);
    if(id==='mine') s.filters=defaultFilters();
    return updatePage(id);
  },
  month(id) {
    const first=s.date.slice(0,8)+'01';
    const d=shift(first,id==='1'?32:-1).slice(0,8)+'01';
    return day(d);
  },
  date:day,shift:n=>Math.abs(n)===7?weeks.turn(Number(n)/7):day(shift(s.date,Number(n))),today:()=>day(today()),
  filter:id=>{s.room=id;draw();},roomQuery:openQuery,
  range(id) {
    const start=id==='3'?shift(today(),-29):id==='0'?s.date:today();
    s.filters.from=start; s.filters.to=shift(start,[0,6,29,29][id]); return refresh();
  },
  reset:()=>{s.filters=defaultFilters();return refresh();},
  new:id=>beginBooking(id),
  slot(id,btn,event) {
    const {begin,finish}=btn.dataset;
    const ratio=event.detail?Math.max(0,Math.min(.999,(event.clientX-btn.getBoundingClientRect().left)/btn.clientWidth)):0;
    beginBooking(id,Number(begin)+Math.floor((finish-begin)*ratio/30)*30);
  },
  preset(id){
    const form=$('#booking');
    form.elements.start.value=presets[id][1]; form.elements.end.value=presets[id][2];
    return checkSlot();
  },
  retry:()=>checkSlot(true),
  detail:showDetails,
  edit:id=>detailItem?.id===id?beginBooking(null,null,detailItem):close(),
  cancel(id) {
    const b=record(id);
    if(!b) return close();
    popup('确认取消预约？',`<p>${roomName(findRoom(s,b.room))} · ${e(b.name)}</p><p>${b.date}　${span(b)}</p>
      <p class="sub">确认后将释放该时段，其他人可以预约。</p>
      <div class="actions"><button class="outline" data-act="detail" data-id="${e(id)}">保留预约</button>
      <button class="danger" data-act="confirmCancel" data-id="${e(id)}">确认取消</button></div>`);
  },
  async confirmCancel(id) {
    saving=true;
    try { await api({action:'cancel',id}); close(); toast('预约已取消'); await refresh(); }
    catch(err) {formError(err);}finally{saving=false;}
  },
  manage:()=>manager(s),editRoom:id=>roomForm(findRoom(s,id)),
  adminOut(){s.admin=''; close(); draw(); toast('已退出管理');}
};
document.addEventListener('click',ev=>{
  const btn=ev.target.closest('[data-act]');
  if(!btn||saving||btn.disabled) return;
  const {act,id}=btn.dataset;
  actions[act]?.(id,btn,ev);
});
document.addEventListener('submit',ev=>{ev.preventDefault(); submit(ev.target);});
document.addEventListener('input',ev=>{
  if(ev.target.id==='keyword'){s.filters.q=ev.target.value;$('#results').innerHTML=results(s);}
});
document.addEventListener('change',ev=>{
  const el=ev.target;
  if(el.form?.id==='booking'&&['room','date','start','end'].includes(el.name)){
    if(el.name==='start'&&Number(el.value)>=Number(el.form.elements.end.value)){
      el.form.elements.end.value=Math.min(1440,Number(el.value)+60);
    }
    return checkSlot();
  }
  const key=el.dataset.change;
  if(key==='date') return el.value?day(el.value):draw();
  if(key==='filter') return actions.filter(el.value);
  if(key==='queryRoom'){s.filters.room=el.value;$('#results').innerHTML=results(s);}
  if(key==='from'||key==='to'){
    const f=s.filters;
    if(!el.value||el.value<'1901-01-01'||el.value>'9998-12-31'){el.value=f[key]; return;}
    f[key]=el.value;
    if(f.from>f.to) f[key==='to'?'from':'to']=el.value;
    if(shift(f.from,92)<f.to){
      if(key==='from') f.to=shift(f.from,92); else f.from=shift(f.to,-92);
      toast('已调整为 93 天查询范围');
    }
    refresh();
  }
});
modal.addEventListener('cancel',ev=>{ev.preventDefault();if(!saving) close();});
function syncIfNeeded(){
  if(!shell.hidden&&!document.hidden&&!s.demo&&!modal.open&&!saving&&!weeks.busy&&
    !main.classList.contains('pending')&&Date.now()-lastSync>5000) refresh({silent:true});
}
setInterval(syncIfNeeded,30000);
document.addEventListener('visibilitychange',syncIfNeeded);
window.addEventListener('online',syncIfNeeded);
window.addEventListener('storage',ev=>{
  if(!s.demo && !shell.hidden && (ev.key===null || ev.key===store.key('contact'))) contact=readContact();
});
function handleInvite() {
  const invite=new URLSearchParams(location.hash.slice(1)).get('join');
  if(invite) history.replaceState(null,'',location.pathname+location.search);
  const initial=invite||store.get('code');
  if(initial&&shell.hidden) enter(initial);
}
window.addEventListener('hashchange',handleInvite);
handleInvite();
