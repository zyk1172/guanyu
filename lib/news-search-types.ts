export type NewsProvider = 'free' | 'deepseek';
export type NewsPeriod = 'any' | 'day' | 'week' | 'month';
export type NewsArticle = {
  title: string; url: string; snippet: string; source: string;
  publishedAt: string | null; provider: string; pushRef?: string;
};
export type NewsSearchResult = {
  articles: NewsArticle[]; requestedProvider: NewsProvider;
  providers: string[]; searchedAt: string; cached: boolean;
  timeFilterApplied: boolean; webFallback: boolean;
  searchTerms?: string[]; aiRanked?: boolean;
};
export type NewsCapabilities = {
  defaultProvider: NewsProvider; deepseekAvailable: boolean;
  deepseekSource: 'personal' | 'platform' | null; paidAllowed: boolean;
  unavailableReason?: 'deployment_disabled' | 'sign_in_required' | 'credential_unreadable' | 'missing_credential' | null;
};
