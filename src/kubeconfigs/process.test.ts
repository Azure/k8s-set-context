import {afterEach, describe, expect, test, vi} from 'vitest'
import {execFile, spawn} from 'child_process'
import * as os from 'os'
import * as net from 'net'
import {setTimeout as delay} from 'timers/promises'
import {terminateProxyTree} from './process.js'

vi.mock('child_process', async (importOriginal) => ({
   ...(await importOriginal<typeof import('child_process')>()),
   execFile: vi.fn()
}))
vi.mock('os', async (importOriginal) => ({
   ...(await importOriginal<typeof os>()),
   platform: vi.fn(() => process.platform)
}))

afterEach(() => {
   vi.restoreAllMocks()
   vi.mocked(os.platform).mockReturnValue(process.platform)
})

describe('Proxy process-tree cleanup', () => {
   test('kills the detached POSIX process group', async () => {
      vi.mocked(os.platform).mockReturnValue('linux')
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
      await terminateProxyTree(12345)
      expect(kill).toHaveBeenCalledWith(-12345, 'SIGKILL')
   })

   test.each([undefined, 0, -1, NaN])('ignores invalid PID %s', async (pid) => {
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
      await terminateProxyTree(pid)
      expect(kill).not.toHaveBeenCalled()
      expect(execFile).not.toHaveBeenCalled()
   })

   test.each(['ESRCH', 'EPERM'])(
      'tolerates POSIX cleanup failure %s',
      async (code) => {
         vi.mocked(os.platform).mockReturnValue('linux')
         vi.spyOn(process, 'kill').mockImplementation(() => {
            throw Object.assign(new Error('cleanup failed'), {code})
         })
         await expect(terminateProxyTree(12345)).resolves.toBeUndefined()
      }
   )

   test.each([null, new Error('process already exited')])(
      'uses bounded Windows tree cleanup and tolerates its result',
      async (error) => {
         vi.mocked(os.platform).mockReturnValue('win32')
         vi.mocked(execFile).mockImplementation(((
            _file,
            _args,
            _options,
            callback
         ) => {
            callback(error, '', '')
         }) as typeof execFile)
         await expect(terminateProxyTree(12345)).resolves.toBeUndefined()
         expect(execFile).toHaveBeenCalledWith(
            'taskkill.exe',
            ['/PID', '12345', '/T', '/F'],
            {windowsHide: true, timeout: 5000},
            expect.any(Function)
         )
      }
   )

   test('tolerates Windows cleanup launch failures', async () => {
      vi.mocked(os.platform).mockReturnValue('win32')
      vi.mocked(execFile).mockImplementation(() => {
         throw new Error('taskkill unavailable')
      })
      await expect(terminateProxyTree(12345)).resolves.toBeUndefined()
   })

   test.skipIf(process.platform === 'win32').each([false, true])(
      'releases a real descendant listening port (parent already exited: %s)',
      async (parentExits) => {
         const childScript = `
         const server = require('net').createServer();
         server.listen(0, '127.0.0.1', () => process.send(server.address().port));
      `
         const parentScript = `
         const child = require('child_process').spawn(process.execPath,
            ['-e', ${JSON.stringify(childScript)}],
            {stdio: ['ignore', 'ignore', 'ignore', 'ipc']});
         child.on('message', port => process.send(port, () => {
            if (${parentExits}) process.exit(0);
         }));
      `
         const parent = spawn(process.execPath, ['-e', parentScript], {
            detached: true,
            stdio: ['ignore', 'ignore', 'ignore', 'ipc']
         })
         const exited = new Promise<void>((resolve) =>
            parent.once('exit', () => resolve())
         )
         const server = net.createServer()
         try {
            const port = await new Promise<number>((resolve, reject) => {
               const timer = setTimeout(
                  () => reject(new Error('Proxy test startup timed out')),
                  3000
               )
               parent.once('message', (message) => {
                  clearTimeout(timer)
                  resolve(message as number)
               })
               parent.once('error', (error) => {
                  clearTimeout(timer)
                  reject(error)
               })
            })
            if (parentExits) await exited
            await terminateProxyTree(parent.pid)
            await exited
            let rebound = false
            for (let attempt = 0; attempt < 100; attempt++) {
               rebound = await new Promise<boolean>((resolve) => {
                  const onError = () => {
                     server.removeListener('listening', onListening)
                     resolve(false)
                  }
                  const onListening = () => {
                     server.removeListener('error', onError)
                     resolve(true)
                  }
                  server.once('error', onError)
                  server.once('listening', onListening)
                  server.listen(port, '127.0.0.1')
               })
               if (rebound) break
               await delay(20)
            }
            expect(rebound).toBe(true)
         } finally {
            server.close()
            await terminateProxyTree(parent.pid)
            await exited
         }
      }
   )
})
