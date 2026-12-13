// Runs one disc task (see worker.js) in its own process, with a time limit.
// Once MFF is stopping no process is started and those running are killed:
// one left over would hold up the restart of MFF's service.
const { spawn } = require('child_process');
const path = require('path');

const WORKER = path.join(__dirname, 'worker.js');
const MAX_ANSWER = 64 * 1024 * 1024;
const KILL_WAIT_MS = 10000;

class WorkerError extends Error {
  constructor(message, { timedOut = false, stuck = null, stopped = false } = {}) {
    super(message);
    this.timedOut = timedOut;
    // MFF is stopping: the task says nothing about the disc
    this.stopped = stopped;
    // set when the process could not even be killed (a hung disc): a promise
    // that settles when it finally goes
    this.stuck = stuck;
  }
}

const live = new Set();
let stopped = false;
let coreSaysStopping = () => false;

const isStopping = () => stopped || coreSaysStopping();
const stoppedError = () => new WorkerError('MFF is restarting', { stopped: true });

function refuseWhenStopping() {
  if (isStopping()) throw stoppedError();
}

function stopWorkers() {
  stopped = true;
  for (const child of live) child.kill('SIGKILL');
}

// Called once, when the module loads. core 0.1.343 and later tells modules that
// it is stopping; an earlier one is signalled, or just exits.
function stopWithServer(coreApi, proc = process) {
  if (typeof coreApi.isShuttingDown === 'function') coreSaysStopping = () => !!coreApi.isShuttingDown();
  if (typeof coreApi.onShutdown === 'function') coreApi.onShutdown(async () => stopWorkers());
  proc.on('exit', stopWorkers);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    proc.prependOnceListener(signal, () => {
      stopWorkers();
      // listening takes away Node's own exit on the signal: with nobody else
      // listening, it is sent again
      if (!proc.listenerCount(signal)) proc.kill(proc.pid, signal);
    });
  }
}

function runWorker(input, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    if (isStopping()) {
      reject(stoppedError());
      return;
    }
    const child = spawn(process.execPath, [WORKER], {
      stdio: ['pipe', 'pipe', 'ignore'],
      // the worker needs nothing from the server's environment, secrets
      // included; the parent's number lets it end when the server has gone
      // (UV_THREADPOOL_SIZE: how many links one task can read at once)
      env: { LANG: 'C.UTF-8', MFF_PARENT_PID: String(process.pid), UV_THREADPOOL_SIZE: '32' }
    });
    live.add(child);
    child.once('close', () => live.delete(child));
    const chunks = [];
    let length = 0;
    let settled = false;
    let killWait = null;
    const gone = new Promise(done => child.once('close', done));
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killWait);
      if (err) reject(err);
      else resolve(value);
    };
    // kills the process and answers `why`; one that will not die is reported
    const end = (why, flags) => {
      if (settled || killWait) return;
      child.kill('SIGKILL');
      killWait = setTimeout(() => {
        child.unref();
        finish(new WorkerError('a disc is not answering', { ...flags, stuck: gone }));
      }, KILL_WAIT_MS);
      gone.then(() => finish(new WorkerError(why, flags)));
    };
    const timer = setTimeout(() => end('the disc task took too long', { timedOut: true }), timeoutMs);

    child.on('error', err => finish(new WorkerError(`the disc task could not start: ${err.message}`)));
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > MAX_ANSWER) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.on('close', () => {
      if (killWait) return; // whoever killed it answers
      let answer;
      try {
        answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (e) {
        finish(isStopping() ? stoppedError() : new WorkerError('the disc task ended without an answer'));
        return;
      }
      if (answer.failure) finish(new WorkerError(`the disc task failed: ${answer.failure}`));
      else finish(null, answer.result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

module.exports = { runWorker, WorkerError, stopWithServer, isStopping, refuseWhenStopping };
