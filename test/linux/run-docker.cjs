// Runs the unit and end-to-end suites on Linux (Ubuntu 24.04) in Docker:
//
//   npm run test:linux
//
// Builds the image in this folder once (Docker reuses it after that), then
// runs test/linux/run.sh in a container with the repository mounted at /ext.
// Needs Docker running, `npm i` done, and the ffmpeg.wasm files in
// vendor/ffmpeg/. Exits with the suites' exit code.

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const IMAGE = 'vdl-linux-test';

function run(args) {
  const r = spawnSync('docker', args, { stdio: 'inherit' });
  if (r.error) { console.error('docker: ' + r.error.message + ' (is Docker installed and running?)'); process.exit(1); }
  return r.status;
}

if (run(['build', '-t', IMAGE, __dirname]) !== 0) process.exit(1);
// --ipc=host: browsers need more shared memory than Docker's 64 MB default.
process.exit(run(['run', '--rm', '--ipc=host', '-v', ROOT + ':/ext', '-e', 'E2E_ONLY', IMAGE, 'sh', 'test/linux/run.sh']));
