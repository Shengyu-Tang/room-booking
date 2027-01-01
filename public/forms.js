import {esc as e,today,weekday,clock,span,overlap} from './data.js';
import {findRoom,roomName,img,roomOptions,navButton} from './views.js';
import {icon} from './icons.js';

export const $=sel=>document.querySelector(sel);
export function popup(title,content) {
  const modal=$('#modal');
  modal.innerHTML=`<div class="modal-head"><h2 id="modal-title">${title}</h2>${navButton('close','','关闭','close')}</div>
    <div class="modal-body">${content}<div class="error" role="alert" id="form-error"></div></div>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop=0;
}

export function validPhone(value) {
  if (typeof value!=='string') return false;
  const phone=value.trim();
  if (!phone) return false;
  if (phone.length>32 || /[^0-9+() #转xX-]/.test(phone)) return false;
  const count=phone.replace(/\D/g,'').length;
  return count>=5 && count<=20;
}

function phoneDetail(b) {
  if (!b.hasPhone) return '未填写';
  if (!b.phone) return b.contactError
    ? `加载失败 <button type="button" class="link" data-act="detail" data-id="${e(b.id)}">重试</button>`
    : '加载中…';
  const main=b.phone.split(/[转#xX]/,1)[0].replace(/[^0-9+]/g,'');
  const digits=main.replace(/\D/g,'');
  if (!digits) return e(b.phone);
  const number=(main.startsWith('+')?'+':'')+digits;
  return `<a class="phone-link" href="tel:${number}">${e(b.phone)}</a>`;
}

export function details(s,b) {
  const r=findRoom(s,b.room);
  const row=(key,val)=>`<div><dt>${key}</dt><dd>${e(val)}</dd></div>`;
  const manage=b.mine||s.admin;
  popup('预约详情',`<div class="detail-room">${img(r)}<h3>${roomName(r)}</h3></div>
    <dl>${row('日期',b.date+'  周'+weekday(b.date))}${row('时段',span(b))}${row('预约人',b.name)}
      <div><dt>联系电话</dt><dd aria-live="polite">${phoneDetail(b)}</dd></div>
      ${row('预约事由',b.purpose||'未填写')}</dl>
      ${!manage?'<p class="sub">如需调整，请联系预约人或管理员。</p>':''}
      <div class="actions">
        ${manage&&(s.admin||b.date>=today())?`<button class="danger-text" data-act="cancel" data-id="${e(b.id)}">取消预约</button>`:''}
        ${manage&&b.date>=today()?`<button class="primary" data-act="edit" data-id="${e(b.id)}" ${b.hasPhone&&!b.phone?'disabled':''}>${icon('edit')}修改预约</button>`:
        `<button class="outline" data-act="close">关闭</button>`}</div>`);
}

export const presets = [['全天',0,1440],['上午',480,720],['下午',840,1080],['晚上',1080,1320]];
function timeOptions(value,end) {
  const values=new Set(Array.from({length:96},(_,i)=>(i+(end?1:0))*15));
  values.add(value);
  return [...values].sort((a,b)=>a-b).map(t=>`<option value="${t}" ${t===value?'selected':''}>${clock(t)}</option>`).join('');
}

export function bookingForm(s,b) {
  popup(b.id?'修改预约':'新建预约',`<form id="booking" data-id="${e(b.id)}">
    <label>会议室<select name="room" required>${roomOptions(s.rooms.filter(r=>r.active),b.room)}</select></label>
    <label>预约日期<input name="date" type="date" value="${b.date}" min="${today()}" required></label>
    <div class="form-label">预约时段</div>
    <div class="presets">${presets.map(([name],i)=>`<button type="button" data-act="preset" data-id="${i}">${name}</button>`).join('')}</div>
    <div class="times">
      <select name="start" aria-label="开始时间">${timeOptions(b.start,false)}</select><span>至</span>
      <select name="end" aria-label="结束时间">${timeOptions(b.end,true)}</select>
    </div>
    <div id="availability" aria-live="polite"></div>
    <label>预约人 <small>必填</small><input autocomplete="name" name="name" maxlength="24" required placeholder="请填写真实姓名" value="${e(b.name)}"></label>
    <label>联系电话 <small>必填，持群口令者可在详情中查看</small>
      <input name="phone" type="tel" required maxlength="32" autocomplete="tel" placeholder="手机或座机，分机可写「转 123」" value="${e(b.phone)}"></label>
    <label>预约事由 <small>选填</small><input name="purpose" maxlength="60" placeholder="例如，项目会议" value="${e(b.purpose)}"></label>
    <div class="sub">${b.id&&!b.mine?'代改他人预约不会更改你的自动填写信息。':s.demo?'演示仅在当前页面记住姓名和电话。':'下次自动填写姓名和电话，可在「…」中清除。'}</div>
    <div class="actions"><button class="outline" type="button" data-act="close">返回</button>
      <button class="primary" type="submit" disabled>${b.id?'保存修改':'确认预约'}</button></div>
  </form>`);
}

export function formData(form) {
  const values=Object.fromEntries(new FormData(form));
  for (const k of Object.keys(values)) values[k]=values[k].trim();
  return {...values,id:form.dataset.id||undefined};
}
export function candidate() {
  const b=formData($('#booking'));
  return {...b,start:Number(b.start),end:Number(b.end)};
}

export function availability(b,items,error) {
  const info=$('#availability');
  if (!info) return;
  document.querySelectorAll('.presets button').forEach((btn,i)=>{
    btn.setAttribute('aria-pressed',b.start===presets[i][1]&&b.end===presets[i][2]);
  });
  const conflict=items && overlap(b,items);
  let message=error;
  if (!b.date||b.date<today()) message='请选择今天或之后的日期';
  else if (b.start>=b.end) message='结束时间须晚于开始时间';
  else if (conflict) message=`时段冲突 · ${conflict.name} 已预约 ${span(conflict)}`;
  const valid=!!items&&!message;
  $('#booking [type=submit]').disabled=!valid;
  info.className=message?'bad':valid?'good':'loading';
  info.innerHTML=icon(message?'alert':valid?'check':'time')+e(message||(valid?'该时段可预约':'正在核对日程…'));
  if (error) info.innerHTML+=' <button type="button" class="link" data-act="retry">重试</button>';
}

export function manager(s) {
  if (s.demo) return popup('管理说明','<p>演示仅供体验，不连接正式数据。请使用群口令登录后进入管理。</p>');
  if (!s.admin) return popup('管理员验证',`<form id="adminLogin">
    <label>管理口令<div class="control secret"><input type="password" autocomplete="off" id="adminCode" name="admin" maxlength="128" placeholder="请输入管理口令" required>
    <button type="button" data-act="reveal" data-id="adminCode" aria-label="显示口令" class="icon">${icon('eye')}</button></div></label>
    <p class="sub">管理员可维护房间、修改或取消所有预约。刷新页面后需重新验证。</p>
    <button class="primary wide">进入管理</button></form>`);
  popup('场地管理',`<p class="sub">当前可在日程或查询结果中修改、取消任意预约。
    ${location.hostname==='shengyu-tang.github.io'?'<a href="./status.html" target="_blank" rel="noopener noreferrer">查看运行状态和备份时间</a>':''}</p>
    <div class="manage-list">${s.rooms.map(r=>`<button data-act="editRoom" data-id="${e(r.id)}">${img(r)}<b>${roomName(r)}</b><small>${r.active?'启用中':'已停用'}</small>${icon('edit')}</button>`).join('')}</div>
    <div class="actions"><button class="outline" data-act="adminOut">退出管理</button>
    <button class="primary" data-act="editRoom">${icon('plus')}新增房间</button></div>`);
}
export function roomForm(r={active:true}) {
  popup(r.id?'编辑房间':'新增房间',`<form id="roomForm" data-id="${e(r.id)}">
  <label>楼宇<input name="building" value="${e(r.building)}" required maxlength="24" placeholder="例如，信息北楼"></label>
  <label>房间号<input name="number" value="${e(r.number)}" required maxlength="24" placeholder="例如，A105"></label>
  <label class="check"><input type="checkbox" name="active" ${r.active?'checked':''}>开放预约</label>
  <p class="sub">修改名称会同步更新已有记录。停用后保留原有预约，不再接受新预约。</p>
  <div class="actions"><button type="button" class="outline" data-act="manage">返回</button><button class="primary">保存房间</button></div></form>`);
}

export function help(){
  popup('使用帮助',`<div class="guide">
    <h3>怎样预约？</h3><p>在手机上左右滑动日期栏即可切换周。选日期和房间，点「预约」或空闲时间条。可选全天、上午、下午、晚上，也可按 15 分钟调整起止时间。全天指当天 00:00 至 24:00。</p>
    <h3>怎样联系预约人？</h3><p>点预约记录查看姓名和事由。姓名与联系电话必填，持有群口令的人可以在预约详情里查看。点击号码可拨打主号，接通后再输入分机。「预约查询」支持按时间范围、房间号、姓名或事由筛选。</p>
    <h3>怎样清除自动填写信息？</h3><p>本浏览器在预约成功后记住姓名和电话。点右上角「…」选择「清除记住的姓名和电话」，或退出登录。清除自动填写信息不会删除预约或改变操作权限。</p>
    <h3>谁能改约或取消？</h3><p>普通成员只能管理本浏览器提交的预约，填写相同的姓名和号码不会获得其他浏览器的权限。共用同一浏览器的人也共用这些权限。换设备或清空浏览器数据后，请联系管理员协助。旧预约仍能查看和取消，改约时须补齐电话。</p>
    <h3>如何放到手机桌面？</h3><p>在手机系统浏览器打开，在分享或菜单中选择「添加到主屏幕」。若提示输入口令，请使用群内口令。不同浏览器和桌面快捷方式可能不共享记录归属。</p>
    <h3>群口令可以分享吗？</h3><p>仅限群内使用。姓名由预约人填写，系统不核验真实身份。公用设备请退出登录。</p></div>`);
}
