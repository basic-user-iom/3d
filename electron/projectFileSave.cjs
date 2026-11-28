const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

/** The destination comes exclusively from Electron's native Save As dialog. */
async function writeProjectAtomically(destination, data) {
  const temporary = path.join(path.dirname(destination), '.viewer-' + randomUUID() + '.tmp')
  const handle = await fs.open(temporary, 'wx')
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
      if ((await handle.stat()).size !== data.byteLength) throw new Error('Incomplete project write.')
    } finally {
      await handle.close()
    }
    await fs.rename(temporary, destination)
  } catch (error) {
    await fs.unlink(temporary).catch(() => {})
    throw error
  }
}

module.exports = { writeProjectAtomically }
