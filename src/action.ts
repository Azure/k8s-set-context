import * as core from '@actions/core'
import {Cluster, parseCluster} from './types/cluster.js'
import {setContext, getKubeconfig} from './utils.js'
import {createKubeconfigFile} from './kubeconfigs/file.js'

/**
 * Sets the Kubernetes context based on supplied action inputs
 */
export async function run() {
   // get inputs
   const clusterType: Cluster | undefined = parseCluster(
      core.getInput('cluster-type', {
         required: true
      })
   )

   // get kubeconfig and update context
   const kubeconfig: string = await getKubeconfig(clusterType)
   const kubeconfigWithContext: string = setContext(kubeconfig)

   // output kubeconfig
   const kubeconfigPath = createKubeconfigFile(kubeconfigWithContext)
   core.debug(`Wrote kubeconfig contents to ${kubeconfigPath}`)
   core.debug('Setting KUBECONFIG environment variable')
   core.exportVariable('KUBECONFIG', kubeconfigPath)
}
