import {vi, describe, it, expect, afterEach} from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as core from '@actions/core'
import {getRequiredInputError} from '../tests/util.js'
import {run} from './action.js'

vi.mock('./utils.js')
vi.mock('@actions/core', async (importOriginal) => ({
   ...(await importOriginal<typeof core>()),
   exportVariable: vi.fn()
}))

describe('Run', () => {
   let directory: string | undefined
   afterEach(() => {
      vi.unstubAllEnvs()
      if (directory) fs.rmSync(directory, {recursive: true, force: true})
   })

   it('throws error without cluster type', async () => {
      await expect(run()).rejects.toThrow(getRequiredInputError('cluster-type'))
   })

   it('writes kubeconfig and sets context', async () => {
      const {getKubeconfig, setContext} = await import('./utils.js')
      const kubeconfig = 'kubeconfig'

      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'context-test-'))
      vi.stubEnv('INPUT_CLUSTER-TYPE', 'generic')
      vi.stubEnv('RUNNER_TEMP', directory)

      vi.mocked(getKubeconfig).mockResolvedValue(kubeconfig)
      vi.mocked(setContext).mockReturnValue(kubeconfig)

      await run()

      expect(getKubeconfig).toHaveBeenCalled()
      expect(setContext).toHaveBeenCalled()
      const [name, kubeconfigPath] = vi.mocked(core.exportVariable).mock
         .calls[0]
      expect(name).toBe('KUBECONFIG')
      expect(fs.readFileSync(kubeconfigPath, 'utf8')).toBe(kubeconfig)
      expect(path.dirname(path.dirname(kubeconfigPath))).toBe(directory)
      if (process.platform !== 'win32') {
         expect(fs.statSync(kubeconfigPath).mode & 0o777).toBe(0o600)
         expect(fs.statSync(path.dirname(kubeconfigPath)).mode & 0o777).toBe(
            0o700
         )
      }
   })
})
