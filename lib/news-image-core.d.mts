export function newsImageUrl(value: unknown, base?: string): string;

export function newsImageCandidates(attributes: Record<string, string | undefined>, base: string): Array<{ imageUrl: string; imageWidth?: number; imageHeight?: number }>;
