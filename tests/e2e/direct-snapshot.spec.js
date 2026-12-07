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

async function database(page){
  await page.goto('/');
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
