// One raw movie's numbers (./movieStats.js) on a thread of the disc worker, so
// several movies are read at once. workerData: the movie's full path, already
// checked. Posts { stats } or { error }.
const fs = require('fs');
const path = require('path').posix;
const { parentPort, workerData } = require('worker_threads');
const { movieStats } = require('./movieStats');

let fd = null;
try {
  fd = fs.openSync(workerData, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const file = {
    size: fs.fstatSync(fd).size,
    read: (buffer, offset, length, position) => fs.readSync(fd, buffer, offset, length, position)
  };
  parentPort.postMessage({ stats: movieStats(file, path.basename(workerData)) });
} catch (err) {
  parentPort.postMessage({ error: String((err && err.message) || err) });
} finally {
  if (fd !== null) fs.closeSync(fd);
}
