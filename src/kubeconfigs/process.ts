import {execFile} from 'child_process'
import {platform} from 'os'

/** Best-effort cleanup of a detached proxy tree, preserving the original error. */
export async function terminateProxyTree(
   pid: number | undefined
): Promise<void> {
   // A failed spawn may not have a PID. Never signal PID 0 or an invalid group.
   if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return

   try {
      if (platform() === 'win32') {
         await new Promise<void>((resolve) => {
            execFile(
               'taskkill.exe',
               ['/PID', String(pid), '/T', '/F'],
               {windowsHide: true, timeout: 5000},
               () => resolve()
            )
         })
      } else {
         // detached:true makes az the process-group leader. Kill the group even
         // if az has already exited: its native proxy may still be running.
         process.kill(-pid, 'SIGKILL')
      }
   } catch {
      // The tree may already be gone, or cleanup may fail. Neither should mask
      // the startup, input, or kubeconfig error that caused this cleanup.
   }
}
