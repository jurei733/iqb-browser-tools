import initSqlJs from 'sql.js';
const SQL=await initSqlJs();
export function native(){const db=new SQL.Database();db.run(`
 CREATE TABLE workspace(id INTEGER,name TEXT,settings TEXT);INSERT INTO workspace VALUES(7,'Prüfung','{"keep":true}');
 CREATE TABLE persons(id INTEGER,workspace_id INTEGER,"group" TEXT,login TEXT,code TEXT);INSERT INTO persons VALUES(10,7,'G','001','00');
 CREATE TABLE bookletinfo(id INTEGER,name TEXT,size INTEGER);INSERT INTO bookletinfo VALUES(20,'B',123);
 CREATE TABLE booklet(id INTEGER,infoid INTEGER,personid INTEGER,firstts INTEGER,lastts INTEGER);INSERT INTO booklet VALUES(30,20,10,1000,2000);
 CREATE TABLE unit(id INTEGER,bookletid INTEGER,name TEXT,alias TEXT);INSERT INTO unit VALUES(40,30,'U','alias');
 CREATE TABLE response(id INTEGER,unitid INTEGER,variableid TEXT,value TEXT,status INTEGER,subform TEXT,status_v1 INTEGER,code_v1 INTEGER,score_v1 INTEGER,status_v2 INTEGER,code_v2 INTEGER,score_v2 INTEGER,status_v3 INTEGER,code_v3 INTEGER,score_v3 INTEGER);
 INSERT INTO response VALUES(50,40,'a','["A","C"]',3,'',5,0,0,NULL,NULL,NULL,5,0,0);
 INSERT INTO response VALUES(51,40,'b','Text; "Zitat"',3,'',8,NULL,NULL,5,2,2,5,2,2);
 INSERT INTO response VALUES(52,40,'c','#null#',2,'',2,NULL,NULL,NULL,NULL,NULL,2,NULL,NULL);
 CREATE TABLE coding_job(id INTEGER,notes TEXT);INSERT INTO coding_job VALUES(9,'unverändert');
 CREATE TABLE unknown_future_table(payload BLOB);INSERT INTO unknown_future_table VALUES(x'000102FF');`);const bytes=db.export();db.close();return bytes;}
