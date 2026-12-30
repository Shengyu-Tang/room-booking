import {cloud} from './config.js';

export const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
export const shift = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const monday = date => shift(date, -(new Date(date).getUTCDay() + 6) % 7);
export const weekday = date => '日一二三四五六'[new Date(date).getUTCDay()];
export const monthDay = d => Number(d.slice(5,7)) + '月' + Number(d.slice(-2)) + '日';
export const pad = n => String(n).padStart(2,'0');
export const clock = v => pad(Math.floor(v / 60)) + ':' + pad(v % 60);
export const span = b => b.start === 0 && b.end === 1440 ? '全天' : clock(b.start) + '–' + clock(b.end);
export const overlap = (b, items) => items.find(x => x.id !== b.id && x.room === b.room && x.date === b.date && b.start < x.end && b.end > x.start);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
export const randomId = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b=>b.toString(16).padStart(2, '0')).join('');

export const local = /^(localhost|127\.0\.0\.1|\[::1\]|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+)$/.test(location.hostname);
const prefix = 'wh-booking-' + (local ? 'local' : 'cloud') + '-';
export const store = {
  key(k) { return prefix+k; },
  get(k) { try { return localStorage.getItem(prefix+k) || ''; } catch { return ''; } },
  set(k, v) { try { v ? localStorage.setItem(prefix+k, v) : localStorage.removeItem(prefix+k); return true; } catch { return false; } }
};

export function demoData() {
  const rooms = ['A103','A104','A106','C204'].map((number,i) => ({
    id:number.toLowerCase(), building: i === 3 ? '信息南楼' : '信息北楼', number, active:true
  }));
  const bookings = [
    [0,0,540,630,'林老师','项目例会'], [0,0,840,1020,'周老师','课题研讨'],
    [1,0,480,720,'陈老师','教学交流'], [3,0,0,1440,'李老师','学术报告'],
    [0,1,810,1020,'林老师','项目会议'], [2,2,540,720,'许老师','小组讨论'],
    [1,4,840,1080,'陈老师','教学交流'], [3,-1,540,600,'周老师','组会']
  ].map(([i,offset,start,end,name,purpose],n) => ({
    id:'sample'+n,room:rooms[i].id,date:shift(today(),offset),start,end,name,purpose,mine:n===2,created:new Date().toISOString()
  }));
  return args => {
    if (args.action==='list') return {rooms,bookings:bookings.filter(b=>b.date>=args.from && b.date<=args.to)
        .sort((a,b)=>a.date.localeCompare(b.date)||a.start-b.start)
        .map(({phone,...b})=>({...b,hasPhone:!!phone})),admin:false};
    const index = bookings.findIndex(b=>b.id===args.id);
    if (args.action==='contact') return {phone:bookings[index]?.phone||''};
    if (args.id && !bookings[index]?.mine) throw Error('只能修改本人的预约');
    if (args.action==='cancel') { bookings.splice(index,1); return {ok:true}; }
    if (args.action!=='save') throw Error('演示中不可管理场地');
    if (overlap(args, bookings)) throw Error('与已有预约冲突');
    const item = {...args, id:args.id || randomId(), mine:true, created:new Date().toISOString()};
    bookings.splice(index<0?bookings.length:index, index<0?0:1, item);
    return {id:item.id};
  };
}

export async function request(payload) {
  const headers = {'Content-Type':'application/json'};
  if (!local) headers.apikey = cloud.key;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15000);
  let result;
  try {
    const res = await fetch(local ? '/api' : cloud.url + '/rest/v1/rpc/room_api', {
      method:'POST', headers, body: JSON.stringify(local ? payload : {payload}),
      signal:abort.signal, credentials:'omit', redirect:'error', cache:'no-store'
    });
    result = await res.json();
    if (!result || (!res.ok && !result.kind)) throw Error();
  } catch {
    throw Error(payload.action==='list' ? '暂时无法连接预约服务，请检查网络后重试。' : '未能确认操作结果，请刷新日程核对后再试。');
  } finally { clearTimeout(timer); }
  if (result.error) throw Object.assign(Error(result.error), {kind: result.kind});
  return result;
}
