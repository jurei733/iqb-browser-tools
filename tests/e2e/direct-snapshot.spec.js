import {test,expect} from '@playwright/test';
import {mkdtemp,open,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import initSqlJs from 'sql.js';
import {native} from '../native-snapshot.js';

test.use({trace:'off'});

// Move the response root to byte 2^32. Describe the intervening sparse
// pages in SQLite's freelist, excluding its reserved lock page. Only the
// small database and ~4 MiB of freelist trunks occupy disk space.
async function largeSnapshot(path){
  const SQL=await initSqlJs(),db=new SQL.Database(native());
  const size=4096,last=2**32/size+1,lock=2**30/size+1;
  const scalar=sql=>db.exec(sql)[0].values[0][0];
  expect(scalar('PRAGMA page_size')).toBe(size);
  expect(scalar('PRAGMA freelist_count')).toBe(0);
  const root=scalar("SELECT rootpage FROM sqlite_master WHERE name='response'");
  db.run("PRAGMA writable_schema=ON; UPDATE sqlite_master SET rootpage="+last+" WHERE name='response'");
  const bytes=Buffer.from(db.export());db.close();
  const first=bytes.length/size+1;
  bytes.writeUInt32BE(last,28);
  bytes.writeUInt32BE(first,32);
  bytes.writeUInt32BE(last-first,36);
  const file=await open(path,'wx');
  try{
    await file.write(bytes);
    await file.write(bytes.subarray((root-1)*size,root*size),0,size,(last-1)*size);
    // One trunk followed by at most 1016 leaf pages. Reuse the old
    // root as a free leaf in the first trunk.
    for(let trunk=first;trunk<last;){
      const block=Buffer.alloc(size);
      let next=trunk+1,n=0;
      if(trunk===first)block.writeUInt32BE(root,8+4*n++);
      while(next<last&&n<1016){
        if(next!==lock)block.writeUInt32BE(next,8+4*n++);
        next++;
      }
      if(next===lock)next++;
      block.writeUInt32BE(next===last?0:next,0);
      block.writeUInt32BE(n,4);
      await file.write(block,0,size,(trunk-1)*size);
      trunk=next;
    }
  }finally{await file.close();}
}

async function database(page,url='/'){
  await page.goto(url);
  await page.getByRole('button',{name:'itc-ToolBox',exact:true}).click();
  await page.getByRole('button',{name:/Antwortdatenbank/}).click();
}

test('direct view is optional for small files and preserves the original download',async({page})=>{
  await database(page);
  const buffer=Buffer.from(native());
  await page.selectOption('#db-open-mode','direct');
  await page.setInputFiles('#db-file',{name:'sample.sqlite',mimeType:'application/octet-stream',buffer});
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
  await expect(page.locator('#db-export')).toBeHidden();
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#db-save')]);
  expect(await readFile(await download.path())).toEqual(buffer);
  await page.selectOption('#db-open-mode','auto');
  await page.setInputFiles('#db-file',{name:'copy.sqlite',mimeType:'application/octet-stream',buffer});
  await expect(page.locator('#db-export')).toBeVisible();
});

test.describe('large local file',()=>{
  test('normal file selection reads a response page beyond 4 GiB',async({page,browserName})=>{
    test.skip(browserName!=='chromium'||process.platform==='win32','Local sparse file test on Unix Chromium');
    const dir=await mkdtemp(join(tmpdir(),'snapshot-'));
    try{
      const path=join(dir,'large.sqlite');
      await largeSnapshot(path);
      await database(page);
      await page.setInputFiles('#db-file',path);
      await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
      await expect(page.locator('#db-table')).toContainText('Zitat');
      await page.selectOption('#db-inspect-version','v2');
      await expect(page.locator('#db-page-status')).toContainText('· v2');
      await page.click('#db-check');
      await expect(page.locator('#db-check-result')).toContainText('Keine Fehler gefunden');
    }finally{await rm(dir,{recursive:true});}
  });
});

async function selectSnapshot(page,mode,name,bytes=native()){
  await page.selectOption('#db-open-mode',mode);
  await page.setInputFiles('#db-file',{name,mimeType:'application/octet-stream',buffer:Buffer.from(bytes)});
  await expect(page.locator('#db-summary')).toContainText(name);
}

for(const replacement of ['new','copy']){
  test('restore browser-only edits after direct view and '+replacement,async({page})=>{
    await database(page);
    await page.click('#db-new');
    await page.setInputFiles('#db-import-files','public/examples/Antworten-Logs.json');
    await page.click('#db-import');
    await expect(page.locator('#db-summary')).toContainText('6Antworten');
    await selectSnapshot(page,'direct','view.sqlite');
    if(replacement==='new')await page.click('#db-new');
    else await selectSnapshot(page,'copy','replacement.sqlite');
    await expect(page.locator('#db-summary')).toContainText(replacement==='new'?'0Antworten':'3Antworten');
    await page.click('#db-restore');
    await page.click('#db-backup');
    await expect(page.locator('#db-summary')).toContainText('6Antworten');
    await expect(page.locator('#db-page-status')).toContainText('von 6 Antworten');
    await page.click('#db-backup');
    await expect(page.locator('#db-summary')).toContainText(replacement==='new'?'0Antworten':'3Antworten');
  });
}

test('an aborted backup keeps the direct view and both stored copies',async({page})=>{
  await database(page);
  await selectSnapshot(page,'copy','first.sqlite');
  await selectSnapshot(page,'copy','second.sqlite');
  await selectSnapshot(page,'direct','view.sqlite');
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      const request=put.call(this,value,key);
      if(key==='backup'){
        IDBObjectStore.prototype.put=put;
        this.transaction.abort();
      }
      return request;
    };
  });
  await page.click('#db-new');
  await expect(page.locator('#notice.error')).toBeVisible();
  await expect(page.locator('#db-summary')).toContainText('view.sqlite');
  await page.selectOption('#db-inspect-version','v1');
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten · v1');
  await page.click('#db-restore');
  await expect(page.locator('#db-summary')).toContainText('second.sqlite');
  await page.click('#db-backup');
  await expect(page.locator('#db-summary')).toContainText('first.sqlite');
});

test('Vite serves the SQLite worker on cold start and restart',async({page,browserName})=>{
  test.skip(browserName!=='chromium','One development server smoke test');
  const {createServer}=await import('vite');
  const cacheDir=await mkdtemp(join(process.cwd(),'node_modules','.vite-test-'));
  try{
    for(const start of ['cold','restart']){
      const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'error'});
      try{
        await server.listen();
        await database(page,server.resolvedUrls.local[0]);
        await selectSnapshot(page,'direct',start+'.sqlite');
        await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
        await page.goto('about:blank');
      }finally{await server.close();}
    }
  }finally{await rm(cacheDir,{recursive:true,force:true});}
});

test('a missing response value column is reported without replacing the open file',async({page})=>{
  await database(page);
  await selectSnapshot(page,'direct','good.sqlite');
  const SQL=await initSqlJs(),db=new SQL.Database(native());
  db.run('ALTER TABLE response DROP COLUMN value');
  const buffer=Buffer.from(db.export());db.close();
  await page.setInputFiles('#db-file',{name:'broken.sqlite',mimeType:'application/octet-stream',buffer});
  await expect(page.locator('#notice.error')).toContainText('response.value');
  await expect(page.locator('#db-summary')).toContainText('good.sqlite');
  await page.selectOption('#db-inspect-version','v2');
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten · v2');
  await expect(page.locator('#db-table')).toContainText('Zitat');
});

test('rapid filters skip superseded requests and display the last result',async({page})=>{
  await database(page);
  await selectSnapshot(page,'direct','filter.sqlite');
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
  await page.evaluate(()=>{
    const send=Worker.prototype.postMessage;
    window.searches=[];
    Worker.prototype.postMessage=function(message,...rest){
      if(message.op==='db-page')window.searches.push(message.args.search);
      return send.call(this,message,...rest);
    };
    for(const search of ['001','obsolete','absent']){
      document.querySelector('#db-search').value=search;
      document.querySelector('#db-filter').click();
    }
  });
  await expect(page.locator('#db-page-status')).toContainText('Keine passenden Einträge');
  const searches=await page.evaluate(()=>window.searches);
  expect(searches).not.toContain('obsolete');
  expect(searches.at(-1)).toBe('absent');
});

test('cancelling a queued replacement preserves the displayed, stored and downloaded copy',async({page})=>{
  await database(page);
  await selectSnapshot(page,'copy','older.sqlite');
  const original=Buffer.from(native());
  await selectSnapshot(page,'copy','original.sqlite',original);
  // Queue the replacement behind a real IndexedDB transaction. Release it
  // only after cancellation, so the test does not depend on disk speed.
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('iqb-toolbox-files');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const tx=open.result.transaction('files','readwrite');
      const store=tx.objectStore('files');
      tx.oncomplete=()=>open.result.close();
      window.holdWrite=true;
      function hold(){if(window.holdWrite)store.get('hold').onsuccess=hold;}
      hold();
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(value,key){
        const request=put.call(this,value,key);
        if(key==='latest'){
          IDBObjectStore.prototype.put=put;
          window.replacementQueued=true;
        }
        return request;
      };
      resolve();
    };
  }));
  try{
    await page.click('#db-new');
    await page.waitForFunction(()=>window.replacementQueued);
    await page.click('.cancel-job');
  }finally{await page.evaluate(()=>{window.holdWrite=false;});}
  await expect(page.locator('.cancel-job')).toHaveCount(0);
  await expect(page.locator('#db-summary')).toContainText('original.sqlite');
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
  // Read persistence without re-opening it. Restore would mask a stale worker,
  // while Save itself writes latest.
  const stored=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('iqb-toolbox-files');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const req=open.result.transaction('files').objectStore('files').get('latest');
      req.onsuccess=()=>resolve(req.result.name);
      req.onerror=()=>reject(req.error);
      open.result.close();
    };
  }));
  expect(stored).toBe('original.sqlite');
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#db-save')]);
  expect(download.suggestedFilename()).toBe('original.sqlite');
  expect(await readFile(await download.path())).toEqual(original);
  await page.click('#db-backup');
  await expect(page.locator('#db-summary')).toContainText('older.sqlite');
});

test('late cancellation after commit uses the newly committed database throughout',async({page})=>{
  await database(page);
  await selectSnapshot(page,'copy','before.sqlite');
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      if(key==='latest'){
        IDBObjectStore.prototype.put=put;
        this.transaction.addEventListener('complete',()=>{
          document.querySelector('.cancel-job').click();
          window.cancelledAfterCommit=true;
        });
      }
      return put.call(this,value,key);
    };
  });
  await page.click('#db-new');
  await page.waitForFunction(()=>window.cancelledAfterCommit);
  await expect(page.locator('.cancel-job')).toHaveCount(0);
  await expect(page.locator('#db-summary')).toContainText('0Antworten');
  await expect(page.locator('#db-page-status')).toContainText('Keine passenden Einträge');
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#db-save')]);
  expect(download.suggestedFilename()).toBe('Testcenter-Output.sqlite');
  const SQL=await initSqlJs(),db=new SQL.Database(await readFile(await download.path()));
  try{expect(db.exec("SELECT name FROM sqlite_master WHERE name='coding_job'")).toEqual([]);}
  finally{db.close();}
  await page.click('#db-backup');
  await expect(page.locator('#db-summary')).toContainText('before.sqlite');
  await expect(page.locator('#db-page-status')).toContainText('von 3 Antworten');
});

test('navigation follows the restored page in both directions',async({page})=>{
  await database(page);
  const SQL=await initSqlJs(),db=new SQL.Database(native());
  db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<150)
    INSERT INTO response(id,unitid,variableid,value,status,subform)
      SELECT 100+i,40,'extra'||i,'answer',3,'' FROM n`);
  const bytes=db.export();db.close();
  await selectSnapshot(page,'copy','many.sqlite',bytes);
  await selectSnapshot(page,'direct','few.sqlite');
  await expect(page.locator('#db-next')).toBeDisabled();
  await page.click('#db-restore');
  await expect(page.locator('#db-page-status')).toContainText('1–100 von 153');
  await page.click('#db-next');
  await expect(page.locator('#db-page-status')).toContainText('101–153 von 153');
  await expect(page.locator('#db-next')).toBeDisabled();
  await page.click('#db-prev');
  await expect(page.locator('#db-next')).toBeEnabled();
  await page.click('#db-new');
  await expect(page.locator('#db-next')).toBeDisabled();
  await expect(page.locator('#db-inspect-version')).toBeDisabled();
  await page.click('#db-backup');
  await expect(page.locator('#db-inspect-version')).toBeEnabled();
  await expect(page.locator('#db-next')).toBeEnabled();
});

test('direct view rejects a person from another workspace and retains the open file',async({page})=>{
  await database(page);
  await selectSnapshot(page,'direct','valid.sqlite');
  const SQL=await initSqlJs(),db=new SQL.Database(native());
  db.run('UPDATE persons SET workspace_id=999');
  const buffer=Buffer.from(db.export());db.close();
  await page.setInputFiles('#db-file',{name:'mixed.sqlite',mimeType:'application/octet-stream',buffer});
  await expect(page.locator('#notice.error')).toContainText('persons.workspace_id');
  await expect(page.locator('#db-summary')).toContainText('valid.sqlite');
  await page.click('#db-filter');
  await expect(page.locator('#db-table')).toContainText('Zitat');
});
