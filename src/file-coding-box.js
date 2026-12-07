import {openFile} from './sqlite-file.js';
import {codingResponse} from './coding-box-database.js';
import {exactTime} from './timestamps.js';

export async function openCodingFile(file,read){
  const db=await openFile(file,read);
  try{return new FileCodingBox(db);}
  catch(error){db.close();throw error;}
}

const required={
  workspace:['id','name'],persons:['id','workspace_id','group','login','code'],
  bookletinfo:['id','name'],booklet:['id','personid','infoid'],
  unit:['id','bookletid','name','alias'],
  response:['unitid','variableid','value','status','subform'],
  bookletlog:['bookletid','key','parameter','ts'],unitlog:['unitid','key','parameter','ts']
};

class FileCodingBox {
  direct=true;
  indexes=new Map();
  constructor(db){
    this.db=db;
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-8192');
    this.tables=new Set(db.selectValues("SELECT name FROM main.sqlite_schema WHERE type='table'"));
    if(!['workspace','persons','bookletinfo','booklet','unit','response'].every(t=>this.tables.has(t)))
      throw Error('Die Direktansicht unterstützt nur SQLite-Sicherungen der Coding-Box.');
    for(const [table,columns] of Object.entries(required)){
      if(!this.tables.has(table))continue; // Both log tables are optional.
      const fields=new Set(db.selectValues("SELECT name FROM pragma_table_info('"+table+"','main')"));
      for(const column of columns){
        if(!fields.has(column))throw Error('Pflichtspalte fehlt: '+table+'.'+column);
      }
      if(table==='response')this.fields=fields;
    }
    const workspaces=db.selectObjects('SELECT id,name FROM main.workspace LIMIT 2');
    if(workspaces.length!==1)throw Error('Eine Sicherung genau eines Coding-Box-Arbeitsbereichs verwenden.');
    if(workspaces[0].id==null||db.selectValue(
      'SELECT EXISTS(SELECT 1 FROM main.persons WHERE workspace_id IS NOT (SELECT id FROM main.workspace))'))
      throw Error('Ungültige Arbeitsbereichszuordnung: persons.workspace_id muss mit workspace.id übereinstimmen.');
    db.createFunction('fold',(_ctx,s)=>String(s).toLowerCase());
    db.exec(`
      CREATE TEMP TABLE readers(id INTEGER PRIMARY KEY,grp,login,code,needle);
      INSERT INTO readers SELECT id,"group",login,coalesce(code,''),
        fold("group"||' '||login||' '||coalesce(code,'')) FROM main.persons;
      CREATE TEMP TABLE titles(id INTEGER PRIMARY KEY,name);
      INSERT INTO titles SELECT id,name FROM main.bookletinfo;
      CREATE TEMP TABLE books(id INTEGER PRIMARY KEY,person,title);
      INSERT INTO books SELECT b.id,b.personid,t.name FROM main.booklet b
        JOIN temp.titles t ON t.id=b.infoid;
      CREATE TEMP TABLE tasks(id INTEGER PRIMARY KEY,book,name,needle);
      INSERT INTO tasks SELECT id,bookletid,name,fold(name||' '||coalesce(nullif(alias,''),name)) FROM main.unit;`);
    if(db.selectValue(`SELECT
      EXISTS(SELECT 1 FROM main.booklet b LEFT JOIN temp.books t ON b.id=t.id WHERE t.id IS NULL)
      OR EXISTS(SELECT 1 FROM temp.books b LEFT JOIN temp.readers p ON b.person=p.id WHERE p.id IS NULL)
      OR EXISTS(SELECT 1 FROM temp.tasks u LEFT JOIN temp.books b ON u.book=b.id WHERE b.id IS NULL)`))
      throw Error('Fehlende Zuordnung von Testheft, Aufgabe oder Testperson.');
    const count=t=>db.selectValue('SELECT count(*) FROM main.'+t);
    this.info={format:'coding-box',direct:true,version:'v3',workspace:workspaces[0].id,
      workspace_name:workspaces[0].name,people:count('persons'),booklets:count('booklet'),
      units:count('unit'),responses:this.index('response').total,native_tables:this.tables.size,
      groups:db.selectObjects('SELECT grp AS "group",count(*) people FROM temp.readers GROUP BY grp')};
  }
  close(){this.db.close();}
  summary(){return this.info;}
  setVersion(version){
    if(!['v1','v2','v3'].includes(version))throw Error('Kodierversion v1, v2 oder v3 angeben.');
    this.info.version=version;
    return this.summary();
  }
  // The VFS opens main read-only. Only temporary tables are writable.
  // Keep source rowids (including gaps) and owner IDs, never the payloads.
  // Log indexes are built only when logs or the integrity check are requested.
  index(table){
    if(this.indexes.has(table))return this.indexes.get(table);
    const book=table==='bookletlog',parent=book?'bookletid':'unitid';
    const owners=book?'temp.books':'temp.tasks',map='temp.idx_'+table;
    this.db.exec('CREATE TEMP TABLE IF NOT EXISTS '+map+'(rid INTEGER PRIMARY KEY,owner); DELETE FROM '+map);
    this.db.exec('INSERT INTO '+map+' SELECT rowid,'+parent+' FROM main.'+table+' ORDER BY rowid');
    if(this.db.selectValue('SELECT EXISTS(SELECT 1 FROM '+map+' WHERE owner IS NULL OR owner NOT IN (SELECT id FROM '+owners+'))'))
      throw Error('Fehlende Zuordnung in '+table+'.'+parent);
    const index={map,total:this.db.selectValue('SELECT count(*) FROM '+map)};
    this.indexes.set(table,index);
    return index;
  }
  // Cache one ordered hit list per source. Changing page or coding version
  // reuses it. A different filter scans only the compact in-memory index.
  matches(table,filters,params){
    const index=this.index(table);
    if(!filters.length)return index;
    const key=JSON.stringify([filters,params]);
    if(index.key===key)return index.hits;
    const book=table==='bookletlog',map='temp.hits_'+table;
    const owners=book?'b.id FROM temp.books b':'u.id FROM temp.tasks u JOIN temp.books b ON b.id=u.book';
    index.key=null;
    this.db.exec('CREATE TEMP TABLE IF NOT EXISTS '+map+'(rid INTEGER PRIMARY KEY); DELETE FROM '+map);
    this.db.exec({sql:'INSERT INTO '+map+' SELECT rid FROM '+index.map+' WHERE owner IN (SELECT '+owners+
      ' JOIN temp.readers p ON p.id=b.person WHERE '+filters.join(' AND ')+')',bind:params});
    index.hits={map,total:this.db.selectValue('SELECT count(*) FROM '+map)};
    index.key=key;
    return index.hits;
  }
  check(){
    for(const table of ['bookletlog','unitlog'])if(this.tables.has(table))this.index(table);
    const integrity=this.db.selectObjects('PRAGMA main.integrity_check');
    return {ok:integrity.length===1&&integrity[0].integrity_check==='ok',integrity,foreignKeys:[],duplicates:[],units:[]};
  }
  page({mode='responses',search='',unit='',group='',page=0,pageSize=100}){
    page=Math.max(0,Math.floor(Number(page)||0));
    pageSize=Math.max(1,Math.min(100,Math.floor(Number(pageSize)||100)));
    const logs=mode==='logs',version=this.info.version;
    const filters=[],params=[];
    if(group){filters.push('p.grp=?');params.push(group);}
    if(search){filters.push('instr(p.needle,?)');params.push(search.toLowerCase());}
    if(unit){filters.push('instr(u.needle,?)');params.push(unit.toLowerCase());}
    const sources=logs?['bookletlog','unitlog'].filter(t=>this.tables.has(t)&&!(unit&&t==='bookletlog')):['response'];
    const queries=sources.map(table=>{
      const book=table==='bookletlog';
      const {map,total}=this.matches(table,filters,params);
      // Limit before joining the source, even on late pages of a sparse match.
      const from=' FROM (SELECT rid FROM '+map+' ORDER BY rid LIMIT ? OFFSET ?) m'+
        ' CROSS JOIN main.'+table+' r ON r.rowid=m.rid'+
        (book?'':' CROSS JOIN temp.tasks u ON u.id=r.unitid')+
        ' CROSS JOIN temp.books b ON b.id='+(book?'r.bookletid':'u.book')+
        ' CROSS JOIN temp.readers p ON p.id=b.person';
      const base='p.grp AS "group",p.login,p.code AS personCode,b.title AS booklet,'+(book?"''":'u.name')+' AS unit';
      const columns=logs?(book?"'Testheft'":"'Aufgabe'")+" AS scope,r.ts,r.key,coalesce(r.parameter,'') AS parameter":
        'r.variableid,r.value,r.subform,r.status,'+['status_'+version,'code_'+version,'score_'+version]
          .map(key=>this.fields.has(key)?'r.'+key:'NULL AS '+key).join(',');
      return {total,select:'SELECT '+base+','+columns+from+' ORDER BY m.rid'};
    });
    const rows=[];
    let offset=page*pageSize;
    for(const {select,total} of queries){
      if(offset>=total){offset-=total;continue;}
      for(const r of this.db.selectObjects(select,[pageSize-rows.length,offset])){
        if(logs)rows.push({...r,ts:exactTime(r.ts)});
        else {
          const {id,...answer}=codingResponse(r,version);
          const {group,login,personCode,booklet,unit,subform}=r;
          rows.push({group,login,personCode,booklet,unit,subform:subform||'',variable:id,...answer});
        }
      }
      offset=0;
      if(rows.length===pageSize)break;
    }
    return {mode,total:queries.reduce((n,q)=>n+q.total,0),page,pageSize,rows};
  }
}
