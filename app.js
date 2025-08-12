// v6 — adds 'AI Describe' (rule-based generator) atop v5 zoom/brush/refine/OBB
(() => {
  const DPR = Math.max(1, window.devicePixelRatio || 1);
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // UI
  const fileInput = document.getElementById('fileInput');
  const startCam = document.getElementById('startCam');
  const snap = document.getElementById('snap');
  const autoBtn = document.getElementById('autoBtn');
  const tolEl = document.getElementById('tol');

  const lassoBtn = document.getElementById('lasso');
  const editBtn = document.getElementById('editPoly');
  const panBtn = document.getElementById('panMode');
  const fgBrushBtn = document.getElementById('fgBrush');
  const bgBrushBtn = document.getElementById('bgBrush');
  const refineBtn = document.getElementById('refine');
  const clearBtn = document.getElementById('clearLasso');
  const finishBtn = document.getElementById('finishLasso');

  const areaOut = document.getElementById('areaOut');
  const lengthOut = document.getElementById('lengthOut');
  const widthOut = document.getElementById('widthOut');
  const pixOut = document.getElementById('pixOut');

  const patientNameEl = document.getElementById('patientName');
  const mrnEl = document.getElementById('mrn');
  const siteEl = document.getElementById('site');
  const etiologyEl = document.getElementById('etiology');
  const depthEl = document.getElementById('depthMm');
  const undermineEl = document.getElementById('undermine');
  const exudateEl = document.getElementById('exudate');
  const periwoundEl = document.getElementById('periwound');
  const painEl = document.getElementById('pain');
  const woundDescEl = document.getElementById('woundDesc');
  const planEl = document.getElementById('plan');
  const aiDescribeBtn = document.getElementById('aiDescribe');
  const toneSel = document.getElementById('tone');

  // State
  let baseImage = null, baseImageW = 0, baseImageH = 0;
  let scale = 1, tx = 0, ty = 0;
  const MIN_SCALE = 0.25, MAX_SCALE = 6;

  const Mode = { NONE:0, LASSO:1, EDIT:2, PAN:3, FG:4, BG:5 };
  let mode = Mode.NONE;
  let poly = [];
  let draggingIndex = -1;
  let fgStrokes = [], bgStrokes = [];

  function setMode(m){
    mode = m;
    [lassoBtn, editBtn, panBtn, fgBrushBtn, bgBrushBtn].forEach(b => b.classList.remove('active'));
    if (m===Mode.LASSO) lassoBtn.classList.add('active');
    if (m===Mode.EDIT) editBtn.classList.add('active');
    if (m===Mode.PAN) panBtn.classList.add('active');
    if (m===Mode.FG) fgBrushBtn.classList.add('active');
    if (m===Mode.BG) bgBrushBtn.classList.add('active');
  }

  function resizeCanvas() {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * DPR));
    canvas.height = Math.max(1, Math.round(r.height * DPR));
    redraw();
  }
  new ResizeObserver(resizeCanvas).observe(document.querySelector('.canvasWrap'));
  window.addEventListener('orientationchange', () => setTimeout(resizeCanvas, 300));

  // Image load
  fileInput.addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const bmp = await createImageBitmap(f);
    setBaseImage(bmp);
  });
  startCam.addEventListener('click', async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode:'environment' }, audio:false });
      const v = document.createElement('video'); v.srcObject = stream; v.playsInline = true; await v.play();
      const bmp = await createImageBitmap(v);
      setBaseImage(bmp);
      stream.getTracks().forEach(t=>t.stop());
    } catch(e){ alert('Camera error: ' + e.message); }
  });
  snap.addEventListener('click', () => {}); // stub

  function setBaseImage(bmp){
    baseImage = bmp; baseImageW=bmp.width; baseImageH=bmp.height;
    const cw=canvas.width, ch=canvas.height;
    const s = Math.min(cw/baseImageW, ch/baseImageH);
    scale = s; tx = (cw - baseImageW*scale)/2; ty = (ch - baseImageH*scale)/2;
    setMode(Mode.LASSO);
    autoBtn.disabled = false;
    redraw();
  }

  // Interaction
  const activePointers = new Map();
  let lastMid=null, lastDist=0;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (activePointers.size===2){
      setMode(Mode.PAN);
      const pts=[...activePointers.values()];
      lastMid = mid(pts[0],pts[1]); lastDist = dist(pts[0],pts[1]);
    } else {
      const p = toImageCoords(e.clientX*DPR, e.clientY*DPR);
      if (mode===Mode.EDIT) {
        const i = hitVertex(p.x,p.y); draggingIndex = i>=0? i : -1;
      } else if (mode===Mode.LASSO) {
        poly.push(p);
      } else if (mode===Mode.FG) {
        fgStrokes.push([p]);
      } else if (mode===Mode.BG) {
        bgStrokes.push([p]);
      }
      redraw();
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = activePointers.get(e.pointerId); if (!prev) return;
    activePointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if (activePointers.size===2){
      const pts=[...activePointers.values()];
      const m = mid(pts[0],pts[1]); const d = dist(pts[0],pts[1]);
      const dz = d/(lastDist||d); zoomAbout(m.x*DPR, m.y*DPR, dz); panBy((m.x-lastMid.x)*DPR, (m.y-lastMid.y)*DPR);
      lastMid=m; lastDist=d; redraw(); return;
    }
    const p = toImageCoords(e.clientX*DPR, e.clientY*DPR);
    if (mode===Mode.EDIT && draggingIndex>=0){ poly[draggingIndex]=p; updateMetrics(); }
    else if (mode===Mode.FG && fgStrokes.length){ fgStrokes[fgStrokes.length-1].push(p); }
    else if (mode===Mode.BG && bgStrokes.length){ bgStrokes[bgStrokes.length-1].push(p); }
    redraw();
  });
  canvas.addEventListener('pointerup', (e)=>{ activePointers.delete(e.pointerId); draggingIndex=-1; });
  canvas.addEventListener('pointercancel', (e)=>{ activePointers.delete(e.pointerId); draggingIndex=-1; });

  function mid(a,b){ return {x:(a.x+b.x)/2,y:(a.y+b.y)/2}; }
  function dist(a,b){ return Math.hypot(a.x-b.x, a.y-b.y); }
  function panBy(dx,dy){ tx += dx; ty += dy; }
  function zoomAbout(x,y,f){ const pre=screenToImage(x,y); scale = clamp(scale*f, MIN_SCALE, MAX_SCALE); const post=screenToImage(x,y); tx += (post.x-pre.x)*scale; ty += (post.y-pre.y)*scale; }
  function clamp(v,a,b){ return Math.max(a, Math.min(b, v)); }
  function toImageCoords(x, y){ return { x:(x-tx)/scale, y:(y-ty)/scale }; }
  function screenToImage(x,y){ return { x:(x-tx)/scale, y:(y-ty)/scale }; }
  function imageToScreen(x,y){ return { x:x*scale+tx, y:y*scale+ty }; }

  function hitVertex(x,y){
    for (let i=0;i<poly.length;i++){ if (Math.hypot(poly[i].x-x, poly[i].y-y) <= 12) return i; }
    return -1;
  }

  // Buttons
  lassoBtn.addEventListener('click', ()=>setMode(Mode.LASSO));
  editBtn.addEventListener('click', ()=>setMode(Mode.EDIT));
  panBtn.addEventListener('click', ()=>setMode(Mode.PAN));
  fgBrushBtn.addEventListener('click', ()=>setMode(Mode.FG));
  bgBrushBtn.addEventListener('click', ()=>setMode(Mode.BG));
  clearBtn.addEventListener('click', ()=>{ poly=[]; fgStrokes=[]; bgStrokes=[]; redraw(); });
  finishBtn.addEventListener('click', ()=>{ if(poly.length>=3){ setMode(Mode.EDIT); updateMetrics(); redraw(); } });

  // Refine (simple color-model approach from v5)
  refineBtn.addEventListener('click', ()=>{
    if (!baseImage) return;
    const mask = computeSmartMask();
    poly = maskToPolygon(mask);
    setMode(Mode.EDIT);
    updateMetrics();
    redraw();
  });

  function computeSmartMask(){
    const iw=baseImageW, ih=baseImageH;
    const fg = samplePoints(fgStrokes), bg = samplePoints(bgStrokes);
    if (!fg.length || !bg.length){ alert('Mark FG (wound) and BG (skin) before Refine.'); return new Uint8Array(iw*ih); }
    const fgMean = meanRGB(fg), bgMean = meanRGB(bg);
    const off = new OffscreenCanvas(iw, ih); const octx = off.getContext('2d'); octx.drawImage(baseImage,0,0);
    const data = octx.getImageData(0,0,iw,ih).data;
    const tol = (parseInt(tolEl.value,10)||25); const k = tol*tol*3;
    const m = new Uint8Array(iw*ih);
    for (let y=0;y<ih;y++){ for (let x=0;x<iw;x++){ const o=(y*iw+x)*4; const r=data[o],g=data[o+1],b=data[o+2];
      const dFg=(r-fgMean[0])**2+(g-fgMean[1])**2+(b-fgMean[2])**2; const dBg=(r-bgMean[0])**2+(g-bgMean[1])**2+(b-bgMean[2])**2;
      m[y*iw+x] = (dFg<dBg && dFg<k) ? 1:0; } }
    return m;
  }
  function samplePoints(strokes){ const pts=[]; for (const s of strokes){ for (const p of s){ const x=Math.round(clamp(p.x,0,baseImageW-1)), y=Math.round(clamp(p.y,0,baseImageH-1)); pts.push([x,y]); } } return pts; }
  function meanRGB(points){
    const off = new OffscreenCanvas(baseImageW, baseImageH); const octx = off.getContext('2d'); octx.drawImage(baseImage,0,0);
    const img = octx.getImageData(0,0,baseImageW,baseImageH).data;
    let r=0,g=0,b=0; for (const [x,y] of points){ const o=(y*baseImageW+x)*4; r+=img[o]; g+=img[o+1]; b+=img[o+2]; }
    const n=Math.max(1,points.length); return [r/n,g/n,b/n];
  }
  function maskToPolygon(mask){
    const w=baseImageW,h=baseImageH, pts=[];
    for (let y=1;y<h-1;y+=2){ for (let x=1;x<w-1;x+=2){ const i=y*w+x; const v=mask[i];
      if (v!==mask[i-1] || v!==mask[i+1] || v!==mask[i-w] || v!==mask[i+w]) pts.push({x,y}); } }
    if (!pts.length) return [];
    let cx=0,cy=0; for(const p of pts){cx+=p.x;cy+=p.y;} cx/=pts.length; cy/=pts.length;
    pts.sort((a,b)=>Math.atan2(a.y-cy,a.x-cx)-Math.atan2(b.y-cy,b.x-cx));
    return simplify(pts, 1.5);
  }
  function simplify(points, eps){
    if (points.length<3) return points.slice();
    const keep=new Uint8Array(points.length); keep[0]=1; keep[keep.length-1]=1;
    function d2(a,b,p){ const A=points[a],B=points[b],P=points[p]; const dx=B.x-A.x, dy=B.y-A.y; const l2=dx*dx+dy*dy||1; const t=((P.x-A.x)*dx+(P.y-A.y)*dy)/l2; const xx=A.x+dx*t, yy=A.y+dy*t; const dd=(P.x-xx)*(P.x-xx)+(P.y-yy)*(P.y-yy); return dd; }
    function rec(a,b){ let idx=-1,md=0; for(let i=a+1;i<b;i++){ const dd=d2(a,b,i); if(dd>md){md=dd; idx=i;} } if(Math.sqrt(md)>eps && idx>0){ keep[idx]=1; rec(a,idx); rec(idx,b);} }
    rec(0,points.length-1); const out=[]; for(let i=0;i<points.length;i++) if(keep[i]) out.push(points[i]); return out;
  }
  function clamp(v,a,b){ return Math.max(a, Math.min(b, v)); }

  function computeOBB(points){
    if (points.length<3) return null;
    const hull = convexHull(points); if (hull.length<3) return null;
    let best={area:Infinity,rect:null};
    for (let i=0;i<hull.length;i++){ const a=hull[i], b=hull[(i+1)%hull.length]; const ang=Math.atan2(b.y-a.y,b.x-a.x);
      const proj=project(hull,-ang); const w=proj.maxX-proj.minX, h=proj.maxY-proj.minY; const area=w*h;
      if (area<best.area) best={area,rect:{w,h,ang,proj}}; }
    const c=corners(best.rect.proj.minX,best.rect.proj.maxX,best.rect.proj.minY,best.rect.proj.maxY,best.rect.ang);
    return {w:best.rect.w,h:best.rect.h,angle:best.rect.ang,corners:c};
  }
  function convexHull(pts){
    const p=pts.slice().sort((a,b)=>a.x===b.x?a.y-b.y:a.x-b.x); if(p.length<=1) return p;
    const cross=(o,a,b)=>(a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x);
    const l=[]; for(const pt of p){ while(l.length>=2 && cross(l[l.length-2],l[l.length-1],pt)<=0) l.pop(); l.push(pt); }
    const u=[]; for(let i=p.length-1;i>=0;i--){ const pt=p[i]; while(u.length>=2 && cross(u[u.length-2],u[u.length-1],pt)<=0) u.pop(); u.push(pt); }
    u.pop(); l.pop(); return l.concat(u);
  }
  function project(points, ang){ const c=Math.cos(ang), s=Math.sin(ang); let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9;
    for(const p of points){ const x = p.x*c - p.y*s; const y = p.x*s + p.y*c; if(x<minX)minX=x; if(x>maxX)maxX=x; if(y<minY)minY=y; if(y>maxY)maxY=y; }
    return {minX,maxX,minY,maxY};
  }
  function corners(minX,maxX,minY,maxY, ang){ const c=Math.cos(ang), s=Math.sin(ang);
    const pts=[{x:minX,y:minY},{x:maxX,y:minY},{x:maxX,y:maxY},{x:minX,y:maxY}];
    return pts.map(p=>({x:p.x*c + p.y*s, y:-p.x*s + p.y*c}));
  }

  function polygonArea(px){ let a=0; for(let i=0,j=px.length-1;i<px.length;j=i++) a += (px[j].x+px[i].x)*(px[j].y-px[i].y); return Math.abs(a/2); }

  function updateMetrics(){
    if (poly.length<3){ areaOut.textContent='—'; lengthOut.textContent='—'; widthOut.textContent='—'; pixOut.textContent=String(poly.length); return; }
    const A = polygonArea(poly); pixOut.textContent = Math.round(A);
    areaOut.textContent = `${Math.round(A)} px²`; // v6 keeps px; add calibration later if needed
    const obb = computeOBB(poly); if (obb){ lengthOut.textContent=`${Math.round(Math.max(obb.w,obb.h))} px`; widthOut.textContent=`${Math.round(Math.min(obb.w,obb.h))} px`; }
  }

  function redraw(){
    const cw=canvas.width, ch=canvas.height; ctx.clearRect(0,0,cw,ch);
    if (baseImage){
      ctx.save(); ctx.setTransform(scale,0,0,scale,tx,ty);
      ctx.drawImage(baseImage,0,0);
      // FG/BG strokes
      drawStrokes(fgStrokes,'rgba(34,197,94,0.8)'); drawStrokes(bgStrokes,'rgba(239,68,68,0.8)');
      // polygon + OBB
      if (poly.length){
        ctx.lineWidth = 2/DPR; ctx.strokeStyle='rgba(0,255,0,0.95)'; ctx.fillStyle='rgba(0,255,0,0.15)';
        ctx.beginPath(); ctx.moveTo(poly[0].x,poly[0].y); for (let i=1;i<poly.length;i++) ctx.lineTo(poly[i].x,poly[i].y); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle='rgba(34,197,94,1)'; for (const p of poly){ ctx.beginPath(); ctx.arc(p.x,p.y,3,0,Math.PI*2); ctx.fill(); }
        const obb=computeOBB(poly); if (obb){ ctx.strokeStyle='yellow'; ctx.lineWidth=2/DPR; ctx.beginPath(); for (let i=0;i<4;i++){ const a=obb.corners[i], b=obb.corners[(i+1)%4]; ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y);} ctx.stroke(); }
      }
      ctx.restore();
    }
  }

  function drawStrokes(strokes, color){ ctx.strokeStyle=color; ctx.lineWidth=6/DPR; ctx.lineCap='round';
    for(const s of strokes){ if(s.length<2) continue; ctx.beginPath(); ctx.moveTo(s[0].x,s[0].y); for(let i=1;i<s.length;i++) ctx.lineTo(s[i].x,s[i].y); ctx.stroke(); } }

  // --- AI Describe (rule-based, on-device) ---
  aiDescribeBtn.addEventListener('click', () => {
    const text = generateNarrative({
      etiology: etiologyEl.value,
      site: siteEl.value,
      depth: toNum(depthEl.value),
      undermine: undermineEl.value,
      exudate: exudateEl.value,
      periwound: periwoundEl.value,
      pain: toNum(painEl.value),
      areaPx: parseFloat(pixOut.textContent)||0,
      lengthPxText: lengthOut.textContent,
      widthPxText: widthOut.textContent,
      tone: toneSel.value
    });
    woundDescEl.value = text.trim();
  });

  function toNum(v){ const n=parseFloat(v); return isFinite(n)?n:null; }

  function generateNarrative(s){
    const bullets = [];
    if (s.etiology) bullets.push(`${s.etiology}`);
    if (s.site) bullets.push(`${s.site}`);
    // measurements
    const len = s.lengthPxText || '—', wid = s.widthPxText || '—';
    if (s.areaPx>0) bullets.push(`Area approx ${Math.round(s.areaPx)} px²`);
    if (len!=='—' && wid!=='—') bullets.push(`Dimensions ~ ${len} × ${wid}`);
    // depth/undermining
    if (s.depth!=null) bullets.push(`Depth ${s.depth.toFixed(1)} mm`);
    if (s.undermine) bullets.push(`Undermining/tunneling: ${s.undermine}`);
    if (s.exudate) bullets.push(`Exudate: ${s.exudate}`);
    if (s.periwound) bullets.push(`Periwound: ${s.periwound}`);
    if (s.pain!=null) bullets.push(`Pain ${s.pain}/10`);

    const lines = [];
    if (s.tone==='succinct'){
      lines.push(bullets.join(' • '));
    } else {
      // standard/teaching narratives
      const start = `Ulcer consistent with ${s.etiology || 'clinical wound'} at ${s.site || 'stated site'}.`;
      const m = `Contour traced and measured: ${s.areaPx>0?`area ~${Math.round(s.areaPx)} px², `:''}${(len!=='—'&&wid!=='—')?`dimensions ~${len} × ${wid}.`:''}`.trim();
      const d = s.depth!=null ? ` Depth ${s.depth.toFixed(1)} mm${s.undermine?`, undermining/tunneling ${s.undermine}`:''}.` : (s.undermine?` Undermining/tunneling ${s.undermine}.`:'');
      const ex = s.exudate? ` Exudate ${s.exudate.toLowerCase()}.` : '';
      const pw = s.periwound? ` Periwound: ${s.periwound}.` : '';
      const pn = s.pain!=null? ` Pain ${s.pain}/10.` : '';
      lines.push(start + ' ' + m + d + ex + pw + pn);
      if (s.tone==='teaching'){
        lines.push('Edges and base consistent with etiology; reassess perfusion/off‑loading as indicated.');
      }
    }
    return lines.join('\n');
  }

  // init
  resizeCanvas();
})();
