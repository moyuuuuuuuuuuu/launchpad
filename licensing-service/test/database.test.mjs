import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openLicensingDatabase } from '../database.mjs';

async function temporary(work){const directory=await mkdtemp(path.join(os.tmpdir(),'launchpad-licensing-transactions-'));let clock=1000,store;try{store=await openLicensingDatabase(directory,()=>clock);store.db.exec('CREATE TABLE fixture_values(value INTEGER) STRICT');await work(store,value=>{clock=value;});}finally{await store?.close();await rm(directory,{recursive:true,force:true});}}
const values=store=>store.db.prepare('SELECT value FROM fixture_values ORDER BY value').all().map(row=>row.value);

test('a caught nested failure rolls back only its writes and reuses the outer transaction time',async()=>temporary(async(store,setClock)=>{
  store.transaction(at=>{
    assert.equal(at,1000);store.db.exec('INSERT INTO fixture_values VALUES(1)');setClock(2000);
    assert.throws(()=>store.transaction(inner=>{assert.equal(inner,1000);store.db.exec('INSERT INTO fixture_values VALUES(2)');throw new Error('isolated nested failure');}));
    store.db.exec('INSERT INTO fixture_values VALUES(3)');
  });
  assert.deepEqual(values(store),[1,3]);assert.equal(store.db.prepare("SELECT value FROM meta WHERE key='clock'").get().value,'1000');
  assert.equal(store.transaction(at=>at),2000);
}));

test('outer failure rolls back a successfully released nested operation too',async()=>temporary(async store=>{
  assert.throws(()=>store.transaction(()=>{store.db.exec('INSERT INTO fixture_values VALUES(1)');store.transaction(()=>store.db.exec('INSERT INTO fixture_values VALUES(2)'));throw new Error('outer fixture failure');}));
  assert.deepEqual(values(store),[]);
}));

test('nested asynchronous callbacks are rejected and cannot leave synchronous writes committed',async()=>temporary(async store=>{
  store.transaction(()=>{
    assert.throws(()=>store.transaction(async()=>{store.db.exec('INSERT INTO fixture_values VALUES(1)');}),/异步/);
    store.db.exec('INSERT INTO fixture_values VALUES(2)');
  });
  assert.deepEqual(values(store),[2]);
}));

test('failure to roll back a nested savepoint poisons the outer commit',async()=>temporary(async store=>{
  const original=store.db.exec.bind(store.db);store.db.exec=sql=>{if(sql.startsWith('ROLLBACK TO '))throw new Error('isolated savepoint rollback failure');return original(sql);};
  assert.throws(()=>store.transaction(()=>{
    try{store.transaction(()=>{store.db.exec('INSERT INTO fixture_values VALUES(1)');throw new Error('nested fixture');});}catch{}
    store.db.exec('INSERT INTO fixture_values VALUES(2)');
  }),/不能提交/);
  store.db.exec=original;assert.deepEqual(values(store),[]);
}));
