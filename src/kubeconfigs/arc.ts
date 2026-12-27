import * as core from '@actions/core'
import * as io from '@actions/io'
import {Method, parseMethod} from '../types/method.js'
import {runAzCliCommand, runAzKubeconfigCommandBlocking} from './azCommands.js'
import {createKubeconfigFile} from './file.js'

/**
 * Gets the kubeconfig based on provided method for an Arc Kubernetes cluster
 * @returns The kubeconfig wrapped in a Promise
 */
export async function getArcKubeconfig(): Promise<string> {
   const resourceGroupName = core.getInput('resource-group', {required: true})
   const clusterName = core.getInput('cluster-name', {required: true})
   const azPath = await io.which('az', true)

   const method: Method | undefined = parseMethod(
      core.getInput('method', {required: true})
   )

   await runAzCliCommand(azPath, ['extension', 'add', '-n', 'connectedk8s'])

   switch (method) {
      case Method.SERVICE_ACCOUNT: {
         const saToken = core.getInput('token', {required: true})
         const kubeconfigPath = createKubeconfigFile()
         return await runAzKubeconfigCommandBlocking(
            azPath,
            [
               'connectedk8s',
               'proxy',
               '-n',
               clusterName,
               '-g',
               resourceGroupName,
               '--token',
               '@-',
               '-f',
               kubeconfigPath
            ],
            kubeconfigPath,
            saToken
         )
      }
      case Method.SERVICE_PRINCIPAL: {
         const kubeconfigPath = createKubeconfigFile()
         return await runAzKubeconfigCommandBlocking(
            azPath,
            [
               'connectedk8s',
               'proxy',
               '-n',
               clusterName,
               '-g',
               resourceGroupName,
               '-f',
               kubeconfigPath
            ],
            kubeconfigPath
         )
      }
      case undefined:
         core.warning('Defaulting to kubeconfig method')
      case Method.KUBECONFIG:
      default:
         throw Error('Kubeconfig method not supported for Arc cluster')
   }
}
