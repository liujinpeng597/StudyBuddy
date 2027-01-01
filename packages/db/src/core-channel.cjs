/* eslint-disable @typescript-eslint/no-require-imports -- shared with the CommonJS Electron main entry */
const { createConnection } = require("node:net");
const { PassThrough } = require("node:stream");
const { spawn } = require("node:child_process");
const { basename } = require("node:path");

// One duplex stream per logical session. Never expose the pipe or the key to web content.
function openChannel(kind, arg = "", env = process.env) {
  const id = env.KVALI_CORE_ID;
  const closed = new AbortController();
  if (!id) {
    // Standalone development and algorithm tests.
    const exe = env["KVALI_" + kind.toUpperCase() + "_EXE"];
    const child = spawn(exe, arg ? [arg] : [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const stop = () => {
      if (closed.signal.aborted) return;
      closed.abort();
      child.kill();
    };
    child.once("error", stop);
    child.once("exit", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    return { stdin: child.stdin, stdout: child.stdout, closed, stop };
  }
  const key = env.KVALI_CORE_KEY;
  if (!/^[a-f0-9]{48}$/.test(id) || !/^[a-f0-9]{128}$/.test(key) || /[\r\n\0]/.test(arg))
    throw Error("Invalid native channel");
  const socket = createConnection("\\\\.\\pipe\\kvali-core-" + id);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const timer = setTimeout(stop, 2000);
  function stop() {
    if (closed.signal.aborted) return;
    clearTimeout(timer);
    socket.destroy();
    stdin.destroy();
    stdout.end();
    closed.abort();
  }
  socket.on("error", stop);
  socket.once("close", stop);
  let hello = "";
  function authenticate(chunk) {
    hello += chunk.toString("ascii");
    if (hello.length < 65) return;
    if (hello !== key.slice(0, 64) + "\n") return stop();
    clearTimeout(timer);
    socket.off("data", authenticate);
    const option = (kind === "search" || kind === "vector") ? " " + basename(arg) : (kind === "watch" || kind === "scan") ? " " + arg : "";
    socket.write(key.slice(64) + " " + kind + option + "\n");
    socket.pipe(stdout);
    stdin.pipe(socket, { end: false });
  }
  socket.on("data", authenticate);
  return { stdin, stdout, closed, stop };
}
module.exports = { openChannel };
