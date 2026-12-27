import * as fs from 'fs'
import {ExecOptions, exec} from '@actions/exec'
import {spawn} from 'child_process'
import {terminateProxyTree} from './process.js'

const AZ_TIMEOUT_SECONDS: number = 120

/**
 * Executes an az cli command
 * @param azPath The path to the az tool
 * @param args The arguments to be invoked
 * @param options Optional options for the command execution
 */
export async function runAzCliCommand(
   azPath: string,
   args: string[],
   options: ExecOptions = {}
) {
   await exec(azPath, args, options)
}
/**
 * Executes an az cli command that will set the kubeconfig
 * @param azPath The path to the az tool
 * @param args The arguments to be be invoked
 * @param kubeconfigPath The path to the kubeconfig that is updated by the command
 * @param input Optional secret input expanded by Azure CLI's @- argument syntax
 * @returns The contents of the kubeconfig
 */
export async function runAzKubeconfigCommandBlocking(
   azPath: string,
   args: string[],
   kubeconfigPath: string,
   input?: string
): Promise<string> {
   const env = {...process.env}
   // The proxy only needs the token through stdin, not an inherited copy.
   delete env.INPUT_TOKEN
   const proc = spawn(azPath, args, {
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'],
      env
   })
   proc.unref()

   try {
      await new Promise<void>((resolve, reject) => {
         const cleanup = () => {
            clearTimeout(timer)
            proc.removeListener('exit', onExit)
         }
         const onError = () => {
            cleanup()
            reject(
               new Error('Failed to start Azure Arc proxy or send its input')
            )
         }
         const onExit = () => {
            cleanup()
            reject(
               new Error('Azure Arc proxy exited before creating kubeconfig')
            )
         }
         const timer = setTimeout(() => {
            cleanup()
            resolve()
         }, AZ_TIMEOUT_SECONDS * 1000)
         // Keep error handlers attached: a failed spawn can also fail stdin,
         // and a late pipe error must not become an uncaught exception.
         proc.on('error', onError)
         proc.once('exit', onExit)
         proc.stdin?.on('error', onError)
         // End the pipe so Azure CLI's stdin.read() can finish. The token never
         // appears in the process arguments, including in a shell wrapper.
         if (input !== undefined) proc.stdin!.end(input)
      })
      fs.chmodSync(kubeconfigPath, 0o600)
      const kubeconfig = fs.readFileSync(kubeconfigPath, 'utf8')
      if (!kubeconfig.trim()) {
         throw new Error(
            'Timed out waiting for Azure Arc proxy to write kubeconfig'
         )
      }
      return kubeconfig
   } catch (error) {
      await terminateProxyTree(proc.pid)
      throw error
   }
}
