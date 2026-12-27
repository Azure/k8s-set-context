import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {createKubeconfigFile} from './file.js'

vi.mock('fs', async (importOriginal) => {
   const actual = await importOriginal<typeof fs>()
   return {...actual, mkdtempSync: vi.fn(actual.mkdtempSync)}
})

describe('Private kubeconfig files', () => {
   let directory: string

   beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kubeconfig-test-'))
      vi.stubEnv('RUNNER_TEMP', directory)
   })

   afterEach(() => {
      vi.unstubAllEnvs()
      fs.rmSync(directory, {recursive: true, force: true})
   })

   it('creates private files and directories even with a permissive umask', () => {
      const oldUmask = process.umask(0o022)
      try {
         const first = createKubeconfigFile('credentials')
         const second = createKubeconfigFile()
         expect(first).not.toBe(second)
         expect(fs.readFileSync(first, 'utf8')).toBe('credentials')
         expect(fs.readFileSync(second, 'utf8')).toBe('')
         for (const file of [first, second]) {
            if (process.platform !== 'win32') {
               expect(fs.statSync(file).mode & 0o777).toBe(0o600)
               expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
            }
         }
      } finally {
         process.umask(oldUmask)
      }
   })

   it.skipIf(process.platform === 'win32')(
      'refuses a pre-existing symlink',
      () => {
         const target = path.join(directory, 'target')
         fs.writeFileSync(target, 'unchanged')
         const realMkdtemp = vi.mocked(fs.mkdtempSync).getMockImplementation()!
         vi.mocked(fs.mkdtempSync).mockImplementationOnce((prefix) => {
            const privateDirectory = realMkdtemp(prefix) as string
            fs.symlinkSync(target, path.join(privateDirectory, 'kubeconfig'))
            return privateDirectory
         })

         expect(() => createKubeconfigFile('credentials')).toThrow(/EEXIST/)
         expect(fs.readFileSync(target, 'utf8')).toBe('unchanged')
      }
   )

   it('uses the OS temp directory when RUNNER_TEMP is missing', () => {
      vi.stubEnv('RUNNER_TEMP', undefined)
      const file = createKubeconfigFile()
      try {
         expect(path.dirname(path.dirname(file))).toBe(
            path.resolve(os.tmpdir())
         )
      } finally {
         fs.rmSync(path.dirname(file), {recursive: true, force: true})
      }
   })
})
