/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Writer — a word processor for NucleoOS, on every edition. Original app "Nwriter" by davslinker (NucleoOs pull
// request #19), ported to the shared web OS: it runs as a Store app WITHOUT an origin, so everything the OS keeps
// for it goes through js/host.js (/nucleo-app.js), documents are .docx files the user picks with the OS sheets,
// and whatever enters the editor passes js/sanitize.js.
(async () => {
"use strict";
const H=window.WriterHost;
await H.ready;
const $=id=>document.getElementById(id),editor=$("editor"),page=$("page"),ovl=$("ovl");
const DEFPAGE={size:/^en/.test(H.lang)?"letter":"a4",orient:"portrait",mt:1,mr:1,mb:1,ml:1,header:"",footer:"",nums:false};
const PAPER=[["letter","Letter (8.5 × 11 in)",8.5,11],["legal","Legal (8.5 × 14 in)",8.5,14],["a0","A0 (841 × 1189 mm)",841/25.4,1189/25.4],["a1","A1 (594 × 841 mm)",594/25.4,841/25.4],["a2","A2 (420 × 594 mm)",420/25.4,594/25.4],["a3","A3 (297 × 420 mm)",297/25.4,420/25.4],["a4","A4 (210 × 297 mm)",210/25.4,297/25.4],["a5","A5 (148 × 210 mm)",148/25.4,210/25.4],["a6","A6 (105 × 148 mm)",105/25.4,148/25.4],["b0","B0 (1000 × 1414 mm)",1000/25.4,1414/25.4],["b1","B1 (707 × 1000 mm)",707/25.4,1000/25.4],["b2","B2 (500 × 707 mm)",500/25.4,707/25.4],["b3","B3 (353 × 500 mm)",353/25.4,500/25.4],["b4","B4 (250 × 353 mm)",250/25.4,353/25.4],["b5","B5 (176 × 250 mm)",176/25.4,250/25.4],["b6","B6 (125 × 176 mm)",125/25.4,176/25.4]],SIZES=Object.fromEntries(PAPER.map(p=>[p[0],[p[2],p[3]]]));

const FONTS={"Office-style":["Calibri","Arial","Helvetica","Georgia","Times New Roman","Verdana","Tahoma","Trebuchet MS","Palatino Linotype","Garamond","Courier New","Comic Sans MS"],"Free / LibreOffice":["Liberation Sans","Liberation Serif","Liberation Mono","Carlito","Caladea","DejaVu Sans","DejaVu Serif","DejaVu Sans Mono"]};
let userFonts=[];
let currentId=H.newId(),dirty=false,saveTimer=null,draftSaved=false,pg={...DEFPAGE},lastRange=null,selObj=null;
let fileHandle=null,fileName="";   // the .docx this document was opened from or last saved to (a handle: "Save" needs no sheet)
// The built-in dictionary is English: in another language the browser's own spell check is the better default.
let S={autosave:true,count:true,spell:/^en/.test(H.lang)?"builtin":"browser",sidebar:true,ruler:true,toolbar:true,zoom:"auto",wsMode:"system",wsColor:"#eef1f5"};
try{Object.assign(S,await H.settings.load())}catch{}
if(typeof S.spell!=="string")S.spell=S.spell?"builtin":"off";delete S.webfonts;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const safeDecode=s=>{try{return decodeURIComponent(s)}catch{return s}};
let docName="Untitled document";
const nameEl={get value(){return docName},set value(v){docName=v||TR("Untitled document");$("docTitle").textContent=docName}};
const TR=(s,v)=>WriterI18n.tr(s,v),TRDOM=r=>WriterI18n.dom(r);
const hexOf=WriterDocx.hexOf;
function rebuildMenus(){$("menubar").innerHTML="";buildMenus()}
function toast(msg,v){const t=$("toast");t.textContent=TR(msg,v);t.classList.add("show");clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove("show"),3200)}
function setStatus(s,v){$("status").textContent=TR(s,v)}
function cleanName(s){return (s||TR("Untitled document")).replace(/[\\/:*?"<>|\u0000-\u001f]/g,"-").trim().slice(0,80)||TR("Untitled document")}
const clean=html=>WriterSanitize.clean(html);

// ---------- dialogs ----------
let dlgReturn=null;
function closeDlg(){if($("dlg").style.display!=="flex")return;$("dlg").style.display="none";try{applyWs()}catch(e){}const r=dlgReturn;dlgReturn=null;if(r&&document.contains(r))try{r.focus()}catch(e){}}
const FOCUSABLE='button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
// Dialogs by keyboard: focus starts in the first field (or the main button), Tab stays inside, Enter in a one-line
// field presses the main button, Esc cancels (the global key handler).
$("dlg").addEventListener("keydown",e=>{if(e.key==="Tab"){const f=[...$("dlg").querySelectorAll(FOCUSABLE)].filter(x=>x.offsetParent!==null);if(!f.length)return;const i=f.indexOf(document.activeElement);
    if(e.shiftKey&&i<=0){e.preventDefault();f[f.length-1].focus()}else if(!e.shiftKey&&i===f.length-1){e.preventDefault();f[0].focus()}}
  else if(e.key==="Enter"&&e.target.tagName==="INPUT"&&!/^(checkbox|radio|color|button)$/.test(e.target.type)){const p=$("dActions").querySelector(".primary");if(p){e.preventDefault();p.click()}}});
function dialog(title,body,btns){$("dTitle").textContent=title;const b=$("dBody");b.innerHTML="";b.appendChild(body);const a=$("dActions");a.innerHTML="";btns.forEach(([label,fn,primary])=>{const x=document.createElement("button");x.textContent=label;if(primary)x.className="primary";x.onclick=()=>{if(fn&&fn()===false)return;closeDlg()};a.appendChild(x)});TRDOM($("dlg"));if($("dlg").style.display!=="flex")dlgReturn=document.activeElement;$("dlg").style.display="flex";$("dlg").querySelector(".modal").setAttribute("aria-label",$("dTitle").textContent);
  setTimeout(()=>{const f=b.querySelector("input:not([type=checkbox]):not([type=color]),select,textarea")||a.querySelector(".primary")||a.lastChild;if(f&&f.focus)f.focus()},0)}
const html2el=h=>{const d=document.createElement("div");d.innerHTML=h;return d};

// ---------- settings & page ----------
const WS_DEF="#eef1f5",WS_DARK="#1a2231",sysDark=()=>document.documentElement.dataset.theme==="dark";
function applyWs(){const c=S.wsMode==="custom"?(/^#[0-9a-f]{6}$/i.test(S.wsColor)?S.wsColor:WS_DEF):S.wsMode==="system"?(sysDark()?WS_DARK:WS_DEF):WS_DEF;
  const w=$("workspace");w.style.background=c;const n=parseInt(c.slice(1),16),lum=((n>>16)&255)*.299+((n>>8)&255)*.587+(n&255)*.114;
  w.querySelector(".ruler").style.color=lum<110?"#9aa6bb":"#8b94a4";return c}
H.onTheme(th=>{applyTheme(th);if(S.wsMode==="system")applyWs()});
function applyTheme(th){if(!th)return;document.documentElement.dataset.theme=th.mode==="light"?"light":"dark";if(/^#[0-9a-f]{3,8}$/i.test(th.accent||""))document.documentElement.style.setProperty("--blue",th.accent)}
applyTheme(H.theme);
function applySettings(){applyWs();editor.spellcheck=S.spell==="browser";$("statusbar").style.display=S.count?"flex":"none";$("autoInd").textContent=TR(S.autosave?"Autosave on":"Autosave off");document.body.classList.toggle("nosb",!S.sidebar);document.querySelector(".ruler").style.display=S.ruler?"":"none";$("toolbar").style.display=S.toolbar?"":"none";document.documentElement.style.setProperty("--tbh",S.toolbar?$("toolbar").offsetHeight+"px":"0px");
  H.settings.save(S).catch(()=>{});scheduleSpell()}
// ---------- zoom and ruler ----------
// The page is drawn at its real size times the zoom (CSS zoom; where a browser has none, the page narrows to the
// window instead). "auto" fits a page wider than the window and is 100% otherwise; "fit" always fits.
const CAN_ZOOM=typeof CSS!=="undefined"&&CSS.supports&&CSS.supports("zoom","2");
const zf=()=>{const w=page.offsetWidth;return w?page.getBoundingClientRect().width/w||1:1};
function fitZoom(){const ws=$("workspace"),avail=ws.clientWidth-(innerWidth<760?16:48);return Math.max(.25,Math.min(2,avail/page.offsetWidth))}
function curZoom(){if(!CAN_ZOOM)return 1;if(S.zoom==="fit")return fitZoom();if(S.zoom==="auto")return Math.min(1,fitZoom());const n=+S.zoom;return n>=.25&&n<=4?n:1}
function applyZoom(){const z=curZoom();page.style.zoom=z===1?"":String(z);document.querySelector(".ruler").style.zoom=page.style.zoom;
  $("zPct").textContent=Math.round(z*100)+"%";drawOvl()}
function setZoom(v){const z=curZoom(),STEPS=[.25,.33,.5,.67,.75,.8,.9,1,1.1,1.25,1.5,1.75,2,2.5,3];
  if(!CAN_ZOOM){toast("Zoom isn't available in this browser");return}
  if(v==="in")S.zoom=String(STEPS.find(s=>s>z+.01)||3);else if(v==="out")S.zoom=String([...STEPS].reverse().find(s=>s<z-.01)||.25);
  else if(v==="fit")S.zoom=S.zoom==="fit"?"auto":"fit";else S.zoom="1";
  applyZoom();H.settings.save(S).catch(()=>{})}
addEventListener("resize",()=>{if(S.zoom==="fit"||S.zoom==="auto")applyZoom()});
$("workspace").addEventListener("wheel",e=>{if(!(e.ctrlKey||e.metaKey))return;e.preventDefault();setZoom(e.deltaY<0?"in":"out")},{passive:false});
$("zOut").onclick=()=>setZoom("out");$("zIn").onclick=()=>setZoom("in");$("zPct").onclick=()=>setZoom(S.zoom==="fit"?"100":"fit");
// Ruler: centimetres, inches where the language is English; 0 at the left margin like a word processor's.
function drawRuler(w){const inch=/^en/.test(H.lang),u=inch?96:96/2.54,r=document.querySelector(".ruler"),ml=pg.ml*96;let h="";
  for(let v=-Math.floor(ml/u);ml+v*u<=w+.5;v++){const x=ml+v*u;if(x>=0)h+=`<span style="left:${x.toFixed(1)}px">${Math.abs(v)}</span>`;if(x+u/2>=0&&x+u/2<w)h+=`<i style="left:${(x+u/2).toFixed(1)}px"></i>`}
  r.innerHTML=h+`<b class="rm" style="left:0;width:${ml}px"></b><b class="rm" style="right:0;width:${pg.mr*96}px"></b>`;r.title=TR(inch?"Ruler (inches)":"Ruler (centimetres)")}
function applyPage(){const [w0,h0]=SIZES[pg.size]||SIZES.letter,land=pg.orient==="landscape",w=land?h0:w0,h=land?w0:h0;
  document.documentElement.style.setProperty("--pw",w*96+"px");drawRuler(w*96);page.style.minHeight=h*96+"px";page.style.padding=`${pg.mt}in ${pg.mr}in ${pg.mb}in ${pg.ml}in`;
  const hd=$("pageHeader"),ft=$("pageFooter");hd.textContent=pg.header;ft.textContent=pg.footer;hd.style.display=pg.header?"block":"none";ft.style.display=pg.footer?"block":"none";
  hd.style.top=Math.max(6,pg.mt*48-10)+"px";ft.style.bottom=Math.max(6,pg.mb*48-10)+"px";hd.style.left=ft.style.left=pg.ml+"in";hd.style.right=ft.style.right=pg.mr+"in";
  $("pageInfo").textContent=(PAPER.find(p=>p[0]===pg.size)||PAPER[0])[1].split(" (")[0]+" · "+TR(land?"Landscape":"Portrait");
  const q=s=>s.replace(/\\/g,"\\\\").replace(/"/g,'\\"').replace(/\s+/g," "),f="font:9pt sans-serif;color:#666;";
  let r=`@page{size:${w}in ${h}in;margin:${pg.mt}in ${pg.mr}in ${pg.mb}in ${pg.ml}in;`;
  if(pg.header)r+=`@top-center{content:"${q(pg.header)}";${f}}`;if(pg.footer)r+=`@bottom-center{content:"${q(pg.footer)}";${f}}`;if(pg.nums)r+=`@bottom-right{content:"${q(TR("Page"))} " counter(page);${f}}`;
  $("printStyle").textContent=r+"}";applyZoom()}
$("pageHeader").onclick=$("pageFooter").onclick=()=>pageDlg();
function pageDlg(){const b=html2el(`<div class="grid2"><label>Paper<select id="pSize">${PAPER.map(p=>`<option value="${p[0]}">${p[1]}</option>`).join("")}</select></label><label>Orientation<select id="pOri"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label></div>
<label>Margin preset<select id="pPre"><option value="">Custom</option><option value="1,1,1,1">Normal (1 in)</option><option value=".5,.5,.5,.5">Narrow (0.5 in)</option><option value=".75,.75,.75,.75">Moderate (0.75 in)</option><option value="1,2,1,2">Wide</option></select></label>
<div class="grid2"><label>Top (in)<input class="txt" id="pT" type="number" step=".05"></label><label>Bottom (in)<input class="txt" id="pB" type="number" step=".05"></label><label>Left (in)<input class="txt" id="pL" type="number" step=".05"></label><label>Right (in)<input class="txt" id="pR" type="number" step=".05"></label></div>
<label>Header text<input class="txt" id="pHead"></label><label>Footer text<input class="txt" id="pFoot"></label>
<label class="chk"><input type="checkbox" id="pNum"><span>Page numbers when printing / saving as PDF<small>Header, footer and page numbers print on every page (Chrome/Edge). They are never mixed into the document text.</small></span></label>`);
  dialog("Page setup",b,[["Cancel"],["Apply",()=>{const n=id=>Math.min(3,Math.max(.25,parseFloat($(id).value)||1));pg={size:$("pSize").value,orient:$("pOri").value,mt:n("pT"),mb:n("pB"),ml:n("pL"),mr:n("pR"),header:$("pHead").value,footer:$("pFoot").value,nums:$("pNum").checked};applyPage();markDirty()},true]]);
  $("pSize").value=pg.size;$("pOri").value=pg.orient;$("pT").value=pg.mt;$("pB").value=pg.mb;$("pL").value=pg.ml;$("pR").value=pg.mr;$("pHead").value=pg.header;$("pFoot").value=pg.footer;$("pNum").checked=pg.nums;
  $("pPre").onchange=e=>{if(!e.target.value)return;const [t,r,bm,l]=e.target.value.split(",");$("pT").value=t;$("pR").value=r;$("pB").value=bm;$("pL").value=l}}
function settingsDlg(){const b=html2el(`<label class="chk"><input type="checkbox" id="sAuto"><span><b>Autosave</b><small>Keeps a draft on the device a moment after you stop typing, so nothing is lost. Save (Ctrl+S) writes the Word file.</small></span></label>
<label class="chk"><input type="checkbox" id="sCount"><span><b>Show word &amp; character count</b><small>Shown only in the status bar. Never saved, exported or printed.</small></span></label>
<label>Background around the page<select id="sWs"><option value="default">Default (light grey)</option><option value="system">Follow the system theme</option><option value="custom">Custom colour</option></select></label>
<div id="sWsRow" style="display:flex;align-items:center;gap:10px;margin:2px 0 10px"><input type="color" id="sWsColor" style="width:48px;height:32px;padding:0;border:1px solid #cfd5df;border-radius:6px;background:none"><span class="muted" id="sWsHex"></span><button type="button" id="sWsReset" style="margin-left:auto">Reset</button></div>
<label>Spell check<select id="sSpell"><option value="builtin">Built-in English dictionary (works offline)</option><option value="browser">Browser spell check</option><option value="off">Off</option></select></label>`);
  dialog("Settings",b,[["Cancel"],["Done",()=>{S.autosave=$("sAuto").checked;S.count=$("sCount").checked;S.spell=$("sSpell").value;S.wsMode=$("sWs").value;S.wsColor=$("sWsColor").value;applySettings();if(dirty)markDirty()},true]]);
  $("sAuto").checked=S.autosave;$("sCount").checked=S.count;$("sSpell").value=S.spell;
  $("sWs").value=S.wsMode;$("sWsColor").value=/^#[0-9a-f]{6}$/i.test(S.wsColor)?S.wsColor:WS_DEF;
  const wsSync=()=>{$("sWsRow").style.display=$("sWs").value==="custom"?"flex":"none";$("sWsHex").textContent=$("sWsColor").value;
    const keep=[S.wsMode,S.wsColor];S.wsMode=$("sWs").value;S.wsColor=$("sWsColor").value;applyWs();S.wsMode=keep[0];S.wsColor=keep[1]};
  $("sWs").onchange=wsSync;$("sWsColor").oninput=wsSync;$("sWsReset").onclick=()=>{$("sWsColor").value=WS_DEF;wsSync()};
  $("sWsRow").style.display=S.wsMode==="custom"?"flex":"none";$("sWsHex").textContent=$("sWsColor").value}

// ---------- documents ----------
// A document lives in two places. Its DRAFT is kept in Writer's own folder on the device a moment after every
// change (autosave), so nothing typed is lost if the page closes; "Recent documents" are these drafts. Its FILE is
// a .docx where the user chose with the OS Save sheet (device storage or this computer); Save writes it again
// through the handle the sheet gave, with no sheet. Word opens it; Writer finds its own exact copy inside.
const UNTITLED="Untitled document";
function snapshot(){return {id:currentId,name:cleanName(nameEl.value),html:editor.innerHTML,page:pg,styles:STY,updated:new Date().toISOString(),format:3}}
function markDirty(){dirty=true;welcomeShown=false;draftSaved=false;updateCount();drawOvl();clearTimeout(saveTimer);if(S.autosave){setStatus("Unsaved changes…");saveTimer=setTimeout(saveDraft,1800)}else setStatus("Unsaved changes · autosave is off (Ctrl+S to save)")}
function updateCount(){const t=editor.innerText.trim(),w=t?t.split(/\s+/).length:0;$("wordcount").textContent=TR("{words} words · {chars} characters",{words:w,chars:t.length});scheduleSpell()}
const timeNow=()=>new Date().toLocaleTimeString(H.lang,{hour:"2-digit",minute:"2-digit"});
async function saveDraft(){clearTimeout(saveTimer);if(draftSaved)return;
  try{await H.drafts.put(snapshot(),{saved:!dirty,file:fileName});draftSaved=true;if(dirty)setStatus("Draft kept on the device · {time}",{time:timeNow()});refreshDocs()}
  catch(e){setStatus(e.code==="full"?"No room for the draft: save the document":"The draft could not be kept: save the document")}}
const isUntitled=()=>new RegExp("^("+UNTITLED+"|"+TR(UNTITLED)+")( \\d+)?$","i").test(nameEl.value);
async function uniqueUntitled(){let max=-1;(await H.drafts.list()).forEach(d=>{const m=new RegExp("^(?:"+UNTITLED+"|"+TR(UNTITLED)+")(?: (\\d+))?$","i").exec(d.name);if(m)max=Math.max(max,m[1]?+m[1]:0)});const base=TR(UNTITLED);return max<0?base:base+" "+(max+1)}
const buildDocx=()=>WriterDocx.writeDocx({editor,page:pg,styles:STY,sizes:SIZES,doc:{name:cleanName(nameEl.value),page:pg,styles:STY}});
let saving=false;
// as: "Save as" (the sheet). Otherwise the file this document came from, if the OS gave a handle for it.
async function saveFile(as){if(saving)return;clearTimeout(saveTimer);
  if(isUntitled())nameEl.value=await uniqueUntitled();
  saving=true;setStatus("Saving…");
  try{const bytes=await buildDocx(),useHandle=!as&&fileHandle;
    const r=await H.files.save(useHandle?fileName:cleanName(nameEl.value)+".docx",bytes,useHandle?fileHandle:null);
    if(!r){setStatus(dirty?"Unsaved changes…":"Ready");return}
    fileHandle=r.handle||null;fileName=r.name||cleanName(nameEl.value)+".docx";nameEl.value=cleanName(fileName.replace(/\.docx$/i,""));
    dirty=false;draftSaved=false;await saveDraft();
    const msg=r.where==="download"?"Downloaded {name}":"Saved as {name}";setStatus(msg,{name:fileName});toast(msg,{name:fileName})}
  catch(e){console.warn("writer: save",e);
    if(e&&e.code==="unsupported"){toast("This NucleoOS cannot save Word files yet: your work is kept as a draft. Update NucleoOS, or use Print to save a PDF.");setStatus("Draft kept on the device · {time}",{time:timeNow()})}
    else toast("Save failed: {error}",{error:(e&&e.message)||e})}
  finally{saving=false}}
const OPEN_TYPES=["docx","odt","rtf","nwriter","md","txt","html","htm","csv","tsv"];
const OPEN_ERR={"not-zip":"This file is not a document Writer can open.","not-doc":"This file is not a document Writer can open.","not-docx":"This is not a Word document (.docx).",encrypted:"This document is password-protected: remove the password in Word first.",corrupt:"This file is damaged and cannot be read.",unsupported:"This file uses a compression this browser cannot read.","too-large":"This document is too large to open here."};
const openMsg=e=>OPEN_ERR[e&&e.code]?TR(OPEN_ERR[e.code]):TR("Couldn't open: {error}",{error:(e&&e.message)||e});
// Before another document replaces this one: its draft is written first, so switching never loses work.
async function leaveDoc(){if(!dirty)return true;if(S.autosave){draftSaved=false;await saveDraft();return draftSaved||confirm(TR("Discard unsaved changes?"))}return confirm(TR("Discard unsaved changes?"))}
async function openFile(){let got;try{got=await H.files.open(OPEN_TYPES)}catch(e){toast(openMsg(e));return}if(!got||!got[0])return;closeDlg();await openBytes(got[0])}
async function openBytes(f){if(!await leaveDoc())return;
  try{const d=await importBuffer(f.name,f.data),docx=/\.docx$/i.test(f.name);
    loadDoc(d);fileHandle=docx&&f.handle?f.handle:null;fileName=docx?f.name:"";dirty=false;draftSaved=false;await saveDraft();
    setStatus(docx?"Opened {name}":"Opened {name} · Save keeps it as a Word document",{name:f.name})}
  catch(e){console.warn("writer: open",e);toast(openMsg(e))}}
const fmtDate=u=>u&&!isNaN(Date.parse(u))?new Date(u).toLocaleString(H.lang,{dateStyle:"medium",timeStyle:"short"}):"";
const recentLine=d=>(d.saved&&d.file?TR("Saved · {file}",{file:d.file}):TR("Draft"))+(fmtDate(d.updated)?" · "+fmtDate(d.updated):"");
async function openRecent(d){if(d.id===currentId)return;if(!await leaveDoc())return;const doc=await H.drafts.get(d.id);if(!doc){toast("This draft is no longer on the device");refreshDocs();return}
  loadDoc(doc);fileName=d.file||"";fileHandle=null;draftSaved=true;setStatus(d.saved?"Opened {name}":"Draft restored",{name:d.file||doc.name})}
async function refreshDocs(){const list=$("doclist"),items=(await H.drafts.list().catch(()=>[])).slice(0,12);list.innerHTML=items.length?"":'<div class="docnone">'+esc(TR("No documents yet."))+"</div>";
  items.forEach(it=>{const el=document.createElement("button");el.className="docitem"+(it.id===currentId?" selected":"");el.innerHTML=esc(it.name)+"<small>"+esc(recentLine(it))+"</small>";el.onclick=()=>openRecent(it).catch(e=>toast(openMsg(e)));list.appendChild(el)})}
async function openDlg(){const box=html2el('<div class="openlist" role="list"></div>'),list=box.firstChild;
  dialog("Open document",box,[["Open a file…",()=>{openFile();return false},true],["Close"]]);
  const items=await H.drafts.list().catch(()=>[]);list.innerHTML=items.length?'<p class="muted">'+esc(TR("Recent documents"))+"</p>":'<p class="muted">'+esc(TR("No documents yet."))+"</p>";
  items.forEach(it=>{const row=document.createElement("div");row.className="openrow";row.setAttribute("role","listitem");
    const go=document.createElement("button");go.className="openmain";go.innerHTML="<b>"+esc(it.name)+"</b><small>"+esc(recentLine(it))+"</small>";go.onclick=()=>{closeDlg();openRecent(it).catch(e=>toast(openMsg(e)))};
    const x=document.createElement("button");x.textContent=TR("Remove");x.title=TR("Remove from recent documents (a saved file is not touched)");
    x.onclick=async()=>{if(!confirm(TR("Remove “{name}” from recent documents? A saved file is not touched.",{name:it.name})))return;await H.drafts.remove(it.id);row.remove();refreshDocs()};
    row.append(go,x);list.appendChild(row)})}
function loadDoc(d){welcomeShown=false;currentId=/^d[0-9a-z]{6,24}$/.test(d.id||"")?d.id:H.newId();fileHandle=null;fileName="";nameEl.value=d.name||TR(UNTITLED);editor.innerHTML=clean(d.html||"")||"<p><br></p>";pg=normPage(d.page);STY=mergeSty(d.styles||S.styleDefaults);applyStyles();buildStyleList();selObj=null;applyPage();dirty=false;saved=true;updateCount();refreshDocs();editor.scrollTop=0}
async function newDoc(){if(!await leaveDoc())return;welcomeShown=false;currentId=H.newId();fileHandle=null;fileName="";nameEl.value=TR(UNTITLED);editor.innerHTML="<p><br></p>";pg={...DEFPAGE};STY=mergeSty(S.styleDefaults);applyStyles();buildStyleList();selObj=null;applyPage();dirty=false;draftSaved=false;setStatus("New document");updateCount();refreshDocs();editor.focus()}
async function removeDoc(){if(!confirm(TR("Remove this document from recent documents? A saved file is not touched.")))return;await H.drafts.remove(currentId);dirty=false;draftSaved=true;await newDoc();toast("Removed from recent documents")}
let saved=false;
// The first page a person sees, in their language. It is not kept as a draft until they change it.
let welcomeShown=false;
function showWelcome(){const p=t=>esc(TR(t));editor.innerHTML="<h1>"+p("Welcome to Writer")+"</h1><p>"+p("Write, format and print documents, also offline. Click a table or an image to move it, resize it and choose how text wraps around it.")+"</p><h2>"+p("Your documents are Word files")+"</h2><p>"+p("Save (Ctrl+S) writes a .docx on the device or on this computer: Word and LibreOffice open it too. While you type, a draft is kept on the device, so nothing is lost.")+"</p><blockquote>"+p("Write once. Keep your documents with you.")+"</blockquote><p><b>"+p("Try it:")+"</b> "+p("File → Page setup changes margins, headers and footers.")+"</p>";welcomeShown=true;dirty=false;draftSaved=true;updateCount()}

// ---------- opening files (.docx .nwriter .md .txt .html) ----------
const decodeText=b=>{const u=new Uint8Array(b);if(u[0]===0xff&&u[1]===0xfe)return new TextDecoder("utf-16le").decode(u);if(u[0]===0xfe&&u[1]===0xff)return new TextDecoder("utf-16be").decode(u);try{return new TextDecoder("utf-8",{fatal:true}).decode(u)}catch{return new TextDecoder("windows-1252").decode(u)}};
// A few Markdown basics: headings, lists, quotes, bold, italic, code, links. Everything is escaped first.
function mdToHtml(md){const inl=t=>esc(t).replace(/\*\*(.+?)\*\*/g,"<b>$1</b>").replace(/(^|[^*])\*(?!\s)(.+?)\*/g,"$1<i>$2</i>").replace(/`(.+?)`/g,"<code>$1</code>").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,'<a href="$2">$1</a>');
  const out=[];let list=null;const end=()=>{if(list){out.push("</"+list+">");list=null}};
  for(const raw of md.replace(/\r/g,"").split("\n")){const l=raw.trimEnd();let m;
    if(!l.trim()){end();continue}
    if((m=/^(#{1,3})\s+(.*)$/.exec(l))){end();out.push("<h"+m[1].length+">"+inl(m[2])+"</h"+m[1].length+">");continue}
    if((m=/^\s*[-*+]\s+(.*)$/.exec(l))||(m=/^\s*\d+[.)]\s+(.*)$/.exec(l))){const t=/^\s*\d/.test(l)?"ol":"ul";if(list!==t){end();out.push("<"+t+">");list=t}out.push("<li>"+inl(m[1])+"</li>");continue}
    if((m=/^>\s?(.*)$/.exec(l))){end();out.push("<blockquote>"+inl(m[1])+"</blockquote>");continue}
    if(/^(-{3,}|\*{3,})$/.test(l.trim())){end();out.push("<hr>");continue}
    end();out.push("<p>"+inl(l)+"</p>")}
  end();return out.join("")}
async function importBuffer(name,buf){const base=safeDecode(name).replace(/\.[^.]+$/,""),ext=((name.match(/\.([^.]+)$/)||[])[1]||"").toLowerCase(),mk=h=>({id:H.newId(),name:base,html:h||"<p><br></p>"});
  if(ext==="nwriter"){const j=JSON.parse(decodeText(buf));return {...j,id:H.newId(),name:base}}
  if(ext==="docx"){const r=await WriterDocx.readDocx(buf);return {id:H.newId(),name:base,html:r.html,page:r.page?{...DEFPAGE,...r.page}:undefined,styles:r.styles}}
  if(ext==="odt"){const r=await WriterFormats.readOdt(buf);return {id:H.newId(),name:base,html:r.html,page:r.page?{...DEFPAGE,...r.page}:undefined}}
  if(ext==="rtf")return mk(WriterFormats.readRtf(new TextDecoder("windows-1252").decode(buf)).html);
  if(ext==="csv"||ext==="tsv")return mk(WriterFormats.readCsv(decodeText(buf),ext==="tsv"?"\t":"").html);
  const text=decodeText(buf);
  if(ext==="txt")return mk("<p>"+esc(text).replace(/\r?\n/g,"</p><p>")+"</p>");
  if(ext==="md")return mk(mdToHtml(text));
  return mk(text)}

// ---------- formatting ----------
function restore(){const s=getSelection(),inEd=s.rangeCount&&editor.contains(s.anchorNode);if(inEd)lastRange=s.getRangeAt(0).cloneRange();if(inEd&&document.activeElement===editor)return;editor.focus();if(lastRange){s.removeAllRanges();s.addRange(lastRange)}}
function exec(cmd,val=null){restore();document.execCommand(cmd,false,val);markDirty();syncUI()}
function syncUI(){document.querySelectorAll("[data-cmd]").forEach(b=>{let on=false;try{on=/^(bold|italic|underline|strikeThrough|justify\w+|insert\w+List)$/.test(b.dataset.cmd)&&document.queryCommandState(b.dataset.cmd)}catch{}b.classList.toggle("active",on)})}
const ICON={justifyLeft:"M2 3h12M2 6.5h7M2 10h12M2 13.5h7",justifyCenter:"M2 3h12M4.5 6.5h7M2 10h12M4.5 13.5h7",justifyRight:"M2 3h12M7 6.5h7M2 10h12M7 13.5h7",justifyFull:"M2 3h12M2 6.5h12M2 10h12M2 13.5h12"};
$("alignGroup").innerHTML=[["justifyLeft","Align left"],["justifyCenter","Center"],["justifyRight","Align right"],["justifyFull","Justify"]].map(([c,t])=>`<button class="tool" data-cmd="${c}" title="${t}"><svg width="16" height="16" viewBox="0 0 16 16"><path d="${ICON[c]}" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg></button>`).join("");
function buildFontList(){const cur=$("font").value,g=Object.entries(FONTS).concat(userFonts.length?[["Your fonts",userFonts]]:[]);$("font").innerHTML=g.map(([n,l])=>`<optgroup label="${esc(TR(n))}">`+l.map(f=>`<option value="${esc(f)}" style="font-family:'${esc(f)}'">${esc(f)}</option>`).join("")+"</optgroup>").join("");if(cur)$("font").value=cur}buildFontList();
$("sizeList").innerHTML=[6,7,8,9,10,11,12,14,16,18,20,22,24,26,28,36,48,72,96,144].map(s=>`<button type="button" data-s="${s}">${s}</button>`).join("");$("size").value=11;
document.querySelectorAll("[data-cmd]").forEach(b=>b.addEventListener("click",()=>exec(b.dataset.cmd)));
$("toolbar").addEventListener("mousedown",e=>{if(e.target.closest("button"))e.preventDefault()});
$("block").onchange=e=>exec("formatBlock",e.target.value);
const fallback=n=>{n=n.replace(/["']/g,"");return /Mono|Courier|Inconsolata/.test(n)?"monospace":/Serif|Georgia|Times|Garamond|Palatino|Lora|Merriweather|Playfair|Caladea/.test(n)?"serif":"sans-serif"};
$("font").onchange=e=>{exec("fontName",e.target.value);editor.querySelectorAll('[style*="font-family"]').forEach(n=>{const f=n.style.fontFamily;if(f&&!f.includes(","))n.style.fontFamily=f+", "+fallback(f)});markDirty()};
let lastSize=11;
function applySize(v){if(!(v>0&&v<=1000)){syncFmt();return}v=Math.round(v*10)/10;lastSize=v;$("size").value=v;restore();const wasCollapsed=!lastRange||lastRange.collapsed;document.execCommand("styleWithCSS",false,false);document.execCommand("fontSize",false,"7");document.execCommand("styleWithCSS",false,true);
  const made=[...editor.querySelectorAll('font[size="7"]')].map(f=>{const s=document.createElement("span");s.style.fontSize=v+"pt";while(f.firstChild)s.appendChild(f.firstChild);f.replaceWith(s);return s});
  if(made.length){const r=document.createRange(),sel=getSelection();if(wasCollapsed){r.selectNodeContents(made[made.length-1]);r.collapse(false)}else{r.setStartBefore(made[0]);r.setEndAfter(made[made.length-1])}sel.removeAllRanges();sel.addRange(r)}markDirty()}
function fixSizeSpans(){const q=editor.querySelectorAll('font[size="7"],span[style*="xxx-large"]');if(!q.length)return;const sel=getSelection();let an=sel.anchorNode,ao=sel.anchorOffset,fn=sel.focusNode,fo=sel.focusOffset;
  q.forEach(f=>{const s=document.createElement("span");s.style.fontSize=lastSize+"pt";while(f.firstChild)s.appendChild(f.firstChild);if(an===f)an=s;if(fn===f)fn=s;f.replaceWith(s)});
  if(an&&fn&&editor.contains(an)&&editor.contains(fn))sel.setBaseAndExtent(an,ao,fn,fo)}
editor.addEventListener("input",fixSizeSpans);
function stepSize(d){applySize(Math.max(1,Math.min(1000,(parseFloat($("size").value)||11)+d)))}
$("size").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();$("sizeList").classList.remove("open");applySize(parseFloat($("size").value))}else if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();stepSize(e.key==="ArrowUp"?1:-1)}else if(e.key==="Escape"){e.stopPropagation();$("sizeList").classList.remove("open");syncFmt();restore()}});
$("size").addEventListener("blur",()=>setTimeout(syncFmt,0));$("size").addEventListener("focus",e=>e.target.select());
$("sizeUp").onclick=()=>stepSize(1);$("sizeDown").onclick=()=>stepSize(-1);
$("sizeDrop").onclick=e=>{e.stopPropagation();$("sizeList").classList.toggle("open")};
$("sizeList").onclick=e=>{const b=e.target.closest("button");if(!b)return;$("sizeList").classList.remove("open");applySize(+b.dataset.s)};
document.addEventListener("click",()=>$("sizeList").classList.remove("open"));
$("fcolor").onchange=e=>{exec("foreColor",e.target.value);$("fcInd").style.borderColor=e.target.value};
$("hcolor").onchange=e=>{exec("hiliteColor",e.target.value);$("hcInd").style.borderColor=e.target.value;$("hcInd").style.background=e.target.value+"44"};

$("clearBtn").onclick=()=>{exec("removeFormat");const q=getSelection();if(q.rangeCount&&q.isCollapsed){["bold","italic","underline","strikeThrough"].forEach(c=>{try{if(document.queryCommandState(c))document.execCommand(c)}catch(e){}});syncUI()}};

// ---------- table picker ----------
$("tpGrid").innerHTML=Array.from({length:80},(_,i)=>`<i data-r="${Math.floor(i/10)+1}" data-c="${i%10+1}"></i>`).join("");
$("tableBtn").onclick=e=>{e.stopPropagation();$("tablePick").classList.toggle("open")};
$("tpGrid").onmouseover=e=>{const t=e.target;if(!t.dataset.r)return;const r=+t.dataset.r,c=+t.dataset.c;$("tpGrid").querySelectorAll("i").forEach(i=>i.classList.toggle("on",+i.dataset.r<=r&&+i.dataset.c<=c));$("tpLabel").textContent=TR("{cols} columns × {rows} rows",{cols:c,rows:r})};
$("tpGrid").onclick=e=>{const t=e.target;if(!t.dataset.r)return;let h='<table id="newtbl" style="width:100%"><tbody>';for(let r=0;r<+t.dataset.r;r++){h+="<tr>";for(let c=0;c<+t.dataset.c;c++)h+="<td><p><br></p></td>";h+="</tr>"}exec("insertHTML",h+"</tbody></table><p><br></p>");const nt=$("newtbl");if(nt){nt.removeAttribute("id");selObj=nt;const c=nt.querySelector("p"),r=document.createRange(),sel=getSelection();r.selectNodeContents(c);r.collapse(true);sel.removeAllRanges();sel.addRange(r);drawOvl()}};
document.addEventListener("click",()=>{$("tablePick").classList.remove("open");closeMenus()});

// ---------- images ----------
$("imageBtn").onclick=()=>$("imageFile").click();
$("imageFile").onchange=e=>{const f=e.target.files[0];e.target.value="";if(f)insertImageFile(f)};
async function insertImageFile(f){if(!/^image\/(png|jpe?g|gif|webp|bmp)$/.test(f.type)){toast("Only PNG, JPEG, GIF and WebP images can be inserted");return}
  const url=await new Promise(ok=>{const r=new FileReader();r.onload=()=>{const im=new Image();im.onload=()=>{const m=1280,big=Math.max(im.width,im.height);if(big<=m||/gif/.test(f.type))return ok(r.result);const k=m/big,c=document.createElement("canvas");c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);c.getContext("2d").drawImage(im,0,0,c.width,c.height);ok(c.toDataURL(f.type==="image/png"?"image/png":"image/jpeg",.85))};im.onerror=()=>ok(r.result);im.src=r.result};r.readAsDataURL(f)});
  exec("insertHTML",'<img src="'+url+'" alt="'+esc(f.name)+'" style="max-width:100%;height:auto">');const im=[...editor.querySelectorAll("img")].find(i=>i.getAttribute("src")===url);if(im){selObj=im;const r=document.createRange(),sel=getSelection();r.selectNode(im);sel.removeAllRanges();sel.addRange(r);drawOvl()}}

// ---------- selected objects: resize, wrap, move ----------
const mk=(cls,css,html)=>{const d=document.createElement("div");d.className=cls;Object.assign(d.style,css||{});if(html)d.innerHTML=html;return d};
function pickObj(s){const r=s.getRangeAt(0);let img=null;if(!r.collapsed&&r.startContainer===r.endContainer&&r.endOffset-r.startOffset===1){const n=r.startContainer.childNodes[r.startOffset];if(n&&n.tagName==="IMG")img=n}
  const el=s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement,nt=img||(el&&el.closest("table"))||null;if(nt!==selObj||nt)selObj=nt;drawOvl()}
document.addEventListener("selectionchange",()=>{const s=getSelection();if(!s.rangeCount||!editor.contains(s.anchorNode))return;lastRange=s.getRangeAt(0).cloneRange();syncUI();syncFmt();pickObj(s)});
editor.addEventListener("click",e=>{if(e.target.tagName==="IMG"){selObj=e.target;drawOvl()}});
$("workspace").addEventListener("mousedown",e=>{if(!page.contains(e.target)&&selObj){selObj=null;drawOvl()}});
editor.addEventListener("input",()=>markDirty())
editor.addEventListener("load",drawOvl,true);addEventListener("resize",drawOvl);
const P={nw:[0,0],ne:[1,0],sw:[0,1],se:[1,1],e:[1,.5],s:[.5,1]};
let borderColor="#222222",barHidden=null;
function curCell(){let n=getSelection().anchorNode;if(!n||!editor.contains(n))n=lastRange&&lastRange.startContainer;const el=n&&(n.nodeType===1?n:n.parentElement);return el&&el.closest("td,th")}
function drawOvl(){ovl.innerHTML="";if(!selObj||!editor.contains(selObj)){selObj=null;barHidden=null;return}
  const z=zf(),pr=page.getBoundingClientRect(),r0=selObj.getBoundingClientRect(),r={left:r0.left,top:r0.top,width:r0.width/z,height:r0.height/z},x=(r.left-pr.left)/z,y=(r.top-pr.top)/z,isImg=selObj.tagName==="IMG";
  ovl.appendChild(mk("selbox",{left:x+"px",top:y+"px",width:r.width+"px",height:r.height+"px"}));
  (isImg?["nw","ne","sw","se"]:["e","s","se"]).forEach(c=>{const h=mk("handle h-"+c,{left:x+r.width*P[c][0]+"px",top:y+r.height*P[c][1]+"px"});h.title=isImg?"Drag to resize":{e:"Table width",s:"Table height",se:"Table size"}[c];h.onpointerdown=e=>startResize(e,c);ovl.appendChild(h)});
  if(!isImg){const g=mk("grip",{left:Math.max(2,x-26)+"px",top:y+"px"},"✥");g.title="Drag to move table";g.onpointerdown=startMove;ovl.appendChild(g);
    const cell=curCell();if(cell&&selObj.contains(cell)){const c0=cell.getBoundingClientRect(),cr={left:c0.left/z,top:c0.top/z,right:c0.right/z,bottom:c0.bottom/z,width:c0.width/z,height:c0.height/z},row=cell.parentElement,pz={left:pr.left/z,top:pr.top/z};
      if(cell.cellIndex<row.cells.length-1){const h=mk("handle cellh h-e",{left:cr.right-pz.left+"px",top:cr.top-pz.top+Math.min(14,cr.height*.3)+"px"});h.title="Column width";h.onpointerdown=e=>startResize(e,"ce");ovl.appendChild(h)}
      {const h=mk("handle cellh h-s",{left:cr.left-pz.left+Math.min(14,cr.width/2)+"px",top:cr.bottom-pz.top+"px"});h.title="Row height (can go very small)";h.onpointerdown=e=>startResize(e,"cs");ovl.appendChild(h)}}}
  if(barHidden===selObj)return;
  const bar=buildBar(isImg);ovl.appendChild(bar);bar.style.left=Math.max(0,Math.min(x,page.clientWidth-bar.offsetWidth))+"px";bar.style.top=(y<bar.offsetHeight+12?y+r.height+8:y-bar.offsetHeight-8)+"px"}
function fitRow(r,h){h=Math.max(4,Math.round(h));[...r.cells].forEach(c=>{c.style.paddingTop=c.style.paddingBottom=c.style.lineHeight=""});r.style.height=h+"px";
  if(r.getBoundingClientRect().height>h+1)[...r.cells].forEach(c=>{c.style.paddingTop=c.style.paddingBottom="0";c.style.lineHeight=h+"px"})}
function startResize(e,c){e.preventDefault();const sn0=snap(),el=selObj,isImg=el.tagName==="IMG",z=zf(),rh=isImg?[]:[...el.rows].map(r=>r.getBoundingClientRect().height/z),cell=c[0]==="c"?curCell():null,sx=e.clientX,sy=e.clientY,r0=el.getBoundingClientRect(),w0=r0.width/z,h0=r0.height/z,eW=editor.clientWidth,c0=cell&&cell.getBoundingClientRect(),cr=c0&&{width:c0.width/z,height:c0.height/z},row=cell&&cell.parentElement,ci=cell&&cell.cellIndex;
  const mv=ev=>{const dx=(ev.clientX-sx)/z,dy=(ev.clientY-sy)/z;
    if(isImg){const w=Math.max(24,w0+dx*(c.includes("w")?-1:1));el.style.width=Math.round(Math.min(w,eW))+"px";el.style.height="auto";el.removeAttribute("width");el.removeAttribute("height")}
    else if(c==="ce"){const w=Math.max(12,Math.round(cr.width+dx));[...el.rows].forEach(r=>{if(r.cells[ci])r.cells[ci].style.width=w+"px"})}
    else if(c==="cs"){fitRow(row,cr.height+dy)}
    else{if(c.includes("e"))el.style.width=Math.round(Math.min(100,Math.max(10,(w0+dx)/eW*100)))+"%";if(c.includes("s")){const f=Math.max(.02,(h0+dy)/h0);[...el.rows].forEach((r,i)=>fitRow(r,rh[i]*f))}}
    drawOvl()};
  const up=()=>{removeEventListener("pointermove",mv);removeEventListener("pointerup",up);commit(sn0);drawOvl();markDirty()};addEventListener("pointermove",mv);addEventListener("pointerup",up)}
function startMove(e){e.preventDefault();const el=selObj,ind=mk("dropind");ovl.appendChild(ind);let tgt=null;
  const mv=ev=>{const pr=page.getBoundingClientRect(),kids=[...editor.children].filter(k=>k!==el);tgt=null;let y=null;for(const k of kids){const r=k.getBoundingClientRect();if(ev.clientY<r.top+r.height/2){tgt=k;y=r.top;break}}
    if(!tgt&&kids.length)y=kids[kids.length-1].getBoundingClientRect().bottom;const z=zf();ind.style.top=((y||0)-pr.top)/z+"px";ind.style.left=(editor.getBoundingClientRect().left-pr.left)/z+"px";ind.style.width=editor.clientWidth+"px"};
  const up=()=>{removeEventListener("pointermove",mv);removeEventListener("pointerup",up);ind.remove();if(tgt)editor.insertBefore(el,tgt);else editor.appendChild(el);if(!el.nextElementSibling){const p=document.createElement("p");p.innerHTML="<br>";editor.appendChild(p)}markDirty()};
  addEventListener("pointermove",mv);addEventListener("pointerup",up);mv(e)}
const BLK="p,li,td,th,h1,h2,h3,blockquote,div";
function layoutOf(el){const s=el.style,T=el.tagName==="TABLE";if(s.float==="left"||s.float==="right")return{w:"wrap",a:s.float};
  if(T||s.display==="block"){const l=s.marginLeft==="auto",r=s.marginRight==="auto";return{w:"own",a:l&&r?"center":l?"right":"left"}}
  const b=el.closest(BLK),t=b&&b!==editor?b.style.textAlign:"";return{w:"inline",a:t==="center"||t==="right"?t:"left"}}
function applyLayout(el,w,a){const st=el.style,T=el.tagName==="TABLE",wide=!st.width||st.width==="100%";st.float="";st.display="";st.margin="";
  if(w==="wrap"){st.float=a;st.margin=a==="left"?"4px 14px 8px 0":"4px 0 8px 14px";if(T&&wide)st.width="50%"}
  else if(w==="own"){st.display=T?"table":"block";st.margin=a==="center"?"10px auto":a==="right"?"10px 0 10px auto":"10px auto 10px 0";if(T&&a!=="left"&&wide)st.width="75%"}
  else{const b=el.closest(BLK);if(b&&b!==editor)b.style.textAlign=a==="left"?"":a}}
function setLayout(w,a){const c=layoutOf(selObj);let W=w||c.w,A=a||c.a;if(W==="wrap"&&A==="center"){if(w)A="left";else W="own"}applyLayout(selObj,W,A)}
function setW(p){const st=selObj.style;st.width=p?p+"%":"";if(selObj.tagName==="IMG")st.height="auto"}
const padOf=()=>{const v=parseFloat(selObj.style.getPropertyValue("--cp"));return isNaN(v)?7:v};
const setPad=v=>selObj.style.setProperty("--cp",v+"px");
const resetRows=()=>[...selObj.rows].forEach(r=>{r.style.height="";[...r.cells].forEach(c=>{c.style.paddingTop=c.style.paddingBottom=c.style.lineHeight=""})});
function setBorder(w){selObj.style.border=w?w+"px solid "+borderColor:""}
// Object edits (tables, images) change the DOM directly, which the browser's undo does not see. Each one is
// replayed as a single insertHTML over the old markup, so Ctrl+Z / Ctrl+Y undo and redo it like typing.
function snap(){if(!selObj)return null;const host=selObj.tagName==="IMG"&&selObj.parentElement!==editor?(selObj.closest(BLK)||selObj):selObj;return{host,before:host.outerHTML}}
function commit(sn){if(!sn||!editor.contains(sn.host))return;const mark=selObj&&sn.host.contains(selObj)?selObj:sn.host;mark.setAttribute("data-nw-s","");
  const cell=curCell(),ci=cell&&mark.contains(cell)?[cell.parentElement.rowIndex,cell.cellIndex]:null,after=sn.host.outerHTML;mark.removeAttribute("data-nw-s");
  if(sn.host.outerHTML===sn.before)return;const t=document.createElement("template");t.innerHTML=sn.before;const old=t.content.firstElementChild;if(!old)return;sn.host.replaceWith(old);
  editor.focus();const sel=getSelection(),r=document.createRange();r.selectNode(old);sel.removeAllRanges();sel.addRange(r);document.execCommand("insertHTML",false,after);
  const nn=editor.querySelector("[data-nw-s]");if(nn){nn.removeAttribute("data-nw-s");if(selObj)selObj=nn;
    if(ci&&nn.tagName==="TABLE"){const c=nn.rows[ci[0]]&&nn.rows[ci[0]].cells[ci[1]];if(c){const rr=document.createRange();rr.selectNodeContents(c);rr.collapse(true);sel.removeAllRanges();sel.addRange(rr);lastRange=rr.cloneRange()}}}}
function delObj(el){editor.focus();const sel=getSelection(),r=document.createRange();r.selectNode(el);sel.removeAllRanges();sel.addRange(r);document.execCommand("delete");selObj=null}
const blank=tag=>{const c=document.createElement(tag);c.innerHTML="<p><br></p>";return c};
function tableOp(op){const tb=selObj;if(op==="del"){delObj(tb);return}const td=curCell();if(!td||!tb.contains(td)){toast("Click inside a cell first");return}const tr=td.parentElement,ci=td.cellIndex;
  if(op==="hdr"){const r0=tb.rows[0],to=[...r0.cells].every(c=>c.tagName==="TH")?"td":"th";[...r0.cells].forEach(c=>{const n=document.createElement(to);for(const a of c.attributes)n.setAttribute(a.name,a.value);n.append(...c.childNodes);c.replaceWith(n)});return}
  if(op==="merge"){const nx=td.nextElementSibling;if(!nx){toast("There is no cell to the right to merge");return}
    if(nx.textContent.trim()||nx.querySelector("img"))td.append(...nx.childNodes);td.colSpan=(td.colSpan||1)+(nx.colSpan||1);nx.remove();return}
  if(op==="split"){if((td.colSpan||1)<2){toast("This cell is not merged");return}td.colSpan-=1;if(td.colSpan===1)td.removeAttribute("colspan");td.after(blank(td.tagName));return}
  if(op==="sortA"||op==="sortD"){const head=[...tb.rows[0].cells].every(c=>c.tagName==="TH")?1:0,rows=[...tb.rows].slice(head);if(rows.some(r=>[...r.cells].some(c=>(c.colSpan||1)>1))){toast("Tables with merged cells cannot be sorted");return}
    const key=r=>(r.cells[ci]?r.cells[ci].textContent:"").trim(),num=v=>{const m=/^-?[\d.,\s]+%?$/.test(v)?parseFloat(v.replace(/[\s%]/g,"").replace(/\.(?=\d{3}(\D|$))/g,"").replace(",",".")):NaN;return m},
      col=new Intl.Collator(H.lang,{numeric:true,sensitivity:"base"}),cmp=(a,b)=>{const x=key(a),y=key(b),nx=num(x),ny=num(y);if(!x&&y)return 1;if(x&&!y)return -1;return !isNaN(nx)&&!isNaN(ny)?nx-ny:col.compare(x,y)};
    rows.sort((a,b)=>op==="sortA"?cmp(a,b):-cmp(a,b));const body=rows[0]&&rows[0].parentElement;rows.forEach(r=>body.appendChild(r));return}
  if(op==="rowA"||op==="rowB"){const n=tr.cloneNode(false);n.style.height="";[...tr.cells].forEach(c=>n.appendChild(blank(c.tagName)));tr.parentElement.insertBefore(n,op==="rowA"?tr:tr.nextSibling)}
  else if(op==="colL"||op==="colR")[...tb.rows].forEach(r=>{const c=r.cells[ci],n=blank(c?c.tagName:"td");r.insertBefore(n,c?(op==="colL"?c:c.nextSibling):null)});
  else if(op==="delRow"){if(tb.rows.length>1)tr.remove();else delObj(tb)}
  else if(op==="delCol"){[...tb.rows].forEach(r=>r.cells[ci]&&r.cells[ci].remove());if(!tb.rows[0]||!tb.rows[0].cells.length)delObj(tb)}}
const SV=b=>`<svg width="26" height="20" viewBox="0 0 24 18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">${b}</svg>`,BOX=(x,y,w,h)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1" fill="#8fb5ff" stroke="none"/>`;
const FR='<path d="M2 2h20M2 16h20"/>',AI={left:SV(FR+BOX(2,5,8,8)),center:SV(FR+BOX(8,5,8,8)),right:SV(FR+BOX(14,5,8,8))};
const WI={inline:SV('<path d="M2 3h20M2 9h4M16 9h6M2 15h20"/>'+BOX(7.5,6,7,6)),own:SV('<path d="M2 1.5h20M2 16.5h20"/>'+BOX(5,4,14,10)),wrap:SV(BOX(2,2,8,9)+'<path d="M13 3h9M13 6.5h9M13 10h9M2 14h20M2 17h14"/>')};
function buildBar(isImg){const bar=mk("objbar"),L=layoutOf(selObj);bar.onmousedown=e=>{if(e.target.tagName!=="INPUT")e.preventDefault()};
  let row=mk("orow");bar.appendChild(row);const nextRow=()=>{row=mk("orow");bar.appendChild(row)};
  const add=(label,title,fn,on)=>{const b=document.createElement("button");b.innerHTML=label;b.title=title;if(on)b.classList.add("on");b.onclick=()=>{const sn=snap();fn();commit(sn);drawOvl();markDirty()};row.appendChild(b)},sep=()=>row.appendChild(mk("sep")),lbl=t=>row.appendChild(mk("lbl",null,t));
  lbl("Align");add(AI.left,"Align left",()=>setLayout(null,"left"),L.a==="left");add(AI.center,"Align center (text can't wrap around a centered object, so this switches to Own line)",()=>setLayout(null,"center"),L.a==="center");add(AI.right,"Align right",()=>setLayout(null,"right"),L.a==="right");sep();
  lbl("Wrap");if(isImg)add(WI.inline,"In line with text",()=>setLayout("inline"),L.w==="inline");add(WI.own,"Own line: no text beside it",()=>setLayout("own"),L.w==="own");add(WI.wrap,"Wrap text around it (uses the alignment: left or right)",()=>setLayout("wrap"),L.w==="wrap");sep();
  [25,50,75,100].forEach(p=>add(p+"%",TR("Width {p}% of the text area",{p}),()=>setW(p)));if(isImg)add("Orig","Original size",()=>{selObj.style.width="";selObj.style.height="auto"});
  nextRow();
  if(isImg){const bw=parseFloat(selObj.style.borderTopWidth)||0;lbl("Border");
    [[0,"None"],[1,"Thin"],[3,"Medium"],[6,"Thick"]].forEach(([w,l])=>add(l,TR("Border: {name}",{name:TR(l)}),()=>setBorder(w),w?bw===w:!bw));
    const ci=document.createElement("input");ci.type="color";ci.title="Border colour";ci.value="#"+(hexOf(selObj.style.borderTopColor)||borderColor.slice(1)).toLowerCase();
    let csn=null;ci.oninput=()=>{if(!csn)csn=snap();borderColor=ci.value;if(bw)selObj.style.borderColor=borderColor};ci.onchange=()=>{borderColor=ci.value;if(!csn)csn=snap();if(!bw)setBorder(3);else selObj.style.borderColor=borderColor;commit(csn);csn=null;drawOvl();markDirty()};row.appendChild(ci)}
  else{[["+Row ↑","rowA","Insert row above"],["+Row ↓","rowB","Insert row below"],["+Col ←","colL","Insert column left"],["+Col →","colR","Insert column right"],["−Row","delRow","Delete row"],["−Col","delCol","Delete column"]].forEach(([l,o,t])=>add(l,t,()=>tableOp(o)));nextRow();
    const cell=curCell(),hdr=[...selObj.rows[0].cells].every(c=>c.tagName==="TH");
    add("⊟","Header row (bold, repeated on every printed page)",()=>tableOp("hdr"),hdr);add("⇥▢","Merge with the cell to the right",()=>tableOp("merge"));add("▢|▢","Split the merged cell",()=>tableOp("split"));
    add("A→Z","Sort by this column, ascending",()=>tableOp("sortA"));add("Z→A","Sort by this column, descending",()=>tableOp("sortD"));
    {const cc=document.createElement("input");cc.type="color";cc.title="Cell colour";cc.value="#"+((cell&&hexOf(cell.style.backgroundColor))||"ffffff").toLowerCase();let sn=null;
      cc.oninput=()=>{const c=curCell();if(!c||!selObj.contains(c))return;if(!sn)sn=snap();c.style.backgroundColor=cc.value};cc.onchange=()=>{const c=curCell();if(c&&selObj.contains(c)){if(!sn)sn=snap();c.style.backgroundColor=cc.value.toLowerCase()==="#ffffff"?"":cc.value;commit(sn)}sn=null;drawOvl();markDirty()};
      row.appendChild(mk("lbl",null,TR("Cell colour")));row.appendChild(cc)}
    nextRow();
    lbl("Cell padding");[[0,"None"],[3,"Tight"],[7,"Normal"],[12,"Roomy"]].forEach(([v,l])=>add(l,TR("Cell padding {n} px",{n:v}),()=>setPad(v),padOf()===v));add("Auto height","Reset all row heights",resetRows)}
  const acts=mk("acts");row.appendChild(acts);
  const act=(label,title,fn)=>{const b=document.createElement("button");b.innerHTML=label;b.title=title;b.onclick=fn;acts.appendChild(b)};
  act('<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v5M9.2 6.5v5"/></svg>',"Delete",()=>{delObj(selObj);drawOvl();markDirty()});
  act("✕","Hide this toolbar (Esc)",()=>{barHidden=selObj;drawOvl()});
  TRDOM(bar);return bar}
// ---------- ANIMA ----------
// The OS assistant works on the selection (or the paragraph under the cursor): the shell asks the model the person
// chose (ai.complete); the text goes to that model and only the answer comes back. Answers are short (about 256
// tokens), so the rewriting commands take about a paragraph and the others a few.
const AI_TASK={fix:"Correct the spelling, grammar and punctuation of the text. Keep its language, meaning, tone and line breaks; change nothing else.",
  clear:"Rewrite the text so it reads more clearly and naturally. Keep its language and meaning.",
  short:"Rewrite the text about half as long, keeping its language and its key points.",
  formal:"Rewrite the text in a more formal, professional tone. Keep its language and meaning.",
  friendly:"Rewrite the text in a warmer, friendlier tone. Keep its language and meaning.",
  sum:"Summarize the text in a few sentences, in the same language as the text.",
  cont:"Continue the text with one or two paragraphs in the same language, tone and style. Reply with the continuation only, not the text itself."};
// How much text one request may carry: an answer of 256 tokens (older OS) rewrites about one paragraph; from core 5
// the shell lets Writer ask for up to 1024, and the prompt may be twice as long.
let AI_LONG={sum:3000,cont:3000,ask:3000},AI_SHORT=1200,AI_BIG=false;
H.core5().then(ok=>{if(!ok)return;AI_BIG=true;AI_LONG={sum:6000,cont:6000,ask:6000};AI_SHORT=3200});
const aiTokens=(kind,text)=>!AI_BIG?256:kind==="sum"?400:kind==="ask"?500:kind==="cont"?700:Math.min(1024,Math.ceil(text.length/2.5)+120);
const AI_LANGS=[["it","Italiano"],["en","English"],["es","Español"],["fr","Français"],["de","Deutsch"],["zh","中文"],["pt","Português"],["nl","Nederlands"],["pl","Polski"],["ro","Română"],["ru","Русский"],["ja","日本語"],["ar","العربية"]];
const AI_ERR={unavailable:"ANIMA is available when Writer runs inside NucleoOS.",unsupported:"This NucleoOS cannot lend ANIMA to apps yet: update it.",
  "no-ai":"ANIMA has no model to answer with: choose one in Settings › ANIMA.",busy:"ANIMA is answering another request: try again in a moment."};
function aiTarget(){restore();const s=getSelection();if(!s.rangeCount||!editor.contains(s.anchorNode))return null;let r=s.getRangeAt(0).cloneRange();
  if(r.collapsed){const n=r.startContainer,b=(n.nodeType===1?n:n.parentElement).closest("p,li,h1,h2,h3,blockquote,td,th");if(!b||!editor.contains(b))return null;r=document.createRange();r.selectNodeContents(b)}
  const text=r.toString().trim();return text?{r,text}:null}
async function animaRun(kind){const tg=aiTarget();if(!tg){toast("Select some text first");return}
  const max=AI_LONG[kind]||AI_SHORT;if(tg.text.length>max){toast(max===AI_SHORT?"Select a shorter passage (about one paragraph) for this":"Select a shorter passage for this");return}
  if(kind==="tr"){const sel=document.createElement("select");sel.className="txt";AI_LANGS.forEach(([c,n])=>{const o=document.createElement("option");o.value=n;o.textContent=n;sel.appendChild(o)});
    sel.value=H.lang.slice(0,2)==="en"?"Italiano":"English";
    const b=html2el("<div><label>"+esc(TR("Translate into"))+"</label></div>");b.firstChild.appendChild(sel);
    dialog(TR("Translate…"),b,[["Cancel"],["Translate",()=>{aiAsk(kind,tg,"Translate the text into "+sel.value+". Keep its line breaks.")},true]]);return}
  if(kind==="ask"){const inp=document.createElement("input");inp.className="txt";inp.placeholder=TR("e.g. Which points are missing?");
    const b=html2el("<div><label>"+esc(TR("Your question about the selected text"))+"</label></div>");b.firstChild.appendChild(inp);
    dialog(TR("Ask ANIMA about the text…"),b,[["Cancel"],["Ask",()=>{const q=inp.value.trim().slice(0,300);if(!q)return false;aiAsk(kind,tg,"Answer this question about the text, briefly, in the language of the question: "+q)},true]]);return}
  aiAsk(kind,tg,AI_TASK[kind])}
async function aiAsk(kind,tg,task){
  const body=document.createElement("div"),out=document.createElement("div"),row=document.createElement("div"),note=document.createElement("p");
  out.className="aiout nw-no-tr";row.className="fprow";note.className="muted aisend";note.textContent=TR("The text is sent to the model you chose for ANIMA.");
  out.textContent=TR("ANIMA is writing…");body.append(out,row,note);panel("ANIMA",body);
  const prompt="You are ANIMA, the writing assistant of a word processor. "+task+(kind==="ask"?"":" Reply with the resulting text only: no preface, no quotes, no comments, no Markdown.")+"\n\nText:\n<<<\n"+tg.text+"\n>>>";
  let ans;try{ans=await H.ai.complete(prompt,aiTokens(kind,tg.text))}catch(e){out.textContent=TR(AI_ERR[e.code]||"ANIMA could not answer: {error}",{error:e.message||e});out.classList.add("aierr");return}
  ans=String(ans).trim().replace(/^```[a-z]*\n?|\n?```$/g,"").replace(/^<<<\n?|\n?>>>$/g,"").trim();out.textContent=ans;
  const btn=(label,fn,primary)=>{const b=document.createElement("button");b.textContent=TR(label);if(primary)b.className="primary";b.onclick=fn;row.appendChild(b)};
  const html=t=>t.split(/\n{2,}/).map(p=>"<p>"+esc(p).replace(/\n/g,"<br>")+"</p>").join("");
  const select=r=>{editor.focus();const s=getSelection();s.removeAllRanges();s.addRange(r)};
  const replace=()=>{select(tg.r);if(/\n/.test(ans))exec("insertHTML",html(ans));else exec("insertText",ans);closePanel()};
  const below=()=>{const end=tg.r.endContainer,b=(end.nodeType===1?end:end.parentElement).closest("p,li,h1,h2,h3,blockquote,td,th,div")||editor.lastElementChild;
    const r=document.createRange();if(b&&b!==editor){r.selectNodeContents(b);r.collapse(false)}else{r.selectNodeContents(editor);r.collapse(false)}select(r);exec("insertHTML",html(ans));closePanel()};
  if(kind==="sum"||kind==="ask"||kind==="cont")btn("Insert below",below,true);else btn("Replace",replace,true);
  if(kind!=="sum"&&kind!=="ask"&&kind!=="cont")btn("Insert below",below);
  btn("Copy",()=>{navigator.clipboard&&navigator.clipboard.writeText(ans).then(()=>toast("Copied"),()=>toast("Copy blocked: select the text and press Ctrl+C"))});
  btn("Try again",()=>aiAsk(kind,tg,task))}
// ---------- menu, export, shortcuts ----------
async function exportTxt(){try{const name=cleanName(nameEl.value)+".txt",r=await H.files.save(name,new TextEncoder().encode(editor.innerText));if(r)toast(r.where==="download"?"Downloaded {name}":"Saved as {name}",{name:r.name||name})}catch(e){toast("Save failed: {error}",{error:(e&&e.message)||e})}}
async function exportMd(){try{const name=cleanName(nameEl.value)+".md",r=await H.files.save(name,new TextEncoder().encode(WriterFormats.toMarkdown(editor)));if(r)toast(r.where==="download"?"Downloaded {name}":"Saved as {name}",{name:r.name||name})}catch(e){toast("Save failed: {error}",{error:(e&&e.message)||e})}}
// ---------- helpers ----------
const replaceRange=(r,t)=>{const s=getSelection();editor.focus();s.removeAllRanges();s.addRange(r);t===""?document.execCommand("delete"):document.execCommand("insertText",false,t);markDirty()};
const matchCase=(o,s)=>o.length>1&&o===o.toUpperCase()?s.toUpperCase():/^[A-Z]/.test(o)?s[0].toUpperCase()+s.slice(1):s;

// ---------- custom fonts (kept with Writer on the device) ----------
const fontName=f=>safeDecode(f).replace(/\.[^.]+$/,"").replace(/[_-]+/g," ").replace(/[^\w\s]/g,"").trim().slice(0,60)||"Font";
async function addFont(name,buf){const ff=new FontFace(name,buf.slice(0));await ff.load();document.fonts.add(ff);if(!userFonts.includes(name)){userFonts.push(name);userFonts.sort();buildFontList()}}
async function loadFonts(){for(const f of await H.fonts.list().catch(()=>[])){try{await addFont(f.name,f.data)}catch{}}}
async function installFont(f){const name=fontName(f.name);try{await addFont(name,f.data)}catch{toast("That doesn't look like a valid font file");return}
  try{toast((await H.fonts.add(name,f.name,f.data))?"Font added":"Font added for this session only")}catch{toast("Font added for this session only")}}
function fontsDlg(){const b=html2el(`<p class="muted">Add .ttf, .otf, .woff or .woff2 files. Writer keeps them on the device and loads them every time it starts.</p><div id="fontList"></div><button id="fontAdd" class="primary">Add font file…</button>`);
  dialog("Manage fonts",b,[["Close",null,true]]);
  fontsDlg.draw=()=>{const l=$("fontList");if(!l)return;l.innerHTML=userFonts.length?"":'<p class="muted">'+esc(TR("No custom fonts yet."))+"</p>";
    userFonts.forEach(f=>{const row=document.createElement("div");row.className="openrow";const s=document.createElement("span");s.style.cssText="font-family:'"+f.replace(/'/g,"")+"';font-size:18px";s.textContent=f+" — The quick brown fox";s.className="nw-no-tr";
      const x=document.createElement("button");x.textContent=TR("Remove");x.onclick=async()=>{await H.fonts.remove(f).catch(()=>{});userFonts=userFonts.filter(u=>u!==f);buildFontList();fontsDlg.draw()};row.append(s,x);l.appendChild(row)})};
  fontsDlg.draw();$("fontAdd").onclick=async()=>{let got;try{got=await H.files.open(["ttf","otf","woff","woff2"])}catch(e){return}if(!got)return;for(const f of got)await installFont(f);fontsDlg.draw()}}

// ---------- spell checker (offline dictionary) ----------
let dict=null,dictLoading=null,userDict=new Set(),ignored=new Set(),spellTimer=null,spPos=null,spCur=null,fpClose=null;
try{userDict=new Set(await H.words.user())}catch{}
const saveUser=()=>H.words.saveUser([...userDict]).catch(()=>toast("The personal dictionary could not be kept"));
const WORD=/[A-Za-z\u00C0-\u024F]+(?:['’][A-Za-z\u00C0-\u024F]+)*/g;
function addWords(txt){txt.split(/\r?\n/).forEach((l,i)=>{l=l.split("/")[0].trim().toLowerCase();if(l&&!(i===0&&/^\d+$/.test(l))&&/^[a-z\u00c0-\u024f]+(?:'[a-z]+)*$/.test(l))dict.add(l)})}
async function loadSdDicts(){for(const t of await H.words.lists().catch(()=>[]))addWords(t)}
// The word list ships as a classic script: a page without an origin cannot fetch() its own files.
function dictText(){return new Promise((ok,no)=>{if(window.WriterDict&&WriterDict.en)return ok(WriterDict.en);const s=document.createElement("script");s.src="vendor/scowl/en-us.js";s.onload=()=>window.WriterDict&&WriterDict.en?ok(WriterDict.en):no(new Error("dictionary missing"));s.onerror=()=>no(new Error("dictionary missing"));document.head.appendChild(s)})}
function loadDict(){return dictLoading||(dictLoading=(async()=>{try{const txt=await dictText(),set=new Set();let prev="";
  for(const ln of txt.split("\n")){const w=prev.slice(0,ln.charCodeAt(0)-48)+ln.slice(1);set.add(w);prev=w}dict=set;["nucleo","nucleoos","microsd","docx","nwriter","webos","wifi"].forEach(w=>set.add(w));await loadSdDicts()}catch(e){dict=null;toast("Spell check unavailable")}return dict})())}
function okWord(w){const l=w.toLowerCase().replace(/’/g,"'");if(l.length<2||dict.has(l)||userDict.has(l)||ignored.has(l)||/^[A-Z]+$/.test(w))return true;
  if(l.endsWith("'s")){const b=l.slice(0,-2);return dict.has(b)||userDict.has(b)}if(l.endsWith("s'")){const b=l.slice(0,-1);return dict.has(b)||userDict.has(b)}return false}
function badRanges(){const out=[],tw=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT);let n;while(n=tw.nextNode()){const t=n.nodeValue;WORD.lastIndex=0;let m;while(m=WORD.exec(t)){if(!okWord(m[0])){const r=document.createRange();r.setStart(n,m.index);r.setEnd(n,m.index+m[0].length);out.push(r)}}}return out}
const hasHL=()=>window.CSS&&CSS.highlights&&typeof Highlight!=="undefined";
function scheduleSpell(){clearTimeout(spellTimer);spellTimer=setTimeout(runSpell,450)}
async function runSpell(){if(!hasHL())return;if(S.spell!=="builtin"){CSS.highlights.delete("misspelled");return}if(!dict)await loadDict();if(!dict)return;CSS.highlights.set("misspelled",new Highlight(...badRanges()))}
function suggest(w){const l=w.toLowerCase().replace(/’/g,"'"),A="abcdefghijklmnopqrstuvwxyz'",known=s=>dict.has(s)||userDict.has(s),
  e1=s=>{const o=new Set();for(let i=0;i<=s.length;i++){const a=s.slice(0,i),b=s.slice(i);if(b)o.add(a+b.slice(1));if(b.length>1)o.add(a+b[1]+b[0]+b.slice(2));for(const c of A){if(b)o.add(a+c+b.slice(1));o.add(a+c+b)}}return o},
  rank=(a,b)=>(b[0]===l[0])-(a[0]===l[0])||Math.abs(a.length-l.length)-Math.abs(b.length-l.length)||a.localeCompare(b),seen=new Set(),first=e1(l),out=[];
  const trs=[];for(let i=0;i<l.length-1;i++)trs.push(l.slice(0,i)+l[i+1]+l[i]+l.slice(i+2));const tr=(a,b)=>(trs.includes(b)-trs.includes(a))||rank(a,b);
  first.forEach(x=>{if(known(x)&&x!==l){out.push(x);seen.add(x)}});out.sort(tr);
  if(out.length<5&&l.length<=12){const second=[];for(const x of first)for(const y of e1(x))if(!seen.has(y)&&known(y)&&y!==l){seen.add(y);second.push(y)}second.sort(tr);out.push(...second)}
  return out.slice(0,6).map(s=>matchCase(w,s))}
function wordAt(x,y){let r;if(document.caretRangeFromPoint)r=document.caretRangeFromPoint(x,y);else if(document.caretPositionFromPoint){const p=document.caretPositionFromPoint(x,y);if(p){r=document.createRange();r.setStart(p.offsetNode,p.offset)}}
  if(!r||r.startContainer.nodeType!==3||!editor.contains(r.startContainer))return null;const t=r.startContainer.nodeValue,i=r.startOffset;WORD.lastIndex=0;let m;
  while(m=WORD.exec(t)){if(i>=m.index&&i<=m.index+m[0].length){const rr=document.createRange();rr.setStart(r.startContainer,m.index);rr.setEnd(r.startContainer,m.index+m[0].length);return{word:m[0],range:rr}}}return null}
const cm=document.createElement("div");cm.className="cmenu";document.body.appendChild(cm);const hideCm=()=>{cm.style.display="none"};
addEventListener("click",hideCm);addEventListener("scroll",hideCm,true);
function addUser(w){userDict.add(w.toLowerCase());saveUser();runSpell()}
editor.addEventListener("contextmenu",e=>{if(S.spell!=="builtin"||!dict)return;const hit=wordAt(e.clientX,e.clientY);if(!hit||okWord(hit.word))return;e.preventDefault();cm.innerHTML="";
  const add=(t,fn,cls)=>{const b=document.createElement("button");b.textContent=t;if(cls)b.className=cls;b.onclick=()=>{hideCm();fn()};cm.appendChild(b)},sug=suggest(hit.word);
  sug.length?sug.forEach(s=>add(s,()=>replaceRange(hit.range,s),"sug")):add("(no suggestions)",()=>{},"dis");cm.appendChild(document.createElement("hr"));
  add("Ignore all",()=>{ignored.add(hit.word.toLowerCase());runSpell()});add("Add to dictionary",()=>addUser(hit.word));
  TRDOM(cm);cm.style.display="block";cm.style.left=Math.min(e.clientX,innerWidth-200)+"px";cm.style.top=Math.min(e.clientY,innerHeight-240)+"px"});
// floating panel shared by spell check and find
function panel(title,body,onclose){$("fpTitle").textContent=TR(title);TRDOM(body);const b=$("fpBody");b.innerHTML="";b.appendChild(body);$("fpanel").style.display="block";fpClose=onclose||null}
function closePanel(){$("fpanel").style.display="none";clearFound();if(fpClose)fpClose();fpClose=null}$("fpClose").onclick=closePanel;
async function spellDlg(){await loadDict();if(!dict)return;spPos=document.createRange();spPos.setStart(editor,0);spPos.collapse(true);
  panel("Check spelling",html2el('<div id="spWord" class="spword"></div><div id="spCtx" class="muted"></div><select id="spSug" size="5" class="txt"></select><div class="fprow"><button id="spIgn">Ignore</button><button id="spIgnAll">Ignore all</button><button id="spAdd">Add to dictionary</button></div><div class="fprow"><button id="spChg" class="primary">Change</button><button id="spChgAll">Change all</button></div>'));
  $("spIgn").onclick=spNext;$("spIgnAll").onclick=()=>{ignored.add(spCur.toString().toLowerCase());runSpell();spNext()};$("spAdd").onclick=()=>{addUser(spCur.toString());spNext()};
  const after=()=>{const s=getSelection();spPos=s.getRangeAt(0).cloneRange();spPos.collapse(false);spNext()};
  $("spChg").onclick=()=>{const v=$("spSug").value;if(!v||!spCur)return;replaceRange(spCur,v);after()};
  $("spChgAll").onclick=()=>{const v=$("spSug").value,w=spCur&&spCur.toString().toLowerCase();if(!v||!w)return;badRanges().filter(r=>r.toString().toLowerCase()===w).reverse().forEach(r=>replaceRange(r,matchCase(r.toString(),v)));after()};
  spNext()}
function spNext(){const r=badRanges().find(x=>spPos.comparePoint(x.startContainer,x.startOffset)>=0);
  if(!r){$("fpBody").innerHTML='<p class="muted">'+esc(TR("✓ Spell check complete."))+"</p>";return}
  spCur=r;const w=r.toString(),t=r.startContainer.nodeValue;$("spWord").textContent=w;$("spCtx").textContent="…"+t.slice(Math.max(0,r.startOffset-30),r.endOffset+30).trim()+"…";
  const sug=suggest(w);$("spSug").innerHTML=sug.map(s=>`<option>${esc(s)}</option>`).join("");if(sug.length)$("spSug").selectedIndex=0;
  const s=getSelection();s.removeAllRanges();s.addRange(r);r.startContainer.parentElement.scrollIntoView({block:"center"});spPos=document.createRange();spPos.setStart(r.endContainer,r.endOffset);spPos.collapse(true)}
function pdictDlg(){const b=html2el('<p class="muted">One word per line. These words are never marked as misspelled.</p><textarea class="txt" id="pdText" rows="9"></textarea><button id="pdImp">Import word list file…</button>'+(H.hasAppFolder?'<label class="chk"><input type="checkbox" id="pdList"><span>Keep imported files as separate word lists<small>Useful for a whole dictionary (Hunspell .dic or one word per line): it loads with the built-in one.</small></span></label>':""));
  let imported=[];
  dialog("Personal dictionary",b,[["Cancel"],["Save",()=>{const list=$("pdList")&&$("pdList").checked;const own=$("pdText").value.split(/\r?\n/).map(w=>w.trim().toLowerCase()).filter(Boolean);userDict=new Set(own);saveUser();
    if(list&&imported.length){Promise.all(imported.map(t=>H.words.addList(t))).then(()=>{dictLoading=null;dict=null;runSpell()})}runSpell()},true]]);
  $("pdText").value=[...userDict].sort().join("\n");
  $("pdImp").onclick=async()=>{let got;try{got=await H.files.open(["txt","dic"])}catch(e){return}if(!got||!got[0])return;const text=decodeText(got[0].data),w=text.split(/\r?\n/).map(l=>l.split("/")[0].trim()).filter(l=>l&&!/^\d+$/.test(l));
    if($("pdList")&&$("pdList").checked){imported.push(text);toast("{count} words ready: press Save",{count:w.length});return}
    const ta=$("pdText");if(ta)ta.value=(ta.value+"\n"+w.join("\n")).trim();toast("{count} words added: press Save",{count:w.length})}}

// ---------- find & replace ----------
let found=[],findIdx=-1;
function clearFound(){if(hasHL()){CSS.highlights.delete("found");CSS.highlights.delete("foundcur")}found=[];findIdx=-1}
function findAll(q,cs){const res=[];if(!q)return res;const nd=cs?q:q.toLowerCase(),tw=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT);let n;while(n=tw.nextNode()){const t=cs?n.nodeValue:n.nodeValue.toLowerCase();let i=0;while((i=t.indexOf(nd,i))>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+q.length);res.push(r);i+=q.length}}return res}
function paintFind(){if(!hasHL())return;found.length?CSS.highlights.set("found",new Highlight(...found)):CSS.highlights.delete("found");found[findIdx]?CSS.highlights.set("foundcur",new Highlight(found[findIdx])):CSS.highlights.delete("foundcur")}
function refreshFind(){found=findAll($("fFind").value,$("fCase").checked);findIdx=-1;paintFind();$("fCount").textContent=TR("{count} matches",{count:found.length})}
function stepFind(d){if(!found.length)refreshFind();if(!found.length)return;
  if(findIdx<0){let i=lastRange?found.findIndex(r=>lastRange.comparePoint(r.startContainer,r.startOffset)>=0):0;if(i<0)i=0;findIdx=d>0?i:(i-1+found.length)%found.length}else findIdx=(findIdx+d+found.length)%found.length;
  const r=found[findIdx];r.startContainer.parentElement.scrollIntoView({block:"center"});paintFind();$("fCount").textContent=TR("{i} of {n}",{i:findIdx+1,n:found.length})}
function findDlg(){const sel=getSelection().toString();
  panel("Find & replace",html2el('<input class="txt" id="fFind" placeholder="Find"><input class="txt" id="fRep" placeholder="Replace with"><label class="chk"><input type="checkbox" id="fCase"><span>Match case</span></label><div class="fprow"><button id="fPrev">\u25c0 Prev</button><button id="fNext" class="primary">Next \u25b6</button><span id="fCount" class="muted"></span></div><div class="fprow"><button id="fRepl">Replace</button><button id="fAll">Replace all</button></div>'));
  if(sel&&sel.length<80&&!/\n/.test(sel))$("fFind").value=sel;
  $("fFind").oninput=$("fCase").onchange=refreshFind;$("fFind").onkeydown=e=>{if(e.key==="Enter")stepFind(e.shiftKey?-1:1)};$("fNext").onclick=()=>stepFind(1);$("fPrev").onclick=()=>stepFind(-1);
  $("fRepl").onclick=()=>{if(findIdx<0)stepFind(1);const r=found[findIdx];if(!r)return;const i=findIdx;replaceRange(r,$("fRep").value);refreshFind();findIdx=i-1;if(found.length)stepFind(1)};
  $("fAll").onclick=()=>{refreshFind();const n=found.length;[...found].reverse().forEach(r=>replaceRange(r,$("fRep").value));refreshFind();toast("{count} replaced",{count:n})};
  $("fFind").focus();if($("fFind").value)refreshFind()}

// ---------- edit helpers & small tools ----------
// Files the OS handed over (an entry of its clipboard, a drop from File Commander): images go into the text at the
// cursor, a document opens (with its handle, so Save writes it back). Anything else is named and left alone.
const IMG_EXT=/\.(png|jpe?g|gif|webp)$/i,IMG_MIME={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp"};
async function takeFiles(list){const imgs=list.filter(f=>IMG_EXT.test(f.name)),docs=list.filter(f=>!IMG_EXT.test(f.name)&&OPEN_TYPES.includes((f.name.split(".").pop()||"").toLowerCase()));
  for(const f of imgs){const ext=f.name.split(".").pop().toLowerCase();restore();insertImageFile(new File([f.data],f.name,{type:f.mime||IMG_MIME[ext]}))}
  if(docs[0])await openBytes(docs[0]);
  if(!imgs.length&&!docs.length)toast("Writer cannot use this file: it takes documents and images")}
async function osPaste(){let c;try{c=await H.clipboard.pick([...OPEN_TYPES,"png","jpg","jpeg","gif","webp"])}
  catch(e){toast(e.code==="unsupported"?"This NucleoOS has no clipboard for apps yet: update it.":"The clipboard entry could not be read");return}
  if(!c)return;
  if(c.kind==="text"){restore();if(/\n/.test(c.text))exec("insertHTML",c.text.split(/\r?\n/).map(l=>"<p>"+(esc(l)||"<br>")+"</p>").join(""));else exec("insertText",c.text);return}
  await takeFiles(c.files||[])}
H.files.onDrop([...OPEN_TYPES,"png","jpg","jpeg","gif","webp"],fl=>{takeFiles(fl)});
async function pasteIt(plain){try{if(!plain&&navigator.clipboard.read){for(const it of await navigator.clipboard.read())if(it.types.includes("text/html")){exec("insertHTML",clean(await(await it.getType("text/html")).text()));return}}exec("insertText",await navigator.clipboard.readText())}catch{toast("Your browser blocks menu paste — use Ctrl+V")}}
function lineSpace(v){restore();const s=getSelection();if(!s.rangeCount)return;const r=s.getRangeAt(0),bl=[...editor.querySelectorAll("p,h1,h2,h3,li,blockquote,div:not(.pb)")].filter(e=>r.intersectsNode(e)&&!e.querySelector("p,h1,h2,h3,li,blockquote,div"));bl.forEach(e=>e.style.lineHeight=v);if(!bl.length)toast("Click in a paragraph first");markDirty()}
function changeCase(m){restore();const t=getSelection().toString();if(!t){toast("Select some text first");return}document.execCommand("insertText",false,{up:s=>s.toUpperCase(),low:s=>s.toLowerCase(),cap:s=>s.toLowerCase().replace(/(^|\s)\S/g,c=>c.toUpperCase())}[m](t));markDirty()}
function wcDlg(){const t=editor.innerText,words=(t.trim().match(/\S+/g)||[]).length,rows=[["Words",words],["Characters (with spaces)",t.replace(/\n/g,"").length],["Characters (no spaces)",t.replace(/\s/g,"").length],["Sentences",(t.match(/[^.!?]+[.!?]+/g)||[]).length],["Paragraphs",[...editor.children].filter(e=>e.textContent.trim()).length],["Reading time",TR("{n} min",{n:Math.max(1,Math.round(words/230))})]];
  dialog("Word count",html2el('<table class="wc">'+rows.map(([a,b])=>`<tr><td>${a}</td><td><b>${b}</b></td></tr>`).join("")+"</table>"),[["Close",null,true]])}
function charsDlg(){const b=html2el('<div class="chargrid">'+String.fromCodePoint(0xa9,0xae,0x2122,0xa7,0xb6,0x2020,0x2021,0x2022,0x2026,0x2013,0x2014,0xb0,0xb1,0xd7,0xf7,0x2260,0x2248,0x2264,0x2265,0x20ac,0xa3,0xa5,0xa2,0x2190,0x2192,0x2191,0x2193,0x2194,0x2713,0x2717,0x2605,0x2606,0xbd,0xbc,0xbe,0xb2,0xb3,0xb5,0x3c0,0x3a9,0x394,0x221e,0x221a,0x2211).split("").map(c=>`<button>${c}</button>`).join("")+"</div>");b.onclick=e=>{if(e.target.tagName==="BUTTON")exec("insertText",e.target.textContent)};dialog("Special characters",b,[["Close",null,true]])}
function renameDlg(){dialog("Rename document",html2el('<input class="txt" id="rnName">'),[["Cancel"],["Rename",()=>{nameEl.value=cleanName($("rnName").value);markDirty()},true]]);const i=$("rnName");i.value=nameEl.value;i.focus();i.select();i.onkeydown=e=>{if(e.key==="Enter")$("dActions").lastChild.click()}}
function keysDlg(){const k=[["Save / Save as","Ctrl+S / Ctrl+Shift+S"],["Open","Ctrl+O"],["Find & replace","Ctrl+F"],["Insert / edit link","Ctrl+K"],["Follow a link","Ctrl+click"],["Print","Ctrl+P"],["Menus","F10 / Alt, arrows, Enter"],["Bold / Italic / Underline","Ctrl+B / I / U"],["Undo / Redo","Ctrl+Z / Ctrl+Y"],["Cut / Copy / Paste","Ctrl+X / C / V"],["Paste as plain text","Ctrl+Shift+V"],["Select all","Ctrl+A"],
  ["Align left / center / right / justify","Ctrl+L / E / R / J"],["Subscript / Superscript","Ctrl+= / Ctrl+Shift++"],["Font size smaller / larger","Ctrl+[ / Ctrl+]"],
  ["Normal / Title / Heading 1 / Heading 2","Ctrl+Shift+0 / 1 / 2 / 3"],["Line spacing 1 / 1.5 / 2","Ctrl+1 / 5 / 2"],["Bulleted list","Ctrl+Shift+L"],["Indent / Outdent","Ctrl+M / Ctrl+Shift+M"],
  ["Page break","Ctrl+Enter"],["Next / previous table cell","Tab / Shift+Tab"],["Zoom","Ctrl+wheel, Ctrl+0"],["Close dialog or menu","Esc"]];dialog("Keyboard shortcuts",html2el('<table class="wc">'+k.map(([a,b])=>`<tr><td>${a}</td><td><b>${b}</b></td></tr>`).join("")+"</table>"),[["Close",null,true]])}
const aboutDlg=()=>dialog("Writer",html2el("<p><b>Writer 1.0</b></p><p class='muted'>"+esc(TR("A word processor that works offline: documents are Word files (.docx) on the device or on this computer, and a draft keeps every change."))+"</p><p class='muted'>"+esc(TR("Created by davslinker as Nwriter, for NucleoOS."))+"</p><p class='muted'>"+esc(TR("Spell-check word list: SCOWL / Hunspell en_US (Kevin Atkinson and contributors)."))+"</p>"),[["Close",null,true]]);

// ---------- styles (customizable) ----------
const STYKEYS=[["P","Normal","P"],["H1","Title","H1"],["H2","Heading 1","H2"],["H3","Heading 2","H3"],["Q","Quote","BLOCKQUOTE"]];
const STY0={P:{font:"Calibri",size:11,bold:0,italic:0,color:"#222222",before:0,after:9,lh:1.45},H1:{font:"",size:26,bold:1,italic:0,color:"#222222",before:0,after:12,lh:0},H2:{font:"",size:19,bold:1,italic:0,color:"#222222",before:15,after:7.5,lh:0},H3:{font:"",size:15,bold:1,italic:0,color:"#222222",before:12,after:6,lh:0},Q:{font:"",size:11,bold:0,italic:0,color:"#4b5565",before:9,after:9,lh:0}};
const cloneSty=o=>JSON.parse(JSON.stringify(o)),mergeSty=o=>{const r=cloneSty(STY0);for(const k in r)Object.assign(r[k],normSty((o&&o[k])||{},r[k]));return r};
// Styles and page setup come from files too (a .docx's embedded copy, a draft): each value is checked before it
// reaches a style sheet, so a crafted file can only set a number, a colour or a font name.
const NUM=(v,lo,hi,d)=>{const n=+v;return Number.isFinite(n)&&n>=lo&&n<=hi?n:d};
function normSty(o,d){return{font:typeof o.font==="string"&&/^[\w .,'-]{0,60}$/.test(o.font)?o.font:d.font,size:NUM(o.size,1,400,d.size),
  bold:o.bold?1:0,italic:o.italic?1:0,color:typeof o.color==="string"&&/^#[0-9a-fA-F]{6}$/.test(o.color)?o.color:d.color,
  before:NUM(o.before,0,200,d.before),after:NUM(o.after,0,200,d.after),lh:NUM(o.lh,0,5,d.lh)}}
function normPage(o){const d=DEFPAGE,t=(v)=>typeof v==="string"?v.slice(0,200):"";o=o||{};return{size:Object.prototype.hasOwnProperty.call(SIZES,o.size)?o.size:d.size,
  orient:o.orient==="landscape"?"landscape":"portrait",mt:NUM(o.mt,0,10,d.mt),mr:NUM(o.mr,0,10,d.mr),mb:NUM(o.mb,0,10,d.mb),ml:NUM(o.ml,0,10,d.ml),
  header:t(o.header),footer:t(o.footer),nums:!!o.nums}}
let STY=mergeSty(S.styleDefaults);
const stack=n=>"'"+n+"',"+(n==="Calibri"?"Carlito,Arial,":"")+fallback(n);
function stySheet(){const wt=o=>`font-weight:${o.bold?700:400};font-style:${o.italic?"italic":"normal"};color:${o.color};`,P=STY.P;
  let t=`.editor{font-family:${stack(P.font)};font-size:${P.size}pt;${wt(P)}line-height:${P.lh||1.45}}.editor p{margin:${P.before}pt 0 ${P.after}pt}`;
  [["h1","H1"],["h2","H2"],["h3","H3"],["blockquote","Q"]].forEach(([tag,k])=>{const o=STY[k];t+=`.editor ${tag}{${o.font?`font-family:${stack(o.font)};`:""}font-size:${o.size}pt;${wt(o)}margin:${o.before}pt 0 ${o.after}pt;${o.lh?`line-height:${o.lh};`:""}}`});return t}
function applyStyles(){let s=$("userStyles");if(!s){s=document.createElement("style");s.id="userStyles";document.head.appendChild(s)}s.textContent=stySheet();drawOvl()}
const pv=o=>`font-family:${stack(o.font||STY.P.font)};font-size:${Math.max(12,Math.min(22,Math.round(13+(o.size-11)*.5)))}px;font-weight:${o.bold?700:400};font-style:${o.italic?"italic":"normal"};color:${o.color}`;
function buildStyleList(){const sel=$("block"),cur=sel.value||"P";sel.innerHTML=STYKEYS.map(([k,n,tag])=>`<option value="${tag}" style="${pv(STY[k])}">${esc(TR(n))}</option>`).join("");sel.value=cur;
  document.querySelectorAll(".menu [data-code^='blk:']").forEach(b=>{const k=STYKEYS.find(s=>"blk:"+s[2]===b.dataset.code);if(k)b.querySelector(".lbl").style.cssText=pv(STY[k[0]])})}
function syncFmt(){const s=getSelection();if(!s.rangeCount||!editor.contains(s.anchorNode))return;const el=s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement;if(!el)return;
  const bl=el.closest("h1,h2,h3,blockquote,p"),t=bl?bl.tagName:"P";if($("block").value!==t&&[...$("block").options].some(o=>o.value===t))$("block").value=t;
  if(document.activeElement!==$("size"))$("size").value=Math.round(parseFloat(getComputedStyle(el).fontSize)*.75*2)/2}
function stylesDlg(){const d=cloneSty(STY);let cur="H1";const fonts=[...Object.values(FONTS).flat(),...userFonts];
  const b=html2el(`<label>Style<select id="stSel">${STYKEYS.map(([k,n])=>`<option value="${k}">${n}</option>`).join("")}</select></label>
<div class="grid2"><label>Font<select id="stFont"></select></label><label>Size (pt)<input class="txt" id="stSize" type="number" min="1" max="300" step=".5"></label></div>
<div class="grid2"><label>Space before (pt)<input class="txt" id="stBef" type="number" min="0" step=".5"></label><label>Space after (pt)<input class="txt" id="stAft" type="number" min="0" step=".5"></label></div>
<div class="grid2"><label>Line spacing (0 = inherit)<input class="txt" id="stLh" type="number" min="0" step=".05"></label><label>Colour<input id="stCol" type="color" class="txt" style="height:38px;padding:2px"></label></div>
<div class="fprow"><label class="chk"><input type="checkbox" id="stB"><span>Bold</span></label><label class="chk"><input type="checkbox" id="stI"><span>Italic</span></label></div>
<div id="stPrev" class="stprev">The quick brown fox jumps over the lazy dog</div>
<label class="chk"><input type="checkbox" id="stDef"><span>Also use these styles for new documents</span></label><button id="stReset">Reset all styles to defaults</button>`);
  const prev=()=>{const o=d[cur];$("stPrev").style.cssText=`font-family:${stack(o.font||d.P.font)};font-size:${Math.min(o.size,48)}pt;font-weight:${o.bold?700:400};font-style:${o.italic?"italic":"normal"};color:${o.color};line-height:${o.lh||1.2}`};
  const load=()=>{const o=d[cur];$("stFont").innerHTML=(cur==="P"?"":'<option value="">Same as Normal</option>')+[...new Set([...fonts,o.font].filter(Boolean))].map(f=>`<option value="${esc(f)}">${esc(f)}</option>`).join("");$("stFont").value=o.font;$("stSize").value=o.size;$("stBef").value=o.before;$("stAft").value=o.after;$("stLh").value=o.lh;$("stCol").value=o.color;$("stB").checked=!!o.bold;$("stI").checked=!!o.italic;prev()};
  const read=()=>{const o=d[cur],n=id=>{const v=parseFloat($(id).value);return isFinite(v)?v:null};o.font=$("stFont").value;const sz=n("stSize");if(sz>0)o.size=sz;const bf=n("stBef");if(bf!==null)o.before=Math.max(0,bf);const af=n("stAft");if(af!==null)o.after=Math.max(0,af);const lh=n("stLh");if(lh!==null)o.lh=Math.max(0,lh);o.color=$("stCol").value;o.bold=$("stB").checked?1:0;o.italic=$("stI").checked?1:0;prev()};
  dialog("Customize styles",b,[["Cancel"],["Apply",()=>{STY=d;if($("stDef").checked)S.styleDefaults=cloneSty(d);applyStyles();buildStyleList();applySettings();markDirty()},true]]);
  $("stSel").value=cur;$("stSel").onchange=e=>{cur=e.target.value;load()};["stFont","stSize","stBef","stAft","stLh","stCol","stB","stI"].forEach(id=>$(id).addEventListener("input",read));$("stReset").onclick=()=>{Object.assign(d,cloneSty(STY0));load()};load()}

// ---------- keep the selection visible while using toolbar controls ----------
function keepSel(){syncLast();if(!hasHL()||!lastRange||lastRange.collapsed)return;CSS.highlights.set("keepsel",new Highlight(lastRange.cloneRange()))}
function dropSel(){if(hasHL())CSS.highlights.delete("keepsel")}
editor.addEventListener("blur",keepSel);editor.addEventListener("focus",dropSel);

// ---------- links, bookmarks and table of contents ----------
const slug=s=>s.toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,40);
const idTaken=id=>!!editor.querySelector("#"+CSS.escape(id));
function ensureId(el){if(!el.id){let id;do{id="h-"+Math.random().toString(36).slice(2,8)}while(idTaken(id));el.id=id}return el.id}
function safeUrl(u){u=(u||"").trim();if(!u||/^(javascript|data|vbscript):/i.test(u))return"";if(u[0]==="#"||/^(https?:|mailto:|tel:|ftp:)/i.test(u))return u;if(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u))return"https://"+u;if(/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(u))return"mailto:"+u;return u}
function linkTargets(){const out=[];
  editor.querySelectorAll("h1,h2,h3").forEach(h=>{if(h.closest(".toc")||!h.textContent.trim())return;const lv=+h.tagName[1];out.push({el:h,text:h.textContent.trim(),label:"   ".repeat(lv-1)+h.textContent.trim().slice(0,60)})});
  editor.querySelectorAll("[id^='bm-']").forEach(e=>out.push({el:e,text:e.id.slice(3),label:"⚑ "+e.id.slice(3)}));return out}
function jumpTo(id){const t=editor.querySelector("#"+CSS.escape(id));if(!t){toast("That heading or bookmark no longer exists");return}
  t.scrollIntoView({behavior:"smooth",block:"start"});if(hasHL()){const r=document.createRange();r.selectNodeContents(t);CSS.highlights.set("jump",new Highlight(r));setTimeout(()=>CSS.highlights.delete("jump"),1700)}}
function followLink(a){const h=a.getAttribute("href")||"";if(h[0]==="#"){jumpTo(h.slice(1));return}const u=safeUrl(h);if(!u)return;let w=null;try{w=window.open(u,"_blank","noopener")}catch(e){}
  if(!w&&!/^(mailto|tel):/i.test(u)){const b=html2el('<p class="muted">This window cannot open web pages. Copy the address and open it in your browser.</p><input class="txt nw-no-tr" id="lkCopy" readonly>');dialog("Link",b,[["Close",null,true]]);$("lkCopy").value=u;$("lkCopy").focus();$("lkCopy").select()}}
function unlinkEl(a){const p=a.parentNode;while(a.firstChild)p.insertBefore(a.firstChild,a);a.remove()}
function syncLast(){const s=getSelection();if(s.rangeCount&&editor.contains(s.anchorNode))lastRange=s.getRangeAt(0).cloneRange()}
function linkDlg(a){syncLast();const editing=a&&a.tagName==="A",T=linkTargets(),cur=editing?(a.getAttribute("href")||""):"",isDoc=cur[0]==="#",rng=lastRange&&!lastRange.collapsed?lastRange.cloneRange():null,hasSel=!editing&&!!rng;
  const b=html2el(`<label>Link to<select id="lkType"><option value="url">Web address or email</option><option value="doc">A place in this document</option></select></label>
<div id="lkUrlBox"><label>Address<input class="txt" id="lkUrl" placeholder="https://"></label></div>
<div id="lkDocBox"><label>Heading or bookmark<select id="lkTarget" size="7" class="txt"></select></label><p class="muted" id="lkNone"></p></div>
<label id="lkTextBox">Text to display<input class="txt" id="lkText"></label>`);
  const apply=()=>{const type=$("lkType").value;let href,tgt;
    if(type==="doc"){const i=$("lkTarget").selectedIndex;if(i<0){toast("Pick a heading or bookmark from the list");return false}tgt=T[i];href="#"+ensureId(tgt.el)}
    else{href=safeUrl($("lkUrl").value);if(!href){toast("Enter a valid address");return false}}
    const txt=$("lkText").value.trim();
    if(editing){a.setAttribute("href",href);if(txt&&txt!==a.textContent)a.textContent=txt;markDirty();return}
    restore();if(hasSel)document.execCommand("createLink",false,href);else document.execCommand("insertHTML",false,`<a href="${esc(href)}">${esc(txt||(tgt?tgt.text:href))}</a>`);markDirty()};
  dialog(editing?"Edit link":"Insert link",b,[["Cancel"],...(editing?[["Remove link",()=>{unlinkEl(a);markDirty()}]]:[]),["Apply",apply,true]]);
  $("lkTarget").innerHTML=T.map((t,i)=>`<option value="${i}">${esc(t.label)}</option>`).join("");
  $("lkNone").textContent=T.length?"":"No headings or bookmarks yet. Apply Title / Heading styles, or use Insert → Bookmark.";
  const show=()=>{const d=$("lkType").value==="doc";$("lkUrlBox").style.display=d?"none":"";$("lkDocBox").style.display=d?"":"none"};
  $("lkType").onchange=show;$("lkType").value=isDoc?"doc":"url";$("lkUrl").value=isDoc?"":cur;
  if(isDoc){const i=T.findIndex(t=>"#"+t.el.id===cur);if(i>=0)$("lkTarget").selectedIndex=i}
  $("lkText").value=editing?a.textContent:"";$("lkTextBox").style.display=hasSel?"none":"";show();
  ($("lkType").value==="doc"?$("lkTarget"):$("lkUrl")).focus()}
$("linkBtn").onclick=()=>linkDlg();

const chip=document.createElement("div");chip.className="linkchip";document.body.appendChild(chip);chip.onmousedown=e=>e.preventDefault();
const hideChip=()=>{chip.style.display="none"};
editor.addEventListener("click",e=>{const a=e.target.closest&&e.target.closest("a[href]");if(!a||!editor.contains(a)){hideChip();return}
  if(e.ctrlKey||e.metaKey){e.preventDefault();hideChip();followLink(a);return}
  const h=a.getAttribute("href")||"",t=h[0]==="#"?editor.querySelector("#"+CSS.escape(h.slice(1))):null,r=a.getBoundingClientRect();chip.innerHTML="";
  const lab=document.createElement("span");lab.className="lc-url";lab.textContent=h[0]==="#"?(t?"→ "+t.textContent.trim().slice(0,40):"→ (missing target)"):h;chip.appendChild(lab);
  [["Go to",()=>followLink(a)],["Edit",()=>linkDlg(a)],["Remove",()=>{unlinkEl(a);markDirty()}]].forEach(([l,fn])=>{const b=document.createElement("button");b.textContent=l;b.onclick=()=>{hideChip();fn()};chip.appendChild(b)});
  TRDOM(chip);chip.style.display="flex";chip.style.left=Math.max(8,Math.min(r.left,innerWidth-chip.offsetWidth-8))+"px";chip.style.top=(r.bottom+6)+"px"});
document.addEventListener("click",e=>{if(!chip.contains(e.target)&&!(e.target.closest&&e.target.closest("#editor a")))hideChip()});
addEventListener("scroll",hideChip,true);editor.addEventListener("input",hideChip);

function bookmarkDlg(){syncLast();const blockOf=()=>{let n=lastRange&&lastRange.startContainer;n=n&&(n.nodeType===1?n:n.parentElement);return n&&editor.contains(n)?n.closest("h1,h2,h3,p,li,blockquote"):null},
  b=html2el('<p class="muted">A bookmark marks the paragraph where your cursor is, so a link can jump straight to it.</p><label>Bookmark name<input class="txt" id="bmName" placeholder="e.g. Budget summary"></label><div id="bmList"></div>');
  const draw=()=>{const l=[...editor.querySelectorAll("[id^='bm-']")];$("bmList").innerHTML=l.length?"<label>Existing bookmarks</label>":"";l.forEach(e=>{const row=document.createElement("div");row.className="openrow";row.innerHTML="<div><b>⚑ "+esc(e.id.slice(3))+"</b><small>"+esc(e.textContent.trim().slice(0,50))+"</small></div>";
    const go=document.createElement("button");go.textContent="Go to";go.onclick=()=>{closeDlg();jumpTo(e.id)};const del=document.createElement("button");del.textContent="Delete";
    del.onclick=()=>{const n=editor.querySelectorAll(`a[href="#${CSS.escape(e.id)}"]`).length;if(n&&!confirm(TR("{count} links point to this bookmark and will stop working. Delete anyway?",{count:n})))return;e.removeAttribute("id");markDirty();draw()};
    const w=document.createElement("div");w.style.display="flex";w.style.gap="4px";w.append(go,del);row.appendChild(w);$("bmList").appendChild(row)})};
  dialog("Bookmark",b,[["Close"],["Add bookmark",()=>{const n=slug($("bmName").value);if(!n){toast("Enter a name");return false}const blk=blockOf();if(!blk){toast("Click inside the document first");return false}
    if(idTaken("bm-"+n)){toast("A bookmark with that name already exists");return false}if(blk.id){toast("This paragraph is already a link target");return false}blk.id="bm-"+n;markDirty();toast("Bookmark “{name}” added",{name:n})},true]]);draw()}

function tocHtml(levels,title){const hs=[...editor.querySelectorAll(levels>1?"h2,h3":"h2")].filter(h=>h.textContent.trim()&&!h.closest(".toc"));if(!hs.length)return null;
  return `<p class="toc-title"><b>${esc(title)}</b></p>`+hs.map(h=>{const l=h.tagName==="H3"?2:1;return `<p class="toc${l}"${l>1?' style="margin-left:24px"':""}><a href="#${ensureId(h)}">${esc(h.textContent.trim())}</a></p>`}).join("")}
function insertBlockHtml(html){restore();const sel=getSelection();let n=sel.rangeCount?sel.anchorNode:null;n=n&&(n.nodeType===1?n:n.parentElement);let blk=n&&editor.contains(n)?n:null;while(blk&&blk!==editor&&blk.parentElement!==editor)blk=blk.parentElement;
  const r=document.createRange();if(blk&&blk!==editor){if(!blk.textContent.trim()&&!blk.querySelector("img,table,hr"))r.selectNode(blk);else{r.setStartAfter(blk);r.collapse(true)}}else{r.selectNodeContents(editor);r.collapse(false)}
  sel.removeAllRanges();sel.addRange(r);document.execCommand("insertHTML",false,html);markDirty();syncUI()}
function tocDlg(){const b=html2el('<label>Include<select id="tcLv"><option value="2">Heading 1 and Heading 2</option><option value="1">Heading 1 only</option></select></label><label>Title<input class="txt" id="tcTitle"></label><p class="muted">Every entry is a link: Ctrl+click it (or click, then Go to) to jump to that heading. After you change headings, use Insert → Update table of contents.</p>');
  dialog("Table of contents",b,[["Cancel"],["Insert",()=>{const lv=+$("tcLv").value,t=$("tcTitle").value.trim()||TR("Contents"),h=tocHtml(lv,t);if(!h){toast("No headings found. Apply the Heading 1 / Heading 2 style to some lines first.");return false}
    restore();const n=lastRange&&lastRange.startContainer,el=n&&(n.nodeType===1?n:n.parentElement);if(el&&el.closest(".toc")){toast("Move the cursor outside the existing table of contents first");return false}
    insertBlockHtml(`<div class="toc" data-levels="${lv}" data-title="${esc(t)}">${h}</div><p><br></p>`)},true]]);$("tcTitle").value=TR("Contents")}
function tocUpdate(){const tocs=[...editor.querySelectorAll(".toc")];if(!tocs.length){toast("There's no table of contents in this document yet");return}
  tocs.forEach(t=>{const ti=t.dataset.title||TR("Contents"),h=tocHtml(+t.dataset.levels||2,ti);t.innerHTML=h||`<p class="toc-title"><b>${esc(ti)}</b></p><p><i>No headings yet</i></p>`});markDirty();toast("Table of contents updated")}

// ---------- menus ----------
const MENUS={
 File:[["New","new"],["Open…","open","Ctrl+O"],"-",["Save","save","Ctrl+S"],["Save as…","saveas","Ctrl+Shift+S"],["Rename…","rename"],"-",["Export as Markdown (.md)","md"],["Export as plain text (.txt)","txt"],["Print / Save as PDF…","print","Ctrl+P"],"-",["Page setup…","setup"],"-",["Remove from recent documents","del"]],
 Edit:[["Undo","cmd:undo","Ctrl+Z"],["Redo","cmd:redo","Ctrl+Y"],"-",["Cut","cut","Ctrl+X"],["Copy","copy","Ctrl+C"],["Paste","paste","Ctrl+V"],["Paste as plain text","pastetxt","Ctrl+Shift+V"],["Paste from the NucleoOS clipboard…","ospaste"],["Select all","cmd:selectAll","Ctrl+A"],"-",["Find & replace…","find","Ctrl+F"],"-",["Clear formatting","cmd:removeFormat"]],
 View:[["Sidebar","tog:sidebar"],["Formatting toolbar","tog:toolbar"],["Status bar & word count","tog:count"],["Ruler","tog:ruler"],"-",["Zoom in","zoom:in","Ctrl+wheel"],["Zoom out","zoom:out"],["Actual size (100%)","zoom:100","Ctrl+0"],["Fit page width","zoom:fit"],"-",["Full screen","fullscreen"]],
 Insert:[["Table…","tablepick"],["Image…","image"],["Link…","link","Ctrl+K"],["Bookmark…","bookmark"],"-",["Table of contents…","toc"],["Update table of contents","tocup"],"-",["Horizontal line","hr"],["Page break","pb","Ctrl+Enter"],["Date & time","date"],["Special character…","chars"],"-",["Header & footer…","setup"]],
 Style:[["Normal","blk:P","Ctrl+Shift+0"],["Title","blk:H1","Ctrl+Shift+1"],["Heading 1","blk:H2","Ctrl+Shift+2"],["Heading 2","blk:H3","Ctrl+Shift+3"],["Quote","blk:BLOCKQUOTE"],["Customize styles…","styles"],"-",["Bold","cmd:bold","Ctrl+B"],["Italic","cmd:italic","Ctrl+I"],["Underline","cmd:underline","Ctrl+U"],["Strikethrough","cmd:strikeThrough"],["Superscript","cmd:superscript","Ctrl+Shift++"],["Subscript","cmd:subscript","Ctrl+="],"-",["UPPERCASE","case:up"],["lowercase","case:low"],["Capitalize Each Word","case:cap"]],
 Format:[["Align left","cmd:justifyLeft","Ctrl+L"],["Center","cmd:justifyCenter","Ctrl+E"],["Align right","cmd:justifyRight","Ctrl+R"],["Justify","cmd:justifyFull","Ctrl+J"],"-",["Line spacing 1.0","ls:1","Ctrl+1"],["Line spacing 1.15","ls:1.15"],["Line spacing 1.5","ls:1.5","Ctrl+5"],["Line spacing 2.0","ls:2","Ctrl+2"],"-",["Bulleted list","cmd:insertUnorderedList","Ctrl+Shift+L"],["Numbered list","cmd:insertOrderedList"],["Increase indent","cmd:indent","Ctrl+M"],["Decrease indent","cmd:outdent","Ctrl+Shift+M"],"-",["Page setup…","setup"]],
 Tools:[["Check spelling…","spell"],["Word count…","wc"],["Personal dictionary…","pdict"],"-",["Customize styles…","styles"],["Manage fonts…","fonts"],["Settings…","settings"]],
 ANIMA:[["Fix spelling and grammar","ai:fix"],["Rewrite more clearly","ai:clear"],["Make it shorter","ai:short"],["Make it more formal","ai:formal"],["Make it friendlier","ai:friendly"],"-",["Summarize","ai:sum"],["Continue writing","ai:cont"],["Translate…","ai:tr"],"-",["Ask ANIMA about the text…","ai:ask"]],
 Help:[["Keyboard shortcuts","keys"],["About Writer","about"]]};
const CHECKS={"tog:sidebar":"sidebar","tog:count":"count","tog:ruler":"ruler","tog:toolbar":"toolbar","zoom:fit":"zoomFit"};
function closeMenus(){document.querySelectorAll(".menu.open").forEach(m=>m.classList.remove("open"))}
function refreshChecks(m){m.querySelectorAll("button").forEach(b=>{const k=CHECKS[b.dataset.code];b.querySelector(".ck").textContent=k&&(k==="zoomFit"?S.zoom==="fit":S[k])?"✓":""})}
function buildMenus(){const bar=$("menubar");Object.entries(MENUS).forEach(([name,items])=>{const w=document.createElement("div");w.className="menuwrap";const t=document.createElement("button");t.className="mtop";t.textContent=name;t.setAttribute("aria-haspopup","menu");const m=document.createElement("div");m.className="menu";m.setAttribute("role","menu");
  items.forEach(it=>{if(it==="-"){m.appendChild(document.createElement("hr"));return}const[label,code,key]=it,b=document.createElement("button");b.dataset.code=code;b.setAttribute("role","menuitem");b.tabIndex=-1;b.innerHTML='<span><i class="ck"></i><span class="lbl">'+esc(label)+"</span></span>"+(key?"<kbd>"+key+"</kbd>":"");b.onclick=()=>{closeMenus();run(code)};m.appendChild(b)});
  let hov=0;const open=()=>{closeMenus();refreshChecks(m);m.classList.add("open");const r=t.getBoundingClientRect();m.style.top=r.bottom+4+"px";m.style.left=Math.max(4,Math.min(r.left,innerWidth-m.offsetWidth-4))+"px"};t.onclick=e=>{e.stopPropagation();if(m.classList.contains("open")&&Date.now()-hov>700)closeMenus();else open()};t.onmouseenter=()=>{if(document.querySelector(".menu.open")&&!m.classList.contains("open")){hov=Date.now();open()}};
  m.onmousedown=e=>e.preventDefault();w.append(t,m);bar.appendChild(w)})}
// Menus by keyboard: F10 (or Alt alone) to the menu bar, ←/→ between menus, ↓/Enter to open, ↑/↓/Home/End inside,
// Enter to run, Esc back to the document.
function keyboardMenus(){const tops=()=>[...document.querySelectorAll("#menubar .mtop")];
  const openAt=(t,focusFirst)=>{t.click();const m=t.nextElementSibling;if(!m.classList.contains("open"))t.click();if(focusFirst){const b=m.querySelector("button");if(b)b.focus()}};
  let altAlone=false;
  addEventListener("keydown",e=>{if(e.key==="Alt"){altAlone=true;return}altAlone=false;
    if(e.key==="F10"&&!e.shiftKey){e.preventDefault();closeMenus();const t=tops()[0];if(t)t.focus();return}
    const a=document.activeElement;if(!a||!a.closest)return;
    if(a.classList.contains("mtop")){const T=tops(),i=T.indexOf(a),open=!!document.querySelector(".menu.open");
      if(e.key==="ArrowRight"||e.key==="ArrowLeft"){e.preventDefault();const n=T[(i+(e.key==="ArrowRight"?1:-1)+T.length)%T.length];n.focus();if(open)openAt(n,false)}
      else if(e.key==="ArrowDown"||e.key==="Enter"||e.key===" "){e.preventDefault();openAt(a,true)}
      else if(e.key==="Escape"){closeMenus();editor.focus()}return}
    const m=a.closest(".menu");if(!m)return;const items=[...m.querySelectorAll("button")],i=items.indexOf(a),top=m.previousElementSibling;
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();items[(i+(e.key==="ArrowDown"?1:-1)+items.length)%items.length].focus()}
    else if(e.key==="Home"||e.key==="End"){e.preventDefault();items[e.key==="Home"?0:items.length-1].focus()}
    else if(e.key==="ArrowRight"||e.key==="ArrowLeft"){e.preventDefault();const T=tops(),n=T[(T.indexOf(top)+(e.key==="ArrowRight"?1:-1)+T.length)%T.length];closeMenus();n.focus();openAt(n,true)}
    else if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeMenus();top.focus()}
    else if(e.key==="Tab"){closeMenus()}},true);
  addEventListener("keyup",e=>{if(e.key==="Alt"&&altAlone){altAlone=false;e.preventDefault();const a=document.activeElement;if(a&&a.classList.contains("mtop")){closeMenus();editor.focus()}else{const t=tops()[0];if(t)t.focus()}}})}
const ACT={new:newDoc,open:openDlg,save:()=>saveFile(false),saveas:()=>saveFile(true),rename:renameDlg,txt:exportTxt,md:exportMd,setup:pageDlg,print:()=>window.print(),del:removeDoc,
 cut:()=>{restore();document.execCommand("cut")},copy:()=>{restore();document.execCommand("copy")},paste:()=>pasteIt(false),pastetxt:()=>pasteIt(true),ospaste:()=>osPaste(),find:findDlg,
 fullscreen:()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen().catch(()=>toast("Full screen isn't available here")),
 tablepick:()=>setTimeout(()=>$("tablePick").classList.add("open"),0),image:()=>$("imageBtn").click(),link:()=>$("linkBtn").click(),hr:()=>exec("insertHTML","<hr><p><br></p>"),pb:()=>exec("insertHTML",'<div class="pb" contenteditable="false"></div><p><br></p>'),
 date:()=>exec("insertText",new Date().toLocaleString([],{dateStyle:"long",timeStyle:"short"})),chars:charsDlg,spell:spellDlg,wc:wcDlg,pdict:pdictDlg,fonts:fontsDlg,styles:stylesDlg,bookmark:bookmarkDlg,toc:tocDlg,tocup:tocUpdate,settings:settingsDlg,keys:keysDlg,about:aboutDlg};
function run(code){const[k,v]=code.split(":");switch(k){case"cmd":exec(v);break;case"blk":exec("formatBlock",v);break;case"ls":lineSpace(v);break;case"case":changeCase(v);break;case"tog":S[v]=!S[v];applySettings();if(v==="toolbar")applyZoom();break;case"zoom":setZoom(v);break;case"ai":animaRun(v);break;default:(ACT[code]||(()=>{}))()}}
document.querySelectorAll("[data-act]").forEach(b=>b.addEventListener("click",()=>{closeMenus();run(b.dataset.act)}));
$("docTitle").onclick=renameDlg;
// Keys: Ctrl+S/Shift+S/O/F/H/K/P here; menus by keyboard (F10 or Alt, arrows, Enter, Esc) in keyboardMenus().
addEventListener("keydown",e=>{if(e.key==="Escape"){if($("dlg").style.display==="flex"){closeDlg();return}closeMenus();hideCm();hideChip();if($("fpanel").style.display==="block"){closePanel();editor.focus();return}if(selObj){barHidden=selObj;drawOvl()}return}
  if(!(e.ctrlKey||e.metaKey)||e.altKey)return;const k=e.key.toLowerCase();
  if(k==="s"){e.preventDefault();saveFile(e.shiftKey)}else if(k==="o"){e.preventDefault();openDlg()}else if(k==="f"||k==="h"){e.preventDefault();findDlg()}else if(k==="k"){e.preventDefault();linkDlg()}else if(k==="p"){e.preventDefault();window.print()}else if(e.code==="Digit0"&&!e.shiftKey){e.preventDefault();setZoom("100")}
  else if(docKey(e)){e.preventDefault()}});
editor.addEventListener("keydown",e=>{if(e.key!=="Tab"||e.ctrlKey||e.altKey||e.metaKey)return;const td=curCell();if(!td)return;e.preventDefault();
  const tb=td.closest("table"),cells=[...tb.querySelectorAll("td,th")].filter(c=>c.closest("table")===tb),i=cells.indexOf(td);let n=cells[i+(e.shiftKey?-1:1)];
  if(!n&&!e.shiftKey){selObj=tb;const sn=snap();const tr=td.parentElement,nr=tr.cloneNode(false);nr.style.height="";[...tr.cells].forEach(c=>{const x=blank("td");if(c.colSpan>1)x.colSpan=c.colSpan;nr.appendChild(x)});tr.after(nr);commit(sn);markDirty();
    const t2=selObj,last=t2.rows[t2.rows.length-1];n=last&&last.cells[0]}
  if(!n)return;const r=document.createRange();r.selectNodeContents(n);const s2=getSelection();s2.removeAllRanges();s2.addRange(r);lastRange=r.cloneRange();drawOvl()});
// Word processor keys. The browser's editor already does Ctrl+Z/Y, X/C/V, A and B/I/U.
let plainNext=false;
function docKey(e){if(!editor.contains(document.activeElement)&&document.activeElement!==editor)return false;const k=e.key.toLowerCase(),c=e.code,sh=e.shiftKey;
  const map={l:"cmd:justifyLeft",e:"cmd:justifyCenter",r:"cmd:justifyRight",j:"cmd:justifyFull",m:sh?"cmd:outdent":"cmd:indent"};
  if(!sh&&map[k]){run(map[k]);return true}if(sh&&k==="m"){run(map.m);return true}
  if(sh&&k==="l"){run("cmd:insertUnorderedList");return true}
  if(c==="Equal"){run(sh?"cmd:superscript":"cmd:subscript");return true}
  if(k==="enter"){run("pb");return true}
  if(!sh&&(c==="Digit1"||c==="Digit2"||c==="Digit5")){run("ls:"+{Digit1:"1",Digit2:"2",Digit5:"1.5"}[c]);return true}
  if(sh&&/^Digit[0-3]$/.test(c)){run("blk:"+["P","H1","H2","H3"][+c.slice(5)]);return true}
  if(sh&&k==="v"){plainNext=true;setTimeout(()=>plainNext=false,600);return false}   // the paste event below takes plain text
  if(k==="]"||k==="["){bumpSize(k==="]"?1:-1);return true}
  return false}
function bumpSize(d){const b=$(d>0?"sizeUp":"sizeDown");if(b)b.click()}
// The shell forwards document keys typed while its window frame (not this page) has the focus.
addEventListener("message",e=>{const d=e.data;if(window.parent===window||e.source!==window.parent||!d||d.type!=="os-shortcut"||$("dlg").style.display==="flex")return;
  const a=d.action;if(a==="save")saveFile(false);else if(a==="saveAs"||a==="saveas")saveFile(true);else if(a==="open")openDlg();else if(a==="new")newDoc();
  else if(a==="undo"||a==="redo"||a==="selectAll")exec(a);
  else if(a==="paste"&&d.clip&&d.clip.kind==="text"&&typeof d.clip.data==="string"){restore();exec("insertText",d.clip.data.slice(0,200000))}
  else if(a==="paste"&&d.clip&&(d.clip.kind==="image"||d.clip.kind==="files"))H.core5().then(ok=>ok?osPaste():toast("Images from the NucleoOS clipboard cannot be pasted here yet: copy the image on this computer, or use Insert → Image"))});
// Leaving the page: the draft is written now (the shell keeps the frame long enough for one message).
addEventListener("pagehide",()=>{if(dirty&&S.autosave){draftSaved=false;saveDraft()}});
addEventListener("visibilitychange",()=>{if(document.hidden&&dirty&&S.autosave){draftSaved=false;saveDraft()}});
window.addEventListener("beforeunload",e=>{if(dirty&&!S.autosave){e.preventDefault();e.returnValue=""}});
document.execCommand("styleWithCSS",false,true);
// Pasting and dropping: what comes from elsewhere goes through the same filter as a file.
editor.addEventListener("paste",e=>{const cd=e.clipboardData;if(!cd)return;if(plainNext){plainNext=false;e.preventDefault();exec("insertText",cd.getData("text/plain"));return}const img=[...cd.files||[]].find(f=>/^image\//.test(f.type));
  if(img){e.preventDefault();insertImageFile(img);return}const h=cd.getData("text/html");if(h){e.preventDefault();exec("insertHTML",clean(h))}});
addEventListener("dragover",e=>{if([...(e.dataTransfer&&e.dataTransfer.types)||[]].includes("Files"))e.preventDefault()});
addEventListener("drop",e=>{const f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];if(!f)return;e.preventDefault();
  if(/^image\//.test(f.type))insertImageFile(f);else if(/\.(docx|odt|rtf|nwriter|md|txt|html?|csv|tsv)$/i.test(f.name))f.arrayBuffer().then(b=>openBytes({name:f.name,data:b}))});
keyboardMenus();
buildMenus();applyStyles();buildStyleList();nameEl.value=TR(UNTITLED);applySettings();applyPage();updateCount();
function trEditor(){editor.dataset.ph=TR("Start writing…");editor.setAttribute("aria-label",TR("Document editor"))}
H.onLang(()=>{if(welcomeShown&&!dirty)showWelcome();rebuildMenus();buildStyleList();TRDOM(document.body);trEditor();applyPage();updateCount();refreshDocs()});
TRDOM(document.body);trEditor();
await loadFonts().catch(()=>{});
// Start: the file the app was opened with (desktop, File Commander, Open with), else the last unsaved draft,
// else the welcome page — which is never kept as a draft until the person changes it.
const launched=await H.files.launched();
const recents=await H.drafts.list().catch(()=>[]);
if(launched&&launched.name){await openBytes(launched)}
else if(recents[0]&&!recents[0].saved){await openRecent(recents[0]);toast("Your last document was restored")}
else{showWelcome();setStatus("New document");refreshDocs()}
document.documentElement.classList.add("ready");
})().catch(e=>{console.error("writer: start",e);const t=document.getElementById("toast");if(t){t.textContent=String((e&&e.message)||e);t.classList.add("show")}});
