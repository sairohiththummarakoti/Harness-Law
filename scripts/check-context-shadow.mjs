/** Explicit offline gate. An uninstalled checkout needs populated npm and uv caches. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const env = {
  ...process.env, AWS_EC2_METADATA_DISABLED: 'true', AWS_DEFAULT_REGION: 'us-east-2',
  AWS_ACCESS_KEY_ID: 'synthetic', AWS_SECRET_ACCESS_KEY: 'synthetic',
  LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false', HF_HUB_OFFLINE: '1',
  PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1', UV_OFFLINE: '1',
};
function check(program, args) {
  const run = spawnSync(program, args, { env, stdio: 'inherit' });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}
if (!existsSync('node_modules')) {
  check(process.execPath, [process.env.npm_execpath, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund']);
}
check(process.execPath, ['--experimental-strip-types', '--test', 'tests/context-shadow.test.ts']);
const win = process.platform === 'win32';
const local = resolve('document-pipeline/build/context-env', win ? 'Scripts/python.exe' : 'bin/python');
function python(args) {
  if (existsSync(local)) return check(local, args);
  if (process.env.VIRTUAL_ENV) {
    return check(resolve(process.env.VIRTUAL_ENV, win ? 'Scripts/python.exe' : 'bin/python'), args);
  }
  check('uv', ['run', '--offline', '--no-project', '--python', '3.12',
    '--with-requirements', 'document-pipeline/requirements-dev.txt', 'python', ...args]);
}
python(['-m', 'pytest', 'document-pipeline/tests/test_shadow.py', '-q', '-s', '--tb=short']);
python(['document-pipeline/scripts/build_context_zip.py']);
