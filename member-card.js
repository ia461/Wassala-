/* وصالة — بطاقة العضوة المؤسِّسة (ملف مستقل، يتزاد بسطر واحد فـ index.html)
   <script src="member-card.js"></script>  قبل </body>  */
(function(){
'use strict';
const $ = (id)=>document.getElementById(id);
function inject(){
  if($('memberOverlay')) return;
  const d=document.createElement('div');
  d.innerHTML=`<div id="memberOverlay" class="overlay hidden">
  <div class="overlay-card" style="text-align:center;max-width:380px">
    <div class="row"><h2>بطاقتي ✦</h2><button class="icon-btn" id="memberClose" aria-label="إغلاق">✕</button></div>
    <img id="memberImg" alt="بطاقة العضوة" style="width:100%;max-width:260px;border-radius:18px;margin:10px auto 6px;display:block;box-shadow:0 10px 40px rgba(255,90,150,.35)">
    <p class="muted" style="font-size:12.5px;margin:6px 0 12px">شاركيها فالستوري وخلي صاحباتك يعرفو بوصالة.</p>
    <button id="memberShare" class="btn btn-gold" style="margin-bottom:8px">📤 شاركي بطاقتي</button>
    <button id="memberSave" class="btn btn-outline">⬇️ حفظ الصورة</button>
  </div></div>`;
  document.body.appendChild(d.firstChild);
  $('memberClose').onclick=closeMemberCard; $('memberSave').onclick=doSave; $('memberShare').onclick=doShare;
  const so=$('settingsOverlay');
  if(so && !$('settingsMember')){
    const b=document.createElement('button');
    b.type='button'; b.id='settingsMember'; b.className='btn btn-gold'; b.style.marginBottom='12px';
    b.textContent='✦ بطاقة العضوة تاعي'; b.onclick=openMemberCard;
    const card=$('settingsTrusted'); if(card) card.parentNode.insertBefore(b,card); else so.querySelector('.overlay-card').appendChild(b);
  }
}
let memberNo = null, memberJustJoined = false, memberImgBlob = null, memberSlot = null;
const FOUNDER_LIMIT = 1000;
async function ensureMember(){
  if(!currentUser || (currentRoles && currentRoles.admin)) return;
  try{
    const ref = db.collection('members').doc(currentUser.uid);
    const snap = await ref.get();
    if(snap.exists){ memberNo = snap.data().no; return; }
    const cref = db.collection('meta').doc('members');
    await db.runTransaction(async (t)=>{
      const m = await t.get(ref);
      if(m.exists){ memberNo = m.data().no; return; }
      const c = await t.get(cref);
      const n = ((c.exists && c.data().count) || 0) + 1;
      t.set(cref, {count:n});
      t.set(ref, {no:n, createdAt: firebase.firestore.FieldValue.serverTimestamp()});
      memberNo = n; memberJustJoined = true;
    });
  }catch(e){ console.warn('member', e); }
}
function pad4(n){ return String(n).padStart(4,'0'); }
async function getGoldenSlot(){
  try{
    if(!currentRoles || !currentRoles.driver) return null;
    const d = await db.collection('drivers').doc(currentUser.uid).get();
    const g = d.exists && d.data().goldenYear;
    const expired = g && g.expiresAt && g.expiresAt.toMillis() < Date.now();
    return (g && g.active && !expired && g.slotNumber) ? g.slotNumber : null;
  }catch(e){ return null; }
}
function rrect(g,x,y,w,h,r){ g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }
function cardPetal(g,x,y,s,rot,col,a){
  g.save(); g.translate(x,y); g.rotate(rot); g.globalAlpha=a; g.fillStyle=col;
  g.beginPath(); g.moveTo(0,-s); g.quadraticCurveTo(s*.95,-s*.15,0,s); g.quadraticCurveTo(-s*.95,-s*.15,0,-s); g.fill(); g.restore();
}
async function drawMemberCard(no, name, goldSlot){
  try{ await document.fonts.load('900 80px Cairo'); await document.fonts.load('700 40px Cairo'); }catch(e){}
  const W=1080,H=1920, cv=document.createElement('canvas'); cv.width=W; cv.height=H;
  const g=cv.getContext('2d'); g.direction='rtl'; g.textAlign='center';
  const F="Cairo,'Segoe UI',Tahoma,sans-serif";
  // الخلفية
  let gr=g.createLinearGradient(0,0,0,H); gr.addColorStop(0,'#2a0c22'); gr.addColorStop(1,'#14050e'); g.fillStyle=gr; g.fillRect(0,0,W,H);
  let rg=g.createRadialGradient(W/2,H*.38,40,W/2,H*.38,H*.6); rg.addColorStop(0,'rgba(255,90,150,.38)'); rg.addColorStop(1,'rgba(255,90,150,0)'); g.fillStyle=rg; g.fillRect(0,0,W,H);
  // بتلات
  let seed=7; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
  for(let i=0;i<46;i++){ cardPetal(g,rnd()*W,rnd()*H,14+rnd()*26,rnd()*6.28,['#ff7fab','#ffd1e1','#f2cf8a','#ff9cc0'][i%4],.16+rnd()*.22); }
  // الشريط
  const cx=W/2, top=0, cardY=520, cw=700, ch=980;
  let rb=g.createLinearGradient(0,0,0,cardY); rb.addColorStop(0,'#ff9cc0'); rb.addColorStop(1,'#d8457f');
  g.fillStyle=rb; g.beginPath(); g.moveTo(cx-46,top); g.lineTo(cx+46,top); g.lineTo(cx+34,cardY+20); g.lineTo(cx-34,cardY+20); g.closePath(); g.fill();
  g.fillStyle='rgba(255,255,255,.25)'; g.fillRect(cx-4,top,8,cardY);
  // البطاقة
  g.save(); g.shadowColor='rgba(255,100,160,.6)'; g.shadowBlur=70; g.shadowOffsetY=20;
  let cg=g.createLinearGradient(cx-cw/2,cardY,cx+cw/2,cardY+ch); cg.addColorStop(0,'#fff3f7'); cg.addColorStop(.55,'#ffd1e1'); cg.addColorStop(1,'#ff9cc0');
  g.fillStyle=cg; rrect(g,cx-cw/2,cardY,cw,ch,56); g.fill(); g.restore();
  g.fillStyle='#d8457f'; rrect(g,cx-60,cardY+32,120,28,14); g.fill();
  // إطار ذهبي رفيع
  g.strokeStyle='rgba(212,160,70,.75)'; g.lineWidth=4; rrect(g,cx-cw/2+22,cardY+22,cw-44,ch-44,40); g.stroke();
  // وردة
  const fy=cardY+210;
  for(let i=0;i<6;i++){ g.save(); g.translate(cx,fy); g.rotate(i*Math.PI/3); g.beginPath(); g.ellipse(0,-52,28,52,0,0,6.283); g.fillStyle='rgba(216,69,127,.88)'; g.fill(); g.restore(); }
  g.beginPath(); g.arc(cx,fy,26,0,6.283); g.fillStyle='#f2cf8a'; g.fill();
  // الشعار
  g.fillStyle='#8e2f5a'; g.font='900 120px '+F; g.fillText('وصالة',cx,cardY+450);
  g.fillStyle='rgba(142,47,90,.75)'; g.font='700 36px '+F; g.fillText('تطبيق النقل للنساء فقط',cx,cardY+510);
  // خط فاصل
  g.fillStyle='rgba(212,160,70,.6)'; g.fillRect(cx-150,cardY+548,300,4);
  // اللقب
  const isGold = !!goldSlot, founder = no<=FOUNDER_LIMIT;
  g.fillStyle='#b07a1e'; g.font='800 46px '+F;
  g.fillText(isGold ? 'سائقة ذهبية ✦ Golden Year' : (founder ? 'عضوة مؤسِّسة ✦' : 'عضوة وصالة ✦'), cx, cardY+625);
  // النمر
  g.save(); g.shadowColor='rgba(255,200,100,.5)'; g.shadowBlur=24;
  let ng=g.createLinearGradient(cx-200,0,cx+200,0); ng.addColorStop(0,'#b07a1e'); ng.addColorStop(.5,'#e8b45c'); ng.addColorStop(1,'#b07a1e');
  g.fillStyle=ng; g.direction='ltr'; g.font='900 170px '+F; g.fillText('#'+pad4(isGold?goldSlot:no), cx, cardY+790); g.restore(); g.direction='rtl';
  g.fillStyle='rgba(142,47,90,.7)'; g.font='700 32px '+F;
  g.fillText(isGold ? ('بلاصة ذهبية رقم '+goldSlot+' من 200') : ('العضوة رقم '+no+(founder?' من أول '+FOUNDER_LIMIT:'')), cx, cardY+840);
  // الاسم
  g.fillStyle='#5a1a3a'; g.font='900 58px '+F; g.fillText(name, cx, cardY+925);
  // أسفل الصورة
  g.fillStyle='#ffd1e1'; g.font='800 64px '+F; g.fillText(isGold ? 'سنة بااطل.. مع وصالة' : 'كوني من الأوائل مع وصالة', cx, 1690);
  g.fillStyle='rgba(255,209,225,.75)'; g.font='700 38px '+F; g.fillText('ركبي وانتي مرتاحة ✦ للنساء فقط', cx, 1760);
  g.fillStyle='#f2cf8a'; g.font='700 36px '+F; g.direction='ltr'; g.fillText(location.host, cx, 1830);
  return cv;
}
async function openMemberCard(){
  try{ closeSettings(); }catch(e){}
  if(!currentProfile || !currentProfile.kyc || currentProfile.kyc.status!=='approved'){ toast('البطاقة تتفعل بعد توثيق حسابك'); return; }
  if(memberNo==null) await ensureMember();
  if(memberNo==null){ toast('تعذر تحميل بطاقتك، حاولي مرة أخرى'); return; }
  const slot = memberSlot = await getGoldenSlot();
  const name = ((currentProfile && currentProfile.name) || '').trim().split(/\s+/)[0] || '';
  const cv = await drawMemberCard(memberNo, name, slot);
  document.getElementById('memberImg').src = cv.toDataURL('image/jpeg', .92);
  memberImgBlob = await new Promise(r=>cv.toBlob(r,'image/jpeg',.92));
  document.getElementById('memberOverlay').classList.remove('hidden');
}
function closeMemberCard(){ document.getElementById('memberOverlay').classList.add('hidden'); }
function doSave(){
  if(!memberImgBlob) return;
  const a=document.createElement('a'); a.href=URL.createObjectURL(memberImgBlob); a.download='wassala-card.jpg';
  document.body.appendChild(a); a.click(); a.remove();
  toast('إذا ما تحفظتش، دوسي مطولا على الصورة وحفظيها');
}
async function doShare(){
  if(!memberImgBlob) return;
  const who = memberSlot ? ('أنا سائقة ذهبية #' + pad4(memberSlot)) : ('أنا عضوة #' + pad4(memberNo));
  const text = who + ' فـ وصالة ✦ تطبيق نقل للنساء فقط. ' + location.origin;
  try{
    const file = new File([memberImgBlob],'wassala-card.jpg',{type:'image/jpeg'});
    if(navigator.canShare && navigator.canShare({files:[file]})){ await navigator.share({files:[file], text}); return; }
    if(navigator.share){ await navigator.share({text}); return; }
  }catch(e){ if(e && e.name==='AbortError') return; }
  document.getElementById('memberSave').click();
}


window.openMemberCard=openMemberCard; window.closeMemberCard=closeMemberCard;
function start(){
  inject();
  if(typeof auth==='undefined' || typeof db==='undefined') return;
  auth.onAuthStateChanged((u)=>{
    if(!u) return;
    let tries=0;
    const iv=setInterval(()=>{
      tries++;
      const ok = typeof currentProfile!=='undefined' && currentProfile && currentUser && currentUser.uid===u.uid
        && currentProfile.kyc && currentProfile.kyc.status==='approved';
      if(ok){
        clearInterval(iv);
        ensureMember().then(()=>{ if(memberJustJoined){ memberJustJoined=false; setTimeout(()=>{ toast('مبروك! نتي عضوة وصالة رقم '+memberNo+' ✦'); setTimeout(openMemberCard,1400); },1500); } });
      } else if(tries>60){ clearInterval(iv); }
    },1000);
  });
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
