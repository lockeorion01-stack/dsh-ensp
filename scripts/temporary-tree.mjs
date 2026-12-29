import { mkdtemp, realpath, rm, rmdir, symlink, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'

// On mapped Windows volumes some junctions are reported as directories by
// lstat and become invisible to it once the target disappears. Detach known
// links non-recursively before removing the tree or any of the link targets.
export async function temporaryTree(prefix, test) {
  const root = await mkdtemp(join(await realpath(tmpdir()), prefix))
  const links = []
  const link = async (target, path) => {
    const rel = relative(root, path)
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('link must be inside temporary tree')
    await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir')
    links.push(path)
  }
  const dispose = async () => {
    while (links.length) {
      const path = links.at(-1)
      if (process.platform === 'win32') await rmdir(path)
      else await unlink(path)
      links.pop()
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
  test?.after(dispose)
  return { root, link, dispose }
}
