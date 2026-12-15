import { createServer } from "node:http";
import path from "node:path";
import next from "next";

if (!process.env.KVALI_SESSION) throw Error("请通过桌面程序启动");
const hostname = "127.0.0.1";
const port = Number(process.env.PORT);
const renderer = next({
  dev: true,
  hostname,
  port,
  dir: path.resolve(import.meta.dirname, "../../apps/renderer"),
});
process.once("disconnect", () => process.exit(0));
await renderer.prepare();
const server = createServer(renderer.getRequestHandler());
server.on("upgrade", renderer.getUpgradeHandler());
server.listen(port, hostname, () => process.send?.("ready"));
