#!/usr/bin/env node
/**
 * 按上游发布版本递增前端小版本号。
 *
 * 规则：上游前三段与当前不同时取上游前三段并从小版本 0 开始；前三段相同且当前没有小版本
 * 时写 0；前三段相同且已有小版本时小版本加一。只改 package.json 的 version 字段。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSION_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json')
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/

/**
 * 按上游版本计算下一个本地发布版本。
 * @param {string} current 当前 package.json 版本
 * @param {string} upstream 上游最新发布版本
 * @returns {string} 三段加小版本的新版本号
 */
export function nextVersion(current, upstream) {
  const currentMatch = SEMVER.exec(String(current || '').trim())
  const upstreamMatch = SEMVER.exec(String(upstream || '').trim())
  if (!currentMatch || !upstreamMatch) {
    throw new Error(`无法解析版本号：${current} / ${upstream}`)
  }
  const base = `${upstreamMatch[1]}.${upstreamMatch[2]}.${upstreamMatch[3]}`
  const sameBase =
    currentMatch[1] === upstreamMatch[1] && currentMatch[2] === upstreamMatch[2] && currentMatch[3] === upstreamMatch[3]
  if (!sameBase) return `${base}.0`
  if (currentMatch[4] === undefined) return `${base}.0`
  return `${base}.${Number(currentMatch[4]) + 1}`
}

/**
 * 读取 package.json 的当前版本。
 * @param {string} file package.json 路径
 * @returns {string} 当前版本号
 */
export function readCurrentVersion(file = VERSION_FILE) {
  return JSON.parse(readFileSync(file, 'utf8')).version
}

/**
 * 把新版本写回 package.json，保留其余字段与两空格缩进。
 * @param {string} version 新版本号
 * @param {string} file package.json 路径
 */
export function writeVersion(version, file = VERSION_FILE) {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.version = version
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

/**
 * 命令行入口：按上游版本递增并写回 package.json。
 * @param {string[]} argv 进程参数
 */
function main(argv) {
  const args = argv.slice(2)
  const index = args.indexOf('--upstream')
  if (index < 0 || !args[index + 1]) throw new Error('缺少 --upstream 参数')
  const version = nextVersion(readCurrentVersion(), args[index + 1])
  if (!args.includes('--dry-run')) writeVersion(version)
  console.log(version)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv)
}
