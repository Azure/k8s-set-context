import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** Creates a kubeconfig that is private before any credentials are written. */
export function createKubeconfigFile(contents = ''): string {
   // mkdtemp creates the directory with mode 0700 on POSIX platforms. Keeping
   // the file inside it also protects against replacement by other local users.
   const directory = fs.mkdtempSync(
      path.join(process.env['RUNNER_TEMP'] || os.tmpdir(), 'k8s-set-context-')
   )
   const kubeconfigPath = path.join(directory, 'kubeconfig')
   try {
      fs.writeFileSync(kubeconfigPath, contents, {mode: 0o600, flag: 'wx'})
      return kubeconfigPath
   } catch (error) {
      fs.rmSync(directory, {recursive: true, force: true})
      throw error
   }
}
