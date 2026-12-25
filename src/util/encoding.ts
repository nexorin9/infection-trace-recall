/**
 * 编码识别与解码（UTF-8 / GB18030）。
 *
 * 放在 `src/util/` 是因为键层（证据回放）与取数层（台账解析）都要用它，
 * 两边互不依赖，避免出现「键层依赖取数层」的倒挂。
 *
 * GB18030 的处理沿用源产品同一套依赖（`iconv-lite`）：源产品的 HL7 连接就用它做
 * 非 UTF-8 报文解码（`packages/hl7/src/connection.ts`）。
 */

import iconv from 'iconv-lite';

export const ERROR_ENCODING = 'ENCODING_ERROR';

export type DecodedText = {
  encoding: 'utf-8' | 'gb18030';
  text: string;
};

/**
 * 先按 UTF-8 严格解码（非法字节序列直接失败，而不是静默写成 U+FFFD），
 * 失败再按 GB18030 解码。两者都不行则显式报 `ENCODING_ERROR`。
 */
export function decodeBuffer(buffer: Buffer): DecodedText {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return { encoding: 'utf-8', text };
  } catch {
    try {
      const text = iconv.decode(buffer, 'gb18030');
      return { encoding: 'gb18030', text };
    } catch (err) {
      throw new Error(`${ERROR_ENCODING}: 文件编码既不是 UTF-8 也不是 GB18030：${(err as Error).message}`);
    }
  }
}
