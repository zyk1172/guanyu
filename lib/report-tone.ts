export const REPORT_TONES = ['professional', 'witty', 'sharp'] as const;
export type ReportTone = typeof REPORT_TONES[number];

export function normalizeReportTone(value: unknown): ReportTone {
  return value === 'witty' || value === 'sharp' ? value : 'professional';
}

const labels: Record<string, readonly [string, string, string, string]> = {
  'zh-CN': ['报告文风', '专业', '风趣', '毒舌'],
  'zh-TW': ['報告文風', '專業', '風趣', '毒舌'],
  'en-US': ['Report tone', 'Professional', 'Witty', 'Sharp'],
  'ja-JP': ['レポートの文体', '専門的', 'ユーモラス', '辛口'],
  'ko-KR': ['보고서 문체', '전문적', '재치 있게', '날카롭게'],
  'de-DE': ['Schreibstil', 'Sachlich', 'Humorvoll', 'Pointiert'],
  'it-IT': ['Tono del rapporto', 'Professionale', 'Spiritoso', 'Tagliente'],
};

export function reportToneLabels(language: string) {
  const [label, ...options] = labels[language] ?? labels['en-US'];
  return { label, options };
}

export function reportToneInstruction(value: unknown) {
  const tone = normalizeReportTone(value);
  const instructions = {
    professional: '采用克制、准确、清楚的专业文风，解释必要术语，明确交代判断依据。',
    witty: '在标题之外的分析性叙述中适度用轻松表达和贴切比喻解释复杂问题。涉及伤亡、灾难等严肃题材时使用克制语气，避免拿当事人的遭遇开玩笑。',
    sharp: '在分析性叙述中用简短、尖锐的语言指出标题夸张、证据跳跃和话术漏洞。针对文本、证据和论证，不攻击或揣测当事人，也不夸大结论。',
  };
  return '【报告文风】' + instructions[tone]
    + '文风只影响原创叙述。事实、引文、证据等级、评分标准、核验状态、归属和不确定性遵循现有规则。';
}
