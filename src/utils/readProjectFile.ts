/** A newly downloaded Windows file can briefly be locked while the browser finalizes it. */
export async function readProjectFile<T>(read: () => Promise<T>): Promise<T> {
  const delays = [200, 500, 1000, 2000]
  for (let attempt = 0; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'NotReadableError') throw error
      if (attempt === delays.length) {
        throw new Error('The project file could not be read. Wait for the download to finish, then select the file again.')
      }
      await new Promise(resolve => setTimeout(resolve, delays[attempt]))
    }
  }
}
