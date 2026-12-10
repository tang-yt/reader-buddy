const PRIVATE_USE_PATTERN = /[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}]|[\u{100000}-\u{10FFFD}]/gu;

/** 番茄把部分文字替换成私有区码位，书名/作者等展示字段直接剔除这些字符。 */
export function stripPrivateUseChars(text: string): string {
  return text.replace(PRIVATE_USE_PATTERN, '');
}
