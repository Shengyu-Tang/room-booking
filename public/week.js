// Keep vertical scrolling and pinch zoom native. Only a horizontal drag owns the pointer.
export function installWeekSwipe(root, changeWeek) {
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const centre='translate3d(-100%,0,0)';
  const position=(pixels,step=0)=>`translate3d(calc(${(step-1)*100}% + ${pixels}px),0,0)`;
  let drag=null, motion=null, suppressClick=false;

  function settle(step,offset=0,speed=0) {
    const old=root.querySelector('.week-track');
    if(!old) return;
    motion?.cancel();
    old.style.transform='';
    // Rebase the adjacent week in the centre as soon as the finger lifts.
    // The first animation frame therefore matches the last frame of the drag.
    if(step) changeWeek(step);
    const track=root.querySelector('.week-track');
    if(!track || reduced.matches || !track.animate) return;
    const start=position(offset,old===track?0:step);
    const distance=Math.abs(offset+(old===track?0:step*track.clientWidth));
    if(distance<1) return;
    const duration=Math.min(320,Math.max(155,135+distance/(1.4+speed)));
    motion=track.animate([{transform:start},{transform:centre}],{
      duration, easing:'cubic-bezier(.2,.82,.25,1)'
    });
  }

  function end(event,cancelled) {
    if(!drag || (event && event.pointerId!==drag.id)) return;
    const d=drag;
    drag=null;
    if(!d.locked || !d.track.isConnected) return;
    const speed=event && event.timeStamp-d.time<90 ? d.velocity : 0;
    const long=Math.abs(d.dx)>=Math.min(90,d.width*.23);
    const flick=Math.abs(d.dx)>=24 && Math.abs(speed)>.45 && speed*d.dx>0;
    const step=!cancelled && (long||flick) ? -Math.sign(d.dx) : 0;
    settle(step,d.offset,Math.abs(speed));
  }

  root.addEventListener('pointerdown',event=>{
    suppressClick=false;
    if(!event.isPrimary) { end(null,true); return; }
    const week=event.target.closest('.week');
    if(!week || event.button!==0 || root.classList.contains('pending')) return;
    const track=week.querySelector('.week-track');
    drag={id:event.pointerId,week,track,width:track.clientWidth,x:event.clientX,y:event.clientY,
          dx:0,velocity:0,time:event.timeStamp,locked:false,base:0};
  });
  window.addEventListener('pointermove',event=>{
    const d=drag;
    if(!d || event.pointerId!==d.id || !d.track.isConnected) return;
    const dx=event.clientX-d.x, dy=event.clientY-d.y;
    if(!d.locked) {
      if(Math.max(Math.abs(dx),Math.abs(dy))<6) return;
      if(Math.abs(dx)<Math.abs(dy)*1.15) { drag=null; return; }
      d.locked=true;
      suppressClick=true;
      if(d.week.hasPointerCapture?.(d.id)===false && event.buttons) d.week.setPointerCapture(d.id);
      if(motion?.playState==='running') {
        d.base=d.track.getBoundingClientRect().x-d.track.parentElement.getBoundingClientRect().x+d.width;
        motion.cancel();
      }
    }
    const dt=event.timeStamp-d.time;
    if(dt>0) d.velocity=dt>90?0:.4*d.velocity+.6*(dx-d.dx)/dt;
    d.dx=dx;
    d.time=event.timeStamp;
    d.offset=Math.max(-d.width,Math.min(d.width,d.base+dx));
    d.track.style.transform=position(d.offset);
  },{passive:true});
  window.addEventListener('pointerup',event=>end(event,false));
  window.addEventListener('pointercancel',event=>end(event,true));
  window.addEventListener('blur',()=>end(null,true));
  root.addEventListener('click',event=>{
    if(suppressClick && event.detail && event.target.closest('.week')) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick=false;
    }
  },true);
  return {
    turn:step=>settle(step),
    get busy(){return !!drag || motion?.playState==='running';}
  };
}
