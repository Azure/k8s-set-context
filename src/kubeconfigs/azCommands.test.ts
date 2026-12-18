import {vi, describe, test, expect, beforeEach, afterEach} from 'vitest'
import * as actions from '@actions/exec'
import {spawn, ChildProcess} from 'child_process'
import {EventEmitter} from 'events'
import {PassThrough} from 'stream'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {setTimeout as delay} from 'timers/promises'
import {runAzCliCommand, runAzKubeconfigCommandBlocking} from './azCommands.js'
import {createKubeconfigFile} from './file.js'
import {terminateProxyTree} from './process.js'

vi.mock('@actions/exec')
vi.mock('child_process')
vi.mock('./process.js')

describe('Az commands', () => {
   test('it runs an az cli command', async () => {
      const path = 'path'
      const args = ['args']

      vi.mocked(actions.exec).mockResolvedValue(0)

      await runAzCliCommand(path, args)
      expect(actions.exec).toHaveBeenCalledWith(path, args, {})
   })
})

describe('Arc proxy', () => {
   let directory: string
   let kubeconfigPath: string
   let proc: ChildProcess

   beforeEach(() => {
      vi.useFakeTimers()
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-test-'))
      vi.stubEnv('RUNNER_TEMP', directory)
      kubeconfigPath = createKubeconfigFile()
      proc = Object.assign(new EventEmitter(), {
         pid: 12345,
         stdin: new PassThrough(),
         unref: vi.fn(),
         kill: vi.fn()
      }) as unknown as ChildProcess
      vi.mocked(spawn).mockImplementation(() => {
         // Inspect permissions at process launch, before az writes credentials.
         if (process.platform !== 'win32') {
            expect(fs.statSync(kubeconfigPath).mode & 0o777).toBe(0o600)
            expect(fs.statSync(path.dirname(kubeconfigPath)).mode & 0o777).toBe(
               0o700
            )
         }
         return proc
      })
   })

   afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      fs.rmSync(directory, {recursive: true, force: true})
   })

   test('passes the token only through stdin and keeps the proxy running', async () => {
      const token = 'dummy-service-account-token'
      vi.stubEnv('INPUT_TOKEN', token)
      const args = [
         'connectedk8s',
         'proxy',
         '--token',
         '@-',
         '-f',
         kubeconfigPath
      ]
      const result = runAzKubeconfigCommandBlocking(
         'az',
         args,
         kubeconfigPath,
         token
      )
      expect(spawn).toHaveBeenCalledWith('az', args, {
         detached: true,
         stdio: ['pipe', 'ignore', 'ignore'],
         env: expect.not.objectContaining({INPUT_TOKEN: expect.anything()})
      })
      expect(args.join(' ')).not.toContain(token)
      expect(proc.stdin!.read().toString()).toBe(token)
      expect(proc.stdin!.writableEnded).toBe(true)
      expect(proc.unref).toHaveBeenCalled()
      fs.writeFileSync(kubeconfigPath, 'generated kubeconfig')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await result).toBe('generated kubeconfig')
      expect(proc.kill).not.toHaveBeenCalled()
      expect(terminateProxyTree).not.toHaveBeenCalled()
   })

   test('supports service-principal authentication without stdin', async () => {
      const result = runAzKubeconfigCommandBlocking('az', [], kubeconfigPath)
      expect(spawn).toHaveBeenCalledWith(
         'az',
         [],
         expect.objectContaining({
            stdio: ['ignore', 'ignore', 'ignore']
         })
      )
      fs.writeFileSync(kubeconfigPath, 'principal kubeconfig')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await result).toBe('principal kubeconfig')
   })

   test('delivers stdin and EOF to a real detached child without exposing the token', async () => {
      const {spawn: realSpawn} =
         await vi.importActual<typeof import('child_process')>('child_process')
      const token = 'dummy-private-token'
      vi.stubEnv('INPUT_TOKEN', token)
      const script = `
         const fs = require('fs');
         let input = '';
         process.stdin.setEncoding('utf8');
         process.stdin.on('data', chunk => input += chunk);
         process.stdin.on('end', () => {
            fs.writeFileSync(process.argv[process.argv.length - 1], JSON.stringify({
               input, argv: process.argv, inheritedToken: process.env.INPUT_TOKEN
            }));
         });
         setInterval(() => {}, 1000);
      `
      vi.mocked(spawn).mockImplementation((_command, args, options) => {
         proc = realSpawn(
            process.execPath,
            ['-e', script, '--', ...args],
            options
         )
         return proc
      })
      const result = runAzKubeconfigCommandBlocking(
         'az',
         ['connectedk8s', 'proxy', '--token', '@-', '-f', kubeconfigPath],
         kubeconfigPath,
         token
      )
      // Attach rejection handling immediately, including while waiting for IO.
      const settled = result.then(
         (value) => ({value, error: undefined}),
         (error) => ({value: undefined, error})
      )
      try {
         for (let attempt = 0; attempt < 100; attempt++) {
            if (fs.statSync(kubeconfigPath).size > 0) break
            await delay(20)
         }
         await vi.advanceTimersByTimeAsync(120_000)
         const outcome = await settled
         expect(outcome.error).toBeUndefined()
         const received = JSON.parse(outcome.value!)
         expect(received.input).toBe(token)
         expect(received.argv).toContain('@-')
         expect(received.argv.join(' ')).not.toContain(token)
         expect(received.inheritedToken).toBeUndefined()
      } finally {
         const exited = new Promise<void>((resolve) =>
            proc.once('exit', () => resolve())
         )
         if (proc.exitCode === null && proc.signalCode === null) {
            proc.kill()
            await exited
         }
         await vi.advanceTimersByTimeAsync(120_000)
         await settled
      }
   })

   test.each(['error', 'exit', 'stdin error'])(
      'fails promptly on %s without exposing input',
      async (event) => {
         const result = runAzKubeconfigCommandBlocking(
            'az',
            [],
            kubeconfigPath,
            'secret'
         )
         const failure = expect(result).rejects.toThrow(
            /^Failed to start Azure Arc proxy|^Azure Arc proxy exited/
         )
         if (event === 'stdin error') {
            proc.stdin!.emit('error', new Error('secret'))
         } else {
            proc.emit(event, new Error('secret'))
         }
         await failure
         expect(() =>
            proc.stdin!.emit('error', new Error('late pipe error'))
         ).not.toThrow()
         expect(terminateProxyTree).toHaveBeenCalledWith(proc.pid)
         expect(vi.getTimerCount()).toBe(0)
      }
   )

   test('rejects an empty pre-created kubeconfig after the timeout', async () => {
      const result = runAzKubeconfigCommandBlocking('az', [], kubeconfigPath)
      const failure = expect(result).rejects.toThrow(
         'Timed out waiting for Azure Arc proxy'
      )
      await vi.advanceTimersByTimeAsync(120_000)
      await failure
      expect(terminateProxyTree).toHaveBeenCalledWith(proc.pid)
   })
})
