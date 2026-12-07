import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import {native} from './native-snapshot.js';
import {openCodingFile} from '../src/file-coding-box.js';
import {OutputDatabase} from '../src/database.js';
import {databasePage} from '../src/database-view.js';

const SQL=await initSqlJs();
const open=bytes=>openCodingFile({size:bytes.length,slice:(a,b)=>bytes.slice(a,b)},chunk=>chunk);

test('direct inspection matches the working copy across versions, filters, Int64 and log pages',async()=>{
  const source=new SQL.Database(native());
  source.run(`
    UPDATE persons SET "group"='Ü_100%';
    UPDATE response SET code_v3=9007199254740993,value=NULL WHERE id=50;
    UPDATE response SET value='',subform='Teil',status_v2=NULL WHERE id=52;
    CREATE TABLE bookletlog(bookletid,key,parameter,ts);
    INSERT INTO bookletlog VALUES(30,'start',NULL,-9223372036854775808);
    CREATE TABLE unitlog(unitid,key,parameter,ts);
    INSERT INTO unitlog VALUES(40,'end','ok',9223372036854775807);`);
  const bytes=source.export();source.close();
  const direct=await open(bytes),copy=new OutputDatabase(SQL,bytes);
  try{
    assert.equal(direct.check().ok,true);
    for(const version of ['v1','v2','v3']){
      direct.setVersion(version);copy.setVersion(version);
      for(const options of [{},{search:'ü_100%',unit:'ALIAS'},{search:'%'},{search:"' OR 1"},
        {pageSize:1,page:1},{pageSize:500},{group:'other'},{mode:'logs'},
        {mode:'logs',pageSize:1,page:1},{mode:'logs',unit:'alias'}]){
        assert.deepEqual(direct.page(options),databasePage(copy.people(options.group??null),options));
      }
    }
    assert.throws(()=>direct.setVersion('invalid'));
  }finally{direct.close();copy.close();}
});

test('failed opens leave a previous snapshot readable, optional logs may be absent',async()=>{
  const previous=await open(native()),source=new SQL.Database(native());
  try{
    source.run('INSERT INTO workspace VALUES(8,1,NULL)');
    await assert.rejects(open(source.export()),/genau eines/);
    assert.equal(previous.page({}).total,3);
    assert.equal(previous.page({mode:'logs'}).total,0);
    await assert.rejects(open(new Uint8Array(4096)),/Coding-Box|database/);
  }finally{previous.close();source.close();}
});

test('reject missing required fields and broken links, allow absent version fields',async()=>{
  for(const [sql,error] of [
    ['ALTER TABLE response DROP COLUMN value',/response\.value/],
    ['ALTER TABLE persons DROP COLUMN "group"',/persons\.group/],
    ['CREATE TABLE unitlog(unitid,key,ts)',/unitlog\.parameter/],
    ['ALTER TABLE persons DROP COLUMN workspace_id',/persons\.workspace_id/],
    ['UPDATE persons SET workspace_id=NULL',/persons\.workspace_id/],
    ['UPDATE workspace SET id=NULL',/workspace\.id/],
    ['INSERT INTO persons(id,workspace_id) VALUES(11,8)',/persons\.workspace_id/],
    ['UPDATE response SET unitid=999',/response\.unitid/],
    ['UPDATE booklet SET infoid=999',/Zuordnung/]
  ]){
    const db=new SQL.Database(native());
    try{db.run(sql);await assert.rejects(open(db.export()),error);}
    finally{db.close();}
  }
  const db=new SQL.Database(native());
  db.run('ALTER TABLE response DROP COLUMN score_v3; CREATE TABLE bookletlog(bookletid,key,parameter,ts); INSERT INTO bookletlog VALUES(999,1,2,3)');
  const view=await open(db.export());db.close();
  try{
    assert.equal(view.page({}).total,3);
    assert.throws(()=>view.page({mode:'logs'}),/bookletlog\.bookletid/);
    assert.throws(()=>view.check(),/bookletlog\.bookletid/);
  }finally{view.close();}
});

test('filter, page and version changes read only selected payloads across gapped rowids',async()=>{
  const db=new SQL.Database(native());
  db.run(`
    UPDATE response SET rowid=-10 WHERE variableid='b';
    UPDATE response SET rowid=9007199254740993 WHERE variableid='c';
    INSERT INTO unit VALUES(41,30,'other','other');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<6000)
    INSERT INTO response(rowid,unitid,variableid,value,status,subform)
      SELECT i+10,41,'filler',printf('%03500d',i),3,'' FROM n;`);
  const bytes=db.export();db.close();
  assert.ok(bytes.length>16*1024*1024);
  let read=0;
  const view=await openCodingFile({size:bytes.length,slice:(a,b)=>bytes.subarray(a,b)},chunk=>{
    read+=chunk.length;return chunk;
  });
  try{
    read=0;
    assert.deepEqual(view.page({unit:'alias'}).rows.map(r=>r.variable),['b','a','c']);
    view.setVersion('v1');
    assert.equal(view.page({unit:'alias',page:2,pageSize:1}).rows[0].variable,'c');
    assert.equal(view.page({unit:'other',page:5999,pageSize:1}).total,6000);
    assert.equal(view.page({search:'001',page:6002,pageSize:1}).rows[0].variable,'c');
    assert.ok(read<4*1024*1024,'unexpected source scan: '+read+' bytes');
  }finally{view.close();}
});
