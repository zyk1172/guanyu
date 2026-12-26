export function shortReadingReason(reason: string, language: string) {
  const value = reason.replace(/\s+/gu, ' ').trim();
  if (!value || /^(?:已根据 .*用户核验标记重新计算|Recalculated from .*user verification marks)/iu.test(value)) {
    return language.startsWith('zh') ? '按预期信息收益评估，证据质量见正文。' : 'Based on information value. See the report for evidence quality.';
  }
  const sentence = value.split(/(?<=[。！？])|(?<=[.!?])\s/u)[0];
  const limit = language.startsWith('zh') ? 72 : 155;
  const chars = Array.from(sentence);
  return chars.length > limit ? chars.slice(0, limit).join('').replace(/[，,、\s]+$/u, '') + '…' : sentence;
}
