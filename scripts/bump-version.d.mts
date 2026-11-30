/**
 * 前端版本递增脚本的类型声明。
 */

/** 按上游版本计算下一个本地发布版本。 */
export declare function nextVersion(current: string, upstream: string): string

/** 读取 package.json 的当前版本。 */
export declare function readCurrentVersion(file?: string): string

/** 把新版本写回 package.json。 */
export declare function writeVersion(version: string, file?: string): void
