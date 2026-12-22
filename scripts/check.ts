/** Everything CI runs, on this PC. Independent parts run side by side. */
import { spawn } from 'node:child_process'

const stages = [
  ['typecheck', 'lint', 'test'],
  ['build', 'demo:build', 'test:pg'],
  ['e2e'], // needs both builds
]

function run(script: string): Promise<boolean> {
  const started = Date.now()
  return new Promise((resolve) => {
    let output = ''
    const child = spawn(`npm run --silent ${script}`, { shell: true })
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('close', (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${script} ${seconds}s`)
      const count = /Tests .*passed.*|^\s*\d+ passed \(\d.*/m.exec(output)?.[0]
      if (code !== 0) console.log(output)
      else if (count) console.log(`     ${count.trim()}`)
      resolve(code === 0)
    })
  })
}

const started = Date.now()
for (const stage of stages) {
  const results = await Promise.all(stage.map(run))
  if (results.includes(false)) process.exit(1)
}
console.log(`All passed in ${((Date.now() - started) / 1000).toFixed(0)}s`)
