import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import './build.mjs'

// Use a separate profile and a per-launch patch. Neither registration nor
// the preview's onboarding state should affect the user's normal DSH.
const args = ['web', '--patch', './scripts/preview.patch.yml', '--host', '127.0.0.1', '--port', '0']
if (process.argv.includes('--no-open')) args.push('--no-open')

const windows = process.platform === 'win32'
const web = spawn(windows ? 'cmd.exe' : 'dsh', windows ? ['/d', '/c', 'dsh', ...args] : args, {
  stdio: 'inherit',
  env: { ...process.env, DSH_HOME: resolve('.dev-home/preview') },
})
web.on('error', error => {
  console.error(error.message)
  process.exitCode = 1
})
web.on('exit', code => { process.exitCode = code ?? 1 })
