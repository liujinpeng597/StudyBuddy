import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { databaseServer } from "../dev/database-server.ts";

const db = new PGlite();
await db.waitReady;
const server = databaseServer(db, process.argv[2]);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const connect = async () => {
  const client = new pg.Client({ host: "127.0.0.1", port: server.address().port,
    user: "postgres", database: "postgres", query_timeout: 5000 });
  await client.connect();
  return client;
};
const clients = await Promise.all(Array.from({length: 8}, connect));
const [a,b,c] = clients;
const read = async client => (await client.query("SELECT n FROM sample")).rows[0].n;
try {
  await a.query("CREATE TABLE sample(n integer); INSERT INTO sample VALUES(0)");
  for (const end of ["COMMIT","ROLLBACK","error","disconnect"]) {
    const writer = end === "disconnect" ? c : a;
    await writer.query("BEGIN");
    await writer.query("UPDATE sample SET n=n+$1",[1]);
    if (end === "error") await assert.rejects(writer.query("SELECT 1/$1::int",[0]),{code:"22012"});
    let done=false;
    const other=read(b).then(n=>{done=true;return n;});
    await delay(30);
    assert.equal(done,false,"reader entered another connection's transaction");
    if (end==="disconnect") await c.end();
    else await writer.query(end==="error"?"ROLLBACK":end);
    assert.equal(await other,1);
  }
  await a.query("BEGIN");
  const abandoned = clients[3];
  const queued = read(abandoned).catch(()=>null);
  await delay(20);
  await abandoned.end();
  await a.query("ROLLBACK");
  assert.equal(await queued,null);
  const writers=clients.slice(4);
  await Promise.all(writers.map(async(client,i)=>{
    for(let n=0;n<25;n++){
      await client.query("BEGIN");
      const prev=await read(client);
      const x=await client.query("SELECT $1::text AS t, $2::bytea AS marker",["知识库"+i,Buffer.from([90,0,0,0,5,73])]);
      assert.equal(x.rows[0].t,"知识库"+i);
      await client.query("UPDATE sample SET n=$1",[prev+1]);
      await client.query("COMMIT");
    }
  }));
  assert.equal(await read(b),101);
  // Hold the final write until the transport has closed, then verify shutdown rolls it back.
  await a.query("BEGIN");
  const original=db.execProtocolRaw.bind(db);
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  db.execProtocolRaw=async (message,opts)=>{
    if(message[0]===81 && message.toString().includes("UPDATE sample")){
      started.resolve();
      await resume.promise;
    }
    return original(message,opts);
  };
  a.on("error",()=>{});
  const update=a.query("UPDATE sample SET n=0").catch(()=>null);
  await started.promise;
  for(const client of [b,...writers]) await client.end();
  const closing=server.drain();
  await delay(25);
  resume.resolve();
  await Promise.all([closing,update]);
  assert.equal((await db.query("SELECT n FROM sample")).rows[0].n,101);
  console.log("Passed shutdown, isolation, rollback, SQL error, owner/waiter disconnect, 100 concurrent read-modify-write transactions");
} finally {
  await Promise.allSettled(clients.map(client=>client.end()));
  if(server.listening) await server.drain();
  await db.close();
}
