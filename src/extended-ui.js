import {stringifyJSON} from './json.js';
const windowsSelection=value=>value==='windows64'?'64':value==='windows';
import {text} from './xml.js';
import {loadWorkbook,loginRows,archive} from './toolbox.js';
import {loginDocx} from './docx.js';
import {TestcenterClient} from './testcenter.js';
import {cancelTasks} from './worker-client.js';
import {clearOutputs} from './workspace-ui.js';
export async function restoreAfterCancel(task){if(dbSnapshot){
  const version=dbInfo?.version;
  const info=await task('open-db',dbInfo?.direct?{file:dbSnapshot}:{bytes:dbSnapshot});
  dbInfo=info.format==='coding-box'&&version?await task('db-version',{version}):info;
}}
export const extendedTools=[['responses','Antworten & Auswertungen','05'],['docx','Login-Handzettel (Word)','06'],['database','Antwortdatenbank','07'],['testcenter','Testcenter verbinden','08']];
let dbInfo=null,dbSnapshot=null,dbName='Testcenter-Output.sqlite',client=null,workspaces=[],groups=[],aborter=null;
// ToXlsxDialog.writeConfig lives for the original application's process.
// Only Continue submits a draft; leaving the form restores that submission.
let databaseExcelOptions={subformMode:'none',values:true,status:false,codes:false,scores:false};
function databaseExcelCapabilities(el,info){
 const noSubforms=String(info?.has_subforms).toLowerCase()==='false',noCodes=String(info?.has_codes).toLowerCase()==='false';
 const subform=el.querySelector('#subform');subform.disabled=noSubforms;if(noSubforms)subform.value='none';
 for(const key of ['codes','scores']){const input=el.querySelector('#'+key);input.disabled=noCodes;if(noCodes)input.checked=false;}
}
function restoreDatabaseExcelOptions(el,info){
 el.querySelector('#subform').value=databaseExcelOptions.subformMode;
 for(const key of ['values','status','codes','scores'])el.querySelector('#'+key).checked=databaseExcelOptions[key];
 databaseExcelCapabilities(el,info);
}
let storeDB;
async function localStore(){storeDB??=await new Promise((resolve,reject)=>{const r=indexedDB.open('iqb-toolbox-files',1);r.onupgradeneeded=()=>r.result.createObjectStore('files');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});return storeDB;}
async function put(key,data){const db=await localStore();return new Promise((resolve,reject)=>{const tx=db.transaction('files','readwrite');tx.objectStore('files').put(data,key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
async function get(key){const db=await localStore();return new Promise((resolve,reject)=>{const r=db.transaction('files').objectStore('files').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
const file=(id,label,accept,multiple=false)=>`<label class="file-field">${label}<input id="${id}" type="file" accept="${accept}" ${multiple?'multiple':''}></label>`;
const field=(id,label,val='',type='text')=>`<label>${label}<input id="${id}" type="${type}" value="${text(val)}" ${type==='password'?'autocomplete="current-password"':''}></label>`;
const options=()=>`<div class="form-grid"><label>Unterformulare<select id="subform"><option value="rows">Eine Zeile je Unterformular</option><option value="columns">Eigene Spalten</option><option value="none" selected>Nur ohne Unterformular</option></select></label><label>Ausgabe<select id="format"><option value="xlsx">Excel: Antworten / Status / Codes / Scores</option><option value="long">Antworten als Langformat-CSV</option><option value="windows-long">Antwort-CSV wie Windows 3.3.0.2</option><option value="json">Vollständiges Toolbox-JSON</option><option value="json-groups">JSON je Gruppe (ZIP)</option><option value="sessions">Sitzungsbericht als CSV</option><option value="windows-sessions">Sitzungs-CSV wie Windows 3.3.0.2</option><option value="session-xlsx">Sitzungsbericht als Excel</option></select></label></div><div class="check-row">${[['values','Antwortwerte'],['status','Status'],['codes','Codes'],['scores','Scores']].map(([id,label])=>`<label class="check"><input type="checkbox" id="${id}" ${id==='values'?'checked':''}> ${label}</label>`).join('')}</div><div class="check-row"><label class="check"><input id="ignore-displayed" type="checkbox"> DISPLAYED auslassen</label><label class="check"><input id="ignore-not-reached" type="checkbox"> NOT_REACHED auslassen</label></div>`;
const exportOptions=el=>({subformMode:el.querySelector('#subform')?.value||'rows',ignoreDisplayed:el.querySelector('#ignore-displayed')?.checked===true,ignoreNotReached:el.querySelector('#ignore-not-reached')?.checked===true,...Object.fromEntries(['values','status','codes','scores'].map(k=>[k,el.querySelector('#'+k)?.checked!==false]))});
const filename=(format)=>({'xlsx':'Antworten.xlsx','windows-long':'Antworten-Windows.csv','windows-sessions':'Sitzungen-Windows.csv','long':'Antworten.csv','json':'Antworten-Logs.json','json-groups':'Antworten-Gruppen.zip','sessions':'Sitzungen.csv','session-xlsx':'Sitzungen.xlsx'}[format]||'Export.bin');
function outputs(el,files,ctx,summary='Dateien erzeugt.'){let out=el.querySelector('#outputs');if(!out){out=document.createElement('div');out.id='outputs';out.className='outputs';el.append(out);}out.innerHTML=`<div class="success-icon">✓</div><h3>${text(summary)}</h3><div class="download-list">${Object.keys(files).map((name,i)=>`<button data-output="${i}">${text(name)} ↓</button>`).join('')}</div>${Object.keys(files).length>1?'<button id="all-outputs" class="secondary">Alle Dateien als ZIP ↓</button>':''}`;out.querySelectorAll('[data-output]').forEach(b=>b.onclick=()=>{const [name,bytes]=Object.entries(files)[Number(b.dataset.output)];ctx.download(bytes,name);});out.querySelector('#all-outputs')?.addEventListener('click',()=>ctx.download(archive(files),'Toolbox-Export.zip'));ctx.notify(summary);}
// Rotate the persisted copy, even if the active view is a read-only file.
// Either both writes commit or the browser keeps both previous snapshots.
async function storeSnapshot(bytes,name,rotate,signal){
  const db=await localStore();
  signal?.throwIfAborted();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('files','readwrite'),store=tx.objectStore('files');
    // Once IndexedDB has committed, its completion event decides which
    // snapshot wins, even if the user clicks Cancel before that event.
    const abort=()=>{
      try{tx.abort();}
      catch(error){if(error.name!=='InvalidStateError')throw error;}
    };
    const cleanup=()=>signal?.removeEventListener('abort',abort);
    signal?.addEventListener('abort',abort);
    tx.oncomplete=()=>{cleanup();resolve();};
    tx.onabort=()=>{cleanup();reject(signal?.reason||tx.error||Error('Browserstand konnte nicht gesichert werden.'));};
    if(rotate){
      const previous=store.get('latest');
      previous.onsuccess=()=>{if(previous.result)store.put(previous.result,'backup');};
    }
    try{store.put({bytes,name},'latest');}
    catch(error){tx.abort();reject(error);}
  });
}
async function saveDatabase(ctx,signal){
  const bytes=await ctx.task('db-save');
  await storeSnapshot(bytes,dbName,false,signal);
  dbSnapshot=bytes;
  signal?.throwIfAborted();
}
async function replaceDatabase(ctx,op,args,name,{version,rotate=true,signal}={}){
  signal?.throwIfAborted();
  let info=await ctx.task(op,args);
  try{
    if(version&&info.format==='coding-box'&&info.version!==version)
      info=await ctx.task('db-version',{version});
    const snapshot=info.direct?args.file:await ctx.task('db-save');
    if(!info.direct)await storeSnapshot(snapshot,name,rotate,signal);
    dbInfo=info;
    dbSnapshot=snapshot;
    dbName=name;
    signal?.throwIfAborted();
  }catch(error){
    // Cancellation restores once, after the transaction has settled.
    if(signal?.aborted)throw signal.reason;
    if(dbSnapshot)await restoreAfterCancel(ctx.task);
    else await ctx.task('close-db');
    throw error;
  }
}
function cancellable(el,ctx,fn,afterRestore){
  return async()=>{
    clearOutputs(el);
    const control=new AbortController(),{signal}=control;
    const inputs=Array.from(el.querySelectorAll('button,input,select'),input=>({input,disabled:input.disabled}));
    inputs.forEach(({input})=>input.disabled=true);
    const cancel=document.createElement('button');
    cancel.className='secondary cancel-job';
    cancel.textContent='Verarbeitung abbrechen';
    cancel.onclick=()=>(ctx.cancelAction||ctx.action)(async()=>{
      cancel.disabled=true;
      control.abort(new DOMException('Verarbeitung abgebrochen.','AbortError'));
      aborter?.abort();
      cancelTasks();
    });
    el.append(cancel);
    try{await fn(signal);}
    finally{
      try{
        // Never reopen an older snapshot while a replacement can still commit.
        if(signal.aborted){
          await restoreAfterCancel(ctx.task);
          await afterRestore?.();
        }
      }finally{
        inputs.forEach(({input,disabled})=>input.disabled=disabled);
        cancel.remove();
      }
    }
  };
}
export function mountExtended(tool,el,ctx){
  if(tool==='docx')return mountDocx(el,ctx);
  else if(tool==='responses')return mountResponses(el,ctx);
  else if(tool==='database')return mountDatabase(el,ctx);
  else return mountTestcenter(el,ctx);
}
function mountDocx(el,ctx){el.innerHTML=`<div class="eyebrow">VORBEREITUNG</div><h2>Login-Handzettel in Word</h2><p>Aus der Login-Tabelle entstehen druckfertige Handzettel. Die Originalvorlagen und eigene Word-Vorlagen mit Inhaltssteuerelementen werden unterstützt. <a href="/examples/Logins-Beispiel.xlsx" download>Ausgefülltes Beispiel herunterladen ↓</a></p>${file('docx-logins','Ausgefüllte Login-Xlsx','.xlsx')}<div class="form-grid"><label>Word-Vorlage<select id="docx-preset"><option value="1">Originalvorlage: Text</option><option value="2">Originalvorlage: QR-Code</option><option value="custom">Eigene DOCX-Vorlage</option></select></label>${field('docx-server','Testcenter-Adresse','https://testcenter.example.org')}${field('qr-size','QR-Größe in cm','4','number')}</div>${file('docx-template','Eigene Vorlage (nur bei Auswahl „Eigene DOCX-Vorlage“)','.docx')}<label>Word-Ausgabe<select id="docx-format"><option value="windows">Windows-Original: Paragraphen, BMP-QR, ursprüngliche Links</option><option value="extended">Erweitert: Tabellen erhalten, PNG-QR, normalisierte Links</option></select></label><label class="check"><input id="docx-per-group" type="checkbox"> Ein Dokument je Testgruppe</label><p class="help">Vorlagentags: server-url, login, password, link, testgroup-name, testgroup-id, mode und link-qr.</p><button id="create-docx" class="primary">Word-Handzettel erzeugen</button><div id="outputs" class="outputs"></div>`;
  const source=el.querySelector('#docx-logins'),create=el.querySelector('#create-docx'),status=document.createElement('p');status.id='docx-input-status';status.setAttribute('role','status');create.before(status);let revision=0;
  const refresh=async()=>{
    const current=++revision,input=source.files[0];create.disabled=true;status.textContent='';if(!input)return;
    try{
      const workbook=await loadWorkbook(await input.arrayBuffer());if(current!==revision||!el.isConnected)return;
      const windows=el.querySelector('#docx-format').value==='windows',rows=loginRows(workbook,{windows,stopAtMissingGroup:windows});
      status.textContent=`${rows.length} Logins in ${new Set(rows.map(r=>r.group)).size} Gruppen gefunden.`;create.disabled=windows&&!rows.length;
    }catch(error){if(current===revision&&el.isConnected){status.textContent=error.message;ctx.notify(error.message,true);}}
  };
  source.addEventListener('change',refresh);el.querySelector('#docx-format').addEventListener('change',refresh);create.disabled=true;
  create.onclick=e=>ctx.action(()=>cancellable(el,ctx,async signal=>{const input=el.querySelector('#docx-logins').files[0];if(!input)throw new Error('Bitte die ausgefüllte Login-Tabelle auswählen.');const preset=el.querySelector('#docx-preset').value;let bytes;
    if(preset==='custom'){const file=el.querySelector('#docx-template').files[0];if(!file)throw new Error('Bitte eine DOCX-Vorlage auswählen.');bytes=await file.arrayBuffer();}else{const response=await fetch(`/templates/Logins-Vorlage${preset}.docx`);if(!response.ok)throw new Error('Die Originalvorlage konnte nicht geladen werden.');bytes=await response.arrayBuffer();}
    const result=await loginDocx(await loadWorkbook(await input.arrayBuffer()),bytes,el.querySelector('#docx-server').value,{windows:el.querySelector('#docx-format').value==='windows',perGroup:el.querySelector('#docx-per-group').checked,qrCentimeters:Number(el.querySelector('#qr-size').value),signal,onProgress:p=>ctx.notify(`Handzettel werden erzeugt … ${Math.round(p*100)} %`)});outputs(el,result.files,ctx,`${result.count} Login-Handzettel in ${Object.keys(result.files).length} Word-Datei(en) erzeugt.`);
  })(e));
  return refresh;
}
function mountResponses(el,ctx){el.innerHTML=`<div class="eyebrow">NACHBEREITUNG</div><h2>Antworten und Logs auswerten</h2><p>Toolbox-JSON oder Testcenter-CSV einlesen. Antwort- und Logdateien derselben Testpersonen können gemeinsam ausgewählt werden; beide werden zusammengeführt. <a href="/examples/Antworten-Logs.json" download>Beispieldaten herunterladen ↓</a></p>${file('data-input','Antworten und/oder Logs (CSV, JSON)','.csv,.json',true)}<div class="form-grid"><label>CSV-Zeichenkodierung<select id="data-encoding"><option value="utf-8">UTF-8</option><option value="windows-1252">Windows-1252</option><option value="utf-16le">UTF-16 LE</option></select></label><label>CSV-Trennzeichen<select id="data-separator"><option value="auto">Automatisch</option><option value=";">Semikolon</option><option value=",">Komma</option></select></label></div><label>Importverhalten<select id="data-compatibility"><option value="windows">Windows (32-Bit-Profil): ursprüngliche Werte und Reihenfolge</option><option value="windows64">Windows-Konverter (64-Bit): ursprüngliche Werte und Reihenfolge</option><option value="extended" selected>Erweitert: jüngste Antworten und kollisionsfreie Kennungen</option></select></label>${options()}<p class=help>Die Profile bilden unterschiedliche Windows-Zahlenkonvertierungen ab. Für Originalwerte das zum Referenzprozess passende Profil wählen. <a href="/equivalence.html" target="_blank" rel="noreferrer">Prüfumfang ansehen</a>.</p><p class=help>Die Windows-CSV übernimmt die ursprüngliche deutsche Datumsdarstellung, CSV-Zitate und Sitzungsberechnung einschließlich der Originalfehler. Für korrigierte Ergebnisse das normale CSV-Format wählen.</p>${file('data-sizes','Optional: Testheftgrößen für den Sitzungsbericht (JSON)','.json')}<button id="create-data" class="primary">Dateien einlesen und Ausgabe erzeugen</button><div id="outputs" class="outputs"></div>`;
  el.querySelector('#create-data').onclick=e=>ctx.action(()=>cancellable(el,ctx,async()=>{const files=el.querySelector('#data-input').files;if(!files.length)throw new Error('Bitte Antwort- oder Logdateien auswählen.');const summary=await ctx.task('load-data',{files:await ctx.fileData(files),options:{windows:windowsSelection(el.querySelector('#data-compatibility').value),encoding:el.querySelector('#data-encoding').value,delimiter:el.querySelector('#data-separator').value}},message=>ctx.notify(message));const format=el.querySelector('#format').value,sizeFile=el.querySelector('#data-sizes').files[0],sizes=sizeFile?JSON.parse(await sizeFile.text()):{};const bytes=await ctx.task('export-data',{format,options:exportOptions(el),sizes});outputs(el,{[filename(format)]:bytes},ctx,`${summary.people} Testpersonen, ${summary.responses} Antworten verarbeitet.`);})(e));
}
function mountDatabase(el,ctx){el.innerHTML=`<div class="eyebrow">NACHBEREITUNG</div><h2>Antworten und Logs in SQLite</h2><p>Eine Browser-Tools-Datenbank oder die SQLite-Sicherung eines Coding-Box-Arbeitsbereichs öffnen. Die Arbeitskopie bleibt auf diesem Gerät und lässt sich als gewöhnliche SQLite-Datei mitnehmen.</p><div class="button-row"><button id="db-new" class="primary">Neue Datenbank</button><button id="db-restore">Browserstand wiederherstellen</button><button id="db-backup">Vorherigen Browserstand laden</button></div><label>Datei öffnen als<select id="db-open-mode"><option value="auto">Automatisch (ab 1 GiB Direktansicht)</option><option value="direct">Direktansicht für Coding-Box (schreibgeschützt)</option><option value="copy">Arbeitskopie (lädt die gesamte Datei in den Speicher)</option></select></label>${file('db-file','Vorhandene Datenbank öffnen','.sqlite,.db,.sqlite3')}<div id="db-summary"></div><section id="db-inspection" hidden><h3>Antworten, Logs und Kodierungen ansehen</h3><div class="form-grid"><label>Ansicht<select id="db-view"><option value="responses">Antworten &amp; Kodierungen</option><option value="logs">Testcenter-Logs</option></select></label><label>Person / Gruppe<input id="db-search" type="search" placeholder="z. B. Login oder Gruppe"></label><label>Aufgabe<input id="db-unit" type="search" placeholder="Aufgabenschlüssel oder Alias"></label><label>Kodierversion<select id="db-inspect-version"><option value="v3">v3 – Abschlussstand</option><option value="v1">v1 – Autokodierung</option><option value="v2">v2 – manuelle Kodierung</option></select></label></div><div class="button-row"><button id="db-filter">Filter anwenden</button><button id="db-prev">← Zurück</button><button id="db-next">Weiter →</button><span id="db-page-status" role="status"></span></div><div id="db-table" style="overflow:auto;max-height:560px"></div></section><div id="db-work"><h3>Daten hinzufügen</h3><label>Kodierversion für Coding-Box-Sicherungen<select id="db-version"><option value="v3">v3 – Abschlussstand</option><option value="v1">v1 – Autokodierung</option><option value="v2">v2 – manuelle Kodierung</option></select></label><div data-copy-only>${file('db-import-files','Toolbox-JSON oder Testcenter-CSV','.json,.csv',true)}<div class="form-grid"><label>CSV-Zeichenkodierung<select id="db-encoding"><option value="utf-8">UTF-8</option><option value="windows-1252">Windows-1252</option><option value="utf-16le">UTF-16 LE</option></select></label><label>Import<select id="db-merge"><option value="merge">Vorhandene Daten ergänzen</option><option value="replace">Importierte Personen-Testhefte ersetzen</option><option value="windows" selected>Wie Windows: gleicher Endzeitstempel überspringen</option></select></label></div><button id="db-import" class="secondary">Daten importieren</button><p class="help">Beim Windows-CSV-Import werden wie im Original nur Antworten eingelesen; Logdateien werden übersprungen und Unit-Aliase als Namen übernommen. Mit „Vorhandene Daten ergänzen“ bleiben Logs und ursprüngliche Unit-IDs erhalten.</p>${file('db-sizes','Testheftgrößen importieren (JSON)','.json')}<button id="db-import-sizes" class="secondary">Testheftgrößen übernehmen</button></div><label>Gruppe<select id="db-group"><option value="">Alle Gruppen</option></select></label><div data-copy-only><h3>Daten ausgeben</h3>${options()}</div><div class="button-row"><button data-copy-only id="db-export" class="primary">Auswertung erzeugen</button><button id="db-save">Originalformat herunterladen ↓</button><button data-copy-only id="db-save-windows">Für Windows-itc-ToolBox (v2) ↓</button><button data-copy-only id="db-save-browser">Als Browser-Tools-SQLite ↓</button><button id="db-save-coding">Als Coding-Box-SQLite ↓</button><button id="db-check">Datenbank prüfen</button></div><div data-copy-only><p class="help">Windows-v2 verwendet für leere Codes und Scores den Originalwert 0. Für unveränderte Nullwerte die Browser-Tools- oder Coding-Box-Sicherung herunterladen.</p><label class="check"><input id="db-apply-coding" type="checkbox"> Geänderte v3-Kodierungen in die Coding-Box-Sicherung übernehmen</label></div><div id="db-check-result"></div></div><div id="outputs" class="outputs"></div>`;
  restoreDatabaseExcelOptions(el,dbInfo);
  let displayedSnapshot=dbSnapshot,inspectPage=0,inspectionTicket=0,pendingPage,lastPage;
  const updateNavigation=()=>{
    el.querySelector('#db-prev').disabled=!lastPage||lastPage.page===0;
    el.querySelector('#db-next').disabled=!lastPage||(lastPage.page+1)*lastPage.pageSize>=lastPage.total;
    el.querySelector('#db-inspect-version').disabled=dbInfo?.format!=='coding-box';
  };
  const inspect=async()=>{if(!dbInfo)return;const ticket=++inspectionTicket;const status=el.querySelector('#db-page-status');status.textContent='Daten werden geladen …';try{
    // While a page is loading, only issue the most recent follow-up request.
    if(pendingPage)await pendingPage.catch(()=>{});
    if(ticket!==inspectionTicket)return;
    pendingPage=ctx.task('db-page',{mode:el.querySelector('#db-view').value,search:el.querySelector('#db-search').value,unit:el.querySelector('#db-unit').value,group:el.querySelector('#db-group').value,page:inspectPage});
    const result=await pendingPage;
    if(ticket!==inspectionTicket)return;const logs=result.mode==='logs',columns=logs?[['group','Gruppe'],['login','Login'],['personCode','Personencode'],['booklet','Testheft'],['unit','Aufgabe'],['scope','Ebene'],['ts','Zeitstempel'],['key','Ereignis'],['parameter','Parameter']]:[['group','Gruppe'],['login','Login'],['personCode','Personencode'],['booklet','Testheft'],['unit','Aufgabe'],['subform','Unterformular'],['variable','Variable'],['value','Antwort'],['status','Status'],['code','Code'],['score','Score']];const value=v=>v===null||v===undefined?'—':typeof v==='object'?stringifyJSON(v):String(v);el.querySelector('#db-table').innerHTML='<table><thead><tr>'+columns.map(([,label])=>'<th>'+text(label)+'</th>').join('')+'</tr></thead><tbody>'+result.rows.map(row=>'<tr>'+columns.map(([key])=>'<td style="vertical-align:top;white-space:pre-wrap;min-width:70px;max-width:380px;overflow-wrap:anywhere">'+text(value(row[key]))+'</td>').join('')+'</tr>').join('')+'</tbody></table>';status.textContent=result.total?`${inspectPage*result.pageSize+1}–${Math.min((inspectPage+1)*result.pageSize,result.total)} von ${result.total} ${logs?'Logeinträgen':'Antworten'} · ${dbInfo.format==='coding-box'?dbInfo.version:'gespeicherter Kodierstand'}`:'Keine passenden Einträge.';lastPage=result;updateNavigation();}catch(error){if(ticket===inspectionTicket){el.querySelector('#db-table').replaceChildren();status.textContent=error.message;lastPage=null;updateNavigation();}}};
  for(const id of ['db-view','db-group'])el.querySelector('#'+id).addEventListener('change',()=>{inspectPage=0;void inspect();});
  for(const id of ['db-search','db-unit'])el.querySelector('#'+id).onkeydown=e=>{if(e.key==='Enter'){inspectPage=0;void inspect();}};
  el.querySelector('#db-filter').onclick=()=>{inspectPage=0;void inspect();};
  el.querySelector('#db-prev').onclick=()=>{inspectPage=Math.max(0,inspectPage-1);void inspect();};
  el.querySelector('#db-next').onclick=()=>{inspectPage++;void inspect();};
  el.querySelector('#db-inspect-version').onchange=()=>{el.querySelector('#db-version').value=el.querySelector('#db-inspect-version').value;el.querySelector('#db-version').dispatchEvent(new Event('change'));};
  const setSummary=()=>{if(displayedSnapshot!==dbSnapshot){clearOutputs(el);el.querySelector('#db-table').replaceChildren();el.querySelector('#db-check-result').replaceChildren();displayedSnapshot=dbSnapshot;restoreDatabaseExcelOptions(el,dbInfo);}const selectedGroup=el.querySelector('#db-group').value;const box=el.querySelector('#db-summary');box.innerHTML=dbInfo?`<div class="db-stats"><div><strong>${dbInfo.people}</strong>Testpersonen</div><div><strong>${dbInfo.responses}</strong>Antworten</div><div><strong>${dbInfo.units}</strong>Units</div><div><strong>${text(dbInfo.version)}</strong>${dbInfo.format==='coding-box'?'Kodierversion':'Formatversion'}</div></div><p class="help">${text(dbName)} · ${dbInfo.direct?'Direktansicht in Dateireihenfolge. Die Datei bleibt unverändert. Nach dem Neuladen erneut auswählen. Bearbeitung, Auswertungen und Formatwechsel sind hier nicht verfügbar. Die vollständige Integritätsprüfung über „Datenbank prüfen“ starten.':'Stand lokal im Browser gesichert.'}</p>`:'<p>Noch keine Datenbank geöffnet.</p>';for(const node of el.querySelectorAll('[data-copy-only]'))node.hidden=!!dbInfo?.direct;el.querySelector('#db-work').hidden=!dbInfo;el.querySelector('#db-inspection').hidden=!dbInfo;el.querySelector('#db-inspect-version').disabled=dbInfo?.format!=='coding-box';if(dbInfo?.format==='coding-box'){el.querySelector('#db-inspect-version').value=dbInfo.version;el.querySelector('#db-version').value=dbInfo.version;}el.querySelector('#db-group').innerHTML='<option value="">Alle Gruppen</option>'+(dbInfo?.groups||[]).map(g=>`<option value="${text(g.group)}">${text(g.group)} (${g.people})</option>`).join('');if([...el.querySelector('#db-group').options].some(o=>o.value===selectedGroup))el.querySelector('#db-group').value=selectedGroup;inspectPage=0;return inspect();};setSummary();
  const handler=(id,fn)=>el.querySelector('#'+id).onclick=()=>ctx.action(async()=>{
    try{await cancellable(el,ctx,fn,setSummary)();}
    finally{
      // The generic busy state restores the old controls. Use the current page.
      updateNavigation();
      databaseExcelCapabilities(el,dbInfo);
    }
  });
  handler('db-new',async signal=>{
    await replaceDatabase(ctx,'new-db',{creator:'Browser'},'Testcenter-Output.sqlite',{signal});
    await setSummary();
  });
  for(const [id,key]of [['db-restore','latest'],['db-backup','backup']])handler(id,async signal=>{
    const snapshot=await get(key);
    if(!snapshot)throw new Error('Kein gespeicherter Browserstand vorhanden.');
    await replaceDatabase(ctx,'open-db',{bytes:snapshot.bytes},snapshot.name,{rotate:key==='backup',signal});
    await setSummary();
  });
  const openDatabase=async({bytes,file,name,codingVersion='v3'})=>{
    await replaceDatabase(ctx,'open-db',file?{file}:{bytes},name,{version:codingVersion});
    await setSummary();
    return dbInfo;
  };
  // The enclosing MCP app can hand over an owned artifact without a file chooser.
  el.querySelector('#db-file').iqbOpenDatabase=openDatabase;
  el.querySelector('#db-open-mode').onchange=()=>{el.querySelector('#db-file').value='';};
  el.querySelector('#db-file').onchange=()=>ctx.action(async()=>{const file=el.querySelector('#db-file').files[0];if(!file)return;
    const mode=el.querySelector('#db-open-mode').value;
    const direct=mode==='direct'||(mode==='auto'&&file.size>=2**30);
    const progress=document.createElement('p');
    progress.setAttribute('role','status');
    progress.textContent='Datenbank wird geöffnet …';
    el.querySelector('#db-summary').before(progress);
    try{
      if(direct)await openDatabase({file,name:file.name});
      else await openDatabase({bytes:new Uint8Array(await file.arrayBuffer()),name:file.name});
    }finally{progress.remove();}
  });
  handler('db-import',async signal=>{const files=el.querySelector('#db-import-files').files;if(!files.length)throw new Error('Bitte Dateien zum Import auswählen.');dbInfo=await ctx.task('db-import',{files:await ctx.fileData(files),merge:el.querySelector('#db-merge').value==='merge',windows:el.querySelector('#db-merge').value==='windows',options:{encoding:el.querySelector('#db-encoding').value}});await saveDatabase(ctx,signal);setSummary();ctx.notify('Import abgeschlossen und lokal gesichert.');});
  handler('db-import-sizes',async signal=>{const file=el.querySelector('#db-sizes').files[0];if(!file)throw new Error('Bitte eine JSON-Datei mit Testheftgrößen auswählen.');dbInfo=await ctx.task('db-sizes',{sizes:JSON.parse(await file.text())});await saveDatabase(ctx,signal);setSummary();});
  handler('db-save',async signal=>{if(!dbInfo.direct)await saveDatabase(ctx,signal);ctx.download(dbSnapshot,dbName);ctx.notify('SQLite-Datenbank heruntergeladen.');});
  for(const [id,format,name]of [['db-save-windows','windows','Testcenter-Output-Windows.sqlite'],['db-save-browser','browser','Browser-Tools.sqlite'],['db-save-coding','coding-box','Coding-Box.sqlite']])handler(id,async()=>{if(dbInfo.direct&&format==='coding-box')return ctx.download(dbSnapshot,name);ctx.download(await ctx.task('db-save',{format,allowCodingChanges:el.querySelector('#db-apply-coding').checked}),name);});
  el.querySelector('#db-version').onchange=()=>ctx.action(async()=>{dbInfo=await ctx.task('db-version',{version:el.querySelector('#db-version').value});setSummary();});
  handler('db-check',async()=>{const result=await ctx.task('db-check');el.querySelector('#db-check-result').innerHTML=`<h3>${result.ok?'✓ Keine Fehler gefunden':'Prüfung: Auffälligkeiten gefunden'}</h3><pre>${text(stringifyJSON(result,null,2))}</pre>`;});
  handler('db-export',async()=>{const format=el.querySelector('#format').value,selection=exportOptions(el);
   if(format==='xlsx')databaseExcelOptions=Object.fromEntries(Object.keys(databaseExcelOptions).map(key=>[key,selection[key]]));
   const bytes=await ctx.task('db-export',{format,group:el.querySelector('#db-group').value||null,options:selection});outputs(el,{[filename(format)]:bytes},ctx,'Auswertung aus der Datenbank erzeugt.');});
  return ()=>{restoreDatabaseExcelOptions(el,dbInfo);setSummary();};
}
function mountTestcenter(el,ctx){const connected=!!client?.token;el.innerHTML=`<div class="eyebrow">TESTCENTER</div><h2>Mit einem Testcenter arbeiten</h2><p>Inhalte, Antworten, Logs und Reviews aus einem Arbeitsbereich abrufen. Zugangsdaten können auf Wunsch in diesem Browser gespeichert werden. Sitzungsschlüssel gelten nur während der Verbindung.</p><form id="tc-login" ${connected?'hidden':''}><div class="form-grid">${field('tc-url','Serveradresse','https://')}${field('tc-name','Benutzername')}${field('tc-password','Kennwort','','password')}</div><label class="check"><input id="tc-remember" type="checkbox"> Zugangsdaten in diesem Browser merken (einschließlich Kennwort)</label><button id="tc-connect" class="primary" type="submit">Verbinden</button><button id="tc-forget" type="button">Gespeicherten Zugang löschen</button></form><div id="tc-connected" ${connected?'':'hidden'}><div class="button-row"><span id="tc-server">${text(client?.base||'')}</span><button id="tc-disconnect">Verbindung trennen</button></div><label>Arbeitsbereich<select id="tc-workspace">${workspaces.map(w=>`<option value="${text(w.id)}" ${String(w.id)===String(client?.workspace)?'selected':''}>${text(w.name)}</option>`).join('')}</select></label><label>Antwortkonvertierung<select id="tc-compatibility"><option value="extended">Erweitert: ursprüngliche Werte erhalten</option><option value="windows">Windows (32-Bit-Profil): deutsche Werte, Zeitzone Berlin</option><option value="windows64">Windows-Konverter (64-Bit): deutsche Werte, Zeitzone Berlin</option></select></label><p class="help">Für Originalwerte das zum Referenzprozess passende Windows-Profil wählen. <a href="/equivalence.html" target="_blank" rel="noreferrer">Prüfumfang ansehen</a>.</p><h3>Ergebnisgruppen</h3><label class="check"><input id="tc-all-groups" type="checkbox" checked> Alle Gruppen auswählen</label><div id="tc-groups" class="group-list"></div><p id="tc-selection" class="help" role="status"></p>${options()}<section id="tc-direct-history" hidden><label class="check"><input id="tc-append-direct" type="checkbox" checked> Vorherige direkte Daten wie Windows mitführen</label><p class="help">Ein direkter Windows-Excel-Export enthält auch vorher eingelesene Personen. Dieser Zwischenstand gilt bis zum Neuladen der Anwendung. Für einen unabhängigen Export die Option ausschalten oder hier neu beginnen.</p><button id="tc-clear-direct">Direkten Datenbestand leeren</button></section><div class="button-row"><button id="tc-data" class="primary">Antworten und Logs abrufen</button><button id="tc-db">In Browserdatenbank übernehmen</button><button id="tc-reviews">Reviews als Excel</button></div><div class="button-row"><button id="tc-response-csv">Original-Antwort-CSV</button><button id="tc-log-csv">Original-Log-CSV</button></div><h3>Inhalte und Testheftgrößen</h3><div class="button-row"><button id="tc-content">Inhalte mit Index als ZIP</button><button id="tc-sizes">Testheftgrößen als JSON</button></div></div><div id="outputs" class="outputs"></div>`;
  const syncGroups=()=>{const boxes=[...el.querySelectorAll('[data-group]')],count=boxes.filter(b=>b.checked).length,all=el.querySelector('#tc-all-groups');all.checked=boxes.length>0&&count===boxes.length;all.indeterminate=count>0&&count<boxes.length;all.disabled=!boxes.length;el.querySelector('#tc-selection').textContent=`${count} von ${boxes.length} Gruppen ausgewählt.`;};
  const drawGroups=()=>{el.querySelector('#tc-groups').innerHTML=groups.map((g,i)=>`<label class="check"><input type="checkbox" data-group="${i}" checked>${text(g.groupLabel||g.groupName)} <small>${g.bookletsStarted||0} gestartete Testhefte</small></label>`).join('')||'<p class="help">Keine Ergebnisgruppen vorhanden.</p>';el.querySelectorAll('[data-group]').forEach(b=>b.onchange=syncGroups);syncGroups();};drawGroups();
  const selected=()=>{const list=Array.from(el.querySelectorAll('[data-group]:checked')).map(n=>groups[Number(n.dataset.group)].groupName);if(!list.length)throw new Error('Bitte mindestens eine Ergebnisgruppe auswählen.');return list;};
  const operation=fn=>ctx.action(()=>cancellable(el,ctx,async signal=>{aborter=new AbortController();if(client)client.signal=aborter.signal;try{await fn(signal);}catch(error){if(error.status===401){const url=client?.base.replace(/\/api$/,'')||el.querySelector('#tc-url').value,name=el.querySelector('#tc-name').value;client?.disconnect();groups=[];workspaces=[];mountTestcenter(el,ctx);el.querySelector('#tc-url').value=url;el.querySelector('#tc-name').value=name;}throw error;}})());
  const handler=(id,fn)=>el.querySelector('#'+id).onclick=()=>operation(fn);
  handler('tc-connect',async()=>{const credentials={url:el.querySelector('#tc-url').value,name:el.querySelector('#tc-name').value,password:el.querySelector('#tc-password').value,remember:el.querySelector('#tc-remember').checked};client=new TestcenterClient(el.querySelector('#tc-url').value,{signal:aborter.signal,onProgress:(p,label)=>ctx.notify(label||`Anfrage wird verarbeitet … ${Math.round(p*100)} %`)});try{workspaces=await client.login(el.querySelector('#tc-name').value,el.querySelector('#tc-password').value);}finally{el.querySelector('#tc-password').value='';}await put('testcenter-access',{url:credentials.url,name:credentials.name,password:credentials.remember?credentials.password:'',remember:credentials.remember});if(!workspaces.length){client.disconnect();throw new Error('Der Account hat keinen Arbeitsbereich mit Administrationszugriff.');}client.workspace=workspaces[0].id;groups=await client.groups();mountTestcenter(el,ctx);ctx.notify('Testcenter verbunden.');});
  el.querySelector('#tc-name').setAttribute('autocomplete','username');el.querySelector('#tc-login').onsubmit=e=>{e.preventDefault();el.querySelector('#tc-connect').click();};el.querySelector('#tc-connect').type='button';el.querySelector('#tc-forget').onclick=()=>ctx.action(async()=>{await put('testcenter-access',{});el.querySelector('#tc-name').value='';el.querySelector('#tc-url').value='https://';el.querySelector('#tc-password').value='';el.querySelector('#tc-remember').checked=false;ctx.notify('Gespeicherter Zugang gelöscht.');});get('testcenter-access').then(saved=>{if(!saved||connected||!el.isConnected)return;for(const [id,key]of [['tc-url','url'],['tc-name','name'],['tc-password','password']])if(saved[key]&&!el.querySelector('#'+id).value.replace(/^https:\/\/$/,''))el.querySelector('#'+id).value=saved[key];el.querySelector('#tc-remember').checked=!!saved.remember;}).catch(e=>ctx.notify(e?.message||'Browser-Speicherung unterbrochen',true));
  handler('tc-disconnect',async()=>{try{await client?.logout();}catch(error){error.message='Lokal getrennt. Die Serversitzung konnte nicht beendet werden: '+error.message;throw error;}finally{client=null;groups=[];workspaces=[];mountTestcenter(el,ctx);}ctx.notify('Verbindung getrennt und Serversitzung beendet.');});
  el.querySelector('#tc-workspace').onchange=()=>operation(async()=>{const previous=client.workspace;client.workspace=el.querySelector('#tc-workspace').value;try{const nextGroups=await client.groups();groups=nextGroups;drawGroups();}catch(error){client.workspace=previous;el.querySelector('#tc-workspace').value=String(previous);throw error;}});el.querySelector('#tc-all-groups').onchange=e=>{el.querySelectorAll('[data-group]').forEach(c=>c.checked=e.target.checked);syncGroups();};
  handler('tc-data',async()=>{const data=await client.results(selected()),format=el.querySelector('#format').value,windows=windowsSelection(el.querySelector('#tc-compatibility').value);await ctx.task('dto',{...data,nativeGUI:true,windows,directXlsx:!!windows&&format==='xlsx',appendDirect:el.querySelector('#tc-append-direct').checked});const sizes=['sessions','session-xlsx','windows-sessions'].includes(format)?await client.bookletSizes():{};const bytes=await ctx.task('export-data',{format,options:{...exportOptions(el),windowsGUI:!!windowsSelection(el.querySelector('#tc-compatibility').value)},sizes});outputs(el,{[filename(format)]:bytes},ctx,'Testcenter-Daten abgerufen und verarbeitet.');});
  const syncDirectHistory=()=>{el.querySelector('#tc-direct-history').hidden=!windowsSelection(el.querySelector('#tc-compatibility').value)||el.querySelector('#format').value!=='xlsx';};el.querySelector('#tc-compatibility').addEventListener('change',syncDirectHistory);el.querySelector('#format').addEventListener('change',syncDirectHistory);syncDirectHistory();
  handler('tc-clear-direct',async()=>{await ctx.task('clear-direct');ctx.notify('Direkter Datenbestand geleert.');});
  handler('tc-db',async signal=>{const data=await client.results(selected());if(!dbInfo)await replaceDatabase(ctx,'new-db',{},'Testcenter-Output.sqlite',{signal});await ctx.task('dto',{...data,nativeGUI:true,windows:windowsSelection(el.querySelector('#tc-compatibility').value)});dbInfo=await ctx.task('db-import',{windows:windowsSelection(el.querySelector('#tc-compatibility').value)});const sizes=await client.bookletSizes();dbInfo=await ctx.task('db-sizes',{sizes});await saveDatabase(ctx,signal);ctx.notify('Antworten und Logs in der Browserdatenbank gesichert.');});
  handler('tc-reviews',async()=>{const windows=windowsSelection(el.querySelector('#tc-compatibility').value);const bytes=await ctx.task('reviews',{reviews:await client.reviews(selected(),{windows,onWarning:message=>ctx.notify(message,true)}),options:{windows}});outputs(el,{'Reviews.xlsx':bytes},ctx,'Reviews als Excel-Datei erzeugt.');});
  for(const [id,kind]of [['tc-response-csv','response'],['tc-log-csv','log']])handler(id,async()=>outputs(el,{[kind+'.csv']:await client.rawCSV(kind,selected(),{windows:windowsSelection(el.querySelector('#tc-compatibility').value)})},ctx,'Original-CSV abgerufen.'));
  handler('tc-content',async()=>outputs(el,{'Testcenter-Inhalte.zip':await client.content({windows:windowsSelection(el.querySelector('#tc-compatibility').value),workspaceName:el.querySelector('#tc-workspace').selectedOptions[0]?.textContent||''})},ctx,'Testcenter-Inhalte mit Index heruntergeladen.'));
  handler('tc-sizes',async()=>outputs(el,{'BookletSizes.json':new TextEncoder().encode(stringifyJSON(await client.bookletSizes(),null,2))},ctx,'Testheftgrößen ermittelt.'));
}
