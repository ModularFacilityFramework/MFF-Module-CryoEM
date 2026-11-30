// Runs one disc task (see worker.js) in its own process, with a time limit.
const { spawn } = require('child_process');
const path = require('path');

const WORKER = path.join(__dirname, 'worker.js');
const MAX_ANSWER = 64 * 1024 * 1024;
const KILL_WAIT_MS = 10000;

class WorkerError extends Error {
  constructor(message, { timedOut = false, aborted = false, stuck = null } = {}) {
    super(message);
    this.timedOut = timedOut;
    // stopped by us, because what may be looked at has changed
    this.aborted = aborted;
    // set when the process could not even be killed (a hung disc): a promise
    // that settles when it finally goes
    this.stuck = stuck;
  }
}

//   signal   aborting it kills the task, and its answer is not used
function runWorker(input, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new WorkerError('the disc task was stopped', { aborted: true }));
      return;
    }
    const child = spawn(process.execPath, [WORKER], {
      stdio: ['pipe', 'pipe', 'ignore'],
      // the worker needs nothing from the server's environment, secrets included
      env: { LANG: 'C.UTF-8' }
    });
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
    if (signal) signal.addEventListener('abort', () => end('the disc task was stopped', { aborted: true }), { once: true });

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
        finish(new WorkerError('the disc task ended without an answer'));
        return;
      }
      if (answer.failure) finish(new WorkerError(`the disc task failed: ${answer.failure}`));
      else finish(null, answer.result);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

module.exports = { runWorker, WorkerError };
