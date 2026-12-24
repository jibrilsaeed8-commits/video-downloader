// Runs the unit and end-to-end suites on Linux (Ubuntu 24.04) in Docker:
//
//   npm run test:linux
//
// Builds the image in this folder once (Docker reuses it after that), then
// runs test/linux/run.sh in a container with the repository mounted, read-only,
// at /ext. Needs `npm i` done and the ffmpeg.wasm files in vendor/ffmpeg/.
// Exits with the suites' exit code. When Docker doesn't answer, it prints how to
// run the same suites without it and exits 1.

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const IMAGE = 'vdl-linux-test';

const WITHOUT_DOCKER = process.platform === 'win32' ? `Docker does not answer. The same tests run in WSL, without Docker.
From this folder (${ROOT}):

  wsl --install -d Ubuntu-24.04                                         once; asks for a user name
  wsl -d Ubuntu-24.04 -u root -- bash test/linux/setup-ubuntu.sh        once; installs the browsers and tools
  wsl -d Ubuntu-24.04 -u root -- bash test/linux/run.sh                 every time`
  : `Docker does not answer. On Ubuntu 24.04 the same tests run without it.
From this folder (${ROOT}):

  sudo bash test/linux/setup-ubuntu.sh        once; installs the browsers and tools
  bash test/linux/run.sh                      every time`;

function docker(args) {
  return spawnSync('docker', args, { stdio: 'inherit' }).status;
}

// "docker version" needs the engine to answer, not just the command to exist.
// The time limit is for an engine that hangs while starting.
const engine = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore', timeout: 20000 });
if (engine.status !== 0) {
  console.error(WITHOUT_DOCKER);
  process.exit(1);
}

if (docker(['build', '-t', IMAGE, '-f', path.join(__dirname, 'Dockerfile'), ROOT]) !== 0) process.exit(1);
// --ipc=host: browsers need more shared memory than Docker's 64 MB default.
// label=disable: lets SELinux systems (Fedora) read the mounted folder.
process.exit(docker(['run', '--rm', '--ipc=host', '--security-opt', 'label=disable', '-v', ROOT + ':/ext:ro', '-e', 'E2E_ONLY',
  IMAGE, 'bash', 'test/linux/run.sh']) ?? 1);
