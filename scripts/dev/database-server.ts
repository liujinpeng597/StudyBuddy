import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createServer as protocolServer, LogLevel } from "pglite-server";

type Step = (event: "Q" | "D" | "X" | "R", connection: number, response?: Uint8Array) => number;
const sync = Buffer.from([83, 0, 0, 0, 4]);
const rollback = Buffer.from("Q\0\0\0\rROLLBACK\0", "ascii");

export function databaseServer(db: PGlite, addon?: string) {
  const bundled = process.env.KVALI_BUNDLED === "1";
  if (!addon && process.platform !== "win32") return protocolServer(db);
  const file = addon ?? (bundled ? path.join(import.meta.dirname, "kvali-db.node")
    : path.resolve(import.meta.dirname, "../../.runtime/search/Release/kvali-db.node"));
  const step: Step = createRequire(import.meta.url)(file)();
  const sockets = new Set<Socket>();
  const waiting = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let serial = 0, failed = false;
  let recovery = Promise.resolve();
  let active: Promise<Uint8Array> | undefined;

  function fail() {
    failed = true;
    for (const socket of sockets) socket.destroy();
    for (const waiter of waiting.values()) waiter.reject(Error("Database session unavailable"));
    waiting.clear();
  }

  function dispatch(next: number) {
    if (!next) return;
    const waiter = waiting.get(next);
    if (!waiter) throw Error("Invalid database dispatch");
    waiting.delete(next);
    waiter.resolve();
  }

  function disconnect(id: number) {
    if (failed) return;
    waiting.get(id)?.reject(Error("Connection closed"));
    waiting.delete(id);
    const next = step("X", id);
    if (next !== -1) return dispatch(next);
    // Clear an interrupted extended query before rolling back the orphaned transaction.
    recovery = (async () => {
      await db.execProtocolRaw(sync, { syncToFs: true });
      const reply = await db.execProtocolRaw(rollback, { syncToFs: true });
      dispatch(step("R", id, reply));
    })().catch(fail);
  }

  const server = createServer(socket => {
    if (failed) return socket.destroy();
    sockets.add(socket);
    const id = ++serial;
    socket.once("close", () => {
      sockets.delete(socket);
      disconnect(id);
    });
    // pglite-server serializes the messages of one socket. The native gate
    // serializes whole protocol cycles and explicit transactions across sockets.
    const adapter = {
      async execProtocol(message: Uint8Array) {
        if (failed || socket.destroyed) throw Error("Connection closed");
        await new Promise<void>((resolve, reject) => {
          waiting.set(id, { resolve, reject });
          dispatch(step("Q", id));
        });
        try {
          active = db.execProtocolRaw(message, { syncToFs: true });
          const data = await active;
          dispatch(step("D", id, data));
          if (socket.destroyed) disconnect(id);
          return { data };
        } catch (error) {
          // SQL errors are normal wire responses. Never replay a failed engine call.
          fail();
          throw error;
        } finally {
          active = undefined;
        }
      }
    };
    protocolServer(adapter as PGlite, { logLevel: LogLevel.Error }).emit("connection", socket);
  });
  return Object.assign(server, { drain: async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    // The last socket may close while the engine is still flushing a write.
    await active?.catch(fail);
    await recovery;
  }});
}
