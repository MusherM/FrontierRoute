import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const endpoint = new URL('../mcp.mjs', import.meta.url).href
function paths(home) {
  const dir = join(home, '.config', 'frontier-route')
  return { dir, file: join(dir, 'active.json') }
}

export async function connection(home = homedir()) {
  const { file } = paths(home)
  try {
    const reg = JSON.parse(await readFile(file, 'utf8'))
    return reg?.version === 1 && reg?.entry === endpoint ? 'connected' : 'conflict'
  } catch (e) {
    return e.code === 'ENOENT' ? 'offline' : 'conflict'
  }
}

export async function setConnection(enable, home = homedir()) {
  const { dir, file } = paths(home)
  const state = await connection(home)
  if (state === 'conflict') throw new Error('已有其他安装登记，请先在原安装中断开 MCP')
  if (enable && state === 'offline') {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(file, JSON.stringify({ version: 1, entry: endpoint }) + '\n', {
      flag: 'wx',
      mode: 0o600
    })
  }
  if (!enable && state === 'connected') await unlink(file)
  return { status: await connection(home) }
}
